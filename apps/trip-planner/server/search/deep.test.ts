import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { deepLook, travelMinutes } from "./deep";
import type { CandidateRow, SearchApi } from "./types";

const boot = async () => {
  const kit = await mountKit({ hono: new Hono(), env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-deep-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  (kit.db as any).delete(schema.activities).run();
  return kit;
};
const addActivity = (kit: any, name: string, lat: number | null, lng: number | null, status = "approved") =>
  kit.db.insert(schema.activities).values({ name, lat, lng, status, updated_by: "t" }).run();

const brief: any = { start_date: "2026-12-20", end_date: "2026-12-23", adults: 2, children_ages: [5] };
let n = 0;
const stay = (o: Partial<CandidateRow> & { price?: number } = {}): CandidateRow => ({
  kind: "stay", key: o.key ?? `k${++n}`, name: o.key ?? `Hotel ${n}`, lat: null, lng: null,
  rating: 9, rating_site: "google", reviews: 100,
  offers: [{ site: "google", price_total: o.price ?? 8000, url: "u" }],
  photos: [], recent_reviews: [], trip: null, property_token: null, ...o,
});
const roomPhotos = (k: number) => Array.from({ length: k }, (_, i) => ({ url: `r${i}`, room: true }));
const unavailable = { ok: false as const, code: "unavailable" as const, message: "no" };
const api = (hotel: SearchApi["hotel"]): SearchApi =>
  ({ hotels: async () => unavailable, hotel, flights: async () => unavailable, web: async () => unavailable });

describe("deep look", () => {
  it("travel minutes from distance", () => {
    // Munnar town (10.0889, 77.0595) to Mattupetty Dam (10.1076, 77.1236): about 7.3 km straight
    // (the ~13 km usually quoted is by road). 7.3 km x 1.4 / 30 km/h = 20.4 min.
    const m = travelMinutes({ lat: 10.0889, lng: 77.0595 }, { lat: 10.1076, lng: 77.1236 });
    expect(Math.abs(m - Math.round(7.3 * 1.4 / 30 * 60))).toBeLessThanOrEqual(2);
    // 13 km straight is 36 min: one degree of latitude is 111.19 km, so 13 km = 0.11692 degrees.
    expect(Math.abs(travelMinutes({ lat: 10, lng: 77 }, { lat: 10 + 13 / 111.19, lng: 77 }) - 36)).toBeLessThanOrEqual(2);
  });

  it("keeps the top fifteen by rating then price", async () => {
    const kit = await boot();
    const rows = Array.from({ length: 18 }, (_, i) => stay({ key: `s${i}`, rating: 8 + (i % 3) * 0.5, price: 5000 + i * 100 }));
    const out = await deepLook(kit, {}, rows, brief);
    const fin = out.filter((c) => c.state === "finalist");
    expect(fin.length).toBe(15);
    expect(out.slice(0, 15).every((c) => c.state === "finalist")).toBe(true);
    const dropped = out.filter((c) => c.state === "dropped");
    expect(dropped.length).toBe(3);
    expect(dropped.every((c) => c.reason === "not_top")).toBe(true);
    // lowest rated (8.0) with highest prices are dropped: s15, s12, s9 are 8.0? i%3==0 -> 8.0: i=0,3,...,15; dearest three are 15,12,9
    expect(dropped.map((c) => c.key).sort()).toEqual(["s12", "s15", "s9"]);
    // within a rating, cheaper first
    expect(out[0].key).toBe("s2");
    expect(out[1].key).toBe("s5");
  });

  it("fetches details only when photos or reviews are missing", async () => {
    const kit = await boot();
    const calls: any[] = [];
    const a = api(async (q) => { calls.push(q); return { ok: true, items: { photos: [{ url: "d1", room: true }, { url: "r0", room: true }], recent_reviews: [{ text: "lovely" }], lat: 10.1, lng: 77.1 } }; });
    const full = stay({ key: "full", property_token: "t1", photos: roomPhotos(3), recent_reviews: [{ text: "ok" }], rating: 9.5 });
    const fewPhotos = stay({ key: "few", property_token: "t2", photos: roomPhotos(2), recent_reviews: [{ text: "ok" }], lat: 1, lng: 2, rating: 9.4 });
    const noReviews = stay({ key: "norev", property_token: "t3", photos: roomPhotos(3), rating: 9.3 });
    const noToken = stay({ key: "notoken", rating: 9.2 });
    const flight: CandidateRow = { ...stay({ key: "fl", property_token: "t5" }), kind: "flight" };
    const out = await deepLook(kit, { api: a }, [full, fewPhotos, noReviews, noToken, flight], brief);
    expect(calls.map((c) => c.property_token).sort()).toEqual(["t2", "t3"]);
    expect(calls[0]).toMatchObject({ check_in: "2026-12-20", check_out: "2026-12-23", adults: 2, children_ages: [5] });
    const by = (k: string) => out.find((c) => c.key === k)!;
    expect(by("few").photos.map((p) => p.url)).toEqual(["r0", "r1", "d1"]);
    expect(by("few").recent_reviews.map((r) => r.text)).toEqual(["ok", "lovely"]);
    expect([by("few").lat, by("few").lng]).toEqual([1, 2]); // already had coordinates
    expect([by("norev").lat, by("norev").lng]).toEqual([10.1, 77.1]); // filled when missing
    expect(by("full").photos.length).toBe(3);
  });

  it("a details failure keeps the candidate", async () => {
    const kit = await boot();
    const bad = stay({ key: "bad", property_token: "tb", rating: 9.5 });
    const boom = stay({ key: "boom", property_token: "tc", rating: 9.4 });
    const a = api(async (q) => { if (q.property_token === "tc") throw new Error("down"); return unavailable; });
    const out = await deepLook(kit, { api: a }, [bad, boom], brief);
    expect(out.map((c) => [c.key, c.state, c.photos.length, c.recent_reviews.length])).toEqual([["bad", "finalist", 0, 0], ["boom", "finalist", 0, 0]]);
  });

  it("no approved activities leaves minutes empty", async () => {
    const kit = await boot();
    addActivity(kit, "Tea museum", 10.1, 77.1, "suggested");
    addActivity(kit, "No coords", null, null);
    const none = await deepLook(kit, {}, [stay({ key: "a", lat: 10.0889, lng: 77.0595 })], brief);
    expect(none[0].minutes_to_activities).toBeNull();
    addActivity(kit, "Dam", 10.1076, 77.1236);
    addActivity(kit, "Viewpoint", 10.0889, 77.0595);
    const some = await deepLook(kit, {}, [stay({ key: "a", lat: 10.0889, lng: 77.0595 }), stay({ key: "b", rating: 8 })], brief);
    const a = some.find((c) => c.key === "a")!, b = some.find((c) => c.key === "b")!;
    expect(a.minutes_to_activities).toBe(Math.round((travelMinutes({ lat: 10.0889, lng: 77.0595 }, { lat: 10.1076, lng: 77.1236 }) + 0) / 2));
    expect(b.minutes_to_activities).toBeNull(); // no coordinates of its own
  });
});
