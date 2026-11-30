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

const T0 = new Date("2026-11-03T10:00:00.000Z");
const boot = async () => {
  const clock = { t: T0 };
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-asks-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const intent = async () => ({ ok: true });
  searchRoutes(hono, kit, { intent });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent, now: () => clock.t });
  const ops = agentOps(() => hono);
  const send = (method: string, path: string, body?: unknown) => hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  await ops.set_route({ start: { place: "Home", date: "2026-11-03" }, stops: [{ place: "Amsterdam", nights: 3 }], end: { place: "Home", date: "2026-11-06" } } as any, { platform: {} as any, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
  const route = (await (await send("GET", "/api/route")).json()) as any;
  const stop = route.rows.find((r: any) => r.place === "Amsterdam");
  const day = route.stops[stop.id].from as string;
  const get = async () => (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
  return { clock, send, stop, day, get, kit };
};

describe("pending asks on the days read", () => {
  it("records an Ideas ask for a free slot, keeps it across reads, and drops it at 10 minutes", async () => {
    const t = await boot();
    const key = `ideas:${t.stop.id}:${t.day}:10:00:12:00`;
    expect((await t.get()).asks).toEqual({});
    expect((await t.send("POST", `/api/days/${t.stop.id}/ideas`, { day: t.day, start: "10:00", end: "12:00" })).status).toBe(200);
    expect(Object.keys((await t.get()).asks)).toEqual([key]);
    t.clock.t = new Date(T0.getTime() + 9 * 60_000 + 59_000);
    expect(Object.keys((await t.get()).asks)).toEqual([key]);
    t.clock.t = new Date(T0.getTime() + 10 * 60_000);
    expect((await t.get()).asks).toEqual({});
  });
  it("clears the ask once new ideas land for that stop", async () => {
    const t = await boot();
    await t.send("POST", `/api/days/${t.stop.id}/ideas`, { day: t.day, start: "10:00", end: "12:00" });
    expect(Object.keys((await t.get()).asks).length).toBe(1);
    const { activities } = await import("../search/schema");
    t.kit.db.insert(activities).values({ name: "Museum", place: "Museum", why: "Art", day: t.day, start: "10:00", end: "12:00", stop_id: t.stop.id, updated_by: "agent" } as any).run();
    expect((await t.get()).asks).toEqual({});
  });
  it("does not record an ask the agent refused", async () => {
    const t = await boot();
    const r = await t.send("POST", `/api/days/${t.stop.id}/ideas`, { day: "1999-01-01", start: "10:00", end: "12:00" });
    expect(r.status).toBe(400);
    expect((await t.get()).asks).toEqual({});
  });
  it("a Route read leaves a Days ask pending, and a Days read leaves a Find more ask", async () => {
    const t = await boot();
    await t.send("POST", `/api/days/${t.stop.id}/ideas`, { day: t.day, start: "10:00", end: "12:00" });
    await t.send("GET", "/api/route");
    expect(Object.keys((await t.get()).asks).length).toBe(1);
    const { asks } = await import("../db/schema");
    const { recordAsk } = await import("../asks");
    recordAsk(t.kit, "more:r1", [], t.clock.t);
    await t.get();
    expect((t.kit.db.select().from(asks).all() as any[]).map((a) => a.key).sort()).toEqual([`ideas:${t.stop.id}:${t.day}:10:00:12:00`, "more:r1"].sort());
  });
});
