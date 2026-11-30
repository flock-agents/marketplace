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
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-days-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, unknown> }[] = [];
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload }); return { ok: true }; };
  const geocode = async (q: string) => (q === "Museum" ? { lat: 52.36, lng: 4.9 } : q === "Canal" ? { lat: 52.37, lng: 4.9 } : null);
  searchRoutes(hono, kit, { intent, geocode });
  routeRoutes(hono, kit, { intent });
  daysRoutes(hono, kit, { intent });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  await ops.set_route({ start: { place: "Home", date: "2026-11-03" }, stops: [{ place: "Amsterdam", nights: 3 }], end: { place: "Home", date: "2026-11-06" } } as any, ctx);
  const route = (await (await send("GET", "/api/route")).json()) as any;
  const stop = route.rows.find((r: any) => r.place === "Amsterdam");
  const days = [route.stops[stop.id].from as string];
  const acts = () => (kit.db.select().from(activities).all() as any[]).filter((a) => a.name === "Museum");
  const log = () => (kit.db.select().from(schema.change_log).all() as any[]).filter((l) => JSON.parse(l.what).op !== "set_route");
  return { hono, kit, send, sent, stop, days, ops, ctx, acts, log };
};
const items = [{ name: "Museum", place: "Museum", why: "Art", duration_min: 120, opening: { mon: ["09:00", "17:00"], tue: ["09:00", "17:00"], wed: ["09:00", "17:00"], thu: ["09:00", "17:00"], fri: ["09:00", "17:00"], sat: ["09:00", "17:00"], sun: ["09:00", "17:00"] } }];

describe("days API", () => {
  it("suggested activities come back placed and suggested; keep turns them set; remove hides them", async () => {
    const { send, stop, acts } = await boot();
    const r = (await (await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items })).json()) as any;
    expect(r).toMatchObject({ ok: true, added: 1 });
    const a = acts()[0];
    expect(a.status).toBe("suggested");
    expect(a.day).toBeTruthy();
    expect(a.start).toBeTruthy();
    const view = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    expect(view.lines.find((l: any) => l.id === a.id)).toMatchObject({ type: "activity", state: "suggested", title: "Museum" });
    expect(await (await send("POST", `/api/activities/${a.id}/keep`)).json()).toMatchObject({ ok: true });
    expect(acts()[0].status).toBe("kept");
    const view2 = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    expect(view2.lines.find((l: any) => l.id === a.id).state).toBe("set");
    await send("POST", `/api/activities/${a.id}/remove`);
    expect(acts()[0].status).toBe("rejected");
    const view3 = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    expect(view3.lines.find((l: any) => l.id === a.id)).toBeUndefined();
  });

  it("move with a taken slot returns the placement choices, not a moved item", async () => {
    const { send, stop, acts, kit } = await boot();
    await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items });
    const a = acts()[0];
    const day = a.day;
    // A kept item fills the whole morning window of the day, so the museum cannot fit there.
    const b = kit.db.insert(activities).values({ name: "Walking tour", status: "kept", day, start: "09:00", end: "12:30", source: "family", updated_by: "app" } as any).returning().get() as any;
    const before = { start: a.start, day: a.day };
    const res = (await (await send("POST", `/api/activities/${a.id}/move`, { day, part: "morning" })).json()) as any;
    expect(res.ok).toBe(false);
    expect(res.choices.length).toBeGreaterThan(0);
    expect(res.choices.length).toBeLessThanOrEqual(3);
    const now = acts().find((x) => x.id === a.id);
    expect({ start: now.start, day: now.day }).toEqual(before);
    expect((kit.db.select().from(activities).where(eq(activities.id, b.id)).get() as any).start).toBe("09:00");
  });

  it("move into a free part moves the item", async () => {
    const { send, stop, acts } = await boot();
    await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items });
    const a = acts()[0];
    const res = (await (await send("POST", `/api/activities/${a.id}/move`, { day: a.day, part: "afternoon" })).json()) as any;
    expect(res.ok).toBe(true);
    expect(acts()[0].start >= "12:30").toBe(true);
  });

  it("person writes go to change_log and send no intent", async () => {
    const { send, stop, acts, log, sent } = await boot();
    await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items });
    const a = acts()[0];
    await send("POST", `/api/activities/${a.id}/keep`);
    await send("POST", `/api/activities/${a.id}/move`, { day: a.day, part: "afternoon" });
    await send("POST", `/api/activities/${a.id}/remove`);
    expect(log().map((l) => JSON.parse(l.what).op)).toEqual(["keep", "move", "remove"]);
    expect(log().every((l) => l.actor === "person")).toBe(true);
    expect(sent).toEqual([]);
  });

  it("the agent buttons send ideas, swap and fit-in", async () => {
    const { send, stop, acts, sent } = await boot();
    await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items });
    const a = acts()[0];
    expect((await send("POST", `/api/days/${stop.id}/ideas`, { day: a.day, start: "13:00", end: "16:00" })).status).toBe(200);
    expect((await send("POST", `/api/activities/${a.id}/swap`)).status).toBe(200);
    expect((await send("POST", `/api/activities/${a.id}/fit-in`, { day: a.day })).status).toBe(200);
    expect(sent.map((s) => s.name)).toEqual(["ideas", "swap", "fit-in"]);
    expect(sent[0].payload).toEqual({ stop_id: stop.id, day: a.day, start: "13:00", end: "16:00" });
    expect(sent[1].payload).toEqual({ activity_id: a.id, stop_id: stop.id });
    expect(sent[2].payload).toEqual({ activity_id: a.id, day: a.day });
  });

  it("travel lines run from the stay to the first activity and back, and to the departure", async () => {
    const { send, stop, kit, days } = await boot();
    const cand = kit.db.insert((await import("../search/schema")).candidates).values({ kind: "stay", name: "Hotel Zuid", lat: 52.34, lng: 4.88, row_id: stop.id, state: "new", updated_by: "app" } as any).returning().get() as any;
    kit.db.update(schema.route_rows).set({ chosen_id: cand.id } as any).where(eq(schema.route_rows.id, stop.id)).run();
    const mid = new Date(Date.parse(`${days[0]}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    kit.db.insert(activities).values({ name: "Museum", status: "kept", day: mid, start: "10:00", end: "12:00", lat: 52.36, lng: 4.9, source: "family", updated_by: "app" } as any).run();
    const view = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    const seq = view.lines.map((l: any) => l.type === "move" ? "move" : l.type === "activity" ? "act" : l.type);
    const i = seq.indexOf("act");
    expect(seq[i - 1]).toBe("move");
    expect(seq[i + 1]).toBe("move");
  });

  it("the days API sends the chosen stay and each activity's point, for the map", async () => {
    const { send, stop, kit, days } = await boot();
    const cand = kit.db.insert((await import("../search/schema")).candidates).values({ kind: "stay", name: "Hotel Zuid", lat: 52.34, lng: 4.88, row_id: stop.id, state: "new", updated_by: "app" } as any).returning().get() as any;
    kit.db.update(schema.route_rows).set({ chosen_id: cand.id } as any).where(eq(schema.route_rows.id, stop.id)).run();
    const mid = new Date(Date.parse(`${days[0]}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    kit.db.insert(activities).values({ name: "Museum", status: "kept", day: mid, start: "10:00", end: "12:00", lat: 52.36, lng: 4.9, source: "family", updated_by: "app" } as any).run();
    kit.db.insert(activities).values({ name: "Walk", status: "kept", day: mid, start: "14:00", end: "15:00", source: "family", updated_by: "app" } as any).run();
    const view = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    expect(view.stop.stay).toEqual({ name: "Hotel Zuid", lat: 52.34, lng: 4.88 });
    const museum = view.lines.find((l: any) => l.title === "Museum"), walk = view.lines.find((l: any) => l.title === "Walk");
    expect([museum.lat, museum.lng]).toEqual([52.36, 4.9]);
    expect("lat" in walk).toBe(false); // no point: none sent, never a guess
  });
  it("a pick is applied only when it is one of the server's own choices", async () => {
    const { send, stop, acts, kit } = await boot();
    await send("POST", "/api/activities/suggestions", { stop_id: stop.id, items });
    const a = acts()[0];
    const day = a.day;
    const b = kit.db.insert(activities).values({ name: "Walking tour", status: "kept", day, start: "09:00", end: "12:30", source: "family", updated_by: "app" } as any).returning().get() as any;
    const kept = () => kit.db.select().from(activities).where(eq(activities.id, b.id)).get() as any;
    const crafted = [{ day, part: "morning", start: "09:00", end: "11:00", replaces: b.id }, { day, part: "morning", start: "10:00", end: "12:00" }];
    for (const pick of crafted) {
      const res = (await (await send("POST", `/api/activities/${a.id}/move`, pick)).json()) as any;
      expect(res.ok).toBe(false);
      expect(res.choices).toBeDefined();
    }
    expect(kept()).toMatchObject({ day, start: "09:00", end: "12:30" });
    expect(acts()[0].start).toBe(a.start);
    // A real choice is applied.
    const real = ((await (await send("POST", `/api/activities/${a.id}/move`, { day, part: "afternoon" })).json()) as any);
    expect(real.ok).toBe(true);
  });

  it("a booked activity is in the Booked list and a later arrival clashes with it", async () => {
    const { stop, kit, days } = await boot();
    kit.db.insert(activities).values({ name: "Canal tour", status: "kept", day: days[0], start: "10:00", end: "12:00", booked: "2 tickets · €45", source: "family", updated_by: "app" } as any).run();
    const { bookedItems } = await import("../route/routes");
    const { consequences } = await import("../route/deps");
    const { routeRowsOf } = await import("./data");
    const rows = routeRowsOf(kit);
    const booked = bookedItems(kit, rows);
    expect(booked.find((x) => x.kind === "activity")).toMatchObject({ rowId: stop.id, label: "Canal tour", from: `${days[0]}T10:00` });
    const leg = rows[rows.indexOf(rows.find((r) => r.id === stop.id)!) - 1];
    const cs = consequences(rows, booked, { legId: leg.id, option: { depart_at: `${days[0]}T12:00`, arrive_at: `${days[0]}T15:00`, from_place: "Home", to_place: "Amsterdam", mode: "fly" } }, "2026-11-06");
    expect(cs.some((x) => x.kind === "clash" && x.booked.kind === "activity")).toBe(true);
  });

  it("the leave day has a travel line from the last activity to the check-out and departure", async () => {
    const { send, stop, kit } = await boot();
    const cand = kit.db.insert((await import("../search/schema")).candidates).values({ kind: "stay", name: "Hotel Zuid", lat: 52.34, lng: 4.88, row_id: stop.id, state: "new", updated_by: "app" } as any).returning().get() as any;
    kit.db.update(schema.route_rows).set({ chosen_id: cand.id } as any).where(eq(schema.route_rows.id, stop.id)).run();
    const first = ((await (await send("GET", "/api/route")).json()) as any).stops[stop.id];
    kit.db.insert(activities).values({ name: "Museum", status: "kept", day: first.to, start: "08:00", end: "09:00", lat: 52.37, lng: 4.9, source: "family", updated_by: "app" } as any).run();
    const view = (await (await send("GET", `/api/days/${stop.id}`)).json()) as any;
    const l = view.lines as any[];
    const i = l.findIndex((x) => x.type === "activity" && x.title === "Museum");
    expect(l[i + 1].type).toBe("move");
    expect(l[i + 2].text).toMatch(/^Check out/);
  });
});
