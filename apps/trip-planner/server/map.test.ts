import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { agentOps } from "./agentOps";
import { createGeocoder } from "./geo";
import { mapRoutes } from "./map";
import { activities } from "./search/schema";
import { route_rows } from "./db/schema";
import { routeRoutes } from "./route/routes";

const ROUTE = {
  start: { place: "Bangalore", date: "2027-10-28" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Atlantis", nights: 2 }],
  end: { place: "Bangalore", date: "2027-11-05" },
};
const KNOWN: Record<string, [string, string]> = { bangalore: ["12.97", "77.59"], budapest: ["47.49", "19.04"], prague: ["50.08", "14.43"] };

const boot = async (route: unknown = ROUTE) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-map-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    const q = decodeURIComponent(url.split("q=")[1]);
    asked.push(q);
    const hit = KNOWN[q];
    return new Response(JSON.stringify(hit ? [{ lat: hit[0], lon: hit[1] }] : []), { status: 200 });
  }) as unknown as typeof fetch;
  const geo = createGeocoder({ db: kit.db, fetch: fetcher, minGapMs: 0 });
  mapRoutes(hono, kit, geo);
  routeRoutes(hono, kit, {});
  const set = await agentOps(() => hono).set_route(route as any, { platform: {} as any, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any);
  expect(set).toMatchObject({ ok: true });
  const events: string[] = [];
  kit.ctx.events.subscribe((e: { table: string }) => events.push(e.table));
  const map = async () => ((await (await hono.request("/api/map")).json()) as { coords: Record<string, { lat: number; lng: number } | null> }).coords;
  return { kit, geo, asked, events, map, hono };
};
const settle = () => new Promise((r) => setTimeout(r, 30));

describe("GET /api/map", () => {
  it("lists each route place once, null until the geocoder has found it, then its point", async () => {
    const t = await boot();
    expect(await t.map()).toEqual({ Bangalore: null, Budapest: null, Prague: null, Atlantis: null });
    await settle();
    expect(t.asked.sort()).toEqual(["atlantis", "bangalore", "budapest", "prague"]);
    expect(t.events.filter((x) => x === "places")).toHaveLength(3); // the page reads again once a place is found
    expect(await t.map()).toEqual({ Bangalore: { lat: 12.97, lng: 77.59 }, Budapest: { lat: 47.49, lng: 19.04 }, Prague: { lat: 50.08, lng: 14.43 }, Atlantis: null });
  });
  it("never invents a point: a place not found stays null and is not asked again on the next read", async () => {
    const t = await boot();
    await t.map(); await settle();
    const n = t.asked.length;
    expect((await t.map()).Atlantis).toBeNull();
    await settle();
    expect(t.asked.length).toBe(n);
  });
  it("Home is not a place on a map and is never looked up", async () => {
    const t = await boot({ ...ROUTE, start: { place: "Home", date: "2027-10-28" }, end: { place: "Home", date: "2027-11-05" } });
    expect((await t.map()).Home).toBeNull();
    await settle();
    expect(t.asked).not.toContain("home");
  });
  it("a placed activity with no stop of its own is a point of the stop its day is in (as Places & days places it)", async () => {
    const t = await boot();
    const budapest = t.kit.db.select().from(route_rows).all().find((r) => r.place === "Budapest")!;
    t.kit.db.insert(activities).values({ name: "Thermal bath", status: "kept", day: "2027-10-29", start: "10:00", lat: 47.5, lng: 19.05, source: "agent", updated_by: "app" } as any).run();
    t.kit.db.insert(activities).values({ name: "Undated idea", status: "suggested", lat: 47.5, lng: 19.06, source: "agent", updated_by: "app" } as any).run();
    const spots = ((await (await t.hono.request("/api/map")).json()) as any).spots;
    expect(spots).toEqual([{ name: "Thermal bath", lat: 47.5, lng: 19.05, stopId: budapest.id }]);
  });
});
