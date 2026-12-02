// What the days code needs from the database: one stop's span, its stay, and the city's activities by day.
import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { route_rows } from "../db/schema";
import { candidates, activities } from "../search/schema";
import { stopDates, tripSpan } from "../route/nights";
import type { RouteRow } from "../route/types";
import type { PlaceActivity, OtherDay, Opening } from "./place";

type Db = Pick<Kit, "db">;
const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export type ActivityRow = PlaceActivity & { place?: string | null; why?: string | null; photo?: string | null; kind?: string | null; stop_id?: string | null };

export const routeRowsOf = (kit: Db): RouteRow[] =>
  (kit.db.select().from(route_rows).orderBy(asc(route_rows.seq)).all() as any[]).map(({ prefs: _p, ...r }) => r as RouteRow);

const parseOpening = (s: unknown): Opening | null => { try { return s ? (JSON.parse(String(s)) as Opening) : null; } catch { return null; } };

/** Activities that are on the list (not rejected), with their opening hours parsed. */
export function activityRows(kit: Db): ActivityRow[] {
  return (kit.db.select().from(activities).all() as any[]).filter((a) => a.status !== "rejected").map((a) => ({ ...a, opening: parseOpening(a.opening) }));
}

export type StopData = { rows: RouteRow[]; stop: RouteRow; from: string; to: string; tripStart: string; tripEnd: string; days: string[]; stay: { name: string; lat: number | null; lng: number | null } | null };

/** One stop with its days and its chosen stay, or null when the id is not a stop (or the route has no dates). */
export function stopData(kit: Db, stopId: string): StopData | null {
  const rows = routeRowsOf(kit);
  const stop = rows.find((r) => r.id === stopId && r.type === "stop");
  const { from: tripStart, to: tripEnd } = tripSpan(rows);
  if (!stop || !tripStart || !tripEnd) return null;
  const span = stopDates(rows, tripStart, tripEnd)[stopId];
  if (!span) return null;
  const days: string[] = [];
  for (let d = span.from; d <= span.to; d = addDays(d, 1)) days.push(d);
  const c = stop.chosen_id ? (kit.db.select().from(candidates).where(eq(candidates.id, stop.chosen_id)).get() as any) : null;
  return { rows, stop, from: span.from, to: span.to, tripStart, tripEnd, days, stay: c?.name ? { name: c.name, lat: c.lat ?? null, lng: c.lng ?? null } : null };
}

/** The stop whose days include `day`. */
export function stopOfDay(kit: Db, day: string): StopData | null {
  for (const s of routeRowsOf(kit).filter((r) => r.type === "stop")) {
    const d = stopData(kit, s.id);
    if (d?.days.includes(day)) return d;
  }
  return null;
}

/** The timed activities on one day, and the same for the stop's other days (for an offer on another day). */
export const itemsOn = (all: ActivityRow[], day: string) => all.filter((a) => a.day === day && a.start);
export const otherDaysOf = (all: ActivityRow[], days: string[], not: string): OtherDay[] => days.filter((d) => d !== not).map((d) => ({ day: d, items: itemsOn(all, d) }));

const clockOf = (iso: string | null | undefined) => (iso && iso.length > 10 ? iso.slice(11, 16) : null);

/**
 * The stop an activity on `day` at `start` belongs to: `prefer` when its days hold the day; else the only stop whose days
 * hold it. A travel day is in two stops: before the leg's departure it is the earlier stop's, from its arrival the later
 * one's; with no times to tell, null.
 */
export function stopForActivity(kit: Db, day: string, start: string | null, prefer: string | null): string | null {
  const rows = routeRowsOf(kit);
  const { from, to } = tripSpan(rows);
  if (!from || !to) return prefer;
  const spans = stopDates(rows, from, to);
  const holding = rows.filter((r) => r.type === "stop" && spans[r.id] && day >= spans[r.id].from && day <= spans[r.id].to);
  if (prefer && holding.some((r) => r.id === prefer)) return prefer;
  if (holding.length === 1) return holding[0].id;
  if (holding.length !== 2 || !start) return null;
  const leg = rows[rows.indexOf(holding[0]) + 1];
  if (leg?.type !== "leg") return null;
  const dep = leg.depart_at?.slice(0, 10) === day ? clockOf(leg.depart_at) : null;
  const arr = leg.arrive_at?.slice(0, 10) === day ? clockOf(leg.arrive_at) : null;
  if (dep && start < dep) return holding[0].id;
  if (arr && start >= arr) return holding[1].id;
  return null;
}

/** Placed activities from before stops were stored get their stop where the day tells it without doubt. Run at app start. */
export function backfillActivityStops(kit: Pick<Kit, "db" | "emitChange">): number {
  let n = 0;
  for (const a of kit.db.select().from(activities).where(and(isNull(activities.stop_id), isNotNull(activities.day))).all() as any[]) {
    const stopId = stopForActivity(kit, a.day, a.start ?? null, null);
    if (!stopId) continue;
    kit.db.update(activities).set({ stop_id: stopId } as any).where(eq(activities.id, a.id)).run();
    kit.emitChange("activities", a.id, "update", "app:backfill");
    n++;
  }
  return n;
}
