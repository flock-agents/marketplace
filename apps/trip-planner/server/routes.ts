import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { importBooking } from "./bookings";
import { eq, inArray } from "drizzle-orm";
import { bookings, status_checks, stops } from "./db/schema";
import { createGeocoder, resolvePins } from "./geo";
import { findGaps, type StopRow } from "./gaps";
import { recordStatus } from "./watch";
import { linkBooking } from "./route/link";
import { who } from "./route/routes";
import { clearSamples } from "./samples";
import { pushAfterChange, type PushDeps } from "./calendar-push";
import { liveByStop } from "./events-put";
import { markSaved } from "./setup/items";

const KIND_ORDER = ["flight", "train", "transit", "stay", "activity", "food"];
const byTime = (a: StopRow, b: StopRow) =>
  (a.time === null ? 1 : 0) - (b.time === null ? 1 : 0) || (a.time ?? "").localeCompare(b.time ?? "") || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);

/** Pins stops in the background: never blocks the caller, never throws. */
export function resolveInBackground(kit: Kit, geo: ReturnType<typeof createGeocoder>) {
  void (async () => { await resolvePins(kit, geo, kit.settings.get<string>("destination") ?? ""); })().catch(() => {});
}


/** `push`: the family calendar push run after each booking change (none in a test that leaves it out). */
/** `ticketTravellers`: a booking's passengers as its ticket named them (the Family Calendar's get_booking_travellers, through
 *  Flock's app read), [] when none; absent on an older Flock or in a test that leaves it out. */
export type BookingDeps = { ticketTravellers?: (refs: string[]) => Promise<string[]> };

/** The same person, as a ticket and an agent may name them: the whole name, or the first name alike ("Shiva" is "Shiva Shankar"). */
const sameName = (a: string, b: string) => {
  const x = a.trim().toLowerCase(), y = b.trim().toLowerCase();
  return x === y || x.split(/\s+/)[0] === y.split(/\s+/)[0];
};

export function mountRoutes(hono: Hono<any>, kit: Kit, geo: ReturnType<typeof createGeocoder> | null = null, push?: PushDeps, deps: BookingDeps = {}) {
  hono.post("/api/bookings/import", async (c) => {
    const input = await c.req.json().catch(() => null);
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    // Travellers come from the ticket (live run 5: every booking got the agent's guess, and the flight's fourth passenger was
    // lost): the passengers the Family Calendar's event for this reference names replace what was sent, and the reply says so.
    let ticketNote = "", fromTicket = false;
    if (deps.ticketTravellers && input && typeof input === "object" && typeof (input as any).ref === "string" && (input as any).ref.trim()) {
      let names: string[] = [];
      try { names = (await deps.ticketTravellers([(input as any).ref.trim()])).filter((n) => typeof n === "string" && n.trim()); } catch { names = []; }
      if (names.length) {
        const sent: string[] = Array.isArray((input as any).travellers) ? (input as any).travellers.filter((x: unknown): x is string => typeof x === "string" && !!x.trim()) : [];
        const agrees = sent.length === names.length && names.every((n) => sent.some((s) => sameName(s, n)));
        if (sent.length && !agrees) ticketNote = `Travellers from the ticket: ${names.join(", ")} (not ${sent.join(", ")}).`;
        (input as any).travellers = names;
        fromTicket = true;
      }
    }
    const res = importBooking(kit, input, by);
    if (res.ok && ticketNote) res.said = `${res.said} ${ticketNote}`;
    // The trip's who is asked back from the tickets' names when they say something new (never confirmed by a booking).
    if (res.ok && fromTicket) markSaved(kit, ["who"], new Set(["who"]), by);
    // The agent is told the field and the shape to send (live run 4); the person's own page only the line.
    if (!res.ok && res.fix) { if (c.req.header("x-flock-agent")) res.say = `${res.say} ${res.fix}`; delete res.fix; }
    if (res.ok) await clearSamples(hono, kit, c.req.header("x-flock-agent"), c.req.header("x-flock-user"));
    // The booking books its route row when it matches one (after the samples go); else the reply says it is on Bookings only.
    if (res.ok) {
      const link = linkBooking(kit, res.booking_id, who((n) => c.req.header(n)).by);
      res.linked = link.linked;
      // A cancel's line says what it did to the route; any other line follows what was saved.
      if (link.say) res.said = link.say.startsWith("Cancelled.") ? link.say : `${res.said} ${link.say}`;
    }
    if (res.ok && geo) resolveInBackground(kit, geo);
    // The family's calendar hears of it once the reply is ready; a failed push waits for the next change.
    if (res.ok) await pushAfterChange(kit, push);
    return c.json(res, res.ok ? 200 : 400);
  });

  hono.post("/api/status", async (c) => {
    const input = await c.req.json().catch(() => null);
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    const res = recordStatus(kit, input, by);
    return c.json(res, res.ok ? 200 : 400);
  });

  // Bookings are private (not in _data): the Bookings page reads them here, each with its stops, in trip order. A stop the
  // event store has checks for (Flock's prep, 0.12.0) carries them as `live`; else it is as the trip's own checks left it.
  hono.get("/api/bookings", async (c) => {
    const rows = kit.db.select().from(bookings).all();
    const live = await liveByStop(kit, push?.events);
    const all = (kit.db.select().from(stops).all() as StopRow[]).sort((a, b) => a.day.localeCompare(b.day) || byTime(a, b))
      .map((s) => (live.has(s.id) ? { ...s, live: live.get(s.id) } : s));
    const travellers = (t: string | null): string[] => { try { const v = JSON.parse(t ?? "[]"); return Array.isArray(v) ? v.map(String) : []; } catch { return []; } };
    const list = rows.map((b) => ({ ...b, travellers: travellers(b.travellers), stops: all.filter((s) => s.booking_id === b.id) }));
    const first = (b: (typeof list)[number]) => b.stops[0]?.day ?? "9999";
    list.sort((a, b) => first(a).localeCompare(first(b)) || String(a.created_at).localeCompare(String(b.created_at)));
    return c.json({ bookings: list });
  });

  // Remove a booking and its stops (and their status checks). Private rows: no undo.
  hono.delete("/api/bookings/:id", async (c) => {
    const id = c.req.param("id");
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    const known = kit.db.select().from(bookings).where(eq(bookings.id, id)).get();
    if (!known) return c.json({ ok: false, say: "I have no such booking to remove." }, 404);
    const gone = kit.db.select({ id: stops.id }).from(stops).where(eq(stops.booking_id, id)).all().map((s) => s.id);
    kit.sqlite.transaction(() => {
      if (gone.length) kit.db.delete(status_checks).where(inArray(status_checks.stop_id, gone)).run();
      kit.db.delete(status_checks).where(eq(status_checks.booking_id, id)).run();
      kit.db.delete(stops).where(eq(stops.booking_id, id)).run();
      kit.db.delete(bookings).where(eq(bookings.id, id)).run();
    })();
    for (const s of gone) kit.emitChange("stops", s, "delete", by);
    kit.emitChange("bookings", id, "delete", by);
    await pushAfterChange(kit, push);
    return c.json({ ok: true, removed: gone.length });
  });

  hono.get("/api/itinerary", (c) => {
    // Sample rows carry `_sample: true`, so the pages can show the sample trip as samples.
    const rows = kit.flagSamples("stops", kit.db.select().from(stops).all() as StopRow[]);
    const gaps = findGaps(rows);
    const days = [...new Set([...rows.map((r) => r.day), ...gaps.map((g) => g.day)])].sort();
    return c.json({ days: days.map((day) => ({ day, stops: rows.filter((r) => r.day === day).sort(byTime), gaps: gaps.filter((g) => g.day === day) })) });
  });
}
