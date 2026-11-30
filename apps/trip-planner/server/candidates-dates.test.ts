// Task 4b let Butler fill a route row itself with add_candidates; rev 3 (2026-11-29) removed that: a row's options come only
// from its find (route/find.ts). row_dates stays a read: each unbooked row's dates.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { routeRoutes } from "./route/routes";
import { agentOps } from "./agentOps";
import type { RouteRow } from "./route/types";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-cand-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "butler", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  await ops.set_route({ start: { place: "Bengaluru", date: "2027-01-15" }, stops: [{ place: "Coorg", nights: 3 }], end: { place: "Bengaluru", date: "2027-01-18" } }, ctx);
  const route = async () => (await (await hono.request("/api/route")).json()) as { rows: RouteRow[]; options: Record<string, { id: string; stale: boolean }[]> };
  const rows = (await route()).rows;
  return { kit, ops, ctx, route, legOut: rows[1], stay: rows[2], legBack: rows[3] };
};

const train = (dep: string, arr: string) => ({ kind: "train", name: "Mysuru Express",
  offer: { url: `https://www.irctc.co.in/${dep}`, price_total: 900, site: "irctc" },
  trip: { number: "16021", carrier: "IR", from: "SBC", to: "MYS", depart_at: dep, arrive_at: arr, stops: 0, duration_min: 270 } });
const stay = { kind: "stay", name: "Coffee Estate Homestay", offer: { url: "https://www.airbnb.com/rooms/1", price_total: 15600, site: "airbnb" } };

describe("add_candidates from Butler, with no Find job (rev 3: removed)", () => {
  it("refused for the row's own dates and for others alike: a row's options come from its find; nothing saved", async () => {
    const t = await boot();
    for (const [row, for_dates, item] of [[t.legOut.id, "2027-01-15", train("2027-01-15T06:00", "2027-01-15T10:30")], [t.stay.id, "2027-01-15|3", stay], [t.stay.id, "2027-01-14|2", stay]] as const) {
      const r = await t.ops.add_candidates({ row_id: row, for_dates, items: [item] }, t.ctx) as any;
      expect(r.code).toBe("APP_REFUSED");
      expect(r.error).toContain("call find");
    }
    const { rows, options } = await t.route();
    expect(rows.find((x) => x.id === t.legOut.id)!.status).toBe("todo");
    expect(options[t.legOut.id] ?? []).toEqual([]);
    expect(options[t.stay.id] ?? []).toEqual([]);
  });
});

describe("row_dates", () => {
  it("lists the leg out, the stay and the leg back with their dates, and leaves out a booked row", async () => {
    const t = await boot();
    const all = await t.ops.row_dates({}, t.ctx) as any;
    expect(all.rows).toEqual([
      { row_id: t.legOut.id, kind: "leg", from: "Bengaluru", to: "Coorg", date: "2027-01-15", for_dates: "2027-01-15" },
      { row_id: t.stay.id, kind: "stay", place: "Coorg", check_in: "2027-01-15", check_out: "2027-01-18", for_dates: "2027-01-15|3" },
      { row_id: t.legBack.id, kind: "leg", from: "Coorg", to: "Bengaluru", date: "2027-01-18", for_dates: "2027-01-18" },
    ]);
    t.kit.sqlite.prepare("UPDATE route_rows SET booking_id = 'b1', status = 'done' WHERE id = ?").run(t.stay.id);
    expect(((await t.ops.row_dates({}, t.ctx)) as any).rows.map((r: any) => r.row_id)).toEqual([t.legOut.id, t.legBack.id]);
    expect(((await t.ops.row_dates({ row_id: t.legBack.id }, t.ctx)) as any).rows.map((r: any) => r.row_id)).toEqual([t.legBack.id]);
  });
});
