// How the household and the plan are shown to the model: plain JSON and one line a meal. Shared by every step.
import type { Household, PlannedMeal, TreeNode } from "./types";

/** The household model as the model reads it. */
export const householdText = (h: Household): string => JSON.stringify({ tree: h.tree, routine: h.routine, requirements: h.requirements });

/** A node's name by its id (the id itself for one not in the tree). */
export const nameOf = (tree: readonly TreeNode[], id: string): string => tree.find((n) => n.id === id)?.name ?? id;

/** "2026-12-04 Lunch (cook): Rice, Sambar | plates: household: Rice, Sambar; agastya (packed): Curd rice". */
export function mealLine(m: PlannedMeal): string {
  if (m.status !== "cook") return `${m.date} ${m.meal}: ${m.status.replace("_", " ")}${m.note ? ` (${m.note})` : ""}`;
  const plates = m.plates.map((p) => `${p.who}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ")}${p.note ? ` [${p.note}]` : ""}`).join("; ");
  return `${m.date} ${m.meal}${m.cook ? ` (${m.cook})` : ""}: ${m.dishes.join(", ")}${plates ? ` | plates: ${plates}` : ""}`;
}

export const mealsText = (meals: readonly PlannedMeal[]): string => (meals.length ? meals.map(mealLine).join("\n") : "(none)");
