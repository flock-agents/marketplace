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
import { importBooking } from "./bookings";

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
    const { fetch } = fake({ "blr airport": [12.97, 77.59], "cok airport": [10.15, 76.39] });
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
  it("a flight's bare airport code is asked as that airport; other places are asked as written", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ "blr airport": [13.19, 77.7], "cok airport": [10.15, 76.4], "sbc": [12.97, 77.56], "ers": [9.97, 76.29] });
    const f = addStop(kit, { kind: "flight", place: "BLR", to_place: "cok" });
    const t = addStop(kit, { kind: "train", place: "SBC", to_place: "ERS" });
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(row(kit, f.id)).toMatchObject({ lat: 13.19, lng: 77.7, to_lat: 10.15, to_lng: 76.4, coord: "exact" });
    expect(row(kit, t.id)).toMatchObject({ lat: 12.97, to_lat: 9.97, coord: "exact" });
    expect(calls.map((c) => decodeURIComponent(new URL(c.url).searchParams.get("q")!))).toEqual(["blr airport", "cok airport", "sbc", "ers"]);
  });
  it("a destination end that is not found falls back to the town, approximate", async () => {
    const { kit } = await boot();
    const { fetch } = fake({ "kochi airport": [10.15, 76.4], munnar: [10.09, 77.06] });
    const s = addStop(kit, { kind: "transit", place: "Kochi Airport", to_place: "Quiet Homestay" });
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(row(kit, s.id)).toMatchObject({ lat: 10.15, lng: 76.4, to_lat: 10.09, to_lng: 77.06, coord: "approximate" });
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
    expect(calls[0].url).toBe("https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=a");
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
  it("concurrent lookups of one place make one request", async () => {
    const { kit } = await boot();
    const { fetch, calls } = fake({ a: [1, 2] });
    const geo = createGeocoder({ fetch, minGapMs: 0, db: kit.db });
    const [x, y] = await Promise.all([geo.lookup("a"), geo.lookup(" A ")]);
    expect(calls).toHaveLength(1);
    expect(x).toEqual({ lat: 1, lng: 2 });
    expect(y).toEqual(x);
    // two separate geocoders (boot + import) racing for the same key also ask once, and never trip the unique key
    const two = fake({ b: [3, 4] });
    const g1 = createGeocoder({ fetch: two.fetch, minGapMs: 0, db: kit.db }), g2 = createGeocoder({ fetch: two.fetch, minGapMs: 0, db: kit.db });
    const r = await Promise.all([g1.lookup("b"), g2.lookup("b")]);
    expect(r[1]).toEqual({ lat: 3, lng: 4 });
    expect(two.calls.length).toBeLessThanOrEqual(2);
    expect(kit.db.select().from(schema.places).all().filter((p: any) => p.query === "b")).toHaveLength(1);
  });
  it("emits a change for each updated stop", async () => {
    const { kit } = await boot();
    const { fetch } = fake({ "tea museum": [1, 2] });
    const s = addStop(kit, { place: "Tea Museum" });
    const seen: unknown[][] = [];
    const orig = kit.emitChange.bind(kit);
    (kit as any).emitChange = (...a: unknown[]) => { seen.push(a); return (orig as any)(...a); };
    await resolvePins(kit, createGeocoder({ fetch, minGapMs: 0, db: kit.db }), "Munnar");
    expect(seen).toEqual([["stops", s.id, "update", "app"]]);
  });
  it("a miss older than 7 days is asked again", async () => {
    const { kit } = await boot();
    const old = new Date(Date.now() - 8 * 86400000).toISOString();
    kit.db.insert(schema.places).values({ query: "a", found: false, checked_at: old }).run();
    const { fetch, calls } = fake({ a: [5, 6] });
    const r = await createGeocoder({ fetch, minGapMs: 0, db: kit.db }).lookup("a");
    expect(calls).toHaveLength(1);
    expect(r).toEqual({ lat: 5, lng: 6 });
    expect(kit.db.select().from(schema.places).all()).toHaveLength(1);
    const recent = new Date(Date.now() - 6 * 86400000).toISOString();
    kit.db.insert(schema.places).values({ query: "z", found: false, checked_at: recent }).run();
    expect(await createGeocoder({ fetch, minGapMs: 0, db: kit.db }).lookup("z")).toBeNull();
    expect(calls).toHaveLength(1);
  });
  it("dragged start pin survives a destination lookup", async () => {
    const { kit } = await boot();
    const booking = (to: string) => ({ kind: "flight", provider: "IndiGo", ref: "A1", travellers: ["Shiva"], source: "chat",
      legs: [{ number: "6E 1", from: "BLR", to, depart_at: "2026-12-12T07:05" }] });
    const { fetch, calls } = fake({ "blr airport": [12.97, 77.59], "cok airport": [10.15, 76.39], "trv airport": [8.48, 76.92] });
    const geo = createGeocoder({ fetch, minGapMs: 0, db: kit.db });
    importBooking(kit, booking("COK"), "a1");
    await resolvePins(kit, geo, "Munnar");
    const id = (kit.db.select().from(stops).all() as any[])[0].id;
    kit.db.update(stops).set({ lat: 12.95, lng: 77.66, coord: "exact" }).where(eq(stops.id, id)).run();   // the person drags the start
    importBooking(kit, booking("TRV"), "a1");                                                               // the destination changes
    const asked = calls.length;
    await resolvePins(kit, geo, "Munnar");
    expect(row(kit, id)).toMatchObject({ lat: 12.95, lng: 77.66, to_lat: 8.48, to_lng: 76.92, coord: "exact", to_place: "TRV" });
    expect(calls.slice(asked).map((c) => decodeURIComponent(new URL(c.url).searchParams.get("q") ?? ""))).toEqual(["trv airport"]);
  });
  it("a non-2xx answer is not cached", async () => {
    const { kit } = await boot();
    const f = (async () => new Response("slow down", { status: 429 })) as unknown as typeof fetch;
    await expect(createGeocoder({ fetch: f, minGapMs: 0, db: kit.db }).lookup("a")).rejects.toThrow();
    expect(kit.db.select().from(schema.places).all()).toHaveLength(0);
  });
});
