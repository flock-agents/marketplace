import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { searchRoutes } from "./routes";
import { agentOps } from "../agentOps";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-brief-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  searchRoutes(hono, kit, {});
  const post = (body: unknown) => hono.request("/api/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const get = async () => (await hono.request("/api/brief")).json() as Promise<any>;
  return { hono, kit, post, get };
};

const MUNNAR = { place: "Munnar", start_date: "2026-12-20", end_date: "2026-12-24", adults: 2, children_ages: [6, 9], stay_budget_per_night: 6000, stay_sites: ["booking.com"] };

describe("trip brief", () => {
  it("saves a brief and reads it back", async () => {
    const { post, get } = await boot();
    const res = await (await post(MUNNAR)).json() as any;
    expect(res).toMatchObject({ ok: true, said: "Saved: Munnar, 20 Dec–24 Dec, 2 adults, 2 children." });
    const b = (await get()).brief;
    expect(b).toMatchObject({ place: "Munnar", adults: 2, children_ages: [6, 9], stay_sites: ["booking"], stay_budget_per_night: 6000 });
  });
  it("only sent fields change", async () => {
    const { post, get } = await boot();
    await post(MUNNAR);
    await post({ stay_budget_per_night: 8000, children_ages: null });
    const b = (await get()).brief;
    expect(b).toMatchObject({ place: "Munnar", adults: 2, stay_budget_per_night: 8000, children_ages: null });
  });
  it("missing names what a stay search needs", async () => {
    const { post, get } = await boot();
    expect((await get()).missing.stay).toEqual(["place", "start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"]);
    const res = await (await post({ place: "Goa" })).json() as any;
    expect(res.missing).toEqual(["start_date", "end_date", "adults", "stay_budget_per_night", "stay_sites"]);
    await post(MUNNAR);
    expect((await get()).missing.travel).toEqual(["from_place", "travel_modes", "flight_budget_per_person", "travel_sites"]);
  });
  it("refuses an end before the start", async () => {
    const { post } = await boot();
    const r = await post({ ...MUNNAR, end_date: "2026-12-10" });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ ok: false, say: "The trip can't end before it starts." });
  });
  it("6b: refuses a start a year gone (the wrong year), naming the year it falls next", async () => {
    // Task 6b sim (s3 round 2): "15 to 18 January" said on 30 Nov 2026 was saved as 2026-01-15 – 2026-01-18.
    const t = await boot();
    const ago = new Date(Date.now() - 320 * 86_400_000), iso = (d: Date) => d.toISOString().slice(0, 10);
    const later = new Date(ago.getTime() + 3 * 86_400_000);
    const r = await (await t.post({ place: "Coorg", start_date: iso(ago), end_date: iso(later) })).json() as any;
    expect(r.ok).toBe(false);
    const next = String(ago.getUTCFullYear() + 1);
    expect(r.say).toContain("has passed");
    expect(r.say).toContain(next);
    expect((await t.get()).brief?.start_date ?? null).toBeNull();
  });

  it("refuses bad input", async () => {
    const { post } = await boot();
    const r = await (await post({ adults: 0 })).json() as any;
    expect(r.ok).toBe(false);
    expect(typeof r.say).toBe("string");
  });
  it("must-dos become approved family activities, once", async () => {
    const { post, hono } = await boot();
    await post({ must_dos: ["Spice walk", "Boating"] });
    await post({ must_dos: ["spice walk", "Trek"] });
    const rows = (((await (await hono.request("/api/_data/activities?limit=100")).json()) as any).rows as any[]).filter((r) => !r._sample);
    expect(rows.map((r) => r.name).sort()).toEqual(["Boating", "Spice walk", "Trek"]);
    expect(rows.every((r) => r.source === "family" && r.status === "approved")).toBe(true);
  });
  it("brief is not writable through _data", async () => {
    const { hono } = await boot();
    const r = await hono.request("/api/_data/brief", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ place: "x" }) });
    expect(r.status).toBe(404);
  });
  it("set_brief operation writes as the agent", async () => {
    const { hono, kit } = await boot();
    const out = await agentOps(() => hono).set_brief(MUNNAR, { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any) as any;
    expect(out.ok).toBe(true);
    expect((kit.db.select().from(schema.brief).all() as any[])[0].updated_by).toBe("agent:trip-agent");
  });
});

describe("one copy per trip", () => {
  const book = (kit: any) => kit.db.insert(schema.bookings).values({ kind: "stay", provider: "Tea Valley", ref: "TV1", key: "tea valley:TV1", updated_by: "agent:a" }).run();
  const option = (kit: any) => kit.db.insert(schema.candidates).values({ kind: "stay", name: "Misty Hills", run_id: "r1", updated_by: "agent:a" }).run();
  const stop = (kit: any) => kit.db.insert(schema.stops).values({ day: "2026-12-20", kind: "stay", title: "Tea Valley Resort", updated_by: "agent:a" }).run();
  const OTHER = "This Trip Planner is for Munnar, 20 Dec–24 Dec and already has bookings. Varkala is another trip: make it its own Trip Planner with member_choose_help { app: \"trip-planner\", new_copy: true, name }, named for that trip the way a person would (such as \"Varkala trip\", never \"Trip Planner\"), and save the brief there.";

  it("a copy with bookings refuses another place, and keeps its brief", async () => {
    const { post, get, kit } = await boot();
    await post(MUNNAR);
    book(kit);
    const r = await post({ place: "Varkala", start_date: "2027-01-10", end_date: "2027-01-14" });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ ok: false, code: "OTHER_TRIP", say: OTHER });
    expect((await get()).brief).toMatchObject({ place: "Munnar", start_date: "2026-12-20", children_ages: [6, 9] });
  });
  it("real stops or search options count too; the sample trip does not", async () => {
    const a = await boot();
    await a.post(MUNNAR);
    stop(a.kit);
    expect(await (await a.post({ place: "Goa" })).json()).toMatchObject({ ok: false, code: "OTHER_TRIP", say: expect.stringContaining("already has stops on its itinerary. If the family switched this trip to Goa (\"Goa instead\"), send set_brief again with replace: true") });
    const b = await boot();
    await b.post(MUNNAR);
    option(b.kit);
    expect(await (await b.post({ place: "Goa" })).json()).toMatchObject({ ok: false, code: "OTHER_TRIP", say: expect.stringContaining("already has options from a search") });
    // A fresh copy holds only the seeded sample stops: a new place is taken.
    const c = await boot();
    await c.post(MUNNAR);
    expect((await c.post({ place: "Goa" })).status).toBe(200);
  });
  it("the same place in other words, and dates moved a little or overlapping, are the same trip", async () => {
    const { post, get, kit } = await boot();
    await post(MUNNAR);
    book(kit);
    expect((await post({ place: "Munnar, Kerala" })).status).toBe(200);
    // Shorter, overlapping the saved range.
    expect((await post({ end_date: "2026-12-21" })).status).toBe(200);
    // The start moved by 3 days, no overlap: still this trip.
    expect((await post({ start_date: "2026-12-23", end_date: "2026-12-25" })).status).toBe(200);
    // Eleven days on with no overlap is another trip.
    expect((await post({ start_date: "2027-01-03", end_date: "2027-01-06", place: "Munnar" })).status).toBe(409);
    // Overlapping the saved range is this trip, however far the end moves.
    expect((await post({ start_date: "2026-12-24", end_date: "2027-01-03" })).status).toBe(200);
    expect((await get()).brief).toMatchObject({ place: "Munnar, Kerala", start_date: "2026-12-24", end_date: "2027-01-03", children_ages: [6, 9] });
  });
  it("dates far from the saved ones are refused on a copy with bookings", async () => {
    const { post, kit } = await boot();
    await post(MUNNAR);
    book(kit);
    const r = await post({ start_date: "2027-03-01", end_date: "2027-03-05" });
    expect(r.status).toBe(409);
    expect((await r.json() as any).say).toBe("This Trip Planner is for Munnar, 20 Dec–24 Dec and already has bookings. 1 Mar–5 Mar is another trip: make it its own Trip Planner with member_choose_help { app: \"trip-planner\", new_copy: true, name }, named for that trip the way a person would (such as \"1 Mar–5 Mar trip\", never \"Trip Planner\"), and save the brief there.");
  });
  it("a new place on an empty copy starts a fresh brief: unsent fields and things to do are cleared, and named", async () => {
    const { post, get, hono } = await boot();
    await post({ ...MUNNAR, stay_sites: ["booking.com"], must_dos: ["Tea museum walk"] });
    const res = await (await post({ place: "Varkala", start_date: "2027-01-10", end_date: "2027-01-14", adults: 2 })).json() as any;
    expect(res).toMatchObject({ ok: true, said: "Saved: Varkala, 10 Jan–14 Jan, 2 adults." });
    expect(res.cleared).toEqual(["children's ages", "stay budget", "stay booking sites", "must-dos", "things to do"]);
    expect((await get()).brief).toMatchObject({ place: "Varkala", adults: 2, children_ages: null, stay_sites: null, stay_budget_per_night: null, must_dos: null });
    expect(res.missing).toEqual(["stay_budget_per_night", "stay_sites"]);
    const acts = ((await (await hono.request("/api/_data/activities?limit=100")).json()) as any).rows as any[];
    expect(acts).toEqual([]);
  });
  it("the first place keeps what was saved before it; the same place again clears nothing", async () => {
    const { post, get } = await boot();
    await post({ adults: 3, children_ages: [8] });
    const first = await (await post({ place: "Varkala" })).json() as any;
    expect(first.cleared).toBeUndefined();
    const again = await (await post({ place: "varkala" })).json() as any;
    expect(again.cleared).toBeUndefined();
    expect((await get()).brief).toMatchObject({ place: "varkala", adults: 3, children_ages: [8] });
  });
  it("the set_brief operation passes the refusal on as its error, with the app's code", async () => {
    const { hono, kit, post } = await boot();
    await post(MUNNAR);
    book(kit);
    const out = await agentOps(() => hono).set_brief({ place: "Varkala", start_date: "2027-01-10", end_date: "2027-01-14" }, { platform: {} as any, agentId: "a", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any) as any;
    expect(out).toMatchObject({ error: OTHER, code: "APP_REFUSED", status: 409, detail: { code: "OTHER_TRIP" } });
  });
});

describe("booking sites in the brief", () => {
  it("named sites are stored as the known site, once; an unknown site as given", async () => {
    const { post, get } = await boot();
    await post({ stay_sites: ["HDFC SmartBuy", "smartbuy", "Booking.com", "https://www.agoda.com/", "Kerala Homestays"], travel_sites: ["Make My Trip", "IRCTC", "confirm tkt"] });
    const b = (await get()).brief;
    expect(b.stay_sites).toEqual(["smartbuy", "booking", "agoda", "Kerala Homestays"]);
    expect(b.travel_sites).toEqual(["makemytrip", "irctc", "confirmtkt"]);
  });
});
