import { z } from "zod";
import { eq, and } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities, search_runs } from "./schema";
import { readBrief } from "./brief";
import type { SearchApi } from "./types";
import { dedupeKey } from "./dedupe";

export const SUGGEST_ACTIVITIES_INTENT = "suggest-activities";
export const SUGGESTIONS_API = "/api/activities/suggestions";

export const SuggestionItem = z.object({
  name: z.string().trim().min(1, "Each suggestion needs a name."),
  place: z.string().trim().min(1).nullable().optional(),
  why: z.string().trim().min(1, "Each suggestion needs a one-line why."),
});
export const SuggestionsInput = z.object({ items: z.array(z.unknown()).max(50) });

export interface ActivityDeps {
  /** The search API: places and web pre-gather leads for the agent before it is woken. */
  api?: Pick<SearchApi, "places" | "web">;
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>;
}

type Db = Pick<Kit, "db" | "emitChange">;
type Geocode = NonNullable<ActivityDeps["geocode"]>;

/**
 * Coordinates for an activity: the search API's places near the trip's place first (the first match with
 * coordinates), else the free fallback geocoder (OSM, lane A). A failed or empty places answer falls through.
 */
export function placesGeocoder(api: Pick<SearchApi, "places"> | undefined, near: () => string | null | undefined, fallback: Geocode): Geocode {
  return async (q) => {
    if (api) {
      try {
        const place = near()?.trim();
        const r = await api.places({ query: q, ...(place ? { near: place } : {}) });
        const hit = r.ok ? r.items.find((p) => typeof p.lat === "number" && typeof p.lng === "number") : undefined;
        if (hit) return { lat: hit.lat!, lng: hit.lng! };
      } catch { /* fall back */ }
    }
    return fallback(q);
  };
}

/** What the app found before waking the agent: places near the trip's place and a few web guides. */
export type Leads = {
  places: { name: string; lat?: number; lng?: number; address?: string }[];
  web: { title: string; url: string; snippet: string }[];
};

// Places' "things to do" answers tour agencies; these four find the sights themselves.
export const LEAD_PLACE_QUERIES = ["tourist attractions", "viewpoints", "waterfalls", "parks"] as const;
const LEAD_PLACES_EACH = 10;
const LEAD_PLACES_MAX = 25;
const LEAD_WEB_MAX = 8;
const LEAD_SNIPPET_MAX = 300;

/** Leads by kit db, kept in memory for the suggestions that come back (a restart forgets them: the geocoder then answers). */
const leadsByDb = new WeakMap<object, Leads>();

const leadKey = (name: string) => dedupeKey({ kind: "stay", name });
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * Places for each of LEAD_PLACE_QUERIES near `place` (once per name, at most 25) and one web search with two
 * queries (at most 8 results, snippets cut to 300 characters). A failed or throwing call gives nothing for its part.
 */
export async function gatherLeads(api: ActivityDeps["api"], place: string): Promise<Leads> {
  const leads: Leads = { places: [], web: [] };
  if (!api) return leads;
  const safe = async <T>(f: () => Promise<T>): Promise<T | null> => { try { return await f(); } catch { return null; } };
  const [placeAnswers, web] = await Promise.all([
    Promise.all(LEAD_PLACE_QUERIES.map((query) => safe(() => api.places({ query, near: place, max: LEAD_PLACES_EACH })))),
    safe(() => api.web({ query: `things to do in ${place} with kids`, max: LEAD_WEB_MAX, queries: [`things to do in ${place} with kids`, `${place} attractions opening hours`] })),
  ]);
  const seen = new Set<string>();
  for (const r of placeAnswers) {
    if (!r?.ok) continue;
    for (const p of r.items) {
      const k = leadKey(p.name);
      if (!k || seen.has(k) || leads.places.length >= LEAD_PLACES_MAX) continue;
      seen.add(k);
      leads.places.push({ name: p.name, ...(typeof p.lat === "number" && typeof p.lng === "number" ? { lat: p.lat, lng: p.lng } : {}), ...(p.address ? { address: p.address } : {}) });
    }
  }
  if (web?.ok) {
    const urls = new Set<string>();
    for (const w of web.items) {
      if (!w.url || urls.has(w.url) || leads.web.length >= LEAD_WEB_MAX) continue;
      urls.add(w.url);
      leads.web.push({ title: w.title, url: w.url, snippet: clip(w.text ?? "", LEAD_SNIPPET_MAX) });
    }
  }
  return leads;
}

/** Wake the agent to suggest things to do, telling it what is already approved or rejected and the leads the app found. */
export async function suggestActivities(kit: Pick<Kit, "db">, deps: ActivityDeps): Promise<{ ok: true } | { ok: false; say: string }> {
  const b = readBrief(kit);
  if (!b?.place) return { ok: false, say: "Save the place first, then I can suggest things to do." };
  if (!deps.intent) return { ok: false, say: "There is no agent to ask right now." };
  const rows = kit.db.select().from(activities).all() as { name: string; status: string }[];
  const names = (s: string) => rows.filter((r) => r.status === s).map((r) => r.name);
  const leads = await gatherLeads(deps.api, b.place);
  leadsByDb.set(kit.db as object, leads);
  try {
    await deps.intent(SUGGEST_ACTIVITIES_INTENT, { brief: b, approved: names("approved"), rejected: names("rejected"), api: SUGGESTIONS_API, leads });
  } catch (e) {
    return { ok: false, say: "I couldn't reach the agent just now." };
  }
  return { ok: true };
}

/** The coordinates of the lead place a suggestion names (its name first, then its place), matched the dedupe way. */
function leadCoords(leads: Leads | undefined, name: string, place: string | null | undefined): { lat: number; lng: number } | null {
  if (!leads?.places.length) return null;
  for (const q of [name, place]) {
    const k = q ? leadKey(q) : "";
    const hit = k ? leads.places.find((p) => typeof p.lat === "number" && typeof p.lng === "number" && leadKey(p.name) === k) : undefined;
    if (hit) return { lat: hit.lat!, lng: hit.lng! };
  }
  return null;
}

/** Add the agent's suggestions as `suggested`, skipping names already present (any status). */
export async function addActivitySuggestions(kit: Db, deps: Pick<ActivityDeps, "geocode">, rawItems: unknown[], by: string): Promise<{ added: number; skipped: number; invalid: number }> {
  const have = new Set((kit.db.select({ name: activities.name }).from(activities).all() as { name: string }[]).map((a) => a.name.toLowerCase()));
  let added = 0, skipped = 0, invalid = 0;
  for (const raw of rawItems) {
    const p = SuggestionItem.safeParse(raw);
    if (!p.success) { invalid++; continue; }
    const { name, place, why } = p.data;
    if (have.has(name.toLowerCase())) { skipped++; continue; }
    have.add(name.toLowerCase());
    // A lead place the app found before waking the agent first; else the geocoder.
    let geo: { lat: number; lng: number } | null = leadCoords(leadsByDb.get(kit.db as object), name, place);
    if (!geo) { try { geo = (await deps.geocode?.(place ?? name)) ?? null; } catch { geo = null; } }
    const row = kit.db.insert(activities).values({ name, place: place ?? null, why, lat: geo?.lat ?? null, lng: geo?.lng ?? null, source: "agent", status: "suggested", updated_by: by }).returning().get() as { id: string };
    kit.emitChange("activities", row.id, "insert", by);
    added++;
  }
  return { added, skipped, invalid };
}

/** True when the latest finished stay search is older than the latest approved activity, so it should be run again. */
export function isStayRunStale(kit: Pick<Kit, "db">): boolean {
  const runs = kit.db.select().from(search_runs).where(and(eq(search_runs.kind, "stay"), eq(search_runs.status, "done"))).all() as { updated_at: string }[];
  if (!runs.length) return false;
  const finished = runs.map((r) => r.updated_at).sort().at(-1)!;
  const approved = (kit.db.select().from(activities).where(eq(activities.status, "approved")).all() as { updated_at: string }[]).map((a) => a.updated_at).sort().at(-1);
  return !!approved && approved > finished;
}
