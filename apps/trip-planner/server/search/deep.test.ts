import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { deepLook, needsLook, travelMinutes } from "./deep";
import type { CandidateRow } from "./types";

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
    const out = await deepLook(kit, rows);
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

  it("orders a tier-only rating by its proxy among numbers", async () => {
    const kit = await boot();
    const tier = (key: string, rating_tier: string) => stay({ key, rating: null, reviews: null, rating_tier: rating_tier as any });
    const out = await deepLook(kit, [tier("great", "great"), stay({ key: "num", rating: 8.5 }), tier("excellent", "excellent")]);
    expect(out.map((c) => c.key)).toEqual(["excellent", "num", "great"]);
  });

  it("says which finalists want a look", () => {
    expect(needsLook(stay({ photos: roomPhotos(3), recent_reviews: [{ text: "ok" }] }))).toBe(false);
    expect(needsLook(stay({ photos: roomPhotos(2), recent_reviews: [{ text: "ok" }] }))).toBe(true);
    expect(needsLook(stay({ photos: roomPhotos(3) }))).toBe(true);
    expect(needsLook(stay({ photos: roomPhotos(3), recent_reviews: [{ text: "ok" }], rating: null, rating_tier: "excellent" }))).toBe(true);
    expect(needsLook({ ...stay(), kind: "flight" })).toBe(false);
  });

  it("no approved activities leaves minutes empty", async () => {
    const kit = await boot();
    addActivity(kit, "Tea museum", 10.1, 77.1, "suggested");
    addActivity(kit, "No coords", null, null);
    const none = await deepLook(kit, [stay({ key: "a", lat: 10.0889, lng: 77.0595 })]);
    expect(none[0].minutes_to_activities).toBeNull();
    addActivity(kit, "Dam", 10.1076, 77.1236);
    addActivity(kit, "Viewpoint", 10.0889, 77.0595);
    const some = await deepLook(kit, [stay({ key: "a", lat: 10.0889, lng: 77.0595 }), stay({ key: "b", rating: 8 })]);
    const a = some.find((c) => c.key === "a")!, b = some.find((c) => c.key === "b")!;
    expect(a.minutes_to_activities).toBe(Math.round((travelMinutes({ lat: 10.0889, lng: 77.0595 }, { lat: 10.1076, lng: 77.1236 }) + 0) / 2));
    expect(b.minutes_to_activities).toBeNull(); // no coordinates of its own
  });
});
