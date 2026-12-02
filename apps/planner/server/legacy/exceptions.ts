// A family's exceptions to their usual week as one shape (owner, round 15): when (dates, or weekdays that repeat), its scope
// (some meals, or the whole day), who (some people, or everyone), and its kind. Each kind changes who eats and where (away,
// eat out, order in, skip, guests, a box off) and/or lays an override over the household's score profile where it holds
// (a rushed day weighs ease more and accepts a little less; a special or guest meal weighs the household's own dishes more and
// asks a little more; someone sick weighs their comfort more). Hard rules (allergies, health, a diet) are never relaxed by
// one. Each kind has neutral defaults; what the family said of it (`overrides`) is laid over them. Kept on the house's setup
// state, never a store of its own. Pure but for the two store functions.
import { eq } from "drizzle-orm";
import { house as house_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import { addDays, weekdayOf, WEEKDAYS, type Weekday } from "./dates";
import type { Skip } from "./db/constants";
import type { Attendance } from "./planDays";
import type { Guest } from "./slotStore";
import type { ScoreProfile, Situation } from "./score/profile";
import { PARTS, type PartName } from "./score/types";
import { ruleImpact } from "./ruleImpact";

export const EXCEPTION_KINDS = ["away", "skip", "eat_out", "order_in", "guest", "fast", "box_off", "own_dish", "sick", "rushed", "special"] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];
/** What an exception changes in the household's score where it holds: weights moved (points of 100), the ease cut-off moved, a
 *  person's bar moved. */
export type Overrides = { weights?: Partial<Record<PartName, number>>; ease_cutoff?: number; person_min?: number };
/** `how_often`: an occasional one ("sometimes", "unplanned", "<n>/week"), with no set day: context for the plan, never held on a
 *  date (holdsOn, datesOf). */
export type Exception = { id: string; kind: ExceptionKind; from?: string | null; to?: string | null; days?: Weekday[] | null; meals?: string[] | null;
  who?: string[] | null; count?: number | null; how_often?: string | null; quote: string; overrides?: Overrides | null };
/** An exception had now and then, on no set date: the plan reads it as context. */
export const isOccasional = (e: Exception): boolean => !!e.how_often;
/** How often an occasional exception comes, as the read gave it: "sometimes", "unplanned" or "<n>/week"; anything else said is
 *  "sometimes"; nothing said: null. Format only. */
export function howOftenOf(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!s) return null;
  return s === "unplanned" || /^[1-7]\/week$/.test(s) ? s : "sometimes";
}

/** Each kind's neutral defaults where it holds (owner, round 15). Nothing here relaxes a hard rule. */
export const KIND_DEFAULTS: Record<ExceptionKind, Overrides> = {
  away: {}, skip: {}, eat_out: {}, order_in: {}, own_dish: {}, box_off: {}, fast: {},
  guest: { weights: { household: 10, ease: -10 }, person_min: 0.5 },
  special: { weights: { household: 10, ease: -10 }, person_min: 0.5 },
  rushed: { weights: { ease: 15, people: -5, variety: -10 }, ease_cutoff: -1, person_min: -1 },
  sick: { weights: { people: 10, variety: -10 } },
};
/** How many guests a guest exception with no count brings. */
export const GUESTS_DEFAULT = 2;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Does an exception hold on a date, at a meal (its meals, or every meal of the day). */
export function holdsOn(e: Exception, date: string, slot: string): boolean {
  if (isOccasional(e)) return false;
  if (e.from && date < e.from) return false;
  if (e.to && date > e.to) return false;
  if (!e.from && !e.to && !e.days?.length) return false;
  if (e.days?.length && !e.days.includes(weekdayOf(date))) return false;
  return !e.meals?.length || e.meals.some((m) => same(m, slot));
}

/** The exceptions a meal's choice is told of (findings): each that holds there, and each occasional one of that meal. */
export const exceptionsAt = (exs: Exception[], date: string, slot: string): Exception[] =>
  exs.filter((e) => holdsOn(e, date, slot) || (isOccasional(e) && (!e.meals?.length || e.meals.some((m) => same(m, slot)))));

// ── The store: the house's setup state ──

const stateOf = (db: Db): Record<string, unknown> => { try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s === "object" ? s : {}; } catch { return {}; } };
/** The saved exceptions, each as stored: a kind or field a later version added is kept as it is (saveExceptions writes them back). */
export const listExceptions = (db: Db): Exception[] => { const xs = stateOf(db).exceptions; return Array.isArray(xs) ? (xs as Exception[]) : []; };
type Changes = [string, string, string, string][];
/** The house's exceptions written whole. */
function writeExceptions(tx: Db, xs: Exception[], by: string, changes: Changes): void {
  const h = getHouse(tx), state = stateOf(tx);
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, exceptions: xs }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}
/** Exceptions added or changed: one with the same id (a change) or the same kind, dates, how often, meals and people replaces
 *  it. Logged. */
export function saveExceptions(tx: Db, add: Exception[], by: string, changes: Changes): Exception[] {
  if (!add.length) return [];
  const key = (e: Exception) => JSON.stringify([e.kind, e.from ?? null, e.to ?? null, [...(e.days ?? [])].sort(), e.how_often ?? null, [...(e.meals ?? [])].map((x) => x.toLowerCase()).sort(), [...(e.who ?? [])].map((x) => x.toLowerCase()).sort()]);
  const had = listExceptions(tx).filter((e) => !add.some((x) => x.id === e.id || key(x) === key(e)));
  writeExceptions(tx, [...had, ...add], by, changes);
  for (const e of add) ruleImpact({ stage: "read", rule: "exception.saved", quote: e.quote, before: null, after: { kind: e.kind, from: e.from, to: e.to, days: e.days, how_often: e.how_often, meals: e.meals, who: e.who }, effect: "added" });
  return add;
}
/** Exceptions removed by id; the ones that were there are returned (their days are planned again). Logged. */
export function removeExceptions(tx: Db, ids: string[], by: string, changes: Changes): Exception[] {
  const all = listExceptions(tx), gone = all.filter((e) => ids.includes(e.id));
  if (!gone.length) return [];
  writeExceptions(tx, all.filter((e) => !ids.includes(e.id)), by, changes);
  for (const e of gone) ruleImpact({ stage: "read", rule: "exception.removed", quote: e.quote, before: { kind: e.kind, from: e.from, to: e.to, days: e.days, how_often: e.how_often }, after: null, effect: "dropped" });
  return gone;
}
const KIND_WORDS: Record<ExceptionKind, string> = { away: "away", skip: "meal skipped", eat_out: "eat out", order_in: "order in", guest: "guests", fast: "fast",
  box_off: "no box", own_dish: "their own dish", sick: "unwell", rushed: "short of time", special: "something special" };
/** An exception in a few plain words, for the Butler's `saved` / `changed`: who, what, at which meals, when. */
export function exceptionLine(e: Exception): string {
  const when = e.how_often ? (e.how_often === "unplanned" ? "now and then, no set day" : e.how_often === "sometimes" ? "sometimes" : e.how_often.replace("/", " a ").replace(/^1 a/, "once a"))
    : e.days?.length ? `on ${e.days.join(", ")}` : e.from ? (e.to && e.to !== e.from ? `${e.from} to ${e.to}` : e.from) : "";
  const meals = e.meals?.length ? ` at ${e.meals.join(", ").toLowerCase()}` : "";
  return `${e.who?.length ? `${e.who.join(" and ")}: ` : ""}${KIND_WORDS[e.kind] ?? e.kind}${meals}${when ? `, ${when}` : ""}${e.count ? ` (${e.count})` : ""}`;
}

// ── What the plan reads of them ──

/** The dates of a range an exception holds on. */
export const datesOf = (e: Exception, from: string, to: string): string[] => {
  const out: string[] = [];
  if (isOccasional(e)) return out;
  for (let d = from; d <= to; d = addDays(d, 1)) if ((!e.from || d >= e.from) && (!e.to || d <= e.to) && (e.from || e.to || e.days?.length) && (!e.days?.length || e.days.includes(weekdayOf(d)))) out.push(d);
  return out;
};
/** Who is away or joins at which meals, as the plan's attendance reads it: someone away, eating out or with their box off, at
 *  those meals; named guests joining. `boxes`: the box meals a box off is about (none named: every box of theirs). */
export function attendanceOf(exs: Exception[], from: string, to: string, boxes: (who: string) => string[]): Attendance[] {
  return exs.flatMap((e): Attendance[] => {
    const dates = datesOf(e, from, to);
    if (!dates.length || !e.who?.length) return [];
    if (e.kind === "away" || e.kind === "eat_out" || e.kind === "skip" || e.kind === "fast") return [{ effect: "away", people: e.who, dates, slots: e.meals?.length ? e.meals : null, why: e.quote }];
    if (e.kind === "box_off") return e.who.map((p) => ({ effect: "away" as const, people: [p], dates, slots: e.meals?.length ? e.meals : boxes(p), why: e.quote }));
    if (e.kind === "guest") return [{ effect: "joins", people: e.who, dates, slots: e.meals?.length ? e.meals : null, why: e.quote }];
    return [];
  });
}
/** A whole meal code reads as not cooked at home that day: everyone eating out or ordering in, or the meal skipped. What the
 *  meal choice is told as noticed; the model's answer decides (judge/mealChoice.ts served), this its fallback. */
export function skipOf(exs: Exception[], date: string, slot: string): Skip | null {
  const e = exs.find((x) => !x.who?.length && (x.kind === "eat_out" || x.kind === "order_in" || x.kind === "skip") && holdsOn(x, date, slot));
  return !e ? null : e.kind === "order_in" ? "ordered_in" : "eaten_out";
}
/** Guests with no names at a meal: their count. */
export function guestsOf(exs: Exception[], date: string, slot: string): Guest[] {
  return exs.filter((x) => x.kind === "guest" && !x.who?.length && holdsOn(x, date, slot)).map((x) => ({ count: x.count ?? GUESTS_DEFAULT }));
}

const WEIGHT_MIN = 10, WEIGHT_MAX = 50;
/** The exception kind a meal's situation is learned under (round 16): the first kind holding there that moves the score (a
 *  rushed day, guests, a special day, someone sick); none: a usual day (null). */
export function kindAt(exs: Exception[], date: string, slot: string): ExceptionKind | null {
  const moves = (e: Exception) => !!e.overrides || Object.keys(KIND_DEFAULTS[e.kind] ?? {}).length > 0;
  return exs.find((e) => holdsOn(e, date, slot) && moves(e))?.kind ?? null;
}
/** A meal's learned situation (score/profile.ts Situation): its meal, its weekday, its cook, its exception kind. */
export function situationAt(p: ScoreProfile, exs: Exception[], date: string, slot: string, cook: string | null): Situation | null {
  const day = weekdayOf(date), kind = kindAt(exs, date, slot);
  return (p.situations ?? []).find((x) => same(x.slot, slot) && x.days.includes(day) && (x.cook ?? null) === (cook ?? null) && (x.kind ?? null) === kind) ?? null;
}

/** The household's profile at one meal: every exception that holds there laid over it (the kind's defaults, then what the family
 *  said), then what was learned for that meal's situation (its Ease bar and weight there), weights kept within bounds and
 *  summing to 100. `cook`: who cooks it (null: the family). */
export function profileAt(p: ScoreProfile, exs: Exception[], date: string, slot: string, cook: string | null = null): ScoreProfile {
  const on = exs.filter((e) => holdsOn(e, date, slot));
  const sit = situationAt(p, exs, date, slot, cook);
  if (!on.length && !sit) return p;
  const w = { ...p.weights };
  let cutoff = p.ease_cutoff, min = p.person_min ?? 7;
  for (const e of on) {
    // A kind a later version added has no defaults here: only what was said of it.
    const d = KIND_DEFAULTS[e.kind] ?? {};
    const o = { ...d, ...(e.overrides ?? {}), weights: { ...(d.weights ?? {}), ...(e.overrides?.weights ?? {}) } };
    for (const k of PARTS) w[k] = Math.min(WEIGHT_MAX, Math.max(WEIGHT_MIN, w[k] + (o.weights?.[k] ?? 0)));
    cutoff += o.ease_cutoff ?? 0;
    min += o.person_min ?? 0;
  }
  if (sit?.ease_weight) w.ease = Math.min(WEIGHT_MAX, Math.max(WEIGHT_MIN, w.ease + sit.ease_weight));
  if (sit?.ease_cutoff != null) cutoff = sit.ease_cutoff;
  const sum = PARTS.reduce((n, k) => n + w[k], 0);
  for (const k of PARTS) w[k] = Math.round((100 * w[k]) / sum);
  return { ...p, weights: w, ease_cutoff: Math.min(7, Math.max(sit?.ease_cutoff != null ? 0 : 2, cutoff)), person_min: Math.min(10, Math.max(4, min)) };
}
/** An exception as the read gave it, in shape; null when it is not one: no date, no weekday and no how often. Dates come worked
 *  out (saidDates). */
export function exceptionIn(x: Record<string, unknown>, dates: { from: string; to: string }, id: string): Exception | null {
  const kind = EXCEPTION_KINDS.find((k) => k === x.kind);
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((y): y is string => typeof y === "string" && !!y.trim()).map((y) => y.trim()) : []);
  const days = strs(x.days).filter((d): d is Weekday => (WEEKDAYS as readonly string[]).includes(d));
  const howOften = howOftenOf(x.how_often);
  if (!kind || (!dates.from && !days.length && !howOften)) return null;
  const n = typeof x.count === "number" && x.count > 0 ? Math.round(x.count) : null;
  return { id, kind, from: dates.from || null, to: dates.to || dates.from || null, days: days.length ? days : null, meals: strs(x.meals).length ? strs(x.meals) : null,
    who: strs(x.who).length ? strs(x.who) : null, count: n, ...(howOften ? { how_often: howOften } : {}), quote: typeof x.quote === "string" ? x.quote : "" };
}
