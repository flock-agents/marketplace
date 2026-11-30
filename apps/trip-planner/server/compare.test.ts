// The Compare stays page's server side (owner 2026-11-30): each stop's stay options with photos, reviews, site and link, the
// "Get photos & reviews" job, and its answer (add_stay_details).
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { compareRoutes, STAY_DETAILS_INTENT } from "./compare";
import { agentOps } from "./agentOps";

const boot = async (geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-cmp-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, any> }[] = [];
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload: payload as any }); return { ok: true }; };
  routeRoutes(hono, kit, { intent });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  compareRoutes(hono, kit, { intent, geocode });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2027-01-26" }, stops: [{ place: "Wayanad", nights: 3 }], end: { place: "Bengaluru", date: "2027-01-29" } } as any, ctx);
  const rows = kit.sqlite.query("SELECT id, type FROM route_rows ORDER BY seq").all() as { id: string; type: string }[];
  const stop = rows.find((r) => r.type === "stop")!.id;
  const add = (id: string, name: string, site: string, total: number, extra: Record<string, unknown> = {}) => kit.sqlite.query(
    "INSERT INTO candidates (id, row_id, for_dates, kind, name, offers, photos, recent_reviews, state, rank, rating, reviews, created_at, updated_at, updated_by) VALUES (?, ?, ?, 'stay', ?, ?, ?, '[]', 'shown', ?, ?, ?, '2026-11-30', '2026-11-30', 'app')",
  ).run(id, stop, "2027-01-26|3", name, JSON.stringify([{ site, price_total: total, price_per_night: total / 3, url: `https://${site}.example/${id}`, cancellation: "Free cancellation", currency: "INR" }]),
    JSON.stringify([`https://img.example/${id}.jpg`]), (extra.rank as number) ?? null, (extra.rating as number) ?? null, (extra.reviews as number) ?? null);
  add("a", "Tree Hut", "airbnb", 18942, { rank: 1 });
  add("b", "Sterling Wayanad", "booking", 16200, { rank: 2, rating: 8.4, reviews: 900 });
  const get = async () => (await (await hono.request("/api/compare")).json()) as any;
  const post = async (path: string, body: unknown) => { const r = await hono.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as any }; };
  return { hono, kit, ops, ctx, stop, sent, get, post };
};

describe("Compare stays", () => {
  it("lists each stop's stays with their site, link, prices, photos and rating", async () => {
    const t = await boot();
    const c = await t.get();
    expect(c.stops).toHaveLength(1);
    const s = c.stops[0];
    expect(s).toMatchObject({ place: "Wayanad", check_in: "2027-01-26", check_out: "2027-01-29", nights: 3 });
    expect(s.options.map((o: any) => o.name)).toEqual(["Tree Hut", "Sterling Wayanad"]);
    expect(s.options[0]).toMatchObject({ site_label: "Airbnb", url: "https://airbnb.example/a", price_total: 18942, cancellation: "Free cancellation", photos: ["https://img.example/a.jpg"] });
    expect(s.options[1]).toMatchObject({ site_label: "Booking.com", rating: 8.4, reviews: 900 });
  });

  it("Get photos & reviews wakes one stay-details job for the options missing them, and its answer fills them in", async () => {
    const t = await boot();
    const r = await t.post(`/api/compare/${t.stop}/details`, {});
    expect(r.status).toBe(200);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].name).toBe(STAY_DETAILS_INTENT);
    expect(t.sent[0].payload.items.map((x: any) => x.id).sort()).toEqual(["a", "b"]);
    expect(Object.keys((await t.get()).asks)).toEqual([`details:${t.stop}`]);
    const photos = Array.from({ length: 5 }, (_, i) => `https://img.example/a-${i}.jpg`);
    const a = await t.ops.add_stay_details({ row_id: t.stop, items: [
      { id: "a", site: "airbnb", rating: 4.9, rating_scale: 5, reviews: 120, photos, recent_reviews: [{ text: "Lovely hut, kids loved it", date: "Dec 2026" }], room: "Tree hut, 1 king bed", highlights: ["Infinity pool", "Breakfast"] },
      { id: "nope", site: "airbnb", rating: 5 },
    ], done: true }, t.ctx) as any;
    expect(a).toMatchObject({ ok: true, updated: 1, skipped: 1 });
    const o = (await t.get()).stops[0].options[0];
    expect(o).toMatchObject({ rating: 9.8, reviews: 120, room: "Tree hut, 1 king bed", highlights: ["Infinity pool", "Breakfast"] });
    expect(o.photos).toHaveLength(6);
    expect(o.recent_reviews[0].text).toBe("Lovely hut, kids loved it");
    expect((await t.get()).asks).toEqual({});
  });

  it("Find them on the map asks for locations only; a listing's coordinates pin it, an area alone is placed by the geocoder as approximate", async () => {
    const asked: string[] = [];
    const t = await boot(async (q) => { asked.push(q); return q.startsWith("Vythiri") ? { lat: 11.55, lng: 76.04 } : null; });
    const r = await t.post(`/api/compare/${t.stop}/details`, { want: "location" });
    expect(r.status).toBe(200);
    expect(t.sent[0].payload.want).toEqual(["location"]);
    expect(t.sent[0].payload.items.map((x: any) => x.has_location)).toEqual([false, false]);
    const a = await t.ops.add_stay_details({ row_id: t.stop, items: [
      { id: "a", site: "airbnb", lat: "11.6012", lng: 76.0821, location: "Meppadi, Kerala" },
      { id: "b", site: "booking", location: "Vythiri, Wayanad", lat: 0, lng: 0 },
    ], done: true }, t.ctx) as any;
    expect(a).toMatchObject({ updated: 2, located: 2 });
    expect(asked).toEqual(["Vythiri, Wayanad"]);
    const [oa, ob] = (await t.get()).stops[0].options;
    expect(oa).toMatchObject({ lat: 11.6012, lng: 76.0821, location: "Meppadi, Kerala", loc_approx: false });
    expect(ob).toMatchObject({ lat: 11.55, lng: 76.04, location: "Vythiri, Wayanad", loc_approx: true });
    expect((await t.post(`/api/compare/${t.stop}/details`, { want: "location" })).status).toBe(409);
  });

  // The listing-read job has one owner (live 2026-11-30: two agent sessions read the same eight listings at once).
  it("the heart saves a stay to the stop's shortlist and takes it off again; the route's options say which are saved", async () => {
    const t = await boot();
    expect((await t.get()).stops[0].options.map((o: any) => o.saved)).toEqual([false, false]);
    expect((await t.post(`/api/compare/${t.stop}/save`, { id: "b", saved: true })).status).toBe(200);
    expect((await t.get()).stops[0].options.map((o: any) => [o.name, o.saved])).toEqual([["Tree Hut", false], ["Sterling Wayanad", true]]);
    const route = (await (await t.hono.request("/api/route")).json()) as any;
    expect(route.options[t.stop].map((o: any) => [o.name, !!o.saved])).toEqual([["Tree Hut", false], ["Sterling Wayanad", true]]);
    await t.post(`/api/compare/${t.stop}/save`, { id: "b", saved: false });
    expect((await t.get()).stops[0].options.map((o: any) => o.saved)).toEqual([false, false]);
    expect((await t.post(`/api/compare/${t.stop}/save`, { id: "nope", saved: true })).status).toBe(404);
  });

  it("Fetch reviews on one stay asks for that listing alone, read or not", async () => {
    const t = await boot();
    const r = await t.post(`/api/compare/${t.stop}/details`, { id: "b" });
    expect(r).toMatchObject({ status: 200, body: { ok: true, asked: 1 } });
    expect(t.sent[0].payload.items.map((i: any) => i.id)).toEqual(["b"]);
    expect((await t.post(`/api/compare/${t.stop}/details`, { id: "nope" })).status).toBe(404);
  });

  it("a second Get photos & reviews while the listings are being read is refused, and wakes no second job", async () => {
    const t = await boot();
    expect((await t.post(`/api/compare/${t.stop}/details`, {})).status).toBe(200);
    const again = await t.post(`/api/compare/${t.stop}/details`, {});
    expect(again.status).toBe(409);
    expect(again.body.say).toContain("already being read");
    expect(t.sent).toHaveLength(1);
    await t.ops.add_stay_details({ row_id: t.stop, items: [], done: true }, t.ctx);
    expect((await t.post(`/api/compare/${t.stop}/details`, { all: true })).status).toBe(200);
  });

  // The search step's line about a stay is a guess from its name; the listing is the fact (live: "has pool" beside
  // "Pool not listed", and the listing had none).
  it("once a listing is read its own facts stand: the search step's line goes, and a must-have the listing offers is no longer 'not listed'", async () => {
    const t = await boot();
    t.kit.sqlite.query("UPDATE candidates SET why = ?, labels = ? WHERE id = 'b'").run("Hotel with excellent rating and pool.", JSON.stringify(["not_listed:pool", "not_listed:breakfast"]));
    let o = (await t.get()).stops[0].options[1];
    expect(o).toMatchObject({ why: "Hotel with excellent rating and pool.", not_listed: ["Pool", "Breakfast"] });
    await t.ops.add_stay_details({ row_id: t.stop, items: [{ id: "b", site: "booking", room: "Deluxe room", highlights: ["Outdoor swimming pool", "Parking"] }] }, t.ctx);
    o = (await t.get()).stops[0].options[1];
    expect(o.why).toBeNull();
    expect(o.not_listed).toEqual(["Breakfast"]);
  });

  // Booking.com's photo server answers only an address that carries its signature (`?k=…`), and the signature is for that
  // size: a photo address with the size changed and the query dropped never loads (live 2026-11-30: 40 of 60 broken).
  it("keeps a Booking.com photo only with the address the page gave, and tells the agent what it left out", async () => {
    const t = await boot();
    const signed = "https://cf.bstatic.com/xdata/images/hotel/square600/911889887.jpg?k=974d8c2ab9&o=";
    const rewritten = ["https://cf.bstatic.com/xdata/images/hotel/max1024x768/911889887.jpg", "https://cf.bstatic.com/xdata/images/hotel/max1024x768/911889888.jpg?o="];
    const a = await t.ops.add_stay_details({ row_id: t.stop, items: [{ id: "b", site: "booking", photos: [signed, ...rewritten, "https://a0.muscache.com/im/pictures/x.jpg"] }] }, t.ctx) as any;
    expect(a).toMatchObject({ ok: true, updated: 1, photos_left_out: 2 });
    expect(a.say).toContain("exactly as the page gives it");
    const o = (await t.get()).stops[0].options[1];
    expect(o.photos).toEqual(["https://img.example/b.jpg", signed, "https://a0.muscache.com/im/pictures/x.jpg"]);
  });
  it("says nothing extra when every photo is kept", async () => {
    const t = await boot();
    const a = await t.ops.add_stay_details({ row_id: t.stop, items: [{ id: "b", site: "booking", photos: ["https://cf.bstatic.com/xdata/images/hotel/max500/1.jpg?k=abc"] }] }, t.ctx) as any;
    expect(a.photos_left_out).toBe(0);
    expect(a.say).toBeUndefined();
  });
  it("a photo saved earlier without its signature is not shown", async () => {
    const t = await boot();
    t.kit.sqlite.query("UPDATE candidates SET photos = ? WHERE id = 'b'").run(JSON.stringify(["https://cf.bstatic.com/xdata/images/hotel/max1024x768/9.jpg", "https://cf.bstatic.com/xdata/images/hotel/max500/9.jpg?k=abc"]));
    expect((await t.get()).stops[0].options[1].photos).toEqual(["https://cf.bstatic.com/xdata/images/hotel/max500/9.jpg?k=abc"]);
  });
  it("tells the agent, where it reads the job, to save each photo's address as the page gives it", async () => {
    const manifest = JSON.parse(await Bun.file(join(import.meta.dir, "..", "flock.app.json")).text());
    const intent = manifest.agentInterface.intents.find((i: any) => i.name === STAY_DETAILS_INTENT);
    const op = manifest.agentInterface.operations.find((o: any) => o.name === "add_stay_details");
    for (const text of [intent.instructions, op.description]) expect(text).toContain("exactly as the page gives it");
  });
});
