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
  routeRoutes(hono, kit, {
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
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null } as any;
  return { kit, ops, ctx, sent, searches, modelCalls, settled: () => finderOf(kit)!.settled() };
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
