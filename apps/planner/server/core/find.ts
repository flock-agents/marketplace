// Dishes found for what a failed plan is missing (step 8b; owner, 21 Dec): only when the scorer fails a plan because the options the
// planner had ran out and says what dishes it is missing (decide.ts `missing`), before the one revise. One model call names about 8
// to 12 real dishes from its own knowledge (no web search for ideas) that fit the family's cuisine, diet and rules. Code reads each
// one's numbers through the numbers read (numbers.ts: the catalog first, then ingredients), leaves out any a hard rule keeps off now
// (check.ts checkPlan, by its name and by what it contains), and the loop keeps the rest in the dish book as suggestions
// (dishBook.ts keepFoundDishes), never the family's own until they say yes. The revise may use them.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { checkPlan } from "./check";
import { familyText } from "./decide";
import { memoryStore, type IngredientGrams, type IngredientSource } from "./ingredients";
import { LABEL, NUTRIENTS, type Measure, type Numbers, type NutritionTarget } from "./nutrition";
import { readNumbers } from "./numbers";
import { presentAt } from "./presence";
import { allNeeds, type Household, type PlannedMeal } from "./types";

/** A dish found, in the dish book's shape: the meal it was named for, its numbers for one `unit`, what it contains (for the hard
 *  rules) and its ingredients as the numbers read gave them. */
export type FoundDish = { dish: string; meal: string; unit: Measure; per: Numbers; contains: string[]; ingredients?: IngredientGrams[] };

export const FIND_SYSTEM = `You name real home dishes for a family's meal planner, for what its plan is missing. Name about 8 to 12
well-known dishes this family would cook and eat: of their own cuisine and diet, never a food their rules keep off, never a dish
they already have, each one specific dish someone can cook from its name. Use what you know. For each: dish (its usual name), meal
(one of the meals given) and contains (its main ingredients and what it is cooked with, a word or two each). Return JSON.`;

export const FIND_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, meal: { type: "string" }, contains: { type: "array", items: { type: "string" } } }, required: ["dish", "meal", "contains"] } } },
  required: ["dishes"] };

/** The most dishes kept from one find. */
const MAX_FOUND = 12;

export type FindInput = { household: Household; missing: string; meals: readonly string[]; plan: PlannedMeal[]; history: PlannedMeal[];
  /** The family's own dishes and history (and the plan's): never named again. */ familyDishes: readonly string[];
  /** The numbers read's sources (the dish book's ingredient table, search and catalog); none: a table in memory. */ src?: IngredientSource;
  /** What a dish the book knows contains (the hard-rule check of a dish found by another name). */ has?: (dish: string) => string[] | null;
  log?: (l: string) => void };

/** The dishes found for what the plan is missing, each with its numbers and clear of every hard rule now. Nothing found, a failed
 *  call or no numbers read: none. */
export async function findDishes(ask: Ask, i: FindInput): Promise<FoundDish[]> {
  const log = i.log ?? (() => {});
  const theirs = [...new Map([...i.familyDishes, ...i.plan.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)])].map((d) => [norm(d), d.trim()])).values()];
  const user = [
    familyText({ household: i.household, plan: i.plan, history: i.history, toScore: [], changeable: [] }),
    `Dishes they already have (never name these): ${theirs.join(", ") || "(none)"}.`,
    `Meals: ${i.meals.join(", ")}.`,
    `What the plan is missing: ${i.missing}`,
  ].join("\n");
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("find", { system: FIND_SYSTEM, user, schema: FIND_SCHEMA });
  if (!r.ok) { log(`find: not read (${r.code})`); return []; }
  const have = new Set(theirs.map(norm));
  const named: { dish: string; meal: string; contains: string[] }[] = [];
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = String(x?.dish ?? "").trim(), k = norm(dish);
    const meal = i.meals.find((m) => m.trim().toLowerCase() === String(x?.meal ?? "").trim().toLowerCase()) ?? i.meals[0];
    if (!dish || !meal || have.has(k) || named.some((y) => norm(y.dish) === k)) continue;
    named.push({ dish, meal, contains: (Array.isArray(x.contains) ? x.contains : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean) });
  }
  // A dish a hard rule keeps off anyone at its meal (by its name or what it contains) is left out: it is cooked once for all.
  const hard = new Set(allNeeds(i.household).filter((n) => n.hard).map((n) => n.id));
  const clear = named.filter((f) => {
    const date = i.plan.find((m) => m.meal.trim().toLowerCase() === f.meal.trim().toLowerCase())?.date ?? i.plan[0]?.date ?? "";
    const present = presentAt(i.household.tree, i.household.routine.where, date, f.meal, i.household.routine.meals);
    const meal: PlannedMeal = { date, meal: f.meal, status: "cook", dishes: [f.dish], plates: present.map((e) => ({ who: e.who, dishes: [f.dish] })), cook: null, note: null };
    const has = (d: string) => (norm(d) === norm(f.dish) ? f.contains : i.has?.(d) ?? null);
    const breaks = checkPlan([meal], i.household, { locked: new Set(), has }).filter((p) => hard.has(p.need) && p.exclude);
    if (breaks.length) log(`find: ${f.dish} left out: ${breaks.map((b) => b.text).join(" ")}`);
    return !breaks.length;
  });
  if (!clear.length) { log("find: no dish found"); return []; }
  const n = await readNumbers(ask, clear.map((f) => f.dish), undefined, undefined, i.src ?? { store: memoryStore(), log });
  if (!n.ok) { log(`find: numbers not read (${n.code})`); return []; }
  const out = clear.flatMap((f): FoundDish[] => {
    const row = n.json.find((x) => norm(x.dish) === norm(f.dish));
    return row?.per ? [{ ...f, unit: row.unit, per: row.per, ...(row.ingredients.length ? { ingredients: row.ingredients } : {}) }] : [];
  }).slice(0, MAX_FOUND);
  log(`find: found ${out.map((f) => `${f.dish} (${f.meal})`).join(", ") || "none with numbers"}`);
  return out;
}

/** The most found dishes update_plan offers the family (owner, 22 Dec: a long offer reads badly). All found stay in the dish book. */
export const FOUND_OFFERED = 3;
/** The found dishes offered (owner, 22 Dec): at most FOUND_OFFERED. For someone's target, the richest in its nutrient per serving
 *  (a target with only a limit: the lightest in it); otherwise the first as found. */
export function offeredFound(found: readonly FoundDish[], target?: Pick<NutritionTarget, "nutrient" | "min" | "max"> | null): FoundDish[] {
  if (!target) return found.slice(0, FOUND_OFFERED);
  const k = target.nutrient, more = target.min != null || target.max == null;
  return [...found].sort((a, b) => (more ? b.per[k] - a.per[k] : a.per[k] - b.per[k])).slice(0, FOUND_OFFERED);
}

/** A found dish's numbers for one serving, in plain words: "one piece: 120 kcal, 8 g protein, 15 g carbs, 3 g fat, 2 g fibre". */
export const servingText = (f: Pick<FoundDish, "unit" | "per">): string => `one ${f.unit}: ${NUTRIENTS.map((k) => `${Math.round(f.per[k])} ${LABEL[k]}`).join(", ")}`;
/** A dish found as the revise reads it: "- Moong dal chilla (Breakfast; one piece: 120 kcal, ...)". */
export const foundLine = (f: FoundDish): string => `- ${f.dish} (${f.meal}; ${servingText(f)})`;
