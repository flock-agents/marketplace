// A booking shared in chat finds its route row. Each part of the booking (one journey, or the stay) books the one row it
// matches: a journey the leg whose two places match on that day, a stay the stop whose place matches and whose dates overlap.
// A journey of several legs is a connection (first origin to last destination); a booking that comes back to where it began
// is a return, split into the way out and the way back. No match, or two, changes nothing: the reply says so. What the booking
// holds is stamped on the row and checked like any booked row; nights, dates and the chosen option are never changed here.
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, places, route_rows, stops as timeline } from "../db/schema";
import { candidates } from "../search/schema";
import { heldText, settleHeld, spansOf } from "./held";
import { logChange } from "./ops";
import { nextStatus } from "./state";
import { samePlace, type Point } from "./place-names";
import type { RouteRow } from "./types";

export const UNLINKED_SAY = "Saved. It doesn't match a leg on the route: add it in the chat if it belongs here.";
export const alreadyBookedSay = (what: "leg" | "stay", provider: string, ref: string) => `Saved. That ${what} is already booked (${provider} ${ref}): tell me if this one replaces it.`;
export const partialSay = (way: "outbound" | "return") => `Saved. Linked the ${way}; the other way doesn't match a leg on the route.`;
export const cancelledSay = (rows: Pick<RouteRow, "type">[]) =>
  rows.length > 1 ? "Cancelled. Legs are open again." : `Cancelled. ${rows[0]?.type === "stop" ? "Stay" : "Leg"} is open again.`;

type Entry = typeof timeline.$inferSelect;
type Part = { kind: "journey"; from: string; to: string; day: string; arrive: string; departAt: string | null; arriveAt: string | null; arriveDay: string | null; n: number }
  | { kind: "stay"; place: string[]; from: string; to: string; n: number };

const minutes = (e: Entry, end = false) => Date.parse(`${end ? e.end_day ?? e.day : e.day}T${(end ? e.end_time ?? e.time : e.time) ?? "00:00"}:00Z`) / 60000;
/** Legs more than a day apart are separate journeys (the way out and the way back); closer, one connection. */
const JOURNEY_GAP_MIN = 24 * 60;

/** The booking's legs as journeys: a connection is one; a return is the way out and the way back. */
function journeys(legs: Entry[], same: (a: string, b: string) => boolean): Entry[][] {
  if (!legs.length) return [];
  const out: Entry[][] = [[legs[0]]];
  for (let i = 1; i < legs.length; i++) {
    if (minutes(legs[i]) - minutes(legs[i - 1], true) > JOURNEY_GAP_MIN) out.push([legs[i]]);
    else out[out.length - 1].push(legs[i]);
  }
  // A return with no day between (out and back the same day): split where it turns, half way.
  if (out.length === 1 && legs.length > 1 && same(legs[0].place ?? "", legs[legs.length - 1].to_place ?? "")) {
    const half = Math.ceil(legs.length / 2);
    return [legs.slice(0, half), legs.slice(half)];
  }
  return out;
}

/** Where a stay is: each comma part of its address with the numbers taken out ("110 00 Praha 1" → "Praha"); its name only
 *  when it has no address. */
const stayPlaces = (e: Entry): string[] => {
  const parts = (e.place ?? "").split(",").map((p) => p.replace(/\d+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  return e.place && e.place !== e.title ? parts : [e.title];
};

/** The booking's legs as journeys, in order; the journeys of one booking, for a row's booked details. */
export function bookingJourneys(entries: Entry[]): Entry[][] {
  const legs = entries.filter((e) => e.status !== "cancelled" && ["flight", "train", "transit"].includes(e.kind) && e.place && e.to_place).sort((a, b) => minutes(a) - minutes(b));
  return journeys(legs, (a, b) => samePlace(a, b));
}

function partsOf(entries: Entry[], same: (a: string, b: string) => boolean): Part[] {
  const live = entries.filter((e) => e.status !== "cancelled");
  const stays: Part[] = live.filter((e) => e.kind === "stay" && e.end_day).map((e, n) => ({ kind: "stay", place: stayPlaces(e), from: e.day, to: e.end_day!, n }));
  const legs = live.filter((e) => ["flight", "train", "transit"].includes(e.kind) && e.place && e.to_place).sort((a, b) => minutes(a) - minutes(b));
  const trips: Part[] = journeys(legs, same).map((j, n) => {
    const last = j[j.length - 1];
    // Its times, for the leg it books: the stop after it starts the day it arrives (an overnight train), as with a chosen option.
    const at = (d: string, t: string | null | undefined) => (t ? `${d}T${t}` : null);
    return { kind: "journey", from: j[0].place!, to: last.to_place!, day: j[0].day, arrive: last.end_day ?? last.day,
      departAt: at(j[0].day, j[0].time), arriveAt: at(last.end_day ?? last.day, last.end_day ? last.end_time : last.end_time ?? null),
      // The arrival day as the booking says it (null when it gives none: never guessed from the departure).
      arriveDay: last.end_day ?? (last.end_time ? last.day : null), n };
  });
  return [...stays, ...trips];
}

/** The day a leg row travels: its own departure, else the day the stop after it begins (or the one before it ends). */
function travelDay(rows: RouteRow[], i: number, spans: ReturnType<typeof spansOf>): string | null {
  const r = rows[i];
  if (r.depart_at) return r.depart_at.slice(0, 10);
  const next = rows[i + 1], prev = rows[i - 1];
  if (next?.type === "stop" && spans[next.id]) return spans[next.id].from;
  if (prev?.type === "stop" && spans[prev.id]) return spans[prev.id].to;
  return prev?.depart_at?.slice(0, 10) ?? next?.arrive_at?.slice(0, 10) ?? null;
}

function rowsFor(part: Part, rows: RouteRow[], spans: ReturnType<typeof spansOf>, same: (a: string, b: string) => boolean): RouteRow[] {
  if (part.kind === "stay") {
    return rows.filter((r) => r.type === "stop" && spans[r.id] && part.place.some((p) => same(p, r.place ?? ""))
      && part.from < spans[r.id].to && spans[r.id].from < part.to);
  }
  // A row with no time yet also takes a night journey that arrives on its travel day.
  return rows.filter((r, i) => {
    if (r.type !== "leg" || !same(part.from, rows[i - 1]?.place ?? "") || !same(part.to, rows[i + 1]?.place ?? "")) return false;
    const d = travelDay(rows, i, spans);
    return d === part.day || (!r.depart_at && d === part.arrive);
  });
}

/** A stop between two timed legs has the nights its legs give it (live run 5: Hyderabad still said the planned 2 nights,
 *  arriving the 4th and leaving the 5th). */
function nightsFromLegs(kit: Kit, by: string) {
  const now = (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as RouteRow[]);
  now.forEach((r, i) => {
    if (r.type !== "stop") return;
    const before = now[i - 1], after = now[i + 1];
    if (before?.type !== "leg" || after?.type !== "leg" || !before.arrive_at || !after.depart_at) return;
    const n = Math.round((Date.parse(`${after.depart_at.slice(0, 10)}T00:00:00Z`) - Date.parse(`${before.arrive_at.slice(0, 10)}T00:00:00Z`)) / 86_400_000);
    if (n >= 0 && n !== r.nights) kit.db.update(route_rows).set({ nights: n, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(route_rows.id, r.id)).run();
  });
}

const heldOf = (p: Part) => p.kind === "stay" ? heldText({ from: p.from, to: p.to }) : heldText({ from: p.day, to: p.day });
const fits = (row: RouteRow, p: Part) => (row.type === "stop") === (p.kind === "stay");

/**
 * Link a booking to its route rows, after it is added, changed, shared again or cancelled. A cancel opens its rows again; a
 * change moves what each row holds to the booking's new dates (a row it no longer fits keeps it as a clash when nothing else
 * fits, else it opens again and the booking links where it fits). Returns the rows newly booked and the reply's line.
 */
/** Every live booking that holds no row links to the rows it fits, after the route itself changes (run 5 B: a flight added before set_route never
 *  took its leg, which was then searched). Whatever the trip's travel modes: they only steer searches for unbooked legs. */
export function linkAllBookings(kit: Kit, by: string): void {
  // Only a booking that holds no row yet: a held row's dates are settled against what was booked (settleHeld), never unlinked here.
  const held = new Set((kit.db.select({ b: route_rows.booking_id }).from(route_rows).all() as { b: string | null }[]).map((r) => r.b).filter(Boolean));
  for (const b of kit.db.select({ id: bookings.id, status: bookings.status }).from(bookings).all()) if (b.status !== "cancelled" && !held.has(b.id)) linkBooking(kit, b.id, by);
}

export function linkBooking(kit: Kit, bookingId: string, by: string): { linked: string[]; say: string | null } {
  const booking = kit.db.select().from(bookings).where(eq(bookings.id, bookingId)).get();
  if (!booking) return { linked: [], say: null };
  const rows = (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);
  if (!rows.some((r) => r.type === "leg" || r.type === "stop")) return { linked: [], say: null };
  const mine = rows.filter((r) => r.booking_id === bookingId);
  const writes: { row: RouteRow; patch: Record<string, unknown> }[] = [];
  const reopen = (r: RouteRow) => {
    const hasOptions = !!kit.db.select({ id: candidates.id }).from(candidates).where(eq(candidates.row_id, r.id)).get();
    // A leg the booking timed (no option chosen) gives its times back too, so the stops around it follow the plan again; but
    // never off a booked stay beside it: the stay's booked dates win, and the opened leg keeps its day (sims s7a).
    const k = rows.indexOf(r);
    const bookedBeside = [rows[k - 1], rows[k + 1]].some((x) => x?.type === "stop" && !!x.booking_id && x.booking_id !== bookingId);
    const untime = r.type === "leg" && !r.chosen_id && !bookedBeside ? { depart_at: null, arrive_at: null } : {};
    writes.push({ row: r, patch: { status: r.chosen_id ? "book" : hasOptions ? "options" : "todo", booking_id: null, held_dates: null, deadline_at: null, ...untime } });
  };
  const commit = () => {
    if (!writes.length) return;
    const actor = by.startsWith("agent:") ? "agent" : "person";
    kit.sqlite.transaction(() => {
      for (const { row, patch } of writes) kit.db.update(route_rows).set({ ...patch, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(route_rows.id, row.id)).run();
      settleHeld(kit, rows, by);
      nightsFromLegs(kit, by);
      for (const { row, patch } of writes) {
        const final = (kit.db.select({ status: route_rows.status }).from(route_rows).where(eq(route_rows.id, row.id)).get() as { status: string }).status;
        const op = patch.booking_id === null ? "unbooked" : "booked";
        logChange(kit, actor, { op, row: row.id, place: row.place, booking_id: bookingId, ...(op === "booked" && final !== "done" && { clash: true }) }, by);
      }
    })();
    for (const { row } of writes) kit.emitChange("route_rows", row.id, "update", by);
  };

  if (booking.status === "cancelled") {
    mine.forEach(reopen);
    commit();
    return { linked: [], say: mine.length ? cancelledSay(mine) : null };
  }

  const lookup = (name: string): Point | null => {
    const p = kit.db.select().from(places).where(and(eq(sql`lower(${places.query})`, name.toLowerCase()), eq(places.found, true))).get();
    return p?.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null;
  };
  const same = (a: string, b: string) => samePlace(a, b, lookup);
  const holder = (id: string) => kit.db.select().from(bookings).where(eq(bookings.id, id)).get();
  const free = (r: RouteRow) => !r.booking_id || r.booking_id === bookingId || holder(r.booking_id)?.status === "cancelled";
  const entries = kit.db.select().from(timeline).where(and(eq(timeline.booking_id, bookingId), ne(timeline.status, "cancelled"))).all();
  const spans = spansOf(rows);
  const parts = partsOf(entries, same);
  const placed = new Map<string, Part>();
  const unmatched: Part[] = [];
  let taken: RouteRow | null = null;
  for (const part of parts) {
    const found = rowsFor(part, rows, spans, same);
    if (found.length !== 1 || placed.has(found[0].id)) { unmatched.push(part); continue; }
    if (!free(found[0])) { taken ??= found[0]; unmatched.push(part); continue; }
    placed.set(found[0].id, part);
  }
  // A row this booking held that no part fits now: it keeps the booking as a clash when a part of its kind fits nowhere,
  // else it opens again.
  for (const r of mine) {
    if (placed.has(r.id)) continue;
    const i = unmatched.findIndex((p) => fits(r, p));
    if (i < 0) { reopen(r); continue; }
    const [p] = unmatched.splice(i, 1);
    if (r.held_dates !== heldOf(p) || r.status !== "clash") writes.push({ row: r, patch: { held_dates: heldOf(p), status: "clash" } });
  }
  const linked: string[] = [];
  for (const [id, part] of placed) {
    const row = rows.find((r) => r.id === id)!;
    const held = heldOf(part);
    // A booked leg takes the booking's times, as a chosen option does: the stops' dates follow them. Its departure time always;
    // its arrival with no time known is the arrival day alone (live run 3 on 35871: both Varkala trains came with a date-only
    // arrival, kept no times at all, and the stay booked between them read as a clash).
    const arriveAt = part.kind === "journey" ? part.arriveAt ?? part.arriveDay : null;
    const times = row.type === "leg" && part.kind === "journey" && part.departAt && arriveAt
      && (row.depart_at !== part.departAt || row.arrive_at !== arriveAt) ? { depart_at: part.departAt, arrive_at: arriveAt } : {};
    if (row.booking_id === bookingId) {
      if (row.held_dates !== held || Object.keys(times).length) writes.push({ row, patch: { held_dates: held, ...times, ...(row.status === "clash" && { status: "done" }) } });
      continue;
    }
    // Booked from whatever it was: the state machine's booked step, as if it had been sent to book.
    const status = nextStatus({ ...row, status: "booking" }, { kind: "booked", bookingId }, { currentDates: "" });
    writes.push({ row, patch: { status, booking_id: bookingId, deadline_at: null, held_dates: held, ...times } });
    linked.push(id);
  }
  commit();

  let say: string | null = null;
  if (taken) {
    const other = holder(taken.booking_id!);
    say = alreadyBookedSay(taken.type === "stop" ? "stay" : "leg", other?.provider ?? "", other?.ref ?? "");
  } else if (unmatched.length) {
    const ways = parts.filter((p) => p.kind === "journey");
    const linkedJourney = [...placed.values()].find((p) => p.kind === "journey");
    say = ways.length === 2 && linkedJourney ? partialSay(linkedJourney.n === 0 ? "outbound" : "return") : UNLINKED_SAY;
  }
  return { linked, say };
}
