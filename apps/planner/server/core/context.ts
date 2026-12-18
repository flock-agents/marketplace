// How the household and the plan are shown to the model: plain JSON and one line a meal. Shared by every step.
import { needsFor, presentAt } from "./presence";
import { allNeeds, type Household, type Need, type PlannedMeal, type TreeNode } from "./types";
import { codeChecked } from "./check";
export { codeChecked };

/** The mark on a need code checks itself (check.ts codeChecked): the scorer does not judge it again. */
export const CHECKED_BY_CODE = " (checked by code)";

/** The household model as the read keeps it: the tree with every node's needs and the family's quotes, and the routine. */
/** Never the dishes the family added to one meal (live run 11 bug 3: a name the model sees is a dish it may plan): the plate lines
 *  say what they add, without their names (nutrition.ts addedNote, addedLine). */
export const householdText = (h: Household): string => JSON.stringify({ tree: h.tree, routine: h.routine }, (k, v) => (k === "added" ? undefined : v));

/** The household as planning and scoring read it: the same model without the family's quotes (the read's, for keeping facts),
 *  without the one-meal preference (the plan's system prompt carries it as a rule), without portions and nutrition tracking and
 *  targets (said in plain words where they apply: plan.ts countsSection and targetsSection, the plate lines), and without the
 *  needs when the prompt lists them on their own. */
export const planningText = (h: Household, o: { needs: boolean } = { needs: true }): string =>
  JSON.stringify({ tree: h.tree, routine: h.routine }, (k, v) => (k === "said" || k === "added" || k === "oneMeal" || k === "portions" || k === "targets" || k === "nutrition" || (k === "needs" && !o.needs) ? undefined : v));

/** A need as the planner and scorer read it: its id, whose, its words and scope. */
export const needText = (h: Pick<Household, "tree">, x: Need & { node: string }): string =>
  `${x.id} (${nameOf(h.tree, x.node)}${x.everyone ? ", for everyone while they are here" : ""}): ${x.text}${x.meals.length ? ` [meals: ${x.meals.join(", ")}]` : ""}${x.days ? ` [days: ${x.days}]` : ""}${x.from ? ` [from ${x.from} to ${x.to ?? x.from}]` : ""}${x.hard ? " [hard]" : ""}`;
/** Every need across the tree, one line each; a need code checks is marked "(checked by code)". */
export const needsText = (h: Household): string => allNeeds(h).map((x) => `- ${needText(h, x)}${codeChecked(x) ? CHECKED_BY_CODE : ""}`).join("\n") || "(none)";

/** Where the plan's rules came from, for the reply to explain a part of the plan they question (owner, 7 Dec): each need with
 *  who said it and their words, and each person's own words, one line each. */
export const SOURCES_MAX = 40;
export function sourcesText(h: Household): string {
  const who = (by?: string | null) => by || "the family";
  const lines = [
    ...allNeeds(h).filter((x) => x.said?.quote).map((x) => `- ${x.text} (${nameOf(h.tree, x.node)}): ${who(x.said.by)} said "${x.said.quote}"`),
    ...h.tree.flatMap((n) => n.said.filter((s) => s.quote).map((s) => `- about ${n.name}: ${who(s.by)} said "${s.quote}"`)),
  ];
  return lines.slice(-SOURCES_MAX).join("\n") || "(none)";
}

/** The needs that hold for anyone eating this meal, each once. */
export function needsAt(h: Household, date: string, meal: string): (Need & { node: string })[] {
  const present = presentAt(h.tree, h.routine.where, date, meal, h.routine.meals);
  const all = present.flatMap((p) => needsFor(h.tree, p.who, present, date, meal));
  return all.filter((x, n) => all.findIndex((y) => y.id === x.id) === n);
}

/** Who eats a meal, each by the id their plate is given under and their name, and who is not at it: "eating: yogesh (Yogesh,
 *  packed), kritika (Kritika, packed); not at this meal: Evani". A prompt that lists who eats always gives their ids: a plate
 *  is stored under its id, so a plate the model can only write under a name is lost. */
export function eatersText(h: Household, date: string, meal: string): string {
  const present = presentAt(h.tree, h.routine.where, date, meal, h.routine.meals);
  const names = present.map((e) => `${e.who} (${[nameOf(h.tree, e.who), ...(e.packed ? ["packed"] : [])].join(", ")})`);
  const away = h.tree.filter((n) => n.kind !== "household" && !present.some((p) => p.who === n.id) && !h.tree.some((c) => c.parent === n.id)).map((n) => n.name);
  return `eating: ${names.join(", ") || "nobody"}${away.length ? `; not at this meal: ${away.join(", ")}` : ""}`;
}

/** A node's name by its id (the id itself for one not in the tree). */
export const nameOf = (tree: readonly TreeNode[], id: string): string => tree.find((n) => n.id === id)?.name ?? id;

/** "2026-12-04 Lunch (cook): Rice, Sambar | plates: household: Rice, Sambar; yash (packed): Curd rice", and a revise's portion
 *  changes last ("| portions: dad Boiled eggs 4"). */
export function mealLine(m: PlannedMeal): string {
  if (m.status !== "cook") return `${m.date} ${m.meal}: ${m.status.replace("_", " ")}${m.note ? ` (${m.note})` : ""}`;
  const plates = m.plates.map((p) => `${p.who}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ")}${p.note ? ` [${p.note}]` : ""}`).join("; ");
  const portions = (m.portions ?? []).map((p) => `${p.who} ${p.dish} ${p.count}`).join("; ");
  return `${m.date} ${m.meal}${m.cook ? ` (${m.cook})` : ""}: ${m.dishes.join(", ")}${plates ? ` | plates: ${plates}` : ""}${portions ? ` | portions: ${portions}` : ""}`;
}

export const mealsText = (meals: readonly PlannedMeal[]): string => (meals.length ? meals.map(mealLine).join("\n") : "(none)");

/** A meal by its dishes, a dish not on every plate marked with whose plates have it: "2026-12-04 Breakfast: Idli, Sambar, Ragi
 *  dosa (appa only)" (or "eat out"). The compact form of the plan, for context. */
export function dishesLine(m: PlannedMeal): string {
  if (m.status !== "cook") return `${m.date} ${m.meal}: ${m.status.replace("_", " ")}`;
  const dish = (d: string) => { const on = m.plates.filter((p) => p.dishes.includes(d)); return on.length && on.length < m.plates.length ? `${d} (${on.map((p) => p.who).join(", ")} only)` : d; };
  return `${m.date} ${m.meal}: ${m.dishes.map(dish).join(", ")}`;
}
export const dishesText = (meals: readonly PlannedMeal[]): string => (meals.length ? meals.map(dishesLine).join("\n") : "(none)");
