// How the household and the plan are shown to the model: plain JSON and one line a meal. Shared by every step.
import { presentAt } from "./presence";
import type { Household, PlannedMeal, TreeNode } from "./types";

/** The household model as the model reads it: the tree with every node's needs, and the routine. */
export const householdText = (h: Household): string => JSON.stringify({ tree: h.tree, routine: h.routine });

/** Who eats a meal, by name, and who is not at it: "eating: Yogesh (packed), Kritika (packed); not at this meal: Evani". */
export function eatersText(h: Household, date: string, meal: string): string {
  const present = presentAt(h.tree, h.routine.where, date, meal);
  const names = present.map((e) => `${nameOf(h.tree, e.who)}${e.packed ? " (packed)" : ""}`);
  const away = h.tree.filter((n) => n.kind !== "household" && !present.some((p) => p.who === n.id) && !h.tree.some((c) => c.parent === n.id)).map((n) => n.name);
  return `eating: ${names.join(", ") || "nobody"}${away.length ? `; not at this meal: ${away.join(", ")}` : ""}`;
}

/** A node's name by its id (the id itself for one not in the tree). */
export const nameOf = (tree: readonly TreeNode[], id: string): string => tree.find((n) => n.id === id)?.name ?? id;

/** "2026-12-04 Lunch (cook): Rice, Sambar | plates: household: Rice, Sambar; agastya (packed): Curd rice". */
export function mealLine(m: PlannedMeal): string {
  if (m.status !== "cook") return `${m.date} ${m.meal}: ${m.status.replace("_", " ")}${m.note ? ` (${m.note})` : ""}`;
  const plates = m.plates.map((p) => `${p.who}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ")}${p.note ? ` [${p.note}]` : ""}`).join("; ");
  return `${m.date} ${m.meal}${m.cook ? ` (${m.cook})` : ""}: ${m.dishes.join(", ")}${plates ? ` | plates: ${plates}` : ""}`;
}

export const mealsText = (meals: readonly PlannedMeal[]): string => (meals.length ? meals.map(mealLine).join("\n") : "(none)");
