// Plan, score, revise: the asked meals are planned, the whole range is scored, and the meals the scorer says fail go back to the
// planner with its own reasons. Only the asked meals may change, and any meal a need the scorer says is not met names, when the
// need is new or changed in this message (or the plan is new); an older unmet need, a repeat or an effort finding on another
// meal never rewrites it. When variety fails and the scorer names no meal at all, code names the asked meals
// that bring a dish back (findings.ts repeatedMeals). A round is kept only when the household-weighted score is higher; a
// round that is not better is dropped and the next one tries the failing meals not tried yet (also those the dropped round's
// scoring found). The loop stops when nothing is left to try or after the last round. Plates of a meal that did not change keep
// their score. Scoring is the scorer handed in (score.ts llmScorer, or decide.ts decisionScorer). A dish the family took off a meal
// (Target.remove) that is still on any plate of it fails that meal, whatever the scorer says; so does a dish a hard "no X" need
// of the person keeps off their plate (hardNeedBreaks): by the dish's name, or by what it contains (contents.ts; a dish no one
// knows yet is read once, batched, after the first plan of a run). Rounds rank by hard needs failed (the scorer's and code's), then removed
// dishes left, then the score.
// Code also checks each plan and revise against the family's firm rules (a need's shape) and slot lists (check.ts checkPlan, spec
// 5.3): each problem is a reason on its meal's revise target, only for a meal this message may change (asked, already revisable,
// or a need changed now; every meal of a new plan), and counts in the ranking like a hard break. Code's checks only guide the
// model (owner, 10 Dec): the plan always ships as the model's best round. A problem left after the last round, a hard "no X" or a
// shape's exclude included, is one plain line, logged (unfixed), never said. Code never adds a dish and never takes one off.
// A tracked person's target gap (nutrition.ts) on a day with a meal this message may change sends that meal to revise: every
// target is firm (owner, 15 Dec: any number is), so it ranks like a hard break, then by how far it is left. A revise may change one
// person's portion of a dish at a meal for it (owner, 16 Dec; plan.ts PORTION_RULE): carried on the meal (PlannedMeal.portions),
// so every number, gap and scoring of a round reads it, and a dropped round drops it.
import type { Ask } from "./ask";
import { codeChecked, mealLine } from "./context";
import { norm } from "./catalog";
import { mondayOf, weekdayLong } from "../dates";
import { COUNT, counted, dishKey, matches, shapeBody, targetWords } from "./shapes";
import { MEASURES, stepOf } from "./measures";
export { dishKey };
import { checkPlan, dishCount, forbiddenBy, hardNeedBreakList, isPairing, namedIn, pairingParts, type HardBreak, type Problem } from "./check";
export { forbiddenBy, hardNeedBreakList, pairingParts, type HardBreak };
import { readContents, type ContentsBook, type ContentsRead } from "./contents";
import { perPerson, planStep, type Target } from "./plan";
import { repeatedMeals, varietyFindings } from "./findings";
import { failing, scoresLog, total, withoutCodeChecked, type MealScore, type NeedScore, type Scorer, type Scores } from "./score";
import { platesFor, presentAt } from "./presence";
import { allNeeds, mealKey, type Household, type Need, type PlannedMeal, type TreeNode } from "./types";
import { amountWish, dayNumbers, meanPerDay, nutritionFindings, wishUnmoved, plateNumbers, portionLines, servingsOf, portionsMissing, staleNumbers, targetGaps, tracked, trackingOf, withMealPortions, type DishNumbers, type Gap, type NumbersBook, type NumbersRead, type Portion } from "./nutrition";
import { portionPeople, readNumbers, withPortions } from "./numbers";
import { memoryStore } from "./ingredients";
import type { HouseholdFacts } from "./setup";
import { foundLine, gapToSearch, NUTRIENT_WORD, richDishes, type FoundDish } from "./suggest";

/** At most this many revise rounds after the first plan. */
export const MAX_REVISE_ROUNDS = 4;

export type LoopInput = {
  household: Household; today: string;
  /** Every meal of the range as it is now (planned or the family's own). */
  range: PlannedMeal[];
  targets: Target[];
  /** Meals the planner may not change (the family's own edits, past days). */
  locked: ReadonlySet<string>;
  history: PlannedMeal[]; dishNotes: string[]; newDishesPerWeek: number;
  /** The needs this message saved, changed or removed: only these may rewrite a meal not asked for. `null` is a new plan,
   *  where every unmet need may revise. */
  changedNeeds: ReadonlySet<string> | null;
  /** What the family asked for meals in the range in earlier messages, oldest first, by meal key: a meal planned again keeps them. */
  asked?: Readonly<Record<string, readonly string[]>>;
  /** What dishes contain (the dish book): hard "no X" needs are checked against it too, and a dish it does not know is read
   *  once by a model in this run. Left out: only dish names are checked. */
  contents?: ContentsBook;
  /** The household changed in this message and no meal was asked (cycle.ts, the generic path; owner, 10 Dec): every meal of the
   *  range that is not locked is checked against the household as it is now, and may change where it now fails (a plate, a need,
   *  a cooking session, code's check); variety alone never re-plans a meal here. */
  recheck?: { meals: ReadonlySet<string>; who: ReadonlySet<string>;
    /** The people whose change is only about their own amount or nutrition goal (changeScope): when every person the re-check
     *  is about is one, the other plates are held (R6-3). */
    hold?: ReadonlySet<string> };
  /** Dishes' numbers (the dish book): tracked people's days are checked against their targets, and a dish on a tracked plate
   *  with no numbers is read once, batched, before each scoring. Left out, or nobody tracked: nothing is checked or read. */
  numbers?: NumbersBook;
  /** Flock's household facts, for the life stages of the default portions asked with each numbers read (readUnknownNumbers). */
  facts?: HouseholdFacts | null;
  /** New dishes for a target gap left (suggest.ts; owner, 15 Dec): asked once a run, after a revise round, only when a target gap
   *  is still left on meals this message may change; the next revise may use what it finds. Left out: never asked. */
  suggest?: (gaps: Gap[], plan: PlannedMeal[]) => Promise<FoundDish[]>;
  /** Each calendar week's new dishes already saved (planStore's new flag, earlier messages included), by the week's Monday:
   *  `outside` on that week's meals this run does not hold, `inRange` on the ones it does (counted while still on the plan).
   *  Each week counts against its own new-dish allowance. */
  weekNew?: Record<string, { outside: string[]; inRange: string[] }>;
  /** The family's own dishes (the dish book's, never a planner-made or found dish they have not kept). Given: every new dish counts
   *  against the week's allowance (owner, 15 Dec), never one of these, and a week over it is a code finding on the meals that
   *  brought the extra ones, revised like a hard-rule finding. Not given: only found dishes are held to the allowance, as before. */
  familyDishes?: readonly string[];
  /** The first date the new-dish allowance holds: 14 days after the first plan's first day; meals before it are not counted. */
  newFrom?: string;
};
/** `unfixed`: one plain line per problem code still finds after the last round (spec 5.3: "Tuesday lunch has one plain paratha
 *  for the child, not two."): on a meal this message could change, and every hard "no X" or shape's exclude still broken on a
 *  meal not locked. It goes to the log only, never to the family's message (owner, 10 Dec); the plan is the model's best round. */
export type LoopResult = { ok: true; plan: PlannedMeal[]; changed: PlannedMeal[]; scores: Scores; newToFamily: string[]; trace: string[]; unfixed: string[];
  /** Default portions read this run for the kept plan's dishes, by person id, for the caller to keep. */ portions?: Map<string, Portion[]>;
  /** The needs this message changed that the last scoring still finds not met, with the node each is about (fix round 10). */
  unmet?: { id: string; who: string; text: string }[];

  /** Dishes found for a gap this run (suggest), used or not. */ found: FoundDish[] }
  | { ok: false; code: string; message: string; trace: string[] };

/** A measure word before a dish (the app's measures, measures.ts MEASURES, and "bowl", the measure's old name: upgrades.ts 5.7.7),
 *  singular or plural. */
const MEASURE_LEAD = new RegExp(`^(?:${[...MEASURES, "bowl"].sort((a, b) => b.length - a.length).map((m) => m.replace(/ /g, "\\s+")).join("|")})(?:e?s)?\\s+(?:of\\s+)?`);
/** A dish's key with its amount words off (round 14 fix 7): a count, a measure word, then "of" ("One bowl tomato soup", "2 cups
 *  porridge", "A glass of milk" are "tomato soup", "porridge", "milk"), then as dishKey. */
export const bareKey = (d: string): string => dishKey(norm(d).replace(COUNT, "").replace(MEASURE_LEAD, ""));
/** A planned meal with each dish that is one of the family's own once the amount words are off given the family's own name, on
 *  the meal, its plates, its portions and its prep (round 14 fix 7, live run 13: "Tomato soup" took the place of the family's
 *  "One bowl tomato soup", since the prompts say a dish name carries no amount). `own`: the family's dishes by bareKey, only those
 *  with one name for it; a dish that is a family dish by its own name stays as written. */
export function familyNames(m: PlannedMeal, own: ReadonlyMap<string, string>, exact: ReadonlySet<string>): PlannedMeal {
  if (m.status !== "cook" || !own.size) return m;
  const to = (d: string): string => (exact.has(dishKey(d)) ? d : own.get(bareKey(d)) ?? d);
  const dishes = [...new Set(m.dishes.map(to))];
  if (dishes.length === m.dishes.length && dishes.every((d, n) => d === m.dishes[n]) && m.plates.every((p) => p.dishes.every((d) => to(d) === d))) return m;
  return { ...m, dishes, plates: m.plates.map((p) => ({ ...p, dishes: [...new Set(p.dishes.map(to))] })),
    ...(m.portions ? { portions: m.portions.map((p) => ({ ...p, dish: to(p.dish) })) } : {}),
    ...(m.prep ? { prep: Object.fromEntries(Object.entries(m.prep).map(([d, v]) => [to(d), v])) } : {}) };
}

const merge = (range: PlannedMeal[], planned: PlannedMeal[]): PlannedMeal[] => {
  const byKey = new Map(planned.map((m) => [mealKey(m), m]));
  const out = range.map((m) => byKey.get(mealKey(m)) ?? m);
  for (const m of planned) if (!range.some((r) => mealKey(r) === mealKey(m))) out.push(m);
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

/** A meal's asks in one line for the plan and the check: one as it is; several in order, the later holding where they clash. */
export const asksText = (asks: readonly string[]): string =>
  asks.length === 1 ? asks[0] : `${asks.map((a) => `"${a}"`).join(", then ")} (all of these, in the order asked; where two clash, the later one holds)`;

/** Whether a plate's dish is one of the removed dishes. */
const isRemoved = (dish: string, remove: readonly string[]): boolean => { const k = dishKey(dish); return !!k && remove.some((r) => dishKey(r) === k); };

/** One finding per dish the family took off a meal that is still on any plate of it (owner, 8 Dec: "no need for egg curry and
 *  separate egg" kept both). Matched by dishKey; a removed dish the meal never had is no finding. */
export function removedStill(meals: readonly PlannedMeal[], targets: readonly Pick<Target, "date" | "meal" | "remove">[]): string[] {
  const out: string[] = [];
  for (const t of targets) {
    if (!t.remove?.length) continue;
    const m = meals.find((x) => mealKey(x) === mealKey(t));
    if (!m || m.status !== "cook") continue;
    for (const r of t.remove) {
      const on = m.plates.filter((p) => p.dishes.some((d) => isRemoved(d, [r])));
      if (on.length) out.push(`${mealKey(m)}: ${r} was taken off this meal by the family but is still on ${on.map((p) => p.who).join(", ")}'s plate${on.length > 1 ? "s" : ""}.`);
    }
  }
  return out;
}

/** A "goes with" need whose dish is the very food its own "no X" keeps off ("whenever Bottle Gourd is made, no bottle gourd for
 *  Aarav", read from "Aarav doesn't like the bottle gourd") is a plain dislike: saved as the plain need, its "When …," words and
 *  `when` dropped, so what is saved and said is "no bottle gourd for Aarav". Any other need is as read. */
export function plainDislike<T extends { text?: unknown; when?: unknown }>(n: T): T {
  if (!Array.isArray(n.when) || !n.when.length || typeof n.text !== "string") return n;
  const rest = (/^\s*when\b[^,]*,\s*(.+)$/i.exec(n.text)?.[1] ?? n.text).trim();
  const key = (f: string[]) => f.join(" ");
  const foods = new Set(forbiddenBy(rest).map(key));
  const dishes = new Set(n.when.flatMap((w) => forbiddenBy(`no ${String(w)}`)).map(key));
  if (!foods.size || foods.size !== dishes.size || [...foods].some((f) => !dishes.has(f))) return n;
  return { ...n, text: `${rest.charAt(0).toUpperCase()}${rest.slice(1)}`, when: [] } as T;
}

/** The "no X" breaks of needs without a hard shape (check.ts hardNeedBreakList): a shaped hard need is checkPlan's alone, so a
 *  shaped "No eggs" is judged once (a problem), and a plate the family's ask names keeps its dish. Every loop use reads these. */
const textBreakList = (meals: readonly PlannedMeal[], h: Household, log?: (l: string) => void, has?: (dish: string) => string[] | null): HardBreak[] =>
  hardNeedBreakList(meals, h, log, has).filter((b) => !(b.need.shape && b.need.hard));

/** One finding per plate with a dish its person's hard "no X" need keeps off: the meal fails, whatever the scorer says. */
export function hardNeedBreaks(meals: readonly PlannedMeal[], h: Household, log?: (l: string) => void, has?: (dish: string) => string[] | null): string[] {
  const name = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  return textBreakList(meals, h, log, has).map((b) => isPairing(b.need)
    ? `${b.key}: ${b.dishes.join(", ")} ${b.dishes.length > 1 ? "are" : "is"} on ${name(b.who)}'s plate, but the family's rule for what goes with ${(b.need.when ?? []).join(" / ")} is: "${b.need.text}". Take it off; keep the rest of the meal.`
    : `${b.key}: ${b.dishes.join(", ")} ${b.dishes.length > 1 ? "are" : "is"} on ${name(b.who)}'s plate, but ${name(b.who)} has a hard need: "${b.need.text}".${b.found ? ` (${b.found.join("; ")}.)` : ""} ${h.routine.oneMeal
      ? `This family eats one meal together: change it for everyone at the meal, to a dish ${name(b.who)} can eat too.` : "Take it off their plate."}`);
}

/** A plain "no X" break code still finds after the last round, in one plain line for the log (owner, 10 Dec: code never takes a
 *  dish off a plate; the plan ships as the model's best round): "Saturday lunch has Egg curry for Dad: "No eggs"." */
function sayBreak(b: HardBreak, plan: readonly PlannedMeal[], h: Household): string {
  const m = plan.find((x) => mealKey(x) === b.key);
  const at = m ? `${weekdayLong(m.date)} ${m.meal.toLowerCase()}` : b.key;
  const whom = h.tree.find((n) => n.id === b.who)?.name ?? b.who;
  return `${at} has ${b.dishes.join(", ")} for ${whom}: "${b.need.text.trim()}".`;
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const inWords = (n: number): string => (Number.isInteger(n) && n >= 0 && n < NUMBER_WORDS.length ? NUMBER_WORDS[n] : String(n));

/** A problem code still finds after the last round, in one plain line for the family (spec 5.3): "Tuesday lunch has one plain
 *  paratha for the child, not two." A slot's list keeps check.ts's words after the day and meal. */
export function sayUnfixed(p: Problem, plan: readonly PlannedMeal[], h: Household, has?: (dish: string) => string[] | null): string {
  const m = plan.find((x) => mealKey(x) === p.key);
  if (!m) return p.text;
  const at = `${weekdayLong(m.date)} ${m.meal.toLowerCase()}`;
  const need = allNeeds(h).find((x) => x.id === p.need);
  const s = need?.shape;
  if (!need || !s) {
    // A slot's list: check.ts's words after "<day> <meal>: ".
    const rest = p.text.slice(p.text.indexOf(": ") + 2);
    return /^should be\b/.test(rest) ? `${at} ${rest}` : `${at}: ${rest}`;
  }
  const whom = p.who === null ? "everyone" : (h.tree.find((n) => n.id === p.who)?.name ?? p.who);
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plate = p.who === null ? [...new Set([...m.dishes, ...m.plates.flatMap((x) => x.dishes)])] : platesFor(m, present, h.tree).find((x) => x.who === p.who)?.dishes ?? [];
  if ("include" in s) {
    const on = plate.filter((d) => s.include.some((t) => matches(d, t, has)));
    if (!on.length) return `${at} has no ${s.include.map((t) => ("dish" in t ? t.dish.toLowerCase() : targetWords(t))).join(" or ")} for ${whom}.`;
    const t = s.include.find((x) => matches(on[0], x, has))!;
    const want = ("dish" in t ? t.count : undefined) ?? s.count ?? 1;
    const n = on.filter((d) => matches(d, t, has)).reduce((a, d) => a + dishCount(d), 0);
    const noun = norm(on[0].replace(/(?:\s*[x×]\s?\d+|\s*\(\d+\))\s*$/i, "")).replace(COUNT, "");
    // "4 boiled eggs" counts its noun in the plural: the singular is said for one.
    const one = dishCount(on[0]) > 1 ? noun.replace(/s$/, "") : noun;
    return `${at} has ${counted(n, one).replace(/^\d+/, (x) => inWords(Number(x)))} for ${whom}, not ${inWords(want)}.`;
  }
  if ("max_dishes" in s) return `${at} has more than ${inWords(s.max_dishes)} item${s.max_dishes > 1 ? "s" : ""} for ${whom}.`;
  if ("exclude" in s) return `${at} has ${plate.filter((d) => s.exclude.some((t) => matches(d, t, has))).join(", ")} for ${whom}.`;
  return `${at} for ${whom} does not keep the rule: ${shapeBody(need)}.`;
}

/** A touched meal planned again keeps the plates of the people the family's wish does not name (owner, 8 Dec: "curd rice for
 *  Aarav for dinner" also put a soup on Navi's plate): when the wish names someone, every other plate the meal had stays as it
 *  was, and the meal's dishes are those on its plates. A plate is the named one's when it is theirs, a group's they are in, or
 *  a member's of a group named. A wish naming nobody, or a meal not cooked before or after, is kept as planned. */
export function keepUnasked(now: PlannedMeal, next: PlannedMeal, want: string, tree: readonly TreeNode[], remove: readonly string[] = []): PlannedMeal {
  return keepPlatesBut(now, next, namedIn(want, tree), tree, remove);
}

/** A meal planned again keeps every plate but those of `named` (their own, a group's they are in, a member's of a group named) as
 *  it was, less the dishes taken off; no one named keeps the meal as planned. */
function keepPlatesBut(now: PlannedMeal, next: PlannedMeal, named: ReadonlySet<string>, tree: readonly TreeNode[], remove: readonly string[] = []): PlannedMeal {
  if (now.status !== "cook" || next.status !== "cook" || !now.plates.length) return next;
  if (!named.size) return next;
  // A removal is off every plate of the meal (owner, 8 Dec): a plate kept as it was loses the dishes taken off.
  const kept = (who: string) => { const p = now.plates.find((q) => q.who === who); return p && { ...p, dishes: p.dishes.filter((d) => !isRemoved(d, remove)) }; };
  const parentOf = new Map(tree.map((n) => [n.id, n.parent ?? null]));
  const line = (id: string): string[] => { const out: string[] = []; for (let x: string | null = id; x && !out.includes(x); x = parentOf.get(x) ?? null) out.push(x); return out; };
  const touched = (who: string) => line(who).some((x) => named.has(x)) || [...named].some((n) => line(n).includes(who));
  const plates = next.plates.map((p) => (touched(p.who) ? p : kept(p.who) ?? p));
  const dishes = [...new Set([...next.dishes, ...now.dishes])].filter((d) => plates.some((p) => p.dishes.includes(d)));
  // A kept plate keeps its portions as they were too.
  const portions = [...(next.portions ?? []).filter((p) => touched(p.who)), ...(now.portions ?? []).filter((p) => !touched(p.who))];
  const { portions: _was, ...rest } = next;
  return { ...rest, dishes, plates, ...(portions.length ? { portions } : {}) };
}

/** One batched read for the dishes on tracked people's plates (and their extras) with no numbers, or with a model's older
 *  whole-dish guess (staleNumbers: read again from ingredients, owner 16 Dec), kept through the book and never asked again; the
 *  same call gives each tracked person's default portion of their dishes with none (round 6 fix I1: no call of its own), returned
 *  as model rows by person id (`added`) for the caller to keep. A failed call keeps nothing: those days stay partial and are asked
 *  again the next time. Nothing to ask (or nobody tracked): no call. `learned`: the normalised names whose numbers were read. */
export async function readUnknownNumbers(ask: Ask, h: Household, current: PlannedMeal[], book: NumbersBook, numbersOf: (dish: string) => DishNumbers | null,
  log: (l: string) => void = () => {}, facts: HouseholdFacts | null = null): Promise<{ learned: string[]; added: Map<string, Portion[]> }> {
  const added = new Map<string, Portion[]>();
  const unknown = new Map<string, { dish: string; meal: string }>();
  for (const p of plateNumbers(current, h, numbersOf)) for (const d of p.unknown.filter((x) => !numbersOf(x))) {
    const k = norm(d);
    if (k && !unknown.has(k)) unknown.set(k, { dish: d.trim(), meal: p.meal });
  }
  const trackedIds = new Set(tracked(h).map((p) => p.id));
  for (const m of current) if (m.status === "cook") for (const plate of platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)) {
    if (!trackedIds.has(plate.who)) continue;
    for (const d of plate.dishes) { const k = norm(d); if (k && !unknown.has(k) && staleNumbers(numbersOf(d))) unknown.set(k, { dish: d.trim(), meal: m.meal }); }
  }
  const missing = portionsMissing(current, h, numbersOf);
  const people = portionPeople(h, facts).filter((p) => missing.has(p.id))
    .map((p) => ({ ...p, dishes: [...missing.get(p.id)!].map(([dish, unit]) => (unit ? { dish, unit } : { dish })) }));
  const names = [...new Map([...[...unknown.values()].map((x) => x.dish), ...people.flatMap((p) => p.dishes.map((x) => x.dish))].map((d) => [norm(d), d])).values()];
  if (!names.length) return { learned: [], added };
  const r = await readNumbers(ask, names, undefined, people, book.ingredients ?? { store: memoryStore(), log });
  if (!r.ok) { log(`loop: numbers not read (${r.code}) for ${names.join(", ")}: those days stay partial`); return { learned: [], added }; }
  // Numbers only for the dishes that had none (or an older guess): a dish read for a portion keeps the numbers it had. A dish
  // with an ingredient still unknown keeps none yet.
  const read = r.json.filter((x): x is typeof x & { per: NonNullable<typeof x.per> } => unknown.has(norm(x.dish)) && !!x.per);
  if (read.length) book.keep(read.map((x) => ({ dish: x.dish, unit: x.unit, per: x.per, ingredients: x.ingredients, meal: unknown.get(norm(x.dish))!.meal })));
  for (const x of r.json) for (const c of x.counts ?? []) {
    const mine = people.find((p) => p.id === c.who)?.dishes.find((y) => norm(y.dish) === norm(x.dish));
    if (mine) added.set(c.who, [...(added.get(c.who) ?? []), { dish: mine.dish, count: c.count, unit: "unit" in mine ? mine.unit : x.unit, by: "model", ...(c.stage ? { stage: c.stage } : {}) }]);
  }
  log(`loop: numbers read for ${read.map((x) => x.dish).join(", ") || "none"}${added.size ? `; default portions for ${[...added].map(([id, rows]) => `${id} ${rows.map((x) => x.dish).join(", ")}`).join("; ")}` : ""}`);
  return { learned: [...unknown.keys()], added };
}

export async function planLoop(ask: Ask, scoreWith: Scorer, i: LoopInput, log: (l: string) => void = () => {}): Promise<LoopResult> {
  const trace: string[] = [];
  const plateCache = new Map<string, MealScore>();
  const newToFamily = new Set<string>();
  /** Every dish any plan or revise round named new, kept or dropped: a candidate round is counted with its own new dishes. */
  const namedNew = new Set<string>();
  const asked = new Set(i.targets.map(mealKey).filter((k) => !i.locked.has(k)));
  // Tracked people's numbers (nutrition.ts): read through the book once a dish, again after a read keeps new ones.
  // What a round reads (numbers, contents) is held until the run ends: only the kept plan's dishes reach the dish book (round 4,
  // live: dishes of dropped revise rounds were written to the library and counted). Held reads answer `of` meanwhile.
  const heldNumbers = new Map<string, NumbersRead>(), heldContents = new Map<string, ContentsRead>();
  const numbersBase = tracked(i.household).length ? i.numbers : undefined;
  const numbersBook: NumbersBook | undefined = numbersBase ? {
    of: (dish) => { const h = heldNumbers.get(norm(dish)); return h ? { unit: h.unit, per: h.per, from: "model", ...(h.ingredients ? { ingredients: h.ingredients } : {}) } : numbersBase.of(dish); },
    keep: (read) => { for (const x of read) heldNumbers.set(norm(x.dish), x); },
    ...(numbersBase.ingredients ? { ingredients: numbersBase.ingredients } : {}),
  } : undefined;
  const numbersKnown = new Map<string, DishNumbers | null>();
  const numbersOf = (dish: string): DishNumbers | null => {
    const k = norm(dish);
    if (!numbersKnown.has(k)) numbersKnown.set(k, numbersBook?.of(dish) ?? null);
    return numbersKnown.get(k) ?? null;
  };
  /** The household as a plan reads it: with the portions its meals changed, an earlier revise's rows for a meal re-planned since
   *  dropped (withMealPortions). */
  const hh = (current: readonly PlannedMeal[]) => withMealPortions(i.household, current, { before: i.range, numbersOf });
  /** Code's target gaps on their day's meals this message may change, each handled like a hard-rule finding (owner, 15 Dec). */
  const nutrition = (current: PlannedMeal[]) => numbersBook ? nutritionFindings(current, hh(current), numbersOf) : [];
  const findings = (current: PlannedMeal[]) => varietyFindings([...i.history, ...current]);
  /** What the family asked for at each meal: every scoring judges those meals by it. */
  // Every ask on a meal holds, this message's last (owner 8 Dec: "no spinach for Navi" must not undo "Thursday, something with paneer").
  const allAsks: Record<string, string[]> = Object.fromEntries(Object.entries(i.asked ?? {}).map(([k, v]) => [k, [...v]]));
  for (const t of i.targets) if (t.want) {
    const k = mealKey(t), had = (allAsks[k] ?? []).filter((x) => x.trim().toLowerCase() !== t.want!.trim().toLowerCase());
    allAsks[k] = [...had, t.want];
  }
  /** What the family took off each meal this message: every plan, revise and scoring of that meal keeps it off. */
  const removes: Record<string, string[]> = {};
  for (const t of i.targets) if (t.remove?.length) removes[mealKey(t)] = [...new Set([...(removes[mealKey(t)] ?? []), ...t.remove])];
  const removeTargets = Object.entries(removes).map(([k, remove]) => { const t = i.targets.find((x) => mealKey(x) === k)!; return { date: t.date, meal: t.meal, remove }; });
  const stillOn = (current: PlannedMeal[]) => removedStill(current, removeTargets);
  // Code-found hard-need breaks fail, revise and rank only the meals this message asked for (one message changes only those);
  // a break on another meal is logged once, never revised.
  // A hard need saved or changed in this message (i.changedNeeds) makes a meal it breaks revisable too, asked or not (final review
  // I1: "Appa is allergic to peanuts" left tomorrow's peanut chutney on his plate).
  const askedOnly = (current: PlannedMeal[]) => current.filter((m) => (i.recheck ? i.recheck.meals.has(mealKey(m)) : asked.has(mealKey(m)))
    || (!!i.changedNeeds?.size && textBreakList([m], i.household, undefined, has).some((b) => i.changedNeeds!.has(b.need.id))));
  // A pairing part naming no one in the household is logged once per run, never enforced.
  const seen = new Set<string>();
  const logOnce = (l: string) => { if (!seen.has(l)) { seen.add(l); log(`loop: ${l}`); } };
  // What a dish contains (the dish book), read once a dish this run; a dish none knows is read by the model after the first plan.
  const known = new Map<string, string[] | null>();
  const bookBase = i.contents;
  const book: ContentsBook | undefined = bookBase ? {
    of: (dish) => heldContents.get(norm(dish))?.contains ?? bookBase.of(dish),
    keep: (read) => { for (const x of read) heldContents.set(norm(x.dish), x); },
  } : undefined;
  const has = book ? (dish: string): string[] | null => { const k = norm(dish); if (!known.has(k)) known.set(k, book.of(dish)); return known.get(k) ?? null; } : undefined;
  /** One batched call for the dishes of the asked meals that no one knows the contents of: kept on their rows, never asked
   *  again. A failed call keeps nothing (they are asked again next run); their names are still checked. */
  const learnContents = async (current: PlannedMeal[]) => {
    if (!book || !has) return;
    const unknown = new Map<string, { dish: string; meal: string }>();
    for (const m of askedOnly(current)) if (m.status === "cook") for (const d of [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]) {
      const k = norm(d);
      if (k && !unknown.has(k) && has(d) === null) unknown.set(k, { dish: d.trim(), meal: m.meal });
    }
    if (!unknown.size) return;
    const names = [...unknown.values()].map((x) => x.dish);
    const r = await readContents(ask, names);
    if (!r.ok) { log(`loop: contents not read (${r.code}) for ${names.join(", ")}: only their names are checked this run`); return; }
    book.keep(r.json.map((x) => ({ ...x, meal: unknown.get(norm(x.dish))!.meal })));
    for (const k of unknown.keys()) known.delete(k);
    log(`loop: contents read for ${r.json.map((x) => `${x.dish} (${x.contains.join(", ")})`).join("; ") || "none"}${r.json.length < names.length ? `; not answered: ${names.filter((n) => !r.json.some((x) => x.dish === n)).join(", ")}` : ""}`);
  };
  /** The planLoop's numbers read (readUnknownNumbers) on the plan it holds; what it learned is no longer cached as unknown. Then
   *  tracked people's default portions for its dishes with none (round 6), so a new dish is counted, never left out of a day. */
  const heldPortions: { who: string; row: Portion }[] = [];
  const learnNumbers = async (current: PlannedMeal[]) => {
    if (!numbersBook) return;
    const got = await readUnknownNumbers(ask, i.household, current, numbersBook, numbersOf, log, i.facts ?? null);
    for (const k of got.learned) numbersKnown.delete(k);
    for (const [who, rows] of got.added) for (const row of rows) heldPortions.push({ who, row });
    i = { ...i, household: withPortions(i.household, got.added) };
  };
  /** The people a need is about: its node and everyone under it. */
  const needPeople = (id: string): Set<string> => {
    const node = allNeeds(i.household).find((n) => n.id === id)?.node;
    const out = new Set<string>(node ? [node] : []);
    for (let grew = true; grew;) { grew = false; for (const n of i.household.tree) if (n.parent && out.has(n.parent) && !out.has(n.id)) { out.add(n.id); grew = true; } }
    return out;
  };
  /** A re-check about some people (a wish of Viru's; never "*", nor one naming nobody, re-review 6 R6-2): only their target gaps send a meal to revise, and only their
   *  plates change (live run 11 bug 2: "Viru wants to eat a bit lighter" stacked dairy on Ekta for her protein target). */
  const scoped: ReadonlySet<string> | null = i.recheck && i.recheck.who.size && !i.recheck.who.has("*") ? i.recheck.who : null;
  /** The plate guard (R6-3, owner 18 Dec: "if a dish is liked by one person it is made for everyone, unless there is a strong
   *  dislike for one person"): only a re-check about people's own amount ("eat lighter", a count) keeps every other plate; a like,
   *  a dish wish or a target (owner, 19 Dec: cook once) goes to the model, which may change the shared meal. */
  const guarded: ReadonlySet<string> | null = scoped && [...scoped].every((w) => i.recheck?.hold?.has(w)) ? scoped : null;
  /** Whose targets and amounts this run is about (owner, 19 Dec: "do the 4 rounds of review that we do today and then call it
   *  quits after that"; live run 14: "Anay likes pasta" re-planned 49 plates for Ekta's protein and undid Viru's "lighter"). A new
   *  plan (no changed needs, no re-check): everyone's, its own rounds. A re-check: the people it is about (none named or "*":
   *  everyone, as a cook's visit). Meals asked: the people their asks name and those a need changed in this message is about.
   *  Anyone else's target gap never sends a meal to revise, never ranks a round, and their portions stay as they are.
   *  null: everyone. Supersedes re-review 8 R8-1 (a like revised for every tracked person's target). */
  let aboutSet: ReadonlySet<string> | null | undefined;
  const about = (): ReadonlySet<string> | null => (aboutSet !== undefined ? aboutSet : aboutSet = i.changedNeeds === null && !i.recheck ? null
    : i.recheck ? scoped
    : new Set([...i.targets.flatMap((t) => (wants[mealKey(t)] ? [...namedIn(wants[mealKey(t)], i.household.tree)] : [])),
      ...[...i.changedNeeds ?? []].flatMap((id) => [...needPeople(id)])]));
  const ofChange = (who: string) => { const a = about(); return !a || a.has(who); };
  /** Target gaps on the meals this message may change (askedOnly), each "<mealKey>: <gap>" like a hard break. */
  const firmGaps = (current: PlannedMeal[]) => { const ours = new Set(askedOnly(current).map(mealKey)); return nutrition(current).filter((f) => ours.has(f.key) && ofChange(f.who)); };
  const hardBroken = (current: PlannedMeal[]) => hardNeedBreaks(askedOnly(current), i.household, logOnce, has);
  // Code's check of shapes and slot lists (spec 5.3) over the whole range the loop holds; a "no X" without a shape stays
  // hardBroken's. A plate the family asked for in this message is never flagged (their one-off ask wins there).
  const shapedIds = new Set(allNeeds(i.household).filter(codeChecked).map((x) => x.id));
  const askedNow = new Map(i.targets.filter((t) => t.want).map((t) => [mealKey(t), t.want!]));
  const problems = (current: PlannedMeal[]): Problem[] => checkPlan(current, i.household, { locked: i.locked, asked: askedNow, ...(has ? { has } : {}) })
    .filter((p) => p.need.startsWith("fill:") || shapedIds.has(p.need));
  /** Whether a problem may make its meal change (owner: "a change to one lunch never re-plans other lunches"): a new plan, a meal
   *  asked in this message, one already revisable (`already`), or a shape saved or changed in this message. A slot's list
   *  (no need id) counts only on a new plan or an asked meal. */
  const counts = (p: Problem, already: ReadonlySet<string>): boolean => {
    if (i.recheck) return i.recheck.meals.has(p.key);
    if (i.changedNeeds === null || asked.has(p.key)) return true;
    if (p.need.startsWith("fill:")) return false;
    return already.has(p.key) || i.changedNeeds.has(p.need);
  };
  const wants: Record<string, string> = Object.fromEntries(Object.entries(allAsks).filter(([, v]) => v.length).map(([k, v]) => [k, asksText(v)]));
  /** The asks a scoring checks: only at meals this run plans or changed; a meal left as it was is not judged again. */
  const startLine = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
  const wantsAt = (current: PlannedMeal[]) => Object.fromEntries(Object.entries(wants).filter(([k]) =>
    asked.has(k) || current.some((m) => mealKey(m) === k && startLine.get(k) !== mealLine(m))));

  /** Dishes found for a gap this run (suggest), and whether the one search was made. */
  let found: FoundDish[] = [];
  let searched = false;
  const plan = async (targets: Target[], current: PlannedMeal[], purpose: "plan" | "revise") => {
    trace.push(purpose);
    const keys = new Set(targets.map(mealKey));
    // Each meal is planned again from what it is now: only what is wanted or failed changes.
    const withNow = targets.map((t) => {
      const now = current.find((m) => mealKey(m) === mealKey(t)) ?? null;
      // A revise sees the portions now of the people with a target at the meal, which it may change (PORTION_RULE).
      // Only the people this run is about (`about`): anyone else's portions are neither shown nor changed.
      const portions = purpose === "revise" && numbersBook && now ? portionLines(now, hh(current), numbersOf, ofChange) : [];
      return { ...t, want: wants[mealKey(t)] ?? t.want, ...(removes[mealKey(t)] ? { remove: removes[mealKey(t)] } : {}), now, ...(portions.length ? { portions } : {}) };
    });
    // Found dishes go to a revise only within what the week's new-dish allowance has left, never more of them than that (review
    // I5): the new dishes already on the plan count first (counted in code; owner, 15 Dec). None left: they are only offered.
    const weeks = [...new Set(targets.map((t) => mondayOf(t.date)))];
    const left = Math.min(...weeks.map((w) => Math.max(0, i.newDishesPerWeek - newOn(current, w))));
    if (found.length && purpose === "revise" && !left) log(`suggest: the week's ${i.newDishesPerWeek} new dishes are planned already, found dishes kept for the offer only`);
    // Someone short of a target on a day being revised: a short list of catalog dishes rich in that nutrient, fitting their hard
    // rules (owner, 16 Dec), for the model to choose from or not. The furthest gap's nutrient (suggest.ts gapToSearch).
    let rich: { nutrient: string; lines: string[] } | undefined;
    // The family's own dishes, for the order of that list (T4): their dish book and their history (never this round's picks).
    const ownDishes = (): string[] => [...new Set([...(i.familyDishes ?? []), ...i.history.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)])])];
    // A plan with someone holding a minimum target sees the same list for that nutrient (owner, 17 Dec: swap before adding).
    if (purpose === "plan" && numbersBook && targets.length) {
      const h = hh(current);
      const who = tracked(h).find((p) => ofChange(p.id) && p.targets?.some((t) => t.min != null));
      const target = who?.targets?.find((t) => t.min != null);
      // Their day on the plan as it is, when it has whole days: the list's floor (round 14 fix 5).
      const mean = who && target ? meanPerDay(h, who.id, current, numbersOf, ["kcal", target.nutrient]) : null;
      const day = mean?.kcal ? { have: mean[target!.nutrient] ?? 0, kcal: mean.kcal } : { have: 0 };
      const lines = who && target ? richDishes(h, { who: who.id, date: targets[0].date, target, meals: [], ...day }, targets[0].meal, { theirs: ownDishes() }) : [];
      if (target && lines.length) { rich = { nutrient: NUTRIENT_WORD[target.nutrient], lines }; log(`loop: ${lines.length} catalog dishes dense in ${rich.nutrient} shown to the plan`); }
    }
    if (purpose === "revise" && numbersBook) {
      const h = hh(current);
      const short = targetGaps(dayNumbers(plateNumbers(current, h, numbersOf)), h, current)
        .filter((g) => ofChange(g.who) && g.target.min != null && g.have < g.target.min && targets.some((t) => t.date === g.date));
      const g = gapToSearch(short);
      const meal = g && targets.find((t) => t.date === g.date)!.meal;
      const lines = g && meal ? richDishes(h, g, meal, { theirs: ownDishes() }) : [];
      if (g && lines.length) { rich = { nutrient: NUTRIENT_WORD[g.target.nutrient], lines }; log(`loop: ${lines.length} catalog dishes rich in ${rich.nutrient} shown to the revise`); }
    }
    const aims = about();
    return planStep(ask, { household: i.household, today: i.today, targets: withNow, fixed: current.filter((m) => !keys.has(mealKey(m))), history: i.history,
      dishNotes: i.dishNotes, newDishesPerWeek: i.newDishesPerWeek, findings: findings(current), ...(found.length && purpose === "revise" && left ? { found: found.slice(0, left).map(foundLine), foundLeft: left } : {}),
      ...(rich ? { rich } : {}), ...(aims ? { aims } : {}) }, purpose, log);
  };
  /** The dishes counted as new (owner, 15 Dec: new to this family): those a plan or revise round named new, found dishes and those
   *  saved new earlier: the plan step judges what is new (round 7 S8, no word matching in code). A dish in their dish book or
   *  history by name is theirs, whatever a round named. */
  const theirs = new Set([...(i.familyDishes ?? []), ...i.history.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)])].map(dishKey));
  /** The family's own dishes by their name with no amount words (round 14 fix 7): their dish book's names first (never a
   *  planner-made one), then their history's; each only where one name of theirs has it. */
  const ownByBare = (() => {
    const byBare = (ds: readonly string[]) => {
      const names = new Map<string, Set<string>>();
      for (const d of ds) { const k = bareKey(d); if (k) names.set(k, new Set([...(names.get(k) ?? []), d.trim()])); }
      return new Map([...names].filter(([, v]) => new Set([...v].map(dishKey)).size === 1).map(([k, v]) => [k, [...v][0]!]));
    };
    const book = byBare(i.familyDishes ?? []), past = byBare(i.history.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]));
    return new Map([...past, ...book]);
  })();
  const ownExact = new Set([...ownByBare.values()].map(dishKey));
  const ownNames = (m: PlannedMeal): PlannedMeal => {
    const out = familyNames(m, ownByBare, ownExact);
    if (out !== m) log(`loop: ${mealKey(m)}: ${[...new Set([...m.dishes].filter((d) => !out.dishes.includes(d)))].join(", ")} named as the family's own dish`);
    return out;
  };
  const isOwn = (d: string) => ownByBare.has(bareKey(d));
  const isNewDish = (week: string) => {
    const isNew = new Set([...newToFamily, ...namedNew, ...found.map((f) => f.dish), ...(i.weekNew?.[week]?.inRange ?? [])].map(norm));
    return (d: string) => isNew.has(norm(d)) && !theirs.has(dishKey(d));
  };
  /** The first 14 days from the household's first plan are not held to the allowance (owner, 15 Dec). */
  const held = (m: PlannedMeal) => !i.newFrom || m.date >= i.newFrom;
  const dishesOf = (m: PlannedMeal) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)];
  /** The week's new dishes in the order they came, each once: those on meals this run does not hold first (earlier messages), then
   *  those on meals it may not change, then the rest by date. */
  const newIn = (current: PlannedMeal[], week: string): string[] => {
    const saved = i.weekNew?.[week];
    const test = isNewDish(week);
    const ours = new Set(askedOnly(current).map(mealKey));
    const inWeek = current.filter((m) => mondayOf(m.date) === week && m.status === "cook" && held(m));
    const byDate = (ms: PlannedMeal[]) => [...ms].sort((a, b) => a.date.localeCompare(b.date));
    const outside = (saved?.outside ?? []).filter((d) => !theirs.has(dishKey(d)));
    const seen = new Map<string, string>();
    for (const d of [...outside, ...byDate(inWeek.filter((m) => !ours.has(mealKey(m)))).flatMap(dishesOf).filter(test),
      ...byDate(inWeek.filter((m) => ours.has(mealKey(m)))).flatMap(dishesOf).filter(test)]) if (!seen.has(norm(d))) seen.set(norm(d), d);
    return [...seen.values()];
  };
  const newOn = (current: PlannedMeal[], week: string): number => newIn(current, week).length;
  /** A week over its new-dish allowance (code's count): a finding on each meal this message may change that brought one of the
   *  extra new dishes (those past the allowance in the order they came). Only with the family's dishes known. */
  const tooNew = (current: PlannedMeal[]): { key: string; text: string; ids: string[] }[] => {
    if (!i.familyDishes) return [];
    const out: { key: string; text: string; ids: string[] }[] = [];
    for (const week of new Set(askedOnly(current).map((m) => mondayOf(m.date)))) {
      const all = newIn(current, week);
      if (all.length <= i.newDishesPerWeek) continue;
      const extra = new Set(all.slice(i.newDishesPerWeek).map(norm));
      for (const m of askedOnly(current)) {
        if (mondayOf(m.date) !== week || m.status !== "cook" || !held(m)) continue;
        const here = [...new Set(dishesOf(m).filter((d) => extra.has(norm(d))))];
        if (here.length) out.push({ key: mealKey(m), ids: here.map((d) => `new|${mealKey(m)}|${norm(d)}`),
          text: `${mealKey(m)}: too many new dishes this week (${all.length}, the family's allowance is ${i.newDishesPerWeek}): ${here.join(", ")}; use the family's own dishes` });
      }
    }
    return out;
  };
  const score = async (current: PlannedMeal[], wanted: Target[]) => {
    trace.push("score");
    const toScore = current.filter((m) => m.status === "cook" && !plateCache.has(mealLine(m)));
    const missing = wanted.filter((t) => !current.some((m) => mealKey(m) === mealKey(t)));
    const unused = current.flatMap((m) => m.status !== "cook" || !m.plates.length ? [] : m.dishes.filter((d) => !m.plates.some((p) => p.dishes.includes(d))).map((d) => `${mealKey(m)}: ${d} is cooked but on nobody's plate.`));
    const observed = [...missing.map((t) => `${mealKey(t)} was asked for but has no plan.`), ...unused, ...stillOn(current), ...hardBroken(current), ...firmGaps(current).map((f) => f.text), ...tooNew(current).map((f) => f.text), ...findings(current)];
    const changeable = i.recheck ? current.filter((m) => m.status === "cook" && !i.locked.has(mealKey(m)) && i.recheck!.meals.has(mealKey(m))).map(mealKey) : [...asked];
    const r = await scoreWith({ household: hh(current), plan: current, history: i.history, toScore, changeable, findings: observed, wants: wantsAt(current), removed: removes, ...(numbersBook ? { numbersOf } : {}) });
    if (!r.ok) return r;
    // Code checks the shaped hard needs (spec 5.3): the scorer's word on them never revises or ranks.
    r.json.needs = withoutCodeChecked(r.json.needs, i.household);
    // A soft nutrient wish is never met while the person's day has not moved from before it (round 14 fix 8, wishUnmoved).
    r.json.needs = unmovedWishes(r.json.needs, hh(current), current, numbersOf);
    for (const m of r.json.meals) { const meal = current.find((x) => mealKey(x) === mealKey(m)); if (meal) plateCache.set(mealLine(meal), m); }
    const meals = current.flatMap((m) => plateCache.get(mealLine(m)) ?? []);
    const scores = { ...r.json, meals };
    log(`scores (total ${total(scores, i.household.weights).toFixed(2)}):\n${scoresLog(scores, i.household.tree)}`);
    return { ok: true as const, json: scores };
  };

  // No meal asked (a new rule or stay): the plan as it is is checked, and only what now breaks a need is planned again.
  let best = i.range;
  if (i.targets.length) {
    const first = await plan(i.targets, i.range, "plan");
    if (!first.ok) return { ok: false, code: first.code, message: first.message, trace };
    // A plan step that planned none of its meals is a failed step: nothing is scored, saved or said as planned.
    if (!first.json.meals.length) return { ok: false, code: "empty_plan", message: "the planner planned none of the meals asked", trace };
    first.json.meals = first.json.meals.map(ownNames);
    first.json.newToFamily.forEach((d) => { if (!isOwn(d)) { newToFamily.add(d); namedNew.add(d); } });
    // A wish about one meal changes only what it asks: the plates of people it does not name stay as they were.
    const kept = first.json.meals.map((m) => {
      const t = i.targets.find((x) => mealKey(x) === mealKey(m));
      const now = i.range.find((x) => mealKey(x) === mealKey(m));
      // Plates kept from the meal as it was are packed only where the routine says (perPerson), like the planned ones.
      // A family that eats one meal together (routine.oneMeal) has no plate guard: a wish naming someone changes the whole meal.
      return t?.want && now && !i.household.routine.oneMeal ? perPerson(keepUnasked(now, m, t.want, i.household.tree, removes[mealKey(m)] ?? []), i.household) : m;
    });
    best = merge(i.range, kept);
    await learnContents(best);
  }
  await learnNumbers(best);
  for (const f of hardNeedBreaks(best.filter((m) => !askedOnly([m]).length), i.household, undefined, has)) log(`loop: hard need broken on a meal not asked, not planned again: ${f}`);
  const scored = await score(best, i.targets);
  if (!scored.ok) return { ok: false, code: scored.code, message: scored.message, trace };
  let bestScores = scored.json;

  /** The cooked meals a scoring says fail that may change: asked, or named by a need not met; never locked, never tried and
   *  dropped, never a meal the family eats out or orders in. */
  const hardIds = new Set(allNeeds(i.household).filter((x) => x.hard).map((x) => x.id));
  /** How many hard needs fail: those a scoring says are not met, and those code finds broken on a plate (hardNeedBreaks). */
  /** And code's problems on meals that count (`already`: the round's targets), each once. */
  /** A firm target gap on a day with a meal this message may change counts once, as `who|date|nutrient`. */
  /** The target gaps of a plan on days with a meal this message may change. `before`: the gaps of the plan it replaces; a day
   *  that had one and is partial now (a dish with no numbers) keeps it, so a dish no one has numbers for never reads as a fix. */
  const firmOf = (current: PlannedMeal[], before: readonly Gap[] = []): Gap[] => {
    if (!numbersBook) return [];
    const ours = new Set(askedOnly(current).map(mealKey));
    const h = hh(current);
    const days = dayNumbers(plateNumbers(current, h, numbersOf));
    const partial = new Set(days.filter((d) => d.partial).map((d) => `${d.who}|${d.date}`));
    return [...targetGaps(days, h, current).filter((g) => ofChange(g.who) && g.meals.some((k) => ours.has(k))), ...before.filter((g) => ofChange(g.who) && partial.has(`${g.who}|${g.date}`))];
  };
  const firmFailed = (current: PlannedMeal[], before?: readonly Gap[]): string[] => firmOf(current, before).map((g) => `firm|${g.who}|${g.date}|${g.target.nutrient}`);
  /** How far gaps are from their bounds, summed in each target's units. */
  const shortfall = (gaps: readonly Gap[]): number => gaps.reduce((a, g) => a + (g.target.min != null && g.have < g.target.min ? g.target.min - g.have : g.target.max != null ? g.have - g.target.max : 0), 0);
  const hardFailed = (s: Scores, current: PlannedMeal[], already: ReadonlySet<string> = new Set()): number =>
    new Set([...s.needs.filter((r) => !r.met && hardIds.has(r.id)).map((r) => r.id), ...textBreakList(askedOnly(current), i.household, undefined, has).map((b) => b.need.id),
      ...problems(current).filter((p) => counts(p, already)).map((p) => `${p.key}|${p.who ?? ""}|${p.need}`)]).size;
  /** Firm target gaps and dishes over the new-dish allowance: ranked after every hard rule (owner, round 7: a round that breaks a
   *  hard rule never beats one that keeps them), before the shortfall's size. */
  const firmFailedCount = (current: PlannedMeal[], before?: readonly Gap[]): number => new Set([...firmFailed(current, before), ...tooNew(current).flatMap((f) => f.ids)]).size;
  /** The people a scoring's hard failures at meal `k` are on: a hard need not met there (its node), and a failed plate of someone
   *  a hard need holds for (theirs or a group's they are in). Null when a hard failure there is tied to no one in the household. */
  const needNode = new Map(allNeeds(i.household).map((x) => [x.id, x.node]));
  const parentOf = new Map(i.household.tree.map((n) => [n.id, n.parent ?? null]));
  const inTree = (id: string) => parentOf.has(id);
  const hardFor = (who: string) => { for (let x: string | null = who, n = 0; x && n < 50; x = parentOf.get(x) ?? null, n++) if (i.household.tree.find((t) => t.id === x)?.needs?.some((q) => q.hard)) return true; return false; };
  const hardFailedBy = (s: Scores, k: string): Set<string> | null => {
    const out = new Set<string>();
    for (const r of s.needs) if (!r.met && hardIds.has(r.id) && r.meals.includes(k)) {
      const node = needNode.get(r.id);
      if (!node || !inTree(node)) return null;
      out.add(node);
    }
    for (const m of s.meals) if (mealKey(m) === k) for (const p of m.plates) if (!p.ok) {
      if (!inTree(p.who)) return null;
      if (hardFor(p.who)) out.add(p.who);
    }
    return out;
  };
  const tried = new Set<string>();
  const mayChange = (k: string) => !i.locked.has(k) && !tried.has(k) && (!i.recheck || i.recheck.meals.has(k)) && best.some((m) => mealKey(m) === k && m.status === "cook");
  const revisable = (s: Scores, current: PlannedMeal[] = best): [string, string[]][] => {
    // The generic path: a meal the change is about fails only on what was just saved (a changed need unmet, a plate of a person
    // the change is about); its other scores, variety included, never re-plan it.
    const out = i.recheck ? [...failing({ ...s, variety: { ...s.variety, ok: true }, sessions: [],
      meals: s.meals.map((m) => ({ ...m, plates: m.plates.filter((x) => i.recheck!.who.has("*") || i.recheck!.who.has(x.who)) })),
      needs: s.needs.filter((r) => !!i.changedNeeds?.has(r.id)) })].filter(([k]) => mayChange(k))
      : [...failing(s)].filter(([k]) => mayChange(k)
        && (asked.has(k) || s.needs.some((r) => !r.met && r.meals.includes(k) && (i.changedNeeds === null || i.changedNeeds.has(r.id)))));
    // A changed need the scorer finds not met but ties to no meal (live run 12: "eat a bit lighter" is judged on the plan as a
    // whole) sends the re-check meals of the people it is about, where they eat, to revise with its reason.
    if (i.recheck) for (const r of s.needs.filter((x) => !x.met && !x.meals.length && !!i.changedNeeds?.has(x.id))) {
      const people = needPeople(r.id);
      for (const m of current) {
        const k = mealKey(m);
        if (!mayChange(k) || !m.plates.some((p) => people.has(p.who) && (i.recheck!.who.has("*") || i.recheck!.who.has(p.who)))) continue;
        const at = out.find(([x]) => x === k);
        if (at) { if (!at[1].includes(r.why)) at[1].push(r.why); } else out.push([k, [r.why]]);
      }
    }
    // A dish the family took off, or one a hard need keeps off that plate, still on a plate fails its meal, whatever the scorer said.
    // A target gap sends its day's meals that may change to revise.
    for (const f of [...stillOn(current), ...hardBroken(current), ...firmGaps(current).map((g) => g.text), ...tooNew(current).map((g) => g.text)]) {
      const k = f.slice(0, f.indexOf(":"));
      if (!mayChange(k)) continue;
      const at = out.find(([x]) => x === k);
      if (at) { if (!at[1].includes(f)) at[1].push(f); } else out.push([k, [f]]);
    }
    // Code's problems join their meal's reasons only where the meal may change (counts); no other meal becomes revisable.
    const already = new Set(out.map(([k]) => k));
    for (const p of problems(current)) {
      if (!mayChange(p.key) || !counts(p, already)) continue;
      const at = out.find(([x]) => x === p.key);
      if (at) { if (!at[1].includes(p.text)) at[1].push(p.text); } else out.push([p.key, [p.text]]);
    }
    if (i.recheck || s.variety.ok || s.variety.meals.length) return out;
    // Variety fails and the scorer named no meal at all: code names the meals this run was asked to plan that bring a dish back,
    // most repeated first (repeats the family asked for and staples aside), so the revise round changes them.
    const ours = repeatedMeals(i.household, i.history, best).filter((t) => asked.has(t.key) && mayChange(t.key));
    const byKey = new Map(out);
    for (const t of ours) {
      const why = byKey.get(t.key) ?? [];
      byKey.set(t.key, [...why, ...(s.variety.why && !why.includes(s.variety.why) ? [s.variety.why] : []), t.why]);
    }
    return [...byKey];
  };
  /** The soft needs `before` scores met that `after` scores not met, each on a person (the need's node or anyone under it) whose
   *  plate differs between the two plans: a scorer's flip on plates the round never touched is not counted. */
  const brokenWishes = (before: Scores, after: Scores, planBefore: readonly PlannedMeal[], planAfter: readonly PlannedMeal[]): string[] => {
    const was = new Map(planBefore.map((m) => [mealKey(m), m]));
    const moved = new Set<string>();
    for (const m of planAfter) {
      const b = was.get(mealKey(m));
      if (!b || mealLine(b) === mealLine(m)) continue;
      const plate = (x: PlannedMeal, who: string) => JSON.stringify([x.plates.find((p) => p.who === who)?.dishes ?? null, (x.portions ?? []).filter((p) => p.who === who)]);
      for (const who of new Set([...b.plates, ...m.plates].map((p) => p.who))) if (plate(b, who) !== plate(m, who)) moved.add(who);
    }
    return after.needs.filter((r) => !r.met && !hardIds.has(r.id) && before.needs.some((x) => x.id === r.id && x.met) && [...needPeople(r.id)].some((w) => moved.has(w))).map((r) => r.id);
  };
  let dropped: Scores | null = null;
  let droppedPlan: PlannedMeal[] = best;
  /** Every meal a revise round was asked to fix: its problems are said at the end when left. */
  const everTried = new Set<string>();
  /** Model calls that failed in a row in the revise rounds. */
  let failedCalls = 0;

  for (let round = 1; round <= MAX_REVISE_ROUNDS; round++) {
    // A target gap still left after a revise round: the family's own dishes did not meet it, so new ones are looked for once
    // (suggest.ts; owner, 15 Dec), and the gap's meals may be tried again with them.
    if (round > 1 && i.suggest && !searched) {
      const left = firmOf(best);
      if (left.length) {
        searched = true;
        found = await i.suggest(left, best);
        if (found.length) {
          for (const f of found) numbersKnown.delete(norm(f.dish));
          tried.clear();
          dropped = null;
        }
      }
    }
    const failsNow = () => {
      const f = new Map(revisable(bestScores));
      // A dropped round's scoring may see failures on meals it did not change that the kept scoring missed: they are tried too.
      if (dropped) for (const [k, why] of revisable(dropped, droppedPlan)) if (!f.has(k)) f.set(k, why);
      return f;
    };
    let fails = failsNow();
    // Every failing meal was tried in rounds that were dropped (round 14 fix 4: one round sent all 21 meals, and the loop ended
    // with rounds left): they are tried again, up to the last round.
    if (!fails.size && tried.size) { tried.clear(); fails = failsNow(); if (fails.size) log(`loop: round ${round}: every failing meal was in a dropped round; tried again`); }
    if (!fails.size) break;
    const targets: Target[] = [...fails].map(([k, why]) => { const m = best.find((x) => mealKey(x) === k)!; return { date: m.date, meal: m.meal, why }; });
    const next = await plan(targets, best, "revise");
    // A failed call is no round of tries (round 14 fix 4): nothing is marked tried and the next round asks again; two failed
    // calls in a row end the loop, the last plan kept.
    if (!next.ok) { if (++failedCalls >= 2) { log(`loop: revise failed (${next.code}) twice in a row, the last plan is kept`); break; } log(`loop: revise failed (${next.code}), asked again next round`); continue; }
    next.json.newToFamily.forEach((d) => { if (!isOwn(d)) namedNew.add(d); });
    next.json.meals = next.json.meals.map((m) => onStep(aboutOnly(noTargetRaise(ownNames(m), hh(best), numbersOf, log), ofChange, log), hh(best), numbersOf));
    // A break code found on someone's plate revises that plate only (fix round 3, e2e: dad's no-eggs break on the pairing turn
    // swapped the family's Egg Satti Soru for Vegetable Satti Soru at every plate): at a meal with such a break, every other
    // plate stays as it was, but for the people the family's wish there names and the dishes they took off.
    const brokenBy = new Map<string, Set<string>>();
    for (const b of textBreakList(askedOnly(best), i.household, undefined, has)) brokenBy.set(b.key, new Set([...(brokenBy.get(b.key) ?? []), b.who]));
    // A shape problem on someone's plate is a code-found break too; one on the meal as a whole (a slot's list, a household rule)
    // lets the whole meal change.
    const wholeMeal = new Set<string>();
    // A target gap is its person's: at a meal the plate guard holds, their plate may change too.
    const gapWho = new Map<string, Set<string>>();
    const bestH = hh(best);
    if (numbersBook) for (const g of targetGaps(dayNumbers(plateNumbers(best, bestH, numbersOf)), bestH, best)) if (ofChange(g.who))
      for (const k of g.meals) gapWho.set(k, new Set([...(gapWho.get(k) ?? []), g.who]));
    for (const p of problems(best)) if (fails.has(p.key) && fails.get(p.key)!.includes(p.text)) {
      if (p.who === null) wholeMeal.add(p.key); else brokenBy.set(p.key, new Set([...(brokenBy.get(p.key) ?? []), p.who]));
    }
    // A family that eats one meal together (routine.oneMeal) has no plate guard: the whole meal is planned again, for everyone.
    const oneMeal = !!i.household.routine.oneMeal;
    const revised = next.json.meals.map((m) => {
      // A re-check about people's own amount guards every other plate, a break found or not.
      const who = brokenBy.get(mealKey(m)) ?? (guarded ? new Set<string>() : undefined), now = best.find((x) => mealKey(x) === mealKey(m));
      if (!who || !now || wholeMeal.has(mealKey(m))) return m;
      if (oneMeal) { log(`loop: ${mealKey(m)} revised as a whole meal: this family eats one meal together`); return m; }
      // The guard never keeps a plate with a hard failure (fix round 4): the people a scoring's hard failure at this meal names
      // may change too, and a hard failure tied to no one there drops the guard for the meal.
      const scorerHard = [bestScores, ...(dropped ? [dropped] : [])].map((s) => hardFailedBy(s, mealKey(m)));
      if (scorerHard.some((x) => x === null)) { log(`loop: ${mealKey(m)} has a hard failure tied to no one; the whole meal may change`); return m; }
      const named = new Set([...who, ...(guarded ?? []), ...(gapWho.get(mealKey(m)) ?? []), ...scorerHard.flatMap((x) => [...x!]), ...(wants[mealKey(m)] ? namedIn(wants[mealKey(m)], i.household.tree) : [])]);
      const kept = perPerson(keepPlatesBut(now, m, named, i.household.tree, removes[mealKey(m)] ?? []), i.household);
      // The meal as it was reads first: a dish kept for the others is not listed after one changed for someone.
      const out = { ...kept, dishes: [...now.dishes.filter((d) => kept.dishes.includes(d)), ...kept.dishes.filter((d) => !now.dishes.includes(d))] };
      if (mealLine(out) !== mealLine(m)) log(`loop: ${mealKey(m)} revised for ${[...named].join(", ")} only; the other plates kept`);
      return out;
    });
    const candidate = merge(best, revised);
    await learnNumbers(candidate);
    const s = await score(candidate, targets);
    if (!s.ok) { if (++failedCalls >= 2) { log(`loop: score failed (${s.code}) twice in a row, the last plan is kept`); break; } log(`loop: score failed (${s.code}), the round is asked again`); continue; }
    failedCalls = 0;
    // Rank (owner, round 7): fewer hard rules broken (allergy, diet, faith, a "No X") first, whatever else; then fewer removed
    // dishes left on plates; then fewer firm target gaps and dishes over the new-dish allowance; then the smaller shortfall (live
    // run 8: a round that shrinks a firm gap with no new hard break is kept, before a re-check's count of failing meals); then
    // the higher household-weighted score.
    const roundKeys = new Set(targets.map(mealKey));
    targets.forEach((t) => everTried.add(mealKey(t)));
    const firmBefore = firmOf(best), firmNow = firmOf(candidate, firmBefore);
    const hardNow = hardFailed(s.json, candidate, roundKeys), hardBefore = hardFailed(bestScores, best, roundKeys);
    const firmCountNow = firmFailedCount(candidate, firmBefore), firmCountBefore = firmFailedCount(best);
    // Then a firm gap that shrinks (owner: the round is kept when the firm gap shrinks or other scores improve).
    const shortNow = shortfall(firmNow), shortBefore = shortfall(firmBefore);
    const totalNow = total(s.json, i.household.weights), totalBefore = total(bestScores, i.household.weights);
    const left = stillOn(candidate).length, had = stillOn(best).length;
    // A re-check is judged on the change only (owner, 10 Dec): fewer of the meals it is about failing on it, before the total,
    // whose noise on meals the change is not about must never drop a round that fixed it.
    const inScope = i.recheck ? [revisable(s.json, candidate).length, revisable(bestScores, best).length] : [0, 0];
    // A wish the kept plan meets that this round breaks, on a person whose plate the round changed (owner, 19 Dec; live run 14: the
    // scorer logged "eat a bit lighter" NOT MET in rounds 2-3 of the pasta turn and both were kept): the round is never kept.
    const broke = brokenWishes(bestScores, s.json, best, candidate);
    if (broke.length) log(`loop: round ${round} breaks a wish the plan met: ${broke.join(", ")}`);
    const better = hardNow !== hardBefore ? hardNow < hardBefore : broke.length ? false : left !== had ? left < had
      : firmCountNow !== firmCountBefore ? firmCountNow < firmCountBefore : shortNow !== shortBefore ? shortNow < shortBefore : inScope[0] !== inScope[1] ? inScope[0] < inScope[1] : totalNow > totalBefore;
    log(`loop: round ${round} ${better ? "kept" : "not better, dropped"} (${targets.map(mealKey).join(", ")})`);
    // What decided it, in rank order (protein tune: a round with every small step was dropped and nothing said why).
    if (!better) log(`loop: round ${round} compared: hard ${hardBefore}→${hardNow}, removed left ${had}→${left}, firm gaps and new dishes over the allowance ${firmCountBefore}→${firmCountNow}${tooNew(candidate).length ? ` (over the allowance: ${[...new Set(tooNew(candidate).flatMap((f) => f.ids.map((x) => x.split("|").pop())))].join(", ")})` : ""}, shortfall ${Math.round(shortBefore)}→${Math.round(shortNow)}${i.recheck ? `, meals failing on the change ${inScope[1]}→${inScope[0]}` : ""}, total ${totalBefore.toFixed(2)}→${totalNow.toFixed(2)}`);
    if (!better) { targets.forEach((t) => tried.add(mealKey(t))); dropped = s.json; droppedPlan = candidate; continue; }
    next.json.newToFamily.forEach((d) => { if (!isOwn(d)) newToFamily.add(d); });
    best = candidate;
    bestScores = s.json;
    dropped = null;
    tried.clear();
  }
  // Whatever the rounds left (the cap, a failed revise or score call, a meal not asked) is logged once, never taken off: a hard
  // "no X" or a shape's exclude still broken on a meal not locked, and any other problem on a meal this message could change.
  const unfixed = [...new Set([
    ...problems(best).filter((p) => p.exclude || counts(p, everTried)).map((p) => sayUnfixed(p, best, i.household, has)),
    ...textBreakList(best, i.household, undefined, has).filter((b) => !i.locked.has(b.key)).map((b) => sayBreak(b, best, i.household)),
  ])];
  for (const l of unfixed) log(`loop: still not as the rule says after the last round: ${l}`);
  // A target gap left is logged, never marked (owner: the numbers speak); the reply says it in one line (cycle.ts).
  for (const g of new Set(firmGaps(best).map((f) => f.text.slice(f.text.indexOf(": ") + 2, f.text.indexOf(". A target the family set"))))) log(`loop: firm target still not met after the last round: ${g}`);
  const before = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
  const changed = best.filter((m) => before.get(mealKey(m)) !== mealLine(m));
  if (found.length) for (const w of new Set(best.map((m) => mondayOf(m.date)))) if (newOn(best, w) > i.newDishesPerWeek) log(`suggest: ${newOn(best, w)} new dishes in the week of ${w}, over its ${i.newDishesPerWeek}`);
  for (const f of tooNew(best)) log(`loop: still over the new-dish allowance after the last round: ${f.text}`);
  // With the family's dishes known, a dish of theirs the model named new is not saved as new.
  const newSaved = i.familyDishes ? [...new Set(best.flatMap((m) => m.status === "cook" ? dishesOf(m).filter(isNewDish(mondayOf(m.date))) : []))] : [...newToFamily];
  // The reads held this run reach the dish book now, only for the dishes on the plan kept.
  const onPlan = new Set(best.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]).map(norm));
  const flush = <T extends { dish: string }>(held: Map<string, T>, keep: ((read: T[]) => void) | undefined, what: string) => {
    const kept = [...held.values()].filter((x) => onPlan.has(norm(x.dish)));
    const left = [...held.values()].filter((x) => !onPlan.has(norm(x.dish))).map((x) => x.dish);
    if (keep && kept.length) keep(kept);
    if (left.length) log(`loop: ${what} of dropped rounds not kept: ${left.join(", ")}`);
  };
  flush(heldNumbers, numbersBase?.keep, "numbers");
  flush(heldContents, bookBase?.keep, "contents");
  const portions = new Map<string, Portion[]>();
  for (const x of heldPortions.filter((y) => onPlan.has(norm(y.row.dish)))) portions.set(x.who, [...(portions.get(x.who) ?? []), x.row]);
  // A need this message changed that the last scoring still finds not met (fix round 10): said by the caller, so the answer
  // never claims it.
  const unmet = bestScores.needs.filter((r) => !r.met && !!i.changedNeeds?.has(r.id)).flatMap((r) => {
    const n = allNeeds(i.household).find((x) => x.id === r.id);
    return n ? [{ id: r.id, who: n.node, text: n.text }] : [];
  });
  for (const u of unmet) log(`loop: changed need still not met after the last round: ${u.who} "${u.text}"`);
  return { ok: true, plan: best, changed, scores: bestScores, newToFamily: newSaved, trace, unfixed, found, portions, unmet };
}

/** The scorer's needs with every soft nutrient wish whose person's day has not moved from its baseline (nutrition.ts wishUnmoved)
 *  marked not met, with code's reason (round 14 fix 8: live run 13 scored "eat a bit lighter" met on an unchanged plan, then
 *  flipped with no plate changed). The meals the scorer named stay; a wish it left out is added. Any other need is as scored. */
export function unmovedWishes(needs: NeedScore[], h: Household, plan: PlannedMeal[], numbersOf: (dish: string) => DishNumbers | null): NeedScore[] {
  const out = needs.map((r) => ({ ...r }));
  for (const n of allNeeds(h)) {
    const why = wishUnmoved(h, n, plan, numbersOf);
    if (!why) continue;
    const at = out.find((r) => r.id === n.id);
    if (at) { at.met = false; at.why = why; } else out.push({ id: n.id, met: false, why, meals: [] });
  }
  return out;
}

/** A revise's portion changes only for the people the run is about (`ofChange`; owner, 19 Dec: an unrelated re-plan keeps everyone's
 *  amounts, an amount wish's trims included): any other is dropped, and logged. */
export function aboutOnly(m: PlannedMeal, ofChange: (who: string) => boolean, log: (l: string) => void = () => {}): PlannedMeal {
  if (!m.portions?.length) return m;
  const kept = m.portions.filter((p) => ofChange(p.who));
  if (kept.length === m.portions.length) return m;
  log(`loop: ${mealKey(m)}: portions of ${[...new Set(m.portions.filter((p) => !ofChange(p.who)).map((p) => p.who))].join(", ")} not changed: this change is not about them`);
  const { portions: _p, ...rest } = m;
  return kept.length ? { ...rest, portions: kept } : rest;
}

/** A revise's portion counts on their dish's step (measures.ts stepOf; live run 14: a 0.9 trim showed as "1 big bowl" while its
 *  numbers were 0.9's): the nearest step, and when that is the count they have now, one step the way the model moved it, never
 *  below one step. A count with no unit known steps by halves; one with nothing to compare goes to the nearest step. */
export function onStep(m: PlannedMeal, h: Household, numbersOf: (dish: string) => DishNumbers | null): PlannedMeal {
  if (!m.portions?.length) return m;
  let moved = false;
  const portions = m.portions.map((p) => {
    const n = numbersOf(p.dish), step = stepOf(n?.unit);
    const person = h.tree.find((x) => x.id === p.who);
    const now = person ? servingsOf(p.dish, n, m.meal, person, person.needs ?? [], m.date) : null;
    let c = Math.round(p.count / step) * step;
    if (now !== null && Math.abs(c - now) < 1e-9 && Math.abs(p.count - now) > 1e-9) c = now + (p.count < now ? -step : step);
    c = Math.max(step, Math.round(c * 100) / 100);
    if (c !== p.count) moved = true;
    return c === p.count ? p : { ...p, count: c };
  });
  return moved ? { ...m, portions } : m;
}

/** A revise's portion changes as kept (owner, 19 Dec: "Keep it as it is", no bigger portions for a person with a target; plan.ts
 *  PORTION_RULE): a change above that person's count now (`h`, the plan it revises) is dropped, and logged, unless they have a soft
 *  wish about their own amount (amountWish: the model moves it the asked way). A count not known now cannot be checked: dropped. */
export function noTargetRaise(m: PlannedMeal, h: Household, numbersOf: (dish: string) => DishNumbers | null, log: (l: string) => void = () => {}): PlannedMeal {
  if (!m.portions?.length) return m;
  const kept = m.portions.filter((p) => {
    const person = h.tree.find((n) => n.id === p.who);
    if (!person) return false;
    if ((person.needs ?? []).some(amountWish)) return true;
    const now = servingsOf(p.dish, numbersOf(p.dish), m.meal, person, person.needs ?? [], m.date);
    if (now !== null && p.count <= now) return true;
    log(`loop: ${mealKey(m)}: ${person.name}'s ${p.dish} ${now === null ? `set to ${p.count}` : `raised from ${now} to ${p.count}`} for a target, not kept: a target never raises a portion`);
    return false;
  });
  if (kept.length === m.portions.length) return m;
  const { portions: _p, ...rest } = m;
  return kept.length ? { ...rest, portions: kept } : rest;
}

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** What a household change is about (the generic re-check, owner 10 Dec): the planned meals it touches and the people whose
 *  plates it touches. A slot changed: that slot's meals. A where item: that meal on its weekdays. A stay or time away: its meals
 *  on its dates. A need: its meals (all when none), within its from and to; its person's plates. A cook's visit: its meals.
 *  Anything else (about lines, words) touches no meal. Only these meals are checked again, only on what was just saved. */
/** A need as it shapes plans: without its quote (`said`) or the numbers kept to judge it (`baseline`). Its text is compared as
 *  saved: code does not judge meaning; the read sends a need said again back as saved (read.ts). */
const needContent = (n: TreeNode["needs"][number]) => { const { said: _s, baseline: _b, ...x } = n; return x; };
/** A soft wish about the person's own amount: to lose weight, about hunger, or tagged with calories only ("eat a bit lighter",
 *  "smaller portions"). Only such a wish (or a count) holds the other plates; a wish about any other nutrient ("more protein",
 *  "less sugar"), numbered or not, holds none (owner, 19 Dec: "share the paneer bhurji and cook once"; live run 13: a no-number
 *  "Ekta needs more protein" put the dense dish on her plate alone). Read from the read's tags, never the words. */
export { amountWish };
/** An owed entry as update_plan reads it (owner, 19 Dec): a person it holds stays held only while every need of theirs (or of a
 *  group they are in) it changed is an amount wish, in the household as it is now; entries saved before held for a nutrient wish
 *  too, and stop holding here. A count is no need, so its hold stays; a need gone from the household changes nothing. */
export function heldNow<E extends { needs: string[]; hold?: string[] }>(e: E, h: Pick<Household, "tree">): E {
  if (!e.hold?.length) return e;
  const needs = allNeeds(h).filter((x) => e.needs.includes(x.id));
  const parent = new Map(h.tree.map((n) => [n.id, n.parent ?? null]));
  const about = (who: string, node: string) => { for (let x: string | null = who, n = 0; x && n < 50; x = parent.get(x) ?? null, n++) if (x === node) return true; return false; };
  return { ...e, hold: e.hold.filter((w) => needs.every((x) => !about(w, x.node) || amountWish(x))) };
}
/** `hold`: the people whose change is only about their own amount (amountWish; a count): a re-check about them keeps the other
 *  plates (R6-3). A target or a nutrient wish holds nothing (owner, 19 Dec: "share the paneer bhurji and cook once": a dish brought
 *  in for one person's nutrition is everyone's at that meal, unless it breaks their rule). */
export function changeScope(before: Household, after: Household, plan: readonly PlannedMeal[]): { meals: Set<string>; who: Set<string>; hold: Set<string> } {
  const meals = new Set<string>(), who = new Set<string>();
  const amount = new Set<string>(), other = new Set<string>();
  // Compared by content, whatever the order of an item's fields (a saved item and the same item normalized again).
  const j = (x: unknown): string => JSON.stringify(x, (_k, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
  const lc = (s: unknown) => String(s ?? "").toLowerCase();
  const take = (o: { meals?: readonly string[]; weekdays?: readonly string[]; from?: string | null; to?: string | null }) => {
    for (const m of plan) {
      if (o.meals?.length && !o.meals.some((x) => lc(x) === lc(m.meal))) continue;
      if (o.weekdays?.length && !o.weekdays.includes(WEEKDAY[new Date(`${m.date}T00:00:00Z`).getUTCDay()])) continue;
      if ((o.from && m.date < o.from) || (o.to && m.date > o.to)) continue;
      meals.add(mealKey(m));
    }
  };
  /** Items in one list and not the other (changed ones on both sides), by their JSON. */
  const changed = <T>(a: readonly T[], b: readonly T[]): T[] => { const A = new Set(a.map(j)), B = new Set(b.map(j)); return [...a.filter((x) => !B.has(j(x))), ...b.filter((x) => !A.has(j(x)))]; };
  // A slot is everyone's who eats it: every plate at its meals is judged on it ("*").
  for (const s of changed(before.routine.meals, after.routine.meals)) { take({ meals: [s.name] }); who.add("*"); }
  for (const w of changed(before.routine.where, after.routine.where)) { take({ meals: [w.meal], weekdays: w.weekdays }); who.add(w.who); other.add(w.who); }
  for (const c of changed(before.routine.cooks ?? [], after.routine.cooks ?? [])) take({ meals: c.meals ?? [] });
  const nodes = new Set([...before.tree, ...after.tree].map((n) => n.id));
  for (const id of nodes) {
    const a = before.tree.find((n) => n.id === id), b = after.tree.find((n) => n.id === id);
    const p = (n?: TreeNode) => n?.presence ?? { usuallyHome: true, stays: [], away: [] };
    const dated = changed([...(p(a).stays ?? []), ...(p(a).away ?? [])], [...(p(b).stays ?? []), ...(p(b).away ?? [])]);
    for (const d of dated) take(d);
    // A need is compared by what it asks, never by who said it or the baseline kept beside it (round 4, live: an existing wish
    // said again with a new quote owed the whole week: 26 meals, 19 model calls, a search).
    const needs = changed((a?.needs ?? []).map(needContent), (b?.needs ?? []).map(needContent));
    for (const n of needs) take(n);
    if (dated.length || needs.length || p(a).usuallyHome !== p(b).usuallyHome) who.add(id);
    for (const n of needs) (amountWish(n) ? amount : other).add(id);
    if (dated.length || p(a).usuallyHome !== p(b).usuallyHome) other.add(id);
    // Only the family's own counts are a change (round 6 fix C1): a model default filled quietly never owes meals.
    const theirs = (n?: TreeNode) => (n?.portions ?? []).filter((r) => r.by === "family");
    // With tracking on, a person's counts or targets change what their plates add up to: their upcoming meals are checked, only
    // when they have a target (after the change; owner, 15 Dec). Someone with no target is told their numbers only and never
    // starts a revise: their numbers are derived on read, so the message and the page show the new totals. Counts said with
    // tracking off only reach the next plan (plan.ts countsSection). Tracking turned back on with the same targets and portions
    // re-checks nothing by itself (owner, 15 Dec: "track me again" re-planned the whole week), and neither does turning it on for
    // the first time (owner, 16 Dec: nobody's rules change by turning it on, it only informs; live run 5: a home with no switch
    // saved owed all 21 meals).
    const counts = j(theirs(a)) !== j(theirs(b)), targets = j(a?.targets ?? []) !== j(b?.targets ?? []);
    if (b?.kind === "person" && trackingOf(after)?.on && (b.targets ?? []).length && (counts || targets)) {
      const mine = new Set<string>([id]);
      for (let up = b.parent; up && !mine.has(up); up = after.tree.find((x) => x.id === up)?.parent) mine.add(up);
      for (const m of plan) if (m.status === "cook" && m.plates.some((pl) => mine.has(pl.who))) meals.add(mealKey(m));
      who.add(id);
      // A count is their own amount (held); a target may change the shared dishes (not held, owner 19 Dec).
      if (counts) amount.add(id);
      if (targets) other.add(id);
    }
  }
  // Plates are a person's: a change on a group or the household is about everyone in it ("the kids carry lunch boxes").
  for (let grew = true; grew;) {
    grew = false;
    for (const n of after.tree) if (n.parent && who.has(n.parent) && !who.has(n.id)) {
      who.add(n.id); grew = true;
      if (amount.has(n.parent)) amount.add(n.id);
      if (other.has(n.parent)) other.add(n.id);
    }
  }
  return { meals, who, hold: new Set([...amount].filter((x) => who.has(x) && !other.has(x))) };
}
