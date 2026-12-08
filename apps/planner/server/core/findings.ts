// Findings: neutral facts code can see in a plan, handed to the scorer and the planner as automatic observations (never rules,
// never verdicts; the model judges whether they matter). Variety: each dish, and each main ingredient the catalog knows, that comes
// more than once across the plan and the recent meals, with its meals, and when it comes twice in a day or on back-to-back days.
import { addDays } from "../dates";
import { isStaple, mainIngredientsOf, norm } from "./catalog";
import { allNeeds, mealKey, scopeOf, type Household, type PlannedMeal } from "./types";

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

/** Are all the words of a dish's name in these words ("Phulka" in "phulka, dal and a sabzi"; "Moong dal" not in "dal and rice"). */
const inWords = (dish: string, words: string): boolean => {
  const have = new Set(norm(words).split(" "));
  const want = norm(dish).split(" ").filter(Boolean);
  return want.length > 0 && want.every((w) => have.has(w));
};

/** The planned meals best changed for variety, by code's own count, most repeated first, each with why: every planned meal that
 *  brings back a dish (or a catalog main ingredient of another dish) already eaten in the recent meals or earlier in the plan. As
 *  the scorer is told, repeats the family asked for never count: dishes named in that meal's usual words, dishes named in a range
 *  need (their patterns), and the everyday staples (roti, rice, curd). For when the scorer says variety fails but names no meal at all. */
export function repeatedMeals(h: Household, history: readonly PlannedMeal[], plan: readonly PlannedMeal[]): { key: string; why: string }[] {
  const patterns = allNeeds(h).filter((x) => scopeOf(x) === "range").map((x) => x.text).join("; ");
  const usual = (meal: string) => h.routine.meals.find((s) => norm(s.name) === norm(meal))?.usual ?? "";
  const counts = (m: PlannedMeal) => m.dishes.filter((d) => !isStaple(d) && !inWords(d, patterns) && !inWords(d, usual(m.meal)));
  const planned = new Set(plan.map(mealKey));
  const cooked = [...history, ...plan].filter((m) => m.status === "cook").sort((a, b) => a.date.localeCompare(b.date));
  const seen = new Map<string, { label: string; keys: string[]; dishes: Set<string> }>();
  const note = (id: string, label: string, key: string, dish: string) => {
    const s = seen.get(id) ?? { label, keys: [], dishes: new Set<string>() };
    if (!s.keys.includes(key)) s.keys.push(key);
    s.dishes.add(norm(dish));
    seen.set(id, s);
  };
  for (const m of cooked) for (const d of counts(m)) {
    note(`dish:${norm(d)}`, d, mealKey(m), d);
    for (const i of mainIngredientsOf(d)) note(`main:${norm(i)}`, i, mealKey(m), d);
  }
  const out = new Map<string, { weight: number; why: string[] }>();
  // A main ingredient counts only across different dishes, as in the findings (a repeated dish is already its own repeat).
  for (const [id, s] of seen) {
    if (s.keys.length < 2 || (id.startsWith("main:") && s.dishes.size < 2)) continue;
    // The first time it comes stays; every later planned meal bringing it back is a candidate, weighed by how often it comes.
    for (const key of s.keys.slice(1).filter((k) => planned.has(k))) {
      const o = out.get(key) ?? { weight: 0, why: [] };
      o.weight += s.keys.length;
      o.why.push(`${s.label} comes ${s.keys.length} times (${s.keys.join(", ")}): plan something else here.`);
      out.set(key, o);
    }
  }
  return [...out].sort((a, b) => b[1].weight - a[1].weight || a[0].localeCompare(b[0])).map(([key, o]) => ({ key, why: o.why.join(" ") }));
}
