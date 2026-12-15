// New dishes for a target the family's own dishes cannot meet (owner, 15 Dec): after a revise round, when a firm target gap is
// still left on meals this message may change, code builds one web search from household facts only (cuisine, diet, the hard
// "no X" foods, the meal, the nutrient and which way), and one model call ("suggest") reads the results beside the family's
// dishes and returns 3 to 5 real dishes with their numbers, in the dish book's shape. Code drops any a hard need keeps off (the
// contents check), keeps the rest in the dish book as suggestions (numbers cached), and the next revise may use them up to the
// new-dish allowance. With no search on this Flock, or a failed one, the call answers from its own knowledge. Never a name, an
// age, a health reason or any other personal detail in the search. At most one search a message (cycle.ts).
import type { Ask } from "./ask";
import { forbiddenBy, hardNeedBreakList } from "./check";
import { FOOD_GROUPS, words } from "./contents";
import { mealMinutes } from "./slots";
import { MEASURES, NUTRIENTS, PORTION_KINDS, type Gap, type Measure, type Nutrient, type Numbers, type PortionKind } from "./nutrition";
import { NATURAL_UNIT } from "./numbers";
import { allNeeds, type Household, type Need, type PlannedMeal } from "./types";
import type { WebSearch } from "../model";
import { dishOfferLine, gapLine } from "../messages";
import { weekdayLong } from "../dates";

/** A dish found for a gap, in the dish book's shape, with what it contains (for the hard-need check). */
export type FoundDish = { dish: string; meal: string; kind: PortionKind; unit: Measure; per: Numbers; contains: string[] };

/** The words a nutrient is searched by, per direction. */
const WAY: Record<Nutrient, { up: string; down: string }> = {
  kcal: { up: "high calorie", down: "low calorie" }, protein_g: { up: "high protein", down: "low protein" }, carbs_g: { up: "high carb", down: "low carb" },
  fat_g: { up: "high fat", down: "low fat" }, fibre_g: { up: "high fibre", down: "low fibre" },
};
/** Regions and cuisines a family's own words may name; any other words never reach the search. */
const CUISINES = ["north indian", "south indian", "gujarati", "punjabi", "bengali", "maharashtrian", "rajasthani", "kerala", "tamil", "andhra", "telugu", "karnataka",
  "kannada", "konkani", "goan", "kashmiri", "bihari", "odia", "assamese", "sindhi", "marwari", "udupi", "chettinad", "hyderabadi", "mangalorean", "parsi"];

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

/** Food words a "no X" may name in a search: the food groups and their members, and the foods families commonly keep off. Any
 *  other word of a rule (a health reason, a name, a faith, "household") never reaches the search (owner, 15 Dec: diet facts
 *  only). */
const SEARCH_FOODS = new Set([...Object.keys(FOOD_GROUPS), ...Object.values(FOOD_GROUPS).flat(),
  "sugar", "jaggery", "honey", "salt", "potato", "aloo", "brinjal", "baingan", "eggplant", "tomato", "rice", "soy", "soya", "tofu", "sesame", "coconut",
  "corn", "maize", "chilli", "chili", "spice", "spicy", "oil", "fried", "sweet", "dessert", "banana", "mango", "jackfruit", "pumpkin", "cauliflower",
  "cabbage", "pea", "rajma", "chana", "chickpea", "dal", "lentil", "bean", "carrot", "beetroot", "radish", "okra", "bhindi", "spinach", "palak", "maida",
  "fruit", "caffeine", "coffee", "tea", "chocolate", "alcohol", "wine", "beer", "mustard", "fenugreek", "methi", "yeast", "vinegar", "sprout", "root",
  "vegetable", "red meat", "white rice", "refined flour", "processed food", "junk food", "fried food", "deep fried"].map((w) => words(w).join(" ")));
/** Words that make a meal kind, by what a slot is called; a slot's own name never reaches the search. */
const MEAL_KINDS: [RegExp, string][] = [[/\bbreakfast|\bbrunch|\bnashta\b/, "breakfast"], [/\blunch|\btiffin|\bbox\b|\bdabba/, "lunch"],
  [/\bdinner|\bsupper/, "dinner"], [/\bsnack|\btea\b|\bchai\b|\bshake|\bsmoothie/, "snack"]];
/** The kind of a slot (breakfast, lunch, dinner, snack): by its name's words, else by when it is eaten. */
export function mealKind(h: Pick<Household, "routine">, slot: string): string {
  const k = slot.toLowerCase();
  const named = MEAL_KINDS.find(([re]) => re.test(k))?.[1];
  if (named) return named;
  const at = mealMinutes(h.routine.meals, slot);
  return at < 11 * 60 ? "breakfast" : at < 15 * 60 + 30 ? "lunch" : at < 18 * 60 + 30 ? "snack" : "dinner";
}

/** The search, built by code from household facts only (never a name, an age, a health reason, a faith or a slot's own name):
 *  the cuisine the family's words name (else Indian), vegetarian, vegan or eggless when a hard rule says so, up to four foods
 *  their hard "no X" rules keep off (food words only), the kind of meal, and the nutrient's way. */
export function searchFor(h: Household, gap: Gap, meals: readonly string[]): { objective: string; search_queries: string[] } {
  const said = [...h.routine.meals.map((m) => m.usual ?? ""), ...h.routine.words].map(lc).join(" ");
  const cuisine = CUISINES.find((c) => said.includes(c)) ?? "";
  const hard = hardNeedsOf(h, gap.who);
  const text = hard.map((x) => lc(x.text)).join(" ");
  const no = [...new Set(hard.flatMap((x) => forbiddenBy(x.text).map((f) => f.join(" "))))].filter((f) => SEARCH_FOODS.has(f));
  const diet = /\bvegan\b/.test(text) ? "vegan" : /\bvegetarian\b/.test(text) && !/\bnon[- ]vegetarian\b/.test(text) ? "vegetarian"
    : no.some((f) => f === "egg") ? "eggless" : "";
  const way = gap.target.min != null && gap.have < gap.target.min ? WAY[gap.target.nutrient].up : WAY[gap.target.nutrient].down;
  const without = no.filter((f) => !(["vegetarian", "vegan"].includes(diet) && ["meat", "seafood", "fish", "chicken", "mutton", "pork", "beef"].includes(f)) && !(diet === "eggless" && f === "egg")).slice(0, 4);
  const kind = [diet, cuisine || "indian"].filter(Boolean).join(" ");
  const ms = [...new Set(meals.map((m) => mealKind(h, m)))].slice(0, 3);
  return {
    objective: `Home-cooked ${kind} ${ms.join(" or ")} dishes that are ${way}${without.length ? `, without ${without.join(", ")}` : ""}.`,
    search_queries: ms.map((m) => `${way} ${kind} ${m} recipes${without.length ? ` without ${without.join(" ")}` : ""}`),
  };
}

export const SUGGEST_SYSTEM = `You suggest real home dishes for a family's meal planner, for one nutrition target the family's own dishes
cannot meet. Read the web search results (when there are any; else use your own knowledge) beside what the family eats, and answer 3 to
5 real, well-known dishes that fit this family's food (their cuisine and diet, never a food their rules keep off) and move the day toward
the target at the meal given. Never a dish they already have. For each: dish (its usual name), meal (one of the meals given), kind (what
part of a meal it is: ${PORTION_KINDS.join(", ")}), unit (one household measure: piece for countable items, bowl 150 ml, cup 200 ml, tbsp,
tsp), its numbers for ONE unit as plain estimates (${NUTRIENTS.join(", ")}: kcal, grams for the rest), and contains: its main
ingredients, a word or two each.`;

export const SUGGEST_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, meal: { type: "string" }, kind: { type: "string", enum: [...PORTION_KINDS] }, unit: { type: "string", enum: [...MEASURES] },
  kcal: { type: "number" }, protein_g: { type: "number" }, carbs_g: { type: "number" }, fat_g: { type: "number" }, fibre_g: { type: "number" },
  contains: { type: "array", items: { type: "string" } } },
  required: ["dish", "meal", "kind", "unit", ...NUTRIENTS, "contains"] } } }, required: ["dishes"] };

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
    "", results.length ? `Web search results:\n${results.map((r) => `- ${r.title}: ${r.snippet}`).join("\n")}` : "Web search results: none (use your own knowledge).",
  ].join("\n");
  const r = await ask<{ dishes?: Record<string, unknown>[] }>("suggest", { system: SUGGEST_SYSTEM, user, schema: SUGGEST_SCHEMA });
  if (!r.ok) { log(`suggest: not read (${r.code})`); return []; }
  const have = new Set([...i.familyDishes, ...usual].map((d) => words(d).join(" ")));
  const out: FoundDish[] = [];
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = String(x?.dish ?? "").trim(), key = words(dish).join(" ");
    const meal = i.meals.find((m) => lc(m) === lc(x?.meal)) ?? i.meals[0];
    const kind = PORTION_KINDS.find((k) => k === x?.kind);
    const vals = NUTRIENTS.map((n) => (typeof x?.[n] === "number" && Number.isFinite(x[n] as number) && (x[n] as number) >= 0 ? (x[n] as number) : null));
    if (!dish || !kind || have.has(key) || out.some((o) => words(o.dish).join(" ") === key) || vals.some((v) => v === null)) continue;
    const unit = MEASURES.find((u) => u === x.unit) ?? NATURAL_UNIT[kind];
    const contains = (Array.isArray(x.contains) ? x.contains : []).map((c) => String(c).trim().toLowerCase()).filter(Boolean);
    out.push({ dish, meal, kind, unit, per: Object.fromEntries(NUTRIENTS.map((n, k) => [n, vals[k]!])) as Numbers, contains });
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

/** A found dish as the revise round reads it: "- Moong chilla (Breakfast; per piece: 120 kcal, 8 g protein, 15 g carbs, 3 g fat, 2 g fibre)". */
export const foundLine = (f: FoundDish): string =>
  `- ${f.dish} (${f.meal}; per ${f.unit}: ${NUTRIENTS.map((n) => `${Math.round(f.per[n] * 10) / 10} ${LABEL[n]}`).join(", ")})`;

const NAME: Record<Nutrient, string> = { kcal: "kcal", protein_g: "protein", carbs_g: "carbs", fat_g: "fat", fibre_g: "fibre" };
const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const nameOf = (h: Household, id: string): string => h.tree.find((n) => n.id === id)?.name?.trim() || "Someone";

/** The plain line for the target gaps left (messages.ts gapLine), one per person and nutrient, the two furthest off: where they
 *  are on the gap's days (the middle day's amount) and the family's own bound. `speaker`: the person told, said as "you". */
export function gapsSaid(h: Household, gaps: readonly Gap[], speaker: string | null = null, plan: readonly PlannedMeal[] = []): string {
  // The days in range: the dates planned (home-cooked), else the gaps' own.
  const inRange = new Set(plan.filter((m) => m.status === "cook").map((m) => m.date));
  const by = new Map<string, Gap[]>();
  for (const g of gaps) by.set(`${g.who}|${g.target.nutrient}`, [...(by.get(`${g.who}|${g.target.nutrient}`) ?? []), g]);
  const groups = [...by.values()].sort((a, b) => b.length - a.length).slice(0, 2);
  return groups.map((gs) => {
    const g = gs[0], kcal = g.target.nutrient === "kcal";
    const have = median(gs.map((x) => x.have));
    return gapLine({ name: nameOf(h, g.who), you: !!speaker && speaker === g.who, have: kcal ? Math.round(have / 10) * 10 : Math.round(have), nutrient: NAME[g.target.nutrient], kcal,
      min: g.target.min ?? null, max: g.target.max ?? null, days: [...new Set(gs.map((x) => x.date))].sort().map(weekdayLong),
      most: new Set(gs.map((x) => x.date)).size * 2 > Math.max(inRange.size, new Set(gs.map((x) => x.date)).size) && new Set(gs.map((x) => x.date)).size >= 2 });
  }).join(" ");
}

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
