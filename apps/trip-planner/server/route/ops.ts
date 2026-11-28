// The route skeleton and its changes. Routes write through these; the agent reaches them as set_route, change_route and
// changes_since (thin doors onto the routes, planner pattern). Every accepted write adds one change_log row.
import { z } from "zod";
import { asc, desc, gt } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows, change_log } from "../db/schema";
import type { Route } from "../search/ops";
import type { RouteRow } from "./types";

type Db = Pick<Kit, "db" | "emitChange">;
type Refused = { ok: false; say: string };

export const ROUTE_ROUTES: Record<string, Route> = {
  set_route: (p) => ({ method: "POST", path: "/api/route", body: p }),
  change_route: (p) => ({ method: "POST", path: "/api/route/change", body: p }),
  row_booked: (p) => {
    if (typeof p.row_id !== "string" || !p.row_id) return { error: "row_id is required", code: "BAD_INPUT", status: 400 };
    return { method: "POST", path: `/api/route/${encodeURIComponent(p.row_id)}/booked`, body: { booking_id: p.booking_id } };
  },
  changes_since: (p) => ({ method: "GET", path: `/api/route/changes?since=${encodeURIComponent(typeof p.at === "string" ? p.at : "")}` }),
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.");
const place = z.string().trim().min(1, "Every place needs a name.");
const nights = z.number({ error: "Nights are a whole number, at least 1." }).int("Nights are a whole number, at least 1.").min(1, "Nights are a whole number, at least 1.");

const SetRouteInput = z.object({
  start: z.object({ place, date }),
  stops: z.array(z.object({ place, nights })),
  end: z.object({ place, date }),
});
const ChangeInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_stop"), place, nights, after: z.string().trim().min(1).optional() }),
  z.object({ op: z.literal("remove_stop"), stop: z.string().trim().min(1) }),
  z.object({ op: z.literal("set_nights"), stop: z.string().trim().min(1), nights }),
]);

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const tripNights = (start: string, end: string) => Math.round((ms(end) - ms(start)) / DAY);
const firstSay = (e: z.ZodError) => e.issues[0]?.message && !/^Invalid/.test(e.issues[0].message) ? e.issues[0].message : `I can't use ${e.issues[0]?.path.join(".") || "that"} in the route.`;

const read = (kit: Db): RouteRow[] =>
  (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);

/** The nights must fit between the trip's two dates; the refusal names each stop's nights. */
function overrun(stops: { place: string | null; nights: number | null }[], start: string, end: string): Refused | null {
  const days = tripNights(start, end);
  const total = stops.reduce((n, s) => n + (s.nights ?? 0), 0);
  if (total <= days) return null;
  return { ok: false, say: `The nights add up to more than the trip: ${stops.map((s) => `${s.place} ${s.nights}`).join(", ")} is ${total}, the trip has ${days}.` };
}

export const logChange = (kit: Db, actor: "person" | "agent", what: Record<string, unknown>, by: string) => {
  // `at` only ever grows, so "since this time" never skips or repeats a row written in the same millisecond.
  const last = (kit.db.select({ at: change_log.at }).from(change_log).orderBy(desc(change_log.at)).limit(1).get() as { at: string } | undefined)?.at;
  const now = new Date();
  const at = last && last >= now.toISOString() ? new Date(Date.parse(last) + 1).toISOString() : now.toISOString();
  const row = kit.db.insert(change_log).values({ at, actor, what: JSON.stringify(what), updated_by: by }).returning().get() as { id: string };
  kit.emitChange("change_log", row.id, "insert", by);
};

const insertRow = (kit: Db, seq: number, r: Partial<RouteRow>, by: string) => {
  const row = kit.db.insert(route_rows).values({ seq, type: r.type!, place: r.place ?? null, nights: r.nights ?? null, depart_at: r.depart_at ?? null, arrive_at: r.arrive_at ?? null, status: "todo", updated_by: by }).returning().get() as { id: string };
  kit.emitChange("route_rows", row.id, "insert", by);
  return row.id;
};

/** Replaces the whole skeleton: start, a todo leg between each pair of places, the stops, the end. */
export function setRoute(kit: Db & Pick<Kit, "sqlite">, input: unknown, actor: "person" | "agent", by: string, opts: { log?: boolean } = {}): { ok: true; said: string } | Refused {
  const parsed = SetRouteInput.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, say: firstSay(parsed.error) };
  const { start, stops, end } = parsed.data;
  if (tripNights(start.date, end.date) < 1) return { ok: false, say: "The trip end has to be after the trip start." };
  const over = overrun(stops, start.date, end.date);
  if (over) return over;
  kit.sqlite.transaction(() => {
    for (const old of kit.db.select({ id: route_rows.id }).from(route_rows).all() as { id: string }[]) {
      kit.sqlite.prepare("DELETE FROM route_rows WHERE id = ?").run(old.id);
      kit.emitChange("route_rows", old.id, "delete", by);
    }
    let seq = 0;
    insertRow(kit, ++seq, { type: "start", place: start.place, depart_at: start.date }, by);
    for (const s of stops) {
      insertRow(kit, ++seq, { type: "leg" }, by);
      insertRow(kit, ++seq, { type: "stop", place: s.place, nights: s.nights }, by);
    }
    insertRow(kit, ++seq, { type: "leg" }, by);
    insertRow(kit, ++seq, { type: "end", place: end.place, arrive_at: end.date }, by);
    if (opts.log !== false) logChange(kit, actor, { op: "set_route", places: stops.map((s) => s.place), start: start.date, end: end.date }, by);
  })();
  return { ok: true, said: `Route saved: ${[start.place, ...stops.map((s) => s.place), end.place].join(" → ")}.` };
}

/** Finds a stop by row id or place (case-insensitive); the start's place counts when `allowStart`. */
function find(rows: RouteRow[], ref: string, allowStart = false): RouteRow | Refused {
  const byId = rows.find((r) => r.id === ref);
  const hits = byId ? [byId] : rows.filter((r) => (r.type === "stop" || (allowStart && r.type === "start")) && r.place?.toLowerCase() === ref.toLowerCase());
  if (hits.length === 0) return { ok: false, say: `There is no stop called ${ref} on the route.` };
  if (hits.length > 1) return { ok: false, say: `${ref} is on the route more than once; use the row id.` };
  return hits[0];
}
const refused = (x: RouteRow | Refused): x is Refused => "say" in x;

export function changeRoute(kit: Db & Pick<Kit, "sqlite">, input: unknown, actor: "person" | "agent", by: string): { ok: true; said: string } | Refused {
  const parsed = ChangeInput.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, say: parsed.error.issues[0]?.path[0] === "op" ? "op is add_stop, remove_stop or set_nights." : firstSay(parsed.error) };
  const c = parsed.data;
  const rows = read(kit);
  const startRow = rows.find((r) => r.type === "start"), endRow = rows.find((r) => r.type === "end");
  if (!startRow || !endRow) return { ok: false, say: "There is no route yet; set it first." };
  const tripStart = startRow.depart_at ?? startRow.arrive_at ?? "", tripEnd = endRow.arrive_at ?? endRow.depart_at ?? "";
  const stops = rows.filter((r) => r.type === "stop");
  const touch = (id: string, patch: Record<string, unknown>) => {
    kit.sqlite.prepare(`UPDATE route_rows SET ${Object.keys(patch).map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...Object.values(patch) as any[], new Date().toISOString(), by, id);
    kit.emitChange("route_rows", id, "update", by);
  };
  // A leg that changes what it joins starts over: its choice was for another journey.
  const reset = { depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null };
  const resettable = (leg: RouteRow): Refused | null => leg.booking_id ? { ok: false, say: `The leg after ${rows[rows.indexOf(leg) - 1]?.place} is booked, so it cannot be split or joined here; ask the person.` } : null;

  if (c.op === "set_nights") {
    const s = find(rows, c.stop); if (refused(s)) return s;
    if (s.type !== "stop") return { ok: false, say: `${c.stop} is not a stop.` };
    const over = overrun(stops.map((x) => x.id === s.id ? { ...x, nights: c.nights } : x), tripStart, tripEnd);
    if (over) return over;
    kit.sqlite.transaction(() => { touch(s.id, { nights: c.nights }); logChange(kit, actor, { op: "set_nights", place: s.place, from: s.nights, to: c.nights }, by); })();
    return { ok: true, said: `${s.place} is ${c.nights} night${c.nights === 1 ? "" : "s"}.` };
  }

  if (c.op === "add_stop") {
    const anchor = c.after ? find(rows, c.after, true) : stops[stops.length - 1] ?? startRow;
    if (refused(anchor)) return anchor;
    if (anchor.type !== "stop" && anchor.type !== "start") return { ok: false, say: `${c.after} is not a stop.` };
    const over = overrun([...stops, { place: c.place, nights: c.nights }], tripStart, tripEnd);
    if (over) return over;
    const at = rows.indexOf(anchor), leg = rows[at + 1];
    const blocked = resettable(leg); if (blocked) return blocked;
    kit.sqlite.transaction(() => {
      // Everything after the split leg moves down two places, then the new stop and its leg go in after the old leg.
      for (const r of rows.slice(at + 2).reverse()) touch(r.id, { seq: r.seq + 2 });
      touch(leg.id, reset);
      insertRow(kit, leg.seq + 1, { type: "stop", place: c.place, nights: c.nights }, by);
      insertRow(kit, leg.seq + 2, { type: "leg" }, by);
      logChange(kit, actor, { op: "add_stop", place: c.place, nights: c.nights, after: anchor.place }, by);
    })();
    return { ok: true, said: `Added ${c.place}, ${c.nights} night${c.nights === 1 ? "" : "s"}, after ${anchor.place}.` };
  }

  const s = find(rows, c.stop); if (refused(s)) return s;
  if (s.type !== "stop") return { ok: false, say: `${c.stop} is not a stop.` };
  if (s.booking_id) return { ok: false, say: `${s.place} has a booking, so it cannot be removed here; ask the person.` };
  const at = rows.indexOf(s), before = rows[at - 1], after = rows[at + 1];
  const blocked = resettable(before) ?? resettable(after); if (blocked) return blocked;
  kit.sqlite.transaction(() => {
    kit.sqlite.prepare("DELETE FROM route_rows WHERE id IN (?, ?)").run(s.id, after.id);
    kit.emitChange("route_rows", s.id, "delete", by); kit.emitChange("route_rows", after.id, "delete", by);
    touch(before.id, reset);
    for (const r of rows.slice(at + 2)) touch(r.id, { seq: r.seq - 2 });
    logChange(kit, actor, { op: "remove_stop", place: s.place, nights: s.nights }, by);
  })();
  return { ok: true, said: `Removed ${s.place}.` };
}

export const routeView = (kit: Db) => read(kit);

/** The change log since a time, oldest first, `what` parsed. */
export function changesSince(kit: Pick<Kit, "db">, since: string) {
  const rows = (since ? kit.db.select().from(change_log).where(gt(change_log.at, since)) : kit.db.select().from(change_log)).orderBy(asc(change_log.at)).all() as any[];
  return rows.map((r) => ({ at: r.at as string, actor: r.actor as string, what: JSON.parse(r.what) }));
}
