// Batch live 35895 (f): the save that closes the setup answers the facts to tell the family (`setup_closed`): what happens now
// and the trip's dashboard with its link. The agent words them (owner 2026-12-21).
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
import type { News } from "../news";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "europe-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-intro-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const news: News[] = [];
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }), tell: async (...n) => { news.push(...n); },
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
  return { kit, ops, ctx, news, settled: () => finderOf(kit)!.settled() };
};

const LINK = "/a/europe-in-december/?flock_scope=app#/route";

describe("(f) the save that closes the setup hands the agent the facts to tell the family", () => {
  it("what happens now and the dashboard with its link, as facts; the words are the agent's (owner 2026-12-21)", async () => {
    const t = await boot();
    const r = await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx) as any;
    expect(r.setup_closed).toMatchObject({ trip: "Europe in December", everything_booked: false, finding_options: true, dashboard: { holds: "the route, stays and travel options", link: LINK } });
    expect(r.setup_closed.note).toContain("in your own words");
    expect(r.setup_closed.note).toContain("the link exactly as given, with nothing after it");
    expect(r.setup_closed.note).toContain("when none are, no news comes, so promise neither options nor a time");
    expect(r.setup_closed.note).not.toContain("You are woken with them");
    for (const k of ["say", "intro", "instructions"]) expect(r[k]).toBeUndefined();
  });
  it("the options reach the agent as news, with no link; status hands out no closing facts", async () => {
    const t = await boot();
    await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx);
    await t.settled();
    expect(t.news.map((n) => n.kind)).toEqual(["options"]);
    expect(JSON.stringify(t.news)).not.toContain("flock_scope");
    const s = await t.ops.status({}, t.ctx) as any;
    expect(s.done).toBe(true);
    expect(s.setup_closed).toBeUndefined();
  });
  it("a save that does not close the setup carries no closing facts", async () => {
    const t = await boot();
    const r = await t.ops.set_brief({ must_dos: ["Louvre"] }, t.ctx) as any;
    expect(r.setup_closed).toBeUndefined();
  });
  // Live 35871 (Varkala): every row booked, so the closing save starts no search and nothing will come.
  it("a setup that closes with every leg and stay booked promises no options", async () => {
    const t = await boot();
    t.kit.sqlite.run("UPDATE route_rows SET booking_id = 'b-' || id WHERE type IN ('leg', 'stop')");
    // The last item, asked back: their yes closes the setup.
    t.kit.sqlite.run("UPDATE setup_items SET state = 'known' WHERE key = 'where'");
    expect((await t.ops.status({}, t.ctx) as any).done).toBe(false);
    const r = await t.ops.setup_confirm({ keys: ["where"] }, t.ctx) as any;
    expect(r.setup_closed).toMatchObject({ everything_booked: true, finding_options: false, dashboard: { holds: "the route, bookings and things to do", link: LINK } });
    // Nothing will come: the note promises no options either.
    expect(r.setup_closed.note).not.toContain("options");
  });
  it("a leg the family drives counts as nothing to book; one row still to book is still being found", async () => {
    const t = await boot();
    const legs = t.kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY rowid").all() as { id: string }[];
    t.kit.sqlite.run("UPDATE route_rows SET booking_id = 'b-' || id WHERE type = 'stop'");
    t.kit.sqlite.run("UPDATE route_rows SET mode = 'drive' WHERE id = ?", [legs[0].id]);
    const r = await t.ops.setup_confirm({ keys: ["sites"] }, t.ctx) as any;
    expect(r.setup_closed).toMatchObject({ everything_booked: false, finding_options: true });
  });
});
