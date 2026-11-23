import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { importBooking } from "./bookings";
import { stops } from "./db/schema";
import { createGeocoder, resolvePins } from "./geo";
import { findGaps, type StopRow } from "./gaps";
import { recordStatus } from "./watch";

const KIND_ORDER = ["flight", "train", "transit", "stay", "activity", "food"];
const byTime = (a: StopRow, b: StopRow) =>
  (a.time === null ? 1 : 0) - (b.time === null ? 1 : 0) || (a.time ?? "").localeCompare(b.time ?? "") || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);

/** Pins stops in the background: never blocks the caller, never throws. */
export function resolveInBackground(kit: Kit, geo: ReturnType<typeof createGeocoder>) {
  void (async () => { await resolvePins(kit, geo, kit.settings.get<string>("destination") ?? ""); })().catch(() => {});
}

export function mountRoutes(hono: Hono<any>, kit: Kit, geo: ReturnType<typeof createGeocoder> | null = null) {
  hono.post("/api/bookings/import", async (c) => {
    const input = await c.req.json().catch(() => null);
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    const res = importBooking(kit, input, by);
    if (res.ok && geo) resolveInBackground(kit, geo);
    return c.json(res, res.ok ? 200 : 400);
  });

  hono.post("/api/status", async (c) => {
    const input = await c.req.json().catch(() => null);
    const by = c.req.header("x-flock-agent") ?? c.req.header("x-flock-user") ?? "app";
    const res = recordStatus(kit, input, by);
    return c.json(res, res.ok ? 200 : 400);
  });

  hono.get("/api/itinerary", (c) => {
    const rows = kit.db.select().from(stops).all() as StopRow[];
    const gaps = findGaps(rows);
    const days = [...new Set([...rows.map((r) => r.day), ...gaps.map((g) => g.day)])].sort();
    return c.json({ days: days.map((day) => ({ day, stops: rows.filter((r) => r.day === day).sort(byTime), gaps: gaps.filter((g) => g.day === day) })) });
  });
}
