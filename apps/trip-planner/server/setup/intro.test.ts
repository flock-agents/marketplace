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
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-14" }, travellers: { adults: 2 } } as any, ctx);
  await ops.set_brief({ place: "Europe", from_place: "Bengaluru", travel_modes: ["flight"], stay_kinds: ["hotel"], stay_budget_per_night: 5000, flight_budget_per_person: 9000,
    must_haves: ["pool"], stay_sites: ["Booking.com"], travel_sites: ["MakeMyTrip"], known: ["stay_sites", "travel_sites"] }, ctx);
  await ops.set_trip_name({ name: "Europe in December", auto: true }, ctx);
  return { kit, ops, ctx, said, settled: () => finderOf(kit)!.settled() };
};

// The link ends the line, with no full stop after it (WhatsApp folds a trailing "." into the link).
const INTRO = "This is your Europe in December dashboard: the route, stays and travel options in one place. The options will be on it in a minute. Here it is: /a/europe-in-december/?flock_scope=app#/route";

describe("(f) the setup ends the Meal Planner way", () => {
  it("the closing save answers say and the intro, with how to send them: in the group or a DM alike (Flock 7a15ad144), once", async () => {
    const t = await boot();
    const r = await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx) as any;
    expect(r.say).toBe("Give me a minute, I'm putting your trip together.");
    expect(r.intro).toBe(INTRO);
    expect(r.instructions).toBe("Send say now, then intro right after it, word for word, in the family group or a person's own chat alike. Send intro once. The app posts the trip's options into the chat itself when they are ready.");
  });
  it("the options message still comes by itself, with no link; status never hands out an intro", async () => {
    const t = await boot();
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.said).toHaveLength(1);
    expect(t.said[0]).toStartWith("Options are on the trip now.");
    expect(t.said[0]).not.toContain("flock_scope");
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.done).toBe(true);
    expect(s.intro).toBeUndefined();
  });
  it("a save that does not close the setup carries neither", async () => {
    const t = await boot();
    const r = await t.ops.set_brief({ must_dos: ["Louvre"] }, t.ctx) as any;
    expect(r.say ?? null).toBeNull();
    expect(r.intro).toBeUndefined();
  });
  // Live 35871 (Varkala): every row booked, so the closing save starts no search and nothing will come.
  it("a setup that closes with every leg and stay booked promises no options", async () => {
    const t = await boot();
    t.kit.sqlite.run("UPDATE route_rows SET booking_id = 'b-' || id WHERE type IN ('leg', 'stop')");
    // The last item, asked back: their yes closes the setup.
    t.kit.sqlite.run("UPDATE setup_items SET state = 'known' WHERE key = 'where'");
    expect((await t.ops.status({}, t.ctx) as any).done).toBe(false);
    const r = await t.ops.setup_confirm({ keys: ["where"] }, t.ctx) as any;
    expect(r.say).toBe("Your trip's all booked, I've put it together.");
    expect(r.intro).toBe("This is your Europe in December dashboard: the route, bookings and things to do in one place. Here it is: /a/europe-in-december/?flock_scope=app#/route");
    // Nothing will be posted: the instruction promises no options either.
    expect(r.instructions).toBe("Send say now, then intro right after it, word for word, in the family group or a person's own chat alike. Send intro once.");
  });
  it("a leg the family drives counts as nothing to book; one row still to book keeps the options wording", async () => {
    const t = await boot();
    const legs = t.kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY rowid").all() as { id: string }[];
    t.kit.sqlite.run("UPDATE route_rows SET booking_id = 'b-' || id WHERE type = 'stop'");
    t.kit.sqlite.run("UPDATE route_rows SET mode = 'drive' WHERE id = ?", [legs[0].id]);
    const r = await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx) as any;
    expect(r.say).toBe("Give me a minute, I'm putting your trip together.");
    expect(r.intro).toBe(INTRO);
    expect(r.instructions).toContain("The app posts the trip's options into the chat itself when they are ready.");
  });
});
