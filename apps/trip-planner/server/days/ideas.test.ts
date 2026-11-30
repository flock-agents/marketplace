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
import { resolveStop } from "./ideas";

const PTS: Record<string, { lat: number; lng: number }> = {
  Budapest: { lat: 47.49, lng: 19.04 }, Prague: { lat: 50.08, lng: 14.43 }, Varkala: { lat: 8.73, lng: 76.71 },
  "Chain Bridge": { lat: 47.498, lng: 19.043 }, "Charles Bridge": { lat: 50.086, lng: 14.411 }, Vienna: { lat: 48.21, lng: 16.37 },
};
const TWO = { start: { place: "Home", date: "2026-10-28" }, stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }], end: { place: "Home", date: "2026-11-03" } };
const ONE = { start: { place: "Bangalore", date: "2026-12-26" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bangalore", date: "2026-12-30" } };

const boot = async (route: unknown = TWO) => {
  /** While set, the geocoder answers only when it resolves (a first, uncached network lookup). */
  const slow: { gate: Promise<void> | null } = { gate: null };
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-ideas-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const intent = async () => ({ ok: true });
  const geocode = async (q: string) => { if (slow.gate) await slow.gate; return PTS[q] ?? null; };
  searchRoutes(hono, kit, { intent, geocode });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent, geocode });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(await ops.set_route(route as any, ctx)).toMatchObject({ ok: true });
  const view = (await (await send("GET", "/api/route")).json()) as any;
  const stop = (p: string) => view.rows.find((r: any) => r.place === p);
  const span = (p: string) => view.stops[stop(p).id] as { from: string; to: string };
  const act = (name: string) => (kit.db.select().from(activities).all() as any[]).find((a) => a.name === name);
  const days = async (p: string) => (await (await send("GET", `/api/days/${stop(p).id}`)).json()) as any;
  return { kit, ops, ctx, send, stop, span, act, days, slow };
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

  it("two reads at once (a slow geocode) place each idea once, never on top of another, and never undo a person's move made meanwhile", async () => {
    const t = await boot(ONE);
    let open!: () => void;
    const s = t.span("Varkala");
    const mid = new Date(Date.parse(`${s.from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    t.kit.db.delete(activities).run();
    for (const n of ["C1", "C2", "C3", "C4", "C5"]) unplaced(t, n);
    // Two reads start and wait on the geocoder; the person places C1 by hand in between.
    t.slow.gate = new Promise<void>((r) => { open = r; });
    const r1 = t.days("Varkala"), r2 = t.days("Varkala");
    const moved = (await (await t.send("POST", `/api/activities/${t.act("C1").id}/move`, { day: mid, part: "evening" })).json()) as any;
    expect(moved.ok).toBe(true);
    const mine = { day: t.act("C1").day, start: t.act("C1").start };
    open();
    await Promise.all([r1, r2]);
    expect({ day: t.act("C1").day, start: t.act("C1").start }).toEqual(mine);
    const placed = (t.kit.db.select().from(activities).all() as any[]).filter((a) => a.day);
    expect(placed.map((a) => a.name).sort()).toEqual(["C1", "C2", "C3", "C4", "C5"]);
    for (const a of placed) for (const b of placed) if (a !== b && a.day === b.day) expect(a.end <= b.start || b.end <= a.start).toBe(true);
  });

  it("an idea the person's pick replaces goes back to the list with a stop, so the app never places it again", async () => {
    const t = await boot();
    const day = t.span("Budapest").to; // the travel day, in both cities: no stop can be told from it alone
    const r = unplaced(t, "Replaced one", { day, start: "09:00", end: "21:00" });
    // Every other Budapest day is full, so the only offer is "instead of" the one there.
    const b = t.span("Budapest");
    for (let d = b.from, k = 0; d < b.to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), k++) unplaced(t, `Blocker ${k}`, { status: "kept", day: d, start: "08:00", end: "22:00", stop_id: t.stop("Budapest").id });
    const x = unplaced(t, "Newcomer", { stop_id: t.stop("Budapest").id, duration_min: 180 });
    const asked = (await (await t.send("POST", `/api/activities/${x.id}/move`, { day, part: "morning" })).json()) as any;
    const pick = (asked.choices ?? []).find((c: any) => c.replaces === r.id);
    expect(pick).toBeTruthy();
    const done = (await (await t.send("POST", `/api/activities/${x.id}/move`, { day, part: "morning", start: pick.start, end: pick.end, replaces: r.id, pick_day: pick.day ?? day })).json()) as any;
    expect(done.ok).toBe(true);
    expect(t.act("Replaced one")).toMatchObject({ day: null, start: null });
    expect(t.act("Replaced one").stop_id).toBeTruthy();
    await t.days("Budapest");
    expect(t.act("Replaced one").day).toBeNull();
  });

  it("a stop name with letters beyond ASCII is matched as a whole word", () => {
    const rows = [{ id: "s1", type: "stop", place: "Zürich" }, { id: "s2", type: "stop", place: "Kraków" }] as any;
    expect(resolveStop(rows, new Map(), { name: "Lake walk", place: "Seefeld, Zürich" })).toBe("s1");
    expect(resolveStop(rows, new Map(), { name: "Old Town of Kraków" })).toBe("s2");
    expect(resolveStop(rows, new Map(), { name: "Zürichberg woods" })).toBeNull();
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

describe("best time of day for ideas", () => {
  const onDays = (t: Awaited<ReturnType<typeof boot>>, name: string, extra: Record<string, unknown>) =>
    t.kit.db.insert(activities).values({ name, why: "x", source: "agent", status: "suggested", updated_by: "app", ...extra } as any).returning().get() as { id: string };
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

  it("the agent's best_time is kept and honoured when the idea is placed", async () => {
    const t = await boot(ONE);
    await t.ops.suggest_activities({ items: [{ ...item("Kathakali show"), best_time: "evening" }, { ...item("Sunset Point"), place: "Varkala", best_time: "sunset" }] }, t.ctx);
    expect(t.act("Kathakali show")).toMatchObject({ best_time: "evening" });
    expect(t.act("Kathakali show").start >= "17:00").toBe(true);
    expect(mins(t.act("Sunset Point").start)).toBeGreaterThanOrEqual(16 * 60 + 30);
  });

  it("an older idea named for the sunset gets best_time sunset once, and moves to the evening if the app put it elsewhere", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, s = t.span("Varkala");
    const mid = new Date(Date.parse(`${s.from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    onDays(t, "Sunset Point", { stop_id: v, day: mid, start: "10:30", end: "11:30", duration_min: 60, lat: 8.73, lng: 76.71 });
    onDays(t, "Varkala Aquarium", { stop_id: v, day: mid, start: "09:00", end: "10:00", duration_min: 60 });
    await t.days("Varkala");
    expect(t.act("Sunset Point").best_time).toBe("sunset");
    expect(mins(t.act("Sunset Point").start)).toBeGreaterThanOrEqual(16 * 60 + 30);
    expect(t.act("Varkala Aquarium")).toMatchObject({ best_time: null, start: "09:00" });
    const at = t.act("Sunset Point").start;
    await t.days("Varkala");
    expect(t.act("Sunset Point").start).toBe(at);
  });

  it("never moves one the person placed, kept, or one already at its best time", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, s = t.span("Varkala");
    const mid = new Date(Date.parse(`${s.from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const mine = onDays(t, "Sunset cruise", { stop_id: v, day: mid, start: "09:00", end: "10:00", duration_min: 60 });
    // The person put it there themselves (a move through the app is logged as theirs).
    const moved = (await (await t.send("POST", `/api/activities/${mine.id}/move`, { day: mid, part: "morning" })).json()) as any;
    expect(moved.ok).toBe(true);
    const placedByPerson = t.act("Sunset cruise").start;
    onDays(t, "Sunset walk", { stop_id: v, day: mid, start: "11:00", end: "12:00", duration_min: 60, status: "kept" });
    onDays(t, "Sunset view", { stop_id: v, day: mid, start: "17:10", end: "18:10", duration_min: 60, best_time: "evening" });
    await t.days("Varkala");
    expect(t.act("Sunset cruise").start).toBe(placedByPerson);
    expect(t.act("Sunset walk").start).toBe("11:00");
    expect(t.act("Sunset view")).toMatchObject({ start: "17:10", best_time: "evening" }); // its own best time stands, and it fits
  });
});

describe("ideas the app placed back to back are re-spaced once for the way between", () => {
  const onDays = (t: Awaited<ReturnType<typeof boot>>, name: string, extra: Record<string, unknown>) =>
    t.kit.db.insert(activities).values({ name, why: "x", source: "agent", status: "suggested", updated_by: "app", ...extra } as any).returning().get() as { id: string };
  const mins = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
  const mid = (t: Awaited<ReturnType<typeof boot>>) => new Date(Date.parse(`${t.span("Varkala").from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  it("shifts the later one past the travel time, rounded up to 5 min, and leaves a feasible day alone", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, d = mid(t);
    onDays(t, "Aquarium", { stop_id: v, day: d, start: "09:00", end: "10:00", duration_min: 60, lat: 8.7362, lng: 76.7065 });
    onDays(t, "Boat tour", { stop_id: v, day: d, start: "10:00", end: "12:00", duration_min: 120, lat: 8.788, lng: 76.68 });
    await t.days("Varkala");
    const b = t.act("Boat tour");
    expect(mins(b.start)).toBeGreaterThanOrEqual(10 * 60 + 15);
    expect(mins(b.start) % 5).toBe(0);
    expect(mins(b.end) - mins(b.start)).toBe(120);
    const at = b.start;
    await t.days("Varkala");
    expect(t.act("Boat tour").start).toBe(at);
  });

  it("one that no longer fits its window moves to another full day of the stop when one has room", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, d = mid(t);
    onDays(t, "Temple", { stop_id: v, day: d, start: "11:00", end: "11:45", duration_min: 45, lat: 8.7343, lng: 76.7111, status: "kept" });
    onDays(t, "Morning beach", { stop_id: v, day: d, start: "11:45", end: "12:45", duration_min: 60, lat: 8.785, lng: 76.678, best_time: "morning" });
    await t.days("Varkala");
    const b = t.act("Morning beach");
    expect(b.day).not.toBeNull();
    expect(b.day).not.toBe(d);
    expect(b.start >= "08:00" && b.start < "12:00").toBe(true);
  });

  it("one that no longer fits its window, with no other day free, goes to 'Ideas not placed yet', keeping its stop", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, d = mid(t), s = t.span("Varkala");
    for (let x = s.from; x <= s.to; x = new Date(Date.parse(`${x}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) onDays(t, `Busy ${x}`, { stop_id: v, day: x, start: "08:00", end: x === d ? "10:30" : "13:00", status: "kept" });
    onDays(t, "Temple", { stop_id: v, day: d, start: "11:00", end: "11:45", duration_min: 45, lat: 8.7343, lng: 76.7111, status: "kept" });
    onDays(t, "Morning beach", { stop_id: v, day: d, start: "11:45", end: "12:45", duration_min: 60, lat: 8.785, lng: 76.678, best_time: "morning" });
    const view = await t.days("Varkala");
    expect(t.act("Morning beach")).toMatchObject({ day: null, start: null, stop_id: v });
    expect(view.ideas.map((i: any) => i.name)).toContain("Morning beach");
    expect(t.act("Temple")).toMatchObject({ day: d, start: "11:00" });
  });

  it("never moves the person's own: a pair they placed back to back stays, with the way between marked tight", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, d = mid(t);
    onDays(t, "Kept one", { stop_id: v, day: d, start: "09:00", end: "09:45", duration_min: 45, lat: 8.7343, lng: 76.7111, status: "kept" });
    onDays(t, "Kept two", { stop_id: v, day: d, start: "09:45", end: "11:45", duration_min: 120, lat: 8.75, lng: 76.696, status: "kept" });
    const view = await t.days("Varkala");
    expect(t.act("Kept two").start).toBe("09:45");
    expect(view.lines.some((l: any) => l.type === "move" && / · tight$/.test(l.text))).toBe(true);
  });
});

describe("sample rows are never moved by the app", () => {
  it("fitBestTimes and respaceDays leave the template's sample ideas as they are", async () => {
    const t = await boot(ONE);
    const v = t.stop("Varkala").id, d = new Date(Date.parse(`${t.span("Varkala").from}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const mk = (name: string, extra: Record<string, unknown>) => {
      const r = t.kit.db.insert(activities).values({ name, why: "x", source: "agent", status: "suggested", updated_by: "app", stop_id: v, day: d, duration_min: 60, ...extra } as any).returning().get() as { id: string };
      t.kit.sqlite.query("INSERT INTO _samples (id, created_at, updated_at, updated_by, table_name, row_id) VALUES (?, ?, ?, 'app', 'activities', ?)").run(`s-${r.id}`, "2026-01-01", "2026-01-01", r.id);
      return r;
    };
    mk("Sample sunset", { start: "10:00", end: "11:00", lat: 8.7343, lng: 76.7111 });
    mk("Sample beach", { start: "11:00", end: "12:00", lat: 8.785, lng: 76.678 });
    await t.days("Varkala");
    expect(t.act("Sample sunset")).toMatchObject({ start: "10:00", best_time: null });
    expect(t.act("Sample beach")).toMatchObject({ start: "11:00" });
  });
});

describe("photo on ideas", () => {
  it("keeps an https photo link and drops any other", async () => {
    const t = await boot(ONE);
    await t.ops.suggest_activities({ items: [{ ...item("Varkala Cliff"), photo: "https://img.example/cliff.jpg" }, { ...item("Kappil Beach"), photo: "javascript:x" }, item("Aquarium")] }, t.ctx);
    expect(t.act("Varkala Cliff").photo).toBe("https://img.example/cliff.jpg");
    expect(t.act("Kappil Beach").photo).toBeNull();
    expect(t.act("Aquarium").photo).toBeNull();
  });
});

describe("task 19: Ideas on an idea not placed yet keeps its alternatives off the days", () => {
  const unplacedIdea = async (t: Awaited<ReturnType<typeof boot>>) => {
    const s = t.stop("Budapest").id;
    t.kit.db.insert(activities).values({ name: "Danube canal cruise", source: "agent", status: "suggested", stop_id: s, updated_by: "agent:a" } as any).run();
    return { s, idea: t.act("Danube canal cruise") };
  };
  it("swap_for an unplaced idea: what the agent sends goes to the list, never onto a day, even with a day free", async () => {
    const t = await boot();
    const { s, idea } = await unplacedIdea(t);
    expect((await t.send("POST", `/api/activities/${idea.id}/swap`)).status).toBe(200);
    const r = (await t.ops.suggest_activities({ stop_id: s, swap_for: idea.id, items: [item("Parliament tour"), item("Fisherman's Bastion")] }, t.ctx)) as any;
    expect(r).toMatchObject({ added: 2, placed: 0, unplaced: 2 });
    for (const n of ["Parliament tour", "Fisherman's Bastion"]) expect(t.act(n)).toMatchObject({ stop_id: s, day: null, start: null });
    const names = (await t.days("Budapest")).ideas.map((i: any) => i.name);
    expect(names).toEqual(expect.arrayContaining(["Danube canal cruise", "Parliament tour", "Fisherman's Bastion"]));
  });
  it("the agent forgets swap_for: a pending Ideas ask on an unplaced idea of that stop still keeps them off the days", async () => {
    const t = await boot();
    const { s, idea } = await unplacedIdea(t);
    await t.send("POST", `/api/activities/${idea.id}/swap`);
    const r = (await t.ops.suggest_activities({ stop_id: s, items: [item("Parliament tour")] }, t.ctx)) as any;
    expect(r).toMatchObject({ placed: 0, unplaced: 1 });
    expect(t.act("Parliament tour").day).toBeNull();
  });
  it("a swap of a placed activity keeps today's behaviour: its alternatives are placed", async () => {
    const t = await boot();
    const s = t.stop("Budapest").id;
    await t.ops.suggest_activities({ stop_id: s, items: [item("Thermal bath")] }, t.ctx);
    const placed = t.act("Thermal bath");
    expect(placed.day).not.toBeNull();
    await t.send("POST", `/api/activities/${placed.id}/swap`);
    const r = (await t.ops.suggest_activities({ stop_id: s, swap_for: placed.id, items: [item("Parliament tour")] }, t.ctx)) as any;
    expect(r).toMatchObject({ placed: 1 });
    expect(t.act("Parliament tour").day).not.toBeNull();
  });
  it("the swap intent tells the agent to pass swap_for", async () => {
    const app = JSON.parse(await Bun.file(new URL("../../flock.app.json", import.meta.url)).text());
    const swap = app.agentInterface.intents.find((i: any) => i.name === "swap").instructions as string;
    expect(swap).toContain("swap_for");
  });
});

describe("task 21 (M1): a reply naming the idea ends its Ideas ask", () => {
  it("after the swap reply, a later suggestion for that city is placed again", async () => {
    const t = await boot();
    const s = t.stop("Budapest").id;
    t.kit.db.insert(activities).values({ name: "Danube canal cruise", source: "agent", status: "suggested", stop_id: s, updated_by: "agent:a" } as any).run();
    const idea = t.act("Danube canal cruise");
    await t.send("POST", `/api/activities/${idea.id}/swap`);
    await t.ops.suggest_activities({ stop_id: s, swap_for: idea.id, items: [item("Parliament tour")] }, t.ctx);
    const r = (await t.ops.suggest_activities({ stop_id: s, items: [item("Thermal bath")] }, t.ctx)) as any;
    expect(r).toMatchObject({ placed: 1 });
  });
});
