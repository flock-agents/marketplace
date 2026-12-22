// Batch live 35895 (a): options are held to what was asked. The family said stays ₹10–15k a night and flights up to ₹8k a
// person; the top picks were a ₹5,063 stay and flights at ₹26,796 for three. The find's top picks now meet the brief's budget
// (per night, per person), stay kind and must-haves; what misses goes below, labelled with how it misses.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes, type RouteDeps } from "./routes";
import { mountBriefRoutes } from "../search/routes";
import { agentOps } from "../agentOps";
import { finderOf, missesOf } from "./find";

const hotel = (name: string, total: number, type = "hotel") => ({ name, rating_tier: "great", property_type: type, offers: [{ seller: "Booking.com", total_price: total, url: `https://booking.example/${encodeURIComponent(name)}` }] });
const flight = (num: string, price: number, dep: string) => ({ price, url: `https://air.example/${num}`, outbound: { from: "BLR", to: "TRV", depart_at: `2026-12-23T${dep}`, arrive_at: `2026-12-23T${dep.slice(0, 2)}:59`, duration_min: 59, stops: 0, segments: [{ flight_number: num, airline: "IndiGo" }] } });

const boot = async (data: { hotels?: unknown[]; flights?: unknown[] }) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-fit-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const deps: RouteDeps = { intent: async () => ({ ok: true }), search: async (kind) => ({ ok: true, data: { options: kind === "hotels" ? data.hotels ?? [] : data.flights ?? [] } }) };
  routeRoutes(hono, kit, deps);
  mountBriefRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-23" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-27" }, travellers: { adults: 2, children_ages: [6] } } as any, ctx);
  await ops.set_brief({ stay_budget_min_per_night: 10000, stay_budget_per_night: 15000, stay_kinds: ["hotel"], flight_budget_per_person: 8000, travel_modes: ["flight"] }, ctx);
  const route = async () => (await (await hono.request("/api/route")).json()) as any;
  const rows = (await route()).rows;
  return { kit, ops, ctx, route, legOut: rows[1], stay: rows[2], settled: () => finderOf(kit)!.settled() };
};

describe("missesOf: how an option misses the brief, in the family's words", () => {
  const brief = { stay_budget_min_per_night: 10000, stay_budget_per_night: 15000, stay_kinds: ["hotel"], flight_budget_per_person: 8000, must_haves: ["free_cancellation"] };
  it("a ₹5,063 stay against ₹10–15k a night; a holiday rental when they want a hotel; no free cancellation", () => {
    const stay = (total: number, extra: Record<string, unknown> = {}) => ({ kind: "stay", name: "Zaki Residency", offer: { site: "booking", price_total: total, url: "u", ...extra } } as any);
    expect(missesOf(stay(4 * 5063), brief, { nights: 4, travellers: 3 })).toEqual(["₹5,063 a night, under your ₹10,000–15,000"]);
    expect(missesOf(stay(4 * 16000), brief, { nights: 4, travellers: 3 })).toEqual(["₹16,000 a night, over your ₹10,000–15,000"]);
    expect(missesOf({ ...stay(4 * 12000), property_type: "vacation_rental" }, brief, { nights: 4, travellers: 3 })).toEqual(["a holiday rental, not a hotel"]);
    expect(missesOf(stay(4 * 12000, { cancellation: "Non-refundable" }), brief, { nights: 4, travellers: 3 })).toEqual(["no free cancellation"]);
    expect(missesOf(stay(4 * 12000), brief, { nights: 4, travellers: 3 })).toEqual([]);
    // The budget is in rupees: a price in another currency is not held against it, and the family's budget never gets its label.
    expect(missesOf(stay(4 * 90, { currency: "EUR" }), brief, { nights: 4, travellers: 3 })).toEqual([]);
    expect(missesOf({ kind: "flight", name: "LH 763", offer: { site: "air", price_total: 30000, url: "u", currency: "EUR" } } as any, brief, { nights: 4, travellers: 3 })).toEqual([]);
  });
  it("₹26,796 for three against ₹8k a person", () => {
    expect(missesOf({ kind: "flight", name: "IndiGo 6E 101", offer: { site: "air", price_total: 26796, url: "u" } } as any, brief, { nights: 4, travellers: 3 })).toEqual(["₹8,932 per person, over your ₹8,000"]);
    expect(missesOf({ kind: "flight", name: "IndiGo 6E 102", offer: { site: "air", price_total: 21000, url: "u" } } as any, brief, { nights: 4, travellers: 3 })).toEqual([]);
  });
});

describe("the find's top picks meet the brief; what misses goes below, labelled", () => {
  it("stays: the fitting ones first; the ₹5,063 one below, its card saying how it misses", async () => {
    const t = await boot({ hotels: [hotel("Zaki Residency", 4 * 5063), hotel("Sea Breeze Beach Resort", 4 * 12500), hotel("Cliff Top Hotel", 4 * 14000)] });
    await t.ops.find({ row_id: t.stay.id }, t.ctx);
    await t.settled();
    const opts = (await t.route()).options[t.stay.id];
    // No model here: the fitting ones cheapest first, then the miss.
    expect(opts.map((o: any) => o.name)).toEqual(["Sea Breeze Beach Resort", "Cliff Top Hotel", "Zaki Residency"]);
    expect(opts[2].misses).toEqual(["₹5,063 a night, under your ₹10,000–15,000"]);
    expect(opts[2].chips).toContain("₹5,063 a night, under your ₹10,000–15,000");
    expect(opts[0].misses ?? []).toEqual([]);
  });
  it("flights: nothing fits ₹8k a person: the nearest are shown, each labelled", async () => {
    const t = await boot({ flights: [flight("6E 101", 26796, "06:00"), flight("6E 202", 30000, "09:00")] });
    await t.ops.find({ row_id: t.legOut.id }, t.ctx);
    await t.settled();
    const opts = (await t.route()).options[t.legOut.id];
    expect(opts.map((o: any) => o.misses)).toEqual([["₹8,932 per person, over your ₹8,000"], ["₹10,000 per person, over your ₹8,000"]]);
    expect(opts[0].chips).toContain("₹8,932 per person, over your ₹8,000");
  });
  it("the brief keeps a budget range: stay_budget_min_per_night", async () => {
    const t = await boot({});
    expect(((await t.ops.set_brief({ stay_budget_min_per_night: 9000 }, t.ctx)) as any).ok).toBe(true);
    expect(t.kit.sqlite.query("SELECT stay_budget_min_per_night AS m FROM brief").get()).toEqual({ m: 9000 });
  });
});
