import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { stops } from "./db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { createGeocoder, resolvePins } from "./geo";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-geo-")), apiUrl: null, token: null, agent: null } },
    { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  return { kit };
};

type Call = { url: string; headers: Record<string, string>; at: number };
/** A fake Nominatim: answers by the place named in `q`; unknown places get []. */
const fake = (known: Record<string, [number, number]>, opts: { fail?: boolean } = {}) => {
  const calls: Call[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string>, at: Date.now() });
    if (opts.fail) throw new Error("network down");
    const q = decodeURIComponent(new URL(url).searchParams.get("q") ?? "").toLowerCase();
    const hit = known[q];
    return new Response(JSON.stringify(hit ? [{ lat: String(hit[0]), lon: String(hit[1]) }] : []), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetch: fakeFetch, calls };
};

const addStop = (kit: any, over: Record<string, unknown> = {}) =>
  kit.db.insert(stops).values({ day: "2026-12-12", kind: "activity", title: "x", coord: "none", ...over }).returning().get();
const row = (kit: any, id: string) => kit.db.select().from(stops).where(eq(stops.id, id)).get();

describe("coordinates", () => {
  it("hit sets exact", async () => {
    const { kit } = await boot();
    const { fetch } = fake({ "tea museum, munnar": [10.08, 77.06] });
    const s = addStop(kit, { place: "Tea Museum, Munnar" });
    const n = await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(n).toBe(1);
    expect(row(kit, s.id)).toMatchObject({ lat: 10.08, lng: 77.06, coord: "exact" });
  });
  it("fills the destination end of a leg", async () => {
    const { kit } = await boot();
    const { fetch } = fake({ blr: [12.97, 77.59], cok: [10.15, 76.39] });
    const s = addStop(kit, { kind: "flight", place: "BLR", to_place: "COK" });
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(row(kit, s.id)).toMatchObject({ lat: 12.97, lng: 77.59, to_lat: 10.15, to_lng: 76.39, coord: "exact" });
  });
  it("miss falls back to town as approximate", async () => {
    const { kit } = await boot();
    const { fetch } = fake({ munnar: [10.09, 77.06] });
    const s = addStop(kit, { place: "Quiet Homestay" });
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(row(kit, s.id)).toMatchObject({ lat: 10.09, lng: 77.06, coord: "approximate" });
  });
  it("leaves none when the town is not found either", async () => {
    const { kit } = await boot();
    const { fetch } = fake({});
    const s = addStop(kit, { place: "Quiet Homestay" });
    const n = await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Nowhere");
    expect(n).toBe(0);
    expect(row(kit, s.id).coord).toBe("none");
  });
  it("misses are cached", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ munnar: [10.09, 77.06] });
    addStop(kit, { place: "Quiet Homestay" });
    const geo = createGeocoder({ fetch, minGapMs: 0, db: kit.db });
    await resolvePins(kit, geo, "Munnar");
    const first = calls.length;
    expect(first).toBe(2); // the place (miss) and the town
    kit.db.update(stops).set({ coord: "none", lat: null, lng: null }).run();
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(calls.length).toBe(first);
  });
  it("exact pins are never re-geocoded", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ "tea museum": [1, 2] });
    const s = addStop(kit, { place: "Tea Museum", lat: 10.5, lng: 77.5, coord: "exact" });
    const n = await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(n).toBe(0);
    expect(calls).toHaveLength(0);
    expect(row(kit, s.id)).toMatchObject({ lat: 10.5, lng: 77.5, coord: "exact" });
  });
  it("requests are spaced", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ a: [1, 1], b: [2, 2] });
    const geo = createGeocoder({ fetch, minGapMs: 50, db: kit.db });
    await Promise.all([geo.lookup("a"), geo.lookup("b")]);
    expect(calls).toHaveLength(2);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(48);
  });
  it("sends the generic user agent", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ a: [1, 1] });
    await createGeocoder({ fetch, minGapMs: 0, db: kit.db }).lookup(" A ");
    expect(calls[0].headers["User-Agent"]).toBe("FlockTripPlanner/0.1");
    expect(calls[0].url).toBe("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=a");
  });
  it("network error leaves none and does not cache", async () => {
    const { kit } = await boot();
    const down = fake({}, { fail: true });
    const s = addStop(kit, { place: "Tea Museum" });
    const n = await resolvePins(kit, createGeocoder({ fetch: down.fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(n).toBe(0);
    expect(row(kit, s.id).coord).toBe("none");
    expect(kit.db.select().from(schema.places).all()).toHaveLength(0);
    const up = fake({ "tea museum": [3, 4] });
    await resolvePins(kit, createGeocoder({ fetch: up.fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(row(kit, s.id)).toMatchObject({ lat: 3, lng: 4, coord: "exact" });
  });
});
