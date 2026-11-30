import { travelLine } from "./lines";
import { toMin, fromMin } from "./time";
import type { Point } from "../search/travel";

export type Part = "morning" | "afternoon" | "evening";
/** Opening hours by weekday ("mon".."sun"): [open, close] or null when closed that day. A missing day, or no object, means unknown. */
export type Opening = Partial<Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string] | null>>;
export type PlaceActivity = {
  id: string; name: string; lat?: number | null; lng?: number | null;
  day?: string | null; start?: string | null; end?: string | null; duration_min?: number | null;
  opening?: Opening | null; ticket?: "none" | "timed" | "sells_out" | null;
  /** suggested | approved | kept | rejected. */
  status?: string | null; booked?: string | null;
  /** When it is best (the agent says so): it bounds where the app starts it, unless the person picks a part of the day. */
  best_time?: BestTime | null;
};
export type BestTime = "morning" | "afternoon" | "evening" | "sunset" | "any";
export const BEST_TIMES: BestTime[] = ["morning", "afternoon", "evening", "sunset", "any"];
export type Placement = { start: string; end: string; day?: string; replaces?: string; addsMinutes: number; label: string };
export type OtherDay = { day: string; items: PlaceActivity[] };

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const weekday = (d: string) => WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()];
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
/** The part of the day bounds where an activity STARTS; its end runs on to the opening close, the next item and DAY_END. */
const START_WINDOW: Record<Part | "all", [number, number]> = { morning: [9 * 60, 12 * 60 + 30], afternoon: [12 * 60 + 30, 18 * 60], evening: [18 * 60, 22 * 60], all: [9 * 60, 22 * 60] };
const DAY_END = 22 * 60;
const DINNER = 19 * 60 + 30;
/** Where a best time lets an activity start (owner 2026-11-29): morning 08-12, afternoon 12-17, evening 17-22. */
const BEST_WINDOW: Record<"morning" | "afternoon" | "evening", [number, number]> = { morning: [8 * 60, 12 * 60], afternoon: [12 * 60, 17 * 60], evening: [17 * 60, 22 * 60] };
const SUNSET_LEAD = 45, SUNSET_FALLBACK_START = 17 * 60 + 30, SUNSET_SLACK = 10;

/**
 * Sunset in local solar time (minutes after midnight) from latitude and date: the sunrise equation with the sun's
 * declination for the day of the year and the equation of time; no network. It is solar time, not the clock: a place far
 * from its time zone's meridian can be off by up to about an hour. Polar day or night clamp to 24:00 or 12:00.
 */
export function sunsetAt(lat: number, day: string): number {
  const d = new Date(`${day}T12:00:00Z`);
  const n = Math.round((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000) + 1;
  const g = (2 * Math.PI / 365) * (n - 1);
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const eot = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const phi = (lat * Math.PI) / 180;
  const cosH = (Math.cos((90.833 * Math.PI) / 180) - Math.sin(phi) * Math.sin(decl)) / (Math.cos(phi) * Math.cos(decl));
  const h = cosH <= -1 ? Math.PI : cosH >= 1 ? 0 : Math.acos(cosH);
  return 12 * 60 + (h * 180 / Math.PI) * 4 - eot;
}

/** The start window a best time gives on a day, or null (none, "any": the part's own window). */
export function bestWindow(a: PlaceActivity, day: string, stay: Point | null): [number, number] | null {
  const b = a.best_time;
  if (!b || b === "any") return null;
  if (b !== "sunset") return BEST_WINDOW[b];
  const lat = a.lat ?? stay?.lat ?? null;
  const at = lat == null ? SUNSET_FALLBACK_START : Math.round(sunsetAt(lat, day)) - SUNSET_LEAD;
  return [at - SUNSET_SLACK, at + SUNSET_SLACK + 1];
}

const hours = (a: PlaceActivity, day: string): "closed" | "unknown" | [number, number] => {
  const h = a.opening?.[weekday(day)];
  if (a.opening == null || h === undefined) return "unknown";
  return h === null ? "closed" : [toMin(h[0]), toMin(h[1])];
};

export function flags(a: PlaceActivity, day: string): string[] {
  const f: string[] = [];
  const h = hours(a, day);
  if (h === "closed") f.push("closed that day");
  if (h === "unknown") f.push("hours unknown");
  if (a.ticket === "timed") f.push("needs a timed ticket");
  if (a.ticket === "sells_out") f.push("sells out");
  if (a.start && (a.end ? toMin(a.end) : toMin(a.start) + (a.duration_min ?? 90)) > DINNER) f.push("runs past dinner");
  return f;
}

const pt = (p: { lat?: number | null; lng?: number | null } | null | undefined): Point | null => (p && p.lat != null && p.lng != null ? { lat: p.lat, lng: p.lng } : null);
const timed = (x: PlaceActivity) => !!x.start;
const startOf = (x: PlaceActivity) => toMin(x.start!);
const endOf = (x: PlaceActivity) => (x.end ? toMin(x.end) : startOf(x) + (x.duration_min ?? 90));
const minutes = (a: PlaceActivity | null, b: PlaceActivity | null) => (a && b && pt(a) && pt(b) ? travelLine(pt(a)!, pt(b)!).minutes : 0);
export const ceil5 = (m: number) => Math.ceil(m / 5) * 5;
const overlaps = (items: PlaceActivity[], s: number, e: number) => items.some((x) => s < endOf(x) && e > startOf(x));

/** Free fits on one day, cheapest first (by extra travel), one per start time. */
function freeFits(a: PlaceActivity, day: string, part: Part | null, items: PlaceActivity[], stay: Point | null = null): Placement[] {
  const dur = a.duration_min ?? 90;
  const h = hours(a, day);
  if (h === "closed") return [];
  // A part the person picks wins; else the activity's best time; else the whole day.
  const [w0, w1] = part ? START_WINDOW[part] : bestWindow(a, day, stay) ?? START_WINDOW.all;
  const sunset = !part && a.best_time === "sunset";
  const open = h === "unknown" ? 0 : h[0], close = h === "unknown" ? DAY_END : Math.min(h[1], DAY_END);
  const sorted = items.filter(timed).sort((x, y) => startOf(x) - startOf(y));
  const suffix = h === "unknown" ? " · hours unknown" : "";
  const seen = new Set<number>();
  const fits: Array<Placement & { score: number }> = [];
  const anchors: Array<PlaceActivity | null> = [null, ...sorted];
  for (const prev of anchors) {
    // Not before the one before ends and the way here is done, on a 5-minute mark.
    const from = prev ? ceil5(endOf(prev) + minutes(prev, a)) : 0;
    // A sunset start aims at its time (the window's middle), never earlier than it can be.
    let s = Math.max(sunset ? Math.round((w0 + w1 - 1) / 2) : w0, open, from);
    // Never before the way from anything that ended earlier is done (not only the anchor: the first candidate has none).
    for (let k = 0; k < 3; k++) {
      const lead = sorted.filter((x) => endOf(x) <= s).reduce((m, x) => Math.max(m, ceil5(endOf(x) + minutes(x, a))), 0);
      if (lead <= s) break;
      s = lead;
    }
    const e = s + dur;
    if (s >= w1 || e > close || seen.has(s) || overlaps(sorted, s, e)) continue;
    const next = sorted.find((x) => startOf(x) >= e && x !== prev) ?? null;
    if (next && e + minutes(a, next) > startOf(next)) continue;
    seen.add(s);
    const adds = prev ? Math.max(0, minutes(prev, a) + minutes(a, next) - minutes(prev, next)) : 0;
    const t = prev && pt(prev) && pt(a) ? travelLine(pt(prev)!, pt(a)!) : null;
    const base = prev
      ? `After ${prev.name} at ${fromMin(s)}${t ? ` · adds a ${adds} min ${t.mode === "walk" ? "walk" : "cab ride"}` : ""}`
      : `${longDay(day)} ${part ?? "day"} · free`;
    fits.push({ start: fromMin(s), end: fromMin(e), day, addsMinutes: adds, label: base + suffix, score: adds });
  }
  return fits.sort((x, y) => x.score - y.score).map(({ score, ...p }) => p);
}

/** Where an activity can go on a day: at most 3 choices, never moving an item the person kept or booked. Another day is offered only from `otherDays`, where its part is checked free. */
export function placements(a: PlaceActivity, day: string, part: Part | null, dayItems: PlaceActivity[], stay: Point | null, otherDays: OtherDay[] = []): Placement[] {
  const items = dayItems.filter((x) => x.id !== a.id);
  const out: Placement[] = freeFits(a, day, part, items, stay).slice(0, 2);

  if (!out.length) {
    const dur = a.duration_min ?? 90;
    const h = hours(a, day);
    if (h !== "closed") {
      const [w0, w1] = part ? START_WINDOW[part] : bestWindow(a, day, stay) ?? START_WINDOW.all;
      const open = h === "unknown" ? 0 : h[0], close = h === "unknown" ? DAY_END : Math.min(h[1], DAY_END);
      const sorted = items.filter(timed).sort((x, y) => startOf(x) - startOf(y));
      for (const x of sorted) {
        if (out.length >= 2) break;
        if (x.status === "kept" || x.booked) continue;
        const s = startOf(x), e = s + dur;
        if (s < Math.max(w0, open) || s >= w1 || e > close) continue;
        const rest = sorted.filter((y) => y !== x);
        if (overlaps(rest, s, e)) continue;
        const prev = [...rest].reverse().find((y) => startOf(y) < s) ?? null, next = rest.find((y) => startOf(y) >= s) ?? null;
        const adds = Math.max(0, minutes(prev, a) + minutes(a, next) - minutes(prev, x) - minutes(x, next));
        out.push({ start: fromMin(s), end: fromMin(e), day, replaces: x.id, addsMinutes: adds, label: `Instead of ${x.name}${h === "unknown" ? " · hours unknown" : ""}` });
      }
    }
  }

  for (const o of otherDays) {
    if (out.length >= 3) break;
    const fit = freeFits(a, o.day, part, o.items.filter((x) => x.id !== a.id), stay)[0];
    if (fit) { out.push(fit); break; }
  }
  return out.slice(0, 3);
}
