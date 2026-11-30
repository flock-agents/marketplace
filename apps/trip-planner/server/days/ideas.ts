// Ideas (things to do the agent suggested) and the stop they belong to. An idea sent with no stop_id is given its stop here:
// a one-stop trip's stop, else the stop its place names, else the stop within 50 km of it. It is then placed in that stop's
// days as the placement code says. What cannot be placed shows under its city as "Ideas not placed yet".
import { and, eq, isNotNull, isNull, like, sql } from "drizzle-orm";
import { asks, change_log } from "../db/schema";
import { ANSWER_DEADLINE_MIN } from "../route/deadline";
import type { Kit } from "@flock/app-kit";
import { activities } from "../search/schema";
import { kmBetween, type Point } from "../search/travel";
import type { RouteRow } from "../route/types";
import { activityRows, itemsOn, routeRowsOf, stopData, type ActivityRow, type StopData } from "./data";
import { bestWindow, ceil5, placements, type BestTime } from "./place";
import { fromMin, toMin } from "./time";
import { travelLine } from "./lines";

export const NEAR_KM = 50;
export type Geocode = (q: string) => Promise<Point | null>;
type Db = Pick<Kit, "db" | "emitChange">;
type Idea = { name: string; place?: string | null; lat?: number | null; lng?: number | null };

const stopsOf = (rows: RouteRow[]) => rows.filter((r) => r.type === "stop" && r.place);

/** Each stop's point, from the app's geocoder (cached there); a stop it cannot find has none. */
export async function stopPoints(rows: RouteRow[], geocode?: Geocode): Promise<Map<string, Point>> {
  const out = new Map<string, Point>();
  if (!geocode) return out;
  for (const s of stopsOf(rows)) {
    try { const p = await geocode(s.place!); if (p) out.set(s.id, p); } catch { /* no point for it */ }
  }
  return out;
}

const pointOf = (a: Idea): Point | null => (a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : null);
const words = (s: string) => s.toLowerCase();

/** The stop an idea belongs to: the trip's only stop; the stop its place or name names; the stop within 50 km; else null. */
export function resolveStop(rows: RouteRow[], points: Map<string, Point>, a: Idea): string | null {
  const stops = stopsOf(rows);
  if (stops.length === 1) return stops[0].id;
  const text = words(`${a.place ?? ""} ${a.name}`);
  // A whole-word match that knows letters beyond ASCII ("Zürich", "Kraków"), so an accented edge still counts as a word edge.
  const named = stops.filter((s) => new RegExp(`(?<![\\p{L}\\p{N}])${words(s.place!).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "u").test(text));
  if (named.length === 1) return named[0].id;
  const p = pointOf(a);
  if (!p) return null;
  const near = stops.filter((s) => points.has(s.id)).map((s) => ({ id: s.id, km: kmBetween(p, points.get(s.id)!) })).sort((x, y) => x.km - y.km)[0];
  return near && near.km <= NEAR_KM ? near.id : null;
}

/** The city an idea with no stop shows under: the nearest one (any distance), else the first. */
export function shownUnder(rows: RouteRow[], points: Map<string, Point>, a: Idea): string | null {
  const stops = stopsOf(rows);
  const p = pointOf(a);
  const near = p ? stops.filter((s) => points.has(s.id)).map((s) => ({ id: s.id, km: kmBetween(p, points.get(s.id)!) })).sort((x, y) => x.km - y.km)[0] : undefined;
  return near?.id ?? stops[0]?.id ?? null;
}

/** Time kept clear around the travel on a stop's arrival and leaving days (to reach the stay and settle; to get to the station
 *  or airport): nothing is placed within it. */
export const TRAVEL_BUFFER_MIN = 120;

/** A stop's arrival and leaving days whose travel time is known, each with a blocker for the time that is not free (live 35871:
 *  Hyderabad's one night had no full day, so no idea was ever placed). A day whose leg has no time is left out, as before. */
function travelDays(stop: StopData): Map<string, ActivityRow> {
  const out = new Map<string, ActivityRow>();
  const i = stop.rows.findIndex((r) => r.id === stop.stop.id);
  const before = stop.rows.slice(0, i).reverse().find((r) => r.type === "leg");
  const after = stop.rows.slice(i + 1).find((r) => r.type === "leg");
  const first = stop.days[0], last = stop.days[stop.days.length - 1];
  if (stop.days.length < 2) return out;
  const timeOf = (iso: string | null | undefined, day: string) => (iso && iso.length > 10 && iso.slice(0, 10) === day ? toMin(iso.slice(11, 16)) : null);
  const block = (id: string, start: number, end: number): ActivityRow => ({ id, name: id === "arrive" ? "Arriving" : "Leaving", status: "kept", start: fromMin(start), end: fromMin(end) } as ActivityRow);
  const arrive = timeOf(before?.arrive_at, first);
  if (arrive != null) out.set(first, block("arrive", 0, Math.min(arrive + TRAVEL_BUFFER_MIN, 23 * 60 + 59)));
  const leave = timeOf(after?.depart_at, last);
  if (leave != null) out.set(last, block("leave", Math.max(leave - TRAVEL_BUFFER_MIN, 0), 23 * 60 + 59));
  return out;
}

/** The first free place the placement code gives in the stop's days, trying the emptiest day first (so several ideas spread
 *  over the stay instead of filling one day), or null. `onList` is what is on the days already. The stop's full days come
 *  first; then its arrival and leaving days, in their free time only, when the travel's times are known. */
export function firstPlace(kit: Pick<Kit, "db">, a: ActivityRow, stopId: string, onList: ActivityRow[]): { day: string; start: string; end: string } | null {
  const stop = stopData(kit, stopId);
  if (!stop) return null;
  const stay = stop.stay?.lat != null && stop.stay.lng != null ? { lat: stop.stay.lat, lng: stop.stay.lng } : null;
  // The full days need no times; a travel day only with its travel time known (the placement code would otherwise put an idea
  // before the arrival or across check-out).
  const full = stop.days.slice(1, -1);
  const travel = travelDays(stop);
  const busy = (d: string) => itemsOn(onList, d).length;
  const order = [...[...full].sort((x, y) => busy(x) - busy(y) || x.localeCompare(y)), ...[...travel.keys()].sort((x, y) => busy(x) - busy(y) || x.localeCompare(y))];
  const allowed = new Set(order);
  const itemsFor = (d: string) => { const b = travel.get(d); return b ? [...itemsOn(onList, d), b] : itemsOn(onList, d); };
  for (const d of order) {
    const others = order.filter((x) => x !== d).map((x) => ({ day: x, items: itemsFor(x) }));
    const first = placements(a, d, null, itemsFor(d), stay, others)[0];
    if (first && !first.replaces && allowed.has(first.day ?? d)) return { day: first.day ?? d, start: first.start, end: first.end };
  }
  return null;
}

const sampleIds = (kit: Pick<Kit, "flagSamples">, rows: ActivityRow[]) => new Set(kit.flagSamples("activities", rows as any[]).filter((r) => r._sample).map((r) => r.id));

const waitingWhere = () => and(eq(activities.status, "suggested"), isNull(activities.stop_id), isNull(activities.day));

/**
 * Ideas the agent sent before they were given a stop (suggested, no stop, no day): each gets its stop and, when one is free,
 * a place in its days. Written once: a resolved idea has its stop from then on, so it is never placed again by the app, and
 * nothing the person placed (it has a day) or sent back to the list (it has its stop) is touched. Sample ideas are left.
 *
 * Two reads can run at once (the stop points may wait on the geocoder's network), and the person may keep, move or remove an
 * idea meanwhile. So the only wait comes first; then, in one transaction, the waiting ideas and what is on the days are read
 * fresh, and each write still requires the idea to be waiting: one the other read or the person got to first is skipped.
 */
export async function placeWaiting(kit: Db & Pick<Kit, "flagSamples" | "sqlite">, geocode?: Geocode, by = "app"): Promise<number> {
  const any = kit.db.select({ id: activities.id }).from(activities).where(waitingWhere()).get();
  if (!any) return 0;
  const points = await stopPoints(routeRowsOf(kit), geocode);
  const done = kit.sqlite.transaction(() => {
    const rows = routeRowsOf(kit);
    const waiting = kit.db.select().from(activities).where(waitingWhere()).all() as ActivityRow[];
    const samples = sampleIds(kit, waiting);
    const onList = activityRows(kit);
    const ids: string[] = [];
    for (const a of waiting) {
      if (samples.has(a.id)) continue;
      const stopId = resolveStop(rows, points, a);
      if (!stopId) continue;
      const at = firstPlace(kit, { ...a, opening: onList.find((x) => x.id === a.id)?.opening ?? null }, stopId, onList);
      const res = kit.db.update(activities).set({ stop_id: stopId, ...(at ?? {}), updated_at: new Date().toISOString(), updated_by: by } as any)
        .where(and(eq(activities.id, a.id), waitingWhere())).run() as unknown as { changes?: number } | undefined;
      if (!res?.changes) continue;
      if (at) onList.push({ ...a, ...at, stop_id: stopId });
      ids.push(a.id);
    }
    return ids;
  })();
  for (const id of done) kit.emitChange("activities", id, "update", by);
  return done.length;
}

const mustDoWhere = () => and(eq(activities.status, "approved"), eq(activities.source, "family"), isNull(activities.stop_id), isNull(activities.day));
/** A road's pace for a day trip's travel time (a family by car or taxi on Indian and European roads alike: a plain guess). */
const ROAD_KMH = 40;
/** A must-do's point farther than this from every stop is not believed (a generic name found elsewhere in the world). */
export const PLAUSIBLE_KM = 300;
/** The travel-time note for a must-do farther than NEAR_KM from its stop: "About 91 km from Alleppey: allow around 2.5 hours
 *  each way by road." Hours to the nearest half. */
export function travelNote(km: number, place: string): string {
  const h = Math.max(0.5, Math.round((km / ROAD_KMH) * 2) / 2);
  return `About ${Math.round(km)} km from ${place}: allow around ${h} hour${h === 1 ? "" : "s"} each way by road.`;
}

/**
 * The family's own must-dos (approved, from the family, with no stop and no day) get a day before anything else does (live
 * 35871: "Jatayu rope car" was saved with no day while the app's suggestions filled the days). Each goes to its stop (the
 * only one, the one its name names, the one within 50 km) or else the nearest stop, on the emptiest full day; one farther
 * than 50 km from its stop says the travel time in its why. One with no free place yet is left to try again next time.
 */
export async function placeMustDos(kit: Db & Pick<Kit, "flagSamples" | "sqlite">, geocode?: Geocode, by = "app"): Promise<number> {
  const first = kit.db.select().from(activities).where(mustDoWhere()).all() as ActivityRow[];
  if (!first.length) return 0;
  const rows0 = routeRowsOf(kit);
  if (!stopsOf(rows0).length) return 0;
  const points = await stopPoints(rows0, geocode);
  const pins = new Map<string, Point>();
  // A point is believed only near the trip (live run 3: "beach visit" geocoded to a street 15,000 km away): within PLAUSIBLE_KM
  // of some stop. The must-do is asked for near each stop first ("beach visit, Varkala"), then by its own name.
  const near = (p: Point | null | undefined) => !!p && [...points.values()].some((s) => kmBetween(p, s) <= PLAUSIBLE_KM);
  const ask = async (q: string) => { try { return (await geocode?.(q)) ?? null; } catch { return null; } };
  for (const a of first) {
    if (a.lat != null && a.lng != null) continue;
    const q = a.place ?? a.name;
    let pin: Point | null = null;
    for (const s of stopsOf(rows0)) { const p = await ask(`${q}, ${s.place}`); if (near(p)) { pin = p; break; } }
    if (!pin) { const p = await ask(q); if (near(p)) pin = p; }
    if (pin) pins.set(a.id, pin);
  }
  const done = kit.sqlite.transaction(() => {
    const rows = routeRowsOf(kit);
    const waiting = kit.db.select().from(activities).where(mustDoWhere()).all() as ActivityRow[];
    const samples = sampleIds(kit, waiting);
    const onList = activityRows(kit);
    const ids: string[] = [];
    for (const a0 of waiting) {
      if (samples.has(a0.id)) continue;
      const pin = pins.get(a0.id);
      const a: ActivityRow = { ...a0, ...(pin && { lat: pin.lat, lng: pin.lng }), opening: onList.find((x) => x.id === a0.id)?.opening ?? null };
      const stopId = resolveStop(rows, points, a) ?? shownUnder(rows, points, a);
      if (!stopId) continue;
      const at = firstPlace(kit, a, stopId, onList);
      if (!at) continue;
      const p = pointOf(a), sp = points.get(stopId);
      const km = p && sp ? kmBetween(p, sp) : null;
      const place = rows.find((r) => r.id === stopId)?.place ?? "the stop";
      const why = km != null && km > NEAR_KM && !(a0 as { why?: string | null }).why ? travelNote(km, place) : undefined;
      const res = kit.db.update(activities).set({ stop_id: stopId, ...at, ...(pin && { lat: pin.lat, lng: pin.lng }), ...(why && { why }), updated_at: new Date().toISOString(), updated_by: by } as any)
        .where(and(eq(activities.id, a0.id), mustDoWhere())).run() as unknown as { changes?: number } | undefined;
      if (!res?.changes) continue;
      onList.push({ ...a, ...at, stop_id: stopId });
      ids.push(a0.id);
    }
    return ids;
  })();
  for (const id of done) kit.emitChange("activities", id, "update", by);
  return done.length;
}

/** A best time the name makes plain (an older idea sent before ideas carried one): only a sunset, nothing else is guessed. */
export const inferBestTime = (name: string): BestTime | null => (/(?<![\p{L}])sunsets?(?![\p{L}])/iu.test(name) ? "sunset" : null);

/** True when the person moved or replaced this activity through the app (their edits are logged as theirs): an entry naming
 *  it exactly as the activity or the one replaced (the LIKE only narrows, with its wildcards escaped). */
const touchedByPerson = (kit: Pick<Kit, "db">, id: string) => {
  const pattern = `%"${id.replace(/[\\%_]/g, (c) => `\\${c}`)}"%`;
  const rows = kit.db.select({ what: change_log.what }).from(change_log).where(and(eq(change_log.actor, "person"), sql`${change_log.what} LIKE ${pattern} ESCAPE '\\'`)).all() as { what: string }[];
  return rows.some((r) => { try { const w = JSON.parse(r.what); return w.activity === id || w.replaces === id; } catch { return false; } });
};

/**
 * Best times on ideas already in the days (owner 2026-11-29), once:
 * - an idea with no best time whose name says sunset gets "sunset" (nothing else is guessed);
 * - an idea the app placed (still suggested, never moved by the person) whose start does not fit its best time is moved to
 *   the first place that does in its stop's full days; with none it stays where it is.
 * Same care as placeWaiting: one transaction over fresh rows, and each write requires the row unchanged since it was read.
 */
export function fitBestTimes(kit: Db & Pick<Kit, "sqlite" | "flagSamples">, by = "app"): string[] {
  return kit.sqlite.transaction(() => {
    const changed: string[] = [];
    const named = kit.db.select().from(activities).where(and(isNull(activities.best_time), like(activities.name, "%unset%"))).all() as ActivityRow[];
    const namedSamples = sampleIds(kit, named);
    for (const a of named) {
      if (namedSamples.has(a.id)) continue; // the template's sample rows stay as they are
      const b = inferBestTime(a.name);
      if (!b) continue;
      const r = kit.db.update(activities).set({ best_time: b } as any).where(and(eq(activities.id, a.id), isNull(activities.best_time))).run() as unknown as { changes?: number } | undefined;
      if (r?.changes) changed.push(a.id);
    }
    const onList = activityRows(kit);
    const samples = sampleIds(kit, onList);
    const placed = onList.filter((a) => !samples.has(a.id) && a.status === "suggested" && a.best_time && a.best_time !== "any" && a.day && a.start && a.stop_id);
    for (const a of placed) {
      const stop = stopData(kit, a.stop_id!);
      if (!stop) continue;
      const stay = stop.stay?.lat != null && stop.stay.lng != null ? { lat: stop.stay.lat, lng: stop.stay.lng } : null;
      const w = bestWindow(a, a.day!, stay);
      if (!w || (toMin(a.start!) >= w[0] && toMin(a.start!) < w[1])) continue;
      if (touchedByPerson(kit, a.id)) continue;
      const others = onList.filter((x) => x.id !== a.id);
      const at = firstPlace(kit, a, a.stop_id!, others);
      if (!at) continue;
      const r = kit.db.update(activities).set({ ...at, updated_at: new Date().toISOString(), updated_by: by } as any)
        .where(and(eq(activities.id, a.id), eq(activities.status, "suggested"), eq(activities.day, a.day!), eq(activities.start, a.start!), isNotNull(activities.stop_id))).run() as unknown as { changes?: number } | undefined;
      if (!r?.changes) continue;
      Object.assign(a, at);
      if (!changed.includes(a.id)) changed.push(a.id);
    }
    return changed;
  })();
}

const DAY_END_MIN = 22 * 60;

/**
 * Make each day's app-placed ideas feasible, once (owner 2026-11-29): an idea the app placed (still suggested, never moved by
 * the person, not being booked) that starts before the thing before it ends plus the way there is moved later, to that time
 * rounded up to 5 min, keeping its length. If it then no longer fits (past its best-time window or the day's end, or into the
 * way to a fixed thing after it) it goes back to "Ideas not placed yet", keeping its stop. The person's own and kept things
 * are never moved (the timeline marks a tight change between them). One transaction; each write requires the row unchanged.
 * A day that is already feasible is not written, so a second read changes nothing.
 */
export function respaceDays(kit: Db & Pick<Kit, "sqlite" | "flagSamples">, by = "app"): string[] {
  return kit.sqlite.transaction(() => {
    const changed: string[] = [];
    const placed = activityRows(kit).filter((a) => a.day && a.start) as (ActivityRow & { booking_at?: string | null })[];
    const samples = sampleIds(kit, placed);
    const len = (a: ActivityRow) => (a.end ? toMin(a.end) - toMin(a.start!) : a.duration_min ?? 90);
    const way = (x: ActivityRow, y: ActivityRow) => (pointOf(x) && pointOf(y) ? travelLine(pointOf(x)!, pointOf(y)!).minutes : 0);
    const movable = (a: (typeof placed)[number]) => !samples.has(a.id) && a.status === "suggested" && !a.booked && !a.booking_at && !touchedByPerson(kit, a.id);
    const endM = (a: ActivityRow) => toMin(a.start!) + len(a);
    for (const day of [...new Set(placed.map((a) => a.day!))]) {
      const list = placed.filter((a) => a.day === day).sort((x, y) => toMin(x.start!) - toMin(y.start!));
      // The earlier thing that ends last (a long one may still run past a short one that started after it).
      let prev: ActivityRow | null = null;
      const keep = (a: ActivityRow) => { if (!prev || endM(a) > endM(prev)) prev = a; };
      for (let k = 0; k < list.length; k++) {
        const a = list[k];
        if (a.day !== day) continue; // moved to another day earlier in this pass
        const need = prev ? ceil5(endM(prev) + way(prev, a)) : 0;
        if (!prev || toMin(a.start!) >= need || !movable(a)) { keep(a); continue; }
        const s0 = need, e0 = s0 + len(a);
        const stop = a.stop_id ? stopData(kit, a.stop_id) : null;
        const stay = stop?.stay?.lat != null && stop.stay.lng != null ? { lat: stop.stay.lat, lng: stop.stay.lng } : null;
        const w = bestWindow(a, day, stay);
        const next = list.slice(k + 1).find((x) => !movable(x as any));
        // A leaving day ends where its travel buffer starts (2 hours before the departure), not at the day's end.
        const leave = stop ? travelDays(stop).get(day) : undefined;
        const dayEnd = leave?.id === "leave" ? Math.min(DAY_END_MIN, toMin(leave.start!)) : DAY_END_MIN;
        const fits = e0 <= dayEnd && (!w || s0 < w[1]) && (!next || e0 + way(a, next) <= toMin(next.start!));
        // No room later that day: another full day of its stop with room, before giving up to the list.
        const elsewhere = !fits && a.stop_id ? firstPlace(kit, a, a.stop_id, placed.filter((x) => x.id !== a.id && x.day)) : null;
        const patch = fits ? { start: fromMin(s0), end: fromMin(e0) } : elsewhere ? { day: elsewhere.day, start: elsewhere.start, end: elsewhere.end } : { day: null, start: null, end: null };
        const r = kit.db.update(activities).set({ ...patch, updated_at: new Date().toISOString(), updated_by: by } as any)
          .where(and(eq(activities.id, a.id), eq(activities.status, "suggested"), eq(activities.day, day), eq(activities.start, a.start!))).run() as unknown as { changes?: number } | undefined;
        if (!r?.changes) { keep(a); continue; }
        changed.push(a.id);
        Object.assign(a, patch);
        if (fits) keep(a);
      }
    }
    return changed;
  })();
}

/** The ideas shown under one city as "Ideas not placed yet": suggested or kept, not on a day, this city's (by their stop, or
 *  shown under it when they have none). Sample ideas never show. */
export async function ideasFor(kit: Pick<Kit, "db" | "flagSamples">, stopId: string, geocode?: Geocode) {
  const rows = routeRowsOf(kit);
  const loose = activityRows(kit).filter((a) => !a.day && (a.status === "suggested" || a.status === "kept"));
  if (!loose.length) return [];
  const samples = sampleIds(kit, loose);
  const onRoute = (id?: string | null) => !!id && rows.some((r) => r.type === "stop" && r.id === id);
  const needPoints = loose.some((a) => !onRoute(a.stop_id));
  const points = needPoints ? await stopPoints(rows, geocode) : new Map<string, Point>();
  return loose
    .filter((a) => !samples.has(a.id) && (onRoute(a.stop_id) ? a.stop_id : shownUnder(rows, points, a)) === stopId)
    .map((a) => ({ id: a.id, name: a.name, ...(a.place && { place: a.place }), ...(a.why && { why: a.why }), ...(a.photo && { photo: a.photo }), state: a.status === "kept" ? "kept" as const : "suggested" as const }));
}

/** The reply to suggest_activities: how many were placed and where, and how many wait in the list. */
export function placedSaid(placed: { city: string; n: number }[], unplaced: number, added: number): string {
  if (!added) return "Nothing new to add: every idea is already on the list.";
  const parts = placed.filter((p) => p.n > 0);
  const where = parts.map((p, i) => (i === 0 ? `${p.n} on the days in ${p.city}` : `${p.n} in ${p.city}`));
  const list = where.length > 1 ? `${where.slice(0, -1).join(", ")} and ${where.at(-1)}` : where[0];
  const rest = unplaced ? `${unplaced} ${unplaced === 1 ? "is" : "are"} under 'Ideas not placed yet'` : "";
  if (!list) return `${rest[0].toUpperCase()}${rest.slice(1)} in Places & days.`;
  return `Placed ${list}${rest ? `; ${rest}` : ""}.`;
}

/**
 * True when ideas just sent are alternatives to an idea that is not on a day (its Ideas button, task 19): they then go to
 * "Ideas not placed yet" beside it, never onto a day. The agent names the idea (`swap_for`); one that does not, while an
 * Ideas ask on an unplaced idea of the same stop is still pending, is read the same way. A placed activity's swap is placed.
 */
export function swapStaysUnplaced(kit: Pick<Kit, "db">, o: { stopId?: string; swapFor?: string }, now = new Date()): boolean {
  const row = (id: string) => kit.db.select().from(activities).where(eq(activities.id, id)).get() as { day?: string | null; stop_id?: string | null } | undefined;
  if (o.swapFor) { const a = row(o.swapFor); return !!a && !a.day; }
  if (!o.stopId) return false;
  const live = (kit.db.select().from(asks).where(like(asks.key, "swap:%")).all() as { key: string; asked_at: string }[])
    .filter((x) => now.getTime() < Date.parse(x.asked_at) + ANSWER_DEADLINE_MIN * 60_000);
  return live.some((x) => { const a = row(x.key.slice(5)); return !!a && !a.day && a.stop_id === o.stopId; });
}
