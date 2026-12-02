// Trip dates follow the travel (task 4b, from the 35871 run): the header, the start row and the end row read from the first
// leg's departure and the last leg's arrival when the legs have them, else from the stays.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { routeRoutes } from "./route/routes";
import { agentOps } from "./agentOps";
import { travelSpan } from "./route/nights";
import { timelineItems, tripSubtitle, type ViewRow } from "../src/pages/route-model";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-dates-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const route = async () => (await (await hono.request("/api/route")).json()) as { rows: ViewRow[]; stops: Record<string, { from: string; to: string; nights: number }> };
  /** A leg booked with its ticket's times, as add_booking's link leaves it. */
  const bookLeg = (nth: number, mode: string, depart: string, arrive: string) => {
    const legs = kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY seq").all() as { id: string }[];
    kit.sqlite.prepare("UPDATE route_rows SET booking_id = ?, status = 'done', mode = ?, depart_at = ?, arrive_at = ? WHERE id = ?").run(`b-leg-${nth}`, mode, depart, arrive, legs[nth].id);
  };
  return { ops, ctx, route, bookLeg };
};

/** The header line and the start and end rows' dates, as the Route page shows them. */
const shown = async (t: Awaited<ReturnType<typeof boot>>) => {
  const { rows, stops } = await t.route();
  const items = timelineItems(rows, stops);
  return { header: tripSubtitle(rows, stops, 2), start: items[0].left.date, end: items[items.length - 1].left.date, span: travelSpan(rows, stops) };
};

describe("trip dates follow the travel", () => {
  it("Varkala: the night train out on 25 Dec and the train back arriving 30 Dec read 25–30 Dec, not the stay's 26–29", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-26" }, stops: [{ place: "Varkala", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-29" } }, t.ctx);
    t.bookLeg(0, "train", "2026-12-25T22:00", "2026-12-26T06:10");
    t.bookLeg(1, "train", "2026-12-29T15:49", "2026-12-30T05:30");
    const s = await shown(t);
    expect(s.span).toEqual({ from: "2026-12-25", to: "2026-12-30" });
    expect(s.header.startsWith("25 – 30 December")).toBe(true);
    // Live 35871: the header read "3 nights", the stay's; the trip spans 5, two of them on trains.
    expect(s.header).toBe("25 – 30 December · 2 adults · 5 nights (3 in Varkala)");
    expect(s.start).toContain("25 Dec");
    expect(s.end).toContain("30 Dec");
  });

  it("Hyderabad: a flight on 4 Dec and the overnight train back at 21:05 on 5 Dec read 4–6 Dec", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-05" } }, t.ctx);
    t.bookLeg(0, "fly", "2026-12-04T07:15", "2026-12-04T08:30");
    t.bookLeg(1, "train", "2026-12-05T21:05", "2026-12-06T07:00");
    const s = await shown(t);
    expect(s.span).toEqual({ from: "2026-12-04", to: "2026-12-06" });
    expect(s.header.startsWith("4 – 6 December")).toBe(true);
    expect(s.header).toBe("4 – 6 December · 2 adults · 2 nights (1 in Hyderabad)");
    expect(s.start).toContain("4 Dec");
    expect(s.end).toContain("6 Dec");
  });

  it("a trip with stays only reads the stays' dates", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Home", date: "2027-01-15" }, stops: [{ place: "Coorg", nights: 3 }], end: { place: "Home", date: "2027-01-18" } }, t.ctx);
    const s = await shown(t);
    expect(s.span).toEqual({ from: "2027-01-15", to: "2027-01-18" });
    expect(s.header.startsWith("15 – 18 January")).toBe(true);
    expect(s.header).toBe("15 – 18 January · 2 adults · 3 nights");
    expect(s.start).toContain("15 Jan");
    expect(s.end).toContain("18 Jan");
  });
});
