// New dishes for a target the family's own dishes cannot meet (owner, 15 Dec): after a revise round, when a firm target gap is
// still left on meals this message may change, code builds one web search from household facts only (cuisine, diet, the hard
// "no X" foods, the meal, the nutrient and which way), and one model call ("suggest") reads the results beside the family's
// dishes and returns 3 to 5 real dishes with their numbers, in the dish book's shape. Code drops any a hard need keeps off (the
// contents check), keeps the rest in the dish book as suggestions (numbers cached), and the next revise may use them up to the
// new-dish allowance. With no search on this Flock, or a failed one, the call answers from its own knowledge. Never a name, an
// age, a health reason or any other personal detail in the search. At most one search a message (cycle.ts).
import type { Ask } from "./ask";
import { catalogDishNumbers, cuisinesOf, ingredientsOf, type CatalogNumbers } from "./catalog";
import { nodeStage, stagePortion } from "./stages";
import { checkPlan, forbiddenBy, hardNeedBreakList } from "./check";
import { KNOWN_FOODS, words } from "./contents";
import { mealMinutes } from "./slots";
import { densityText, MEASURES, NUTRIENTS, per100kcal, portionNumbersText, servingsOf, type Gap, type Measure, type Nutrient, type Numbers } from "./nutrition";
import { allNeeds, type Household, type Need, type PlannedMeal } from "./types";
import type { WebSearch } from "../model";
import { dishOfferLine } from "../messages";

/** A dish found for a gap, in the dish book's shape, with what it contains (for the hard-need check). */
export type FoundDish = { dish: string; meal: string; unit: Measure; per: Numbers; contains: string[] };

/** The words a nutrient is searched by, per direction. */
const WAY: Record<Nutrient, { up: string; down: string }> = {
  kcal: { up: "high calorie", down: "low calorie" }, protein_g: { up: "high protein", down: "low protein" }, carbs_g: { up: "high carb", down: "low carb" },
  fat_g: { up: "high fat", down: "low fat" }, fibre_g: { up: "high fibre", down: "low fibre" },
};
const lc = (s: unknown) => String(s ?? "").toLowerCase();
/** The hard needs that hold for a person: their own and those of every group above them (the household's). */
function hardNeedsOf(h: Household, who: string): Need[] {
  const up = new Set<string>();
  for (let x: string | null | undefined = who, n = 0; x && n < 50; x = h.tree.find((t) => t.id === x)?.parent, n++) up.add(x);
  return allNeeds(h).filter((x) => x.hard && up.has(x.node));
}

/** The one gap a message searches for: the person and nutrient furthest from their bound, by share of it. */
export function gapToSearch(gaps: readonly Gap[]): Gap | null {
  const far = (g: Gap) => (g.target.min != null && g.have < g.target.min ? (g.target.min - g.have) / Math.max(g.target.min, 1)
    : g.target.max != null ? (g.have - g.target.max) / Math.max(g.target.max, 1) : 0);
  return [...gaps].sort((a, b) => far(b) - far(a))[0] ?? null;
}

/** Food words a "no X" may name in a search (contents.ts KNOWN_FOODS): any other word of a rule (a health reason, a name, a
 *  faith, "household") never reaches the search (owner, 15 Dec: diet facts only). */
const SEARCH_FOODS = KNOWN_FOODS;
/** The kind of a slot for the search (breakfast, lunch, snack, dinner): by when it is eaten only (round 7 S12: a slot's name is
 *  never read for it, and never reaches the search). */
export function mealKind(h: Pick<Household, "routine">, slot: string): string {
  const at = mealMinutes(h.routine.meals, slot);
  return at < 11 * 60 ? "breakfast" : at < 15 * 60 + 30 ? "lunch" : at < 18 * 60 + 30 ? "snack" : "dinner";
}

/** The search, built by code from household facts only (never a name, an age, a health reason, a faith or a slot's own name):
 *  the kind of meal by its time, the nutrient's way, and up to four foods their hard "no X" rules keep off (food words only).
 *  Cuisine and diet are the suggest model's to judge from their rules and words (round 7 S11), never the search's. */
export function searchFor(h: Household, gap: Gap, meals: readonly string[]): { objective: string; search_queries: string[] } {
  const no = [...new Set(hardNeedsOf(h, gap.who).flatMap((x) => forbiddenBy(x.text).map((f) => f.join(" "))))].filter((f) => SEARCH_FOODS.has(f)).slice(0, 4);
  const way = gap.target.min != null && gap.have < gap.target.min ? WAY[gap.target.nutrient].up : WAY[gap.target.nutrient].down;
  const ms = [...new Set(meals.map((m) => mealKind(h, m)))].slice(0, 3);
  return {
    objective: `Home-cooked ${ms.join(" or ")} dishes that are ${way}${no.length ? `, without ${no.join(", ")}` : ""}.`,
    search_queries: ms.map((m) => `${way} home-cooked ${m} recipes${no.length ? ` without ${no.join(" ")}` : ""}`),
  };
}

export const SUGGEST_SYSTEM = `You suggest real home dishes for a family's meal planner, for one nutrition target the family's own dishes
cannot meet. Read the web search results (when there are any; else use your own knowledge) beside what the family eats, and answer 3 to
5 real, well-known dishes that fit this family's food (their cuisine and diet, as their rules and words show; never a food their rules
keep off) and move the day toward
the target at the meal given. Never a dish they already have. For each: dish (its usual name), meal (one of the meals given), unit (one household measure by the type of food: piece for countable items, katori 150 ml for dal,
sabzi, curd or soup, big bowl 300 ml for rice, biryani, noodles or pasta, glass 250 ml for milk, buttermilk, lassi or juice, cup
200 ml for chai or coffee, tbsp, tsp), its numbers for ONE unit as plain estimates (${NUTRIENTS.join(", ")}: kcal, grams for the rest), and contains: its main
ingredients, a word or two each.`;

/** The answer's shape: `meal` is one of the meals given, by name (round 7 S12: no matching back by kind). */
export const suggestSchema = (meals: readonly string[]) => ({ type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, meal: { type: "string", enum: [...meals] }, unit: { type: "string", enum: [...MEASURES] },
  kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, fibre_g: { type: "number" },
  contains: { type: "array", items: { type: "string" } } },
  required: ["dish", "meal", "unit", ...NUTRIENTS, "contains"] } } }, required: ["dishes"] });

const LABEL: Record<Nutrient, string> = { kcal: "kcal", protein_g: "g protein", carbs_g: "g carbs", fat_g: "g fat", fibre_g: "g fibre" };
const MAX_FOUND = 5;

export type SuggestInput = { household: Household; gap: Gap; meals: string[]; plan: readonly PlannedMeal[]; familyDishes: readonly string[];
  search?: WebSearch; log?: (l: string) => void };

/** One search (when the platform gives one) and one suggest call: the dishes found, cleaned and checked against the person's hard
 *  needs (a dish one keeps off, by its name or what it contains, is dropped). Nothing found, or a failed call: none. */
export async function suggestDishes(ask: Ask, i: SuggestInput): Promise<FoundDish[]> {
  const log = i.log ?? (() => {});
  const q = searchFor(i.household, i.gap, i.meals);
  let results: { title: string; snippet: string }[] = [];
  if (i.search) {
    const r = await i.search({ objective: q.objective, search_queries: q.search_queries, num: 8 }).catch((e) => ({ ok: false as const, code: "unavailable", message: String(e) }));
    if (r.ok) results = r.results.slice(0, 8).map((x) => ({ title: x.title, snippet: x.snippet }));
    log(r.ok ? `suggest: searched ${JSON.stringify(q.search_queries)}, ${results.length} results` : `suggest: no search (${r.code}), from the model's own knowledge`);
  } else log("suggest: this Flock gives no search, from the model's own knowledge");
  const way = i.gap.target.min != null && i.gap.have < i.gap.target.min ? `at least ${i.gap.target.min}` : `at most ${i.gap.target.max}`;
  const usual = [...new Set(i.plan.filter((m) => i.meals.some((x) => lc(x) === lc(m.meal))).flatMap((m) => m.dishes))];
  const user = [
    `What to find: ${q.objective}`,
    `The target: ${way} ${LABEL[i.gap.target.nutrient]} a day; the day is at about ${Math.round(i.gap.have)} now.`,
    `Meals: ${i.meals.join(", ")}.`,
    `What this family eats at these meals now: ${usual.join(", ") || "(nothing planned)"}.`,
    `Dishes they already have (never suggest these): ${i.familyDishes.join(", ") || "(none)"}.`,
    `Their rules for this person (judge diet from these): ${hardNeedsOf(i.household, i.gap.who).map((x) => x.text).join("; ") || "(none)"}.`,
    `Their own words about their food (judge cuisine from these): ${[...i.household.routine.meals.map((m) => m.usual ?? ""), ...i.household.routine.words].filter(Boolean).join("; ") || "(none)"}.`,
    "", results.length ? `Web search results:\n${results.map((r) => `- ${r.title}: ${r.snippet}`).join("\n")}` : "Web search results: none (use your own knowledge).",
  ].join("\n");
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("suggest", { system: SUGGEST_SYSTEM, user, schema: suggestSchema(i.meals) });
  if (!r.ok) { log(`suggest: not read (${r.code})`); return []; }
  const have = new Set([...i.familyDishes, ...usual].map((d) => words(d).join(" ")));
  const out: FoundDish[] = [];
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = String(x?.dish ?? "").trim(), key = words(dish).join(" ");
    // A dish found for a meal the gap is not on is dropped, never moved to another meal (a breakfast dish is no dinner).
    const meal = i.meals.find((m) => lc(m).trim() === lc(x?.meal).trim());
    const unit = MEASURES.find((u) => u === x?.unit);
    const vals = NUTRIENTS.map((n) => (typeof x?.[n] === "number" && Number.isFinite(x[n] as number) && (x[n] as number) >= 0 ? (x[n] as number) : null));
    if (dish && !meal) log(`suggest: ${dish} dropped: found for ${String(x?.meal ?? "no meal")}, which the gap is not on`);
    if (!dish || !meal || !unit || have.has(key) || out.some((o) => words(o.dish).join(" ") === key) || vals.some((v) => v === null)) continue;
    const contains = (Array.isArray(x.contains) ? x.contains : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean);
    out.push({ dish, meal, unit, per: Object.fromEntries(NUTRIENTS.map((n, k) => [n, vals[k]!])) as Numbers, contains });
  }
  // A dish a hard need keeps off the person's plate (or anyone's at a meal the family eats together), by its name or what it
  // contains, is dropped (check.ts hardNeedBreakList, the loop's own check).
  const date = i.gap.date;
  const kept = out.filter((f) => {
    const who = i.household.routine.oneMeal ? i.household.tree.filter((n) => n.kind === "person").map((n) => n.id) : [i.gap.who];
    const meal: PlannedMeal = { date, meal: f.meal, status: "cook", dishes: [f.dish], plates: who.map((w) => ({ who: w, dishes: [f.dish] })), cook: null, note: null };
    const breaks = hardNeedBreakList([meal], i.household, undefined, (d) => (words(d).join(" ") === words(f.dish).join(" ") ? f.contains : null)).filter((b) => who.includes(b.who));
    if (breaks.length) log(`suggest: ${f.dish} dropped: ${breaks.map((b) => `"${b.need.text}"`).join(", ")}`);
    return !breaks.length;
  }).slice(0, MAX_FOUND);
  log(`suggest: found ${kept.map((f) => `${f.dish} (${f.meal})`).join(", ") || "none"}`);
  return kept;
}

/** A nutrient as the revise's list of rich dishes names it. */
export const NUTRIENT_WORD: Record<Nutrient, string> = { kcal: "calories", protein_g: "protein", carbs_g: "carbohydrate", fat_g: "fat", fibre_g: "fibre" };
/** The most catalog dishes a revise is shown for a nutrient someone is short of. */
export const MAX_RICH = 8;
/** The least a listed dish gives of a grams nutrient at the person's portion (else per unit): less does not move a daily target. */
export const MIN_RICH_GRAMS = 3;
/** Catalog dishes rich in the nutrient a person is short of (a `min` gap), per one unit (catalog-numbers.json), for the revise to
 *  choose from (owner, 16 Dec: the model chooses, never forced): at most two of a kind, none the family's rules keep off the
 *  person's plate (or anyone's when the family eats one meal), as the plan's own rule check reads them (check.ts checkPlan: a
 *  rule's shape, or its plain "no X" by the dish's name or the catalog's ingredients; the person's needs and the household's).
 *  Order (protein tune T4): the family's own dishes (`theirs`: their dish book, history and plan) first, then those of the regions
 *  they cook (code counts the catalog regions of their own dishes: the main ones), then the rest; each by density. `meal` and
 *  the gap's date place the check. Each line as foundLine reads, with no meal: "- Chicken curry (per katori: 210 kcal, …)". */
export function richDishes(h: Household, gap: Gap, meal: string, o: { theirs?: readonly string[] } = {}): string[] {
  const k = gap.target.nutrient;
  // The person's portion of each (their own row, else the catalog's for their stage), beside its numbers per unit and the nutrient
  // per 100 kcal; the options ranked by that density (owner, 17 Dec: swap before adding), by grams per unit for calories.
  const person = h.tree.find((n) => n.id === gap.who);
  const stage = person ? nodeStage(person) : null;
  const portionOf = (dish: string, c: CatalogNumbers): number | null => {
    const own = person ? servingsOf(dish, { unit: c.unit, per: c.per, from: "model" }, meal, person, person.needs ?? []) : null;
    return own ?? (stage && c.man > 0 ? stagePortion(c.man, c.unit, stage) : null);
  };
  const density = (x: { numbers: CatalogNumbers }) => per100kcal(x.numbers.per, k) ?? x.numbers.per[k];
  const who = h.routine.oneMeal ? h.tree.filter((n) => n.kind === "person").map((n) => n.id) : [gap.who];
  const fits = (dish: string) => {
    const m: PlannedMeal = { date: gap.date, meal, status: "cook", dishes: [dish], plates: who.map((w) => ({ who: w, dishes: [dish] })), cook: null, note: null };
    return !checkPlan([m], h, { locked: new Set(), has: (d) => (d === dish ? ingredientsOf(d) : null) })
      .some((p) => p.exclude && (p.who === null || who.includes(p.who)));
  };
  // The family's own dishes, and the regions they cook: each own dish the catalog knows shares one vote among its regions; the main
  // ones are those with at least half the top region's votes.
  const key = (d: string) => words(d).join(" ");
  const own = new Set((o.theirs ?? []).map(key));
  const votes = new Map<string, number>();
  for (const d of new Set(o.theirs ?? [])) { const c = cuisinesOf(d); for (const r of c) votes.set(r, (votes.get(r) ?? 0) + 1 / c.length); }
  const top = Math.max(0, ...votes.values());
  const main = new Set([...votes].filter(([, v]) => top > 0 && v >= top / 2).map(([r]) => r));
  const tier = (d: string) => (own.has(key(d)) ? 0 : main.size && cuisinesOf(d).some((r) => main.has(r)) ? 1 : 2);
  const rank = (a: { dish: string; numbers: CatalogNumbers }, b: { dish: string; numbers: CatalogNumbers }) => tier(a.dish) - tier(b.dish) || density(b) - density(a);
  const perKind = new Map<string, number>();
  const out: string[] = [];
  for (const x of catalogDishNumbers().sort(rank)) {
    if (out.length >= MAX_RICH) break;
    if ((perKind.get(x.kind) ?? 0) >= 2 || x.numbers.per[k] <= 0) continue;
    // Too little to move a day's target (protein tune, live eval: chutneys, dense only for being tiny, took two places): under
    // MIN_RICH_GRAMS of a grams nutrient at their portion (else per unit) is not listed.
    const count = portionOf(x.dish, x.numbers);
    if (k !== "kcal" && x.numbers.per[k] * (count ?? 1) < MIN_RICH_GRAMS) continue;
    if (!fits(x.dish)) continue;
    perKind.set(x.kind, (perKind.get(x.kind) ?? 0) + 1);
    const dense = densityText(x.numbers.per, k);
    const theirs = count !== null && person ? `; ${person.name}'s portion ${count} ${x.numbers.unit}: ${portionNumbersText(x.numbers.per, count, [k])}` : "";
    out.push(`- ${x.dish} (per ${x.numbers.unit}: ${NUTRIENTS.map((n) => `${Math.round(x.numbers.per[n] * 10) / 10} ${LABEL[n]}`).join(", ")}${theirs}${dense ? `; ${dense}` : ""})`);
  }
  return out;
}

/** A found dish as the revise round reads it: "- Moong chilla (Breakfast; per piece: 120 kcal, 8 g protein, 15 g carbs, 3 g fat, 2 g fibre)". */
export const foundLine = (f: FoundDish): string =>
  `- ${f.dish} (${f.meal}; per ${f.unit}: ${NUTRIENTS.map((n) => `${Math.round(f.per[n] * 10) / 10} ${LABEL[n]}`).join(", ")})`;

const nameOf = (h: Household, id: string): string => h.tree.find((n) => n.id === id)?.name?.trim() || "Someone";

/** The offer of found dishes the plan did not use (over the new-dish allowance, or no meal reached): at the meal most of them were
 *  found for, up to three, none offered before. Null when there is none. */
export function dishOffer(h: Household, found: readonly FoundDish[], plan: readonly PlannedMeal[], gaps: readonly Gap[], offered: readonly string[], speaker: string | null = null): { line: string; dishes: string[] } | null {
  const onPlan = new Set(plan.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]).map((d) => words(d).join(" ")));
  const before = new Set(offered.map((d) => words(d).join(" ")));
  const left = found.filter((f) => !onPlan.has(words(f.dish).join(" ")) && !before.has(words(f.dish).join(" ")));
  if (!left.length || !gaps.length) return null;
  const count = new Map<string, number>();
  for (const f of left) count.set(f.meal, (count.get(f.meal) ?? 0) + 1);
  const meal = [...count].sort((a, b) => b[1] - a[1])[0][0];
  const dishes = left.filter((f) => f.meal === meal).slice(0, 3).map((f) => f.dish);
  const who = gapToSearch(gaps)!.who;
  return { line: dishOfferLine(dishes, nameOf(h, who), meal, !!speaker && speaker === who), dishes };
}
