// Live run 5 part B (goa-in-january, 0.9.0): the IndiGo flight out (Q7XK2M) was added before the route was set, and the route
// never took it: the leg out read options with two trains searched. "coming back on 26 Jan by train" had made the whole
// trip's travel_modes ["train"]; and "Pool and near the beach" asked back only "a pool".
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { agentOps } from "./agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "goa-in-january", dataDir: mkdtempSync(join(tmpdir(), "trip-goa-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "family-butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const legs = () => kit.sqlite.query("SELECT status, mode, depart_at, arrive_at, booking_id FROM route_rows WHERE type = 'leg' ORDER BY seq").all() as any[];
  return { kit, ops, ctx, legs };
};
const flightOut = { kind: "flight", provider: "IndiGo", ref: "Q7XK2M", source: "email", travellers: ["Shiva"],
  legs: [{ number: "6E 5341", from: "Bengaluru", to: "Goa", depart_at: "2027-01-23T07:10", arrive_at: "2027-01-23T08:20" }] };
const route = { start: { place: "Bengaluru", date: "2027-01-23" }, stops: [{ place: "Goa", nights: 3 }], end: { place: "Bengaluru", date: "2027-01-26" } };

describe("run 5 B: a booking takes its leg whatever the trip's travel modes", () => {
  it("the flight added before the route: set_route links it; the leg out is booked, never searched", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", start_date: "2027-01-23", end_date: "2027-01-26", travel_modes: ["train"] }, t.ctx);
    expect((await t.ops.add_booking(flightOut, t.ctx) as any).ok).toBe(true);
    await t.ops.set_route(route as any, t.ctx);
    expect(t.legs()[0]).toMatchObject({ status: "done", depart_at: "2027-01-23T07:10", arrive_at: "2027-01-23T08:20" });
    expect(t.legs()[0].booking_id).toBeTruthy();
  });
  it("travel modes of train only: a flight booked after the route still takes the leg out", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", start_date: "2027-01-23", end_date: "2027-01-26", travel_modes: ["train"] }, t.ctx);
    await t.ops.set_route(route as any, t.ctx);
    await t.ops.add_booking(flightOut, t.ctx);
    expect(t.legs()[0].status).toBe("done");
  });
});

describe("run 5 B: a mode said for one direction is that leg's", () => {
  it("change_route set_mode back train: only the way back is by train; the trip's travel modes are left as they were", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", start_date: "2027-01-23", end_date: "2027-01-26", travel_modes: ["flight"] }, t.ctx);
    await t.ops.set_route(route as any, t.ctx);
    const r = await t.ops.change_route({ op: "set_mode", leg: "back", mode: "train" }, t.ctx) as any;
    expect(r).toMatchObject({ ok: true, said: "The way back is by train." });
    expect(t.legs().map((l) => l.mode)).toEqual([null, "train"]);
    expect(JSON.parse((t.kit.sqlite.query("SELECT travel_modes FROM brief").get() as any).travel_modes)).toEqual(["flight"]);
  });
  it("a booked leg's mode is its booking's: set_mode on it is refused", async () => {
    const t = await boot();
    await t.ops.set_route(route as any, t.ctx);
    await t.ops.add_booking(flightOut, t.ctx);
    const r = await t.ops.change_route({ op: "set_mode", leg: "out", mode: "train" }, t.ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
  });
});

describe("run 5 B: every must they name is kept", () => {
  it("\"Pool and near the beach\": musts is asked back as a pool, near the beach", async () => {
    const t = await boot();
    await t.ops.set_brief({ place: "Goa", must_haves: ["pool"], near: "the beach", known: ["musts"] } as any, t.ctx);
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.focus).toContain("musts: a pool, near the beach");
  });
});
