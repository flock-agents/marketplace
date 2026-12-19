// Findings: neutral facts code can see in a plan, handed to the scorer and the planner as automatic observations (never rules,
// never verdicts; the model judges whether they matter). Variety: each dish, and each main ingredient the catalog knows, that comes
// more than once across the plan and the recent meals, with its meals, and when it comes twice in a day or on back-to-back days.
import { addDays } from "../dates";
import { mainIngredientsOf, norm } from "./catalog";
import { mealKey, type PlannedMeal } from "./types";

/** How the prompts introduce findings. */
export const FINDINGS_NOTE = "Findings (automatic observations from code, not rules; they may be wrong or may not matter):";

type Seen = { label: string; keys: string[]; dates: string[]; dishes: Set<string> };

const when = (dates: string[]): string => {
  const days = [...new Set(dates)].sort();
  const sameDay = days.length < dates.length;
  const backToBack = days.some((d, n) => n > 0 && addDays(days[n - 1], 1) === d);
  return [sameDay ? "twice in one day" : "", backToBack ? "on back-to-back days" : ""].filter(Boolean).join(", ");
};

/** Each dish or main ingredient that comes more than once, one line each. An ingredient is listed only when it comes in more than
 *  one dish (a repeated dish is already its own line). */
export function varietyFindings(meals: readonly PlannedMeal[]): string[] {
  const dishes = new Map<string, Seen>(), ingredients = new Map<string, Seen>();
  const note = (map: Map<string, Seen>, id: string, label: string, m: PlannedMeal, dish: string) => {
    const s = map.get(id) ?? { label, keys: [], dates: [], dishes: new Set<string>() };
    if (!s.keys.includes(mealKey(m))) { s.keys.push(mealKey(m)); s.dates.push(m.date); }
    s.dishes.add(dish);
    map.set(id, s);
  };
  const sorted = [...meals].filter((m) => m.status === "cook").sort((a, b) => a.date.localeCompare(b.date));
  for (const m of sorted) for (const dish of m.dishes) {
    note(dishes, norm(dish), dish, m, dish);
    for (const i of mainIngredientsOf(dish)) note(ingredients, norm(i), i, m, dish);
  }
  const line = (kind: string, s: Seen, extra = "") => {
    const w = when(s.dates);
    return `${kind} ${s.label}${extra} comes ${s.keys.length} times: ${s.keys.join(", ")}${w ? ` (${w})` : ""}.`;
  };
  return [
    ...[...dishes.values()].filter((s) => s.keys.length > 1).map((s) => line("Dish", s)),
    ...[...ingredients.values()].filter((s) => s.keys.length > 1 && s.dishes.size > 1).map((s) => line("Main ingredient", s, ` (in ${[...s.dishes].join(", ")})`)),
  ];
}

/** Findings as a prompt section; nothing when there are none. */
export const findingsSection = (findings: readonly string[]): string[] => (findings.length ? [FINDINGS_NOTE, ...findings.map((f) => `- ${f}`), ""] : []);
