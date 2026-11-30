// Live 35871 (Hyderabad weekend trip): one night, arriving 4 Dec 15:00 and leaving 5 Dec 21:05. The stop has no full day, so
// all six ideas sat under "Ideas not placed yet". Ideas now go into the free time of the arrival and leaving days: after the
// arrival plus a buffer, and before the departure less a buffer. A stop with full days fills them first; must-dos come first.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "../route/routes";
import { searchRoutes } from "../search/routes";
import { daysRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { activities } from "../search/schema";
import { toMin } from "./time";

const boot = async (route: { stops: { place: string; nights: number }[]; start: string; end: string }, legs: [string, string][]) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-short-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const intent = async () => ({ ok: true });
  searchRoutes(hono, kit, { intent });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  expect(await ops.set_route({ start: { place: "Bengaluru", date: route.start }, stops: route.stops, end: { place: "Bengaluru", date: route.end } } as any, ctx)).toMatchObject({ ok: true });
  const ids = (kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY seq").all() as { id: string }[]).map((r) => r.id);
  legs.forEach(([dep, arr], i) => kit.sqlite.prepare("UPDATE route_rows SET booking_id = ?, status = 'done', mode = 'train', depart_at = ?, arrive_at = ? WHERE id = ?").run(`b${i}`, dep, arr, ids[i]));
  const acts = () => kit.db.select().from(activities).all() as any[];
  return { kit, ops, ctx, acts, hono };
};
const item = (name: string) => ({ name, why: "Good for the family", duration_min: 90 });
const NAMES = ["Charminar", "Golconda Fort", "Salar Jung Museum", "Hussain Sagar", "Birla Mandir", "Nehru Zoo"];

describe("a short stop's ideas go into the free time of its travel days", () => {
  it("Hyderabad, one night (arrive 4 Dec 15:00, leave 5 Dec 21:05): the ideas are placed, after arrival and before leaving", async () => {
    const t = await boot({ stops: [{ place: "Hyderabad", nights: 1 }], start: "2026-12-04", end: "2026-12-05" },
      [["2026-12-04T13:35", "2026-12-04T15:00"], ["2026-12-05T21:05", "2026-12-06T09:35"]]);
    await t.ops.suggest_activities({ items: NAMES.map(item) }, t.ctx);
    const placed = t.acts().filter((a) => a.day);
    expect(placed.length).toBeGreaterThanOrEqual(4);
    for (const a of placed) {
      if (a.day === "2026-12-04") expect(toMin(a.start)).toBeGreaterThanOrEqual(15 * 60 + 120);
      else if (a.day === "2026-12-05") expect(toMin(a.end)).toBeLessThanOrEqual(21 * 60 + 5 - 120);
      else throw new Error(`placed off the stop's days: ${a.day}`);
    }
    expect(new Set(placed.map((a) => a.day)).size).toBe(2);
  });

  it("an arrival with no time (a date only) leaves that day unplaced, as before", async () => {
    const t = await boot({ stops: [{ place: "Hyderabad", nights: 1 }], start: "2026-12-04", end: "2026-12-05" },
      [["2026-12-04", "2026-12-04"], ["2026-12-05T21:05", "2026-12-06T09:35"]]);
    await t.ops.suggest_activities({ items: NAMES.slice(0, 2).map(item) }, t.ctx);
    expect(t.acts().filter((a) => a.day === "2026-12-04")).toEqual([]);
    expect(t.acts().filter((a) => a.day === "2026-12-05").length).toBeGreaterThan(0);
  });

  it("a stop with full days fills them before its travel days", async () => {
    const t = await boot({ stops: [{ place: "Hyderabad", nights: 3 }], start: "2026-12-04", end: "2026-12-07" },
      [["2026-12-04T13:35", "2026-12-04T15:00"], ["2026-12-07T21:05", "2026-12-08T09:35"]]);
    await t.ops.suggest_activities({ items: NAMES.slice(0, 2).map(item) }, t.ctx);
    expect(t.acts().map((a) => a.day).sort()).toEqual(["2026-12-05", "2026-12-06"]);
  });
});

describe("re-spacing keeps the leaving day's cut-off", () => {
  it("an idea pushed later on the leaving day never ends past 2 hours before the departure: it moves to another day or back to the list", async () => {
    const t = await boot({ stops: [{ place: "Hyderabad", nights: 1 }], start: "2026-12-04", end: "2026-12-05" },
      [["2026-12-04T13:35", "2026-12-04T15:00"], ["2026-12-05T21:05", "2026-12-06T09:35"]]);
    const stop = (t.kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'stop'").get() as { id: string }).id;
    const add = (id: string, name: string, start: string, end: string) => t.kit.sqlite.prepare("INSERT INTO activities (id, name, source, status, day, start, end, duration_min, stop_id, created_at, updated_at, updated_by) VALUES (?, ?, 'agent', 'suggested', '2026-12-05', ?, ?, 90, ?, '2026-11-30', '2026-11-30', 'app')").run(id, name, start, end, stop);
    // Two ideas the app placed back to back too tightly: re-spacing would push the second to 18:30–20:00, past 19:05.
    add("a1", "Charminar", "17:00", "18:30");
    add("a2", "Golconda Fort", "17:30", "19:00");
    expect((await t.hono.request(`/api/days/${stop}`)).status).toBe(200);
    const b = t.acts().find((a) => a.id === "a2")!;
    if (b.day === "2026-12-05") expect(toMin(b.end)).toBeLessThanOrEqual(21 * 60 + 5 - 120);
    else if (b.day === "2026-12-04") expect(toMin(b.start)).toBeGreaterThanOrEqual(15 * 60 + 120);
    else expect(b.day).toBeNull();
  });
});

