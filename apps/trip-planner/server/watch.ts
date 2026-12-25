// record_status: a flight's or train's looked-up status, recorded; the answer says what changed, as facts. Since 0.14.0 Flock
// itself looks bookings up before they leave, so the app has no watch of its own: this is what the agent calls when it looks one up.
import { desc, eq, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, status_checks, stops, CHECK_STATUSES } from "./db/schema";
import { DATE_TIME } from "./bookings";
import { hhmm } from "./format";
import type { StopRow } from "./gaps";

export type StatusInput = { stop_id: string; status: (typeof CHECK_STATUSES)[number]; depart_at?: string; arrive_at?: string; gate?: string; seat_status?: string };
/** What a check changed, as facts. `about`: which journey. `arrives` only as the look-up reported it; with none reported,
 *  `late_for_check_in` is worked out from the delay and says so. Times are local, "YYYY-MM-DD HH:MM". */
export type Change = { what: "cancelled" } | { what: "time"; leaves: string; was: string; arrives?: string; late_for_check_in?: { stay: string; check_in: string; if_the_flight_takes_as_long?: true } }
  | { what: "seat"; now: string; was: string | null } | { what: "gate"; gate: string };
export type StatusResult = { ok: true; changed: boolean; about?: { journey: string; from: string | null; to: string | null; date: string }; changes?: Change[] } | { ok: false; say: string };

const GATE_MIN = 6 * 60;
/** Minutes of a local `YYYY-MM-DDTHH:MM`, read as if UTC: both sides of a comparison are in the same zone. */
const minutes = (dt: string) => Date.parse(`${dt}:00Z`) / 60000;
const departOf = (s: StopRow) => `${s.day}T${s.time ?? "23:59"}`;
/** `YYYY-MM-DDTHH:MM` of a minute count from `minutes`. */
const fromMinutes = (m: number) => new Date(m * 60000).toISOString().slice(0, 16);
const spaced = (dt: string) => dt.replace("T", " ");
/** A seat status as IRCTC writes it any way: "cnf/b2-34" and "CNF B2 34" are the same seat. */
const seatKey = (s: string | null | undefined) => (s ?? "").toUpperCase().replace(/[\s/-]+/g, " ").trim();

/** Local wall-clock now (`YYYY-MM-DDTHH:MM`) in the time zone `tz`; an unknown zone reads as Asia/Kolkata. */
export function localNow(tz: string, at: Date = new Date()): string {
  const fmt = (zone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  let s: string;
  try { s = fmt(tz || "Asia/Kolkata"); } catch { s = fmt("Asia/Kolkata"); }
  return s.replace(" ", "T");
}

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
