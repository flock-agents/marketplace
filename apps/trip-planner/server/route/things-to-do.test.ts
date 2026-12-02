// Owner, live 35895 (Kerala in December): "Places and days are empty." The suggest-activities job ran from the brief's place
// "Kerala" at 06:34, 30 s before set_route (Varkala, Alleppey): its ideas were Kerala-wide (Munnar, Thekkady, Kochi, Thrissur)
// and matched no stop, so they never reached a day. Now the setup's end also finds things to do near each stop, fitting the
// family (search("places") and the app's model call, as for stays), and lays them over the stop's days as suggestions.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "./routes";
import { mountBriefRoutes } from "../search/routes";
import { setupRoutes } from "../setup/routes";
import { agentOps } from "../agentOps";
import { finderOf } from "./find";
import { daysRoutes } from "../days/routes";

// Where the geocoder puts things (Jatayu Earth's Center is at Chadayamangalam, ~25 km from Varkala; Athirappilly ~91 km from Alleppey).
const PTS: Record<string, { lat: number; lng: number }> = {
  Varkala: { lat: 8.733, lng: 76.716 }, Alleppey: { lat: 9.498, lng: 76.339 },
  "Jatayu rope car": { lat: 8.865, lng: 76.862 }, "Athirappilly Falls": { lat: 10.285, lng: 76.57 },
  // Live run 3: a generic must-do geocoded across the world (a "Beach Visit" street in the US), and one ~330 km off.
  "beach visit": { lat: 40.7, lng: -74.0 }, "temple visit": { lat: 11.7, lng: 78.9 },
};

const places = (body: any) => ({ options: [
  { name: `${body.location} Beach`, address: `${body.location}`, rating: "great", distance_km: 1 },
  { name: `${body.location} Kids Water Park`, address: `${body.location}`, rating: "good", distance_km: 3 },
  { name: `${body.location} Night Club`, address: `${body.location}`, rating: "great", distance_km: 2 },
] });

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "kerala-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-todo-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: any }[] = [];
  const searches: { kind: string; body: any }[] = [];
  const modelCalls: any[] = [];
  const geocode = async (q: string) => PTS[q] ?? null;
  routeRoutes(hono, kit, {
    geocode,
    intent: async (name, payload) => { sent.push({ name, payload }); return { ok: true }; },
    search: async (kind, body: any) => { searches.push({ kind, body }); return { ok: true, data: kind === "places" ? places(body) : { options: [] } }; },
    model: { json: async (req: any) => {
      modelCalls.push(req);
      const opts = JSON.parse(req.user).options as { id: string; name: string }[];
      // The family has a 6-year-old: the night club is never picked.
      const picks = opts.filter((o) => !/Night Club/.test(o.name)).map((o) => ({ id: o.id, why: `Good for a 6-year-old: ${o.name}.`, best_time: /Beach/.test(o.name) ? "sunset" : "morning" }));
      return { ok: true, json: { picks }, model: "fake" };
    } },
  });
  mountBriefRoutes(hono, kit, { placesInCode: true });
  setupRoutes(hono, kit);
  daysRoutes(hono, kit, { intent: async () => ({ ok: true }), geocode });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  return { hono, kit, ops, ctx, sent, searches, modelCalls, settled: () => finderOf(kit)!.settled() };
};

describe("the setup's end finds things to do near each stop, and lays them over the days", () => {
  it("Varkala and Alleppey: each stop's things to do, fitting the family, placed on its days as suggestions", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 3 }, { place: "Alleppey", nights: 2 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2, children_ages: [6] } } as any, t.ctx);
    await t.ops.set_brief({ place: "Kerala", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["resort"], stay_budget_per_night: 15000, flight_budget_per_person: 10000,
      must_haves: ["pool", "kid_friendly"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.searches.filter((s) => s.kind === "places").map((s) => s.body.location)).toEqual(["Varkala", "Alleppey"]);
    const call = t.modelCalls.find((c) => c.purpose === "trip find: things to do")!;
    expect(JSON.parse(call.user).likes.people ?? JSON.parse(call.user).likes.brief).toBeTruthy();
    const acts = t.kit.sqlite.query("SELECT a.name, a.status, a.day, r.place AS stop FROM activities a JOIN route_rows r ON r.id = a.stop_id ORDER BY a.name").all() as any[];
    expect(acts.map((a) => [a.name, a.stop, a.status])).toEqual([
      ["Alleppey Beach", "Alleppey", "suggested"], ["Alleppey Kids Water Park", "Alleppey", "suggested"],
      ["Varkala Beach", "Varkala", "suggested"], ["Varkala Kids Water Park", "Varkala", "suggested"],
    ]);
    expect(acts.every((a) => !!a.day)).toBe(true);
    // No brief-wide (region) suggest job: the app finds them per stop itself.
    expect(t.sent.filter((s) => s.name === "suggest-activities")).toEqual([]);
  });
});

// Live 35871 (Christmas in Varkala): the family's own must-do "Jatayu rope car" was saved, approved, with no day; only the
// app's suggestions were placed. A must-do goes first, on a day of the nearest stop; a far one says the travel time.
describe("the family's must-dos reach a day first", () => {
  const route = (stops: { place: string; nights: number }[], end: string) => ({ start: { place: "Bengaluru", date: "2026-12-25" }, stops, end: { place: "Bengaluru", date: end }, travellers: { adults: 2, children_ages: [6] } });
  const brief = (must_dos: string[]) => ({ place: "Kerala", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["resort"], stay_budget_per_night: 15000, flight_budget_per_person: 10000,
    must_haves: ["pool"], must_dos, stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] });
  const acts = (t: { kit: any }) => t.kit.sqlite.query("SELECT a.name, a.status, a.source, a.day, a.why, r.place AS stop FROM activities a LEFT JOIN route_rows r ON r.id = a.stop_id ORDER BY a.name").all() as any[];

  it("Varkala: Jatayu rope car is on a Varkala day, placed before the app's suggestions", async () => {
    const t = await boot();
    await t.ops.set_route(route([{ place: "Varkala", nights: 3 }], "2026-12-28") as any, t.ctx);
    await t.ops.set_brief(brief(["Jatayu rope car"]), t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    const all = acts(t);
    const jatayu = all.find((a) => a.name === "Jatayu rope car")!;
    expect(jatayu).toMatchObject({ status: "approved", source: "family", stop: "Varkala" });
    expect(jatayu.day).toBeTruthy();
    // Within 50 km: no travel note.
    expect(jatayu.why ?? null).toBeNull();
    // First: it took the stop's emptiest (first) full day, and the suggestions still went on the days.
    expect(jatayu.day).toBe("2026-12-26");
    expect(all.filter((a) => a.status === "suggested").every((a) => !!a.day)).toBe(true);
  });

  it("a must-do far from every stop goes on a day of the nearest one, with the travel time", async () => {
    const t = await boot();
    await t.ops.set_route(route([{ place: "Varkala", nights: 3 }, { place: "Alleppey", nights: 3 }], "2026-12-31") as any, t.ctx);
    await t.ops.set_brief(brief(["Athirappilly Falls"]), t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    const falls = acts(t).find((a) => a.name === "Athirappilly Falls")!;
    expect(falls.stop).toBe("Alleppey");
    expect(falls.day).toBeTruthy();
    expect(falls.why).toBe("About 91 km from Alleppey: allow around 2.5 hours each way by road.");
  });

  it("a must-do saved after the setup reaches a day the next time the days are read", async () => {
    const t = await boot();
    await t.ops.set_route(route([{ place: "Varkala", nights: 3 }], "2026-12-28") as any, t.ctx);
    await t.ops.set_brief(brief([]), t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    await t.ops.set_brief({ must_dos: ["Jatayu rope car"] }, t.ctx);
    expect(acts(t).find((a) => a.name === "Jatayu rope car")!.day ?? null).toBeNull();
    const stop = t.kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'stop'").get() as { id: string };
    const res = await t.hono.request(`/api/days/${stop.id}`);
    expect(res.status).toBe(200);
    expect(acts(t).find((a) => a.name === "Jatayu rope car")).toMatchObject({ stop: "Varkala" });
    expect(acts(t).find((a) => a.name === "Jatayu rope car")!.day).toBeTruthy();
  });
});

// Live run 3 on 35871: the must-do "beach visit" was placed with "About 15432 km from Varkala: allow around 386 hours each way
// by road." A generic must-do is looked up near the stop first; a point more than 300 km from every stop is ignored, and the
// must-do goes to the stop with no travel note.
describe("a must-do's point is only believed near the trip", () => {
  const route = { start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-28" }, travellers: { adults: 2, children_ages: [6] } };
  const brief = (must_dos: string[]) => ({ place: "Kerala", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["resort"], stay_budget_per_night: 15000, flight_budget_per_person: 10000,
    must_haves: ["pool"], must_dos, stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] });
  for (const name of ["beach visit", "temple visit"]) {
    it(`"${name}": placed at Varkala with no travel note, its far point ignored`, async () => {
      const t = await boot();
      await t.ops.set_route(route as any, t.ctx);
      await t.ops.set_brief(brief([name]), t.ctx);
      await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
      await t.settled();
      const a = t.kit.sqlite.query("SELECT a.day, a.why, a.lat, r.place AS stop FROM activities a LEFT JOIN route_rows r ON r.id = a.stop_id WHERE a.name = ?").get(name) as any;
      expect(a.stop).toBe("Varkala");
      expect(a.day).toBeTruthy();
      expect(a.why ?? null).toBeNull();
      expect(a.lat ?? null).toBeNull();
    });
  }
});


// Live run 6: the person said "No activities for now" (musts skipped), yet the setup's end placed six suggestions in Hyderabad.
describe("a skipped musts means no suggestions", () => {
  it("musts skipped: the setup's end suggests no things to do", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 3 }], end: { place: "Bengaluru", date: "2026-12-28" }, travellers: { adults: 2, children_ages: [6] } } as any, t.ctx);
    await t.ops.set_brief({ place: "Kerala", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["resort"], stay_budget_per_night: 15000, flight_budget_per_person: 10000,
      stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, t.ctx);
    await t.ops.status({}, t.ctx);
    await t.ops.setup_skip({ key: "musts" }, t.ctx);
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.searches.filter((s) => s.kind === "places")).toEqual([]);
    expect((t.kit.sqlite.query("SELECT COUNT(*) AS n FROM activities WHERE status = 'suggested'").get() as any).n).toBe(0);
  });
});
