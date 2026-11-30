// What a booking holds the route to. After any write that can move dates (set_route, change_route, choose, change), one pass
// checks every row that holds a booking against what was booked: a stay whose dates no longer match what it was booked for
// becomes a clash (the state machine's nights_changed), and one whose dates match again leaves it (dates_fit). A booked leg
// that now falls outside the trip's dates is a clash too. Nothing booked is changed or cancelled here.
import { and, asc, eq, ne } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows, stops as timeline } from "../db/schema";
import { stopDates, tripSpan } from "./nights";
import { nextStatus } from "./state";
import type { RouteRow, RowEvent } from "./types";

type Db = Pick<Kit, "db" | "emitChange">;
type Span = { from: string; to: string };

const HOLDING = ["done", "booking", "clash"];
/** The row holds a booking, or one is being bought for it. */
export const holdsBooking = (r: { booking_id?: string | null; status: string }) => !!r.booking_id || HOLDING.includes(r.status);
/** Nothing to book for the row: it holds a booking, it is a leg the family drives themselves, or a stop where they stay with
 *  family or friends (mode "own": the setup's stay item skipped, live 35871). */
export const nothingToBook = (r: { booking_id?: string | null; status: string; type?: string; mode?: string | null }) =>
  holdsBooking(r) || (r.type === "leg" && r.mode === "drive") || (r.type === "stop" && r.mode === "own");

const day = (iso: string) => iso.slice(0, 10);
const parseHeld = (s: string | null | undefined): Span | null => {
  const m = /^(\d{4}-\d{2}-\d{2})\|(\d{4}-\d{2}-\d{2})$/.exec(s ?? "");
  return m ? { from: m[1], to: m[2] } : null;
};
export const heldText = (s: Span) => `${s.from}|${s.to}`;

/** The dates a stay was booked (or sent to be booked) for: its own record, else its booking's timeline entry; null when unknown. */
export function heldSpan(kit: Pick<Kit, "db">, row: Pick<RouteRow, "held_dates" | "booking_id">): Span | null {
  const own = parseHeld(row.held_dates);
  if (own) return own;
  if (!row.booking_id) return null;
  const e = kit.db.select().from(timeline).where(and(eq(timeline.booking_id, row.booking_id), eq(timeline.kind, "stay"), ne(timeline.status, "cancelled"))).get() as any;
  return e?.day && e.end_day ? { from: day(e.day), to: day(e.end_day) } : null;
}

const readRows = (kit: Pick<Kit, "db">): RouteRow[] =>
  (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);

/** Each stop's dates now, or {} when the route has no dates. */
export const spansOf = (rows: RouteRow[]): Record<string, Span & { nights: number }> => {
  const { from, to } = tripSpan(rows);
  return from && to ? stopDates(rows, from, to) : {};
};

/**
 * Run after a write, inside its transaction. `before` is the route as it was: a held stay with no record of its booked dates
 * is checked against the dates it had then. Returns the ids whose status changed.
 */
export function settleHeld(kit: Db, before: RouteRow[], by: string): string[] {
  const rows = readRows(kit);
  const { from: tripFrom, to: tripTo } = tripSpan(rows);
  if (!tripFrom || !tripTo) return [];
  const now = spansOf(rows), was = spansOf(before);
  const changed: string[] = [];
  const apply = (r: RouteRow, event: RowEvent) => {
    const status = nextStatus(r, event, { currentDates: "" });
    if (status === r.status) return;
    kit.db.update(route_rows).set({ status, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(route_rows.id, r.id)).run();
    kit.emitChange("route_rows", r.id, "update", by);
    changed.push(r.id);
  };
  for (const r of rows) {
    if (!holdsBooking(r)) continue;
    if (r.type === "stop") {
      const at = now[r.id];
      const recorded = heldSpan(kit, r);
      const held = recorded ?? was[r.id];
      if (!at || !held) continue;
      const fits = held.from === at.from && held.to === at.to;
      // Back to what was booked clears a clash only against a real record, never against the last plan.
      if (fits) { if (recorded) apply(r, { kind: "dates_fit" }); }
      else apply(r, { kind: "nights_changed" });
    } else if (r.type === "leg" && r.depart_at && r.arrive_at) {
      if (day(r.depart_at) < day(tripFrom) || day(r.arrive_at) > day(tripTo)) apply(r, { kind: "nights_changed" });
    }
  }
  return changed;
}
