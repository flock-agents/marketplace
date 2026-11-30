import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { seed } from "../db/seed";
import { routeRoutes } from "./routes";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-setroute-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  return { hono, kit };
};
const hyderabad = {
  start: { place: "Bengaluru", date: "2026-12-04" },
  stops: [{ place: "Hyderabad", nights: 1 }],
  end: { place: "Bengaluru", date: "2026-12-05" },
};
const samples = (kit: any) => (kit.sqlite.query("SELECT count(*) AS n FROM _samples").get() as { n: number }).n;
const places = (kit: any) => (kit.sqlite.query("SELECT place FROM route_rows WHERE place IS NOT NULL ORDER BY seq").all() as { place: string }[]).map((r) => r.place);

describe("set_route on an app still holding the sample trip", () => {
  it("clears the samples first, so only the trip that was set is left", async () => {
    const { hono, kit } = await boot();
    expect(samples(kit)).toBeGreaterThan(0);
    expect(places(kit)).toContain("Budapest");
    const r = await hono.request("/api/route", { method: "POST", headers: { "Content-Type": "application/json", "x-flock-agent": "family-butler" }, body: JSON.stringify(hyderabad) });
    expect(r.status).toBe(200);
    expect(samples(kit)).toBe(0);
    expect(places(kit)).toEqual(["Bengaluru", "Hyderabad", "Bengaluru"]);
    for (const t of ["stops", "activities", "candidates", "places"]) {
      const rows = (await (await hono.request(`/api/_data/${t}?limit=200`)).json() as any).rows ?? [];
      expect(rows.filter((x: any) => x._sample)).toHaveLength(0);
    }
  });
  it("a route refused for its nights keeps the samples", async () => {
    const { hono, kit } = await boot();
    const n = samples(kit);
    const r = await hono.request("/api/route", { method: "POST", headers: { "Content-Type": "application/json", "x-flock-agent": "family-butler" }, body: JSON.stringify({ ...hyderabad, stops: [{ place: "Hyderabad", nights: 4 }] }) });
    expect(r.status).toBe(400);
    expect(samples(kit)).toBe(n);
  });
  it("a call with no route in it keeps the samples", async () => {
    const { hono, kit } = await boot();
    const n = samples(kit);
    const r = await hono.request("/api/route", { method: "POST", headers: { "Content-Type": "application/json", "x-flock-agent": "family-butler" }, body: "null" });
    expect(r.status).toBe(400);
    expect(samples(kit)).toBe(n);
  });
});
