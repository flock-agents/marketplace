import { z } from "zod";
import { eq, and } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities, search_runs } from "./schema";
import { readBrief } from "./brief";
import type { SearchApi } from "./types";

export const SUGGEST_ACTIVITIES_INTENT = "suggest-activities";
export const SUGGESTIONS_API = "/api/activities/suggestions";

export const SuggestionItem = z.object({
  name: z.string().trim().min(1, "Each suggestion needs a name."),
  place: z.string().trim().min(1).nullable().optional(),
  why: z.string().trim().min(1, "Each suggestion needs a one-line why."),
});
export const SuggestionsInput = z.object({ items: z.array(z.unknown()).max(50) });

export interface ActivityDeps {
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

/** Wake the agent to suggest things to do, telling it what is already approved or rejected. */
export async function suggestActivities(kit: Pick<Kit, "db">, deps: ActivityDeps): Promise<{ ok: true } | { ok: false; say: string }> {
  const b = readBrief(kit);
  if (!b?.place) return { ok: false, say: "Save the place first, then I can suggest things to do." };
  if (!deps.intent) return { ok: false, say: "There is no agent to ask right now." };
  const rows = kit.db.select().from(activities).all() as { name: string; status: string }[];
  const names = (s: string) => rows.filter((r) => r.status === s).map((r) => r.name);
  try {
    await deps.intent(SUGGEST_ACTIVITIES_INTENT, { brief: b, approved: names("approved"), rejected: names("rejected"), api: SUGGESTIONS_API });
  } catch (e) {
    return { ok: false, say: "I couldn't reach the agent just now." };
  }
  return { ok: true };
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
    let geo: { lat: number; lng: number } | null = null;
    try { geo = (await deps.geocode?.(place ?? name)) ?? null; } catch { geo = null; }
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
