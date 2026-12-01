// The route skeleton and its changes. Routes write through these; the agent reaches them as set_route, change_route and
// changes_since (thin doors onto the routes, planner pattern). Every accepted write adds one change_log row.
import { z } from "zod";
import { setBrief } from "../search/brief";
import { and, asc, desc, eq, gt, isNotNull } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows, change_log } from "../db/schema";
import { activities } from "../search/schema";
import type { Route } from "../search/ops";
import type { RouteRow } from "./types";
import { holdsBooking, settleHeld } from "./held";
import { isWebUrl } from "../search/intake";
import { sameNamedPlace } from "./place-names";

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
  get_route: () => ({ method: "GET", path: "/api/route" }),
  find: (p) => ({ method: "POST", path: "/api/route/find", body: { ...(typeof p.row_id === "string" && p.row_id && { row_id: p.row_id }), ...(typeof p.ask === "string" && { ask: p.ask }) } }),
  row_dates: (p) => ({ method: "GET", path: `/api/route/dates${typeof p.row_id === "string" && p.row_id ? `?row_id=${encodeURIComponent(p.row_id)}` : ""}` }),
};

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Dates are YYYY-MM-DD.");
const place = z.string().trim().min(1, "Every place needs a name.");
const nights = z.number({ error: "Nights are a whole number, at least 1." }).int("Nights are a whole number, at least 1.").min(1, "Nights are a whole number, at least 1.");

const SetRouteInput = z.object({
  start: z.object({ place, date }),
  stops: z.array(z.object({ place, nights, photo: z.unknown().optional() })),
  end: z.object({ place, date }),
  // Who is travelling, when the agent knows: written to the brief in the same call (the find and book jobs read it there).
  travellers: z.object({ adults: z.number().int().min(1, "At least one adult."), children_ages: z.array(z.number().int().min(0).max(17)).optional() }).optional(),
});
const ChangeInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add_stop"), place, nights, after: z.string().trim().min(1).optional() }),
  z.object({ op: z.literal("remove_stop"), stop: z.string().trim().min(1) }),
  z.object({ op: z.literal("set_nights"), stop: z.string().trim().min(1), nights }),
  // A stop where the family stays with family or friends (own), or has a stay to book again (review I3: per stop, never trip-wide
  // on a trip of several stops).
  // A way to travel said for one direction ("coming back by train", run 5 B) is that leg's, never the whole trip's.
  z.object({ op: z.literal("set_mode"), leg: z.string().trim().min(1), mode: z.enum(["fly", "train", "bus", "drive", "ferry"], { message: "mode is fly, train, bus, drive or ferry." }) }),
  z.object({ op: z.literal("set_stay"), stop: z.string().trim().min(1), stay: z.enum(["own", "book"], { message: "stay is own (staying with family or friends) or book." }) }),
]);

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);
const tripNights = (start: string, end: string) => Math.round((ms(end) - ms(start)) / DAY);
/** The shape each part of the route takes, so a refusal says how to fix it (live 2026-12-01: "I can't use start in the
 *  route", four times, and the trip was never laid out). */
const ROUTE_SHAPES: Record<string, string> = {
  start: '{"place": "<city>", "date": "YYYY-MM-DD"}', end: '{"place": "<city>", "date": "YYYY-MM-DD"}',
  stops: '[{"place": "<city>", "nights": <whole number, at least 1>, "photo"?: "<https link>"}]',
  travellers: '{"adults": <number>, "children_ages"?: [<ages>]}',
};
const firstSay = (e: z.ZodError) => {
  const i = e.issues[0];
  if (i?.message && !/^Invalid/.test(i.message)) return i.message;
  const field = String(i?.path[0] ?? "");
  const shape = ROUTE_SHAPES[field];
  return `I can't use ${i?.path.join(".") || "that"} in the route.${shape ? ` ${field} is ${shape}.` : ""}`;
};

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
  const row = kit.db.insert(route_rows).values({ seq, type: r.type!, place: r.place ?? null, nights: r.nights ?? null, depart_at: r.depart_at ?? null, arrive_at: r.arrive_at ?? null, photo: r.photo ?? null, status: "todo", updated_by: by }).returning().get() as { id: string };
  kit.emitChange("route_rows", row.id, "insert", by);
  return row.id;
};

const heldBooking = holdsBooking;

/** A stop that holds a booked thing to do is never dropped unasked: the refusal names it, or null. */
const bookedActivityAt = (kit: Pick<Kit, "db">, stop: { id: string; place: string | null }): Refused | null => {
  const a = (kit.db.select({ name: activities.name, status: activities.status }).from(activities).where(and(eq(activities.stop_id, stop.id), isNotNull(activities.booked))).all() as { name: string; status: string }[]).find((x) => x.status !== "rejected");
  return a ? { ok: false, say: `${a.name} is booked; ask the person before removing ${stop.place ?? "that stop"}.` } : null;
};
const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * Replaces the skeleton: start, a leg between each pair of places, the stops, the end. A new row that matches an old one (a
 * stop with the same place, a leg between the same two places, the start, the end) keeps the old row: its id, status, chosen
 * option, booking and times. An old row that is booked and has no match is never dropped: the whole call is refused and
 * nothing is written. Writes no transaction of its own (setRoute wraps it; the migration puts it in its own).
 */
/** The refusals set_route gives from its input alone (shape, dates, nights), before it reads the route: null when it passes. */
export function routeInputRefusal(input: unknown): Refused | null {
  const parsed = SetRouteInput.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, say: firstSay(parsed.error) };
  const { start, stops, end } = parsed.data;
  if (tripNights(start.date, end.date) < 1) return { ok: false, say: "The trip end has to be after the trip start." };
  return overrun(stops, start.date, end.date) ?? null;
}

export function setRouteIn(kit: Db & Pick<Kit, "sqlite">, input: unknown, actor: "person" | "agent", by: string, opts: { log?: boolean } = {}): { ok: true; said: string } | Refused {
  const parsed = SetRouteInput.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, say: firstSay(parsed.error) };
  const { start, stops, end, travellers } = parsed.data;
  if (tripNights(start.date, end.date) < 1) return { ok: false, say: "The trip end has to be after the trip start." };
  const over = overrun(stops, start.date, end.date);
  if (over) return over;

  type New = { type: "start" | "leg" | "stop" | "end"; place: string | null; nights: number | null; photo?: string | null; depart_at?: string; arrive_at?: string; from?: string; to?: string };
  const places = [start.place, ...stops.map((s) => s.place), end.place];
  const want: New[] = [{ type: "start", place: start.place, nights: null, depart_at: start.date }];
  stops.forEach((s, i) => {
    want.push({ type: "leg", place: null, nights: null, from: places[i], to: s.place });
    want.push({ type: "stop", place: s.place, nights: s.nights, photo: isWebUrl(s.photo) ? s.photo : null });
  });
  want.push({ type: "leg", place: null, nights: null, from: places[places.length - 2], to: end.place });
  want.push({ type: "end", place: end.place, nights: null, arrive_at: end.date });

  const old = kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[];
  const placeOf = (list: { type: string; place: string | null }[], i: number, d: -1 | 1) => list[i + d]?.place ?? null;
  // Match in order: the longest common subsequence of row keys, so a repeated place (Paris, Rome, Paris) keeps each row's own state.
  const norm = (x: string | null | undefined) => (x ?? "").trim().toLowerCase();
  const oldKeys = old.map((o, oi) => o.type === "stop" ? `stop:${norm(o.place)}` : o.type === "leg" ? `leg:${norm(placeOf(old, oi, -1))}|${norm(placeOf(old, oi, 1))}` : o.type as string);
  const newKeys = want.map((w) => w.type === "stop" ? `stop:${norm(w.place)}` : w.type === "leg" ? `leg:${norm(w.from)}|${norm(w.to)}` : w.type as string);
  // Two keys are the same row when their places are one place by name: the same name, or one known city or station group
  // (sims, waste C: "Bangalore" for "Bengaluru", a way home ending at Yelahanka), never a shared word ("Goa", "North Goa").
  // A set_route with the same places keeps every row, its options and its find.
  const sameKey = (x: string, y: string) => {
    if (x === y) return true;
    const [tx, px] = [x.slice(0, x.indexOf(":") + 1 || x.length), x.slice(x.indexOf(":") + 1)], [ty, py] = [y.slice(0, y.indexOf(":") + 1 || y.length), y.slice(y.indexOf(":") + 1)];
    if (tx !== ty || !tx) return false;
    const a = px.split("|"), b = py.split("|");
    return a.length === b.length && a.every((p, k) => sameNamedPlace(p, b[k]));
  };
  const lcs: number[][] = Array.from({ length: old.length + 1 }, () => new Array(want.length + 1).fill(0));
  for (let a = old.length - 1; a >= 0; a--) for (let b = want.length - 1; b >= 0; b--)
    lcs[a][b] = sameKey(oldKeys[a], newKeys[b]) ? lcs[a + 1][b + 1] + 1 : Math.max(lcs[a + 1][b], lcs[a][b + 1]);
  const taken = new Set<string>();
  const kept: (any | undefined)[] = new Array(want.length).fill(undefined);
  for (let a = 0, b = 0; a < old.length && b < want.length;) {
    if (sameKey(oldKeys[a], newKeys[b]) && lcs[a][b] === lcs[a + 1][b + 1] + 1) { kept[b] = old[a]; taken.add(old[a].id); a++; b++; }
    else if (lcs[a + 1][b] >= lcs[a][b + 1]) a++; else b++;
  }
  const pairs = want.map((w, i) => ({ w, o: kept[i] as any | undefined }));
  const dropped = old.filter((o) => !taken.has(o.id));
  const held = dropped.find((o) => o.type === "stop" && heldBooking(o)) ?? dropped.find(heldBooking);
  if (held) {
    const i = old.indexOf(held);
    const what = held.type === "stop" ? `${held.place} stay` : `${placeOf(old, i, -1)} to ${placeOf(old, i, 1)} leg`;
    return { ok: false, say: `${what[0].toUpperCase()}${what.slice(1)} is booked; ask the person before removing it.` };
  }
  for (const d of dropped) { if (d.type !== "stop") continue; const refusal = bookedActivityAt(kit, d); if (refusal) return refusal; }

  if (travellers) {
    const saved = setBrief(kit, { adults: travellers.adults, ...(travellers.children_ages && { children_ages: travellers.children_ages }) }, by);
    if (!saved.ok) return { ok: false, say: saved.say };
  }
  for (const d of dropped) { kit.sqlite.prepare("DELETE FROM route_rows WHERE id = ?").run(d.id); kit.emitChange("route_rows", d.id, "delete", by); }
  const now = new Date().toISOString();
  pairs.forEach(({ w, o }, i) => {
    const seq = i + 1;
    if (!o) { insertRow(kit, seq, w as Partial<RouteRow>, by); return; }
    const patch: Record<string, unknown> = { seq, place: w.place };
    if (w.type === "stop") { patch.nights = w.nights; if (w.photo) patch.photo = w.photo; }
    if (w.type === "start") patch.depart_at = w.depart_at;
    if (w.type === "end") patch.arrive_at = w.arrive_at;
    kit.sqlite.prepare(`UPDATE route_rows SET ${Object.keys(patch).map((k) => `${k} = ?`).join(", ")}, updated_at = ?, updated_by = ? WHERE id = ?`).run(...Object.values(patch) as any[], now, by, o.id);
    kit.emitChange("route_rows", o.id, "update", by);
  });
  // A booked stay whose dates moved (a new start, other nights before it) no longer fits what was booked.
  settleHeld(kit, old.map(({ prefs: _p, ...r }) => r as RouteRow), by);
  if (opts.log !== false) logChange(kit, actor, { op: "set_route", places: stops.map((s) => s.place), start: start.date, end: end.date }, by);
  return { ok: true, said: `Route saved: ${places.join(" → ")}.` };
}

/** setRouteIn in one transaction: all of it or none of it. */
export function setRoute(kit: Db & Pick<Kit, "sqlite">, input: unknown, actor: "person" | "agent", by: string, opts: { log?: boolean } = {}): { ok: true; said: string } | Refused {
  return kit.sqlite.transaction(() => setRouteIn(kit, input, actor, by, opts))();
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
  if (!parsed.success) return { ok: false, say: parsed.error.issues[0]?.path[0] === "op" ? "op is add_stop, remove_stop, set_nights, set_mode or set_stay." : firstSay(parsed.error) };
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
  // A leg that changes what it joins starts over: its choice was for another journey, and so were its options.
  const resetLeg = (id: string) => {
    touch(id, { depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, deadline_at: null });
    kit.sqlite.prepare("UPDATE candidates SET stale = 1 WHERE row_id = ?").run(id);
  };
  const resettable = (leg: RouteRow): Refused | null => heldBooking(leg) ? { ok: false, say: `The leg after ${rows[rows.indexOf(leg) - 1]?.place} is booked or being booked, so it cannot be split or joined here; ask the person.` } : null;

  if (c.op === "set_nights") {
    const s = find(rows, c.stop); if (refused(s)) return s;
    if (s.type !== "stop") return { ok: false, say: `${c.stop} is not a stop.` };
    // Planned nights are pinned, and a chosen leg moves only its two stops: with both legs chosen the nights are the legs'.
    const at = rows.indexOf(s), legIn = rows[at - 1], legOut = rows[at + 1];
    if (legIn?.type === "leg" && legIn.arrive_at && legOut?.type === "leg" && legOut.depart_at) return { ok: false, say: `${s.place}'s nights come from its chosen legs; change a leg to change them.` };
    const over = overrun(stops.map((x) => x.id === s.id ? { ...x, nights: c.nights } : x), tripStart, tripEnd);
    if (over) return over;
    kit.sqlite.transaction(() => { touch(s.id, { nights: c.nights }); settleHeld(kit, rows, by); logChange(kit, actor, { op: "set_nights", place: s.place, from: s.nights, to: c.nights }, by); })();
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
      resetLeg(leg.id);
      insertRow(kit, leg.seq + 1, { type: "stop", place: c.place, nights: c.nights }, by);
      insertRow(kit, leg.seq + 2, { type: "leg" }, by);
      settleHeld(kit, rows, by);
      logChange(kit, actor, { op: "add_stop", place: c.place, nights: c.nights, after: anchor.place }, by);
    })();
    return { ok: true, said: `Added ${c.place}, ${c.nights} night${c.nights === 1 ? "" : "s"}, after ${anchor.place}.` };
  }

  if (c.op === "set_mode") {
    const legs = rows.filter((r) => r.type === "leg");
    const ref = c.leg.toLowerCase();
    const leg = ref === "out" ? legs[0] : ref === "back" ? legs[legs.length - 1] : rows.find((r) => r.id === c.leg && r.type === "leg");
    if (!leg) return { ok: false, say: "leg is out, back or a leg's row id." };
    const which = leg === legs[0] ? "The way out" : leg === legs[legs.length - 1] ? "The way back" : "That leg";
    if (heldBooking(leg)) return { ok: false, say: `${which} is booked: its booking says how it goes.` };
    const word = { fly: "by air", train: "by train", bus: "by bus", drive: "by road", ferry: "by ferry" }[c.mode];
    if (leg.mode !== c.mode) kit.sqlite.transaction(() => {
      // Options found for another way no longer fit: set aside, and the leg is found again its own way.
      const reset = leg.status === "options" || leg.status === "no_answer" ? { status: "todo", none_found: null, none_found_for: null } : {};
      touch(leg.id, { mode: c.mode, ...reset });
      if (Object.keys(reset).length) kit.sqlite.prepare("UPDATE candidates SET stale = 1 WHERE row_id = ?").run(leg.id);
      logChange(kit, actor, { op: "set_mode", leg: leg.id, mode: c.mode }, by);
    })();
    return { ok: true, said: `${which} is ${word}.` };
  }

  if (c.op === "set_stay") {
    const st = find(rows, c.stop); if (refused(st)) return st;
    if (st.type !== "stop") return { ok: false, say: `${c.stop} is not a stop.` };
    if (c.stay === "own") {
      // A stay chosen or booked is the family's: never set aside here.
      if (st.booking_id || st.chosen_id || ["done", "booking", "clash", "book"].includes(st.status)) return { ok: false, say: `${st.place} has a stay chosen or booked, so it stays as it is; ask the person.` };
      kit.sqlite.transaction(() => {
        touch(st.id, { mode: "own", status: "todo", none_found: null, none_found_for: null, deadline_at: null });
        // Its options are kept, set aside: none shows while they stay with family.
        kit.sqlite.prepare("UPDATE candidates SET stale = 1 WHERE row_id = ?").run(st.id);
        logChange(kit, actor, { op: "set_stay", place: st.place, stay: "own" }, by);
      })();
      return { ok: true, said: `${st.place}: staying with family, no stay to book.` };
    }
    if ((st.mode as string | null) === "own") kit.sqlite.transaction(() => { touch(st.id, { mode: null, status: "todo" }); logChange(kit, actor, { op: "set_stay", place: st.place, stay: "book" }, by); })();
    return { ok: true, said: `${st.place}: a stay to book.` };
  }

  const s = find(rows, c.stop); if (refused(s)) return s;
  if (s.type !== "stop") return { ok: false, say: `${c.stop} is not a stop.` };
  if (heldBooking(s)) return { ok: false, say: `${s.place} has a booking or is being booked, so it cannot be removed here; ask the person.` };
  const holdsActivity = bookedActivityAt(kit, s); if (holdsActivity) return holdsActivity;
  const at = rows.indexOf(s), before = rows[at - 1], after = rows[at + 1];
  const blocked = resettable(before) ?? resettable(after); if (blocked) return blocked;
  kit.sqlite.transaction(() => {
    kit.sqlite.prepare("DELETE FROM route_rows WHERE id IN (?, ?)").run(s.id, after.id);
    kit.emitChange("route_rows", s.id, "delete", by); kit.emitChange("route_rows", after.id, "delete", by);
    resetLeg(before.id);
    for (const r of rows.slice(at + 2)) touch(r.id, { seq: r.seq - 2 });
    settleHeld(kit, rows, by);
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

/** The trip's own route: none while the route is still the sample trip's (its rows are samples until a real route is set). */
export function tripRoute(kit: Db & Pick<Kit, "sqlite">): RouteRow[] {
  const samples = new Set((kit.sqlite.query("SELECT row_id FROM _samples WHERE table_name = 'route_rows'").all() as { row_id: string }[]).map((r) => r.row_id));
  const rows = read(kit);
  return rows.some((r) => samples.has(r.id)) ? [] : rows;
}

/**
 * New trip dates in the brief move the route with them (live 35895), only when the route had the brief's old dates, holds
 * nothing planned for them (no row booked or being booked, no leg with times) and the trip keeps its length: the start and end
 * move, and every stop with them (stops are laid from the start by their nights). Another length: "length_changed".
 */
export function followBriefDates(kit: Db & Pick<Kit, "sqlite">, before: { start_date?: string | null; end_date?: string | null } | null, after: { start_date?: string | null; end_date?: string | null } | null, by: string): "moved" | "length_changed" | null {
  if (!after?.start_date || !after.end_date) return null;
  if (before?.start_date === after.start_date && before?.end_date === after.end_date) return null;
  const rows = tripRoute(kit);
  const start = rows.find((r) => r.type === "start"), end = rows.find((r) => r.type === "end");
  if (!start || !end) return null;
  if (rows.some((r) => heldBooking(r) || (r.type === "leg" && (r.depart_at || r.arrive_at)))) return null;
  const from = (start.depart_at ?? start.arrive_at ?? "").slice(0, 10), to = (end.arrive_at ?? end.depart_at ?? "").slice(0, 10);
  if (from === after.start_date && to === after.end_date) return null;
  // Only a route that had the brief's dates follows its new ones: a first brief, or one given other dates than the route's
  // (a stay's last night, the travel running a day on), never moves it.
  if (before?.start_date !== from || before?.end_date !== to) return null;
  // A trip of another length keeps its route (review TP-1): the stops' nights would no longer fit. The new dates are asked back
  // and the route is set again through set_route, whose own checks decide.
  if (tripNights(after.start_date, after.end_date) !== tripNights(from, to)) return "length_changed";
  const now = new Date().toISOString();
  kit.sqlite.prepare("UPDATE route_rows SET depart_at = ?, arrive_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(after.start_date, now, by, start.id);
  kit.sqlite.prepare("UPDATE route_rows SET arrive_at = ?, depart_at = NULL, updated_at = ?, updated_by = ? WHERE id = ?").run(after.end_date, now, by, end.id);
  kit.emitChange("route_rows", start.id, "update", by);
  kit.emitChange("route_rows", end.id, "update", by);
  logChange(kit, by.startsWith("agent:") ? "agent" : "person", { op: "dates", start: after.start_date, end: after.end_date }, by);
  return "moved";
}
