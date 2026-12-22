// search_meal_options (owner, 22 Dec): the Butler asks for new dishes when the planner says a person's target can't be reached with
// the family's meals, or when the family asks for something new. One web search through Flock (the search the numbers read uses for
// recipes, model.ts sdkSearch) for dishes that fit the need and the family's cuisine; one model call (purpose `find`) names candidates
// that are not the family's dishes, each with its main ingredients in raw grams for one unit. Code leaves out any a saved hard rule
// keeps off the people it is for (check.ts checkPlan, by name and by what it contains), works out one unit's numbers from the
// ingredients (ingredients.ts ingredientValues: the app's table, USDA, IFCT/INDB, the web, an estimate) and each person's portion by
// life stage (stages.ts), and answers up to 6 for the need, at most 2 per meal. It saves nothing and changes no meal: on a yes the Butler keeps the
// chosen ones (dishBook.ts keepFoundDishes) and calls update_plan. Restored from beta.5/6 (find.ts, offeredFound) as a tool.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { checkPlan } from "./check";
import { planningText } from "./context";
import { dishPer, ingredientValues, memoryStore, type IngredientGrams, type IngredientSource } from "./ingredients";
import { MEASURES, type Measure } from "./measures";
import { LABEL, NUTRIENTS, type Numbers, type Nutrient, type NutritionTarget } from "./nutrition";
import { portionPeople, type PortionPerson } from "./numbers";
import { rulesSection } from "./plan";
import { presentAt } from "./presence";
import { stagePortion } from "./stages";
import { allNeeds, type Household, type PlannedMeal } from "./types";
import type { WebSearch } from "../model";

/** A dish found: the meal it was named for, one `unit`'s numbers and ingredients, what it contains (for the hard rules) and a usual
 *  grown man's portion in that unit (each person's portion is their stage's share of it). */
export type FoundDish = { dish: string; meal: string; unit: Measure; per: Numbers; contains: string[]; ingredients: IngredientGrams[]; man: number };

export const FIND_SYSTEM = `You name real home dishes for a family's meal planner, for what they need. Name about 3 dishes for each meal given
that this family would cook and eat: of their own cuisine and diet, never a food their rules keep off, never a dish they already have, each one specific
dish someone can cook from its name. Use the search results and what you know. For each: dish (its usual name), meal (one of the meals
given), unit (how one portion of it is counted: one of ${MEASURES.join(", ")}), man (how many of that unit a grown man usually eats),
contains (its main ingredients and what it is cooked with, a word or two each) and ingredients (for one unit: each main ingredient raw,
in grams). Return JSON.`;

export const FIND_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, meal: { type: "string" }, unit: { type: "string", enum: [...MEASURES] }, man: { type: "number" },
  contains: { type: "array", items: { type: "string" } },
  ingredients: { type: "array", items: { type: "object", properties: { name: { type: "string" }, grams: { type: "number" } }, required: ["name", "grams"] } } },
  required: ["dish", "meal", "unit", "man", "contains", "ingredients"] } } }, required: ["dishes"] };

/** The most dishes named in one search. */
const MAX_NAMED = 12;
/** Search results given to the model. */
const SEARCH_RESULTS = 8;

export type FindInput = { household: Household; need: string;
  /** The people it is for (node ids); empty: everyone eating at the meal. */ who: readonly string[];
  meals: readonly string[]; plan: readonly PlannedMeal[];
  /** The family's own dishes and history: never named again, and the cuisine the search and the model go by. */ familyDishes: readonly string[];
  search?: WebSearch; src?: IngredientSource;
  /** What a dish the book knows contains (the hard-rule check of a dish found by another name). */ has?: (dish: string) => string[] | null;
  log?: (l: string) => void };

/** The dishes found for the need, each with its numbers and clear of every hard rule for the people it is for. A failed call, or
 *  none clear with numbers: none. */
export async function findDishes(ask: Ask, i: FindInput): Promise<FoundDish[]> {
  const log = i.log ?? (() => {});
  const theirs = [...new Map([...i.familyDishes, ...i.plan.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)])].map((d) => [norm(d), d.trim()])).values()];
  let found = "";
  if (i.search) {
    const r = await i.search({ objective: `Home recipes for ${i.meals.join(" or ")}: ${i.need}`, search_queries: [`${i.need} ${i.meals.join(" ")} recipes like ${theirs.slice(0, 4).join(", ")}`], num: SEARCH_RESULTS })
      .catch((e) => ({ ok: false as const, code: "error", message: e instanceof Error ? e.message : String(e) }));
    if (r.ok) found = r.results.slice(0, SEARCH_RESULTS).map((x) => `- ${x.title}: ${x.snippet}`).join("\n");
    else log(`find: search not used (${r.code})`);
  }
  const user = [
    "Household:", planningText(i.household), "", ...rulesSection(i.household),
    `Dishes they already have (never name these): ${theirs.join(", ") || "(none)"}.`,
    `Meals: ${i.meals.join(", ")}.`,
    `What they need: ${i.need}`,
    ...(found ? ["", "Search results:", found] : []),
  ].join("\n");
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("find", { system: FIND_SYSTEM, user, schema: FIND_SCHEMA });
  if (!r.ok) { log(`find: not read (${r.code})`); return []; }
  const have = new Set(theirs.map(norm));
  const named: Omit<FoundDish, "per">[] = [];
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = String(x?.dish ?? "").trim(), k = norm(dish);
    const meal = i.meals.find((m) => m.trim().toLowerCase() === String(x?.meal ?? "").trim().toLowerCase()) ?? i.meals[0];
    const unit = MEASURES.find((u) => u === String(x?.unit ?? "").trim().toLowerCase());
    const ingredients = (Array.isArray(x.ingredients) ? x.ingredients : []).map((g: { name?: unknown; grams?: unknown }) => ({ name: String(g?.name ?? "").trim(), grams: Number(g?.grams) }))
      .filter((g) => g.name && Number.isFinite(g.grams) && g.grams > 0);
    if (!dish || !meal || !unit || !ingredients.length || have.has(k) || named.some((y) => norm(y.dish) === k)) continue;
    const man = Number(x.man) > 0 ? Number(x.man) : 1;
    named.push({ dish, meal, unit, man, ingredients, contains: (Array.isArray(x.contains) ? x.contains : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean) });
    if (named.length >= MAX_NAMED) break;
  }
  const hard = new Set(allNeeds(i.household).filter((n) => n.hard).map((n) => n.id));
  const clear = named.filter((f) => {
    const date = i.plan.find((m) => m.meal.trim().toLowerCase() === f.meal.trim().toLowerCase())?.date ?? i.plan[0]?.date ?? "";
    const present = presentAt(i.household.tree, i.household.routine.where, date, f.meal, i.household.routine.meals).map((e) => e.who);
    const eaters = i.who.length ? i.who : present;
    const meal: PlannedMeal = { date, meal: f.meal, status: "cook", dishes: [f.dish], plates: eaters.map((who) => ({ who, dishes: [f.dish] })), cook: null, note: null };
    const has = (d: string) => (norm(d) === norm(f.dish) ? [...f.contains, ...f.ingredients.map((g) => g.name.toLowerCase())] : i.has?.(d) ?? null);
    const breaks = checkPlan([meal], i.household, { locked: new Set(), has }).filter((p) => hard.has(p.need) && p.exclude);
    if (breaks.length) log(`find: ${f.dish} left out: ${breaks.map((b) => b.text).join(" ")}`);
    return !breaks.length;
  });
  if (!clear.length) { log("find: no dish found"); return []; }
  const values = await ingredientValues(ask, clear.flatMap((f) => f.ingredients.map((g) => g.name)), i.src ?? { store: memoryStore(), log });
  const out = clear.flatMap((f): FoundDish[] => {
    const per = dishPer(f.ingredients, values);
    return per ? [{ ...f, per, ingredients: f.ingredients.map((g) => { const v = values.get(norm(g.name)); return v ? { ...g, source: v.source } : g; }) }] : [];
  });
  log(`find: found ${out.map((f) => `${f.dish} (${f.meal})`).join(", ") || "none with numbers"}`);
  return out;
}

/** The most found dishes offered, and the most for one meal (owner, 22 Dec: 3 were too few to rotate, live 33 put the one new
 *  breakfast at 4 breakfasts; now up to 6, at most 2 per meal). */
export const FOUND_OFFERED = 6;
export const FOUND_PER_MEAL = 2;
/** The dishes offered: at most FOUND_OFFERED, at most FOUND_PER_MEAL for one meal. Taken in order: for a target, the richest in its
 *  nutrient per unit (a target with only a limit: the lightest in it); otherwise as found. */
export function offeredFound(found: readonly FoundDish[], target?: Pick<NutritionTarget, "nutrient" | "min" | "max"> | null): FoundDish[] {
  const k = target?.nutrient, more = target ? target.min != null || target.max == null : true;
  const ordered = k ? [...found].sort((a, b) => (more ? b.per[k] - a.per[k] : a.per[k] - b.per[k])) : [...found];
  const out: FoundDish[] = [], perMeal = new Map<string, number>();
  for (const f of ordered) {
    if (out.length >= FOUND_OFFERED) break;
    const m = f.meal.trim().toLowerCase(), n = perMeal.get(m) ?? 0;
    if (n >= FOUND_PER_MEAL) continue;
    perMeal.set(m, n + 1);
    out.push(f);
  }
  return out;
}

/** The target a need is about: the first of the people's targets whose nutrient the need names ("protein", "calories"); none. */
export function targetOfNeed(h: Household, who: readonly string[], need: string): Pick<NutritionTarget, "nutrient" | "min" | "max"> | null {
  const words: Record<Nutrient, RegExp> = { kcal: /\b(k?cal|calories?|energy)\b/i, protein_g: /\bprotein\b/i, carbs_g: /\bcarb(s|ohydrates?)?\b/i, fat_g: /\bfats?\b/i, fibre_g: /\bfib(re|er)\b/i };
  const people = h.tree.filter((n) => n.kind === "person" && (!who.length || who.includes(n.id)));
  for (const n of people) for (const t of n.targets ?? []) if (words[t.nutrient].test(need)) return t;
  return null;
}

/** One unit's numbers in plain words: "one katori: 210 kcal, 14 g protein, 25 g carbs, 6 g fat, 4 g fibre". */
export const servingText = (unit: Measure, per: Numbers, count = 1): string =>
  `${count === 1 ? "one" : count} ${unit}: ${NUTRIENTS.map((k) => `${Math.round(per[k] * count)} ${LABEL[k]}`).join(", ")}`;

/** A found dish as search_meal_options answers it: one unit's numbers, and each tracked person's portion (their stage's share of a
 *  grown man's) with its numbers. */
export type MealOption = { dish: string; meal: string; one: string; portions?: { who: string; portion: string }[] };
export function optionOf(f: FoundDish, people: readonly PortionPerson[]): MealOption {
  const portions = people.flatMap((p) => {
    const count = p.stage ? stagePortion(f.man, f.unit, p.stage) : null;
    return count ? [{ who: p.name, portion: servingText(f.unit, f.per, count) }] : [];
  });
  return { dish: f.dish, meal: f.meal, one: servingText(f.unit, f.per), ...(portions.length ? { portions } : {}) };
}

/** The one plain line the Butler can say: the dishes and what each adds. */
export function optionsSay(options: readonly FoundDish[], target: Pick<NutritionTarget, "nutrient"> | null): string {
  if (!options.length) return "No new dish found that fits.";
  const k = target?.nutrient;
  return `New dishes that fit: ${options.map((f) => `${f.dish} (${f.meal}${k ? `, ${Math.round(f.per[k])} ${LABEL[k]} a ${f.unit}` : ""})`).join(", ")}.`;
}

/** search_meal_options' people for its portions: the tracked people it is for. */
export const peopleFor = (h: Household, who: readonly string[], facts: Parameters<typeof portionPeople>[1] = null): PortionPerson[] => portionPeople(h, facts).filter((p) => !who.length || who.includes(p.id));
