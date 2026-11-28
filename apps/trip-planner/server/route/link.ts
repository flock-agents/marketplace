// A booking shared in chat finds its route row. Each part of the booking (one journey, or the stay) books the one row it
// matches: a journey the leg whose two places match on that day, a stay the stop whose place matches and whose dates overlap.
// A journey of several legs is a connection (first origin to last destination); a booking that comes back to where it began
// is a return, split into the way out and the way back. No match, or two, changes nothing: the reply says so. What the booking
// holds is stamped on the row and checked like any booked row; nights, dates and the chosen option are never changed here.
import { and, asc, eq, ne, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { bookings, places, route_rows, stops as timeline } from "../db/schema";
import { heldText, settleHeld, spansOf } from "./held";
import { logChange } from "./ops";
import { nextStatus } from "./state";
import { samePlace, type Point } from "./place-names";
import type { RouteRow } from "./types";

export const UNLINKED_SAY = "Saved. It doesn't match a leg on the route: add it in the chat if it belongs here.";

type Entry = typeof timeline.$inferSelect;
type Part = { kind: "journey"; from: string; to: string; day: string } | { kind: "stay"; place: string[]; from: string; to: string };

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

function partsOf(entries: Entry[], same: (a: string, b: string) => boolean): Part[] {
  const live = entries.filter((e) => e.status !== "cancelled");
  const stays: Part[] = live.filter((e) => e.kind === "stay" && e.end_day).map((e) => {
    const town = e.place?.includes(",") ? e.place.slice(e.place.lastIndexOf(",") + 1).trim() : "";
    return { kind: "stay", place: [e.place ?? "", town, e.title].filter(Boolean), from: e.day, to: e.end_day! };
  });
  const legs = live.filter((e) => ["flight", "train", "transit"].includes(e.kind) && e.place && e.to_place).sort((a, b) => minutes(a) - minutes(b));
  const trips: Part[] = journeys(legs, same).map((j) => ({ kind: "journey", from: j[0].place!, to: j[j.length - 1].to_place!, day: j[0].day }));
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
  return rows.filter((r, i) => r.type === "leg" && same(part.from, rows[i - 1]?.place ?? "") && same(part.to, rows[i + 1]?.place ?? "")
    && travelDay(rows, i, spans) === part.day);
}

export function linkBooking(kit: Kit, bookingId: string, by: string): { linked: string[]; say: string | null } {
  const booking = kit.db.select().from(bookings).where(eq(bookings.id, bookingId)).get();
  // A cancelled booking keeps its rows linked (its cancel is pushed later); nothing new links to it.
  if (!booking || booking.status === "cancelled") return { linked: [], say: null };
  const rows = (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);
  const lookup = (name: string): Point | null => {
    const p = kit.db.select().from(places).where(and(eq(sql`lower(${places.query})`, name.toLowerCase()), eq(places.found, true))).get();
    return p?.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null;
  };
  const same = (a: string, b: string) => samePlace(a, b, lookup);
  const entries = kit.db.select().from(timeline).where(and(eq(timeline.booking_id, bookingId), ne(timeline.status, "cancelled"))).all();
  const spans = spansOf(rows);
  const toLink: { row: RouteRow; held: string }[] = [];
  let unmatched = false;
  for (const part of partsOf(entries, same)) {
    const found = rowsFor(part, rows, spans, same);
    if (found.length !== 1) { unmatched = true; continue; }
    const row = found[0];
    if (row.booking_id === bookingId) continue; // shared again: already linked
    if (row.booking_id || toLink.some((t) => t.row.id === row.id)) { unmatched = true; continue; } // holds another booking
    toLink.push({ row, held: part.kind === "stay" ? heldText({ from: part.from, to: part.to }) : heldText({ from: part.day, to: part.day }) });
  }
  if (toLink.length) {
    const actor = by.startsWith("agent:") ? "agent" : "person";
    kit.sqlite.transaction(() => {
      for (const { row, held } of toLink) {
        // Booked from whatever it was: the state machine's booked step, as if it had been sent to book.
        const status = nextStatus({ ...row, status: "booking" }, { kind: "booked", bookingId }, { currentDates: "" });
        kit.db.update(route_rows).set({ status, booking_id: bookingId, deadline_at: null, held_dates: held, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(route_rows.id, row.id)).run();
        kit.emitChange("route_rows", row.id, "update", by);
      }
      settleHeld(kit, rows, by);
      for (const { row } of toLink) {
        const final = (kit.db.select({ status: route_rows.status }).from(route_rows).where(eq(route_rows.id, row.id)).get() as { status: string }).status;
        logChange(kit, actor, { op: "booked", row: row.id, place: row.place, booking_id: bookingId, ...(final !== "done" && { clash: true }) }, by);
      }
    })();
  }
  return { linked: toLink.map((t) => t.row.id), say: unmatched ? UNLINKED_SAY : null };
}
