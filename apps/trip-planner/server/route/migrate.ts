// An installed copy from before the route (0.2.0 and earlier) keeps its trip: the old timeline `stops`, the brief's dates and
// the old stay options become a route (start, leg, stop(s), leg, end) built through setRoute, with every booking attached to
// the row it belongs to as booked. Nothing old is deleted or edited: the timeline entries keep their booking links, so a booking
// is never dropped. Runs at app start (server/index.ts, right after the kit's schema push); once done it never runs again.
import { and, asc, eq, isNull, ne } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { stops as timeline, route_rows, change_log, brief, candidates } from "../db/schema";
import { samePlace } from "../search/brief";
import { setRouteIn, logChange } from "./ops";
import { stopDates, currentDates } from "./nights";
import type { RouteMode, RouteRow } from "./types";

type Db = Pick<Kit, "db" | "sqlite" | "emitChange">;
const BY = "app:migration";
const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const nightsBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);
const MODES: Record<string, RouteMode> = { flight: "fly", train: "train", transit: "drive" };

/** Rows the kit marked as the template's samples: they are not the person's trip. */
const sampleIds = (kit: Db, table: string): Set<string> =>
  new Set((kit.sqlite.query("SELECT row_id FROM _samples WHERE table_name = ?").all(table) as { row_id: string }[]).map((r) => r.row_id));

export type Migrated = { migrated: false; why: string } | { migrated: true; stops: string[]; booked: number };

/** Never throws: a migration that fails is logged and the app starts as it was (empty route, old timeline intact); the next start retries. */
export function migrateOldCopy(kit: Db): Migrated {
  try { return migrate(kit); } catch (e) {
    console.warn(`[trip-planner] migrating the old trip to a route failed, will retry on next start: ${(e as Error).message}`);
    return { migrated: false, why: `failed: ${(e as Error).message}` };
  }
}

function migrate(kit: Db): Migrated {
  if (kit.db.select({ id: route_rows.id }).from(route_rows).limit(1).all().length) return { migrated: false, why: "has a route" };
  if ((kit.db.select({ what: change_log.what }).from(change_log).all() as { what: string }[]).some((r) => r.what.includes('"op":"migrated"'))) return { migrated: false, why: "already migrated" };

  const samples = sampleIds(kit, "stops"), candSamples = sampleIds(kit, "candidates");
  const entries = (kit.db.select().from(timeline).where(ne(timeline.status, "cancelled")).orderBy(asc(timeline.day), asc(timeline.time)).all() as any[]).filter((e) => !samples.has(e.id));
  const oldOptions = (kit.db.select().from(candidates).where(and(isNull(candidates.row_id), eq(candidates.kind, "stay"))).all() as any[]).filter((c) => !candSamples.has(c.id));
  const hasOld = entries.length > 0 || (kit.db.select({ id: candidates.id }).from(candidates).where(isNull(candidates.row_id)).all() as { id: string }[]).some((c) => !candSamples.has(c.id));
  if (!hasOld) return { migrated: false, why: "nothing old to migrate" };

  const b = kit.db.select().from(brief).limit(1).get() as any;
  const days = entries.flatMap((e) => [e.day, e.end_day].filter(Boolean) as string[]).sort();
  const stays = entries.filter((e) => e.kind === "stay");
  const allTravel = entries.filter((e) => MODES[e.kind]);
  const addDays = (d: string, n: number) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);

  type Place = { place: string; nights: number | null; starts: string | null; ends: string | null };
  /** Everything the route is built from, given the travel entries that count (the trip's dates, stops, nights and end places). */
  const plan = (travel: any[]) => {
    const first = travel[0], last = travel[travel.length - 1];
    // The trip runs from the first departure to the last arrival; with no travel entries, the brief's dates, else the entries'.
    const startDate: string | null = first?.day ?? b?.start_date ?? days[0] ?? null;
    const endDate: string | null = last ? (last.end_day ?? last.day) : (b?.end_date ?? days[days.length - 1] ?? null);
    if (!startDate || !endDate || nightsBetween(startDate, endDate) < 1) return { why: "no usable trip dates" } as const;
    const trip = nightsBetween(startDate, endDate);
    // One stop per distinct place the person stays at; a copy with at most one stay is the brief's place.
    const places: Place[] = [];
    for (const s of stays) if (!places.some((p) => samePlace(p.place, s.place))) places.push({ place: s.place ?? s.title, nights: s.end_day ? Math.max(1, nightsBetween(s.day, s.end_day)) : null, starts: s.day, ends: s.end_day ?? null });
    if (places.length < 2) {
      const only = b?.place ?? places[0]?.place; if (!only) return { why: "no place" } as const;
      // Its nights: the stay's own dates, else from the arriving leg's arrival to the leaving leg's departure, else the whole trip.
      const arrive = first ? (first.end_day ?? first.day) : null, leave = travel.length > 1 ? last.day : null;
      const own = places[0]?.nights ?? (arrive && leave && nightsBetween(arrive, leave) >= 1 ? nightsBetween(arrive, leave) : null);
      places.splice(0, places.length, { place: only, nights: own, starts: places[0]?.starts ?? arrive, ends: places[0]?.ends ?? leave });
    }
    // One stop keeps its own nights (the whole trip when unknown, never more); several keep theirs, or share the trip evenly when those do not fit.
    const sum = places.reduce((n, p) => n + (p.nights ?? 0), 0);
    const even = (i: number) => Math.max(1, Math.floor(trip / places.length)) + (i === places.length - 1 ? Math.max(0, trip - Math.floor(trip / places.length) * places.length) : 0);
    const keep = places.length > 1 && places.every((p) => p.nights) && sum <= trip;
    const nights = places.length === 1 ? [Math.min(trip, places[0].nights ?? trip)] : places.map((p, i) => (keep ? p.nights! : even(i)));
    // Where the trip starts and ends: the first ride's from place and the last one's to place; never "Home" when either is known.
    const startPlace = first?.place || b?.from_place || last?.to_place || "Home";
    const endPlace = last?.to_place || startPlace;
    // A ride's leg: the one after as many stops as are over by its day (a stay's own end day when it has one, else the plan's).
    let planned = startDate;
    const over = places.map((p, i) => { planned = addDays(planned, nights[i]); return p.ends ?? planned; });
    const legIndex = (e: any) => over.filter((end) => end <= e.day).length;
    return { startDate, endDate, places, nights, startPlace, endPlace, legIndex } as const;
  };
  // Several rides on one leg (a cab, then a flight): flight and train win over a cab, a booked one over an open one, then the earlier.
  const rank = (e: any) => (MODES[e.kind] === "drive" ? 2 : 0) + (e.booking_id ? 0 : 1);
  const first = plan(allTravel);
  if ("why" in first) return { migrated: false, why: String(first.why) };
  const bestByLeg = new Map<number, any>();
  for (const e of allTravel) { const i = first.legIndex(e), cur = bestByLeg.get(i); if (!cur || rank(e) < rank(cur)) bestByLeg.set(i, e); }
  const winners = allTravel.filter((e) => [...bestByLeg.values()].includes(e));
  const dropped = allTravel.filter((e) => !winners.includes(e));
  const p = plan(winners);
  if ("why" in p) return { migrated: false, why: String(p.why) };
  const { startDate, endDate, places, nights, startPlace, endPlace } = p;

  // One transaction for the route, the attachments and the marker: a failure anywhere leaves no route, and the next start retries.
  const out = kit.sqlite.transaction((): Migrated => {
  const made = setRouteIn(kit as any, { start: { place: startPlace, date: startDate }, stops: places.map((p, i) => ({ place: p.place, nights: nights[i] })), end: { place: endPlace, date: endDate } }, "agent", BY, { log: false });
  if (!made.ok) return { migrated: false, why: made.say };

  const read = () => (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);
  const rows = read();
  const stopRows = rows.filter((r) => r.type === "stop"), legs = rows.filter((r) => r.type === "leg");
  const spans = stopDates(rows, startDate, endDate);
  const touch = (id: string, patch: Record<string, unknown>) => {
    kit.sqlite.prepare(`UPDATE route_rows SET ${Object.keys(patch).map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...Object.values(patch) as any[], new Date().toISOString(), BY, id);
    kit.emitChange("route_rows", id, "update", BY);
  };
  const held = new Set<string>(), withOptions = new Set<string>(), legEntry = new Map<string, any>();
  let booked = 0, skipped = 0;
  const stopFor = (e: any) => stopRows.length === 1 ? stopRows[0] : stopRows.find((s) => samePlace(s.place, e.place ?? e.title));
  const legFor = (e: any) => legs[p.legIndex(e)];
  {
    for (const e of entries.filter((x) => !dropped.includes(x))) {
      if (e.kind === "stay") {
        if (!e.booking_id) continue;
        const stop = stopFor(e);
        if (!stop || held.has(stop.id)) { skipped++; continue; }
        held.add(stop.id); touch(stop.id, { status: "done", booking_id: e.booking_id }); booked++;
      } else if (MODES[e.kind]) {
        const leg = legFor(e);
        if (!leg || legEntry.has(leg.id)) { if (e.booking_id) skipped++; continue; }
        legEntry.set(leg.id, e);
        const depart_at = e.time ? `${e.day}T${e.time}` : e.day;
        const arrive_at = e.end_day || e.end_time ? `${e.end_day ?? e.day}${e.end_time ? `T${e.end_time}` : ""}` : null;
        if (e.booking_id) { held.add(leg.id); booked++; touch(leg.id, { status: "done", booking_id: e.booking_id, mode: MODES[e.kind], depart_at, arrive_at: arrive_at ?? depart_at }); }
        else touch(leg.id, { mode: MODES[e.kind], depart_at, arrive_at });
      }
    }
    // A leg between two stays with no ride of its own leaves the first stay's end day and arrives on the next one's start day, so the nights hold.
    legs.forEach((leg, i) => {
      if (legEntry.has(leg.id) || i === 0 || i === legs.length - 1) return;
      const from = places[i - 1].ends, to = places[i].starts;
      if (from && to) touch(leg.id, { depart_at: from, arrive_at: to });
    });
    // Options are filed for the dates the rows have now, so they are not stale.
    const now = read();
    const datesOf = (id: string) => currentDates(now, now.find((r) => r.id === id)!);
    // An unbooked ride with its departure and arrival times is the leg's chosen option ("to book"): built from the old entry, no price or link invented.
    for (const [legId, e] of legEntry) {
      const leg = now.find((r) => r.id === legId)!;
      if (e.booking_id || !e.time || !e.end_time || (e.kind !== "train" && e.kind !== "flight")) continue;
      const trip = { number: e.number ?? undefined, carrier: e.title, from: e.place, to: e.to_place, depart_at: leg.depart_at, arrive_at: leg.arrive_at };
      const c = kit.db.insert(candidates).values({ row_id: legId, for_dates: datesOf(legId), kind: e.kind, key: `migrated:${e.id}`, name: e.title, offers: "[]", trip: JSON.stringify(trip), state: "shown", updated_by: BY } as any).returning().get() as { id: string };
      kit.emitChange("candidates", c.id, "insert", BY);
      touch(legId, { status: "book", chosen_id: c.id });
    }
    // The old stay options go to the stop for the same place (the only stop, on most copies).
    for (const c of oldOptions) {
      const stop = stopFor({ place: c.name });
      if (!stop) continue;
      kit.sqlite.prepare("UPDATE candidates SET row_id = ?, for_dates = ?, stale = 0 WHERE id = ?").run(stop.id, datesOf(stop.id), c.id);
      kit.emitChange("candidates", c.id, "update", BY);
      withOptions.add(stop.id);
    }
    // A stop given the old options shows them (options), unless its stay is booked; one waiting on its legs reads later on GET.
    for (const id of withOptions) if (!held.has(id)) touch(id, { status: "options" });
    if (dropped.length) console.warn(`[trip-planner] migration: ${dropped.length} ride(s) share a leg with a better one and stay on the old timeline only: ${dropped.map((e) => e.title).join("; ")}`);
    if (skipped) console.warn(`[trip-planner] migration: ${skipped} booking(s) share a row with another and stay on the old timeline only`);
    logChange(kit, "agent", { op: "migrated", places: places.map((p) => p.place), start: startDate, end: endDate, ...(dropped.length && { dropped: dropped.map((e) => e.title) }) }, BY);
  }
  return { migrated: true, stops: places.map((p) => p.place), booked };
  })();
  return out;
}
