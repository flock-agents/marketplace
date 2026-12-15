// Nutrition math, pure: what a person's plate holds in numbers, per meal and per day. Code only adds up the numbers the model or
// the family gave; it never changes a plan. A dish with no numbers is unknown (never 0) and makes that person's day partial.
import { dishKey, matches } from "./shapes";
import { platesFor, presentAt } from "./presence";
import { mealKey, type Household, type Need, type PlannedMeal, type Said, type TreeNode } from "./types";
import { dayLabel } from "../dates";

export const NUTRIENTS = ["kcal", "protein_g", "carbs_g", "fat_g", "fibre_g"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];
export type Numbers = Record<Nutrient, number>;

export const PORTION_KINDS = ["bread", "rice", "dal_curry", "dry_sabzi", "side", "one_dish", "pieces", "drink", "sweet"] as const;
export type PortionKind = (typeof PORTION_KINDS)[number];

export const MEASURES = ["piece", "bowl", "cup", "tbsp", "tsp"] as const;
export type Measure = (typeof MEASURES)[number];
/** Millilitres in a volume measure; a piece has none. */
export const ML: Partial<Record<Measure, number>> = { bowl: 150, cup: 200, tbsp: 15, tsp: 5 };

/** A count in one measure as a count in another; null when a piece would have to become a volume or back. */
export function convert(count: number, from: Measure, to: Measure): number | null {
  if (from === to) return count;
  const a = ML[from], b = ML[to];
  return a === undefined || b === undefined ? null : (count * a) / b;
}

/** A dish's numbers per one unit. */
export type DishNumbers = { kind: PortionKind; unit: Measure; per: Numbers; from: "model" | "family" };
export type PersonNutrition = { on: boolean };
/** What a person has of a dish or a kind (or of an extra on a dish): `dish` or `kind`, never both; `extra` only with `dish`.
 *  `meal`: null or none for any meal. `unit`: none means the dish's own unit. */
export type Portion = { dish?: string; kind?: PortionKind; extra?: string; meal?: string | null; count: number; unit?: Measure; by: "model" | "family"; said?: Said };
/** A number the family stated for a person's day. Any number is firm (owner, 15 Dec: "about 1800 kcal" and "try to keep carbs under
 *  120" are as firm as "strictly"): code checks it like a hard rule. Words with no number ("more protein") are a need, never this.
 *  A row stored with an older `level` ("guidance") is read the same way: the field is no longer looked at. */
export type NutritionTarget = { id: string; nutrient: Nutrient; min?: number | null; max?: number | null; said: Said };

/** One dish's numbers as read from a source, for the book to keep. */
/** `theirs`: the dish is in the family's own words (loop.ts familyWorded), so a row made for it is theirs (round 4). */
export type NumbersRead = { dish: string; meal: string; kind: PortionKind; unit: Measure; per: Numbers; theirs?: boolean };
export type NumbersBook = { of: (dish: string) => DishNumbers | null; keep: (read: NumbersRead[]) => void };

/** The general words for an everyday staple, by the kind they mean: a count said in one ("4 rotis", "a bowl of dal") is about every
 *  dish of that kind, never one dish. A particular dish ("aloo paratha", "dal makhani") is not here. */
const STAPLE_WORDS: Partial<Record<PortionKind, readonly string[]>> = {
  bread: ["roti", "chapati", "chapathi", "chapatti", "phulka", "fulka", "rotli", "poli"],
  rice: ["rice", "plain rice", "steamed rice", "white rice", "chawal", "bhaat", "bhat", "annam", "sadam"],
  dal_curry: ["dal", "daal", "dali", "lentils", "pappu", "paruppu", "parippu", "varan", "amti"],
  dry_sabzi: ["sabzi", "sabji", "subzi", "dry sabzi", "sukhi sabzi", "poriyal", "palya", "thoran", "vegetable", "veggies"],
};
const STAPLE_KIND = new Map(Object.entries(STAPLE_WORDS).flatMap(([k, ws]) => ws!.map((w) => [w, k as PortionKind] as const)));
/** The other words for the same everyday staple ("dal": dal, daal, lentils, ...), the word itself first; any other word: itself. */
export function stapleWords(word: string): string[] {
  const k = stapleKind(word);
  return k ? [word, ...(STAPLE_WORDS[k] ?? [])] : [word];
}
/** The kind a general word for an everyday staple means ("rotis": bread, "dal": dal_curry), else null (a particular dish). */
export function stapleKind(word: string): PortionKind | null {
  const w = word.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  for (const c of [w, w.replace(/es$/, ""), w.replace(/s$/, "")]) { const k = STAPLE_KIND.get(c); if (k) return k; }
  return null;
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, half: 0.5 };
/** A weight or volume word after a number: "100 g", "2 cups", "half a bowl" are an amount, never a count of servings. */
const AMOUNT_WORD = /^(?:(?:a|an|of)\s+)*(?:g|gm|gms|gram|grams|gramme|grammes|kg|kgs|kilo|kilos|mg|ml|mls|l|ltr|litre|litres|liter|liters|oz|ounce|ounces|lb|lbs|cup|cups|bowl|bowls|katori|katoris|glass|glasses|tbsp|tbsps|tablespoon|tablespoons|tsp|tsps|teaspoon|teaspoons|spoon|spoons|spoonful|spoonfuls|ladle|ladles|plate|plates|serving|servings|portion|portions|handful|handfuls|scoop|scoops|mug|mugs|pinch)\b/;
/** The count a dish's name starts with ("Four boiled eggs", "2 phulka"), else null. A weight or volume ("100 g roasted soybeans",
 *  "200g paneer bhurji", "2 cups poha", "half a bowl of dal") is never a count (owner, 15 Dec): null, the portion rows decide. */
const nameCount = (dish: string): number | null => {
  const name = dish.trim().toLowerCase();
  const m = name.match(/^(\d+(?:\.\d+)?|[a-z]+)(?=\s|$|[a-z])/);
  const w = m?.[1];
  if (!w) return null;
  const rest = name.slice(w.length).trim();
  if (AMOUNT_WORD.test(rest)) return null;
  if (/^\d/.test(w)) return name[w.length] === undefined || /\s/.test(name[w.length]) ? Number(w) : null;
  return WORDS[w] ?? null;
};

const sameMeal = (a: string | null | undefined, b: string) => !a || a.trim().toLowerCase() === b.trim().toLowerCase();
const exactMeal = (a: string | null | undefined, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The people whose numbers are tracked. */
export const tracked = (h: Household): TreeNode[] => h.tree.filter((n) => n.kind === "person" && n.nutrition?.on);

/** How many of a dish's own unit this person has, most specific first: the count in its name, their row for the dish at this meal,
 *  for the dish at any meal, a plate need naming it with a count, their row for its kind at this meal, for its kind at any meal,
 *  else 1. At one level a family row beats a model row; a row in a measure that will not convert is skipped; extras never count. */
export function servingsOf(dish: string, numbers: DishNumbers, meal: string, person: TreeNode, needs: Need[]): number {
  const named = nameCount(dish);
  if (named !== null && named > 0) return named;
  const rows = (person.portions ?? []).filter((r) => !r.extra);
  const pick = (level: Portion[]): number | null => {
    const ok = level
      .map((r) => ({ r, n: convert(r.count, r.unit ?? numbers.unit, numbers.unit) }))
      .filter((x): x is { r: Portion; n: number } => x.n !== null);
    const best = ok.find((x) => x.r.by === "family") ?? ok[0];
    return best ? best.n : null;
  };
  const key = dishKey(dish);
  const ofDish = rows.filter((r) => r.dish && dishKey(r.dish) === key);
  const ofKind = rows.filter((r) => !r.dish && r.kind === numbers.kind);
  const fromDish = pick(ofDish.filter((r) => exactMeal(r.meal, meal)));
  if (fromDish !== null) return fromDish;
  const anyDish = pick(ofDish.filter((r) => !r.meal));
  if (anyDish !== null) return anyDish;
  for (const n of needs) {
    if (n.meals.length && !n.meals.some((m) => sameMeal(m, meal))) continue;
    const s = n.shape;
    if (!s || !("include" in s)) continue;
    const t = s.include.find((x) => "dish" in x && matches(dish, x, undefined, { exact: true }));
    const count = t && "dish" in t ? t.count ?? s.count : undefined;
    if (count) return count;
  }
  const atKind = pick(ofKind.filter((r) => exactMeal(r.meal, meal)));
  if (atKind !== null) return atKind;
  return pick(ofKind.filter((r) => !r.meal)) ?? 1;
}

/** The kinds on a person's plates at the home meals of a plan, each with the dish of it they have most often (the first such on a
 *  tie): what a read-back of their portions is about. A dish with no numbers has no known kind and is left out. */
export function kindsOnPlates(plan: readonly PlannedMeal[], h: Household, who: string, numbersOf: (dish: string) => DishNumbers | null): Map<PortionKind, string> {
  const seen = new Map<PortionKind, Map<string, number>>();
  for (const m of plan) {
    if (m.status !== "cook") continue;
    const plate = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).find((p) => p.who === who);
    for (const dish of plate?.dishes ?? []) {
      const kind = numbersOf(dish)?.kind;
      if (!kind) continue;
      const by = seen.get(kind) ?? new Map<string, number>();
      by.set(dish, (by.get(dish) ?? 0) + 1);
      seen.set(kind, by);
    }
  }
  return new Map([...seen].map(([k, by]) => [k, [...by].reduce((a, b) => (b[1] > a[1] ? b : a))[0]]));
}

/** The kinds on a person's plates at each home meal of a plan, in the plan's meal order, each with the dish of it they have most
 *  there: what a read-back by meal is about (owner, 15 Dec). A dish with no numbers has no known kind and is left out. */
export function kindsByMeal(plan: readonly PlannedMeal[], h: Household, who: string, numbersOf: (dish: string) => DishNumbers | null): Map<string, Map<PortionKind, string>> {
  const meals = new Map<string, PlannedMeal[]>();
  for (const m of plan) meals.set(m.meal, [...(meals.get(m.meal) ?? []), m]);
  const out = new Map<string, Map<PortionKind, string>>();
  for (const [meal, ms] of meals) { const k = kindsOnPlates(ms, h, who, numbersOf); if (k.size) out.set(meal, k); }
  return out;
}

const zero = (): Numbers => ({ kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
const addInto = (to: Numbers, per: Numbers, times: number): void => { for (const k of NUTRIENTS) to[k] += per[k] * times; };

export type PlateNumbers = { who: string; date: string; meal: string; numbers: Numbers; unknown: string[] };

/** Each tracked person's numbers for each cooked meal at home: their plate's dishes by servings, plus the extras on those dishes.
 *  A dish (or extra) with no numbers is listed in `unknown`, never counted as 0. */
export function plateNumbers(plan: PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): PlateNumbers[] {
  const people = new Map(tracked(h).map((p) => [p.id, p]));
  const out: PlateNumbers[] = [];
  for (const m of plan) {
    if (m.status !== "cook") continue;
    const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
    for (const plate of platesFor(m, present, h.tree)) {
      const person = people.get(plate.who);
      if (!person) continue;
      const numbers = zero();
      const unknown: string[] = [];
      for (const dish of plate.dishes) {
        const n = numbersOf(dish);
        if (!n) { unknown.push(dish); continue; }
        addInto(numbers, n.per, servingsOf(dish, n, m.meal, person, person.needs ?? []));
      }
      const keys = plate.dishes.map(dishKey);
      for (const r of (person.portions ?? []).filter((x) => x.extra && x.dish)) {
        if (!keys.includes(dishKey(r.dish!)) || !sameMeal(r.meal, m.meal)) continue;
        const n = numbersOf(r.extra!);
        const count = n ? convert(r.count, r.unit ?? n.unit, n.unit) : null;
        if (!n || count === null) { if (!unknown.includes(r.extra!)) unknown.push(r.extra!); continue; }
        addInto(numbers, n.per, count);
      }
      out.push({ who: plate.who, date: m.date, meal: m.meal, numbers, unknown });
    }
  }
  return out;
}

export type DayNumbers = { who: string; date: string; numbers: Numbers; meals: Record<string, Numbers>; partial: boolean };

/** A person's day: their meals' numbers added up; partial when any dish in any of their meals has no numbers. */
export function dayNumbers(plates: PlateNumbers[]): DayNumbers[] {
  const days = new Map<string, DayNumbers>();
  for (const p of plates) {
    const id = `${p.who}\n${p.date}`;
    const d = days.get(id) ?? { who: p.who, date: p.date, numbers: zero(), meals: {}, partial: false };
    days.set(id, d);
    addInto(d.numbers, p.numbers, 1);
    const meal = d.meals[p.meal] ?? zero();
    addInto(meal, p.numbers, 1);
    d.meals[p.meal] = meal;
    if (p.unknown.length) d.partial = true;
  }
  return [...days.values()];
}

/** Each tracked person's days that have anything known, with their name (from `names`, else their own) and targets: the one read
 *  behind the chat's lines and the Week page's rows. A day with nothing known (all zero) is left out; a partial one is kept. */
export function knownDays(h: Household, plan: PlannedMeal[], numbersOf: (dish: string) => DishNumbers | null, names: readonly TreeNode[] = h.tree): (DayNumbers & { name: string; targets: NutritionTarget[] })[] {
  const people = tracked(h);
  if (!people.length) return [];
  const days = dayNumbers(plateNumbers(plan, h, numbersOf));
  return people.flatMap((p) => days.filter((d) => d.who === p.id && NUTRIENTS.some((k) => d.numbers[k] !== 0))
    .map((d) => ({ ...d, name: names.find((n) => n.id === p.id)?.name ?? p.name, targets: p.targets ?? [] })));
}

/** A full day of a tracked person outside one of their targets: `meals` are the mealKeys of that day's home meals. */
export type Gap = { who: string; date: string; target: NutritionTarget; have: number; meals: string[] };

/** Each full day's gap to its person's targets: below a `min`, above a `max`. A partial day (a dish with no numbers) has none. */
export function targetGaps(days: DayNumbers[], h: Household, plan: PlannedMeal[]): Gap[] {
  const out: Gap[] = [];
  for (const d of days) {
    if (d.partial) continue;
    const person = h.tree.find((n) => n.id === d.who);
    const meals = plan.filter((m) => m.date === d.date && m.meal in d.meals).map(mealKey);
    for (const t of person?.targets ?? []) {
      const have = d.numbers[t.nutrient];
      const low = t.min !== null && t.min !== undefined && have < t.min;
      const high = t.max !== null && t.max !== undefined && have > t.max;
      if (low || high) out.push({ who: d.who, date: d.date, target: t, have, meals });
    }
  }
  return out;
}

/** The words a nutrient goes by. */
export const NUTRIENT_WORDS: Record<Nutrient, RegExp> = { kcal: /\b(kcal|calories?|cals?)\b/, protein_g: /\bproteins?\b/, carbs_g: /\bcarb(s|ohydrates?)?\b/,
  fat_g: /\bfats?\b/, fibre_g: /\bfib(re|er)s?\b/ };
/** Whether a need repeats one of its person's number targets (owner, 15 Dec; review I3: never lose a stated rule): a soft, day-wide
 *  need (no meals, no dish words) whose own text names the target's nutrient and the target's own number (within 10%). A per-meal or
 *  hard need, or one with another number, is a rule of its own and stays. */
export const repeatsTarget = (need: Pick<Need, "text" | "hard" | "meals" | "when">, targets: readonly NutritionTarget[]): boolean => {
  if (need.hard || need.meals?.length || need.when?.length) return false;
  const t = need.text.toLowerCase();
  const nums = [...t.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  return targets.some((x) => !!x.nutrient && NUTRIENT_WORDS[x.nutrient].test(t)
    && [x.min, x.max].some((v) => typeof v === "number" && v > 0 && nums.some((n) => Math.abs(n - v) <= v * 0.1)));
};
/** The household with each person's needs that repeat one of their own number targets taken off (owner, 15 Dec: the old text
 *  twin of a target was still graded): such a need is never scored, and is gone at the next save. Needs about anything else stay. */
export function withoutNumberTwins(h: Household): Household {
  let changed = false;
  const tree = h.tree.map((n) => {
    if (!n.targets?.length || !n.needs?.some((x) => repeatsTarget(x, n.targets!))) return n;
    changed = true;
    return { ...n, needs: n.needs.filter((x) => !repeatsTarget(x, n.targets!)) };
  });
  return changed ? { ...h, tree } : h;
}

/** The nutrients a soft wish with no number names ("more protein", "fewer carbs"); none for a need with a number. */
export const wishNutrients = (text: string): Nutrient[] => /\d/.test(text) ? [] : NUTRIENTS.filter((k) => NUTRIENT_WORDS[k].test(text.toLowerCase()));
/** A person's mean per day of each nutrient over the full days of a plan (a partial day is left out); null when none. */
export function meanPerDay(h: Household, who: string, plan: PlannedMeal[], numbersOf: (dish: string) => DishNumbers | null, nutrients: readonly Nutrient[]): Partial<Record<Nutrient, number>> | null {
  const days = dayNumbers(plateNumbers(plan, h, numbersOf)).filter((d) => d.who === who && !d.partial);
  if (!days.length || !nutrients.length) return null;
  return Object.fromEntries(nutrients.map((k) => [k, Math.round(days.reduce((a, d) => a + d.numbers[k], 0) / days.length)]));
}
/** Each soft nutrient wish newly saved on a tracked person (not in `before`) gets their numbers on the plan as it was (`plan`, read
 *  before this message changes it) as its baseline; a wish saved again keeps the baseline it had. */
export function needBaselines(before: Household, after: Household, plan: PlannedMeal[], numbersOf: ((dish: string) => DishNumbers | null) | null): Household {
  const people = new Set(tracked(after).map((p) => p.id));
  let changed = false;
  const tree = after.tree.map((n) => {
    if (!n.needs?.length) return n;
    const was = before.tree.find((x) => x.id === n.id)?.needs ?? [];
    const needs = n.needs.map((x) => {
      if (x.baseline) return x;
      const had = was.find((y) => y.id === x.id)?.baseline;
      if (had) { changed = true; return { ...x, baseline: had }; }
      const ks = x.hard || !people.has(n.id) || !numbersOf || was.some((y) => y.id === x.id) ? [] : wishNutrients(x.text);
      const base = ks.length ? meanPerDay(before, n.id, plan, numbersOf!, ks) ?? meanPerDay(after, n.id, plan, numbersOf!, ks) : null;
      if (!base) return x;
      changed = true;
      return { ...x, baseline: base };
    });
    return { ...n, needs };
  });
  return changed ? { ...after, tree } : after;
}
/** How a soft nutrient wish is judged (owner, 15 Dec: the scorer's judgement, never code's). */
export const WISH_MET = "A wish about a nutrient with no number is kept when this person's numbers moved the asked way from before the wish.";
/** For a scorer's need question: the person's numbers before the wish and on the plan now. "" without a baseline or numbers. */
export function baselineNote(h: Household, need: Need & { node: string }, plan: PlannedMeal[], numbersOf?: (dish: string) => DishNumbers | null): string {
  if (!need.baseline || !numbersOf || !tracked(h).some((p) => p.id === need.node)) return "";
  const ks = NUTRIENTS.filter((k) => typeof need.baseline![k] === "number");
  const now = meanPerDay(h, need.node, plan, numbersOf, ks);
  const say = (v: Partial<Record<Nutrient, number>>) => ks.filter((k) => typeof v[k] === "number").map((k) => amount(v[k]!, k, true)).join(", ");
  return now ? ` Their numbers a day before this wish: about ${say(need.baseline)}; on the plan now: about ${say(now)}. ${WISH_MET}` : "";
}

const LABEL: Record<Nutrient, string> = { kcal: "kcal", protein_g: "g protein", carbs_g: "g carbs", fat_g: "g fat", fibre_g: "g fibre" };
const amount = (n: number, k: Nutrient, named: boolean) => `${Math.round(n)} ${named ? LABEL[k] : k === "kcal" ? "kcal" : "g"}`;

/** A gap in one line, code's observation from the numbers it has: "Dad, Tue 16 Dec: 39 g protein of their 60 g a day
 *  (Breakfast 7, Lunch 19, Dinner 13)". */
export function gapText(g: Gap, h: Household, days: DayNumbers[] = []): string {
  const name = h.tree.find((n) => n.id === g.who)?.name ?? g.who;
  const k = g.target.nutrient;
  const low = g.target.min !== null && g.target.min !== undefined && g.have < g.target.min;
  const of = low ? `of their ${amount(g.target.min!, k, false)} a day` : `over their ${amount(g.target.max!, k, false)} a day`;
  const day = days.find((d) => d.who === g.who && d.date === g.date);
  const meals = day ? Object.entries(day.meals).map(([m, n]) => `${m} ${Math.round(n[k])}`).join(", ") : "";
  return `${name}, ${dayLabel(g.date)}: ${amount(g.have, k, true)}${low ? "" : ","} ${of}${meals ? ` (${meals})` : ""}`;
}

/** Code's findings on tracked people's targets: each gap names each meal of its day (`key` its mealKey, `text` "<key>: <gap>"),
 *  for the revise round of a meal this message may change. Every target is firm (owner, 15 Dec): a gap is handled like a
 *  hard-rule finding. Nobody tracked: none. */
export function nutritionFindings(plan: PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): { key: string; text: string }[] {
  if (!tracked(h).length) return [];
  const days = dayNumbers(plateNumbers(plan, h, numbersOf));
  return targetGaps(days, h, plan)
    .flatMap((g) => g.meals.map((key) => ({ key, text: `${key}: ${gapText(g, h, days)}. ${FIRM_LINE}` })));
}
/** How a target gap reads to the revise round. */
export const FIRM_LINE = "A target the family set: change dishes on this day toward it; never the person's portions.";

const grams = (v: number) => String(Math.round(v * 10) / 10);
/** A plate's numbers in one short run: "≈ 360 kcal · 16.5 g protein · 59 g carbs · 3.4 g fat · 8 g fibre". */
export const plateNumbersText = (n: Numbers): string =>
  `≈ ${Math.round(n.kcal)} kcal · ${grams(n.protein_g)} g protein · ${grams(n.carbs_g)} g carbs · ${grams(n.fat_g)} g fat · ${grams(n.fibre_g)} g fibre`;

/** " (≈ ...)" for one tracked person's plate at a meal, else "": never for an untracked person, and never a partial sum (a dish
 *  with no numbers, or a plate with no dishes, shows none). */
export function plateNumbersNote(m: PlannedMeal, h: Household, who: string, numbersOf?: (dish: string) => DishNumbers | null): string {
  if (!numbersOf) return "";
  const p = plateNumbers([m], h, numbersOf).find((x) => x.who === who);
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const dishes = platesFor(m, present, h.tree).find((x) => x.who === who)?.dishes ?? [];
  return p && !p.unknown.length && dishes.length ? ` (${plateNumbersText(p.numbers)})` : "";
}

/** Said on a plate question whose plate shows numbers or targets (owner, 15 Dec): the numbers never lower a plate's score on their
 *  own (code checks targets on the day), but a soft need about nutrition the family stated ("more protein") may be judged with them. */
export const NUMBERS_INFO_ONLY = "These numbers and targets never lower a plate's score on their own: code checks the targets on the day. "
  + "Use them only to judge a need about nutrition the family stated for this person (\"more protein\", \"less carbs\").";

/** A tracked person's targets in plain words: "at least 60 g protein; at most 150 g carbs". "" when none. */
export function targetsText(h: Household, who: string): string {
  const person = tracked(h).find((p) => p.id === who);
  return (person?.targets ?? []).map((t) => [t.min !== null && t.min !== undefined ? `at least ${t.min} ${LABEL[t.nutrient]}` : "",
    t.max !== null && t.max !== undefined ? `at most ${t.max} ${LABEL[t.nutrient]}` : ""].filter(Boolean).join(", ")).filter(Boolean).join("; ");
}
