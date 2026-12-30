// Task 19: a placed thing to do moved to another time (the card's time editor, or a drag onto a free time or between two cards).
// The checks are the ones placing uses: the day is the stop's, its opening hours, nothing else at that time, the way from the
// thing before and to the thing after, and the stay (after check-in on the arrival day, before check-out on the leaving day).
import { travelLine } from "./lines";
import { toMin, fromMin, endMin, clockOf, openSpan, DAY_MIN, LATEST } from "./time";
import type { Opening, PlaceActivity } from "./place";

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const PLURAL = { sun: "Sundays", mon: "Mondays", tue: "Tuesdays", wed: "Wednesdays", thu: "Thursdays", fri: "Fridays", sat: "Saturdays" } as const;
const weekday = (d: string) => WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()];
const CHECK_IN_AFTER = 60, CHECK_OUT_BEFORE = 150; // as the days' lines draw them (lines.ts)

export interface AtInput {
  a: Pick<PlaceActivity, "id" | "name" | "lat" | "lng"> & { opening?: Opening | null };
  day: string; start: string;
  /** HH:MM on the same day, or minutes from the day's start when it may be past midnight (a kept length, or a thing that already runs past it). */ end: string | number;
  /** The other timed things on that day. */ items: (Pick<PlaceActivity, "id" | "name" | "start" | "end" | "duration_min" | "lat" | "lng">)[];
  days: string[]; firstDay: string; lastDay: string;
  /** The leg in's arrival and the leg out's departure, HH:MM, when known. */ arriveAt?: string | null; departAt?: string | null;
}

/** The way between two things in minutes (the days' travel lines' estimate); 0 when either has no point. */
export const travelMinutes = (x: { lat?: number | null; lng?: number | null }, y: { lat?: number | null; lng?: number | null }) =>
  x.lat != null && x.lng != null && y.lat != null && y.lng != null ? travelLine({ lat: x.lat, lng: x.lng }, { lat: y.lat, lng: y.lng }).minutes : 0;
const way = travelMinutes;

/** Whether the thing fits at {day, start, end}; when not, the plain sentence its card shows. */
export function checkAt(o: AtInput): { ok: true } | { ok: false; say: string } {
  const no = (say: string) => ({ ok: false as const, say });
  if (!o.days.includes(o.day)) return no("That day is not in this stop.");
  const s = toMin(o.start), e = typeof o.end === "number" ? o.end : toMin(o.end);
  if (e <= s) return no("The end is before the start.");
  if (e > LATEST && typeof o.end !== "number") return no("That runs past midnight.");
  const wd = weekday(o.day);
  const h = o.a.opening?.[wd], lastNight = o.a.opening?.[WEEK[(WEEK.indexOf(wd) + 6) % 7]];
  const within = (hours: [string, string], from: number, to: number) => { const [open, close] = openSpan(hours); return from >= open && to <= close; };
  // The small hours belong to the evening before, when that place was still open then.
  if (!(lastNight && within(lastNight, s + DAY_MIN, e + DAY_MIN))) {
    if (h === null) return no(`Closed on ${PLURAL[wd]}.`);
    if (h && !within(h, s, e)) return no(`Open ${h[0]}–${h[1]} on ${PLURAL[wd]}.`);
  }
  if (o.day === o.firstDay && o.arriveAt) {
    const ci = toMin(o.arriveAt) + CHECK_IN_AFTER;
    if (s < ci) return no(`You arrive at ${o.arriveAt} and check in at ${fromMin(ci)} that day.`);
  }
  if (o.day === o.lastDay && o.departAt) {
    const co = Math.max(0, toMin(o.departAt) - CHECK_OUT_BEFORE);
    if (e > co) return no(`Check-out is at ${fromMin(co)} that day.`);
  }
  const others = o.items.filter((x) => x.id !== o.a.id && x.start).map((x) => ({ ...x, s: toMin(x.start!), e: endMin(x) }))
    .sort((x, y) => x.s - y.s);
  const hit = others.find((x) => s < x.e && e > x.s);
  if (hit) return no(`Clashes with ${hit.name} ${fromMin(hit.s)}–${hit.end || clockOf(hit.e)}.`);
  // The one that ended last: a short thing may have started later inside a longer one.
  const prev = others.filter((x) => x.e <= s).reduce<(typeof others)[number] | null>((last, x) => (!last || x.e >= last.e ? x : last), null);
  if (prev) { const m = way(prev, o.a); if (prev.e + m > s) return no(`Too soon after ${prev.name}: it ends at ${fromMin(prev.e)} and the way takes ${m} min.`); }
  const next = others.find((x) => x.s >= e);
  if (next) { const m = way(o.a, next); if (e + m > next.s) return no(`Too close to ${next.name} at ${fromMin(next.s)}: the way takes ${m} min.`); }
  return { ok: true };
}

const DAY_SHORT = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");
/** What a moved ticket's card says: the time it was bought for. */
export const ticketNote = (heldFor: string) => { const [d, t] = heldFor.split(" "); return `Your ticket is for ${DAY_SHORT(d)} ${t}.`; };
