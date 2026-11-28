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
import { routeRoutes } from "../route/routes";
import { searchRoutes } from "../search/routes";
import { daysRoutes } from "./routes";
import { agentOps } from "../agentOps";
import { activities } from "../search/schema";

const PTS: Record<string, { lat: number; lng: number }> = {
  Budapest: { lat: 47.49, lng: 19.04 }, Prague: { lat: 50.08, lng: 14.43 }, Varkala: { lat: 8.73, lng: 76.71 },
  "Chain Bridge": { lat: 47.498, lng: 19.043 }, "Charles Bridge": { lat: 50.086, lng: 14.411 }, Vienna: { lat: 48.21, lng: 16.37 },
};
const TWO = { start: { place: "Home", date: "2026-10-28" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }], end: { place: "Home", date: "2026-11-03" } };
const ONE = { start: { place: "Bangalore", date: "2026-12-26" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bangalore", date: "2026-12-30" } };

const boot = async (route: unknown = TWO) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-ideas-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const intent = async () => ({ ok: true });
  const geocode = async (q: string) => PTS[q] ?? null;
  searchRoutes(hono, kit, { intent, geocode });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent, geocode });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(await ops.set_route(route as any, ctx)).toMatchObject({ ok: true });
  const view = (await (await send("GET", "/api/route")).json()) as any;
  const stop = (p: string) => view.rows.find((r: any) => r.place === p);
  const span = (p: string) => view.stops[stop(p).id] as { from: string; to: string };
  const act = (name: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === name);
  const days = async (p: string) => (await (await send("GET", `/api/days/${stop(p).id}`)).json()) as any;
  return { kit, ops, ctx, send, stop, span, act, days };
};
const item = (name: string, place?: string) => ({ name, ...(place && { place }), why: "Good for the family", duration_min: 90 });
const inSpan = (day: string, s: { from: string; to: string }) => day >= s.from && day <= s.to;

describe("suggest_activities with no stop_id", () => {
  it("a one-stop trip places every idea in that stop", async () => {
    const t = await boot(ONE);
    const r = (await t.ops.suggest_activities({ items: [item("Varkala Aquarium"), item("Kappil Beach")] }, t.ctx)) as any;
    expect(r).toMatchObject({ added: 2 });
    for (const n of ["Varkala Aquarium", "Kappil Beach"]) {
      expect(t.act(n)).toMatchObject({ stop_id: t.stop("Varkala").id, status: "suggested" });
      expect(inSpan(t.act(n).day, t.span("Varkala"))).toBe(true);
    }
    expect(r.said).toBe("Placed 2 on the days in Varkala.");
  });

  it("spreads ideas over the stop's days (the emptiest day first), not all on one", async () => {
    const t = await boot(ONE);
    await t.ops.suggest_activities({ items: [item("A1"), item("A2"), item("A3"), item("A4")] }, t.ctx);
    const days = new Set(["A1", "A2", "A3", "A4"].map((n) => t.act(n).day));
    expect(days.size).toBeGreaterThanOrEqual(3);
  });

  it("never puts an idea on the arrival or leaving day (it would land before arriving or across check-out)", async () => {
    const t = await boot(ONE);
    const names = ["B1", "B2", "B3", "B4", "B5", "B6"];
    await t.ops.suggest_activities({ items: names.map((n) => item(n)) }, t.ctx);
    const s = t.span("Varkala");
    for (const n of names) { const d = t.act(n).day; if (d) expect(d !== s.from && d !== s.to).toBe(true); }
  });

  it("finds the stop by the idea's place (within 50 km), or by its name; places it in that stop's days", async () => {
    const t = await boot();
    const r = (await t.ops.suggest_activities({ items: [item("Chain Bridge walk", "Chain Bridge"), item("Charles Bridge at dawn", "Charles Bridge"), item("Old Town Square", "Old Town, Prague")] }, t.ctx)) as any;
    expect(r.added).toBe(3);
    expect(t.act("Chain Bridge walk").stop_id).toBe(t.stop("Budapest").id);
    expect(inSpan(t.act("Chain Bridge walk").day, t.span("Budapest"))).toBe(true);
    expect(t.act("Charles Bridge at dawn").stop_id).toBe(t.stop("Prague").id);
    expect(t.act("Old Town Square").stop_id).toBe(t.stop("Prague").id);
    expect(r.said).toBe("Placed 1 on the days in Budapest and 2 in Prague.");
  });

  it("an idea far from every stop (over 50 km) is not placed and goes under 'Ideas not placed yet' on the nearest city", async () => {
    const t = await boot();
    const r = (await t.ops.suggest_activities({ items: [item("Schönbrunn", "Vienna"), item("Chain Bridge walk", "Chain Bridge")] }, t.ctx)) as any;
    expect(t.act("Schönbrunn")).toMatchObject({ stop_id: null, day: null, start: null });
    expect(r.said).toBe("Placed 1 on the days in Budapest; 1 is under 'Ideas not placed yet'.");
    const bud = await t.days("Budapest"), pra = await t.days("Prague");
    expect(bud.ideas.map((i: any) => i.name)).toEqual(["Schönbrunn"]); // Vienna is nearer Budapest
    expect(pra.ideas).toEqual([]);
  });

  it("an idea with no place to go by shows on the first city; sample ideas never show", async () => {
    const t = await boot();
    await t.ops.suggest_activities({ items: [item("Somewhere nice")] }, t.ctx);
    expect((await t.days("Budapest")).ideas.map((i: any) => i.name)).toEqual(["Somewhere nice"]);
  });

  it("the reply never asks the person to approve or reject", async () => {
    const t = await boot(ONE);
    const r = (await t.ops.suggest_activities({ items: [item("Kappil Beach")] }, t.ctx)) as any;
    expect(JSON.stringify(r)).not.toMatch(/approve|reject/i);
  });
});

describe("ideas left unplaced before this fix", () => {
  const unplaced = (t: Awaited<ReturnType<typeof boot>>, name: string, extra: Record<string, unknown> = {}) =>
    t.kit.db.insert(activities).values({ name, why: "x", source: "agent", status: "suggested", updated_by: "agent:a", ...extra } as any).returning().get() as { id: string };

  it("are resolved and placed the next time that stop's days are read, once", async () => {
    const t = await boot(ONE);
    unplaced(t, "Odayam Beach"); unplaced(t, "Sunset Point");
    const v = await t.days("Varkala");
    for (const n of ["Odayam Beach", "Sunset Point"]) {
      expect(t.act(n).stop_id).toBe(t.stop("Varkala").id);
      expect(v.lines.some((l: any) => l.type === "activity" && l.title === n)).toBe(true);
    }
    const at = t.act("Odayam Beach").updated_at;
    await t.days("Varkala");
    expect(t.act("Odayam Beach").updated_at).toBe(at);
  });

  it("never moves what the person placed, and never re-places one the person's move sent back to the list", async () => {
    const t = await boot(ONE);
    const s = t.span("Varkala");
    unplaced(t, "Placed by hand", { day: s.from, start: "18:00", end: "19:00" });
    unplaced(t, "Sent back", { stop_id: t.stop("Varkala").id });
    const v = await t.days("Varkala");
    expect(t.act("Placed by hand")).toMatchObject({ day: s.from, start: "18:00", stop_id: null });
    expect(t.act("Sent back")).toMatchObject({ day: null, start: null });
    expect(v.ideas.map((i: any) => i.name)).toEqual(["Sent back"]);
  });

  it("an idea in the list can be added to a day with the move endpoint", async () => {
    const t = await boot(ONE);
    const a = unplaced(t, "Sent back", { stop_id: t.stop("Varkala").id });
    const s = t.span("Varkala");
    const day = new Date(Date.parse(`${s.from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const r = (await (await t.send("POST", `/api/activities/${a.id}/move`, { day, part: "morning" })).json()) as any;
    expect(r.ok).toBe(true);
    expect(t.act("Sent back").day).toBe(day);
    expect((await t.days("Varkala")).ideas).toEqual([]);
    void eq;
  });
});
