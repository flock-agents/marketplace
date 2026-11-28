// The days API: one stop's timeline, the person's keep / remove / move (written to change_log, no intent), and the
// agent buttons (ideas, swap, fit-in), which send the intents declared in the manifest.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities } from "../search/schema";
import { logChange } from "../route/ops";
import { who } from "../route/routes";
import { dayLines } from "./lines";
import { placements, type Part, type Placement } from "./place";
import { activityRows, itemsOn, otherDaysOf, stopData, stopOfDay, type ActivityRow } from "./data";

export interface DaysDeps { intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown> }

const PARTS = new Set(["morning", "afternoon", "evening"]);
const DATE = /^\d{4}-\d{2}-\d{2}$/, TIME = /^\d{2}:\d{2}$/;
const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any>> => { try { return ((await c.req.json()) as Record<string, any>) ?? {}; } catch { return {}; } };

/** Where a new or moved activity can go: choices over the stop holding `day` (other days of that stop only as offers). */
export function choicesFor(kit: Pick<Kit, "db">, a: ActivityRow, day: string, part: Part | null): Placement[] {
  const s = stopOfDay(kit, day);
  const all = activityRows(kit);
  const st = s?.stay?.lat != null && s.stay.lng != null ? { lat: s.stay.lat, lng: s.stay.lng } : null;
  return placements(a, day, part, itemsOn(all, day), st, s ? otherDaysOf(all, s.days, day) : []);
}

export function daysRoutes(hono: Hono<any>, kit: Kit, deps: DaysDeps = {}) {
  const find = (id: string) => activityRows(kit).find((a) => a.id === id);
  const no = (say: string, status: 400 | 404 | 409 | 502 | 503) => ({ body: { ok: false as const, say }, status });
  const write = (id: string, patch: Record<string, unknown>, by: string) => {
    kit.db.update(activities).set({ ...patch, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(activities.id, id)).run();
    kit.emitChange("activities", id, "update", by);
  };
  const ask = async (name: string, payload: Record<string, unknown>) => {
    if (!deps.intent) return no("The agent can't be reached from here.", 503);
    try { await deps.intent(name, payload); return null; } catch { return no("The agent didn't answer; try again.", 502); }
  };

  hono.get("/api/days/:stopId", (c) => {
    const d = stopData(kit, c.req.param("stopId"));
    if (!d) return c.json(no("There is no such stop on the route.", 404).body, 404);
    const lines = dayLines({ stopId: d.stop.id, rows: d.rows, tripStart: d.tripStart, tripEnd: d.tripEnd, stay: d.stay, activities: activityRows(kit) as any });
    return c.json({ stop: { id: d.stop.id, place: d.stop.place, from: d.from, to: d.to }, lines });
  });

  // Person writes: change_log only, nothing wakes the agent.
  hono.post("/api/activities/:id/keep", (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => { write(a.id, { status: "kept" }, w.by); logChange(kit, w.actor, { op: "keep", activity: a.id, name: a.name }, w.by); })();
    return c.json({ ok: true });
  });
  hono.post("/api/activities/:id/remove", (c) => {
    const a = activityRows(kit).find((x) => x.id === c.req.param("id")) ?? (kit.db.select().from(activities).where(eq(activities.id, c.req.param("id"))).get() as ActivityRow | undefined);
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const w = who((n) => c.req.header(n));
    kit.sqlite.transaction(() => { write(a.id, { status: "rejected" }, w.by); logChange(kit, w.actor, { op: "remove", activity: a.id, name: a.name }, w.by); })();
    return c.json({ ok: true });
  });
  // Move to a day and part. A free fit moves it; a taken slot answers with the choices and moves nothing. With start (and
  // end, replaces) the person has picked one of those choices: it is applied, and an item it replaces goes back unplaced.
  hono.post("/api/activities/:id/move", async (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const body = await readJson(c);
    const part = typeof body.part === "string" && PARTS.has(body.part) ? (body.part as Part) : null;
    if (typeof body.day !== "string" || !DATE.test(body.day)) return c.json(no("Send {day: YYYY-MM-DD, part}.", 400).body, 400);
    const w = who((n) => c.req.header(n));
    const apply = (p: { day?: string; start: string; end: string; replaces?: string }) => kit.sqlite.transaction(() => {
      if (p.replaces) { write(p.replaces, { day: null, start: null, end: null }, w.by); }
      write(a.id, { day: p.day ?? body.day, start: p.start, end: p.end }, w.by);
      logChange(kit, w.actor, { op: "move", activity: a.id, name: a.name, day: p.day ?? body.day, start: p.start, ...(p.replaces && { replaces: p.replaces }) }, w.by);
    })();
    const choices = choicesFor(kit, a, body.day, part);
    // A pick is applied only when it is one of the choices the server works out now: never what the client says it is.
    if (typeof body.start === "string" || typeof body.end === "string" || body.replaces !== undefined) {
      const pickDay = typeof body.pick_day === "string" ? body.pick_day : body.day;
      const hit = choices.find((p) => p.start === body.start && p.end === body.end && (p.replaces ?? null) === (body.replaces ?? null) && (p.day ?? body.day) === pickDay);
      if (!hit) return c.json({ ok: false, say: "That choice is no longer there. Pick one of these.", choices });
      apply({ ...hit, day: pickDay });
      return c.json({ ok: true });
    }
    const free = choices.find((p) => !p.replaces && (p.day ?? body.day) === body.day);
    if (free) { apply(free); return c.json({ ok: true, start: free.start, end: free.end }); }
    return c.json({ ok: false, say: choices.length ? "That slot is taken. Pick one of these." : "Nothing fits there.", choices });
  });

  // Agent buttons.
  hono.post("/api/days/:stopId/ideas", async (c) => {
    const body = await readJson(c);
    const d = stopData(kit, c.req.param("stopId"));
    if (!d) return c.json(no("There is no such stop on the route.", 404).body, 404);
    if (typeof body.day !== "string" || !d.days.includes(body.day) || !TIME.test(String(body.start)) || !TIME.test(String(body.end))) return c.json(no("Send {day, start, end} for a free slot in this stop.", 400).body, 400);
    const r = await ask("ideas", { stop_id: d.stop.id, day: body.day, start: body.start, end: body.end });
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
  hono.post("/api/activities/:id/swap", async (c) => {
    const a = find(c.req.param("id"));
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    const stopId = a.day ? stopOfDay(kit, a.day)?.stop.id : undefined;
    const r = await ask("swap", { activity_id: a.id, ...(stopId && { stop_id: stopId }) });
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
  hono.post("/api/activities/:id/fit-in", async (c) => {
    const a = find(c.req.param("id"));
    const body = await readJson(c);
    if (!a) return c.json(no("There is no such activity.", 404).body, 404);
    if (typeof body.day !== "string" || !DATE.test(body.day)) return c.json(no("Send {day: YYYY-MM-DD}.", 400).body, 400);
    const r = await ask("fit-in", { activity_id: a.id, day: body.day });
    return r ? c.json(r.body, r.status as 502) : c.json({ ok: true });
  });
}
