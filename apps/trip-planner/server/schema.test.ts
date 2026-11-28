import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";

const boot = async () => {
  const hono = new Hono();
  await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-schema-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  return hono;
};

describe("trip planner data", () => {
  it("exposes only stops and activities", async () => {
    // The kit lists a private table by name with its route hint only (no columns, no /api/_data route).
    const s = await (await (await boot()).request("/api/_data/_schema")).json() as any;
    expect(Object.entries(s.tables).filter(([, t]: [string, any]) => t.columns).map(([n]) => n)).toEqual(["activities", "stops"]);
    expect(Object.keys(s.tables).sort()).toEqual(["activities", "bookings", "brief", "candidates", "change_log", "places", "rejections", "route_rows", "search_runs", "status_checks", "stops"]);
    for (const n of ["bookings", "places", "status_checks", "brief", "search_runs", "candidates", "rejections", "route_rows", "change_log"]) expect(s.tables[n].routes).toBeString();
    expect((await (await boot()).request("/api/_data/bookings")).status).toBe(404);
  });
  it("stops has no passport or id column", async () => {
    const s = await (await (await boot()).request("/api/_data/_schema")).json() as any;
    const names = (s.tables.stops.columns as { name: string }[]).map((c) => c.name);
    expect(names.length).toBeGreaterThan(10);
    for (const n of names) expect(n).not.toMatch(/passport|aadhaar|id_number/);
  });
  it("seeds a sample trip", async () => {
    const rows = (await (await (await boot()).request("/api/_data/stops?limit=100")).json() as any).rows as { kind: string; _sample: boolean }[];
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.every((r) => r._sample === true)).toBe(true);
    for (const k of ["flight", "stay", "activity"]) expect(rows.map((r) => r.kind)).toContain(k);
  });
});
