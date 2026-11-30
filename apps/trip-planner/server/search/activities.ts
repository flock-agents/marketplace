import { z } from "zod";
import { eq, and } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities, search_runs } from "./schema";
import { readBrief } from "./brief";
import { activityRows, routeRowsOf, type ActivityRow } from "../days/data";
import { firstPlace, inferBestTime, placedSaid, resolveStop, stopPoints } from "../days/ideas";
import { isWebUrl, loadsAsGiven } from "./intake";

export const SUGGEST_ACTIVITIES_INTENT = "suggest-activities";
export const SUGGESTIONS_API = "/api/activities/suggestions";

export const SuggestionItem = z.object({
  name: z.string().trim().min(1, "Each suggestion needs a name."),
  place: z.string().trim().min(1).nullable().optional(),
  why: z.string().trim().min(1, "Each suggestion needs a one-line why."),
  /** A photo link (https): anything else is dropped, never refused. */
  photo: z.unknown().optional(),
  duration_min: z.number().int().min(15).max(24 * 60).nullable().optional(),
  /** Opening hours by weekday: { mon: ["09:00","17:00"] | null, ... }; a missing day is unknown. */
  opening: z.record(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]), z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/)]).nullable()).nullable().optional(),
  ticket: z.enum(["none", "timed", "sells_out"]).nullable().optional(),
  /** When it is best: a sunset point at sunset, a show in the evening, a hot walk in the morning; any when it does not matter. */
  best_time: z.enum(["morning", "afternoon", "evening", "sunset", "any"]).nullable().optional(),
  /** Where it can be booked, cheapest first: price as the seller shows it ("€36"). */
  offers: z.array(z.object({ seller: z.string().trim().min(1), price: z.string().trim().min(1) })).max(8).nullable().optional(),
});
export const SuggestionsInput = z.object({ stop_id: z.string().trim().min(1).optional(), items: z.array(z.unknown()).max(50),
  /** A swap job's activity_id: the ideas are alternatives to it (task 19: an unplaced one's alternatives stay unplaced). */ swap_for: z.string().trim().min(1).optional() });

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

/**
 * Add the agent's suggestions as `suggested`, skipping names already present (any status). Each is placed in the days of its
 * stop: `stopId` when given, else the stop worked out from the idea (the trip's only stop, the stop its place names, or the
 * one within 50 km). One with no stop, or no free place, waits under "Ideas not placed yet". The reply says where they went.
 */
export async function addActivitySuggestions(kit: Db, deps: Pick<ActivityDeps, "geocode">, rawItems: unknown[], by: string, stopId?: string,
  /** Leave every idea in "Ideas not placed yet" (alternatives to an idea that is not placed). */ opts: { unplaced?: boolean;
    /** The items are the app's own place search results (route/find.ts): each one's page link and point are kept. An agent's items never set these. */ search?: boolean } = {}): Promise<{ added: number; skipped: number; invalid: number; placed: number; unplaced: number; said: string }> {
  const have = new Set((kit.db.select({ name: activities.name }).from(activities).all() as { name: string }[]).map((a) => a.name.toLowerCase()));
  // A photo that comes with an idea already on the list (live 2026-11-30: 5 of 6 Wayanad ideas had "" from the Wikipedia lookup,
  // one a photo of Bangkok): it fills a missing photo or replaces the lookup's own, never one the agent or a search sent before.
  const photoLater = (name: string, photo: string) => {
    const old = (kit.db.select().from(activities).all() as { id: string; name: string; photo: string | null; photo_by?: string | null }[]).find((a) => a.name.toLowerCase() === name.toLowerCase());
    if (!old || (old.photo && old.photo_by !== "lookup" && old.photo_by !== "page")) return;
    kit.db.update(activities).set({ photo, photo_by: null, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(activities.id, old.id)).run();
    kit.emitChange("activities", old.id, "update", by);
  };
  let added = 0, skipped = 0, invalid = 0, unplaced = 0;
  const rows = routeRowsOf(kit);
  const given = stopId && rows.some((r) => r.id === stopId && r.type === "stop") ? stopId : null;
  const points = given ? new Map() : await stopPoints(rows, deps.geocode);
  const onList: ActivityRow[] = activityRows(kit);
  const placedIn = new Map<string, number>();
  for (const raw of rawItems) {
    const p = SuggestionItem.safeParse(raw);
    if (!p.success) { invalid++; continue; }
    const { name, place, why, duration_min, opening, ticket, offers, best_time } = p.data;
    // Kept as sent: https, and an address that loads as written (the lookup fills only what is still missing).
    const photo = isWebUrl(p.data.photo) && loadsAsGiven(p.data.photo) ? p.data.photo : null;
    if (have.has(name.toLowerCase())) { if (photo) photoLater(name, photo); skipped++; continue; }
    have.add(name.toLowerCase());
    // The place search's own page and point for this place (0.10.0): the point is the place's, so nothing is geocoded.
    const f = opts.search ? (raw as { page?: unknown; lat?: unknown; lng?: unknown }) : {};
    const page = isWebUrl(f.page) ? f.page : null;
    const own = typeof f.lat === "number" && typeof f.lng === "number" && Math.abs(f.lat) <= 90 && Math.abs(f.lng) <= 180 ? { lat: f.lat, lng: f.lng } : null;
    let geo: { lat: number; lng: number } | null = own;
    if (!geo) try { geo = (await deps.geocode?.(place ?? name)) ?? null; } catch { geo = null; }
    const draft: ActivityRow = { id: "new", name, place: place ?? null, lat: geo?.lat ?? null, lng: geo?.lng ?? null, duration_min: duration_min ?? null, opening: opening ?? null, ticket: ticket ?? null, best_time: best_time ?? inferBestTime(name) };
    const sid = given ?? resolveStop(rows, points, draft);
    // Placed with the first choice the app's placement code gives, on the first day of the stop that has one; none: left in the list.
    const at = sid && !opts.unplaced ? firstPlace(kit, draft, sid, onList) : null;
    const row = kit.db.insert(activities).values({ name, place: place ?? null, why, photo, lat: geo?.lat ?? null, lng: geo?.lng ?? null, page, pin_by: own ? "search" : null, source: "agent", status: "suggested", updated_by: by,
      duration_min: duration_min ?? null, opening: opening ? JSON.stringify(opening) : null, ticket: ticket ?? null, offers: offers?.length ? JSON.stringify(offers) : null, day: at?.day ?? null, start: at?.start ?? null, end: at?.end ?? null, stop_id: sid, best_time: draft.best_time ?? null } as any).returning().get() as { id: string };
    if (at && sid) { onList.push({ ...draft, id: row.id, status: "suggested", stop_id: sid, ...at }); placedIn.set(sid, (placedIn.get(sid) ?? 0) + 1); }
    else unplaced++;
    kit.emitChange("activities", row.id, "insert", by);
    added++;
  }
  const placed = rows.filter((r) => r.type === "stop" && placedIn.has(r.id)).map((r) => ({ city: r.place ?? "this stop", n: placedIn.get(r.id)! }));
  return { added, skipped, invalid, placed: added - unplaced, unplaced, said: placedSaid(placed, unplaced, added) };
}

/** True when the latest finished stay search is older than the latest approved activity, so it should be run again. */
export function isStayRunStale(kit: Pick<Kit, "db">): boolean {
  const runs = kit.db.select().from(search_runs).where(and(eq(search_runs.kind, "stay"), eq(search_runs.status, "done"))).all() as { updated_at: string }[];
  if (!runs.length) return false;
  const finished = runs.map((r) => r.updated_at).sort().at(-1)!;
  const approved = (kit.db.select().from(activities).where(eq(activities.status, "approved")).all() as { updated_at: string }[]).map((a) => a.updated_at).sort().at(-1);
  return !!approved && approved > finished;
}
