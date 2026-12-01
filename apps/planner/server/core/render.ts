// Step 5, the plain list: code renders saved meals for the chat, one line a meal, the shared dishes first and then only the plates
// that differ ("Grandpa: Ragi dosa", "Riya's box: Curd rice"). Nothing internal is rendered: no scores, ids, reasons or rules.
import { dayName, weekdayOf } from "../dates";
import { nameOf } from "./context";
import type { Plate, PlannedMeal, TreeNode } from "./types";

const STATUS_WORDS: Record<Exclude<PlannedMeal["status"], "cook">, string> = { eat_out: "eating out", order_in: "ordering in", skip: "no meal" };
const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, n) => x === b[n]);

/** The plate everyone shares: the household's, else the meal's dishes. */
const sharedOf = (m: PlannedMeal): string[] => m.plates.find((p) => p.who === "household" && !p.packed)?.dishes ?? m.dishes;

/** The lines under a meal: each plate that differs from the shared one, or has a note, or is packed. */
export function plateLines(m: PlannedMeal, tree: readonly TreeNode[]): string[] {
  const shared = sharedOf(m);
  const differs = (p: Plate) => p.packed || !!p.note || (p.who !== "household" && !same(p.dishes, shared));
  return m.plates.filter(differs).map((p) => {
    const who = p.who === "household" ? "Everyone" : nameOf(tree, p.who);
    const label = p.packed ? `${who}'s box` : who;
    const dishes = same(p.dishes, shared) && !p.packed ? "" : p.dishes.join(", ");
    return `${label}: ${[dishes, p.note ? `(${p.note})` : ""].filter(Boolean).join(" ")}`;
  });
}

/** One meal as a line: "Lunch: Rice, Sambar, Curd. Riya's box: Curd rice". */
export function mealText(m: PlannedMeal, tree: readonly TreeNode[]): string {
  if (m.status !== "cook") return `${m.meal}: ${STATUS_WORDS[m.status]}`;
  return [`${m.meal}: ${sharedOf(m).join(", ")}`, ...plateLines(m, tree)].join(". ");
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
