// The Week page's nutrition lines (owner, 15 Dec: "show the nutrition value in front of the meal and not as a foot note"): each
// meal's tracked plates under its dishes, and each day's totals with their aims on the day's first meal. Worded by
// nutritionText.ts numbersRun, as the chat says them; whole numbers only.
import type { DayNutrition } from "../../server/meals";
import type { PlateNumbers } from "../../server/core/nutrition";
import { numbersRun } from "../../server/core/nutritionText";

/** GET /api/plan/nutrition's answer, as far as the page reads it: each tracked person's plate at each home meal. */
export type NutritionAnswer = { plates: PlateNumbers[] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** One quiet line per tracked person on a meal: "Asha · 420 kcal · 14 g protein · 60 g carbs · 6 g fibre", "(partial)" after the
 *  name when a dish on their plate has no numbers. No aims on a meal line. Names by person id (`names`), else the id. Nobody
 *  tracked on the meal: none. */
export function mealNumberLines(plates: readonly PlateNumbers[], date: string, slot: string, names: Readonly<Record<string, string>>): string[] {
  return plates.filter((p) => p.date === date && same(p.meal, slot))
    .map((p) => `${names[p.who] ?? p.who}${p.unknown.length ? " (partial)" : ""} · ${numbersRun(p.numbers)}`);
}

/** A day's totals, one line per tracked person, with their aims: "Day total: Asha · 1650 kcal · 52 g protein (aim ≥70 g
 *  protein) · 210 g carbs · 24 g fibre". Nobody tracked that day: none. */
export function dayTotalLines(day: readonly DayNutrition[] | undefined): string[] {
  return (day ?? []).map((n) => `Day total: ${n.name}${n.partial ? " (partial)" : ""} · ${numbersRun(n.numbers, n.targets)}`);
}

/** Who each tracked person is, by id, from the week's day totals. */
export function trackedNames(days: readonly { nutrition?: DayNutrition[] }[]): Record<string, string> {
  return Object.fromEntries(days.flatMap((d) => (d.nutrition ?? []).map((n) => [n.who, n.name] as const)));
}

/** The first meal of each day on the schedule (by the slots' order): the day's totals go on it. */
export function firstMealIds<M extends { id: string; date: string; slot: string }>(meals: readonly M[], slots: readonly string[]): Set<string> {
  const ix = (m: M) => { const i = slots.findIndex((s) => same(s, m.slot)); return i < 0 ? 99 : i; };
  const first = new Map<string, M>();
  for (const m of meals) { const had = first.get(m.date); if (!had || ix(m) < ix(had)) first.set(m.date, m); }
  return new Set([...first.values()].map((m) => m.id));
}
