// The watch: daily, the app picks the flights and waitlisted trains worth looking up; about 3 hours before each flight, a
// one-off job looks that flight up (watch-soon.ts). Either wakes the agent only when there are some. The agent looks each one up and calls record_status; the app
// answers what changed, as facts: whether, what and how to tell the family is the agent's.
import { desc, eq, gte, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import type { RoutineContext } from "@flock/app-sdk";
import { bookings, status_checks, stops, CHECK_STATUSES } from "./db/schema";
import { DATE_TIME } from "./bookings";
import { hhmm } from "./format";
import type { StopRow } from "./gaps";

export const WATCH_ROUTINE = "trip-watch";
/** The wake message: the platform puts the routine's manifest prompt (flock.app.json "routines") before it. */
export const WATCH_MESSAGE = "Bookings to check are below.";

type BookingRow = typeof bookings.$inferSelect;
export type Due = { booking_id: string; stop_id: string; number: string; from: string; to: string; depart_at: string; provider: string; ref: string; seat_status?: string };
export type StatusInput = { stop_id: string; status: (typeof CHECK_STATUSES)[number]; depart_at?: string; arrive_at?: string; gate?: string; seat_status?: string };
/** What a check changed, as facts. `about`: which journey. `arrives` only as the look-up reported it; with none reported,
 *  `late_for_check_in` is worked out from the delay and says so. Times are local, "YYYY-MM-DD HH:MM". */
export type Change = { what: "cancelled" } | { what: "time"; leaves: string; was: string; arrives?: string; late_for_check_in?: { stay: string; check_in: string; if_the_flight_takes_as_long?: true } }
  | { what: "seat"; now: string; was: string | null } | { what: "gate"; gate: string };
export type StatusResult = { ok: true; changed: boolean; about?: { journey: string; from: string | null; to: string | null; date: string }; changes?: Change[] } | { ok: false; say: string };

const WINDOW_MIN = 72 * 60;
const GATE_MIN = 6 * 60;
/** The soon check: flights leaving in more than 2h and at most 4h, not looked up in the last 2h; its job is armed 3h before. */
const SOON_FROM_MIN = 2 * 60;
const SOON_TO_MIN = 4 * 60;
const SOON_LEAD_MIN = 3 * 60;
const RECHECK_MS = 2 * 60 * 60 * 1000;
/** Minutes of a local `YYYY-MM-DDTHH:MM`, read as if UTC: both sides of a comparison are in the same zone. */
const minutes = (dt: string) => Date.parse(`${dt}:00Z`) / 60000;
const departOf = (s: StopRow) => `${s.day}T${s.time ?? "23:59"}`;
/** `YYYY-MM-DDTHH:MM` of a minute count from `minutes`. */
const fromMinutes = (m: number) => new Date(m * 60000).toISOString().slice(0, 16);
const spaced = (dt: string) => dt.replace("T", " ");
/** A seat status as IRCTC writes it any way: "cnf/b2-34" and "CNF B2 34" are the same seat. */
const seatKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[\s/-]+/g, " ").trim();
const waitlisted = (seat: string | null) => !!seat && /^(WL|RAC)/i.test(seat.trim());

/** Local wall-clock now (`YYYY-MM-DDTHH:MM`) in the time zone `tz`; an unknown zone reads as Asia/Kolkata. */
export function localNow(tz: string, at: Date = new Date()): string {
  const fmt = (zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  let s: string;
  try { s = fmt(tz || "Asia/Kolkata"); } catch { s = fmt("Asia/Kolkata"); }
  return s.replace(" ", "T");
}

/** The instant (ISO) of the local wall-clock time `local` (`YYYY-MM-DDTHH:MM`) in the time zone `tz` (as localNow reads it). */
export function instantOf(local: string, tz: string): string {
  const wall = Date.parse(`${local}:00Z`);
  let at = wall;
  // Twice: the zone's offset at the first guess may differ from the one at the answer (a clock change between them).
  for (let i = 0; i < 2; i++) at = wall - (Date.parse(`${localNow(tz, new Date(at))}:00Z`) - at);
  return new Date(at).toISOString();
}

/** What to look up now: booked flights leaving in the next 72h, and booked trains not yet left still on WL or RAC. Pure. */
export function dueChecks(all: StopRow[], allBookings: BookingRow[], now: string): Due[] {
  const byId = new Map(allBookings.map((b) => [b.id, b]));
  const t = minutes(now);
  const due: Due[] = [];
  for (const s of all) {
    const b = s.booking_id ? byId.get(s.booking_id) : undefined;
    if (!b || b.status === "cancelled" || s.status === "cancelled") continue;
    const dep = minutes(departOf(s));
    const pick = (s.kind === "flight" && s.time !== null && dep >= t && dep <= t + WINDOW_MIN)
      || (s.kind === "train" && dep > t && waitlisted(s.seat_status));
    if (pick) due.push(dueOf(s, b));
  }
  return due.sort((a, b) => a.depart_at.localeCompare(b.depart_at));
}

const dueOf = (s: StopRow, b: BookingRow): Due => ({ booking_id: b.id, stop_id: s.id, number: s.number ?? "", from: s.place ?? "", to: s.to_place ?? "",
  depart_at: departOf(s), provider: b.provider, ref: b.ref, ...(s.seat_status ? { seat_status: s.seat_status } : {}) });

/** What to look up shortly before departure: booked flights leaving in more than 2h and at most 4h, skipping a stop in
 *  `checkedRecently` (looked up in the last 2h, by either routine). Pure. */
export function soonChecks(all: StopRow[], allBookings: BookingRow[], checkedRecently: Set<string>, now: string): Due[] {
  const byId = new Map(allBookings.map((b) => [b.id, b]));
  const t = minutes(now);
  const due: Due[] = [];
  for (const s of all) {
    const b = s.booking_id ? byId.get(s.booking_id) : undefined;
    if (!b || b.status === "cancelled" || s.status === "cancelled" || s.kind !== "flight" || s.time === null || checkedRecently.has(s.id)) continue;
    const dep = minutes(departOf(s));
    if (dep > t + SOON_FROM_MIN && dep <= t + SOON_TO_MIN) due.push(dueOf(s, b));
  }
  return due.sort((a, b) => a.depart_at.localeCompare(b.depart_at));
}

export const zoneNow = (kit: Kit) => () => localNow(kit.settings.get<string>("timezone") ?? "Asia/Kolkata");

/** When to look each booked flight up: 3 hours before it leaves (local), for flights leaving more than 2 hours after `now`. Pure. */
export function soonTimes(all: StopRow[], allBookings: BookingRow[], now: string): { stop_id: string; at: string }[] {
  const byId = new Map(allBookings.map((b) => [b.id, b]));
  const t = minutes(now);
  return all.filter((s) => {
    const b = s.booking_id ? byId.get(s.booking_id) : undefined;
    return !!b && b.status !== "cancelled" && s.status !== "cancelled" && s.kind === "flight" && s.time !== null && minutes(departOf(s)) > t + SOON_FROM_MIN;
  }).map((s) => ({ stop_id: s.id, at: fromMinutes(minutes(departOf(s)) - SOON_LEAD_MIN) }));
}

/** The soon checks due now: `clock` is real time (status_checks.checked_at is an ISO instant); `now` is the trip's local
 *  wall clock, like the stops' times. */
export function soonDue(kit: Kit, now: string, clock: number): Due[] {
  const since = new Date(clock - RECHECK_MS).toISOString();
  const recent = new Set(kit.db.select({ stop_id: status_checks.stop_id }).from(status_checks).where(gte(status_checks.checked_at, since)).all()
    .map((r) => r.stop_id).filter((id): id is string => !!id));
  return soonChecks(kit.db.select().from(stops).all(), kit.db.select().from(bookings).all(), recent, now);
}

/** One wake with every check; nothing due ends the run with no model call. */
async function wake(ctx: Pick<RoutineContext, "wakeAgent">, api: string, due: Due[]): Promise<void> {
  if (!due.length) return;
  const woken = await ctx.wakeAgent(WATCH_MESSAGE, { api, checks: due });
  if (!woken.ok) throw new Error(`could not wake the agent: ${(woken as { reason?: string }).reason ?? "unknown"}`);
}

/** Whether Flock's core prep already watches this trip's bookings (events-put.ts prepInCore: false on any failure). Absent:
 *  never, the trip watches them itself. */
export type InCore = () => Promise<boolean>;
export const standsDown = async (inCore?: InCore) => { try { return !!inCore && (await inCore()) === true; } catch { return false; } };

/** The daily routine handler (trip-watch). It stands down once Flock's core prep runs the live and seat checks (0.12.0). */
export const watchRoutine = (kit: Kit, api: () => string, now: () => string = zoneNow(kit), inCore?: InCore) =>
  async (ctx: Pick<RoutineContext, "wakeAgent">): Promise<void> => {
    if (await standsDown(inCore)) return;
    await wake(ctx, api(), dueChecks(kit.db.select().from(stops).all(), kit.db.select().from(bookings).all(), now()));
  };

function problem(input: unknown): string | null {
  const p = (input ?? {}) as Record<string, unknown>;
  if (typeof p.stop_id !== "string" || !p.stop_id.trim()) return "I need the stop_id of the check.";
  if (!CHECK_STATUSES.includes(p.status as any)) return `I need status as one of ${CHECK_STATUSES.join(", ")}.`;
  for (const k of ["depart_at", "arrive_at"] as const) if (p[k] !== undefined && (typeof p[k] !== "string" || !DATE_TIME.test(p[k] as string))) return `I need ${k} as YYYY-MM-DDTHH:MM.`;
  for (const k of ["gate", "seat_status"] as const) if (p[k] !== undefined && typeof p[k] !== "string") return `I need ${k} as text.`;
  return null;
}

/** Records one looked-up status: always a status_checks row; the stop updated and what changed, as facts, when something did. */
export function recordStatus(kit: Kit, input: unknown, by: string, now: string = localNow(kit.settings.get<string>("timezone") ?? "Asia/Kolkata")): StatusResult {
  const bad = problem(input);
  if (bad) return { ok: false, say: bad };
  const p = input as StatusInput;
  const db = kit.db;
  const stop = db.select().from(stops).where(eq(stops.id, p.stop_id)).get() as StopRow | undefined;
  // For the agent only (never sent on): no id in it, so nothing odd reaches the person if it is relayed by mistake.
  if (!stop) return { ok: false, say: "That check is no longer on this trip; skip it." };

  const gate = p.gate?.trim() || undefined;
  const seat = p.seat_status?.trim() || undefined;
  const oldDepart = departOf(stop);
  type Patch = Partial<typeof stops.$inferInsert>;
  const changes: Change[] = [];
  const patch: Patch = {};

  if (p.status === "cancelled" && stop.status !== "cancelled") {
    changes.push({ what: "cancelled" });
    patch.status = "cancelled";
  }
  if (p.status !== "cancelled" && p.depart_at && stop.time !== null && p.depart_at !== oldDepart) {
    const newDay = p.depart_at.slice(0, 10);
    Object.assign(patch, { day: newDay, time: hhmm(p.depart_at), status: "changed" });
    // The arrival: as reported, else moved by as much as the departure moved, so it never comes before the departure.
    const oldArrive = stop.end_time ? `${stop.end_day ?? stop.day}T${stop.end_time}` : null;
    const newArrive = p.arrive_at ?? (oldArrive ? fromMinutes(minutes(oldArrive) + minutes(p.depart_at) - minutes(oldDepart)) : null);
    if (newArrive) Object.assign(patch, { end_day: newArrive.slice(0, 10), end_time: hhmm(newArrive) });
    const change: Change = { what: "time", leaves: spaced(p.depart_at), was: spaced(oldDepart), ...(p.arrive_at && { arrives: spaced(p.arrive_at) }) };
    if (stop.kind === "flight" && oldArrive && newArrive) {
      // Only a delay that makes them late: the old arrival was in time for check-in, the new one is not.
      const stay = db.select().from(stops).where(eq(stops.kind, "stay")).all().find((s) => {
        if (s.status === "cancelled" || !s.time || s.day !== newArrive.slice(0, 10)) return false;
        const checkIn = `${s.day}T${s.time}`;
        return oldArrive <= checkIn && newArrive > checkIn;
      });
      if (stay) change.late_for_check_in = { stay: stay.title, check_in: stay.time!, ...(!p.arrive_at && { if_the_flight_takes_as_long: true }) };
    }
    changes.push(change);
  }
  if (p.status !== "cancelled" && seat && seatKey(seat) !== seatKey(stop.seat_status)) {
    changes.push({ what: "seat", now: seat, was: stop.seat_status });
    patch.seat_status = seat;
  }
  if (p.status !== "cancelled" && gate) {
    // Compared with the gate last handed over, so a gate seen early is still handed over near departure.
    const told = db.select().from(status_checks).where(eq(status_checks.stop_id, stop.id)).orderBy(desc(status_checks.checked_at), sql`rowid desc`).all()
      .find((c) => c.gate && c.said?.split(",").includes("gate"));
    const toGo = minutes(patch.time ? `${patch.day}T${patch.time}` : oldDepart) - minutes(now);
    if (gate !== told?.gate && toGo >= 0 && toGo <= GATE_MIN) changes.push({ what: "gate", gate });
  }

  const changed = changes.length > 0;
  // A booking whose every stop is now cancelled is cancelled too.
  const siblings = patch.status === "cancelled" && stop.booking_id ? db.select().from(stops).where(eq(stops.booking_id, stop.booking_id)).all() : [];
  const bookingCancelled = siblings.length > 0 && siblings.every((s) => s.id === stop.id || s.status === "cancelled");
  const stamp = { updated_by: by, updated_at: new Date().toISOString() };
  kit.sqlite.transaction(() => {
    if (Object.keys(patch).length) db.update(stops).set({ ...patch, ...stamp }).where(eq(stops.id, stop.id)).run();
    if (bookingCancelled) db.update(bookings).set({ status: "cancelled", ...stamp }).where(eq(bookings.id, stop.booking_id!)).run();
    db.insert(status_checks).values({ booking_id: stop.booking_id, stop_id: stop.id, checked_at: new Date().toISOString(), status: p.status,
      depart_at: p.depart_at ?? null, arrive_at: p.arrive_at ?? null, gate: gate ?? null, seat_status: seat ?? null, changed, said: changes.map((c) => c.what).join(",") || null, updated_by: by }).run();
  })();
  if (Object.keys(patch).length) kit.emitChange("stops", stop.id, "update", by);
  if (bookingCancelled) kit.emitChange("bookings", stop.booking_id!, "update", by);
  if (!changed) return { ok: true, changed };
  return { ok: true, changed, about: { journey: stop.number ?? stop.title, from: stop.place, to: stop.to_place, date: stop.day }, changes };
}
