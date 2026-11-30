// Batch live 35895 (c): "coastal Kerala instead" corrects this trip's destination: the same copy switches (no second app).
// "Also look at Kerala" is a second plan, Butler's own (a new copy). The app's part: set_brief { replace: true } switches the
// place on a copy with no bookings, keeping who, from, budgets, likes and sites; the old place's options and things to do go.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "../db/schema";
import { seed } from "../db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import { mountRoutes } from "../routes";
import { routeRoutes } from "../route/routes";
import { mountBriefRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { answeringFinds } from "../route/test-find";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "europe-in-december", dataDir: mkdtempSync(join(tmpdir(), "trip-switch-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  routeRoutes(hono, kit, { intent: async () => ({ ok: true }) });
  mountBriefRoutes(hono, kit);
  const ops = answeringFinds(kit, agentOps(() => hono));
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2026-12-10" }, stops: [{ place: "Paris", nights: 4 }, { place: "Rome", nights: 5 }], end: { place: "Bengaluru", date: "2026-12-20" }, travellers: { adults: 2, children_ages: [6] } } as any, ctx);
  await ops.set_brief({ place: "Europe", start_date: "2026-12-10", end_date: "2026-12-20", from_place: "Bengaluru", travel_modes: ["flight"], stay_budget_per_night: 15000, must_dos: ["Louvre"] }, ctx);
  await ops.set_trip_name({ name: "Europe in December", auto: true }, ctx);
  const leg = (kit.sqlite.query("SELECT id FROM route_rows WHERE type = 'leg' ORDER BY seq").get() as { id: string }).id;
  await ops.add_candidates({ row_id: leg, for_dates: "2026-12-10", items: [{ kind: "flight", name: "AF 1", offer: { url: "https://af.example", price_total: 90000, site: "airfrance" },
    trip: { number: "AF1", carrier: "AF", from: "BLR", to: "CDG", depart_at: "2026-12-10T02:00", arrive_at: "2026-12-10T09:00", stops: 0, duration_min: 600 } }] }, ctx);
  const brief = () => kit.sqlite.query("SELECT place, adults, from_place, stay_budget_per_night, travel_modes FROM brief").get() as any;
  return { kit, ops, ctx, brief };
};

describe("(c) a destination change switches this trip", () => {
  it("\"Kerala instead\": set_brief without replace is refused as another trip; with replace the same copy switches", async () => {
    const t = await boot();
    const r = await t.ops.set_brief({ place: "Kerala" }, t.ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toContain("replace: true");
    const s = await t.ops.set_brief({ place: "Kerala", start_date: "2026-12-24", end_date: "2026-12-31", replace: true }, t.ctx) as any;
    expect(s.ok).toBe(true);
    expect(t.brief()).toEqual({ place: "Kerala", adults: 2, from_place: "Bengaluru", stay_budget_per_night: 15000, travel_modes: '["flight"]' });
    // The old place's options and things to do go; the name made from the place and month follows.
    expect(t.kit.sqlite.query("SELECT count(*) AS n FROM candidates").get()).toEqual({ n: 0 });
    expect(t.kit.sqlite.query("SELECT count(*) AS n FROM activities WHERE name = 'Louvre'").get()).toEqual({ n: 0 });
    expect(t.kit.settings.get("trip_name")).toBe("Kerala in December");
  });
  it("a trip with bookings is never switched: the line says to ask whether it is a second plan", async () => {
    const t = await boot();
    await t.ops.add_booking({ kind: "flight", provider: "Air France", ref: "AFX123", travellers: ["Shiva"], source: "chat",
      legs: [{ number: "AF 1", from: "BLR", to: "CDG", depart_at: "2026-12-10T02:00", arrive_at: "2026-12-10T09:00" }] }, t.ctx);
    const r = await t.ops.set_brief({ place: "Kerala", replace: true }, t.ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toContain("has bookings");
    expect(t.brief().place).toBe("Europe");
  });
});
