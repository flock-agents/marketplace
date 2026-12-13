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
import { setRoute } from "../route/ops";
import { startSearch as begin, addCandidates, armOpenRuns, deadlineKey, finishIfDone, finishDueRuns, seams, RUN_DEADLINE_JOB, SEARCH_NEXT } from "./gather";
import { candidatesFrom } from "./sdk-adapter";
import { shortlistView } from "./shortlist";
import type { CandidateInput } from "./types";
import recordedHotels from "./fixtures/parallel-hotels.json";
import recordedFlights from "./fixtures/parallel-flights.json";

const UNAVAILABLE = { ok: false as const, code: "unavailable" as const, message: "search is not available on this Flock" };

const stay = (name: string, site: string, price_total: number | undefined, url: string | undefined): CandidateInput =>
  ({ kind: "stay", name, offer: { site, price_total: price_total as number, url: url as string } });

// What the agent's search tool calls come back as, already in candidate form: the tests below send them the way the
// agent does, with add_candidates site "search"; the "options from search" tests map Parallel's own shape first.
type Answer = { ok: true; items: CandidateInput[] } | typeof UNAVAILABLE;
type FakeApi = { calls: any[]; hotels: (q: any) => Promise<Answer>; flights: (q: any) => Promise<Answer> };
const fakeApi = (over: Partial<Omit<FakeApi, "calls">> = {}): FakeApi => {
  const calls: any[] = [];
  return {
    calls,
    hotels: async (q) => { calls.push(["hotels", q]); return { ok: true, items: [stay("Tea Valley Resort", "google", 20000, "https://g/1"), stay("Misty Hills", "google", 15000, "https://g/2")] }; },
    flights: async (q) => { calls.push(["flights", q]); return { ok: true, items: [] }; },
    ...over,
  };
};

/** Starts a search as the agent does and answers each search tool call it hands back with the fake's answer. */
const startSearch = async (kit: any, deps: any, kind: "stay" | "travel", by = "agent:a") => {
  const res = await begin(kit, deps, kind, by) as any;
  if (!res.ok || !deps.api) return res;
  for (const [i, s] of res.search.entries()) {
    const r = await deps.api[s.kind](s.query);
    await addCandidates(kit, deps, { run_id: res.run_id, site: "search", items: r.ok ? r.items : [], done: i === res.search.length - 1 }, "agent:a");
  }
  return res;
};

const boot = async (api: FakeApi | undefined = fakeApi()) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-gather-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const woken: { name: string; payload: any }[] = [];
  let clock = new Date("2026-11-23T10:00:00Z");
  // No look-closer job wakes in these tests (as when no agent can be woken): runs rank at once. deep.test.ts covers the look.
  const deps = { api, intent: async (name: string, payload: any) => {
    if (name === "look-closer") return { ok: false, reason: "no look in these tests" };
    woken.push({ name, payload }); return { ok: true };
  }, now: () => clock };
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
    expect(res.search).toEqual([{ tool: "search", kind: "hotels", query: { location: "Munnar", check_in_date: "2026-12-20", check_out_date: "2026-12-24", adults: 2, children_ages: [6, 9], currency: "INR" } }]);
    expect(res.next).toBe(SEARCH_NEXT);
    expect(api.calls[0]).toEqual(["hotels", res.search[0].query]);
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
    expect(res).toEqual({ ok: true, run_id: res.run_id, sites: ["booking", "airbnb"], search: [expect.objectContaining({ kind: "hotels" })], next: SEARCH_NEXT });
    expect(woken.map((w) => [w.name, w.payload.site])).toEqual([["search-site", "booking"], ["search-site", "airbnb"]]);
    expect(woken[0].payload).toMatchObject({ run_id: res.run_id, kind: "stay", brief: { place: "Munnar", adults: 2 }, api: `/api/search/${res.run_id}/candidates` });
    // The agent's search batch said done (startSearch above sends it): only the sites are left to wait for.
    expect(JSON.parse(run(res.run_id).pending_sites)).toEqual(["booking", "airbnb"]);
    expect(run(res.run_id).status).toBe("gathering");
  });

  it("a points portal named in the brief gets its own job, opened at its known link", async () => {
    const { kit, deps, woken, run } = await boot();
    brief(kit, { stay_sites: ["HDFC SmartBuy", "Kerala Homestays"] });
    const res = await startSearch(kit, deps, "stay") as any;
    expect(res.sites).toEqual(["smartbuy", "Kerala Homestays"]);
    expect(woken[0]).toMatchObject({ name: "search-site", payload: { site: "smartbuy", site_name: "HDFC SmartBuy", site_url: "https://offers.smartbuy.hdfcbank.com", site_note: expect.stringContaining("points") } });
    // A site the app does not know is searched as named, with no link of its own.
    expect(woken[1].payload.site).toBe("Kerala Homestays");
    expect(woken[1].payload.site_url).toBeUndefined();
    // The job answering under SmartBuy's other name still ends its wait, with its points price kept.
    await addCandidates(kit, deps, { run_id: res.run_id, site: "HDFC SmartBuy", done: true, items: [{ kind: "stay", name: "Cliff Inn", offer: { site: "x", price_total: 18000, url: "https://offers.smartbuy.hdfcbank.com/h/1", points_price: "36,000 points" } } as any] }, "agent:a");
    expect(JSON.parse(run(res.run_id).pending_sites)).toEqual(["Kerala Homestays"]);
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
    expect(res.search).toEqual([
      { tool: "search", kind: "flights", query: { origins: ["BLR"], destinations: ["COK"], departure_date: "2026-12-20", adults: 2, children: 2, currency: "INR" } },
      { tool: "search", kind: "flights", query: { origins: ["COK"], destinations: ["BLR"], departure_date: "2026-12-24", adults: 2, children: 2, currency: "INR" } },
    ]);
    expect(api.calls.map((c) => c[1])).toEqual(res.search.map((x: any) => x.query));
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
    // A seller the run sent no job to (one search found) is taken as extra prices; its done changes no wait list.
    expect(await addCandidates(kit, deps, { run_id, site: "agoda", done: true, items: [stay("X", "agoda", 1000, "https://a/1")] }, "agent:a"))
      .toEqual({ ok: true, added: 1, merged: 0, dropped: 0 });
    expect(JSON.parse(cands(run_id).find((r) => r.name === "X").offers)[0].site).toBe("agoda");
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
    const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
    const started = await ops.search({ kind: "stay" }, ctx) as any;
    expect(started).toMatchObject({ ok: true, sites: ["booking"], search: [{ tool: "search", kind: "hotels" }], next: SEARCH_NEXT });
    expect(await ops.add_candidates({ run_id: started.run_id, site: "search", items: [], done: true }, ctx)).toEqual({ ok: true, added: 0, merged: 0, dropped: 0 });
    const added = await ops.add_candidates({ run_id: started.run_id, site: "booking", done: true, items: [stay("Lakeview", "booking", 18000, "https://b/1")] }, ctx) as any;
    expect(added).toEqual({ ok: true, added: 1, merged: 0, dropped: 0 });
    expect(run(started.run_id).status).toBe("done");
    const row = (kit.db.select().from(schema.candidates).all() as any[]).find((r) => r.name === "Lakeview");
    expect(row.updated_by).toBe("agent:trip-agent");
    const missing = await ops.add_candidates({ site: "booking", items: [], done: true }, ctx) as any;
    expect(missing).toMatchObject({ error: "run_id is required", code: "BAD_INPUT", status: 400 });
  });
});

// Tasks 4–6 wired into a run: filters, the closer look, then ranking, all written back to the run's candidates.
const rated = (name: string, perNight: number, o: Partial<CandidateInput> = {}): CandidateInput => ({
  kind: "stay", name, rating: 4.5, rating_scale: 5, reviews: 120,
  offer: { site: "google", price_total: perNight * 4, url: `https://g/${encodeURIComponent(name)}` },
  photos: [`https://img/${encodeURIComponent(name)}/room.jpg`], ...o,
});
const SEVEN = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf"].map((n, i) => rated(`${n} Stay`, 4000 + i * 200));
const stayApi = () => fakeApi({ hotels: async () => ({ ok: true, items: [
  ...SEVEN,
  rated("Pricey Palace", 9000),
  rated("Shabby Lodge", 4000, { rating: 3.5 }),
  rated("Misty Hills", 4100),
] }) });
const rowsByName = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.name, r]));

describe("site-job intake", () => {
  it("bad optional fields are dropped, not the item: a non-array photos batch with done finishes the site", async () => {
    const { kit, deps, run, cands } = await boot();
    brief(kit, { stay_sites: ["booking", "airbnb"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const out = await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [
      { kind: "stay", name: "Lakeview", lat: "north", lng: 77.06, rating_tier: "superb", property_token: 42, reviews: -3, recent_reviews: "nice",
        photos: "https://b/one.jpg", offer: { site: "x", price_total: 18000, url: "https://b/1" } },
      { kind: "stay", name: "Hill Top", photos: ["https://b/h1.jpg", "javascript:alert(1)", { url: "data:image/png;base64,x" }, { url: "http://b/h2.jpg", room: true }],
        offer: { site: "x", price_total: 17000, url: "https://b/2" } },
    ] as any }, "agent:a") as any;
    expect(out).toEqual({ ok: true, added: 2, merged: 0, dropped: 0 });
    expect(JSON.parse(run(run_id).pending_sites)).toEqual(["airbnb"]);
    expect(JSON.parse(run(run_id).missed_sites)).toEqual([]);
    const rows = Object.fromEntries(cands(run_id).map((r) => [r.name, r]));
    expect([rows.Lakeview.lat, rows.Lakeview.lng, rows.Lakeview.rating_tier, rows.Lakeview.property_token, rows.Lakeview.reviews]).toEqual([null, 77.06, null, null, null]);
    expect([JSON.parse(rows.Lakeview.photos), JSON.parse(rows.Lakeview.recent_reviews)]).toEqual([[], []]);
    // Links only, https only (plain http is dropped too).
    expect(JSON.parse(rows["Hill Top"].photos)).toEqual(["https://b/h1.jpg"]);
  });

  it("a rating without a scale is read on the site's scale; off the scale is dropped, the item kept", async () => {
    const { kit, deps, cands } = await boot();
    brief(kit, { stay_sites: ["airbnb", "booking"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "airbnb", done: false, items: [
      { kind: "stay", name: "Hill Cottage", rating: 4.92, reviews: 60, offer: { site: "airbnb", price_total: 16000, url: "https://a/1" } },
    ] as any }, "agent:a");
    await addCandidates(kit, deps, { run_id, site: "booking", done: false, items: [
      { kind: "stay", name: "Odd Rating Inn", rating: 85, reviews: 60, offer: { site: "booking", price_total: 16000, url: "https://b/9" } },
    ] as any }, "agent:a");
    const rows = Object.fromEntries(cands(run_id).map((r) => [r.name, r]));
    expect([rows["Hill Cottage"].rating, rows["Hill Cottage"].rating_site]).toEqual([9.84, "airbnb"]);
    expect([rows["Odd Rating Inn"].rating, rows["Odd Rating Inn"].rating_site]).toEqual([null, null]);
  });

  it("a site job's Booking.com folds into Parallel's booking price: one booking offer, the newer one", async () => {
    const api = fakeApi({ hotels: async () => ({ ok: true, items: [{ kind: "stay", name: "Tea Valley Resort", rating_tier: "excellent", offer: { site: "booking", price_total: 21000, url: "https://p/booking", api: true } }] }) });
    const { kit, deps, run, cands } = await boot(api);
    brief(kit, { stay_sites: ["Booking.com"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "Booking.com", done: true, items: [stay("Tea Valley Resort", "booking.com", 19500, "https://b/tea")] }, "agent:a");
    const offers = JSON.parse(cands(run_id)[0].offers);
    expect(offers).toEqual([{ site: "booking", price_total: 19500, url: "https://b/tea" }]);
    // The site job answered, so Booking is not missed.
    expect([run(run_id).status, JSON.parse(run(run_id).missed_sites)]).toEqual(["done", []]);
  });
});

describe("the run-deadline job", () => {
  const insertRun = (kit: any, status: string, updated_at: string, deadline_at: string): string => {
    const { id } = kit.db.insert(schema.search_runs).values({ kind: "stay", status, pending_sites: "[]", missed_sites: "[]", deadline_at, updated_by: "app" } as any).returning().get() as { id: string };
    kit.db.update(schema.search_runs).set({ updated_at } as any).where(eq(schema.search_runs.id, id)).run();
    return id;
  };

  it("a run left ranking for over 15 minutes is failed; a recent one is left alone", async () => {
    const { kit, deps, run, setClock } = await boot();
    const stuck = insertRun(kit, "ranking", "2026-11-23T10:00:00.000Z", "2026-11-23T10:30:00.000Z");
    const busy = insertRun(kit, "ranking", "2026-11-23T10:10:00.000Z", "2026-11-23T10:30:00.000Z");
    setClock(new Date("2026-11-23T10:16:00Z"));
    await finishDueRuns(kit, deps);
    expect(run(stuck)).toMatchObject({ status: "failed", said: null });
    expect(run(busy).status).toBe("ranking");
  });

  it("a looking run past its deadline is ranked on what it has", async () => {
    const { kit, deps, run, setClock } = await boot();
    brief(kit, { stay_sites: ["google"] });
    const id = insertRun(kit, "looking", "2026-11-23T10:00:00.000Z", "2026-11-23T10:20:00.000Z");
    const real = seams.rankRun, realSay = seams.sayRunDone;
    const phases: string[] = [];
    seams.rankRun = async (_k, _d, _r, phase) => { phases.push(phase ?? "first"); };
    seams.sayRunDone = async () => {};
    try {
      setClock(new Date("2026-11-23T10:19:00Z"));
      await finishDueRuns(kit, deps);
      expect(run(id).status).toBe("looking");
      setClock(new Date("2026-11-23T10:21:00Z"));
      await finishDueRuns(kit, deps);
      expect(run(id).status).toBe("done");
      expect(phases).toEqual(["after_look"]);
    } finally { seams.rankRun = real; seams.sayRunDone = realSay; }
  });

  const fakeJobs = () => {
    const jobs = new Map<string, { handler: string; at?: string }>();
    return { jobs, api: {
      schedule: async (key: string, j: { handler: string; at?: string }) => { jobs.set(key, j); return { ok: true as const, data: { nextAt: j.at! } }; },
      cancel: async (key: string) => ({ ok: true as const, data: { cancelled: jobs.delete(key) } }),
    } };
  };

  it("a run gets its deadline job when it starts; its last batch finishes it early and the job goes", async () => {
    const { kit, deps, run } = await boot();
    const { jobs, api } = fakeJobs();
    (deps as any).jobs = api;
    brief(kit, { stay_sites: ["booking.com"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(run(run_id).status).toBe("gathering");
    expect(jobs.get(deadlineKey(run_id))).toEqual({ handler: RUN_DEADLINE_JOB, at: "2026-11-23T10:30:01.000Z" });
    await addCandidates(kit, deps, { run_id, site: "booking.com", done: true, items: [stay("Tea Valley Resort", "booking.com", 19500, "https://b/tea")] }, "agent:a");
    expect(run(run_id).status).toBe("done");
    expect(jobs.has(deadlineKey(run_id))).toBe(false);
  });

  it("the job's handler at the deadline finishes a run whose site never answered, as missed", async () => {
    const { kit, deps, run, setClock } = await boot();
    const { jobs, api } = fakeJobs();
    (deps as any).jobs = api;
    brief(kit, { stay_sites: ["booking.com"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    setClock(new Date(Date.parse(jobs.get(deadlineKey(run_id))!.at!)));
    await finishDueRuns(kit, deps);
    expect(run(run_id).status).toBe("done");
    expect(JSON.parse(run(run_id).missed_sites)).toEqual(["booking"]);
    expect(jobs.size).toBe(0);
  });

  it("a claimed rank moves the job 15 minutes on, so a rank cut off by a restart is failed by it", async () => {
    const { kit, deps, run, setClock } = await boot();
    const { jobs, api } = fakeJobs();
    (deps as any).jobs = api;
    brief(kit, { stay_sites: ["booking.com"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const real = seams.rankRun;
    let cut!: () => void;
    seams.rankRun = () => new Promise<void>((res) => { cut = res; });   // never ends here: as if the app stopped mid-rank
    try {
      setClock(new Date("2026-11-23T10:31:00Z"));
      void finishIfDone(kit, deps, run_id);
      await new Promise((r) => setTimeout(r, 5));
      expect(run(run_id).status).toBe("ranking");
      expect(jobs.get(deadlineKey(run_id))!.at).toBe("2026-11-23T10:46:01.000Z");
      setClock(new Date("2026-11-23T10:46:01Z"));
      await finishDueRuns(kit, deps);
      expect(run(run_id).status).toBe("failed");
      expect(jobs.size).toBe(0);
    } finally { seams.rankRun = real; cut?.(); }
  });

  it("a look-closer job that cannot be woken re-arms the stuck-rank job from then: the rank goes on, then the job goes", async () => {
    const { kit, deps, run, setClock } = await boot();
    const ats: string[] = [];
    const { jobs, api } = fakeJobs();
    (deps as any).jobs = { ...api, schedule: async (key: string, j: { handler: string; at?: string }) => { ats.push(j.at!); return api.schedule(key, j); } };
    (deps as any).intent = async (name: string) => {
      if (name !== "look-closer") return { ok: true };
      setClock(new Date("2026-11-23T10:36:00Z"));
      return { ok: false, reason: "no agent" };
    };
    brief(kit, { stay_sites: ["booking.com"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    setClock(new Date("2026-11-23T10:31:00Z"));
    await addCandidates(kit, deps, { run_id, site: "booking.com", done: true, items: [stay("Tea Valley Resort", "booking.com", 19500, "https://b/tea")] }, "agent:a");
    expect(ats).toEqual(["2026-11-23T10:30:01.000Z", "2026-11-23T10:46:01.000Z", "2026-11-23T10:51:01.000Z"]);
    expect(run(run_id).status).toBe("done");
    expect(jobs.size).toBe(0);
  });

  it("at boot every run still out gets its job: gathering and looking at their deadline, ranking 15 minutes on", async () => {
    const { kit, deps } = await boot();
    const { jobs, api } = fakeJobs();
    (deps as any).jobs = api;
    const gathering = insertRun(kit, "gathering", "2026-11-23T10:00:00.000Z", "2026-11-23T10:30:00.000Z");
    const ranking = insertRun(kit, "ranking", "2026-11-23T10:05:00.000Z", "2026-11-23T10:30:00.000Z");
    const done = insertRun(kit, "done", "2026-11-23T10:05:00.000Z", "2026-11-23T10:30:00.000Z");
    await armOpenRuns(kit, deps);
    expect(jobs.get(deadlineKey(gathering))!.at).toBe("2026-11-23T10:30:01.000Z");
    expect(jobs.get(deadlineKey(ranking))!.at).toBe("2026-11-23T10:20:01.000Z");
    expect(jobs.has(deadlineKey(done))).toBe(false);
  });
});

describe("ranking a finished run", () => {
  it("a done run shows five stays ranked, with the dropped ones' reasons", async () => {
    const { kit, deps, run, cands } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"] });
    kit.db.insert(schema.rejections).values({ kind: "stay", key: "misty hills", updated_by: "user:o" } as any).run();
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(run(run_id).status).toBe("done");
    const rows = cands(run_id);
    const shown = rows.filter((r) => r.state === "shown").sort((a, b) => a.rank - b.rank);
    expect(shown.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    // Same rating, same (unknown) nearness, model down: cheapest first.
    expect(shown.map((r) => r.name)).toEqual(["Alpha Stay", "Bravo Stay", "Charlie Stay", "Delta Stay", "Echo Stay"]);
    const by = rowsByName(rows);
    expect([by["Pricey Palace"].state, by["Pricey Palace"].reason]).toEqual(["dropped", "over_budget"]);
    expect([by["Shabby Lodge"].state, by["Shabby Lodge"].reason]).toEqual(["dropped", "rating"]);
    expect([by["Misty Hills"].state, by["Misty Hills"].reason]).toEqual(["dropped", "rejected"]);
    for (const n of ["Foxtrot Stay", "Golf Stay"]) expect([by[n].state, by[n].rank, by[n].reason]).toEqual(["finalist", null, null]);
    expect(rows.filter((r) => r.state === "shown").every((r) => r.reason == null)).toBe(true);
  });

  it("model down: the shortlist still comes, labelled photos not checked", async () => {
    const { kit, deps, cands } = await boot(stayApi());
    (deps as any).model = { json: async () => ({ ok: false, code: "out_of_credits", message: "no credits" }) };
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const shown = cands(run_id).filter((r) => r.state === "shown");
    expect(shown.length).toBe(5);
    for (const r of shown) {
      expect(JSON.parse(r.labels)).toContain("photos_unchecked");
      expect(r.why).toEndWith("Photos not checked.");
    }
    expect(rowsByName(cands(run_id))["Alpha Stay"].why).toBe("9 on Google · ₹2,000 under budget. Photos not checked.");
  });

  it("the model's room photos decide among equals and are kept", async () => {
    const { kit, deps, cands } = await boot(stayApi());
    const calls: any[] = [];
    (deps as any).model = { json: async (req: any) => {
      calls.push(req);
      const opts = JSON.parse(req.user).options as { id: string; name: string }[];
      return { ok: true, model: "m", json: { items: opts.map((o) => ({ id: o.id, room_photos: o.name === "Golf Stay" ? 5 : 2, reviews_signal: 0, why: `Rooms at ${o.name}.` })) } };
    } };
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(calls.length).toBe(1);
    // Eight pass the filters (Shabby Lodge's 7/10 does not), one photo each.
    expect(calls[0].images.length).toBe(8);
    const golf = rowsByName(cands(run_id))["Golf Stay"];
    expect([golf.state, golf.rank, golf.why, JSON.parse(golf.labels)]).toEqual(["shown", 1, "Rooms at Golf Stay.", []]);
    expect(JSON.parse(golf.scores)).toMatchObject({ room_photos: 5, reviews_signal: 0 });
  });

  it("a travel run ranks flights in code", async () => {
    const leg = (number: string, stops: number, total: number): CandidateInput => ({
      kind: "flight", name: number, offer: { site: "makemytrip", price_total: total, url: `https://m/${number}` },
      trip: { number, carrier: "IndiGo", from: "BLR", to: "COK", depart_at: "2026-12-20T06:05", arrive_at: "2026-12-20T07:20", stops, duration_min: 75 + stops * 60 },
    });
    const { kit, deps, cands, run } = await boot();
    brief(kit, { place: "Kochi", from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 8000, travel_sites: ["makemytrip"] });
    const { run_id } = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id, site: "makemytrip", done: true, items: [leg("6E 1", 1, 16000), leg("6E 2", 0, 23200), leg("6E 3", 0, 40000)] }, "agent:a");
    expect(run(run_id).status).toBe("done");
    const by = rowsByName(cands(run_id));
    expect([by["6E 2"].state, by["6E 2"].rank, by["6E 2"].why]).toEqual(["shown", 1, "IndiGo 6E 2 · 06:05→07:20 · non-stop · 1h 15m · ₹5,800/person"]);
    expect([by["6E 1"].state, by["6E 1"].rank]).toEqual(["shown", 2]);
    expect([by["6E 3"].state, by["6E 3"].reason]).toEqual(["dropped", "over_budget"]);
  });
});

// Task 8: the one-line message when a run is done, and the family's "Not this".
const told = (woken: { name: string; payload: any }[]) => woken.filter((w) => w.name === "tell-person").map((w) => w.payload.text);
const post = (hono: Hono, path: string, body: unknown, method = "POST") =>
  hono.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("telling the person and the shortlist", () => {
  it("done run tells the person once", async () => {
    const { kit, deps, woken, run } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(told(woken)).toEqual(["Found 5 stays for Munnar, take a look."]);
    expect(run(run_id).said).toBe("Found 5 stays for Munnar, take a look.");
    // finishIfDone is called often (the deadline job, GET /api/search/:run): never a second message.
    await finishIfDone(kit, deps, run_id);
    await seams.sayRunDone(kit, deps, run(run_id));
    expect(told(woken)).toEqual(["Found 5 stays for Munnar, take a look."]);
  });

  it("line names missed sites", async () => {
    const { kit, deps, woken } = await boot(stayApi());
    brief(kit, { stay_sites: ["google", "airbnb", "booking"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id, site: "airbnb", done: true, items: [], note: "Airbnb asked for a sign-in." }, "agent:a");
    expect(told(woken)).toEqual([]);
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [] }, "agent:a");
    expect(told(woken)).toEqual(["Found 5 stays for Munnar, take a look. (Couldn't search Airbnb and Booking.)"]);
  });

  it("nothing shown: no message, said stays empty", async () => {
    const { kit, deps, woken, run } = await boot(fakeApi({ hotels: async () => ({ ok: true, items: [] }) }));
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    expect(run(run_id).status).toBe("done");
    expect(told(woken)).toEqual([]);
    expect(run(run_id).said).toBeNull();
  });

  it("a travel run done soon after the stay run names both", async () => {
    const leg = (number: string, from: string, to: string, day: string): CandidateInput => ({
      kind: "flight", name: number, offer: { site: "makemytrip", price_total: 16000, url: `https://m/${number}` },
      trip: { number, carrier: "IndiGo", from, to, depart_at: `${day}T06:05`, arrive_at: `${day}T07:20`, stops: 0, duration_min: 75 },
    });
    const { kit, deps, woken, run } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"], from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 8000, travel_sites: ["makemytrip"] });
    await startSearch(kit, deps, "stay");
    const { run_id } = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id, site: "makemytrip", done: true, items: [leg("6E 1", "BLR", "COK", "2026-12-20"), leg("6E 9", "COK", "BLR", "2026-12-24")] }, "agent:a");
    expect(told(woken)).toEqual(["Found 5 stays for Munnar, take a look.", "Found 5 stays and 2 flights for Munnar, take a look."]);
    expect(run(run_id).said).toBe("Found 5 stays and 2 flights for Munnar, take a look.");
  });

  it("a stay run older than 30 minutes is left out of the travel line", async () => {
    const { kit, deps, woken } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"], from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 8000, travel_sites: ["makemytrip"] });
    const stayRun = await startSearch(kit, deps, "stay") as any;
    kit.db.update(schema.search_runs).set({ updated_at: new Date(Date.now() - 31 * 60_000).toISOString() } as any).where(eq(schema.search_runs.id, stayRun.run_id)).run();
    const { run_id } = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id, site: "makemytrip", done: true, items: [{
      kind: "flight", name: "6E 1", offer: { site: "makemytrip", price_total: 16000, url: "https://m/1" },
      trip: { number: "6E 1", carrier: "IndiGo", from: "BLR", to: "COK", depart_at: "2026-12-20T06:05", arrive_at: "2026-12-20T07:20", stops: 0, duration_min: 75 },
    }] }, "agent:a");
    expect(told(woken).at(-1)).toBe("Found 1 flight for Munnar, take a look.");
  });

  it("rejected stays never come back", async () => {
    let items: CandidateInput[] = [...SEVEN.slice(0, 4), rated("The Misty Hills Resort", 4050)];
    const { kit, deps, hono } = await boot(fakeApi({ hotels: async () => ({ ok: true, items }) }));
    brief(kit, { stay_sites: ["google", "booking"] });
    const first = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id: first.run_id, site: "booking", done: true, items: [] }, "agent:a");
    let view = await (await hono.request("/api/shortlist")).json() as any;
    const misty = view.stay.cards.find((c: any) => c.name === "The Misty Hills Resort");
    expect(misty).toBeTruthy();
    const res = await post(hono, `/api/candidates/${misty.id}`, { state: "rejected" });
    expect(res.status).toBe(200);
    expect((kit.db.select().from(schema.rejections).all() as any[]).map((r) => [r.kind, r.key])).toEqual([["stay", "misty hills"]]);

    // A later run: the same hotel comes from another site under a slightly different name.
    items = SEVEN.slice(0, 4);
    const second = await startSearch(kit, deps, "stay") as any;
    await addCandidates(kit, deps, { run_id: second.run_id, site: "booking", done: true, items: [
      { kind: "stay", name: "Misty Hills", rating: 9.2, reviews: 300, offer: { site: "booking", price_total: 15000, url: "https://b/misty" } },
    ] }, "agent:a");
    view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.run.id).toBe(second.run_id);
    expect(view.stay.cards.map((c: any) => c.name)).toEqual(["Alpha Stay", "Bravo Stay", "Charlie Stay", "Delta Stay"]);
    const again = (kit.db.select().from(schema.candidates).where(eq(schema.candidates.run_id, second.run_id)).all() as any[]).find((r) => r.name === "Misty Hills");
    expect([again.state, again.reason]).toEqual(["dropped", "rejected"]);
  });

  it("shortlisting moves a card to the shortlist; bad states are refused", async () => {
    const { kit, deps, hono } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"] });
    await startSearch(kit, deps, "stay");
    let view = await (await hono.request("/api/shortlist")).json() as any;
    const alpha = view.stay.cards[0];
    expect((await post(hono, `/api/candidates/${alpha.id}`, { state: "shortlisted" })).status).toBe(200);
    view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.shortlisted.map((c: any) => c.name)).toEqual(["Alpha Stay"]);
    expect(view.stay.cards.map((c: any) => c.name)).not.toContain("Alpha Stay");
    expect(view.stay.shortlisted[0].offers[0].site).toBe("google");
    expect((await post(hono, `/api/candidates/${alpha.id}`, { state: "booked" })).status).toBe(400);
    expect((await post(hono, `/api/candidates/nope`, { state: "shown" })).status).toBe(404);
    // Undoing a "Not this" takes the rejection away.
    await post(hono, `/api/candidates/${alpha.id}`, { state: "rejected" });
    expect(kit.db.select().from(schema.rejections).all().length).toBe(1);
    await post(hono, `/api/candidates/${alpha.id}`, { state: "shown" });
    expect(kit.db.select().from(schema.rejections).all().length).toBe(0);
  });

  it("shortlist shows the run, travel grouped way out then way back, and activities", async () => {
    const leg = (number: string, from: string, to: string, day: string, total: number): CandidateInput => ({
      kind: "flight", name: number, offer: { site: "makemytrip", price_total: total, url: `https://m/${number}` },
      trip: { number, carrier: "IndiGo", from, to, depart_at: `${day}T06:05`, arrive_at: `${day}T07:20`, stops: 0, duration_min: 75 },
    });
    const { kit, deps, hono } = await boot();
    brief(kit, { stay_sites: ["google", "booking"], from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 8000, travel_sites: ["makemytrip"] });
    let view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay).toEqual({ run: null, cards: [], shortlisted: [], missed_sites: [], stale: false });
    expect(Array.isArray(view.activities)).toBe(true);

    const stayRun = await startSearch(kit, deps, "stay") as any;
    view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.run).toMatchObject({ id: stayRun.run_id, status: "gathering", pending_sites: ["booking"], missed_sites: [], sites_total: 1 });

    const { run_id } = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id, site: "makemytrip", done: true, items: [
      leg("6E 9", "COK", "BLR", "2026-12-24", 15000), leg("6E 1", "BLR", "COK", "2026-12-20", 20000), leg("6E 3", "BLR", "COK", "2026-12-20", 16000),
    ] }, "agent:a");
    view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.travel.run).toMatchObject({ id: run_id, status: "done" });
    expect(view.travel.cards.map((c: any) => [c.name, c.direction, c.rank])).toEqual([["6E 3", "out", 1], ["6E 1", "out", 2], ["6E 9", "back", 1]]);
    expect(view.travel.stale).toBe(false);
    expect(view.trip).toMatchObject({ place: "Munnar", nights: 4, travellers: 4, stay_budget_per_night: 6000 });
  });

  it("approving an activity after a done stay run makes it stale", async () => {
    const { kit, deps, hono } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"] });
    await post(hono, "/api/activities/suggestions", { items: [{ name: "Honey farm", why: "Kids see the bees." }] });
    await startSearch(kit, deps, "stay");
    let view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.stale).toBe(false);
    const honey = view.activities.find((a: any) => a.name === "Honey farm");
    expect(honey.status).toBe("suggested");
    await new Promise((r) => setTimeout(r, 5));
    expect((await post(hono, `/api/_data/activities/${honey.id}`, { status: "approved" }, "PATCH")).status).toBe(200);
    view = await (await hono.request("/api/shortlist")).json() as any;
    expect(view.stay.stale).toBe(true);
    expect(view.travel.stale).toBe(false);
  });
});

describe("one shortlist entry per hotel across runs", () => {
  const twoRuns = async () => {
    const t = await boot(stayApi());
    brief(t.kit, { stay_sites: ["google"] });
    const r1 = await startSearch(t.kit, t.deps, "stay") as any;
    let view = await (await t.hono.request("/api/shortlist")).json() as any;
    const alpha1 = view.stay.cards.find((c: any) => c.name === "Alpha Stay");
    expect((await post(t.hono, `/api/candidates/${alpha1.id}`, { state: "shortlisted" })).status).toBe(200);
    const r2 = await startSearch(t.kit, t.deps, "stay") as any;
    const alpha2 = (t.kit.db.select().from(schema.candidates).where(eq(schema.candidates.run_id, r2.run_id)).all() as any[]).find((r) => r.name === "Alpha Stay");
    expect(alpha2.state).toBe("shown");
    view = await (await t.hono.request("/api/shortlist")).json() as any;
    return { ...t, r1, r2, alpha1, alpha2, view };
  };
  const view = async (hono: Hono) => await (await hono.request("/api/shortlist")).json() as any;

  it("a shortlisted hotel shown again in a later run is one shortlist entry, not a card", async () => {
    const { view: v } = await twoRuns();
    expect(v.stay.shortlisted.map((c: any) => c.name)).toEqual(["Alpha Stay"]);
    expect(v.stay.cards.map((c: any) => c.name)).not.toContain("Alpha Stay");
  });

  it("remove from shortlist takes it off across runs", async () => {
    const { hono, alpha1, alpha2 } = await twoRuns();
    // Shortlist the run-2 row too: two shortlisted rows of one hotel.
    expect((await post(hono, `/api/candidates/${alpha2.id}`, { state: "shortlisted" })).status).toBe(200);
    expect((await view(hono)).stay.shortlisted.length).toBe(1);
    expect((await post(hono, `/api/candidates/${alpha1.id}`, { state: "shown" })).status).toBe(200);
    const v = await view(hono);
    expect(v.stay.shortlisted).toEqual([]);
    expect(v.stay.cards.map((c: any) => c.name)).toContain("Alpha Stay");
  });

  it("Not this on the later run's card takes it off the shortlist too", async () => {
    const { hono, kit, alpha2 } = await twoRuns();
    // alpha2 is hidden as a card (already shortlisted) but a client may still act on it.
    expect((await post(hono, `/api/candidates/${alpha2.id}`, { state: "rejected" })).status).toBe(200);
    const v = await view(hono);
    expect(v.stay.shortlisted).toEqual([]);
    expect(v.stay.cards.map((c: any) => c.name)).not.toContain("Alpha Stay");
    expect((kit.db.select().from(schema.candidates).all() as any[]).filter((r) => r.name === "Alpha Stay").map((r) => r.state)).toEqual(["rejected", "rejected"]);
    expect((kit.db.select().from(schema.rejections).all() as any[]).map((r) => r.key)).toEqual(["alpha stay"]);
  });

  it("a dropped or new option cannot be set to shown", async () => {
    const { kit, deps, hono, cands } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await startSearch(kit, deps, "stay") as any;
    const pricey = cands(run_id).find((r) => r.name === "Pricey Palace");
    expect(pricey.state).toBe("dropped");
    for (const state of ["shown", "shortlisted", "rejected"]) expect((await post(hono, `/api/candidates/${pricey.id}`, { state })).status).toBe(409);
    expect(cands(run_id).find((r) => r.name === "Pricey Palace").state).toBe("dropped");
  });

  it("a run that showed nothing says nothing unless it missed sites", async () => {
    const flight = (day: string): CandidateInput => ({
      kind: "flight", name: "6E 1", offer: { site: "makemytrip", price_total: 16000, url: "https://m/1" },
      trip: { number: "6E 1", carrier: "IndiGo", from: "BLR", to: "COK", depart_at: `${day}T06:05`, arrive_at: `${day}T07:20`, stops: 0, duration_min: 75 },
    });
    const { kit, deps, woken, run } = await boot(stayApi());
    brief(kit, { stay_sites: ["google"], from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 8000, travel_sites: ["makemytrip", "goibibo"] });
    await startSearch(kit, deps, "stay");
    kit.db.insert(schema.rejections).values({ kind: "flight", key: "6E 1@2026-12-20T06:05" } as any).run();
    // Everything it found was rejected before: nothing shown, no site missed → silent.
    const quiet = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id: quiet.run_id, site: "makemytrip", done: true, items: [flight("2026-12-20")] }, "agent:a");
    await addCandidates(kit, deps, { run_id: quiet.run_id, site: "goibibo", done: true, items: [flight("2026-12-20")] }, "agent:a");
    expect(run(quiet.run_id).status).toBe("done");
    expect(run(quiet.run_id).said).toBeNull();
    expect(told(woken)).toEqual(["Found 5 stays for Munnar, take a look."]);
    // Nothing shown but a site missed: it says so (with the stays found earlier).
    const missed = await startSearch(kit, deps, "travel") as any;
    await addCandidates(kit, deps, { run_id: missed.run_id, site: "makemytrip", done: true, items: [flight("2026-12-20")] }, "agent:a");
    await addCandidates(kit, deps, { run_id: missed.run_id, site: "goibibo", done: true, items: [] }, "agent:a");
    expect(told(woken).at(-1)).toBe("Found 5 stays for Munnar, take a look. (Couldn't search Goibibo.)");
  });
});

// The agent runs Flock's search tool with the `search` op's entries, reads the answers itself and sends the options with
// add_candidates (site "search"). Here the agent's reading is candidatesFrom over Parallel's recorded answers.
describe("options from search", () => {
  const HOTELS = recordedHotels as any;   // the tool's whole answer: {ok, data: {options}}
  const FLIGHTS = recordedFlights as any;
  const agent = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const HOTELS_Q = { location: "Munnar", check_in_date: "2026-12-20", check_out_date: "2026-12-24", adults: 2, children_ages: [6, 9], currency: "INR" as const };
  const read = (kind: "hotels" | "flights", data: any, query: any) => candidatesFrom(kind, data, query);

  it("the search op returns the tool inputs, next says to send them with add_candidates, and the run waits for the search", async () => {
    const { hono, kit, run, woken } = await boot(undefined);
    brief(kit, { stay_sites: ["google"] });
    const ops = agentOps(() => hono);
    const started = await ops.search({ kind: "stay" }, agent) as any;
    expect(started).toEqual({ ok: true, run_id: started.run_id, sites: [], next: SEARCH_NEXT, search: [{ tool: "search", kind: "hotels", query: HOTELS_Q }] });
    expect(started.next).toContain("Flock's search tool");
    expect(started.next).toContain('add_candidates {run_id, site: "search", items, done: true}');
    expect(started.next).toContain("offer.site the seller");
    expect(started.next).toContain("only the app's shortlist");
    expect(started.next).not.toContain("add_search_results");
    // Started by the agent: no job is woken to run the calls, and the run waits for the search (no site jobs here).
    expect(woken).toEqual([]);
    expect(run(started.run_id).status).toBe("gathering");
    const items = read("hotels", HOTELS.data, HOTELS_Q);
    const got = await ops.add_candidates({ run_id: started.run_id, site: "search", items, done: true }, agent) as any;
    expect(got).toMatchObject({ ok: true, dropped: 0 });
    expect(got.added + got.merged).toBe(items.length);
    expect(run(started.run_id).status).toBe("done");
    expect(JSON.parse(run(started.run_id).missed_sites)).toEqual([]);
  });

  it("add_candidates takes a search batch: each offer under its seller, marked as a search price, never a site job's answer", async () => {
    const { kit, deps, cands, run } = await boot(undefined);
    brief(kit, { stay_sites: ["booking"] });
    const { run_id } = await begin(kit, deps, "stay", "agent:a") as any;
    const out = await addCandidates(kit, deps, { run_id, site: "search", items: read("hotels", HOTELS.data, HOTELS_Q), done: true }, "agent:a") as any;
    expect(out).toEqual({ ok: true, added: 39, merged: 1, dropped: 0 });
    const offers = cands(run_id).flatMap((r) => JSON.parse(r.offers));
    expect(offers.every((o: any) => o.api === true)).toBe(true);
    expect(new Set(offers.map((o: any) => o.site))).toEqual(new Set(["booking", "airbnb", "agoda", "ktdc", "vrbo", "cloudsvalleymunnar"]));
    // The search said done; Booking's site job is still to come, and its answer is not taken from search's booking prices.
    expect(JSON.parse(run(run_id).pending_sites)).toEqual(["booking"]);
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [] }, "agent:a");
    expect([run(run_id).status, JSON.parse(run(run_id).missed_sites)]).toEqual(["done", ["booking"]]);
  });

  it("a search item without a price or link is dropped on its own; a seller named only in offer.site or the link is found", async () => {
    const { kit, deps, cands } = await boot(undefined);
    brief(kit, { stay_sites: ["booking"] });
    const { run_id } = await begin(kit, deps, "stay", "agent:a") as any;
    const out = await addCandidates(kit, deps, { run_id, site: "search", done: false, items: [
      { kind: "stay", name: "Tea Valley", offer: { site: "Booking.com", price_total: 20000, url: "https://booking.com/tv" } },
      { kind: "stay", name: "Hill Cottage", offer: { price_total: 16000, url: "https://www.airbnb.co.in/rooms/1" } },
      { kind: "stay", name: "No Price Inn", offer: { site: "agoda", url: "https://agoda.com/np" } },
      { kind: "stay", name: "No Link Inn", offer: { site: "agoda", price_total: 9000 } },
    ] as any }, "agent:a");
    expect(out).toEqual({ ok: true, added: 2, merged: 0, dropped: 2 });
    const site = (n: string) => JSON.parse(cands(run_id).find((r) => r.name === n).offers)[0].site;
    expect([site("Tea Valley"), site("Hill Cottage")]).toEqual(["booking", "airbnb"]);
  });

  it("flights out and back come in one search batch; a failed tool sends done with nothing and the run does not wait", async () => {
    const { kit, deps, cands, run } = await boot(undefined);
    brief(kit, { place: "Kochi", from_place: "Bangalore", travel_modes: ["flight"], flight_budget_per_person: 30000, travel_sites: ["makemytrip"] });
    const res = await begin(kit, deps, "travel", "agent:a") as any;
    expect(res.search.map((s: any) => [s.kind, s.query.origins[0]])).toEqual([["flights", "BLR"], ["flights", "COK"]]);
    const items = read("flights", FLIGHTS.data, res.search[0].query);
    expect(items.length).toBeGreaterThan(0);
    await addCandidates(kit, deps, { run_id: res.run_id, site: "search", items, done: false }, "agent:a");
    expect(cands(res.run_id).length).toBeGreaterThan(0);
    expect(JSON.parse(run(res.run_id).pending_sites)).toEqual(["makemytrip", "search"]);
    await addCandidates(kit, deps, { run_id: res.run_id, site: "search", items: [], done: true }, "agent:a");
    expect(JSON.parse(run(res.run_id).pending_sites)).toEqual(["makemytrip"]);
    expect(run(res.run_id).status).toBe("gathering"); // makemytrip's job is still out
  });

  it("once the run has finished, a search batch is refused", async () => {
    const { kit, deps, run } = await boot(undefined);
    brief(kit, { stay_sites: ["booking"] });
    const { run_id } = await begin(kit, deps, "stay", "agent:a") as any;
    await addCandidates(kit, deps, { run_id, site: "search", items: [], done: true }, "agent:a");
    await addCandidates(kit, deps, { run_id, site: "booking", done: true, items: [] }, "agent:a");
    expect(run(run_id).status).toBe("done");
    expect(await addCandidates(kit, deps, { run_id, site: "search", items: [stay("Late", "booking", 9000, "https://b/l")], done: true }, "agent:a"))
      .toEqual({ ok: false, say: "That search has already finished.", status: 409 });
  });

  it("a search started from the page wakes one run-search job with the calls; if it cannot start, the run does not wait", async () => {
    const { kit, deps, woken, run } = await boot(undefined);
    brief(kit, { stay_sites: ["google"] });
    const res = await begin(kit, deps, "stay", "user:o") as any;
    const job = woken.find((w) => w.name === "run-search");
    expect(job?.payload).toEqual({ run_id: res.run_id, search: res.search, next: SEARCH_NEXT, api: `/api/search/${res.run_id}/candidates` });
    expect(run(res.run_id).status).toBe("gathering");
    // The page names no "search" site while it waits.
    expect(shortlistView(kit).stay.run).toMatchObject({ pending_sites: [], status: "gathering" });

    const down = await boot(undefined);
    (down.deps as any).intent = async () => ({ ok: false, reason: "no agent" });
    brief(down.kit, { stay_sites: ["google"] });
    const r2 = await begin(down.kit, down.deps, "stay", "user:o") as any;
    expect(down.run(r2.run_id).status).toBe("done");
  });

  it("the deadline job finishes a run whose search never said done, at its deadline, without calling it a missed site", async () => {
    const { kit, deps, run, setClock } = await boot(undefined);
    brief(kit, { stay_sites: ["google"] });
    const { run_id } = await begin(kit, deps, "stay", "agent:a") as any;
    await finishDueRuns(kit, deps);
    expect(run(run_id).status).toBe("gathering");
    setClock(new Date("2026-11-23T10:31:00Z"));
    await finishDueRuns(kit, deps);
    expect(run(run_id).status).toBe("done");
    expect(JSON.parse(run(run_id).missed_sites)).toEqual([]);
  });

  describe("per route row", () => {
    const routeOf = (kit: any) => {
      const r = setRoute(kit, { start: { place: "Home", date: "2026-11-03" }, stops: [{ place: "Amsterdam", nights: 3 }, { place: "Prague", nights: 2 }], end: { place: "Home", date: "2026-11-12" } }, "agent", "agent:a");
      if (!r.ok) throw new Error((r as any).say);
      const rows = kit.db.select().from(schema.route_rows).all() as any[];
      const ams = rows.find((x) => x.place === "Amsterdam"), prg = rows.find((x) => x.place === "Prague");
      kit.db.update(schema.route_rows).set({ prefs: JSON.stringify({ near: "Dam Square", parking: true }) }).where(eq(schema.route_rows.id, ams.id)).run();
      return { ams, prg };
    };

    it("a stay run for the Amsterdam row uses Amsterdam, 3-6 Nov and the row's parking pref, with the brief's budget", async () => {
      const { kit, deps, woken, run } = await boot();
      brief(kit, { stay_sites: ["booking.com"], near: "the old harbour" });
      const { ams } = routeOf(kit);
      const res = await begin(kit, deps, "stay", "agent:a", ams.id) as any;
      expect(res.ok).toBe(true);
      expect(run(res.run_id).row_id).toBe(ams.id);
      expect(res.search[0].query).toMatchObject({ location: "Amsterdam", check_in_date: "2026-11-03", check_out_date: "2026-11-06" });
      const job = woken.find((w) => w.name === "search-site")!.payload.brief;
      expect(job).toMatchObject({ place: "Amsterdam", start_date: "2026-11-03", end_date: "2026-11-06", near: "Dam Square", parking: true, stay_budget_per_night: 6000, adults: 2 });
    });

    it("two rows can have runs at once; candidates keep their row_id", async () => {
      const { kit, deps, cands, run } = await boot();
      brief(kit, { stay_sites: ["booking.com"] });
      const { ams, prg } = routeOf(kit);
      const a = await begin(kit, deps, "stay", "agent:a", ams.id) as any;
      const p = await begin(kit, deps, "stay", "agent:a", prg.id) as any;
      expect(run(a.run_id).status).toBe("gathering");
      expect(run(p.run_id).status).toBe("gathering");
      await addCandidates(kit, deps, { run_id: a.run_id, site: "search", items: [stay("Canal House", "booking", 30000, "https://b/1")], done: false }, "agent:a");
      await addCandidates(kit, deps, { run_id: p.run_id, site: "search", items: [stay("Canal House", "booking", 20000, "https://b/2")], done: false }, "agent:a");
      expect(cands(a.run_id).map((c) => [c.row_id, c.for_dates])).toEqual([[ams.id, "2026-11-03|3"]]);
      expect(cands(p.run_id).map((c) => [c.row_id, c.for_dates])).toEqual([[prg.id, "2026-11-06|2"]]);
    });

    it("a run for an unknown row is refused", async () => {
      const { kit, deps } = await boot();
      brief(kit, {});
      expect(await begin(kit, deps, "stay", "agent:a", "nope")).toMatchObject({ ok: false });
    });
  });
});
