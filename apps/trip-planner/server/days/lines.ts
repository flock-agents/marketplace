import { kmBetween, type Point } from "../search/travel";
import type { RouteRow } from "../route/types";
import { toMin, fromMin } from "./time";
import { stopDates } from "../route/nights";

/** The kit's DayPlanItem shape (Flock's UI kit, which the server cannot import). */
export type DayLine =
  | { type: "activity"; id: string; time: string; end?: string; title: string; kind?: string; caption?: string; meta?: string; image?: string; state?: "set" | "suggested"; booked?: string }
  | { type: "move"; id: string; text: string; icon?: string }
  | { type: "point"; id: string; time: string; text: string; icon?: string }
  | { type: "slot"; id: string; time: string; text: string }
  | { type: "day"; id: string; title: string; caption?: string };

const WALK_KMH = 4.5, WALK_DETOUR = 1.3, WALK_MAX_M = 1500, TRANSIT_KMH = 20, TRANSIT_WAIT = 8;

/** Under 1500 m straight line a walk (4.5 km/h x 1.3), else transit, an estimate. */
export function travelLine(a: Point, b: Point): { mode: "walk" | "transit"; minutes: number; text: string } {
  const km = kmBetween(a, b);
  if (km * 1000 < WALK_MAX_M) {
    const minutes = Math.max(1, Math.round((km * WALK_DETOUR / WALK_KMH) * 60));
    return { mode: "walk", minutes, text: `Walk · ${minutes} min` };
  }
  const minutes = Math.round(TRANSIT_WAIT + (km * WALK_DETOUR / TRANSIT_KMH) * 60);
  return { mode: "transit", minutes, text: `Transit · ${minutes} min (estimate)` };
}

export { toMin, fromMin };

export type DayActivity = {
  id: string; name: string; kind?: string | null; lat?: number | null; lng?: number | null;
  day: string | null; start: string | null; end: string | null; duration_min?: number | null;
  status?: string | null; booked?: string | null; stop_id?: string | null;
};

export type DayLinesInput = {
  stopId: string;
  rows: RouteRow[];
  tripStart: string;
  tripEnd: string;
  /** The booked or chosen stay for this stop. */
  stay: { name: string; lat?: number | null; lng?: number | null } | null;
  activities: DayActivity[];
};

const DAY = 86_400_000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const heading = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const hhmm = (iso: string | null | undefined) => (iso && iso.length > 10 ? iso.slice(11, 16) : null);
const GAP_MIN = 90;
const DAY_START = 9 * 60, DAY_END = 22 * 60;

/** One stop's days as timeline lines: arrival, check-in, the day's activities with travel between, free gaps of 90 min or more as slots, check-out, departure. */
export function dayLines(inp: DayLinesInput): DayLine[] {
  const span = stopDates(inp.rows, inp.tripStart, inp.tripEnd)[inp.stopId];
  if (!span) return [];
  const list = [...inp.rows].sort((a, b) => a.seq - b.seq);
  const i = list.findIndex((r) => r.id === inp.stopId);
  const legIn = list[i - 1]?.type === "leg" ? list[i - 1] : null;
  const legOut = list[i + 1]?.type === "leg" ? list[i + 1] : null;
  const stayName = inp.stay?.name ?? list[i].place ?? "the stay";
  const stayPt: Point | null = inp.stay?.lat != null && inp.stay?.lng != null ? { lat: inp.stay.lat, lng: inp.stay.lng } : null;
  const out: DayLine[] = [];
  let n = 0;
  const id = (p: string) => `${inp.stopId}:${p}:${n++}`;

  for (let d = span.from; d <= span.to; d = addDays(d, 1)) {
    const first = d === span.from, last = d === span.to;
    out.push({ type: "day", id: id("day"), title: heading(d), ...(first ? { caption: "arrive" } : last ? { caption: "leave" } : {}) });
    const events: Array<{ at: number; line: DayLine; end?: number; point?: Point }> = [];
    if (first) {
      const at = toMin(hhmm(legIn?.arrive_at) ?? "12:00");
      events.push({ at, line: { type: "point", id: id("arrive"), time: fromMin(at), text: list[i].place ? `Arrive in ${list[i].place}` : "Arrive", icon: "arrive" } });
      const ci = at + 60;
      events.push({ at: ci, line: { type: "point", id: id("in"), time: fromMin(ci), text: `Check in, ${stayName}`, icon: "bed" } });
    }
    if (last) {
      const dep = toMin(hhmm(legOut?.depart_at) ?? "12:00");
      const co = Math.max(0, dep - 150);
      events.push({ at: co, line: { type: "point", id: id("out"), time: fromMin(co), text: `Check out, ${stayName}`, icon: "bed" } });
      events.push({ at: dep, line: { type: "point", id: id("dep"), time: fromMin(dep), text: "Depart", icon: "depart" } });
    }
    // An activity with its own stop shows only there (a travel day is in two cities); one without, or whose stop is no longer on
    // the route, by its day.
    const own = (x: DayActivity) => (x.stop_id && list.some((r) => r.type === "stop" && r.id === x.stop_id) ? x.stop_id : null);
    for (const a of inp.activities.filter((x) => x.day === d && x.start && (!own(x) || own(x) === inp.stopId))) {
      const s = toMin(a.start!), e = a.end ? toMin(a.end) : s + (a.duration_min ?? 90);
      events.push({ at: s, end: e, point: a.lat != null && a.lng != null ? { lat: a.lat, lng: a.lng } : undefined,
        line: { type: "activity", id: a.id, time: a.start!, end: fromMin(e), title: a.name, ...(a.kind && { kind: a.kind }), state: a.status === "suggested" ? "suggested" : "set", ...(a.booked && { booked: a.booked }) } });
    }
    events.sort((x, y) => x.at - y.at);
    let prevEnd: number | null = first ? null : DAY_START;
    let prevAct: (typeof events)[number] | null = null;
    for (const ev of events) {
      const isDepart = ev.line.type === "point" && ev.line.text === "Depart";
      if (prevEnd != null && !isDepart && ev.at - prevEnd >= GAP_MIN) {
        out.push({ type: "slot", id: id("slot"), time: fromMin(prevEnd), text: `Free until ${fromMin(ev.at)}` });
      }
      const isAct = ev.line.type === "activity";
      // Between two activities; from the stay to the first one; from the last one back to the stay (check-out, departure).
      if (isAct && ev.point) {
        const from = prevAct ? prevAct.point : stayPt;
        if (from) out.push({ type: "move", id: id("move"), text: travelLine(from, ev.point).text });
      } else if (ev.line.type === "point" && /^(Check out|Depart)/.test(ev.line.text) && prevAct?.point && stayPt) {
        out.push({ type: "move", id: id("move"), text: travelLine(prevAct.point, stayPt).text });
      }
      out.push(ev.line);
      prevEnd = ev.end ?? ev.at;
      prevAct = isAct ? ev : null;
    }
    if (prevAct?.point && stayPt && !last) out.push({ type: "move", id: id("move"), text: travelLine(prevAct.point, stayPt).text });
    if (!events.length) out.push({ type: "slot", id: id("slot"), time: fromMin(DAY_START), text: "Free day" });
    else if (!last && prevEnd != null && DAY_END - prevEnd >= GAP_MIN) out.push({ type: "slot", id: id("slot"), time: fromMin(prevEnd), text: "Free evening" });
  }
  return out;
}
