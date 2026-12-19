// Nutrition math, pure: what a person's plate holds in numbers, per meal and per day. Code only adds up the numbers the model or
// the family gave; it never changes a plan. A dish with no numbers is unknown (never 0) and makes that person's day partial.
import { dishKey, matches } from "./shapes";
import { kindNamed, kindOf } from "./catalog";
import { platesFor, presentAt } from "./presence";
import { mealKey, type Household, type Need, type PlannedMeal, type Said, type TreeNode } from "./types";
import { dayLabel } from "../dates";
import type { IngredientGrams, IngredientSource } from "./ingredients";
import { nodeStage, STAGE_SHARE, type LifeStage } from "./stages";

export const NUTRIENTS = ["kcal", "protein_g", "carbs_g", "fat_g", "fibre_g"] as const;
export type Nutrient = (typeof NUTRIENTS)[number];
export type Numbers = Record<Nutrient, number>;

// The measures (owner, 18 Dec) live in measures.ts, with no imports, so the Week page can use them without the catalog.
export { asMeasure, convert, measureChoices, measureWord, MEASURE_GROUPS, MEASURES, ML, stepOf, type Measure } from "./measures";
import { convert, type Measure } from "./measures";

/** A dish's numbers per one unit (round 6: no food kind; a stored row's old `kind` is ignored). `ingredients`: what one unit is
 *  made of in raw grams, the numbers summed from them (owner, 16 Dec); a model's numbers without them are an older whole-dish
 *  guess, read again from ingredients the next time the numbers step meets the dish (staleNumbers). */
export type DishNumbers = { unit: Measure; per: Numbers; from: "model" | "family"; ingredients?: IngredientGrams[];
  /** The catalog's, for a dish the dish book keeps no numbers of yet (dishNumbers): nothing was read or kept for it. */
  catalogOnly?: true };
/** A model's whole-dish guess from before ingredients (no grams kept): read again the next time the numbers step meets the dish. */
export const staleNumbers = (n: DishNumbers | null): boolean => !!n && n.from === "model" && !n.ingredients;
/** A dish the family added to one person's meal (owner, 18 Dec, plates v2): for that person, that date and that meal only. Its
 *  numbers and raw grams are kept per one of its `unit` (the dish's numbers in that measure, by millilitres), so a later change to
 *  the dish book never changes what was added. `estimated`: a dish typed in that is neither the family's nor in the catalog (its
 *  numbers are the model's estimate). `by`: who added it, by name. Its ingredients go on the shopping list like a planned dish's
 *  (items.ts planUse). */
export type AddedDish = { id: string; dish: string; date: string; meal: string; count: number; unit: Measure; per: Numbers;
  ingredients?: IngredientGrams[]; estimated?: true; by: string; at: string };

/** A dish's numbers (and raw grams) per one `unit`, from its own measure by millilitres; null when the two do not convert (a piece
 *  and a katori). */
export function inUnit(n: Pick<DishNumbers, "unit" | "per" | "ingredients">, unit: Measure): { per: Numbers; ingredients?: IngredientGrams[] } | null {
  const f = convert(1, unit, n.unit);
  if (f === null) return null;
  return { per: Object.fromEntries(Object.entries(n.per).map(([k, v]) => [k, v * f])) as Numbers,
    ...(n.ingredients ? { ingredients: n.ingredients.map((g) => ({ ...g, grams: g.grams * f })) } : {}) };
}

/** What the family added to this person's meal (that date and meal only). */
export const addedAt = (person: Pick<TreeNode, "added">, date: string, meal: string): AddedDish[] =>
  (person.added ?? []).filter((a) => a.date === date && a.meal.trim().toLowerCase() === meal.trim().toLowerCase());

/** Nutrition tracking for the whole family (owner, 16 Dec: "make it a family level switch"), kept on the household node only. */
export type Tracking = { on: boolean };
/** What a person has of a dish (or of an extra on it), per person per dish (round 6, owner 16 Dec: no food kinds). `meal`: null
 *  or none for any meal. `unit`: none means the dish's own unit. A stored row with no dish is an old kind row (`kind`). `date`
 *  (with `meal`): that one meal only, a revise round's change (owner, 16 Dec; withMealPortions). */
export type Portion = { dish: string; extra?: string;
  /** An old kind row (from before round 6) has no dish: `kind` is the catalog kind its count was said for (the 5.7.2 upgrade names
   *  it from what the family said, "I eat 3 rotis at dinner": Roti). A family one still counts for every dish of that kind at its
   *  meal (servingsOf); one whose kind the catalog does not know is ignored. */
  kind?: string; meal?: string | null; date?: string; count: number; unit?: Measure; by: "model" | "family"; said?: Said;
  /** On a model row: the life stage it was sized for (round 7 fix I1; the stages.ts word for a catalog portion), what the read-back
   *  names when code knows no stage for the person. */
  stage?: LifeStage };
/** A number the family stated for a person's day. Any number is firm (owner, 15 Dec: "about 1800 kcal" and "try to keep carbs under
 *  120" are as firm as "strictly"): code checks it like a hard rule. Words with no number ("more protein") are a need, never this.
 *  A row stored with an older `level` ("guidance") is read the same way: the field is no longer looked at. */
export type NutritionTarget = { id: string; nutrient: Nutrient; min?: number | null; max?: number | null; said: Said };

/** One dish's numbers as read from a source, for the book to keep. */
export type NumbersRead = { dish: string; meal: string; unit: Measure; per: Numbers; ingredients?: IngredientGrams[] };
/** `ingredients`: the ingredient table and search the numbers read sums dishes from (core/ingredients.ts); none: a table in
 *  memory, no search. */
export type NumbersBook = { of: (dish: string) => DishNumbers | null; keep: (read: NumbersRead[]) => void; ingredients?: IngredientSource };

/** A row for this very dish; never an old kind row, which has no dish (live run 5: a kind row crashed every plan). */
const forDish = (r: Portion, dish: string): boolean => typeof r.dish === "string" && dishKey(r.dish) === dishKey(dish);
/** The catalog kind a dish is of (its item's kind, or the kind a bare kind name names), else null. */
const catalogKindOf = (dish: string): string | null => kindOf(dish) ?? kindNamed(dish);

/** The catalog kind a family row's count was said for: an old kind row's `kind`, else its dish when that is a bare kind word that
 *  names no catalog dish itself ("maybe one roti": Roti; live run 8), so it holds for every dish of the kind at its meal (Chapati,
 *  Phulka, Missi roti). A named dish ("Chapati", "Aloo paratha") stays that dish's own (owner, 16 Dec). Read from the row as it is
 *  stored, so homes that saved such a word before need no upgrade. */
const statedKind = (r: Portion): string | null => {
  if (r.by !== "family") return null;
  if (typeof r.dish !== "string") return typeof r.kind === "string" ? kindNamed(r.kind) : null;
  const k = kindNamed(r.dish) ?? kindNamed(dishKey(r.dish));
  return k && !kindOf(r.dish) && !kindOf(dishKey(r.dish)) ? k : null;
};
/** A family count said for the catalog kind this dish is of. */
const ofKind = (r: Portion, dish: string): boolean => {
  const k = statedKind(r);
  return !!k && k === catalogKindOf(dish);
};

const sameMeal = (a: string | null | undefined, b: string) => !a || a.trim().toLowerCase() === b.trim().toLowerCase();
const exactMeal = (a: string | null | undefined, b: string) => !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

/** The family's tracking switch as saved on the household node; undefined when it was never turned on or off. */
export const trackingOf = (h: Pick<Household, "tree">): Tracking | undefined => h.tree.find((n) => n.kind === "household")?.nutrition;
/** The household with the family's tracking switch on or off (a household node is added when the tree has none). */
export function withTracking(h: Household, on: boolean): Household {
  const has = h.tree.some((n) => n.kind === "household");
  const tree = has ? h.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on } } : n))
    : [{ id: "household", kind: "household" as const, name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [], nutrition: { on } }, ...h.tree];
  return { ...h, tree };
}
/** The people whose numbers are tracked: every person of the house when the family's switch is on, none when off. Targets and
 *  soft needs stay only on the people who stated them: everyone else is told their numbers, never held to anything. */
export const tracked = (h: Household): TreeNode[] => (trackingOf(h)?.on ? h.tree.filter((n) => n.kind === "person") : []);

/** How many of a dish's own unit this person has (round 6, owner 16 Dec: per person per dish), most specific first. The family's
 *  count always wins: for the dish at this meal or at no meal, then one said for the kind of dish it is (a bare kind word, live run
 *  8) at this meal or at no meal; a family count said for another meal never holds here (T2). Then their row for the dish at this
 *  date and meal (a revise's change; `date` given only), at this meal, at no meal in particular, a model row at another meal; then
 *  a plate need naming it with a count; else null: no portion yet, so the
 *  dish is not counted (never a silent 1). At one level a family row beats a model row; a row in a measure that will not convert
 *  is skipped; extras never count. */
export function servingsOf(dish: string, numbers: DishNumbers | null, meal: string, person: TreeNode, needs: Need[], date?: string): number | null {
  const mine = (person.portions ?? []).filter((r) => !r.extra);
  const all = mine.filter((r) => forDish(r, dish));
  const rows = all.filter((r) => !r.date);
  const pick = (level: Portion[]): number | null => {
    const ok = level
      .map((r) => ({ r, n: numbers ? convert(r.count, r.unit ?? numbers.unit, numbers.unit) : r.count }))
      .filter((x): x is { r: Portion; n: number } => x.n !== null);
    const best = ok.find((x) => x.r.by === "family") ?? ok[0];
    return best ? best.n : null;
  };
  const here = (r: Portion) => exactMeal(r.meal, meal), anyMeal = (r: Portion) => !r.meal;
  const family = rows.filter((r) => r.by === "family");
  const kind = mine.filter((r) => !r.date && !forDish(r, dish) && ofKind(r, dish));
  const theirs = pick(family.filter(here)) ?? pick(family.filter(anyMeal)) ?? pick(kind.filter(here)) ?? pick(kind.filter(anyMeal));
  if (theirs !== null) return theirs;
  const dated = date ? pick(all.filter((r) => r.date === date && here(r))) : null;
  // A family count said for another meal holds only there (T2, owner AFK ruling 17 Dec: "one roti" at dinner is not her lunch).
  const got = dated ?? pick(rows.filter(here)) ?? pick(rows.filter(anyMeal)) ?? pick(rows.filter((r) => r.by !== "family"));
  if (got !== null) return got;
  for (const n of needs) {
    if (n.meals.length && !n.meals.some((m) => sameMeal(m, meal))) continue;
    const s = n.shape;
    if (!s || !("include" in s)) continue;
    const t = s.include.find((x) => "dish" in x && matches(dish, x, undefined, { exact: true }));
    const count = t && "dish" in t ? t.count ?? s.count : undefined;
    if (count) return count;
  }
  return null;
}

/** Each tracked person's dishes on their home plates in a plan with no portion yet (servingsOf null), with the dish's unit when its
 *  numbers are known: what the numbers read asks their default portion of (round 6). Untracked people: none. */
export function portionsMissing(plan: readonly PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): Map<string, Map<string, Measure | null>> {
  const people = new Map(tracked(h).map((p) => [p.id, p]));
  const out = new Map<string, Map<string, Measure | null>>();
  for (const m of plan) {
    if (m.status !== "cook") continue;
    for (const plate of platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)) {
      const person = people.get(plate.who);
      if (!person) continue;
      for (const dish of plate.dishes) {
        const n = numbersOf(dish);
        if (servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date) !== null) continue;
        const mine = out.get(person.id) ?? new Map<string, Measure | null>();
        if (![...mine.keys()].some((x) => dishKey(x) === dishKey(dish))) mine.set(dish, n?.unit ?? null);
        out.set(person.id, mine);
      }
    }
  }
  return out;
}

/** The household with each portion a plan's meals changed (PlannedMeal.portions) as that person's model row for the dish at that
 *  date and meal, in place of the model row they had there; in the dish's own unit (`numbersOf`, else their usual row's for the dish)
 *  and with the stage they are sized for (their usual row's for the dish, else their other rows'), like every other row (live run
 *  7). A dated row holds only while it applies (review I2): `before` given, a meal of `plan` whose dishes differ from it there
 *  (re-planned) drops the model rows for that date and meal whose dish is no longer on that person's plate (owner, 19 Dec: an
 *  unrelated re-plan keeps everyone's amounts); `today` given, rows for days before it are dropped. Nothing
 *  changed: the household as it is (the same object). */
export function withMealPortions(h: Household, plan: readonly PlannedMeal[], o: { before?: readonly PlannedMeal[]; today?: string; numbersOf?: (dish: string) => DishNumbers | null } = {}): Household {
  const rows = plan.flatMap((m) => (m.portions ?? []).map((p) => ({ who: p.who, row: { dish: p.dish, meal: m.meal, date: m.date, count: p.count, by: "model" as const } })));
  const was = o.before ? new Map(o.before.map((m) => [`${m.date}|${m.meal}`, m.dishes.join("|")])) : null;
  const replanned = was ? plan.filter((m) => was.get(`${m.date}|${m.meal}`) !== m.dishes.join("|")) : [];
  // A re-planned meal still holding the dish on that person's plate keeps their row (owner, 19 Dec; live run 14: an unrelated
  // re-plan reset Viru's "eat lighter" trims to full where only other dishes changed).
  const onPlate = (who: string, r: Portion, m: PlannedMeal) => platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)
    .some((p) => p.who === who && p.dishes.some((d) => forDish(r, d)));
  const stale = (r: Portion, who: string) => !!r.date && ((!!o.today && r.date < o.today)
    || (r.by === "model" && replanned.some((m) => m.date === r.date && exactMeal(r.meal, m.meal) && !onPlate(who, r, m))));
  if (!rows.length && !h.tree.some((n) => n.portions?.some((r) => stale(r, n.id)))) return h;
  const same = (r: Portion, x: Portion) => !r.extra && r.date === x.date && exactMeal(r.meal, x.meal!) && forDish(r, x.dish);
  return { ...h, tree: h.tree.map((n) => {
    const had = n.portions ?? [];
    const sized = (r: Portion): Portion => {
      const usual = had.find((x) => !x.extra && !x.date && forDish(x, r.dish));
      const unit = o.numbersOf?.(r.dish)?.unit ?? usual?.unit, stage = usual?.stage ?? had.find((x) => x.stage)?.stage;
      return { ...r, ...(unit ? { unit } : {}), ...(stage ? { stage } : {}) };
    };
    const mine = rows.filter((x) => x.who === n.id).map((x) => sized(x.row));
    if (!mine.length && !n.portions?.some((r) => stale(r, n.id))) return n;
    return { ...n, portions: [...had.filter((r) => !stale(r, n.id) && !(r.by === "model" && mine.some((x) => same(r, x)))), ...mine] };
  }) };
}

/** How much of a nutrient a dish gives per 100 kcal (owner, 17 Dec: swap before adding: which dish is denser, computed by code);
 *  null for calories themselves or a dish with no calories. */
export const per100kcal = (per: Numbers, k: Nutrient): number | null => (k === "kcal" || !(per.kcal > 0) ? null : (per[k] / per.kcal) * 100);
const one = (v: number) => String(Math.round(v * 10) / 10);
/** "8.6 g protein per 100 kcal"; "" when it does not apply. */
export const densityText = (per: Numbers, k: Nutrient): string => { const d = per100kcal(per, k); return d === null ? "" : `${one(d)} ${LABEL[k]} per 100 kcal`; };
/** A portion's numbers for the nutrients given, calories first: "≈ 140 kcal, 12 g protein". */
export const portionNumbersText = (per: Numbers, count: number, ks: readonly Nutrient[]): string =>
  `≈ ${[...new Set<Nutrient>(["kcal", ...ks])].map((k) => `${k === "kcal" ? Math.round(per.kcal * count) : one(per[k] * count)} ${LABEL[k]}`).join(", ")}`;

/** A soft wish about the person's own amount: to lose weight, about hunger, or tagged with calories only ("eat a bit lighter",
 *  "smaller portions"). Only such a wish (or a count) holds the other plates; a wish about any other nutrient ("more protein",
 *  "less sugar"), numbered or not, holds none (owner, 19 Dec: "share the paneer bhurji and cook once"; live run 13: a no-number
 *  "Ekta needs more protein" put the dense dish on her plate alone). Read from the read's tags, never the words. */
export const amountWish = (n: Pick<Need, "hard" | "nutrients" | "loseWeight" | "hungry">): boolean =>
  !n.hard && (!!n.loseWeight || !!n.hungry || (!!n.nutrients?.length && n.nutrients.every((k) => k === "kcal")));
/** The tracked people a revise may change a portion for (plan.ts PORTION_RULE): those with a target, and those with a soft wish of
 *  their own about how much they eat (amountWish; owner: "make his meals lighter", round 14 fix 8). */
export const portionHolders = (h: Pick<Household, "tree">): TreeNode[] =>
  trackingOf(h)?.on ? h.tree.filter((n) => n.kind === "person" && (!!n.targets?.length || (n.needs ?? []).some(amountWish))) : [];

/** Each tracked person with a target at a meal, with their portion of each dish on their plate there, for the revise round
 *  (owner, 16 Dec): "- sourav (Sourav, adult): Boiled eggs 2 piece, Phulka 3 piece (set by the family)". The life stage is the
 *  one the numbers read sized their portions for. None: nobody with a target eats it, or nothing has numbers. `only`: the people
 *  the run is about (loop.ts about; owner, 19 Dec): anyone else's portions are not shown. */
export function portionLines(m: PlannedMeal, h: Household, numbersOf: (dish: string) => DishNumbers | null, only: (id: string) => boolean = () => true): string[] {
  if (m.status !== "cook") return [];
  const people = new Map(portionHolders(h).filter((p) => only(p.id)).map((p) => [p.id, p]));
  const plates = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree);
  // What bigger eaters at this meal have of a dish (targets2 open item 1): those whose stage has a larger share than the person's,
  // with their count of it here; code only computes, the model reads it beside the person's own (PORTION_RULE).
  const share = (n: TreeNode): number | null => { const s = stageFor(n); return s && s !== "infant" ? STAGE_SHARE[s] : null; };
  const bigger = (person: TreeNode, dish: string, n: DishNumbers): string[] => {
    const mine = share(person);
    if (mine === null) return [];
    return plates.flatMap((p) => {
      const other = p.who !== person.id && p.dishes.some((d) => dishKey(d) === dishKey(dish)) ? h.tree.find((x) => x.id === p.who && x.kind === "person") : undefined;
      const theirs = other ? share(other) : null;
      const count = other && theirs !== null && theirs > mine ? servingsOf(dish, n, m.meal, other, other.needs ?? [], m.date) : null;
      return count === null ? [] : [`${other!.name} ${count}`];
    });
  };
  return plates.flatMap((plate) => {
    const person = people.get(plate.who);
    if (!person) return [];
    const family = (dish: string) => (person.portions ?? []).some((r) => r.by === "family" && !r.extra && !r.date && sameMeal(r.meal, m.meal)
      && (forDish(r, dish) || ofKind(r, dish)));
    // Each dish's numbers at their portion and the targets' nutrients per 100 kcal (owner, 17 Dec: code gives the density, the
    // revise judges which dish to swap).
    const ks: Nutrient[] = person.targets?.length ? [...new Set(person.targets.map((t) => t.nutrient))] : ["kcal"];
    const parts = plate.dishes.flatMap((dish) => {
      const n = numbersOf(dish), count = n ? servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date) : null;
      if (count === null) return [];
      const dense = ks.map((k) => densityText(n!.per, k)).filter(Boolean).join(", ");
      const big = bigger(person, dish, n!);
      return [`${dish} ${count} ${n!.unit} (${family(dish) ? "set by the family; " : ""}${portionNumbersText(n!.per, count, ks)}${dense ? `; ${dense}` : ""}${big.length ? `; bigger eaters here have: ${big.join(", ")}` : ""})`];
    });
    const stage = person.portions?.find((r) => r.by === "model" && r.stage)?.stage;
    return parts.length ? [`- ${person.id} (${person.name}${stage ? `, ${stage}` : ""}): ${parts.join(", ")}`] : [];
  });
}

/** The life stage a person's portions are sized for: the stage on their model rows (what the numbers read used), else their own
 *  node's (age, sex, adult, elder). null: unknown. */
const stageFor = (n: TreeNode): LifeStage | null => (n.portions ?? []).find((r) => r.by === "model" && r.stage)?.stage as LifeStage | undefined ?? nodeStage(n);

/** What an added dish brings to a plate, never its name (live run 11 bug 3: a name the plan step sees is a dish it may plan): "180
 *  kcal, 8 g protein". */
const addedAmount = (a: AddedDish): string => `${Math.round(a.per.kcal * a.count)} kcal, ${Math.round(a.per.protein_g * a.count)} g protein`;

/** What the family added to a person's meal, for their plate as the plan and score steps read it: " [an extra item the family added
 *  to this plate for this meal only, kept whatever is planned: 180 kcal, 8 g protein]". "" when nothing was added. */
export function addedNote(m: Pick<PlannedMeal, "date" | "meal">, h: Household, who: string): string {
  const person = h.tree.find((n) => n.id === who);
  const list = person ? addedAt(person, m.date, m.meal) : [];
  return list.length ? ` [${list.map((a) => `an extra item the family added to this plate for this meal only, kept whatever is planned: ${addedAmount(a)}`).join("; ")}]` : "";
}

/** The plan step's line for a meal the family added dishes to (owner, 18 Dec): whose plate has how much more, for this meal only,
 *  never the dish's name (live runs 10 and 11: a drink added to one breakfast was planned as a snack on other days). */
export function addedLine(h: Household, date: string, meal: string): string | null {
  const parts = h.tree.filter((n) => n.kind === "person").flatMap((n) => addedAt(n, date, meal).map((a) => `an extra item ${n.name} added at this meal: ${addedAmount(a)}`));
  return parts.length ? `  ${parts.join("; ")} (on their plate besides the plan, counted in their numbers)` : null;
}

/** A person's portions changed at a meal, for their plate as a scorer reads it: " (portion changed at this meal: Boiled eggs 4
 *  piece, usually 2)". Those the meal changes now (PlannedMeal.portions), and those an earlier revise set for this date and meal
 *  that still count for a dish on their plate (review I2: the numbers shown count them, so the scorer sees them). "Usually" is
 *  their portion at other meals (servingsOf with no date). */
export function portionChangeNote(m: PlannedMeal, h: Household, who: string, numbersOf?: (dish: string) => DishNumbers | null): string {
  const person = h.tree.find((n) => n.id === who);
  if (!person) return "";
  const mine = (m.portions ?? []).filter((p) => p.who === who).map((p) => ({ dish: p.dish, count: p.count as number | null }));
  const plate = m.status === "cook" ? platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).find((p) => p.who === who)?.dishes ?? [] : [];
  const kept = plate.filter((dish) => !mine.some((p) => dishKey(p.dish) === dishKey(dish))
    && (person.portions ?? []).some((r) => r.date === m.date && !r.extra && exactMeal(r.meal, m.meal) && forDish(r, dish)))
    .map((dish) => ({ dish, count: servingsOf(dish, numbersOf?.(dish) ?? null, m.meal, person, person.needs ?? [], m.date) }));
  const parts = [...mine, ...kept].flatMap((p) => {
    const n = numbersOf?.(p.dish) ?? null, usual = servingsOf(p.dish, n, m.meal, person, person.needs ?? []);
    if (p.count === null || (!mine.includes(p) && p.count === usual)) return [];
    return [`${p.dish} ${p.count}${n ? ` ${n.unit}` : ""}${usual !== null ? `, usually ${usual}` : ""}`];
  });
  return parts.length ? ` (portion changed at this meal: ${parts.join("; ")})` : "";
}

/** Said to a scorer about a portion changed at one meal (owner, 16 Dec: sanity is the prompt's, never a code cap). */
export const PORTION_SANE = "A portion changed at one meal (said with the plate) is one a real person of that age would eat at one meal; a bigger one is not a meal for them.";
/** A meal the family described (live run 6: a stated light dinner failed as "too light" with no target set). */
export const DESCRIBED_MEAL = `A meal the family described for someone is judged against that description (light, small, simple,
  only one or two dishes): kept that way, it is complete and never too light or too small for them. Only a number the family stated
  makes a meal short of something, and code checks that number on the day.`;

/** The tree with only the family's own portion rows (round 6 fix C1): what a change is judged on, so a model default filled
 *  quietly is never a change that owes meals or puts someone's gaps in a reply. */
export const familyPortionsOnly = (tree: readonly TreeNode[]): TreeNode[] =>
  tree.map((n) => (n.portions?.some((r) => r.by !== "family") ? { ...n, portions: n.portions.filter((r) => r.by === "family") } : n));

const zero = (): Numbers => ({ kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 });
const addInto = (to: Numbers, per: Numbers, times: number): void => { for (const k of NUTRIENTS) to[k] += per[k] * times; };

export type PlateNumbers = { who: string; date: string; meal: string; numbers: Numbers; unknown: string[] };

/** Each tracked person's numbers for each cooked meal at home: their plate's dishes by servings, plus the extras on those dishes.
 *  A dish (or extra) with no numbers, or with no portion for them yet, is listed in `unknown`, never counted as 0 or 1. */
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
        const times = n ? servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date) : null;
        if (!n || times === null) { unknown.push(dish); continue; }
        addInto(numbers, n.per, times);
      }
      const keys = plate.dishes.map(dishKey);
      for (const r of (person.portions ?? []).filter((x) => x.extra && x.dish)) {
        if (!keys.includes(dishKey(r.dish!)) || !sameMeal(r.meal, m.meal)) continue;
        const n = numbersOf(r.extra!);
        const count = n ? convert(r.count, r.unit ?? n.unit, n.unit) : null;
        if (!n || count === null) { if (!unknown.includes(r.extra!)) unknown.push(r.extra!); continue; }
        addInto(numbers, n.per, count);
      }
      // What the family added to this meal for them counts too (owner, 18 Dec).
      for (const a of addedAt(person, m.date, m.meal)) addInto(numbers, a.per, a.count);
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
/** `byMeal`: the target's nutrient in each of the person's meals that day, by meal name (code's numbers, for the still-short facts). */
/** `kcal`: the day's calories (suggest.ts richDishes: dishes denser than the day now). */
export type Gap = { who: string; date: string; target: NutritionTarget; have: number; meals: string[]; byMeal?: Record<string, number>; kcal?: number };

/** Each full day's gap to its person's targets: below a `min`, above a `max`. A partial day (a dish with no numbers) has none. */
export function targetGaps(days: DayNumbers[], h: Household, plan: PlannedMeal[]): Gap[] {
  const out: Gap[] = [];
  for (const d of days) {
    if (d.partial) continue;
    const person = h.tree.find((n) => n.id === d.who);
    const meals = plan.filter((m) => m.date === d.date && m.meal in d.meals).map(mealKey);
    for (const t of person?.targets ?? []) {
      const have = d.numbers[t.nutrient];
      // Judged on the value as shown (rounded), as the page's verdict (live run 12: 79.8 g was "Aim met · 80 of 80 g" there).
      const shown = Math.round(have);
      const low = t.min !== null && t.min !== undefined && shown < t.min;
      const high = t.max !== null && t.max !== undefined && shown > t.max;
      if (low || high) out.push({ who: d.who, date: d.date, target: t, have, meals, byMeal: Object.fromEntries(Object.entries(d.meals).map(([m, n]) => [m, n[t.nutrient]])), kcal: d.numbers.kcal });
    }
  }
  return out;
}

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
      const ks = x.hard || !people.has(n.id) || !numbersOf || was.some((y) => y.id === x.id) ? [] : x.nutrients ?? [];
      const base = ks.length ? meanPerDay(before, n.id, plan, numbersOf!, ks) ?? meanPerDay(after, n.id, plan, numbersOf!, ks) : null;
      if (!base) return x;
      changed = true;
      return { ...x, baseline: base };
    });
    return { ...n, needs };
  });
  return changed ? { ...after, tree } : after;
}
/** How far a person's numbers a day must move from a wish's baseline before the plan counts as changed for it (round 14 fix 8):
 *  less, on every nutrient the baseline keeps, and nothing on their plates moved yet. */
export const WISH_STEP = 0.03;
/** A soft nutrient wish whose person's numbers a day on `plan` are where they were before it (each baseline nutrient within
 *  WISH_STEP of it): never kept, whatever a scorer says (live run 13: "eat a bit lighter" scored met on an unchanged plan, then
 *  not met and met again with no plate of his changed). Code computes only that nothing moved, as the reason; which way it should
 *  move stays the scorer's, on a plan that moved. null: no baseline, untracked, no numbers, or the numbers moved. */
export function wishUnmoved(h: Household, need: Need & { node: string }, plan: PlannedMeal[], numbersOf?: (dish: string) => DishNumbers | null): string | null {
  if (need.hard || !need.baseline || !numbersOf || !tracked(h).some((p) => p.id === need.node)) return null;
  const ks = NUTRIENTS.filter((k) => typeof need.baseline![k] === "number" && need.baseline![k]! > 0);
  const now = ks.length ? meanPerDay(h, need.node, plan, numbersOf, ks) : null;
  if (!now || ks.some((k) => typeof now[k] !== "number" || Math.abs(now[k]! - need.baseline![k]!) >= WISH_STEP * need.baseline![k]!)) return null;
  const say = (v: Partial<Record<Nutrient, number>>) => ks.map((k) => amount(v[k]!, k, true)).join(", ");
  const name = h.tree.find((n) => n.id === need.node)?.name ?? need.node;
  return `${name}'s day is about ${say(now)} on the plan now, as before this wish (${say(need.baseline)}): nothing on their plates has changed for it yet; change their own plates the asked way (their own portions or a lighter or richer dish of theirs).`;
}
/** How a soft nutrient wish is judged (owner, 15 Dec: the scorer's judgement, never code's; round 14 fix 8: an unchanged day is
 *  never kept, wishUnmoved). */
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
export function nutritionFindings(plan: PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): { key: string; text: string; who: string }[] {
  if (!tracked(h).length) return [];
  const days = dayNumbers(plateNumbers(plan, h, numbersOf));
  return targetGaps(days, h, plan)
    .flatMap((g) => g.meals.map((key) => ({ key, text: `${key}: ${gapText(g, h, days)}. ${FIRM_LINE}`, who: g.who })));
}
/** How a target gap reads to the revise round. */
export const FIRM_LINE = "A target the family set: move this day toward it in small steps over its meals (a denser dish, a small side or drink; never a bigger portion).";

const grams = (v: number) => String(Math.round(v * 10) / 10);
/** A plate's numbers in one short run: "≈ 360 kcal · 16.5 g protein · 59 g carbs · 3.4 g fat · 8 g fibre". */
export const plateNumbersText = (n: Numbers): string =>
  `≈ ${Math.round(n.kcal)} kcal · ${grams(n.protein_g)} g protein · ${grams(n.carbs_g)} g carbs · ${grams(n.fat_g)} g fat · ${grams(n.fibre_g)} g fibre`;

/** " (≈ ...)" for one tracked person's plate at a meal, else "": never for an untracked person, and never a partial sum (a dish
 *  with no numbers, or a plate with no dishes, shows none). */
export function plateNumbersNote(m: PlannedMeal, h: Household, who: string, numbersOf?: (dish: string) => DishNumbers | null): string {
  if (!numbersOf) return "";
  // Only for someone with a number or a wish about a nutrient to judge them against (owner, 17 Dec; live run 7: numbers shown with
  // no target failed dinners as "low-protein").
  const person = h.tree.find((n) => n.id === who);
  if (!(person?.targets ?? []).length && !(person?.needs ?? []).some((x) => !x.hard && x.nutrients?.length)) return "";
  const p = plateNumbers([m], h, numbersOf).find((x) => x.who === who);
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const dishes = platesFor(m, present, h.tree).find((x) => x.who === who)?.dishes ?? [];
  return p && !p.unknown.length && dishes.length ? ` (${plateNumbersText(p.numbers)})` : "";
}

/** The family's own words about a person's meal (owner, 17 Dec: what they said reaches the scorer for that meal): the quotes of
 *  their needs, of any scope, that name this meal. [] when none. `needs`: the needs that hold for them there (presence.ts needsFor). */
export const familyWordsAt = (needs: readonly Need[], meal: string): string[] =>
  [...new Set(needs.filter((x) => x.meals.some((m) => m.trim().toLowerCase() === meal.trim().toLowerCase())).map((x) => (x.said?.quote || x.text).trim()).filter(Boolean))];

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
