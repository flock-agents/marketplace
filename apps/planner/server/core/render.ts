// Step 5, the plain list: code renders saved meals for the chat, one line a meal: the dishes everyone eats, then what is made
// especially for someone ("Ragi dosa for Grandpa", "Riya's box: Curd rice"). Plates are internal and never listed; nothing else
// internal is rendered either: no scores, ids, reasons or rules.
import { dayName, weekdayOf } from "../dates";
import { nameOf } from "./context";
import type { PlannedMeal, TreeNode } from "./types";

const STATUS_WORDS: Record<Exclude<PlannedMeal["status"], "cook">, string> = { eat_out: "eating out", order_in: "ordering in", leftovers: "leftovers", skip: "no meal" };

const andNames = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** A meal as the family reads it: the dishes everyone at home eats, then each dish made especially for some of them ("Missi roti
 *  for Evani"), a box that is not the same as the meal ("Riya's box: Curd rice") and a short instruction for someone ("less spicy for Agastya"). Plates are
 *  internal: they are never listed. */
export function mealParts(m: PlannedMeal, tree: readonly TreeNode[]): { shared: string[]; special: string[]; extra: string[] } {
  const name = (who: string) => (who === "household" ? "everyone" : nameOf(tree, who));
  const home = m.plates.filter((p) => !p.packed);
  const base = home.length ? home : m.plates;
  const shared = base.length ? m.dishes.filter((d) => base.every((p) => p.dishes.includes(d))) : m.dishes;
  const special = m.dishes.filter((d) => !shared.includes(d) && home.some((p) => p.dishes.includes(d)))
    .map((d) => `${d} for ${andNames(home.filter((p) => p.dishes.includes(d)).map((p) => name(p.who)))}`);
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const boxes = m.plates.filter((p) => p.packed && !same(p.dishes, shared)).map((p) => `${name(p.who)}'s box: ${p.dishes.join(", ")}`);
  const notes = m.plates.filter((p) => p.note).map((p) => `${p.note} for ${name(p.who)}`);
  return { shared, special, extra: [...boxes, ...notes] };
}

/** The lines under a meal on the Week page beside its dishes (which say themselves whom a dish is for): a box, a kitchen note. */
export const plateLines = (m: PlannedMeal, tree: readonly TreeNode[]): string[] => mealParts(m, tree).extra;

/** One meal as a line: "Dinner: Phulka, Lauki sabzi, Missi roti for Evani". */
export function mealText(m: PlannedMeal, tree: readonly TreeNode[]): string {
  if (m.status !== "cook") return `${m.meal}: ${STATUS_WORDS[m.status]}`;
  const { shared, special, extra } = mealParts(m, tree);
  return `${m.meal}: ${[...shared, ...special].join(", ")}${extra.length ? `. ${extra.join(". ")}` : ""}`;
}

/** Meals in the day's order: by date, then as the family's meals of the day come (`order`), any other meal after them. */
export function inDayOrder<T extends Pick<PlannedMeal, "date" | "meal">>(meals: readonly T[], order: readonly string[]): T[] {
  const rank = (m: T) => { const n = order.findIndex((x) => x.toLowerCase() === m.meal.toLowerCase()); return n < 0 ? order.length : n; };
  return [...meals].sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b));
}

/** Meals by day: a bold weekday, then a line a meal. */
export function daysText(meals: readonly PlannedMeal[], tree: readonly TreeNode[]): string {
  const days = [...new Set(meals.map((m) => m.date))].sort();
  return days.map((d) => [`*${dayName(weekdayOf(d))}*`, ...meals.filter((m) => m.date === d).map((m) => mealText(m, tree))].join("\n")).join("\n\n");
}

/** "Wednesday to Friday is planned." */
export function rangeTitle(from: string, to: string): string {
  const name = (d: string) => dayName(weekdayOf(d));
  return from === to ? `${name(from)} is planned.` : `${name(from)} to ${name(to)} is planned.`;
}

/** The message the family gets: the title, the meals, the model's short words and question, and the Week page link. */
export function messageText(o: { title: string; meals: readonly PlannedMeal[]; tree: readonly TreeNode[]; words?: string | null; question?: string | null; link: string }): string {
  return [o.title, "", daysText(o.meals, o.tree), ...(o.words ? ["", o.words] : []), ...(o.question ? ["", o.question] : []), "", `[Week page](${o.link})`].join("\n");
}
