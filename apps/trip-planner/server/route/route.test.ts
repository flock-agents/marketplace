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
import { agentOps } from "../agentOps";
import type { RouteRow } from "./types";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-route-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  routeRoutes(hono, kit);
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const route = async () => (await (await send("GET", "/api/route")).json()) as { rows: RouteRow[]; stops: Record<string, { from: string; to: string; nights: number }> };
  return { hono, kit, ops, ctx, send, route };
};

const EUROPE = {
  start: { place: "Home", date: "2026-10-28" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 2 }],
  end: { place: "Home", date: "2026-11-02" },
};
const shape = (rows: RouteRow[]) => rows.map((r) => r.type === "leg" ? "leg" : `${r.type}:${r.place}`);

describe("route table and ops", () => {
  it("set_route builds start, legs between places, stops and end in order", async () => {
    const { ops, ctx, route } = await boot();
    const r = await ops.set_route(EUROPE as any, ctx) as any;
    expect(r.ok).toBe(true);
    const { rows, stops } = await route();
    expect(rows.map((x) => x.type)).toEqual(["start", "leg", "stop", "leg", "stop", "leg", "end"]);
    expect(shape(rows)).toEqual(["start:Home", "leg", "stop:Budapest", "leg", "stop:Prague", "leg", "end:Home"]);
    expect(rows.filter((x) => x.type === "leg").every((x) => x.status === "todo")).toBe(true);
    expect(rows.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rows[0].depart_at).toBe("2026-10-28");
    expect(rows[6].arrive_at).toBe("2026-11-02");
    const bud = rows.find((x) => x.place === "Budapest")!;
    expect(stops[bud.id]).toEqual({ from: "2026-10-28", to: "2026-10-31", nights: 3 });
  });
  it("set_route replaces the skeleton it had", async () => {
    const { ops, ctx, route } = await boot();
    await ops.set_route(EUROPE as any, ctx);
    await ops.set_route({ ...EUROPE, stops: [{ place: "Vienna", nights: 4 }] } as any, ctx);
    expect(shape((await route()).rows)).toEqual(["start:Home", "leg", "stop:Vienna", "leg", "end:Home"]);
  });
  it("set_route refuses nights that overrun the trip end, with a say line", async () => {
    const { ops, ctx, send, route } = await boot();
    const before = (await route()).rows; // the sample route
    const r = await ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }] } as any, ctx) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toBe("The nights add up to more than the trip: Budapest 3, Prague 3 is 6, the trip has 5.");
    expect((await route()).rows).toEqual(before);
    const bad = await send("POST", "/api/route", { start: { place: "A", date: "2026-10-28" }, stops: [], end: { place: "A", date: "2026-10-20" } });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).say).toBeString();
  });
  it("change_route add_stop after Prague inserts a stop and splits the leg into two todo legs", async () => {
    const { ops, ctx, route } = await boot();
    await ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 1 }, { place: "Prague", nights: 1 }] } as any, ctx);
    const r = await ops.change_route({ op: "add_stop", place: "Vienna", nights: 2, after: "Prague" }, ctx) as any;
    expect(r.ok).toBe(true);
    const { rows } = await route();
    expect(shape(rows)).toEqual(["start:Home", "leg", "stop:Budapest", "leg", "stop:Prague", "leg", "stop:Vienna", "leg", "end:Home"]);
    expect(rows.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(rows.filter((x) => x.type === "leg").every((x) => x.status === "todo")).toBe(true);
  });
  it("add_stop without 'after' goes last; remove_stop joins its two legs; set_nights changes the nights", async () => {
    const { ops, ctx, route } = await boot();
    await ops.set_route(EUROPE as any, ctx);
    expect(((await ops.change_route({ op: "add_stop", place: "Vienna", nights: 0 }, ctx)) as any).error).toBe("Nights are a whole number, at least 1.");
    expect(((await ops.change_route({ op: "set_nights", stop: "Prague", nights: 1 }, ctx)) as any).ok).toBe(true);
    expect(((await ops.change_route({ op: "add_stop", place: "Vienna", nights: 1 }, ctx)) as any).ok).toBe(true);
    expect(shape((await route()).rows)).toEqual(["start:Home", "leg", "stop:Budapest", "leg", "stop:Prague", "leg", "stop:Vienna", "leg", "end:Home"]);
    expect(((await ops.change_route({ op: "remove_stop", stop: "prague" }, ctx)) as any).ok).toBe(true);
    const { rows } = await route();
    expect(shape(rows)).toEqual(["start:Home", "leg", "stop:Budapest", "leg", "stop:Vienna", "leg", "end:Home"]);
    expect(rows.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const r = await ops.change_route({ op: "set_nights", stop: "Budapest", nights: 5 }, ctx) as any;
    expect(r.error).toBe("The nights add up to more than the trip: Budapest 5, Vienna 1 is 6, the trip has 5.");
    expect(((await ops.change_route({ op: "set_nights", stop: "Atlantis", nights: 1 }, ctx)) as any).error).toContain("Atlantis");
  });
  it("a person's write through the app API adds a change_log row with actor 'person'; an agent op adds 'agent'", async () => {
    const { ops, ctx, send } = await boot();
    await ops.set_route(EUROPE as any, ctx);
    const person = await send("POST", "/api/route/change", { op: "set_nights", stop: "Budapest", nights: 2 });
    expect(person.status).toBe(200);
    await ops.change_route({ op: "set_nights", stop: "Prague", nights: 1 }, ctx);
    const log = (await ops.changes_since({ at: "1970-01-01T00:00:00.000Z" }, ctx) as any).changes as { actor: string; what: any; at: string }[];
    expect(log.map((l) => l.actor)).toEqual(["agent", "person", "agent"]);
    expect(log[1].what).toMatchObject({ op: "set_nights", place: "Budapest", from: 3, to: 2 });
    const later = (await ops.changes_since({ at: log[1].at }, ctx) as any).changes;
    expect(later.map((l: any) => l.actor)).toEqual(["agent"]);
  });
  it("a refused change leaves no log row", async () => {
    const { ops, ctx } = await boot();
    await ops.set_route(EUROPE as any, ctx);
    await ops.change_route({ op: "set_nights", stop: "Nowhere", nights: 1 }, ctx);
    expect(((await ops.changes_since({ at: "1970-01-01T00:00:00.000Z" }, ctx)) as any).changes).toHaveLength(1);
  });
  describe("set_route keeps what is booked", () => {
    const book = (kit: any, row: RouteRow, patch: Record<string, unknown>) =>
      kit.sqlite.prepare(`UPDATE route_rows SET ${Object.keys(patch).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(patch), row.id);
    const withBookings = async () => {
      const t = await boot();
      await t.ops.set_route(EUROPE as any, t.ctx);
      const rows = (await t.route()).rows;
      const [bud, prague] = [rows.find((r) => r.place === "Budapest")!, rows.find((r) => r.place === "Prague")!];
      book(t.kit, bud, { status: "done", booking_id: "bk-stay", chosen_id: "c1" });
      book(t.kit, rows[1], { status: "done", booking_id: "bk-leg", chosen_id: "c2", mode: "fly", depart_at: "2026-10-28T08:00", arrive_at: "2026-10-28T10:00" });
      return { ...t, bud, prague, before: (await t.route()).rows };
    };
    const state = (rows: RouteRow[]) => rows.map((r) => [r.id, r.type, r.place, r.status, r.booking_id, r.chosen_id]);
    it("sending the same route again keeps booking, choice and status on every row", async () => {
      const { ops, ctx, route, before } = await withBookings();
      expect(((await ops.set_route(EUROPE as any, ctx)) as any).ok).toBe(true);
      expect(state((await route()).rows)).toEqual(state(before));
    });
    it("adding a stop after a booked one keeps the booked rows' state", async () => {
      const { ops, ctx, route, bud, before } = await withBookings();
      const r = await ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 3 }, { place: "Vienna", nights: 1 }, { place: "Prague", nights: 1 }] } as any, ctx) as any;
      expect(r.ok).toBe(true);
      const { rows } = await route();
      expect(shape(rows)).toEqual(["start:Home", "leg", "stop:Budapest", "leg", "stop:Vienna", "leg", "stop:Prague", "leg", "end:Home"]);
      expect(rows.map((x) => x.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
      expect(state(rows.filter((x) => x.id === bud.id || x.id === before[1].id))).toEqual(state([before[1], before[2]]));
      // Prague kept its row, but its nights changed (2 to 1): unbooked, so it stays as it was.
      expect(rows.find((x) => x.place === "Prague")!.nights).toBe(1);
    });
    it("a booked stay whose nights change goes to clash", async () => {
      const { ops, ctx, route, bud } = await withBookings();
      await ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 2 }, { place: "Prague", nights: 2 }] } as any, ctx);
      const x = (await route()).rows.find((r) => r.id === bud.id)!;
      expect(x).toMatchObject({ status: "clash", booking_id: "bk-stay", nights: 2 });
    });
    it("dropping a booked row is refused with a say and nothing changes", async () => {
      const { ops, ctx, route, before, kit } = await withBookings();
      const logs = () => (kit.sqlite.query("SELECT count(*) AS n FROM change_log").get() as any).n;
      const n = logs();
      const r = await ops.set_route({ ...EUROPE, stops: [{ place: "Prague", nights: 2 }] } as any, ctx) as any;
      expect(r.code).toBe("APP_REFUSED");
      expect(r.error).toBe("Budapest stay is booked; ask the person before removing it.");
      expect(await route()).toMatchObject({ rows: before });
      expect(logs()).toBe(n);
    });
  });
  describe("set_route with a repeated place", () => {
    const PARIS = { start: { place: "Home", date: "2026-10-28" }, stops: [{ place: "Paris", nights: 2 }, { place: "Rome", nights: 2 }, { place: "Paris", nights: 2 }], end: { place: "Home", date: "2026-11-10" } };
    const setup = async () => {
      const t = await boot();
      await t.ops.set_route(PARIS as any, t.ctx);
      const rows = (await t.route()).rows;
      const stay = (r: RouteRow, id: string) => t.kit.sqlite.prepare("UPDATE route_rows SET status = 'done', booking_id = ? WHERE id = ?").run(id, r.id);
      const parises = rows.filter((r) => r.place === "Paris");
      stay(parises[0], "bk-first");
      return { ...t, parises };
    };
    const parisState = async (route: () => Promise<{ rows: RouteRow[] }>) => (await route()).rows.filter((r) => r.place === "Paris").map((r) => [r.status, r.booking_id]);
    it("removing the last Paris keeps the first one's booking", async () => {
      const { ops, ctx, route } = await setup();
      expect(((await ops.set_route({ ...PARIS, stops: PARIS.stops.slice(0, 2) } as any, ctx)) as any).ok).toBe(true);
      expect(await parisState(route)).toEqual([["done", "bk-first"]]);
    });
    it("removing the first (booked) Paris is refused and nothing changes", async () => {
      const { ops, ctx, route } = await setup();
      const before = (await route()).rows;
      const r = await ops.set_route({ ...PARIS, stops: PARIS.stops.slice(1) } as any, ctx) as any;
      expect(r.error).toBe("Paris stay is booked; ask the person before removing it.");
      expect((await route()).rows).toEqual(before);
    });
    it("a stop between them keeps both Paris rows' own state", async () => {
      const { ops, ctx, route } = await setup();
      const r = await ops.set_route({ ...PARIS, stops: [PARIS.stops[0], { place: "Lyon", nights: 1 }, PARIS.stops[1], PARIS.stops[2]] } as any, ctx) as any;
      expect(r.ok).toBe(true);
      // A stay no longer waits on its legs (task 18): the second Paris reads todo.
      expect(await parisState(route)).toEqual([["done", "bk-first"], ["todo", null]]);
    });
  });
  describe("set_route travellers", () => {
    const brief = (kit: any) => kit.db.select().from(schema.brief).get() as any;
    it("writes the travellers to the brief in the same call", async () => {
      const { ops, ctx, kit } = await boot();
      const r = await ops.set_route({ ...EUROPE, travellers: { adults: 2, children_ages: [6] } } as any, ctx) as any;
      expect(r.ok).toBe(true);
      expect(brief(kit)).toMatchObject({ adults: 2, children_ages: "[6]" });
    });
    it("leaves the brief as it was when travellers are not sent", async () => {
      const { ops, ctx, kit } = await boot();
      await ops.set_route({ ...EUROPE, travellers: { adults: 3 } } as any, ctx);
      await ops.set_route(EUROPE as any, ctx);
      expect(brief(kit).adults).toBe(3);
    });
    it("a refused route writes no travellers either", async () => {
      const { ops, ctx, kit } = await boot();
      const before = brief(kit)?.adults ?? null;
      const r = await ops.set_route({ ...EUROPE, stops: [{ place: "A", nights: 9 }], travellers: { adults: 4 } } as any, ctx) as any;
      expect(r.code).toBe("APP_REFUSED");
      expect(brief(kit)?.adults ?? null).toBe(before);
    });
  });
  it("set_route keeps an https photo on a stop and drops any other; a later set_route without one keeps it", async () => {
    const { ops, ctx, route } = await boot();
    await ops.set_route({ ...EUROPE, stops: [{ place: "Budapest", nights: 3, photo: "https://img.example/b.jpg" }, { place: "Prague", nights: 2, photo: "http://img.example/p.jpg" }] } as any, ctx);
    const photos = async () => (await route()).rows.filter((r) => r.type === "stop").map((r) => (r as any).photo);
    expect(await photos()).toEqual(["https://img.example/b.jpg", null]);
    await ops.set_route(EUROPE as any, ctx);
    expect(await photos()).toEqual(["https://img.example/b.jpg", null]);
  });
});
