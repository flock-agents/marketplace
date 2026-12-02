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
import { isStayRunStale } from "./activities";
import manifest from "../../flock.app.json";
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
  it("a photo sent with an idea is kept (https, as given); one sent later fills a miss or replaces the lookup's, never the agent's own", async () => {
    const { kit, json, rows } = await boot();
    const SRC = "https://lh3.googleusercontent.com/p/AF1Qip=w408-h306-k-no?x=1&y=2";
    await json("/api/activities/suggestions", { items: [
      { name: "Fly 900", place: "Wayanad", why: "x", photo: SRC }, { name: "Giant swing", why: "x" }, { name: "Karapuzha Dam", why: "x", photo: "http://plain.example/a.jpg" },
      { name: "Edakkal Caves", why: "x" }, { name: "Tea walk", why: "x", photo: "https://cf.bstatic.com/xdata/images/hotel/max1024x768/1.jpg" }] });
    const by = async (n: string) => (await rows()).find((r) => r.name === n);
    expect((await by("Fly 900")).photo).toBe(SRC);
    expect((await by("Karapuzha Dam")).photo).toBeNull(); // not https: left for the lookup
    expect((await by("Tea walk")).photo).toBeNull();      // an address that will not load as written: the same
    // The lookup missed one (""), and found another (marked as its own).
    const { activities } = await import("./schema"); const { eq } = await import("drizzle-orm");
    kit.db.update(activities).set({ photo: "", photo_by: "lookup" } as any).where(eq(activities.name, "Giant swing")).run();
    kit.db.update(activities).set({ photo: "https://upload.wikimedia.org/x/960px-Caves.jpg", photo_by: "lookup" } as any).where(eq(activities.name, "Edakkal Caves")).run();
    const r = await (await json("/api/activities/suggestions", { items: [
      { name: "giant swing", why: "again", photo: "https://site.example/swing.jpg?w=800" }, { name: "Edakkal Caves", why: "again", photo: "https://site.example/caves.jpg" },
      { name: "Fly 900", why: "again", photo: "https://site.example/other.jpg" }, { name: "Karapuzha Dam", why: "again", photo: "javascript:alert(1)" }] })).json() as any;
    expect(r).toMatchObject({ added: 0, skipped: 4 });
    expect(await by("Giant swing")).toMatchObject({ photo: "https://site.example/swing.jpg?w=800", photo_by: null, why: "x" });
    expect(await by("Edakkal Caves")).toMatchObject({ photo: "https://site.example/caves.jpg", photo_by: null });
    expect((await by("Fly 900")).photo).toBe(SRC);
    expect((await by("Karapuzha Dam")).photo).toBeNull();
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
    // The route's stops are looked up too (to give each idea its stop); then each idea once.
    expect(asked.filter((q) => !["Budapest", "Prague", "Amsterdam", "Paris"].includes(q))).toEqual(["Eravikulam", "Cafe"]);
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
    // A new place starts a fresh brief (the dates are cleared with the rest), so it is sent with its dates.
    await json("/api/brief", { place: "Goa", start_date: "2027-01-10", end_date: "2027-01-14" });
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
    const out = await agentOps(() => hono).suggest_activities({ items: [{ name: "Honey farm", why: "x" }] }, { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any) as any;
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

describe("the agent finds things to do", () => {
  it("the wake carries the brief and the lists, no app-side search; the job may use the search tool", async () => {
    const calls: any[] = [];
    const asked: string[] = [];
    const { json, rows } = await boot({ intent: async (n, p) => { calls.push({ n, p }); return {}; }, geocode: async (q) => { asked.push(q); return { lat: 1, lng: 2 }; } });
    await json("/api/brief", MUNNAR); await tick();
    expect(calls).toHaveLength(1);
    expect(Object.keys(calls[0].p).sort()).toEqual(["api", "approved", "brief", "rejected"]);
    const job = (manifest as any).agentInterface.intents.find((i: any) => i.name === "suggest-activities");
    expect(job.instructions).toContain("Flock's search tool");
    expect(job.instructions).toContain("kind places");
    expect(job.instructions).toContain("kind web");
    // Pins come from the app's own geocoder.
    await json("/api/activities/suggestions", { items: [{ name: "Kolukkumalai sunrise jeep", place: "Kolukkumalai", why: "Sunrise over the hills." }] });
    expect((await rows()).find((r) => r.name === "Kolukkumalai sunrise jeep")).toMatchObject({ lat: 1, lng: 2 });
    // The brief's save asked for the trip's own point first (for the app's distances).
    expect(asked.filter((q) => !["Budapest", "Prague", "Amsterdam", "Paris"].includes(q))).toEqual(["Munnar", "Kolukkumalai"]);
  });
});
