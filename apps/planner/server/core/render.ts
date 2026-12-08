// Step 5, the plain list: code renders saved meals for the chat, one line a meal: its dishes in order, a dish made especially for
// someone as for them ("Ragi dosa for Grandpa", "Curd rice for Riya"). Plates, boxes and packing are internal and never shown;
// nothing else internal is rendered either: no scores, ids, reasons or rules. The Week page reads the same view (dishesFor).
import { dayName, weekdayOf } from "../dates";
import { nameOf } from "./context";
import type { PlannedMeal, TreeNode } from "./types";

const STATUS_WORDS: Record<Exclude<PlannedMeal["status"], "cook">, string> = { eat_out: "eating out", order_in: "ordering in", leftovers: "leftovers", skip: "no meal" };

const andNames = (xs: string[]): string => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Whom each of a meal's dishes is for: null for a dish most of the people eating it have (it reads as the meal's), else the
 *  names of those who do ("Missi roti for Evani"). Packed or not makes no difference to the family: a box is a plate. One view
 *  for the message and the Week page. */
export function dishesFor(m: PlannedMeal, tree: readonly TreeNode[]): { dish: string; for: string[] | null }[] {
  const name = (who: string) => (who === "household" ? "everyone" : nameOf(tree, who));
  return m.dishes.map((dish) => {
    const on = m.plates.filter((p) => p.dishes.includes(dish));
    // A dish on nobody's plate (its plate's person not at this meal) is named for no one, never "for " with a blank.
    return { dish, for: !m.plates.length || !on.length || on.length * 2 > m.plates.length || on.some((p) => p.who === "household") ? null : on.map((p) => name(p.who)) };
  });
}

/** A person's short instruction ("two phulkas, no rice for Appa"): the only notes the family reads, and only on a plate that
 *  differs from the meal's shared dishes (a dish of their own, or one of the shared dishes left out). A note on a plate like
 *  everyone else's restates a standing need and never shows. */
export function notesFor(m: PlannedMeal, tree: readonly TreeNode[]): string[] {
  return notedPlates(m, tree).map((n) => n.text);
}

function notedPlates(m: PlannedMeal, tree: readonly TreeNode[]): { text: string; ownDish: boolean }[] {
  const shared = new Set(dishesFor(m, tree).filter((d) => !d.for).map((d) => d.dish));
  const differs = (dishes: string[]) => { const own = new Set(dishes); return own.size !== shared.size || [...own].some((d) => !shared.has(d)); };
  return m.plates.filter((p) => p.note && differs(p.dishes)).map((p) => ({ ownDish: p.dishes.some((d) => !shared.has(d)),
    text: `${p.note!.trim().replace(/[.!;,]+$/, "")} for ${p.who === "household" ? "everyone" : nameOf(tree, p.who)}` }));
}

/** One meal as a line, its dishes in the meal's order, a dish made especially for some as for them: "Dinner: Phulka, Missi roti
 *  for Evani, Lauki sabzi". Plates, boxes and packing never show. */
export function mealText(m: PlannedMeal, tree: readonly TreeNode[]): string {
  if (m.status !== "cook") return `${m.meal}: ${STATUS_WORDS[m.status]}`;
  const dishes = dishesFor(m, tree).map((d) => (d.for ? `${d.dish} for ${andNames(d.for)}` : d.dish));
  // A plate with a dish of its own already reads as that dish "for them" (its amount in the dish's name); its note would only say it
  // again, so the chat shows notes only of plates that leave out shared dishes. The Week page keeps every note (notesFor).
  const notes = notedPlates(m, tree).filter((n) => !n.ownDish).map((n) => n.text);
  return `${m.meal}: ${dishes.join(", ")}${notes.length ? `. ${notes.join(". ")}` : ""}`;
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

/** The message the family gets: the title, the meals, the model's short words and question, and the Week page link when given
 *  (owner, 8 Dec: only with the whole plan shown, never under a one-meal answer or a small change). */
export function messageText(o: { title: string; meals: readonly PlannedMeal[]; tree: readonly TreeNode[]; words?: string | null; question?: string | null; link?: string | null }): string {
  return [o.title, "", daysText(o.meals, o.tree), ...(o.words ? ["", o.words] : []), ...(o.question ? ["", o.question] : []), ...(o.link ? ["", `[Week page](${o.link})`] : [])].join("\n");
}
