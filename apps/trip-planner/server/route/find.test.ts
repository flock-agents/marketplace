// find { row_id?, ask? } (spec rev 3 §3–§5), offline: a fake platform search and a fake model. Flights and stays are found in
// the app's own code and ranked by ONE model call with the family's likes and the ask; prices only from the search. A train
// leg goes to the find-options job. The setup's closing save finds for the whole trip once; a date change finds again only for
// the rows whose dates moved; the Find button and the op are one handler.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes, type RouteDeps } from "./routes";
import { mountBriefRoutes } from "../search/routes";
import { setupRoutes } from "../setup/routes";
import { agentOps } from "../agentOps";
import { finderOf, LIKES_QUERY } from "./find";
import type { RouteRow } from "./types";

const EUROPE = {
  start: { place: "Bengaluru", date: "2026-10-28" },
  stops: [{ place: "Goa", nights: 3 }, { place: "Kochi", nights: 2 }],
  end: { place: "Bengaluru", date: "2026-11-02" },
};

/** The search's answer for a body: two flights for a flights search, two hotels (one with two sellers) for a hotels search. */
const flights = (b: any) => ({ options: [
  { price: 9000, url: "https://www.indigo.example/a", outbound: { from: b.origins[0], to: b.destinations[0], depart_at: `${b.departure_date}T06:00`, arrive_at: `${b.departure_date}T07:15`, duration_min: 75, stops: 0, segments: [{ flight_number: "6E 101", airline: "IndiGo" }] } },
  { price: 7000, url: "https://www.airindia.example/b", outbound: { from: b.origins[0], to: b.destinations[0], depart_at: `${b.departure_date}T21:00`, arrive_at: `${b.departure_date}T22:20`, duration_min: 80, stops: 0, segments: [{ flight_number: "AI 505", airline: "Air India" }] } },
] });
const hotels = (b: any) => ({ options: [
  { name: `Sea View ${b.location}`, rating_tier: "great", property_type: "hotel", offers: [{ seller: "Booking.com", total_price: 30000, url: "https://booking.example/sea" }, { seller: "Agoda", total_price: 31000, url: "https://agoda.example/sea" }] },
  { name: `Palm Homestay ${b.location}`, rating_tier: "excellent", property_type: "vacation_rental", offers: [{ seller: "Airbnb", total_price: 18000, url: "https://airbnb.example/palm" }] },
] });

type Opts = { search?: RouteDeps["search"] | null; household?: RouteDeps["household"]; memory?: RouteDeps["memory"]; pick?: "second-first" | "none" | "fail"; why?: (name: string) => string; dataDir?: string; dbFile?: string; hotels?: (b: any) => unknown; geocode?: RouteDeps["geocode"] };

const boot = async (o: Opts = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: o.dataDir ?? mkdtempSync(join(tmpdir(), "trip-find-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: o.dbFile ?? ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, any> }[] = [];
  const searches: { kind: string; body: any }[] = [];
  const placeSearches: any[] = [];
  const modelCalls: any[] = [];
  const search: RouteDeps["search"] = o.search === null ? undefined : o.search ?? (async (kind, body) => {
    // Things to do (places) are their own search: kept apart from the rows' finds these tests count.
    if (kind === "places") { placeSearches.push(body); return { ok: true, data: { options: [] } }; }
    searches.push({ kind, body });
    return { ok: true, data: kind === "flights" ? flights(body) : (o.hotels ?? hotels)(body) };
  });
  const model = {
    json: async (req: any) => {
      modelCalls.push(req);
      if (o.pick === "fail") return { ok: false, code: "unavailable", message: "down" };
      const opts = JSON.parse(req.user).options as { id: string; name: string }[];
      // The second option first, each with a why (and a price the model must never set).
      const picks = o.pick === "none" ? [] : [...opts].reverse().map((x) => ({ id: x.id, why: o.why ? o.why(x.name) : `Fits: ${x.name}.` }));
      return { ok: true, json: { picks }, model: "fake" };
    },
  };
  const deps: RouteDeps = {
    intent: async (name, payload) => { sent.push({ name, payload }); return { ok: true }; },
    search, model, ...(o.geocode && { geocode: o.geocode }),
    household: o.household ?? (async () => ({ ok: true, data: { household: { "household.people": [{ name: "Shiva", age: 40 }, { name: "Agastya", age: 6, secret: "x" }] } } })),
    memory: o.memory ?? (async () => ({ ok: true, data: { facts: ["The family loves beach stays with a pool"] } })),
  };
  routeRoutes(hono, kit, deps);
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const route = async () => (await (await hono.request("/api/route")).json()) as { rows: RouteRow[]; options: Record<string, { id: string; name: string; offers: { site: string; price_total: number }[]; stale: boolean }[]> };
  const settled = () => finderOf(kit)!.settled();
  const set = (id: string, patch: Record<string, unknown>) => kit.db.update(schema.route_rows).set(patch as any).where(eq(schema.route_rows.id, id)).run();
  return { hono, kit, ops, ctx, route, settled, sent, searches, modelCalls, set, deps };
};
/** A trip with its route and travellers, outside the setup. */
const trip = async (o: Opts = {}) => {
  const t = await boot(o);
  await t.ops.set_route({ ...EUROPE, travellers: { adults: 2, children_ages: [6] } } as any, t.ctx);
  await t.ops.set_brief({ must_dos: ["backwaters"], stay_budget_per_night: 12000 }, t.ctx);
  await t.settled();
  const rows = (await t.route()).rows;
  const legs = rows.filter((r) => r.type === "leg"), stays = rows.filter((r) => r.type === "stop");
  return { ...t, legs, stays };
};
const cands = (t: { kit: any }, rowId: string) => (t.kit.sqlite.query("SELECT name, offers, why, rank, state FROM candidates WHERE row_id = ? AND state != 'dropped' ORDER BY rowid").all(rowId) as any[])
  .map((c) => ({ ...c, offers: JSON.parse(c.offers) }));

/** Bali as the live run split it (2026-11-30): two stops, neither with an airport of its own. */
const BALI_POINTS: Record<string, { lat: number; lng: number }> = { ubud: { lat: -8.517, lng: 115.255 }, seminyak: { lat: -8.69, lng: 115.167 }, hampi: { lat: 15.335, lng: 76.46 } };
const bali = async (stops = [{ place: "Ubud", nights: 3 }, { place: "Seminyak", nights: 4 }]) => {
  const t = await boot({ geocode: async (q) => BALI_POINTS[q.toLowerCase()] ?? null });
  await t.ops.set_route({ start: { place: "Bengaluru", date: "2027-04-02" }, stops, end: { place: "Bengaluru", date: "2027-04-09" }, travellers: { adults: 2, children_ages: [6] } } as any, t.ctx);
  await t.ops.set_brief({ travel_modes: ["flight"] }, t.ctx);
  await t.settled();
  const rows = (await t.route()).rows;
  return { ...t, legs: rows.filter((r) => r.type === "leg") };
};

describe("a leg's airports", () => {
  it("a stop with no airport of its own is flown to the airport that serves it (live: Bengaluru to Ubud was refused as bad_request)", async () => {
    const t = await bali();
    const r = await t.ops.find({ row_id: t.legs[0].id }, t.ctx) as any;
    expect(r).toMatchObject({ ok: true, how: "search" });
    await t.ops.find({ row_id: t.legs[2].id }, t.ctx);
    await t.settled();
    expect(t.searches.map((s) => [s.body.origins[0], s.body.destinations[0]])).toEqual([["BLR", "DPS"], ["DPS", "BLR"]]);
    expect(t.sent).toEqual([]);
  });
  it("two stops one airport serves are a drive apart: no flight is searched and the leg has nothing to book", async () => {
    const t = await bali();
    const r = await t.ops.find({ row_id: t.legs[1].id }, t.ctx) as any;
    await t.settled();
    expect(r.ok).not.toBe(true);
    expect(JSON.stringify(r)).toContain("Ubud and Seminyak share an airport, so this leg is by road: nothing to book.");
    expect(t.searches).toEqual([]);
    expect(t.sent).toEqual([]);
    expect((await t.route()).rows.find((x) => x.id === t.legs[1].id)).toMatchObject({ mode: "drive", status: "todo" });
  });
  it("a leg the person said to fly is never turned into a drive", async () => {
    const t = await bali();
    t.set(t.legs[1].id, { mode: "fly" });
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect((await t.route()).rows.find((x) => x.id === t.legs[1].id)!.mode).toBe("fly");
  });
  it("a place with no airport the app knows goes to the agent's job, never to a flight search that is refused", async () => {
    const t = await bali([{ place: "Hampi", nights: 7 }]);
    const r = await t.ops.find({ row_id: t.legs[0].id }, t.ctx) as any;
    await t.settled();
    expect(r).toMatchObject({ ok: true, how: "job" });
    expect(t.searches).toEqual([]);
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
    expect(t.sent[0].payload).toMatchObject({ from: "Bengaluru", to: "Hampi" });
  });
});

describe("a hearted stay when the dates move (owner 2026-11-30)", () => {
  const later = { ...EUROPE, start: { place: "Bengaluru", date: "2026-10-29" }, end: { place: "Bengaluru", date: "2026-11-03" }, travellers: { adults: 2, children_ages: [6] } };
  const run = async (hotelsFor: (b: any) => unknown) => {
    const t = await trip({ hotels: hotelsFor });
    const goa = t.stays[0];
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    t.kit.sqlite.run("UPDATE candidates SET state = 'shortlisted', room = 'Deluxe sea view', photos = ? WHERE row_id = ? AND name LIKE 'Sea View%'", [JSON.stringify(["https://img.example/1.jpg", "https://img.example/2.jpg"]), goa.id]);
    await t.ops.set_route(later as any, t.ctx);
    await t.settled();
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    const fresh = (await t.route()).options[goa.id].filter((o) => !o.stale) as any[];
    return { t, goa, fresh };
  };
  it("found again for the new dates: it keeps its heart and what was read of its listing, at the new price", async () => {
    const { t, goa, fresh } = await run((b) => ({ options: [
      { name: `Sea View ${b.location}`, property_type: "hotel", offers: [{ seller: "Booking.com", total_price: b.check_in_date === "2026-10-28" ? 30000 : 33000, url: "https://booking.example/sea" }] },
      { name: `Palm Homestay ${b.location}`, property_type: "vacation_rental", offers: [{ seller: "Airbnb", total_price: 18000, url: "https://airbnb.example/palm" }] },
    ] }));
    expect(fresh.map((o) => [o.name, !!o.saved, o.offers[0].price_total]).sort()).toEqual([["Palm Homestay Goa", false, 18000], ["Sea View Goa", true, 33000]]);
    const now = t.kit.sqlite.query("SELECT room, photos FROM candidates WHERE row_id = ? AND stale = 0 AND name LIKE 'Sea View%'").get(goa.id) as any;
    expect(now.room).toBe("Deluxe sea view");
    expect(JSON.parse(now.photos)).toEqual(["https://img.example/1.jpg", "https://img.example/2.jpg"]);
  });
  it("the stop was moved in the route and is a new row: a stay hearted on the row it replaced keeps its heart (live Bali run: Ubud and Seminyak swapped)", async () => {
    const t = await trip();
    const goa = t.stays[0];
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    // As a reorder leaves it: the old stop's row is gone, its options still name it; the stop is a row with nothing found yet.
    t.kit.sqlite.run("UPDATE candidates SET state = 'shortlisted' WHERE row_id = ? AND name LIKE 'Sea View%'", [goa.id]);
    t.kit.sqlite.run("UPDATE candidates SET row_id = 'row-that-is-gone', for_dates = 'old' WHERE row_id = ?", [goa.id]);
    t.set(goa.id, { status: "todo" });
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    expect(((await t.route()).options[goa.id] as any[]).map((o) => [o.name, !!o.saved]).sort()).toEqual([["Palm Homestay Goa", false], ["Sea View Goa", true]]);
  });
  it("what was read of the listing comes along even when the stay found again already has a few photos, or was hearted again by hand (live: Villa Pacekan kept 5 of its 12 photos and lost its reviews)", async () => {
    const t = await trip();
    const goa = t.stays[0];
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    const twelve = Array.from({ length: 12 }, (_, i) => `https://img.example/${i}.jpg`);
    t.kit.sqlite.run("UPDATE candidates SET state = 'shortlisted', room = 'Two bedrooms', photos = ?, recent_reviews = ? WHERE row_id = ? AND name LIKE 'Sea View%'", [JSON.stringify(twelve), JSON.stringify([{ text: "Lovely pool." }]), goa.id]);
    t.kit.sqlite.run("UPDATE candidates SET row_id = 'row-that-is-gone', for_dates = 'old' WHERE row_id = ?", [goa.id]);
    t.set(goa.id, { status: "todo" });
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    // Found again with two photos of its own, and hearted by hand before the next find.
    t.kit.sqlite.run("UPDATE candidates SET state = 'shortlisted', room = NULL, recent_reviews = '[]', photos = ? WHERE row_id = ? AND name LIKE 'Sea View%'", [JSON.stringify(["https://img.example/0.jpg", "https://img.example/new.jpg"]), goa.id]);
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    const now = t.kit.sqlite.query("SELECT state, room, photos, recent_reviews FROM candidates WHERE row_id = ? AND name LIKE 'Sea View%'").get(goa.id) as any;
    expect(now).toMatchObject({ state: "shortlisted", room: "Two bedrooms" });
    // The listing's twelve, first: a stay keeps at most 12 photos.
    expect(JSON.parse(now.photos)).toEqual(twelve);
    expect(JSON.parse(now.recent_reviews)).toEqual([{ text: "Lovely pool." }]);
  });
  it("a stay hearted at another stop of the trip is not this stop's", async () => {
    const t = await trip();
    const [goa, kochi] = t.stays;
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    t.kit.sqlite.run("UPDATE candidates SET state = 'shortlisted', key = 'sea view kochi' WHERE row_id = ? AND name LIKE 'Sea View%'", [goa.id]);
    await t.ops.find({ row_id: kochi.id }, t.ctx);
    await t.settled();
    expect(((await t.route()).options[kochi.id] as any[]).some((o) => o.saved)).toBe(false);
  });
  it("not found for the new dates: it is not on the list any more", async () => {
    const { fresh } = await run((b) => ({ options: [
      ...(b.check_in_date === "2026-10-28" ? [{ name: `Sea View ${b.location}`, property_type: "hotel", offers: [{ seller: "Booking.com", total_price: 30000, url: "https://booking.example/sea" }] }] : []),
      { name: `Palm Homestay ${b.location}`, property_type: "vacation_rental", offers: [{ seller: "Airbnb", total_price: 18000, url: "https://airbnb.example/palm" }] },
    ] }));
    expect(fresh.map((o) => [o.name, !!o.saved])).toEqual([["Palm Homestay Goa", false]]);
  });
});

describe("options found again", () => {
  it("an option set aside as found for the old route, found again for the row's dates, shows again (live Bali run: the same 17 flights came back and the leg said nothing fits)", async () => {
    const t = await trip();
    const leg = t.legs[0];
    t.set(leg.id, { mode: "fly" });
    await t.ops.find({ row_id: leg.id }, t.ctx);
    await t.settled();
    t.kit.sqlite.run("UPDATE candidates SET stale = 1 WHERE row_id = ?", [leg.id]);
    expect((await t.route()).options[leg.id].every((o) => o.stale)).toBe(true);
    await t.ops.find({ row_id: leg.id }, t.ctx);
    await t.settled();
    const r = await t.route();
    expect(r.options[leg.id].map((o) => [o.name, o.stale])).toEqual([["IndiGo 6E 101", false], ["Air India AI 505", false]]);
    expect(r.rows.find((x) => x.id === leg.id)).toMatchObject({ status: "options", none_found: null });
  });
});

describe("find for one row", () => {
  it("a flight leg: the flights search between the airports, then ranked cards, prices from the search only", async () => {
    const t = await trip();
    const leg = t.legs[0];
    t.set(leg.id, { mode: "fly" });
    const r = await t.ops.find({ row_id: leg.id }, t.ctx) as any;
    expect(r).toMatchObject({ ok: true, status: "searching", how: "search" });
    await t.settled();
    expect(t.searches).toEqual([{ kind: "flights", body: { origins: ["BLR"], destinations: ["GOI"], departure_date: "2026-10-28", adults: 2, children: 1, currency: "INR" } }]);
    expect(t.modelCalls).toHaveLength(1);
    expect(t.modelCalls[0]).toMatchObject({ task: "rank", tier: "fast" });
    const cs = cands(t, leg.id);
    // The model's order (the second option first), its why; the price the search's, never the model's.
    // The model was shown them cheapest first (Air India, then IndiGo) and picked IndiGo first.
    expect(cs.map((c) => c.name)).toEqual(["IndiGo 6E 101", "Air India AI 505"]);
    expect(cs.map((c) => c.offers.map((x: any) => x.price_total))).toEqual([[9000], [7000]]);
    expect(cs[0].why).toBe("Fits: IndiGo 6E 101.");
    expect(cs.map((c) => c.rank)).toEqual([1, 2]);
    expect((await t.route()).rows.find((x) => x.id === leg.id)!.status).toBe("options");
    expect(t.sent).toEqual([]);
  });

  it("a stay: the hotels search for its nights, each seller's price kept, ranked by the model", async () => {
    const t = await trip();
    const goa = t.stays[0];
    await t.ops.find({ row_id: goa.id }, t.ctx);
    await t.settled();
    expect(t.searches).toEqual([{ kind: "hotels", body: { location: "Goa", check_in_date: "2026-10-28", check_out_date: "2026-10-31", adults: 2, children_ages: [6], currency: "INR" } }]);
    const cs = cands(t, goa.id);
    // Shown cheapest first, picked the other way round: the model's order, every seller's price the search's.
    expect(cs.map((c) => c.name)).toEqual(["Sea View Goa", "Palm Homestay Goa"]);
    expect(cs[0].offers.map((x: any) => [x.site, x.price_total])).toEqual([["booking", 30000], ["agoda", 31000]]);
    expect(cs[1].offers[0]).toMatchObject({ currency: "INR", api: true });
    const opts = (await t.route()).options[goa.id];
    expect(opts.map((x) => x.stale)).toEqual([false, false]);
  });

  it("I2: the model's why never carries a price or a number the search did not give; the prompt says so", async () => {
    const t = await trip({ why: (name) => name.startsWith("IndiGo") ? `Fits: ${name}. Only ₹1! Cheap at Rs 4,500 for all.` : `Morning flight. Saves 3000 rupees. Lands in 80 minutes.` });
    t.set(t.legs[0].id, { mode: "fly" });
    await t.ops.find({ row_id: t.legs[0].id }, t.ctx);
    await t.settled();
    const cs = cands(t, t.legs[0].id);
    expect(cs.map((c) => c.why)).toEqual(["Fits: IndiGo 6E 101.", "Morning flight. Lands in 80 minutes."]);
    expect(t.modelCalls[0].system).toContain("Never state a price, an amount or a number the options do not give");
  });

  it("likes (brief, household names and ages, a memory search) and the ask reach the one model call", async () => {
    let q: unknown[] = [];
    const t = await trip({ memory: async (query, opts) => { q = [query, opts]; return { ok: true, data: { facts: ["The family loves beach stays with a pool"] } }; } });
    await t.ops.find({ row_id: t.stays[0].id, ask: "near the beach" }, t.ctx);
    await t.settled();
    expect(q).toEqual([LIKES_QUERY, { any: true, limit: 5 }]);
    const user = JSON.parse(t.modelCalls[0].user);
    expect(user.ask).toBe("near the beach");
    expect(user.likes).toEqual({
      brief: { must_dos: ["backwaters"], stay_budget_per_night: 12000 },
      people: [{ name: "Shiva", age: 40 }, { name: "Agastya", age: 6 }],
      memory: ["The family loves beach stays with a pool"],
    });
    // The model sees each option's price, never a link.
    expect(user.options[0]).toMatchObject({ price_total: 18000 });
    expect(JSON.stringify(user.options)).not.toContain("https://");
  });

  it("a household or memory read that fails is skipped, never the find", async () => {
    const t = await trip({ household: async () => { throw new Error("down"); }, memory: async () => ({ ok: false, reason: "503" }) });
    await t.ops.find({ row_id: t.stays[0].id }, t.ctx);
    await t.settled();
    expect(JSON.parse(t.modelCalls[0].user).likes).toEqual({ brief: { must_dos: ["backwaters"], stay_budget_per_night: 12000 } });
    expect(cands(t, t.stays[0].id)).toHaveLength(2);
  });

  it("a model call that fails still saves the search's options, cheapest first, with no why of the model's", async () => {
    const t = await trip({ pick: "fail" });
    await t.ops.find({ row_id: t.stays[0].id }, t.ctx);
    await t.settled();
    const cs = cands(t, t.stays[0].id);
    expect(cs.map((c) => c.name)).toEqual(["Palm Homestay Goa", "Sea View Goa"]);
    expect(cs.every((c) => !String(c.why ?? "").startsWith("Fits"))).toBe(true);
  });

  it("C1: a must-have the search cannot show never drops a stay; its card says it is not listed, and the model weighs it", async () => {
    const t = await trip();
    await t.ops.set_brief({ must_haves: ["pool", "kid_friendly"] }, t.ctx);
    await t.ops.find({ row_id: t.stays[0].id }, t.ctx);
    await t.settled();
    expect(cands(t, t.stays[0].id).map((c) => c.name)).toEqual(["Sea View Goa", "Palm Homestay Goa"]);
    const opts = (await t.route()).options[t.stays[0].id] as any[];
    expect(opts.map((x) => x.chips)).toEqual([["Pool not listed", "Kid-friendly not listed"], ["Pool not listed", "Kid-friendly not listed"]]);
    expect(JSON.parse(t.modelCalls[0].user).likes.brief.must_haves).toEqual(["pool", "kid_friendly"]);
    expect((await t.route()).rows.find((x) => x.id === t.stays[0].id)!.status).toBe("options");
  });

  it("C1: a row whose every option the filters drop is not options: it says nothing fits", async () => {
    const fair = (b: any) => ({ options: [{ name: `Dull Inn ${b.location}`, rating_tier: "fair", offers: [{ seller: "Booking.com", total_price: 9000, url: "https://booking.example/dull" }] }] });
    const t = await trip({ hotels: fair });
    await t.ops.find({ row_id: t.stays[0].id }, t.ctx);
    await t.settled();
    expect(cands(t, t.stays[0].id)).toEqual([]);
    const row = (await t.route()).rows.find((x) => x.id === t.stays[0].id) as any;
    expect(row.status).toBe("todo");
    expect(row.none_found).toBe("Nothing found fits the family's budget and rating bar.");
  });

  it("a train leg: no search; the find-options job, its payload gaining likes and ask", async () => {
    const t = await trip();
    const leg = t.legs[1];
    t.set(leg.id, { mode: "train" });
    const r = await t.ops.find({ row_id: leg.id, ask: "a morning train" }, t.ctx) as any;
    expect(r).toMatchObject({ ok: true, status: "searching", how: "job" });
    await t.settled();
    expect(t.searches).toEqual([]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].name).toBe("find-options");
    expect(t.sent[0].payload).toMatchObject({ row_id: leg.id, from: "Goa", to: "Kochi", date: "2026-10-31", travellers: { adults: 2, children_ages: [6] }, keep_nights: 2, currency: "INR", for_dates: "2026-10-31", ask: "a morning train" });
    expect(t.sent[0].payload.likes.memory).toEqual(["The family loves beach stays with a pool"]);
  });

  it("I1: a leg with no mode follows the brief's ways to travel: train only is the job, no flight search", async () => {
    const t = await trip();
    await t.ops.set_brief({ travel_modes: ["train"] }, t.ctx);
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.searches).toEqual([]);
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
  });
  it("6b: train only: the job is told the ways (train), and a flight it sends back is dropped (Task 6b sim: Coorg by train got flight cards)", async () => {
    const t = await trip();
    await t.ops.set_brief({ travel_modes: ["train"] }, t.ctx);
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.sent[0].payload.ways).toEqual(["train"]);
    const train = { kind: "train", name: "Netravati Express", offer: { url: "https://irctc.example/1", price_total: 2400, site: "irctc" },
      trip: { number: "16345", carrier: "IR", from: "MAO", to: "ERS", depart_at: "2026-10-31T06:00", arrive_at: "2026-10-31T17:00", stops: 5, duration_min: 660 } };
    const flight = { kind: "flight", name: "IndiGo 6E 101", offer: { url: "https://www.goindigo.in", price_total: 9000, site: "goindigo" },
      trip: { number: "6E 101", carrier: "6E", from: "GOI", to: "COK", depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T10:10", stops: 0, duration_min: 70 } };
    const r = await t.ops.add_candidates({ row_id: t.legs[1].id, for_dates: "2026-10-31", items: [flight, train] }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(cands(t, t.legs[1].id).map((c) => c.name)).toEqual(["Netravati Express"]);
  });
  it("6b: a leg the family takes by train (its own mode) drops a flight from the job too; no ways said lets every kind through", async () => {
    const t = await trip();
    t.set(t.legs[1].id, { mode: "train" });
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.sent[0].payload.ways).toEqual(["train"]);
    const u = await trip({ search: async () => ({ ok: true, data: { options: [] } }) });
    await u.ops.find({ row_id: u.legs[1].id }, u.ctx);
    await u.settled();
    expect(u.sent[0].payload.ways).toBeUndefined();
  });
  it("I1: flight only is the flights search, no job", async () => {
    const t = await trip();
    await t.ops.set_brief({ travel_modes: ["flight"] }, t.ctx);
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.searches.map((s) => s.kind)).toEqual(["flights"]);
    expect(t.sent).toEqual([]);
  });
  it("I1: flight and train both: the flights search and the find-options job for trains, whose answer still lands", async () => {
    const t = await trip();
    await t.ops.set_brief({ travel_modes: ["flight", "train"] }, t.ctx);
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.searches.map((s) => s.kind)).toEqual(["flights"]);
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
    const train = { kind: "train", name: "Netravati Express", offer: { url: "https://irctc.example/1", price_total: 2400, site: "irctc" },
      trip: { number: "16345", carrier: "IR", from: "MAO", to: "ERS", depart_at: "2026-10-31T06:00", arrive_at: "2026-10-31T17:00", stops: 5, duration_min: 660 } };
    const r = await t.ops.add_candidates({ row_id: t.legs[1].id, for_dates: "2026-10-31", items: [train] }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(cands(t, t.legs[1].id).map((c) => c.name)).toContain("Netravati Express");
  });

  it("a leg of unknown mode the flights search finds nothing for goes to the find-options job", async () => {
    const t = await trip({ search: async () => ({ ok: true, data: { options: [] } }) });
    await t.ops.find({ row_id: t.legs[1].id }, t.ctx);
    await t.settled();
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
    expect((await t.route()).rows.find((x) => x.id === t.legs[1].id)!.status).toBe("searching");
  });

  it("a failed search: the row says why, nothing crashes", async () => {
    const t = await trip({ search: async () => ({ ok: false, code: "rate_limited", message: "slow down" }) });
    await t.ops.find({ row_id: t.stays[0].id }, t.ctx);
    await t.settled();
    const row = (await t.route()).rows.find((x) => x.id === t.stays[0].id) as any;
    expect(row).toMatchObject({ status: "todo", none_found: "The stay search failed (rate_limited)." });
  });

  it("no search on this Flock (older Flock): the row goes to the agent's job, and find says so", async () => {
    const t = await trip({ search: null });
    const r = await t.ops.find({ row_id: t.stays[0].id }, t.ctx) as any;
    expect(r).toMatchObject({ ok: true, how: "job" });
    expect(r.say).toContain("Search is not available on this Flock.");
    expect(t.sent.map((s) => s.name)).toEqual(["find-stays"]);
    // A newer SDK against an older Flock answers unavailable: the job too.
    const u = await trip({ search: async () => ({ ok: false, code: "unavailable", message: "this Flock has no search for apps" }) });
    await u.ops.find({ row_id: u.stays[0].id }, u.ctx);
    await u.settled();
    expect(u.sent.map((s) => s.name)).toEqual(["find-stays"]);
  });

  it("a booked row is never searched: find on it is refused", async () => {
    const t = await trip();
    t.set(t.stays[0].id, { status: "done", booking_id: "b1" });
    const r = await t.ops.find({ row_id: t.stays[0].id }, t.ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toContain("booked");
    expect(t.searches).toEqual([]);
  });

  it("the Find button and the op give the same result", async () => {
    const a = await trip(), b = await trip();
    const viaOp = await a.ops.find({ row_id: a.stays[1].id, ask: "cheaper" }, a.ctx);
    const viaButton = await (await b.hono.request(`/api/route/${b.stays[1].id}/find`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ask: "cheaper" }) })).json();
    await a.settled(); await b.settled();
    expect(viaButton).toEqual(viaOp as any);
    const strip = (cs: any[]) => cs.map((c) => [c.name, c.offers.map((x: any) => x.price_total), c.why, c.rank]);
    expect(strip(cands(b, b.stays[1].id))).toEqual(strip(cands(a, a.stays[1].id)));
    expect(JSON.parse(b.modelCalls[0].user).ask).toBe("cheaper");
  });
});

describe("find for the whole trip", () => {
  it("every leg and stay still to book, booked rows skipped", async () => {
    const t = await trip();
    t.set(t.stays[1].id, { status: "done", booking_id: "b1" });
    t.set(t.legs[1].id, { mode: "train" });
    const r = await t.ops.find({}, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(r.rows.map((x: any) => x.row_id)).toEqual([t.legs[0].id, t.stays[0].id, t.legs[1].id, t.legs[2].id]);
    await t.settled();
    expect(t.searches.map((s) => s.kind)).toEqual(["flights", "hotels", "flights"]);
    expect(t.sent.map((s) => s.name)).toEqual(["find-options"]);
    expect(cands(t, t.stays[1].id)).toEqual([]);
    expect(t.searches.some((s) => s.body.location === "Kochi")).toBe(false);
  });
});

describe("the setup's end", () => {
  /** A trip whose every item is known (asked back), the setup still open. */
  const open = async () => {
    const t = await boot();
    await t.ops.set_route({ ...EUROPE, travellers: { adults: 2, children_ages: [6] }, known: ["stops", "start", "end", "travellers"] } as any, t.ctx);
    await t.ops.set_brief({ place: "Goa", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 8000, flight_budget_per_person: 6000,
      must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["place", "from_place", "travel_modes", "stay_kinds", "stay_budget_per_night", "flight_budget_per_person", "must_haves", "stay_sites", "travel_sites"] }, t.ctx);
    await t.settled();
    return t;
  };

  it("the save that closes the last item starts find for the whole trip exactly once; the group hears one plain line", async () => {
    const t = await open();
    expect(((await t.ops.status({}, t.ctx)) as any).done).toBe(false);
    expect(t.searches).toEqual([]);
    await t.ops.setup_confirm({ keys: ["where", "when", "who", "from", "stay", "fare", "musts"] }, t.ctx);
    await t.settled();
    expect(t.searches).toEqual([]); // sites still open
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    const s = (await t.ops.status({}, t.ctx)) as any;
    expect(s.done).toBe(true);
    expect(s.act_now).toBeUndefined();
    await t.settled();
    expect(t.searches.map((x) => x.kind)).toEqual(["flights", "hotels", "flights", "hotels", "flights"]);
    // Saves after it do not find again.
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.ops.setup_skip({ key: "musts" }, t.ctx);
    await t.settled();
    expect(t.searches).toHaveLength(5);
    const told = t.sent.filter((x) => x.name === "tell-person");
    // (d, batch live 35895) each row with its top picks and prices; (a) a stay that misses says how.
    expect(told).toEqual([{ name: "tell-person", payload: { text: "Options are on the trip now. Bengaluru → Goa, 28 Oct: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person. Stay in Goa, 28–31 Oct: nothing fits what you asked; nearest: Palm Homestay Goa, a holiday rental, not a hotel; Sea View Goa, ₹10,333 a night, over your ₹8,000. Goa → Kochi, 31 Oct: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person. Stay in Kochi, 31 Oct–2 Nov: nothing fits what you asked; nearest: Palm Homestay Kochi, ₹9,000 a night, over your ₹8,000, a holiday rental, not a hotel; Sea View Kochi, ₹15,500 a night, over your ₹8,000. Kochi → Bengaluru, 2 Nov: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person." } }]);
    // C1: the stays it counts show cards (pool not listed, never dropped for it).
    const { rows, options } = await t.route();
    for (const st of rows.filter((r) => r.type === "stop")) expect((options[st.id] ?? []).length).toBeGreaterThan(0);
    expect(told[0].payload.text).not.toMatch(/https?:|open the app/i);
  });

  it("6b: a setup's find with nothing to find tells nobody, and a later find (a cancelled leg's) never says the setup's line", async () => {
    // Task 6b sim (s7a, round 2): Varkala closed its setup with every row booked; a cancel's find later landed a train and the
    // group got the setup's "Options for 1 journey are on the trip now." after the cancel's own line.
    const t = await open();
    const rows = (await t.route()).rows.filter((r) => r.type === "leg" || r.type === "stop");
    for (const r of rows) t.set(r.id, { status: "done", booking_id: `b-${r.id}` });
    await t.ops.setup_confirm({ keys: ["where", "when", "who", "from", "stay", "fare", "musts", "sites"] }, t.ctx);
    await t.settled();
    expect(t.searches).toEqual([]);
    const leg = rows.find((r) => r.type === "leg")!;
    t.set(leg.id, { status: "todo", booking_id: null, mode: "train" });
    await t.ops.find({ row_id: leg.id }, t.ctx);
    await t.settled();
    const train = { kind: "train", name: "Netravati Express", offer: { url: "https://irctc.example/1", price_total: 2400, site: "irctc" },
      trip: { number: "16345", carrier: "IR", from: "SBC", to: "MAO", depart_at: "2026-10-28T06:00", arrive_at: "2026-10-28T17:00", stops: 5, duration_min: 660 } };
    const r = await t.ops.add_candidates({ row_id: leg.id, for_dates: "2026-10-28", items: [train] }, t.ctx) as any;
    expect(r.ok).toBe(true);
    expect(t.sent.filter((x) => x.name === "tell-person")).toEqual([]);
  });

  it("6b: a setup that closes with no route set builds it from the brief, and never finds for the sample trip", async () => {
    // Task 6b sim (s3, round 3): Coorg asked in chat; Butler saved the brief and confirmed every item but never sent set_route, so
    // the setup's find ran over the sample route (Budapest, Prague…): "No trains connect Bengaluru and Budapest".
    const t = await boot();
    const samples = (await t.route()).rows.map((r) => r.place).filter(Boolean);
    expect(samples).toContain("Budapest");
    await t.ops.status({}, t.ctx);
    const sb = await t.ops.set_brief({ place: "Coorg", start_date: "2027-01-15", end_date: "2027-01-18", from_place: "Bengaluru", travel_modes: ["train"], adults: 2, children_ages: [6],
      stay_kinds: ["homestay"], stay_budget_per_night: 4000, must_haves: ["kid_friendly"], stay_sites: ["Airbnb"] }, t.ctx);
    expect(sb).toMatchObject({ ok: true });
    await t.ops.setup_confirm({ keys: ["where", "when", "who", "from", "stay", "fare", "musts", "sites"] }, t.ctx);
    await t.settled();
    const st = (await t.ops.status({}, t.ctx)) as any;
    expect({ done: st.done, focus: st.done ? "" : st.focus }).toMatchObject({ done: true });
    const rows = (await t.route()).rows;
    expect(rows.map((r) => [r.type, r.place ?? null])).toEqual([["start", "Bengaluru"], ["leg", null], ["stop", "Coorg"], ["leg", null], ["end", "Bengaluru"]]);
    expect(t.searches.map((x) => x.body.location ?? x.body.destinations)).toEqual(["Coorg"]);
    expect(JSON.stringify(t.sent)).not.toContain("Budapest");
    expect(t.sent.filter((x) => x.name === "find-options")).toHaveLength(2);
  });

  it("(d, live 35895) the options message waits until every row has landed, trains included, then lists them all", async () => {
    const t = await open();
    await t.ops.set_brief({ travel_modes: ["train"] }, t.ctx);
    await t.ops.setup_confirm({ keys: ["where", "when", "who", "from", "stay", "fare", "musts", "sites"] }, t.ctx);
    await t.settled();
    expect(t.sent.filter((x) => x.name === "tell-person")).toEqual([]); // the trains' jobs are still out
    const jobs = t.sent.filter((x) => x.name === "find-options");
    expect(jobs).toHaveLength(3);
    for (const j of jobs) {
      const d = j.payload.date;
      await t.ops.add_candidates({ row_id: j.payload.row_id, for_dates: j.payload.for_dates, items: [{ kind: "train", name: `Express ${d}`, offer: { url: `https://irctc.example/${d}`, price_total: 3000, site: "irctc" },
        trip: { number: "1", carrier: "IR", from: "A", to: "B", depart_at: `${d}T07:00`, arrive_at: `${d}T15:00`, stops: 2, duration_min: 480 } }] }, t.ctx);
    }
    await t.settled();
    const told = t.sent.filter((x) => x.name === "tell-person").map((x) => x.payload.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("Bengaluru → Goa, 28 Oct: Express 2026-10-28 at 07:00, ₹1,000 per person, availability not checked");
    expect(told[0]).toContain("Kochi → Bengaluru, 2 Nov: Express 2026-11-02 at 07:00");
  });

  it("C1: the group's count is the rows with cards: a stay whose every option was dropped is not counted", async () => {
    const t = await boot({ hotels: (b: any) => ({ options: [{ name: `Dull Inn ${b.location}`, rating_tier: b.location === "Goa" ? "fair" : "great", offers: [{ seller: "Booking.com", total_price: 9000, url: `https://booking.example/${b.location}` }] }] }) });
    await t.ops.set_route({ ...EUROPE, travellers: { adults: 2, children_ages: [6] } } as any, t.ctx);
    await t.ops.set_brief({ place: "Goa", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 8000, flight_budget_per_person: 6000,
      must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.sent.filter((x) => x.name === "tell-person").map((x) => x.payload.text)).toEqual(["Options are on the trip now. Bengaluru → Goa, 28 Oct: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person. Goa → Kochi, 31 Oct: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person. Stay in Kochi, 31 Oct–2 Nov: Dull Inn Kochi, ₹4,500 a night. Kochi → Bengaluru, 2 Nov: IndiGo 6E 101 at 06:00, ₹3,000 per person; Air India AI 505 at 21:00, ₹2,333 per person."]);
  });

  it("I3: a restart between the setup's find and its answer still ends with options and exactly one group line", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "trip-find-restart-"));
    // Before the restart: the search never answers.
    const a = await boot({ dataDir, dbFile: "app.db", search: () => new Promise(() => {}) });
    await a.ops.set_route({ ...EUROPE, travellers: { adults: 2, children_ages: [6] } } as any, a.ctx);
    await a.ops.set_brief({ place: "Goa", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 12000, flight_budget_per_person: 6000,
      must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, a.ctx);
    await a.ops.setup_confirm({ keys: ["sites"] }, a.ctx);
    await new Promise((r) => setTimeout(r, 30));
    expect((await a.route()).rows.filter((r) => r.type === "leg" || r.type === "stop").map((r) => r.status)).toEqual(["searching", "searching", "searching", "searching", "searching"]);
    // The app restarts on the same data: the setup's find resumes.
    const b = await boot({ dataDir, dbFile: "app.db" });
    await b.settled();
    const { rows, options } = await b.route();
    for (const r of rows.filter((x) => x.type === "leg" || x.type === "stop")) {
      expect(r.status).toBe("options");
      expect((options[r.id] ?? []).length).toBeGreaterThan(0);
    }
    expect(b.sent.filter((x) => x.name === "tell-person")).toHaveLength(1);
    // A third boot sends nothing again.
    const c = await boot({ dataDir, dbFile: "app.db" });
    await c.settled();
    expect(c.sent.filter((x) => x.name === "tell-person")).toHaveLength(0);
    expect(c.searches).toEqual([]);
  });

  it("a date change after it finds again only for the rows whose dates moved; booked rows kept", async () => {
    const t = await open();
    await t.ops.setup_confirm({ keys: ["where", "when", "who", "from", "stay", "fare", "musts", "sites"] }, t.ctx);
    await t.settled();
    const rows = (await t.route()).rows;
    const legs = rows.filter((r) => r.type === "leg"), stays = rows.filter((r) => r.type === "stop");
    t.set(stays[1].id, { status: "done", booking_id: "b1" }); // Kochi booked
    t.searches.length = 0;
    // Goa 3 → 2 nights: Goa's stay, the leg to Kochi and the leg home move; the leg out does not; Kochi is booked.
    expect(((await t.ops.change_route({ op: "set_nights", stop: "Goa", nights: 2 }, t.ctx)) as any).ok).toBe(true);
    await t.settled();
    expect(t.searches.map((s) => [s.kind, s.body.departure_date ?? s.body.location])).toEqual([["hotels", "Goa"], ["flights", "2026-10-30"], ["flights", "2026-11-01"]]);
    expect(cands(t, legs[0].id).length).toBeGreaterThan(0);
    const now = (await t.route()).options;
    expect(now[stays[0].id].some((o) => !o.stale)).toBe(true);
  });
});

describe("add_candidates only answers a find (rev 3 §5)", () => {
  it("refused for a row with no find out", async () => {
    const t = await trip();
    const r = await t.ops.add_candidates({ row_id: t.stays[0].id, for_dates: "2026-10-28|3", items: [{ kind: "stay", name: "X", offer: { url: "https://x.example", price_total: 1 } }] }, t.ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toContain("call find");
  });
});
