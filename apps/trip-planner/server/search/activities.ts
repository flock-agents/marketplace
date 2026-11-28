import { z } from "zod";
import { eq, and } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities, search_runs } from "./schema";
import { readBrief } from "./brief";
import { stopData, activityRows, itemsOn, otherDaysOf, type ActivityRow } from "../days/data";
import { placements } from "../days/place";

export const SUGGEST_ACTIVITIES_INTENT = "suggest-activities";
export const SUGGESTIONS_API = "/api/activities/suggestions";

export const SuggestionItem = z.object({
  name: z.string().trim().min(1, "Each suggestion needs a name."),
  place: z.string().trim().min(1).nullable().optional(),
  why: z.string().trim().min(1, "Each suggestion needs a one-line why."),
  duration_min: z.number().int().min(15).max(24 * 60).nullable().optional(),
  /** Opening hours by weekday: { mon: ["09:00","17:00"] | null, ... }; a missing day is unknown. */
  opening: z.record(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]), z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/)]).nullable()).nullable().optional(),
  ticket: z.enum(["none", "timed", "sells_out"]).nullable().optional(),
  /** Where it can be booked, cheapest first: price as the seller shows it ("€36"). */
  offers: z.array(z.object({ seller: z.string().trim().min(1), price: z.string().trim().min(1) })).max(8).nullable().optional(),
});
export const SuggestionsInput = z.object({ stop_id: z.string().trim().min(1).optional(), items: z.array(z.unknown()).max(50) });

export interface ActivityDeps {
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** Pins for suggestions: this app's free geocoder (OSM). */
  geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>;
}

type Db = Pick<Kit, "db" | "emitChange">;

/**
 * Wake the agent to suggest things to do, telling it what is already approved or rejected. The agent finds them itself
 * (Flock's search tool, places near the trip's place or web, as the intent's instructions say).
 */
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
export async function addActivitySuggestions(kit: Db, deps: Pick<ActivityDeps, "geocode">, rawItems: unknown[], by: string, stopId?: string): Promise<{ added: number; skipped: number; invalid: number }> {
  const have = new Set((kit.db.select({ name: activities.name }).from(activities).all() as { name: string }[]).map((a) => a.name.toLowerCase()));
  let added = 0, skipped = 0, invalid = 0;
  const stop = stopId ? stopData(kit, stopId) : null;
  const stay = stop?.stay?.lat != null && stop.stay.lng != null ? { lat: stop.stay.lat, lng: stop.stay.lng } : null;
  const onList: ActivityRow[] = stop ? activityRows(kit) : [];
  for (const raw of rawItems) {
    const p = SuggestionItem.safeParse(raw);
    if (!p.success) { invalid++; continue; }
    const { name, place, why, duration_min, opening, ticket, offers } = p.data;
    if (have.has(name.toLowerCase())) { skipped++; continue; }
    have.add(name.toLowerCase());
    let geo: { lat: number; lng: number } | null = null;
    try { geo = (await deps.geocode?.(place ?? name)) ?? null; } catch { geo = null; }
    // Placed with the first choice the app's placement code gives, on the first day of the stop that has one; none: left unplaced.
    let at: { day: string; start: string; end: string } | null = null;
    if (stop) {
      const draft: ActivityRow = { id: "new", name, lat: geo?.lat ?? null, lng: geo?.lng ?? null, duration_min: duration_min ?? null, opening: opening ?? null, ticket: ticket ?? null };
      for (const d of stop.days) {
        const first = placements(draft, d, null, itemsOn(onList, d), stay, otherDaysOf(onList, stop.days, d))[0];
        if (first && !first.replaces) { at = { day: first.day ?? d, start: first.start, end: first.end }; break; }
      }
    }
    const row = kit.db.insert(activities).values({ name, place: place ?? null, why, lat: geo?.lat ?? null, lng: geo?.lng ?? null, source: "agent", status: "suggested", updated_by: by,
      duration_min: duration_min ?? null, opening: opening ? JSON.stringify(opening) : null, ticket: ticket ?? null, offers: offers?.length ? JSON.stringify(offers) : null, day: at?.day ?? null, start: at?.start ?? null, end: at?.end ?? null, stop_id: stop?.stop.id ?? null } as any).returning().get() as { id: string };
    if (at) onList.push({ id: row.id, name, lat: geo?.lat ?? null, lng: geo?.lng ?? null, duration_min: duration_min ?? null, status: "suggested", stop_id: stop?.stop.id ?? null, ...at });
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
