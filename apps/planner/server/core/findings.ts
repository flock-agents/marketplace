// Findings: neutral facts code can see in a plan, handed to the scorer and the planner as automatic observations (never rules,
// never verdicts; the model judges whether they matter). Variety (5.7.0-beta.8, the rounds eval: the old findings took in the
// history and the staples, so variety failed in every scoring): only the plan's own days are counted; a staple (a dish the family
// has at that meal on most of their recent days) is never counted at that meal; each dish that comes more often in a week of the
// plan than in any recent week of theirs is one line, with both counts; the history is otherwise only read to see a dish that
// comes right after they just had it. Fix round 2 (21 Dec): a dish is a staple too when the family's own words for that meal name
// it, or when the catalog's kind for it is a base or a side (its part of a meal is "staple" or "side"); none appears in a finding.
import { addDays } from "../dates";
import { catalogNamesOf, kindNamed, kindOf, kindPartOf, norm } from "./catalog";
import { mealKey, type PlannedMeal, type RoutineMeal } from "./types";

/** How the prompts introduce findings. */
export const FINDINGS_NOTE = "Findings (automatic observations from code, not rules; they may be wrong or may not matter):";

const slotOf = (meal: string) => meal.trim().toLowerCase();
const cooked = (ms: readonly PlannedMeal[]) => ms.filter((m) => m.status === "cook");

/** The family's staples, by meal (lower case): each dish they had at that meal on more than half of their recent days that had it
 *  cooked (at least two such days). Read from the history only. */
export function staplesOf(history: readonly PlannedMeal[]): Map<string, Set<string>> {
  const days = new Map<string, Set<string>>(), seen = new Map<string, Map<string, Set<string>>>();
  for (const m of cooked(history)) {
    const slot = slotOf(m.meal);
    days.set(slot, new Set([...(days.get(slot) ?? []), m.date]));
    const by = seen.get(slot) ?? new Map<string, Set<string>>();
    for (const d of new Set(m.dishes.map(norm))) by.set(d, new Set([...(by.get(d) ?? []), m.date]));
    seen.set(slot, by);
  }
  const out = new Map<string, Set<string>>();
  for (const [slot, by] of seen) {
    const n = days.get(slot)?.size ?? 0;
    out.set(slot, new Set([...by].filter(([, d]) => n >= 2 && d.size * 2 > n).map(([k]) => k)));
  }
  return out;
}

/** A base by the catalog: the kind it is of (its item's kind, or the kind a bare kind name names) is a meal's staple part. */
export const isBase = (dish: string): boolean => { const k = kindOf(dish) ?? kindNamed(dish); return !!k && kindPartOf(k) === "staple"; };
/** A side by the catalog (its kind's part of a meal is "side"): eaten alongside the main dish, never a repeat (the rubric's own rule,
 *  so code's findings do not list what the scorer must then set aside). */
export const isSide = (dish: string): boolean => { const k = kindOf(dish) ?? kindNamed(dish); return !!k && kindPartOf(k) === "side"; };

/** Whether the family's own words for a meal name this dish (by its name or a catalog name of it, as whole words). */
export function namedInUsual(dish: string, usual: string | null | undefined): boolean {
  const words = ` ${norm(usual ?? "")} `;
  return words.trim().length > 0 && [dish, ...catalogNamesOf(dish)].map(norm).some((n) => !!n && words.includes(` ${n} `));
}

/** The staple test the variety findings use: the history's staples at that meal, a dish the meal's own words name, a base, a side. */
export function stapleTest(history: readonly PlannedMeal[], routine: readonly RoutineMeal[] = []): (dish: string, meal: string) => boolean {
  const staples = staplesOf(history);
  const usual = (meal: string) => routine.find((s) => slotOf(s.name) === slotOf(meal))?.usual;
  return (dish, meal) => !!staples.get(slotOf(meal))?.has(norm(dish)) || isBase(dish) || isSide(dish) || namedInUsual(dish, usual(meal));
}

/** The staples as one line a meal, in the dishes' own names, for the prompts: "<Meal>: <dish>, <dish>". */
export function staplesText(history: readonly PlannedMeal[]): string[] {
  const staples = staplesOf(history);
  const names = new Map<string, string>();
  for (const m of cooked(history)) for (const d of m.dishes) if (!names.has(norm(d))) names.set(norm(d), d.trim());
  const meals = [...new Set(cooked(history).map((m) => m.meal))];
  return meals.flatMap((meal) => { const s = [...(staples.get(slotOf(meal)) ?? [])].map((k) => names.get(k) ?? k); return s.length ? [`${meal}: ${s.join(", ")}`] : []; });
}

/** Which 7-day week a date is in, counted from `from` (0 the week starting there; -1 the week before it). */
const weekOf = (date: string, from: string): number => Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / (7 * 86_400_000));

/** The variety findings of a plan: for each dish not a staple at its meal, the most times it comes in a week of the plan against
 *  the most times the family had it in a week of their recent days (weeks counted back from the plan's first day), one line when
 *  the plan's is higher and at least 2; and a dish on the plan's first day that they had the day before at the same meal. */
export function varietyFindings(plan: readonly PlannedMeal[], history: readonly PlannedMeal[] = [], routine: readonly RoutineMeal[] = []): string[] {
  return varietyItems(plan, history, routine).map((x) => x.line);
}

/** One variety finding: `key` the dish (and, for one right after they had it, the meal), `n` its most times in a week of the plan. */
export type VarietyItem = { key: string; n: number; line: string };

/** A change run's variety findings (fix round 3): the ones this change brought or made worse (`judged`: a dish more often than in
 *  the plan before the request, or one not found there), and the ones already in the plan before (`before`: context, never a failure
 *  now). */
export function varietySplit(now: readonly VarietyItem[], before: readonly VarietyItem[]): { judged: string[]; before: string[] } {
  const had = new Map(before.map((x) => [x.key, x.n]));
  const worse = (x: VarietyItem) => !had.has(x.key) || x.n > had.get(x.key)!;
  return { judged: now.filter(worse).map((x) => x.line), before: now.filter((x) => !worse(x)).map((x) => x.line) };
}

/** varietyFindings, each with its dish and count (varietySplit). */
export function varietyItems(plan: readonly PlannedMeal[], history: readonly PlannedMeal[] = [], routine: readonly RoutineMeal[] = []): VarietyItem[] {
  const meals = cooked(plan).sort((a, b) => a.date.localeCompare(b.date));
  if (!meals.length) return [];
  const first = meals[0].date;
  const staple = stapleTest(history, routine);
  const past = cooked(history).filter((m) => m.date < first);
  type Seen = { label: string; keys: string[]; weeks: Map<number, number> };
  const count = (ms: readonly PlannedMeal[]) => {
    const out = new Map<string, Seen>();
    for (const m of ms) for (const dish of new Set(m.dishes)) {
      if (staple(dish, m.meal)) continue;
      const k = norm(dish);
      if (!k) continue;
      const s = out.get(k) ?? { label: dish.trim(), keys: [], weeks: new Map<number, number>() };
      s.keys.push(mealKey(m));
      const w = weekOf(m.date, first);
      s.weeks.set(w, (s.weeks.get(w) ?? 0) + 1);
      out.set(k, s);
    }
    return out;
  };
  const most = (s: Seen | undefined) => (s ? Math.max(...s.weeks.values()) : 0);
  const now = count(meals), before = count(past);
  const lines: VarietyItem[] = [];
  for (const [k, s] of now) {
    const n = most(s), had = most(before.get(k));
    if (n < 2 || n <= had) continue;
    const dates = s.keys.map((x) => x.slice(0, 10));
    const days = [...new Set(dates)].sort();
    const when = [days.length < dates.length ? "twice in one day" : "", days.some((d, i) => i > 0 && addDays(days[i - 1], 1) === d) ? "on back-to-back days" : ""].filter(Boolean).join(", ");
    lines.push({ key: k, n, line: `Dish ${s.label} comes ${n} times in a week of the plan (${s.keys.join(", ")}${when ? `; ${when}` : ""}); ${past.length ? (had ? `in their recent days at most ${had} time${had === 1 ? "" : "s"} in a week` : "not in their recent days") : "no recent days known"}.` });
  }
  const dayBefore = addDays(first, -1);
  for (const m of meals.filter((x) => x.date === first)) {
    const had = past.find((x) => x.date === dayBefore && slotOf(x.meal) === slotOf(m.meal));
    if (!had) continue;
    for (const d of m.dishes.filter((x) => !staple(x, m.meal) && had.dishes.some((y) => norm(y) === norm(x))))
      lines.push({ key: `after|${norm(d)}|${slotOf(m.meal)}`, n: 1, line: `Dish ${d.trim()} on ${mealKey(m)} comes right after they had it on ${mealKey(had)}.` });
  }
  return lines;
}

/** Findings as a prompt section; nothing when there are none. */
export const findingsSection = (findings: readonly string[]): string[] => (findings.length ? [FINDINGS_NOTE, ...findings.map((f) => `- ${f}`), ""] : []);
