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

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-book-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, unknown> }[] = [];
  let clock = new Date("2026-11-01T10:00:00Z");
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload }); return { ok: true }; };
  searchRoutes(hono, kit, { intent, geocode: async () => null });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent, now: () => clock });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  await ops.set_route({ start: { place: "Home", date: "2026-11-03" }, stops: [{ place: "Amsterdam", nights: 3 }], end: { place: "Home", date: "2026-11-06" } } as any, ctx);
  const route = (await (await send("GET", "/api/route")).json()) as any;
  const stop = route.rows.find((r: any) => r.place === "Amsterdam");
  const legIn = route.rows[route.rows.findIndex((r: any) => r.id === stop.id) - 1];
  const span = route.stops[stop.id] as { from: string; to: string };
  const view = async () => (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
  const line = async (id: string) => (await view()).lines.find((l: any) => l.id === id);
  const act = (o: Record<string, unknown>) => kit.db.insert(activities).values({ name: "Canal tour", status: "suggested", day: span.from, start: "10:00", end: "12:00", source: "agent", updated_by: "agent:a", ...o } as any).returning().get() as any;
  const row = (id: string) => kit.db.select().from(activities).where(eq(activities.id, id)).get() as any;
  const booking = () => (kit.db.insert(schema.bookings).values({ kind: "other", provider: "GYG", ref: `R${Math.random()}`, key: `gyg:${Math.random()}`, updated_by: "app" } as any).returning().get() as { id: string }).id;
  return { hono, kit, send, sent, stop, legIn, span, view, line, act, row, booking, ops, ctx, tick: (min: number) => { clock = new Date(clock.getTime() + min * 60_000); } };
};
const offers = JSON.stringify([{ seller: "GetYourGuide", price: "€36" }, { seller: "Klook", price: "€38" }]);

describe("book an activity", () => {
  it("accepts offers on the agent's suggestions and shows them under the card", async () => {
    const { send, stop, view } = await boot();
    const r = (await (await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items: [{ name: "Canal tour", why: "x", offers: [{ seller: "Klook", price: "€38" }] }] })).json()) as any;
    expect(r.added).toBe(1);
    const l = (await view()).lines.find((x: any) => x.title === "Canal tour");
    expect(l.offers).toEqual([{ seller: "Klook", price: "€38" }]);
  });

  it("refuses a seller that is not in its offers, and sends nothing", async () => {
    const { send, sent, act } = await boot();
    const a = act({ offers });
    const r = await send("POST", `/api/activities/${a.id}/book`, { seller: "Viator" });
    expect(r.status).toBe(400);
    expect(sent).toEqual([]);
    expect((await send("POST", `/api/activities/${a.id}/book`, {})).status).toBe(400);
  });

  it("sends the book intent and the line reads booking, then no answer after 10 minutes", async () => {
    const { send, sent, act, line, tick, row } = await boot();
    const a = act({ offers });
    const r = (await (await send("POST", `/api/activities/${a.id}/book`, { seller: "klook" })).json()) as any;
    expect(r).toMatchObject({ ok: true, status: "booking" });
    expect(sent).toHaveLength(1);
    expect(sent[0].name).toBe("book");
    expect(sent[0].payload).toMatchObject({ activity_id: a.id, what: "Canal tour", seller: "Klook", price: "€38", start: "10:00" });
    expect(sent[0].payload).toHaveProperty("travellers");
    expect(row(a.id).booking_at).toBeTruthy();
    expect((await line(a.id)).booking).toBe("booking");
    expect((await send("POST", `/api/activities/${a.id}/book`, { seller: "Klook" })).status).toBe(409);
    tick(11);
    expect((await line(a.id)).booking).toBe("no_answer");
    // Late: it can be asked again.
    expect((await send("POST", `/api/activities/${a.id}/book`, { seller: "Klook" })).status).toBe(200);
    expect(sent).toHaveLength(2);
  });

  it("refuses when the agent cannot be reached, and does not mark it booking", async () => {
    const { hono, kit, act, row } = await boot();
    const h2 = new Hono();
    daysRoutes(h2, kit, { intent: async () => { throw new Error("down"); } });
    const a = act({ offers });
    const r = await h2.request(`/api/activities/${a.id}/book`, { method: "POST", body: JSON.stringify({ seller: "Klook" }), headers: { "Content-Type": "application/json" } });
    expect(r.status).toBe(502);
    expect(row(a.id).booking_at).toBeNull();
    void hono;
  });

  it("activity_booked refuses an unknown booking and one that was never asked for, then books and keeps it", async () => {
    const { ops, ctx, send, act, row, booking, line } = await boot();
    const a = act({ offers });
    await send("POST", `/api/activities/${a.id}/book`, { seller: "GetYourGuide" });
    expect(JSON.stringify(await ops.activity_booked({ activity_id: a.id, booking_id: "nope" } as any, ctx))).toMatch(/no booking with that id/);
    expect(row(a.id).booked).toBeNull();
    const other = act({ name: "Museum" });
    expect(JSON.stringify(await ops.activity_booked({ activity_id: other.id, booking_id: booking() } as any, ctx))).toMatch(/not being booked/);
    const id = booking();
    await ops.activity_booked({ activity_id: a.id, booking_id: id } as any, ctx);
    expect(row(a.id)).toMatchObject({ status: "kept", booking_id: id, booking_at: null, booked: expect.stringContaining("€36") });
    const l = await line(a.id);
    expect(l.state).toBe("set");
    expect(l.offers).toBeUndefined();
    expect(l.booking).toBeUndefined();
  });
});

describe("clash on a booked activity", () => {
  const leg = (kit: any, id: string, depart_at: string, arrive_at: string) =>
    kit.db.update(schema.route_rows).set({ depart_at, arrive_at, mode: "fly", status: "done" } as any).where(eq(schema.route_rows.id, id)).run();
  const next = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

  it("a booked activity before the new arrival shows the say and Ask the agent to fix sends fix-clash", async () => {
    const { kit, legIn, span, act, line, send, sent } = await boot();
    const a = act({ booked: "2 tickets · €45", status: "kept" });
    expect((await line(a.id)).clash).toBeUndefined();
    leg(kit, legIn.id, `${span.from}T08:00`, `${span.from}T15:00`);
    const l = await line(a.id);
    expect(l).toMatchObject({ clash: true });
    expect(l.clash_say).toMatch(/Canal tour is booked/);
    expect((await send("POST", `/api/activities/${a.id}/fix`)).status).toBe(200);
    expect(sent.at(-1)).toEqual({ name: "fix-clash", payload: { activity_id: a.id } });
    expect((await (kit.db.select().from(activities).where(eq(activities.id, a.id)).get() as any)).booked).toBe("2 tickets · €45");
  });

  it("an unbooked activity never shows a clash, and fix refuses where there is none", async () => {
    const { kit, legIn, span, act, line, send, sent } = await boot();
    const a = act({});
    leg(kit, legIn.id, `${span.from}T08:00`, `${span.from}T15:00`);
    expect((await line(a.id)).clash).toBeUndefined();
    expect((await send("POST", `/api/activities/${a.id}/fix`)).status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("a booked activity on a day the city lost is shown at the end with its old date and the clash", async () => {
    const { kit, legIn, span, act, view } = await boot();
    const a = act({ booked: "2 tickets · €45", status: "kept" });
    leg(kit, legIn.id, `${span.from}T08:00`, `${next(span.from)}T15:00`);
    const lines = (await view()).lines as any[];
    const i = lines.findIndex((x) => x.id === a.id);
    expect(i).toBeGreaterThan(-1);
    expect(lines[i]).toMatchObject({ clash: true });
    expect(lines[i - 1]).toMatchObject({ type: "day", caption: expect.stringContaining("no longer in Amsterdam") });
  });

  it("a broken route cannot fail the days read", async () => {
    const { kit, span, act, send, stop } = await boot();
    act({ booked: "x", status: "kept" });
    kit.db.update(schema.route_rows).set({ mode: "bogus", depart_at: `${span.from}T08:00`, arrive_at: "garbage" } as any).where(eq(schema.route_rows.type, "leg")).run();
    expect((await send("GET", `/api/days/${stop.id}`)).status).toBe(200);
  });
});
