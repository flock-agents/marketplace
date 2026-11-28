import { travelLine, toMin, fromMin } from "./lines";
import type { Point } from "../search/travel";

export type Part = "morning" | "afternoon" | "evening";
/** Opening hours by weekday ("mon".."sun"): [open, close] or null when closed that day. A missing day, or no object, means unknown. */
export type Opening = Partial<Record<"mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun", [string, string] | null>>;
export type PlaceActivity = {
  id: string; name: string; lat?: number | null; lng?: number | null;
  day?: string | null; start?: string | null; end?: string | null; duration_min?: number | null;
  opening?: Opening | null; ticket?: "none" | "timed" | "sells_out" | null;
  state?: string | null; booked?: string | null;
};
export type Placement = { start: string; end: string; day?: string; replaces?: string; addsMinutes: number; label: string };

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const weekday = (d: string) => WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()];
const longDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const WINDOW: Record<Part | "all", [number, number]> = { morning: [9 * 60, 12 * 60 + 30], afternoon: [12 * 60 + 30, 18 * 60], evening: [18 * 60, 22 * 60], all: [9 * 60, 22 * 60] };
const DINNER = 19 * 60 + 30;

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
const endOf = (x: PlaceActivity) => (x.end ? toMin(x.end) : toMin(x.start!) + (x.duration_min ?? 90));
const partName = (p: Part | null) => p ?? "";

/** Where an activity can go on a day: at most 3 choices, never moving an item the person kept or booked. */
export function placements(a: PlaceActivity, day: string, part: Part | null, dayItems: PlaceActivity[], stay: Point | null): Placement[] {
  const dur = a.duration_min ?? 90;
  const out: Placement[] = [];
  const h = hours(a, day);
  const [w0, w1] = WINDOW[part ?? "all"];
  const others = dayItems.filter((x) => x.id !== a.id && timed(x)).sort((x, y) => toMin(x.start!) - toMin(y.start!));
  const [lo, hi] = h === "closed" ? [1, 0] : h === "unknown" ? [w0, w1] : [Math.max(w0, h[0]), Math.min(w1, h[1])];
  const label = (base: string) => (h === "unknown" ? `${base} · hours unknown` : base);

  if (lo < hi) {
    // Anchor points: the day's start (stay) and the end of each item.
    const anchors: Array<{ from: number; prev: PlaceActivity | null }> = [{ from: lo, prev: null }, ...others.map((x) => ({ from: endOf(x), prev: x }))];
    const fits: Array<Placement & { score: number }> = [];
    for (const an of anchors) {
      const prevPt = an.prev ? pt(an.prev) : stay;
      const here = pt(a);
      const t = prevPt && here ? travelLine(prevPt, here) : null;
      const start = Math.max(lo, an.from + (an.prev && t ? t.minutes : 0));
      const end = start + dur;
      if (end > hi) continue;
      const next = others.find((x) => toMin(x.start!) >= (an.prev ? endOf(an.prev) : 0) && x !== an.prev);
      const tNext = next && pt(next) && here ? travelLine(here, pt(next)!) : null;
      if (next && end + (tNext?.minutes ?? 0) > toMin(next.start!)) continue;
      if (!next && false) continue;
      if (others.some((x) => start < endOf(x) && end > toMin(x.start!))) continue;
      const adds = (t?.minutes ?? 0) + (tNext?.minutes ?? 0) - (an.prev && next && pt(an.prev) && pt(next) ? travelLine(pt(an.prev)!, pt(next)!).minutes : 0);
      const mode = t ? (t.mode === "walk" ? "walk" : "tram") : "";
      const base = an.prev
        ? `After ${an.prev.name} at ${fromMin(start)}${t ? ` · adds a ${Math.max(0, adds)} min ${mode}` : ""}`
        : `${longDay(day)} ${partName(part) || "day"} · free`;
      fits.push({ start: fromMin(start), end: fromMin(end), day, addsMinutes: Math.max(0, adds), label: label(base), score: Math.max(0, adds) });
    }
    fits.sort((x, y) => x.score - y.score);
    for (const f of fits.slice(0, 2)) { const { score, ...p } = f; out.push(p); }
  }

  if (!out.length && lo < hi) {
    // Taken: offer to replace what is there, unless the person kept or booked it.
    for (const x of others) {
      if (out.length >= 2) break;
      if (x.state === "kept" || x.booked) continue;
      if (toMin(x.start!) >= hi || endOf(x) <= lo) continue;
      const s = toMin(x.start!);
      out.push({ start: fromMin(s), end: fromMin(s + dur), day, replaces: x.id, addsMinutes: 0, label: label(`Instead of ${x.name}`) });
    }
  }

  // Another day: the same part, the next day it is open.
  let d = day;
  for (let k = 0; k < 7 && out.length < 3; k++) {
    d = nextDay(d);
    const hh = hours(a, d);
    if (hh === "closed") continue;
    const s = hh === "unknown" ? w0 : Math.max(w0, hh[0]);
    const e = s + dur;
    if (hh !== "unknown" && e > Math.min(w1, hh[1])) continue;
    out.push({ start: fromMin(s), end: fromMin(e), day: d, addsMinutes: 0, label: `${longDay(d)} ${partName(part) || "day"} · free${hh === "unknown" ? " · hours unknown" : ""}` });
    break;
  }
  return out.slice(0, 3);
}
