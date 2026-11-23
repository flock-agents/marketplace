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
import { searchRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { setBrief } from "./brief";
import { startSearch, addCandidates, finishIfDone, seams } from "./gather";
import type { CandidateInput, SearchApi } from "./types";

const UNAVAILABLE = { ok: false as const, code: "unavailable" as const, message: "search is not available on this Flock" };

const stay = (name: string, site: string, price_total: number | undefined, url: string | undefined): CandidateInput =>
  ({ kind: "stay", name, offer: { site, price_total: price_total as number, url: url as string } });

const fakeApi = (over: Partial<SearchApi> = {}): SearchApi & { calls: any[] } => {
  const calls: any[] = [];
  return {
    calls,
    hotels: async (q) => { calls.push(["hotels", q]); return { ok: true, items: [stay("Tea Valley Resort", "google", 20000, "https://g/1"), stay("Misty Hills", "google", 15000, "https://g/2")] }; },
    hotel: async () => UNAVAILABLE,
    flights: async (q) => { calls.push(["flights", q]); return { ok: true, items: [] }; },
    web: async () => UNAVAILABLE,
    ...over,
  };
};

const boot = async (api: SearchApi = fakeApi()) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-gather-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const woken: { name: string; payload: any }[] = [];
  let clock = new Date("2026-11-23T10:00:00Z");
  const deps = { api, intent: async (name: string, payload: any) => { woken.push({ name, payload }); return { ok: true }; }, now: () => clock };
  searchRoutes(hono, kit, deps);
  const run = (id: string) => kit.db.select().from(schema.search_runs).where(eq(schema.search_runs.id, id)).get() as any;
  const cands = (id: string) => kit.db.select().from(schema.candidates).where(eq(schema.candidates.run_id, id)).all() as any[];
  return { hono, kit, deps, woken, run, cands, setClock: (d: Date) => { clock = d; } };
};

const MUNNAR = { place: "Munnar", start_date: "2026-12-20", end_date: "2026-12-24", adults: 2, children_ages: [6, 9], stay_budget_per_night: 6000 };
const brief = (kit: any, extra: Record<string, unknown>) => { const r = setBrief(kit, { ...MUNNAR, ...extra }, "user:o"); if (!r.ok) throw new Error(r.say); };

describe("gather", () => {
  it("refuses a search with an incomplete brief", async () => {
    const { kit, deps, woken } = await boot();
    setBrief(kit, { adults: 2 }, "user:o");
    expect(await startSearch(kit, deps, "stay")).toEqual({ ok: false, say: "I still need the place, the start date, the end date, the budget per night and the booking sites before I can search." });
    expect(await startSearch(kit, deps, "travel")).toEqual({ ok: false, say: "I still need the place, the start date, the end date, where you leave from, flight or train, the flight budget per person and the travel booking sites before I can search." });
    expect(woken).toEqual([]);
    expect(kit.db.select().from(schema.search_runs).all()).toEqual([]);
  });

  it("API results land as candidates", async () => {
    const api = fakeApi();
    const { kit, deps, run, cands } = await boot(api);
    brief(kit, { stay_sites: ["google"] });
    const res = await startSearch(kit, deps, "stay") as any;
    expect(res.ok).toBe(true);
    expect(api.calls[0]).toEqual(["hotels", { place: "Munnar", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6, 9], currency: "INR" }]);
    const rows = cands(res.run_id);
    expect(rows.map((r) => r.name).sort()).toEqual(["Misty Hills", "Tea Valley Resort"]);
    expect(JSON.parse(rows[0].offers)[0].site).toBe("google");
    expect(run(res.run_id).deadline_at).toBe("2026-11-23T10:30:00.000Z");
    // Nothing left to wait for: the run is finished at once.
    expect(run(res.run_id).status).toBe("done");
  });

  it("wakes one job per named site the API does not cover", async () => {
    const { kit, deps, woken, run } = await boot();
    brief(kit, { stay_sites: ["booking", "airbnb", "google"], stay_kinds: ["hotel"] });
    const res = await startSearch(kit, deps, "stay") as any;
    expect(res).toEqual({ ok: true, run_id: res.run_id, sites: ["booking", "airbnb"] });
    expect(woken.map((w) => [w.name, w.payload.site])).toEqual([["search-site", "booking"], ["search-site", "airbnb"]]);
    expect(woken[0].payload).toMatchObject({ run_id: res.run_id, kind: "stay", brief: { place: "Munnar", adults: 2 }, api: `/api/search/${res.run_id}/candidates` });
    expect(JSON.parse(run(res.run_id).pending_sites)).toEqual(["booking", "airbnb"]);
    expect(run(res.run_id).status).toBe("gathering");
  });

  it("airbnb is searched for homestays even if not named", async () => {
    const { kit, deps, woken } = await boot();
    brief(kit, { stay_sites: ["booking"], stay_kinds: ["homestay"] });
    const res = await startSearch(kit, deps, "stay") as any;
    expect(res.sites).toEqual(["booking", "airbnb"]);
    expect(woken.map((w) => w.payload.site)).toEqual(["booking", "airbnb"]);
  });

  it("API unavailable still runs the site jobs", async () => {
    const { kit, deps, woken, cands } = await boot(fakeApi({ hotels: async () => UNAVAILABLE }));
    brief(kit, { stay_sites: ["booking", "google"] });
    const res = await startSearch(kit, deps, "stay") as any;
    expect(res.ok).toBe(true);
    expect(woken.map((w) => w.payload.site)).toEqual(["booking"]);
    expect(cands(res.run_id)).toEqual([]);
  });

  it("travel searches flights both ways with airport codes and wakes every travel site", async () => {
    const api = fakeApi();
    const { kit, deps, woken } = await boot(api);
    brief(kit, { place: "Kochi", from_place: "Bangalore", travel_modes: ["flight", "train"], flight_budget_per_person: 8000, travel_sites: ["makemytrip", "irctc"] });
    const res = await startSearch(kit, deps, "travel") as any;
    expect(api.calls).toEqual([
      ["flights", { from: "BLR", to: "COK", date: "2026-12-20", adults: 2, children: 2, currency: "INR" }],
      ["flights", { from: "COK", to: "BLR", date: "2026-12-24", adults: 2, children: 2, currency: "INR" }],
    ]);
    expect(res.sites).toEqual(["makemytrip", "irctc"]);
    expect(woken.every((w) => w.payload.kind === "travel")).toBe(true);
  });

  it("refuses items without a link or price, keeps the rest", async () => {
    const { kit, deps, cands } = await boot();
    brief(kit, { stay_sites: ["booking", "google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const out = await addCandidates(kit, deps, { run_id, site: "booking", done: false, items: [
      stay("Lakeview Homestay", "booking", 18000, "https://b/1"),
      stay("No Link Inn", "booking", 12000, undefined),
      stay("No Price Inn", "booking", undefined, "https://b/3"),
      stay("Tea Valley", "mmt", 21000, "https://b/4"),
      { kind: "flight", name: "6E 1", offer: { site: "booking", price_total: 9000, url: "https://b/5" } } as CandidateInput,
    ] }, "agent:a");
    expect(out).toEqual({ ok: true, added: 1, merged: 1, dropped: 3 });
    const tea = cands(run_id).find((r) => r.name === "Tea Valley Resort");
    // The offer is filed under the site that posted it, whatever the item said.
    expect(JSON.parse(tea.offers).map((o: any) => o.site)).toEqual(["google", "booking"]);
    expect(await addCandidates(kit, deps, { run_id, site: "agoda", done: true, items: [stay("X", "agoda", 1000, "https://a/1")] }, "agent:a"))
      .toEqual({ ok: false, say: "This search is not waiting for agoda.", status: 409 });
  });

  it("done from every site finishes the run", async () => {
    const { kit, deps, run } = await boot();
    brief(kit, { stay_sites: ["booking", "airbnb"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [stay("Lakeview", "booking", 18000, "https://b/1")] }, "agent:a");
    expect(run(run_id).status).toBe("gathering");
    expect(JSON.parse(run(run_id).pending_sites)).toEqual(["airbnb"]);
    await addCandidates(kit, deps, { run_id, site: "airbnb", done: true, items: [stay("Hill Cottage", "airbnb", 16000, "https://a/1")] }, "agent:a");
    expect(run(run_id).status).toBe("done");
    expect(JSON.parse(run(run_id).pending_sites)).toEqual([]);
    expect(JSON.parse(run(run_id).missed_sites)).toEqual([]);
  });

  it("deadline finishes without the silent site", async () => {
    const { kit, deps, run, hono, setClock } = await boot();
    brief(kit, { stay_sites: ["booking", "airbnb"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [stay("Lakeview", "booking", 18000, "https://b/1")] }, "agent:a");
    await finishIfDone(kit, deps, run_id, new Date("2026-11-23T10:29:00Z"));
    expect(run(run_id).status).toBe("gathering");
    setClock(new Date("2026-11-23T10:31:00Z"));
    const got = await (await hono.request(`/api/search/${run_id}`)).json() as any;
    expect(got.run).toMatchObject({ id: run_id, status: "done", pending_sites: [], missed_sites: ["airbnb"] });
    expect(run(run_id).status).toBe("done");
  });

  it("a blocked site counts as missed", async () => {
    const { kit, deps, run } = await boot();
    brief(kit, { stay_sites: ["booking", "airbnb"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [stay("Lakeview", "booking", 18000, "https://b/1")] }, "agent:a");
    await addCandidates(kit, deps, { run_id, site: "airbnb", done: true, items: [], note: "Airbnb asked for a sign-in." }, "agent:a");
    expect(run(run_id).status).toBe("done");
    expect(JSON.parse(run(run_id).missed_sites)).toEqual(["airbnb"]);
  });

  it("a ranking failure leaves the run failed and silent", async () => {
    const { kit, deps, run } = await boot();
    brief(kit, { stay_sites: ["google"] });
    const real = seams.rankRun;
    const said: unknown[] = [];
    const realSay = seams.sayRunDone;
    seams.rankRun = async () => { throw new Error("model down"); };
    seams.sayRunDone = async (_k, _d, r) => { said.push(r); };
    try {
      const res = await startSearch(kit, deps, "stay") as any;
      expect(res.ok).toBe(true);
      expect(run(res.run_id)).toMatchObject({ status: "failed", said: null });
      expect(said).toEqual([]);
    } finally { seams.rankRun = real; seams.sayRunDone = realSay; }
  });

  it("a second search starts a new run, keeps rejections", async () => {
    const { kit, deps } = await boot();
    brief(kit, { stay_sites: ["booking"] });
    const first = await startSearch(kit, deps, "stay") as any;
    kit.db.insert(schema.rejections).values({ kind: "stay", key: "misty hills" }).run();
    const second = await startSearch(kit, deps, "stay") as any;
    expect(second.run_id).not.toBe(first.run_id);
    expect(kit.db.select().from(schema.search_runs).all().length).toBe(2);
    expect((kit.db.select().from(schema.rejections).all() as any[]).map((r) => r.key)).toEqual(["misty hills"]);
  });

  it("search and add_candidates operations reach the routes as the agent", async () => {
    const { hono, kit, run } = await boot();
    brief(kit, { stay_sites: ["booking"] });
    const ops = agentOps(() => hono);
    const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null } as any;
    const started = await ops.search({ kind: "stay" }, ctx) as any;
    expect(started).toMatchObject({ ok: true, sites: ["booking"] });
    const added = await ops.add_candidates({ run_id: started.run_id, site: "booking", done: true, items: [stay("Lakeview", "booking", 18000, "https://b/1")] }, ctx) as any;
    expect(added).toEqual({ ok: true, added: 1, merged: 0, dropped: 0 });
    expect(run(started.run_id).status).toBe("done");
    const row = (kit.db.select().from(schema.candidates).all() as any[]).find((r) => r.name === "Lakeview");
    expect(row.updated_by).toBe("agent:trip-agent");
    const missing = await ops.add_candidates({ site: "booking", items: [], done: true }, ctx) as any;
    expect(missing).toMatchObject({ error: "run_id is required", code: "BAD_INPUT", status: 400 });
  });
});
