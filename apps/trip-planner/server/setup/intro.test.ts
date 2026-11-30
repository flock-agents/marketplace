// Batch live 35895 (f), the Meal Planner way on today's Flock: the save that closes the setup answers `say` ("Give me a
// minute, I'm putting your trip together.") with how to send it; once the options message is out (the app's own line, d),
// the done status carries `intro` once, with its link: Butler sends it only in a person's own chat, never in the group.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { routeRoutes } from "../route/routes";
import { mountBriefRoutes } from "../search/routes";
import { setupRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { finderOf } from "../route/find";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "europe-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-intro-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const said: string[] = [];
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }), say: async (text) => { said.push(text); return { ok: true, delivered: "now" }; },
    search: async (kind, body: any) => ({ ok: true, data: kind === "hotels"
      ? { options: [{ name: `Sea View ${body.location}`, rating_tier: "great", property_type: "hotel", offers: [{ seller: "Booking.com", total_price: 9000, url: "https://booking.example/s" }] }] }
      : { options: [{ price: 7000, url: "https://air.example/b", outbound: { from: body.origins[0], to: body.destinations[0], depart_at: `${body.departure_date}T06:00`, arrive_at: `${body.departure_date}T07:15`, duration_min: 75, stops: 0, segments: [{ flight_number: "6E 101", airline: "IndiGo" }] } }] } }) });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit, { basePath: "/a/europe-in-december" });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-14" }, travellers: { adults: 2 } } as any, ctx);
  await ops.set_brief({ place: "Europe", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 5000, flight_budget_per_person: 9000,
    must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, ctx);
  await ops.set_trip_name({ name: "Europe in December", auto: true }, ctx);
  return { kit, ops, ctx, said, settled: () => finderOf(kit)!.settled() };
};

const INTRO = "This is your Europe in December dashboard: the route, stays and travel options in one place. Here it is: /a/europe-in-december/?flock_scope=app#/route";

describe("(f) the setup ends the Meal Planner way", () => {
  it("the closing save answers say, with how to send it and the intro to come", async () => {
    const t = await boot();
    const r = await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx) as any;
    expect(r.say).toBe("Give me a minute, I'm putting your trip together.");
    expect(r.instructions).toContain("Send say now, word for word");
    expect(r.instructions).toContain("only in a person's own chat, never in the family group");
    expect(r.intro).toBeUndefined();
  });
  it("once the options message is out, the done status carries intro once, with the dashboard's link", async () => {
    const t = await boot();
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.said).toHaveLength(1);
    expect(t.said[0]).toStartWith("Options are on the trip now.");
    expect(t.said[0]).not.toContain("flock_scope");
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.done).toBe(true);
    expect(s.intro).toBe(INTRO);
    expect(s.instructions).toContain("Send intro once, word for word, only in a person's own chat (a DM), never in the family group");
    expect(((await t.ops.status({}, t.ctx)) as any).intro).toBeUndefined();
  });
  it("before the options message is out, the done status has no intro yet", async () => {
    const t = await boot();
    t.kit.sqlite.run("UPDATE route_rows SET status = 'searching' WHERE type = 'leg'");
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.intro).toBeUndefined();
  });
});
