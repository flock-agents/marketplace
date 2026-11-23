import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { searchRoutes, type SearchDeps } from "./routes";
import { isStayRunStale, placesGeocoder, gatherLeads, LEAD_PLACE_QUERIES } from "./activities";
import { adaptSearch } from "./sdk-adapter";
import recordedPlaces from "./fixtures/parallel-places.json";
import recordedWeb from "./fixtures/parallel-web.json";
import { agentOps } from "../agentOps";

const boot = async (deps: SearchDeps = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-act-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  searchRoutes(hono, kit, deps);
  const json = (path: string, body: unknown, method = "POST") => hono.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const rows = async () => (((await (await hono.request("/api/_data/activities?limit=100")).json()) as any).rows as any[]).filter((r) => !r._sample);
  return { hono, kit, json, rows };
};
const MUNNAR = { place: "Munnar", start_date: "2026-12-20", end_date: "2026-12-24", adults: 2 };
const tick = () => new Promise((r) => setTimeout(r, 10));

describe("activity suggestions", () => {
  it("suggestions arrive as suggested, once by name", async () => {
    const { json, rows } = await boot();
    const r1 = await (await json("/api/activities/suggestions", { items: [{ name: "Honey farm", place: "Munnar", why: "Kids see how tea is made." }, { name: "Bad" }] })).json() as any;
    expect(r1).toMatchObject({ ok: true, added: 1, invalid: 1 });
    await json("/api/activities/suggestions", { items: [{ name: "HONEY farm", why: "again" }] });
    const got = await rows();
    expect(got.length).toBe(1);
    expect(got[0]).toMatchObject({ name: "Honey farm", source: "agent", status: "suggested", place: "Munnar" });
  });
  it("family must-dos are never duplicated by suggestions", async () => {
    const { json, rows } = await boot();
    await json("/api/brief", { must_dos: ["Spice walk"] });
    const r = await (await json("/api/activities/suggestions", { items: [{ name: "spice walk", why: "x" }] })).json() as any;
    expect(r.added).toBe(0);
    const got = await rows();
    expect(got.length).toBe(1);
    expect(got[0]).toMatchObject({ source: "family", status: "approved" });
  });
  it("a must-do upgrades a suggested or rejected activity to approved family", async () => {
    const { json, rows, hono } = await boot();
    await json("/api/activities/suggestions", { items: [{ name: "Boating", why: "x" }, { name: "Trek", why: "y" }] });
    const [boating, trek] = await rows();
    await json(`/api/_data/activities/${trek.id}`, { status: "rejected" }, "PATCH");
    await json("/api/brief", { must_dos: ["boating", "TREK"] });
    const got = await rows();
    expect(got.length).toBe(2);
    expect(got.every((r) => r.status === "approved" && r.source === "family")).toBe(true);
    expect(hono).toBeTruthy(); expect(boating.id).toBeTruthy();
  });
  it("suggestions get coordinates", async () => {
    const asked: string[] = [];
    const { json, rows } = await boot({ geocode: async (q) => { asked.push(q); return q === "Eravikulam" ? { lat: 10.2, lng: 77.05 } : null; } });
    await json("/api/activities/suggestions", { items: [{ name: "Eravikulam walk", place: "Eravikulam", why: "a" }, { name: "Cafe", why: "b" }] });
    const got = await rows();
    expect(asked).toEqual(["Eravikulam", "Cafe"]);
    expect(got.find((r) => r.name === "Eravikulam walk")).toMatchObject({ lat: 10.2, lng: 77.05 });
    expect(got.find((r) => r.name === "Cafe").lat).toBeNull();
  });
  it("the first brief with place and dates wakes the agent, once, without failing the save", async () => {
    const calls: any[] = [];
    const { json } = await boot({ intent: async (n, p) => { calls.push({ n, p }); throw new Error("agent down"); } });
    expect((await json("/api/brief", { place: "Munnar" })).status).toBe(200);
    expect((await json("/api/brief", { start_date: "2026-12-20", end_date: "2026-12-24" })).status).toBe(200);
    await tick();
    expect(calls.length).toBe(1);
    expect(calls[0].n).toBe("suggest-activities");
    expect(calls[0].p).toMatchObject({ rejected: [], api: "/api/activities/suggestions", brief: { place: "Munnar" } });
    await json("/api/brief", { adults: 2 });
    await tick();
    expect(calls.length).toBe(1);
    await json("/api/brief", { place: "Goa" });
    await tick();
    expect(calls.length).toBe(2);
  });
  it("Suggest more sends approved and rejected names", async () => {
    const calls: any[] = [];
    const { json, rows } = await boot({ intent: async (n, p) => { calls.push(p); return {}; } });
    await json("/api/brief", { must_dos: ["Boating"] });
    expect((await json("/api/activities/suggest", {})).status).toBe(400);
    await json("/api/brief", MUNNAR); await tick();
    await json("/api/activities/suggestions", { items: [{ name: "Trek", why: "y" }] });
    const trek = (await rows()).find((r) => r.name === "Trek");
    await json(`/api/_data/activities/${trek.id}`, { status: "rejected" }, "PATCH");
    const r = await json("/api/activities/suggest", {});
    expect(r.status).toBe(200);
    expect(calls.at(-1)).toMatchObject({ approved: expect.arrayContaining(["Boating"]), rejected: ["Trek"] });
  });
  it("suggest_activities operation writes as the agent", async () => {
    const { hono, kit, rows } = await boot();
    const out = await agentOps(() => hono).suggest_activities({ items: [{ name: "Honey farm", why: "x" }] }, { platform: {} as any, agentId: "trip-agent", pressToken: null } as any) as any;
    expect(out.added).toBe(1);
    expect((await rows())[0].updated_by).toBe("agent:trip-agent");
    expect(kit).toBeTruthy();
  });
  it("approving after a search marks the shortlist stale", async () => {
    const { kit, json, rows } = await boot();
    await json("/api/activities/suggestions", { items: [{ name: "Trek", why: "y" }] });
    const run = kit.db.insert(schema.search_runs).values({ kind: "stay", status: "done" }).returning().get() as any;
    const { eq } = await import("drizzle-orm");
    kit.db.update(schema.search_runs).set({ updated_at: "2026-11-23T10:00:00.000Z" }).where(eq(schema.search_runs.id, run.id)).run();
    kit.db.update(schema.activities).set({ updated_at: "2026-11-23T09:00:00.000Z" }).run();
    expect(isStayRunStale(kit)).toBe(false);
    const trek = (await rows())[0];
    await json(`/api/_data/activities/${trek.id}`, { status: "approved" }, "PATCH");
    kit.db.update(schema.activities).set({ updated_at: "2026-11-23T11:00:00.000Z" }).where(eq(schema.activities.id, trek.id)).run();
    expect(isStayRunStale(kit)).toBe(true);
  });
});

describe("activity coordinates", () => {
  it("places answers first, the free geocoder when it has nothing", async () => {
    const asked: any[] = [];
    const api: any = { places: async (q: any) => { asked.push(q); return q.query === "Dam" ? { ok: true, items: [{ name: "Dam, no coords" }, { name: "Dam", lat: 10.1, lng: 77.1 }] } : q.query === "Down" ? { ok: false, code: "quota", message: "spent" } : { ok: true, items: [] }; } };
    const fell: string[] = [];
    const geocode = placesGeocoder(api, () => "Munnar", async (q) => { fell.push(q); return q === "Down" ? { lat: 1, lng: 2 } : null; });
    expect(await geocode("Dam")).toEqual({ lat: 10.1, lng: 77.1 });
    expect(await geocode("Down")).toEqual({ lat: 1, lng: 2 });
    expect(await geocode("Nothing")).toBeNull();
    expect(asked[0]).toEqual({ query: "Dam", near: "Munnar" });
    expect(fell).toEqual(["Down", "Nothing"]);
    // No API, or a throw: straight to the fallback.
    expect(await placesGeocoder(undefined, () => null, async () => ({ lat: 3, lng: 4 }))("x")).toEqual({ lat: 3, lng: 4 });
    expect(await placesGeocoder({ places: async () => { throw new Error("x"); } } as any, () => null, async () => null)("x")).toBeNull();
  });
});

// A fake platform.search answering with the recorded Parallel places/web answers, through the real adapter.
const recordedApi = (opts: { placesFail?: boolean; webThrows?: boolean } = {}) => {
  const asked: { places: any[]; web: any[] } = { places: [], web: [] };
  const api = adaptSearch({
    places: async (req) => { asked.places.push(req); return opts.placesFail ? { ok: false, code: "rate_limited", message: "slow down" } : recordedPlaces as any; },
    web: async (req) => { asked.web.push(req); if (opts.webThrows) throw new Error("down"); return recordedWeb as any; },
  });
  return { api, asked };
};

describe("activity leads", () => {
  it("places for four kinds of sight and one web search, de-duplicated and capped", async () => {
    const { api, asked } = recordedApi();
    const leads = await gatherLeads(api, "Munnar");
    expect(asked.places.map((r) => r.query)).toEqual([...LEAD_PLACE_QUERIES]);
    expect(asked.places.every((r) => r.location === "Munnar" && r.max_results === 10)).toBe(true);
    expect(asked.web).toHaveLength(1);
    expect(asked.web[0].search_queries).toEqual(["things to do in Munnar with kids", "Munnar attractions opening hours"]);
    // The same recorded answer four times: each name once ("Munnar" twice in it is one lead), never over 25.
    const names = leads.places.map((p) => p.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => n === "Munnar")).toHaveLength(1);
    expect(leads.places.length).toBe(19);
    expect(leads.places.length).toBeLessThanOrEqual(25);
    expect(leads.places.find((p) => p.name === "Eravikulam National Park")).toMatchObject({ lat: expect.any(Number), lng: expect.any(Number), address: expect.any(String) });
    expect(leads.web.length).toBe(5);
    expect(leads.web.every((w) => w.snippet.length <= 300 && w.url.startsWith("http"))).toBe(true);
    expect(JSON.stringify(leads).length).toBeLessThan(12_000);
  });
  it("failed calls give empty leads and the agent is still woken", async () => {
    const { api } = recordedApi({ placesFail: true, webThrows: true });
    const calls: any[] = [];
    const { json } = await boot({ api, intent: async (n, p) => { calls.push({ n, p }); return {}; } });
    await json("/api/brief", MUNNAR); await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].p.leads).toEqual({ places: [], web: [] });
  });
  it("the suggest payload carries the leads; a suggestion naming a lead takes its coordinates before the geocoder", async () => {
    const { api } = recordedApi();
    const calls: any[] = [];
    const asked: string[] = [];
    const { json, rows } = await boot({ api, intent: async (n, p) => { calls.push(p); return {}; }, geocode: async (q) => { asked.push(q); return { lat: 1, lng: 1 }; } });
    await json("/api/brief", MUNNAR); await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0].leads.places.some((p: any) => p.name === "Attukad Waterfalls")).toBe(true);
    expect(calls[0].leads.web[0]).toMatchObject({ title: expect.any(String), url: expect.any(String), snippet: expect.any(String) });
    const eravikulam = (recordedPlaces as any).data.options.find((p: any) => p.name === "Eravikulam National Park");
    await json("/api/activities/suggestions", { items: [
      { name: "Eravikulam national park", place: "Rajamalai", why: "Nilgiri tahr." },
      { name: "Kolukkumalai sunrise jeep", place: "Kolukkumalai", why: "Sunrise over the hills." },
    ] });
    const got = await rows();
    expect(got.find((r) => r.name === "Eravikulam national park")).toMatchObject({ lat: eravikulam.lat, lng: eravikulam.lng });
    expect(got.find((r) => r.name === "Kolukkumalai sunrise jeep")).toMatchObject({ lat: 1, lng: 1 });
    expect(asked).toEqual(["Kolukkumalai"]);
  });
});
