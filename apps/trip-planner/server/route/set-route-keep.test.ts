// Fix round 3 (sims, waste C): Butler called set_route again right after the setup closed, with the same stops (the home
// city spelled another way, the way home ending at a city station). It rebuilt the rows, so the setup's find jobs answered
// "no such row". The same places (by the place matching add_booking uses) keep their rows: ids, options and find state.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "./routes";
import { agentOps } from "../agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-keep-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const rows = () => kit.sqlite.query("SELECT id, type, place, status FROM route_rows ORDER BY seq").all() as { id: string; type: string; place: string | null; status: string }[];
  return { kit, ops, ctx, rows };
};
const ROUTE = { start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2 } };

describe("set_route with the same places keeps the rows", () => {
  it("the same input: every row kept, a row's find state too", async () => {
    const t = await boot();
    await t.ops.set_route(ROUTE as any, t.ctx);
    const before = t.rows();
    await t.ops.find({ row_id: before[1].id }, t.ctx);
    await t.ops.set_route(ROUTE as any, t.ctx);
    const after = t.rows();
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(after[1].status).toBe("searching");
  });
  it("the same places spelled another way (Bangalore; the way home to Yelahanka): every row kept", async () => {
    const t = await boot();
    await t.ops.set_route(ROUTE as any, t.ctx);
    const before = t.rows();
    await t.ops.set_route({ ...ROUTE, start: { place: "Bangalore", date: "2026-12-25" }, end: { place: "Yelahanka", date: "2026-12-30" } } as any, t.ctx);
    expect(t.rows().map((r) => r.id)).toEqual(before.map((r) => r.id));
  });
  it("a place that only shares a word is another place: Goa and North Goa get their own rows", async () => {
    const t = await boot();
    await t.ops.set_route({ ...ROUTE, stops: [{ place: "Goa", nights: 4 }] } as any, t.ctx);
    const before = t.rows();
    await t.ops.set_route({ ...ROUTE, stops: [{ place: "North Goa", nights: 4 }] } as any, t.ctx);
    const after = t.rows();
    expect(after[0].id).toBe(before[0].id);
    expect(after[2].id).not.toBe(before[2].id);
    expect(after[2].place).toBe("North Goa");
  });
  it("another stop is a change: only the rows that changed are new", async () => {
    const t = await boot();
    await t.ops.set_route(ROUTE as any, t.ctx);
    const before = t.rows();
    await t.ops.set_route({ ...ROUTE, stops: [{ place: "Kochi", nights: 4 }] } as any, t.ctx);
    const after = t.rows();
    expect(after[0].id).toBe(before[0].id);
    expect(after[2].id).not.toBe(before[2].id);
  });
});
