import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { eq } from "drizzle-orm";
import { deepLook, needsLook, travelMinutes } from "./deep";
import { searchRoutes } from "./routes";
import { setBrief } from "./brief";
import { startSearch as begin, addCandidates } from "./gather";
import { agentOps } from "../agentOps";
import type { CandidateInput, CandidateRow } from "./types";

/** Starts a search as the agent does and answers its hotels search tool call with the deps' hotels (in candidate form). */
const startSearch = async (kit: any, deps: any, kind: "stay" | "travel") => {
  const res = await begin(kit, deps, kind, "agent:a") as any;
  if (!res.ok) return res;
  if (res.search.length) await addCandidates(kit, deps, { run_id: res.run_id, site: "search", items: res.search.some((s: any) => s.kind === "hotels") ? deps.hotels : [], done: true }, "agent:a");
  return res;
};

const boot = async () => {
  const kit = await mountKit({ hono: new Hono(), env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-deep-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  (kit.db as any).delete(schema.activities).run();
  return kit;
};
const addActivity = (kit: any, name: string, lat: number | null, lng: number | null, status = "approved") =>
  kit.db.insert(schema.activities).values({ name, lat, lng, status, updated_by: "t" }).run();

let n = 0;
const stay = (o: Partial<CandidateRow> & { price?: number } = {}): CandidateRow => ({
  kind: "stay", key: o.key ?? `k${++n}`, name: o.key ?? `Hotel ${n}`, lat: null, lng: null,
  rating: 9, rating_site: "google", reviews: 100,
  offers: [{ site: "google", price_total: o.price ?? 8000, url: "u" }],
  photos: [], recent_reviews: [], trip: null, property_token: null, ...o,
});
const roomPhotos = (k: number) => Array.from({ length: k }, (_, i) => `https://img/r${i}.jpg`);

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
    // Reviews no longer decide it: a number and three photos (any photos) are enough.
    expect(needsLook(stay({ photos: roomPhotos(3) }))).toBe(false);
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

// The look closer: Parallel gives tiers, not numbers; the agent reads the finalists' seller pages.
const tierStay = (name: string, tier: CandidateInput["rating_tier"], site: string, total: number): CandidateInput => ({
  kind: "stay", name, rating_tier: tier, offer: { site, price_total: total, url: `https://${site}.example/${encodeURIComponent(name)}`, api: true },
  photos: [`https://img/${encodeURIComponent(name)}.jpg`],
});
const FULL: CandidateInput = {
  kind: "stay", name: "Full House", rating: 9, reviews: 200, offer: { site: "booking", price_total: 22000, url: "https://booking.example/full" },
  photos: [1, 2, 3].map((i) => `https://img/full/${i}.jpg`), recent_reviews: [{ text: "Warm hosts" }],
};
const PARALLEL = [
  tierStay("Tea Valley", "excellent", "booking", 20000), tierStay("Misty Hills", "great", "airbnb", 18000),
  tierStay("Rose Cottage", "excellent", "makemytrip", 19000), tierStay("Fair Inn", "fair", "agoda", 12000), FULL,
];
const bootRun = async (hotels: CandidateInput[] = PARALLEL) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-look-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const woken: { name: string; payload: any }[] = [];
  let clock = new Date("2026-11-23T10:00:00Z");
  const deps = { hotels, intent: async (name: string, payload: any) => { woken.push({ name, payload }); return { ok: true }; }, now: () => clock, tell: async (news: any) => { woken.push({ name: "news", payload: news }); } };
  searchRoutes(hono, kit, deps);
  const r = setBrief(kit, { place: "Munnar", start_date: "2026-12-20", end_date: "2026-12-24", adults: 2, children_ages: [6], stay_budget_per_night: 6000, stay_sites: ["google"] }, "user:o");
  if (!r.ok) throw new Error(r.say);
  const run = (id: string) => kit.db.select().from(schema.search_runs).where(eq(schema.search_runs.id, id)).get() as any;
  const byName = (id: string) => Object.fromEntries((kit.db.select().from(schema.candidates).where(eq(schema.candidates.run_id, id)).all() as any[]).map((c) => [c.name, c]));
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const told = () => woken.filter((w) => w.name === "news").map((w) => w.payload);
  return { hono, kit, deps, woken, run, byName, ops, ctx, told, setClock: (d: Date) => { clock = d; } };
};
const roomShots = (name: string) => [1, 2, 3].map((i) => ({ url: `https://seller/${name}/room${i}.jpg`, room: true }));

describe("look closer", () => {
  it("finalists missing numbers wake one look-closer job", async () => {
    const { kit, deps, woken, run, byName, hono, told } = await bootRun();
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(run(run_id)).toMatchObject({ status: "looking", deadline_at: "2026-11-23T10:20:00.000Z" });
    const looks = woken.filter((w) => w.name === "look-closer");
    expect(looks.length).toBe(1);
    const p = looks[0].payload;
    expect(p.run_id).toBe(run_id);
    expect(p.api).toBe(`/api/search/${run_id}/details`);
    const rows = byName(run_id);
    // Full House has its number and three photos: no look. Fair Inn is dropped on its tier.
    expect(p.items.map((i: any) => i.name).sort()).toEqual(["Misty Hills", "Rose Cottage", "Tea Valley"]);
    expect(p.items.find((i: any) => i.name === "Tea Valley")).toEqual({ id: rows["Tea Valley"].id, name: "Tea Valley", urls: ["https://booking.example/Tea%20Valley"] });
    expect([rows["Fair Inn"].state, rows["Fair Inn"].reason]).toEqual(["dropped", "rating"]);
    expect(["Tea Valley", "Misty Hills", "Rose Cottage", "Full House"].map((n) => rows[n].state)).toEqual(["finalist", "finalist", "finalist", "finalist"]);
    expect(told()).toEqual([]);
    const view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.run).toMatchObject({ status: "looking", looking_at: 4 });
  });

  it("details from the look set numbers and the per-site bar drops a low one", async () => {
    const { kit, deps, run, byName, ops, ctx, told } = await bootRun();
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const ids = byName(run_id);
    const res = await ops.add_details({ run_id, done: true, items: [
      { id: ids["Tea Valley"].id, site: "Booking.com", rating: 8.6, rating_scale: 10, reviews: 300, recent_reviews: [{ text: "Spotless rooms", date: "2026-11-01" }],
        photos: [...roomShots("tea"), { url: "https://seller/tea/pool.jpg", room: false }], cancellation: "Free cancellation until 15 Dec" },
      // Airbnb's bar is 4.7/5: 4.5 is under it.
      { id: ids["Misty Hills"].id, site: "Airbnb", rating: 4.5, rating_scale: 5, reviews: 80 },
      // MakeMyTrip 4.3/5 is over its bar, but 12 reviews are too few to trust.
      { id: ids["Rose Cottage"].id, site: "MakeMyTrip", rating: 4.3, rating_scale: 5, reviews: 12 },
      { id: "nobody", site: "Booking.com", rating: 9 },
    ] }, ctx) as any;
    expect(res).toEqual({ ok: true, updated: 3, skipped: 1 });
    expect(run(run_id).status).toBe("done");
    const rows = byName(run_id);
    const tea = rows["Tea Valley"];
    expect([tea.state, tea.rating, tea.rating_site, tea.reviews, tea.cancellation]).toEqual(["shown", 8.6, "booking", 300, "Free cancellation until 15 Dec"]);
    // Parallel's image plus every seller photo (the old {url, room} shape still accepted), stored as links.
    expect(JSON.parse(tea.photos)).toEqual(["https://img/Tea%20Valley.jpg", ...[1, 2, 3].map((i) => `https://seller/tea/room${i}.jpg`), "https://seller/tea/pool.jpg"]);
    expect(JSON.parse(tea.recent_reviews)).toEqual([{ text: "Spotless rooms", date: "2026-11-01" }]);
    expect(tea.why).toStartWith("8.6 on Booking");
    expect(tea.updated_by).toBe("agent:trip-agent");
    expect([rows["Misty Hills"].state, rows["Misty Hills"].reason, rows["Misty Hills"].rating]).toEqual(["dropped", "rating", 9]);
    expect([rows["Rose Cottage"].state, rows["Rose Cottage"].reason]).toEqual(["dropped", "few_reviews"]);
    expect(rows["Full House"].state).toBe("shown");
    expect(told()).toEqual([{ kind: "search_done", place: "Munnar", stays_found: 2, travel_options_found: 0 }]);
    // The look is over: later details are refused.
    expect(await ops.add_details({ run_id, done: true, items: [] }, ctx)).toMatchObject({ code: "APP_REFUSED", status: 409 });
  });

  it("the look deadline finishes the run on what it has", async () => {
    const { kit, deps, run, byName, hono, setClock, ops, ctx } = await bootRun();
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const ids = byName(run_id);
    await ops.add_details({ run_id, done: false, items: [{ id: ids["Tea Valley"].id, site: "booking", rating: 9.6, reviews: 500, photos: roomShots("tea"), recent_reviews: [{ text: "Lovely" }] }] }, ctx);
    expect(run(run_id).status).toBe("looking");
    setClock(new Date("2026-11-23T10:19:00Z"));
    expect((await (await hono.request(`/api/search/${run_id}`)).json() as any).run.status).toBe("looking");
    setClock(new Date("2026-11-23T10:21:00Z"));
    const got = await (await hono.request(`/api/search/${run_id}`)).json() as any;
    expect(got.run.status).toBe("done");
    const rows = byName(run_id);
    expect(rows["Tea Valley"].rank).toBe(1);
    // Never looked at: still shown, ranked on the tier, not labelled few_reviews, and the why line names the tier.
    for (const [n, tier] of [["Misty Hills", "great"], ["Rose Cottage", "excellent"]]) {
      expect(rows[n].state).toBe("shown");
      expect(JSON.parse(rows[n].labels)).not.toContain("few_reviews");
      expect(rows[n].why).toStartWith(`Rated ${tier} · `);
    }
  });

  it("a Booking 4.8 without a scale is out of 10, under the bar (not doubled to 9.6)", async () => {
    const { kit, deps, run, byName, ops, ctx } = await bootRun([tierStay("Tea Valley", "excellent", "booking", 20000), tierStay("Misty Hills", "great", "airbnb", 18000)]);
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const ids = byName(run_id);
    await ops.add_details({ run_id, done: true, items: [
      { id: ids["Tea Valley"].id, site: "Booking.com", rating: 4.8, reviews: 300 },
      // Airbnb is out of 5: 4.92 is 9.84, over its 9.4 bar.
      { id: ids["Misty Hills"].id, site: "Airbnb", rating: 4.92, reviews: 90 },
    ] }, ctx);
    expect(run(run_id).status).toBe("done");
    const rows = byName(run_id);
    expect([rows["Tea Valley"].rating, rows["Tea Valley"].state, rows["Tea Valley"].reason]).toEqual([4.8, "dropped", "rating"]);
    expect([rows["Misty Hills"].rating, rows["Misty Hills"].state]).toEqual([9.84, "shown"]);
  });

  it("a later page read with fewer reviews does not replace the number; one with more does; only https photos kept", async () => {
    const { kit, deps, byName, ops, ctx } = await bootRun();
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const id = byName(run_id)["Tea Valley"].id;
    await ops.add_details({ run_id, done: false, items: [
      { id, site: "booking", rating: 9.2, rating_scale: 10, reviews: 500, photos: [{ url: "https://seller/tea/room1.jpg", room: true }, "javascript:alert(1)", { url: "data:image/png;base64,x", room: true }] },
      { id, site: "makemytrip", rating: 4, rating_scale: 5, reviews: 40, photos: ["https://seller/tea/room2.jpg", "http://seller/tea/plain.jpg", "https://seller/tea/room1.jpg"] },
    ] }, ctx);
    let tea = byName(run_id)["Tea Valley"];
    expect([tea.rating, tea.rating_site, tea.reviews]).toEqual([9.2, "booking", 500]);
    expect(JSON.parse(tea.photos)).toEqual(["https://img/Tea%20Valley.jpg", "https://seller/tea/room1.jpg", "https://seller/tea/room2.jpg"]);
    await ops.add_details({ run_id, done: false, items: [{ id, site: "agoda", rating: 8.9, rating_scale: 10, reviews: 1200 }] }, ctx);
    tea = byName(run_id)["Tea Valley"];
    expect([tea.rating, tea.rating_site, tea.reviews]).toEqual([8.9, "agoda", 1200]);
  });

  it("when the bar leaves nobody, the untrusted ones stay, labelled", async () => {
    const { kit, deps, run, byName, ops, ctx } = await bootRun([tierStay("Tea Valley", "excellent", "booking", 20000), tierStay("Misty Hills", "great", "airbnb", 18000)]);
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const ids = byName(run_id);
    await ops.add_details({ run_id, done: true, items: [
      { id: ids["Tea Valley"].id, site: "booking", rating: 8.8, reviews: 6 },
      { id: ids["Misty Hills"].id, site: "airbnb", rating: 4.2, rating_scale: 5, reviews: 90 },
    ] }, ctx);
    expect(run(run_id).status).toBe("done");
    const rows = byName(run_id);
    expect([rows["Tea Valley"].state, JSON.parse(rows["Tea Valley"].labels)]).toEqual(["shown", ["few_reviews", "photos_unchecked"]]);
    expect([rows["Misty Hills"].state, rows["Misty Hills"].reason]).toEqual(["dropped", "rating"]);
  });
});
