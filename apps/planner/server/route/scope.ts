// The scope of a write (route step 0): the meals (date|meal) a write may change. Every write of the planned meals names its
// scope, and the save point refuses one that changes a meal outside it (route/savePoint.ts).
//   week:       the planned range (a weekly plan, some of its days);
//   meal:       the meals the family's edit names (a swap, a side added, a plate set for a day, a feedback answer);
//   rule:       the meals a new or changed rule, stay or plate now breaks;
//   exception:  the meals an exception holds at;
//   correction: the meals a corrected setting or meal change (a meal stopped, renamed, a weekday dropped) touches;
//   upkeep:     what changes no meal's food: names, history older than the plan keeps, feedback marks.
import { slotDayKey } from "../planDays";

export const SCOPE_KINDS = ["week", "meal", "rule", "exception", "correction", "upkeep"] as const;
export type ScopeKind = (typeof SCOPE_KINDS)[number];
export type MealRef = { date: string; slot: string };
/** The meals a write may change, by slotDayKey, and why. */
export type Scope = { readonly kind: ScopeKind; readonly meals: ReadonlySet<string>; readonly why: string };

export const keyOf = (m: MealRef): string => slotDayKey(m.date, m.slot);
export const refOf = (key: string): MealRef => { const i = key.indexOf("|"); return { date: key.slice(0, i), slot: key.slice(i + 1) }; };

export function scopeOf(kind: ScopeKind, meals: Iterable<MealRef | string>, why: string): Scope {
  return { kind, meals: new Set([...meals].map((m) => (typeof m === "string" ? m.toLowerCase() : keyOf(m)))), why };
}
/** The scope with more meals (a re-plan's meals joined to the edit's own). */
export const widened = (s: Scope, more: Iterable<MealRef | string>): Scope => scopeOf(s.kind, [...s.meals, ...more], s.why);
export const inScope = (s: Scope, m: MealRef | string): boolean => s.meals.has(typeof m === "string" ? m.toLowerCase() : keyOf(m));
