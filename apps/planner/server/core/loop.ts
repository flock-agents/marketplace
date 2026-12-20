// Plan, score, revise (the slim cycle, owner 20 Dec: "code never fails a meal or picks a round by itself; it finds things and the
// scorer decides"). A new plan plans the meals asked (the days not planned yet); a change the family asked for (`change`, their
// words) gives the plan every unlocked meal of the range, and it returns only the meals it changes (or none). Code then works out
// the numbers and runs its checks (findings, never verdicts): hard rules and slot lists (check.ts checkPlan, by dish name and
// contents), a dish the family took off still on a plate, each tracked person's day totals against their targets (with the totals
// before this change, and when the family was already told a target is not reachable), the new dishes against the week's
// allowance, variety repeats in the plan's days (findings.ts), and what each changed meal changed against the plan before the
// request, portions included. The scorer (decide.ts) reads them as text and decides every item (each meal in scope, the ask,
// variety, each target) every round; its failing items go back to the same plan call with their reasons and what to change
// (revise), at most MAX_REVISE_ROUNDS times. The meals in scope (judged as meal items, and the only ones a failing item may send to
// revise): a fresh plan's every meal it plans; in a change run (owner, 20 Dec: change only the meals needed) only the meals the run
// changed (and the meals the family named), the rest of the plan going to the scorer as context only. An ask item that fails with no
// meal to change runs the plan call again (the change, the meals it may change, the scorer's reason), never a revise of every meal,
// at most once a run. A round is kept when the scorer fails fewer items than the kept plan; a tie is kept on the higher quality. A
// plate note is kept as the model wrote it: the scorer reads that a note changes no amount.
// Fix round 3 (eval 2): a meal whose item reads the same as at an earlier scoring this run (dishes, portions, context) keeps that
// verdict and is not asked again, so rounds compare on the same verdicts; each revise or plan-again is told the rounds dropped
// before it (what they changed, the items they made fail and why) and each target holder's days, so a round is never a re-roll and a
// fix never spends a target; a change run's variety judges only the repeats it brought or made worse (the rest is context), and a
// meal a revise changed for another item is marked so the ask never charges it; what the plan left out goes to the scorer with its
// reason.
// Code keeps locked meals (a change the model returns for one is dropped), saved portion rows (withMealPortions), the family's dish
// names (familyNames) and portions on their measure steps (onStep). Code never adds or takes off a dish.
import type { Ask } from "./ask";
import { mealLine, nameOf } from "./context";
import { mealSig, sendBack, targetDayLines, targetFacts } from "./decide";
import { norm } from "./catalog";
import { dayLabel, mondayOf } from "../dates";
import { COUNT, dishKey } from "./shapes";
import { MEASURES, stepOf } from "./measures";
export { dishKey };
import { checkPlan, forbiddenBy, hardNeedBreakList, isPairing, pairingParts, type HardBreak } from "./check";
export { forbiddenBy, hardNeedBreakList, pairingParts, type HardBreak };
import { readContents, type ContentsBook, type ContentsRead } from "./contents";
import { planStep, type Target } from "./plan";
import { varietyItems, varietySplit } from "./findings";
import { failing, failingCount, reasonOf, scoresLog, total, type Note, type ScoreInput, type Scorer, type Scores, type Verdict } from "./score";
import { platesFor, presentAt } from "./presence";
import { allNeeds, mealKey, type Household, type PlannedMeal } from "./types";
import { dayNumbers, gapText, plateNumbers, portionLines, servingsOf, portionsMissing, staleNumbers, targetGaps, tracked, withMealPortions, type DayNumbers, type DishNumbers, type Nutrient, type NumbersBook, type NumbersRead, type Portion } from "./nutrition";
import { portionPeople, readNumbers, withPortions } from "./numbers";
import { memoryStore } from "./ingredients";
import type { HouseholdFacts } from "./setup";

/** At most this many revise rounds after the first plan (owner, 20 Dec: "just 2 rounds"; the eval checks what 3 and 4 add). */
export const MAX_REVISE_ROUNDS = 2;
/** The revise rounds the evals run with (owner, 20 Dec), set as PLANNER_MAX_ROUNDS by each eval harness unless already set. */
export const EVAL_MAX_ROUNDS = 4;
/** The revise rounds a run may take: the run's own (an eval's option), else PLANNER_MAX_ROUNDS, else MAX_REVISE_ROUNDS. */
export function maxRounds(given?: number): number {
  const env = Number(process.env.PLANNER_MAX_ROUNDS);
  return given !== undefined && given >= 0 ? Math.floor(given) : Number.isFinite(env) && env >= 0 && process.env.PLANNER_MAX_ROUNDS?.trim() ? Math.floor(env) : MAX_REVISE_ROUNDS;
}

export type LoopInput = {
  household: Household; today: string;
  /** Every meal of the range as it is now (planned or the family's own). */
  range: PlannedMeal[];
  /** Meals that must be planned: the days not planned yet, and the meals the family named (with what they want there). */
  targets: Target[];
  /** The change the family asked for, in their words: every unlocked cooked meal of the range may change for it, and the plan
   *  returns only the meals it changes. Left out: a plan of the targets only. */
  change?: string | null;
  /** Meals the planner may not change (too close to cook, ordered, past, edited on the page): a change returned for one is dropped. */
  locked: ReadonlySet<string>;
  history: PlannedMeal[]; dishNotes: string[]; newDishesPerWeek: number;
  /** The needs this message saved or changed: one the last scoring still finds not met is in `unmet`, for the facts. */
  changedNeeds: ReadonlySet<string> | null;
  /** What the family asked for meals in the range in earlier messages, oldest first, by meal key: a meal planned again keeps them. */
  asked?: Readonly<Record<string, readonly string[]>>;
  /** What dishes contain (the dish book): checked against hard "no X" rules too; a dish it does not know is read once a run. */
  contents?: ContentsBook;
  /** Dishes' numbers (the dish book): tracked people's days are added up against their targets. */
  numbers?: NumbersBook;
  /** Flock's household facts, for the life stages of the default portions asked with each numbers read (readUnknownNumbers). */
  facts?: HouseholdFacts | null;
  /** Each calendar week's new dishes already saved, by the week's Monday: `outside` this run's meals, `inRange` on them. */
  weekNew?: Record<string, { outside: string[]; inRange: string[] }>;
  /** The family's own dishes (the dish book's): never new; their numbers give the plan the density figures. */
  familyDishes?: readonly string[];
  /** The first date the new-dish allowance holds: 14 days after the first plan's first day. */
  newFrom?: string;
  /** When the family was told a person's target is not reachable with their meals (setup.shortSaidOn), else null. */
  told?: (who: string, nutrient: Nutrient) => string | null;
  /** Revise rounds for this run (maxRounds). */
  maxRounds?: number;
  /** The plan a target's days are compared with where the range has none (an eval's: the run's first plan as it was); else the
   *  first plan of this run. */
  baseline?: PlannedMeal[];
  /** The plan as an earlier run made it (an eval's replay, evals/scorer-calib.ts): taken as the first plan with no plan call, each
   *  meal that differs from the range kept as a plan answer is (portions on their steps). */
  planned?: PlannedMeal[];
};
/** `rounds`: the kept plan after each round, the first plan at 0 and revise round k at k (for the eval: stop after 2, 3 or 4).
 *  `unfixed`: code's findings still on the kept plan, logged only. */
export type LoopResult = { ok: true; plan: PlannedMeal[]; changed: PlannedMeal[]; scores: Scores; newToFamily: string[]; trace: string[]; unfixed: string[];
  rounds: PlannedMeal[][];
  /** Default portions read this run for the kept plan's dishes, by person id, for the caller to keep. */ portions?: Map<string, Portion[]>;
  /** The needs this message changed that the last scoring still finds not met, with the node each is about (fix round 10). */
  unmet?: { id: string; who: string; text: string }[];
  /** The scorer's ask item fails on the plan kept: the change asked was not made. */
  askFailed?: boolean }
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
  const rounds = maxRounds(i.maxRounds);
  const newToFamily = new Set<string>();
  /** Every dish any plan or revise round named new, kept or dropped: a candidate round is counted with its own new dishes. */
  const namedNew = new Set<string>();
  const startLine = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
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
   *  dropped unless the dish is still on that plate (withMealPortions). */
  const hh = (current: readonly PlannedMeal[]) => withMealPortions(i.household, current, { before: i.range, numbersOf });
  /** What the family asked for at each meal: every scoring judges those meals by it. Every ask on a meal holds, this message's last. */
  const allAsks: Record<string, string[]> = Object.fromEntries(Object.entries(i.asked ?? {}).map(([k, v]) => [k, [...v]]));
  for (const t of i.targets) if (t.want) {
    const k = mealKey(t), had = (allAsks[k] ?? []).filter((x) => x.trim().toLowerCase() !== t.want!.trim().toLowerCase());
    allAsks[k] = [...had, t.want];
  }
  const wants: Record<string, string> = Object.fromEntries(Object.entries(allAsks).filter(([, v]) => v.length).map(([k, v]) => [k, asksText(v)]));
  /** What the family took off each meal this message. */
  const removes: Record<string, string[]> = {};
  for (const t of i.targets) if (t.remove?.length) removes[mealKey(t)] = [...new Set([...(removes[mealKey(t)] ?? []), ...t.remove])];
  const removeTargets = Object.entries(removes).map(([k, remove]) => { const t = i.targets.find((x) => mealKey(x) === k)!; return { date: t.date, meal: t.meal, remove }; });
  const askedNow = new Map(i.targets.filter((t) => t.want).map((t) => [mealKey(t), t.want!]));
  const mustPlan = new Set(i.targets.map(mealKey).filter((k) => !i.locked.has(k)));
  /** A meal a round may change: one that must be planned; with a change the family asked for, any unlocked cooked meal too. A plan
   *  with no change (a week plan, a meal named) never touches the other meals already planned (owner, 20 Dec: a week plan fills
   *  only the unplanned days). */
  const mayChange = (m: PlannedMeal) => !i.locked.has(mealKey(m)) && (mustPlan.has(mealKey(m)) || (!!i.change && m.status === "cook"));
  /** The meals that differ from the range as it was (new ones included): what this run changed so far. */
  const changedIn = (current: readonly PlannedMeal[]) => current.filter((m) => startLine.get(mealKey(m)) !== mealLine(m));
  /** The meals in scope (owner, 20 Dec: change only the meals needed): judged as meal items and the only ones a failing item may
   *  send to revise. A fresh plan (no change): every meal it may plan. A change run: the meals the family named and the meals the
   *  run changed; the rest of the plan goes to the scorer as context only. Set after the first plan and fixed for the run, so rounds
   *  compare; a plan-again round (an ask that failed with no meal to change) adds the meals it changed once it is kept. */
  let scope = new Set<string>();
  /** A new plan (a first or week plan): no change, and no meal the family asked for (fix round 6, ruling 3). */
  const fresh = !i.change && !i.targets.some((t) => !!t.want?.trim() || !!t.remove?.length);
  const scopeOf = (current: readonly PlannedMeal[], base: ReadonlySet<string> = new Set()): Set<string> => new Set([...base, ...(i.change
    ? [...mustPlan, ...changedIn(current).filter((m) => !i.locked.has(mealKey(m))).map(mealKey)]
    : current.filter(mayChange).map(mealKey))]);

  // What a dish contains (the dish book), read once a dish this run; a dish none knows is read by the model after the first plan.
  const known = new Map<string, string[] | null>();
  const bookBase = i.contents;
  const book: ContentsBook | undefined = bookBase ? {
    of: (dish) => heldContents.get(norm(dish))?.contains ?? bookBase.of(dish),
    keep: (read) => { for (const x of read) heldContents.set(norm(x.dish), x); },
  } : undefined;
  const has = book ? (dish: string): string[] | null => { const k = norm(dish); if (!known.has(k)) known.set(k, book.of(dish)); return known.get(k) ?? null; } : undefined;
  /** One batched call for the dishes of the changed meals that no one knows the contents of. A failed call keeps nothing. */
  const learnContents = async (current: PlannedMeal[]) => {
    if (!book || !has) return;
    const unknown = new Map<string, { dish: string; meal: string }>();
    for (const m of changedIn(current)) if (m.status === "cook") for (const d of [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]) {
      const k = norm(d);
      if (k && !unknown.has(k) && has(d) === null) unknown.set(k, { dish: d.trim(), meal: m.meal });
    }
    if (!unknown.size) return;
    const names = [...unknown.values()].map((x) => x.dish);
    const r = await readContents(ask, names);
    if (!r.ok) { log(`loop: contents not read (${r.code}) for ${names.join(", ")}: only their names are checked this run`); return; }
    book.keep(r.json.map((x) => ({ ...x, meal: unknown.get(norm(x.dish))!.meal })));
    for (const k of unknown.keys()) known.delete(k);
    log(`loop: contents read for ${r.json.map((x) => `${x.dish} (${x.contains.join(", ")})`).join("; ") || "none"}`);
  };
  /** The numbers read (readUnknownNumbers) on the plan held, with tracked people's default portions for its dishes with none. */
  const heldPortions: { who: string; row: Portion }[] = [];
  const learnNumbers = async (current: PlannedMeal[]) => {
    if (!numbersBook) return;
    const got = await readUnknownNumbers(ask, i.household, current, numbersBook, numbersOf, log, i.facts ?? null);
    for (const k of got.learned) numbersKnown.delete(k);
    for (const [who, rows] of got.added) for (const row of rows) heldPortions.push({ who, row });
    i = { ...i, household: withPortions(i.household, got.added) };
  };

  /** The family's own dishes and history: never new; the plan's density figures come from them. */
  const theirNames = [...new Set([...(i.familyDishes ?? []), ...i.history.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)])])];
  const theirs = new Set(theirNames.map(dishKey));
  /** The family's own dishes by their name with no amount words (round 14 fix 7): each only where one name of theirs has it. */
  const ownByBare = (() => {
    const byBare = (ds: readonly string[]) => {
      const names = new Map<string, Set<string>>();
      for (const d of ds) { const k = bareKey(d); if (k) names.set(k, new Set([...(names.get(k) ?? []), d.trim()])); }
      return new Map([...names].filter(([, v]) => new Set([...v].map(dishKey)).size === 1).map(([k, v]) => [k, [...v][0]!]));
    };
    const ownBook = byBare(i.familyDishes ?? []), past = byBare(i.history.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]));
    return new Map([...past, ...ownBook]);
  })();
  const ownExact = new Set([...ownByBare.values()].map(dishKey));
  const ownNames = (m: PlannedMeal): PlannedMeal => {
    const out = familyNames(m, ownByBare, ownExact);
    if (out !== m) log(`loop: ${mealKey(m)}: ${[...new Set([...m.dishes].filter((d) => !out.dishes.includes(d)))].join(", ")} named as the family's own dish`);
    return out;
  };
  const isOwn = (d: string) => ownByBare.has(bareKey(d));
  const isNewDish = (week: string) => {
    const isNew = new Set([...newToFamily, ...namedNew, ...(i.weekNew?.[week]?.inRange ?? [])].map(norm));
    return (d: string) => isNew.has(norm(d)) && !theirs.has(dishKey(d));
  };
  /** The first 14 days from the household's first plan are not held to the allowance (owner, 15 Dec). */
  const held = (m: PlannedMeal) => !i.newFrom || m.date >= i.newFrom;
  const dishesOf = (m: PlannedMeal) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)];
  /** The week's new dishes in the order they came, each once: earlier messages' first, then meals this run left as they were,
   *  then the ones it changed, by date. */
  const newIn = (current: PlannedMeal[], week: string): string[] => {
    const test = isNewDish(week);
    const ours = new Set(changedIn(current).map(mealKey));
    const inWeek = current.filter((m) => mondayOf(m.date) === week && m.status === "cook" && held(m));
    const byDate = (ms: PlannedMeal[]) => [...ms].sort((a, b) => a.date.localeCompare(b.date));
    const outside = (i.weekNew?.[week]?.outside ?? []).filter((d) => !theirs.has(dishKey(d)));
    const seen = new Map<string, string>();
    for (const d of [...outside, ...byDate(inWeek.filter((m) => !ours.has(mealKey(m)))).flatMap(dishesOf).filter(test),
      ...byDate(inWeek.filter((m) => ours.has(mealKey(m)))).flatMap(dishesOf).filter(test)]) if (!seen.has(norm(d))) seen.set(norm(d), d);
    return [...seen.values()];
  };
  /** A week over its new-dish allowance: a finding on each changed meal that brought one of the extra new dishes. Only with the
   *  family's dishes known. */
  const tooNew = (current: PlannedMeal[]): Note[] => {
    if (!i.familyDishes) return [];
    const out: Note[] = [];
    const ours = changedIn(current).filter((m) => m.status === "cook" && held(m) && !i.locked.has(mealKey(m)));
    for (const week of new Set(ours.map((m) => mondayOf(m.date)))) {
      const all = newIn(current, week);
      if (all.length <= i.newDishesPerWeek) continue;
      const extra = new Set(all.slice(i.newDishesPerWeek).map(norm));
      for (const m of ours.filter((x) => mondayOf(x.date) === week)) {
        const here = [...new Set(dishesOf(m).filter((d) => extra.has(norm(d))))];
        if (here.length) out.push({ key: mealKey(m), who: null, text: `${all.length} new dishes this week, the family allows ${i.newDishesPerWeek}: ${here.join(", ")} here is one past it.` });
      }
    }
    return out;
  };
  /** Each tracked person's day off their target, as a finding on their plate at that day's meals: code's totals, the totals before
   *  this change, and when the family was told it is not reachable (owner, 19-20 Dec: a resting target is judged only on whether
   *  this change lowered the day). */
  // The day totals before this run, worked out when first asked, so the numbers this run read for the plan's dishes count too.
  let startDaysMemo: ReturnType<typeof dayNumbers> | null = null;
  const startDays = () => (startDaysMemo ??= numbersBook ? dayNumbers(plateNumbers(i.range, withMealPortions(i.household, i.range, { numbersOf }), numbersOf, { leftovers: true })) : []);
  const targetNotes = (current: PlannedMeal[]): Note[] => {
    if (!numbersBook) return [];
    const h = hh(current);
    const days = dayNumbers(plateNumbers(current, h, numbersOf, { leftovers: true }));
    return targetGaps(days, h, current).flatMap((g) => {
      const was = startDays().find((d) => d.who === g.who && d.date === g.date && !d.partial);
      const told = i.told?.(g.who, g.target.nutrient) ?? null;
      const text = `${gapText(g, h, days)}${was ? `; ${Math.round(was.numbers[g.target.nutrient])} before this change` : ""}.`
        + (told ? ` The family was told on ${dayLabel(told)} that this target is not reachable with their meals: it fails here only if this change lowered the day.` : "");
      return g.meals.filter((k) => !i.locked.has(k)).map((key) => ({ key, who: g.who, text }));
    });
  };
  /** Code's findings on a plan, by meal, for the scorer (owner, 20 Dec: each check is a line the scorer reads, never a verdict): a
   *  hard rule or slot list, a dish taken off still there, new dishes past the allowance. Targets are the scorer's own items
   *  (decide.ts), from the day totals. */
  const codeNotes = (current: PlannedMeal[]): Note[] => [
    ...checkPlan(current, hh(current), { locked: i.locked, asked: askedNow, ...(has ? { has } : {}) }).map((p) => ({ key: p.key, who: p.who, text: p.text })),
    ...removedStill(current, removeTargets).map((t) => ({ key: t.slice(0, t.indexOf(":")), who: null, text: t.slice(t.indexOf(":") + 2) })),
    ...tooNew(current),
  ];
  /** Code's findings for the planner: the scorer's, and each tracked person's day off their target on that day's meals. */
  const notesOf = (current: PlannedMeal[]): Note[] => [...codeNotes(current), ...targetNotes(current)];
  /** The household's portions as they were before this run (the range's meal rows counted). */
  const hBefore = () => withMealPortions(i.household, i.range, { numbersOf });
  /** What each changed meal changed against the plan before the request, portions included, by key (a new meal has none). */
  const changesOf = (current: PlannedMeal[]): Record<string, string> => {
    const was = new Map(i.range.map((m) => [mealKey(m), m])), hNow = hh(current), hWas = hBefore();
    return Object.fromEntries(changedIn(current).filter((m) => was.has(mealKey(m)) && !i.locked.has(mealKey(m)))
      .map((m) => [mealKey(m), whatChanged(was.get(mealKey(m))!, m, hWas, hNow, numbersBook ? numbersOf : undefined) || "only how it is written changed"]));
  };
  /** The variety findings: a fresh plan's all; a change run's split (fix round 3) into those this change brought or made worse
   *  (`judged`: the scorer's and the planner's) and those already in the plan before the request (`before`: the scorer's context). */
  const varietyBefore = i.change ? varietyItems(i.range, i.history, i.household.routine.meals) : null;
  const varietyOf = (current: PlannedMeal[]): { judged: string[]; before: string[] } => {
    const now = varietyItems(current, i.history, i.household.routine.meals);
    return varietyBefore ? varietySplit(now, varietyBefore) : { judged: now.map((x) => x.line), before: [] };
  };
  const findings = (current: PlannedMeal[]) => varietyOf(current).judged;
  /** The meals a failing item may name for change: those in scope that may change. */
  const changeable = (current: PlannedMeal[], sc: ReadonlySet<string> = scope) => current.filter((m) => sc.has(mealKey(m)) && mayChange(m)).map(mealKey);
  /** Tracked people's days the targets are judged against (decide.ts): the range's days before this change, else the first plan's. */
  let baseDays: DayNumbers[] = [];
  /** Each target holder's days on a plan, for the plan and revise prompts (fix round 3): with a change, against the days before it. */
  const targetDaysOf = (current: PlannedMeal[]): string[] => {
    if (!numbersBook) return [];
    const h = hh(current);
    return targetDayLines(h, dayNumbers(plateNumbers(current, h, numbersOf, { leftovers: true })), i.change ? startDays() : null, i.told);
  };
  /** Every meal verdict this run, by the meal item's text (decide.ts mealSig): the same text keeps the same verdict (fix round 3). */
  const verdictBy = new Map<string, Verdict>();
  /** Every target verdict this run, by its key and day numbers (fix round 4, ruling 6). */
  const targetVerdictBy = new Map<string, Verdict>();
  /** Each target on a plan from code's day numbers (decide.ts targetFacts): what it sends back, its distance, its days' signature. */
  const factsOf = (current: PlannedMeal[], sc: ReadonlySet<string> = scope) => numbersBook ? targetFacts(hh(current), current, numbersOf, baseDays, changeable(current, sc), i.told) : new Map<string, { send: string[]; distance: number; sig: string }>();
  /** The meals a plan changed against another, by key. */
  const movedFrom = (was: readonly PlannedMeal[], now: readonly PlannedMeal[]): string[] =>
    now.filter((m) => { const b = was.find((x) => mealKey(x) === mealKey(m)); return !b || mealLine(b) !== mealLine(m); }).map(mealKey);
  /** Meals a revise changed because another failing item named them, by key, with which items (fix round 3). */
  const askedBy = new Map<string, Set<string>>();
  /** What the kept plan's call left out, with why (fix round 3). */
  let leftOut: { what: string; why: string }[] = [];

  // Every round is scored on the meals in scope (the same meals each round, so failing counts compare); the plan, variety and
  // target items read the whole plan.
  const score = async (current: PlannedMeal[], sc: ReadonlySet<string> = scope, left: readonly { what: string; why: string }[] = leftOut,
    round?: { base: PlannedMeal[]; kept: Scores }) => {
    trace.push("score");
    const changes = changesOf(current);
    const toScore = current.filter((m) => sc.has(mealKey(m)) && m.status !== "skip");
    const variety = varietyOf(current);
    // A change run's revise round (fix round 4, ruling 3): only repeats with a meal this round changed are judged; the rest are the
    // kept plan's, context, and a failing repeat the kept plan's verdict named, still there untouched, carries that verdict. A new
    // plan's revise is judged over the whole week, every round (fix round 6, ruling 3).
    let findingsKept: string[] = [], varietyKnown: Verdict | undefined;
    if (round && !fresh) {
      const moved = movedFrom(round.base, current);
      const touches = (f: string) => moved.some((k) => f.includes(k));
      findingsKept = variety.judged.filter((f) => !touches(f));
      variety.judged = variety.judged.filter(touches);
      const keptVariety = round.kept.items.find((x) => x.kind === "variety" && !x.ok);
      if (keptVariety && findingsKept.some((f) => keptVariety.meals.some((k) => f.includes(k)))) varietyKnown = keptVariety;
    }
    // A target whose day numbers are unchanged since an earlier scoring keeps that verdict (ruling 6).
    const facts = factsOf(current, sc);
    const knownTargets = new Map([...facts].flatMap(([key, f]) => { const was = targetVerdictBy.get(`${key}|${f.sig}`); return was ? [[key, was] as const] : []; }));
    const by = Object.fromEntries([...askedBy].filter(([k]) => !!changes[k]).map(([k, v]) => [k, [...v].join(" and ")]));
    const input: ScoreInput = { household: hh(current), plan: current, history: i.history, toScore, changeable: changeable(current, sc), findings: variety.judged, fresh,
      notes: codeNotes(current), changes, ...(i.change ? { change: i.change } : {}), wants: Object.fromEntries(Object.entries(wants).filter(([k]) => mustPlan.has(k) || !!changes[k])), removed: removes,
      ...(numbersBook ? { numbersOf, baseDays } : {}), ...(i.told ? { told: i.told } : {}), dishes: theirNames,
      ...(variety.before.length ? { findingsBefore: variety.before } : {}), ...(Object.keys(by).length ? { askedBy: by } : {}), ...(left.length ? { leftOut: [...left] } : {}),
      ...(findingsKept.length ? { findingsKept } : {}), ...(varietyKnown ? { varietyKnown } : {}), ...(knownTargets.size ? { knownTargets } : {}) };
    // A meal whose item reads as at an earlier scoring keeps that verdict, never asked again (fix round 3).
    const sigs = new Map(toScore.map((m) => [mealKey(m), mealSig(input, m)]));
    const known = new Map<string, Verdict>();
    for (const [k, sig] of sigs) { const v = verdictBy.get(sig); if (v) known.set(k, v); }
    const r = await scoreWith(known.size ? { ...input, known } : input);
    if (!r.ok) return r;
    // Whatever the scorer gave for a carried meal, the earlier verdict holds; every meal verdict is kept by its item's text.
    const items = [...r.json.items.filter((x) => !(x.kind === "meal" && known.has(x.id))), ...known.values()];
    for (const x of items) if (x.kind === "meal" && sigs.has(x.id) && !known.has(x.id)) verdictBy.set(sigs.get(x.id)!, x);
    for (const x of items) if (x.kind === "target" && facts.has(x.id) && !knownTargets.has(x.id)) targetVerdictBy.set(`${x.id}|${facts.get(x.id)!.sig}`, x);
    if (knownTargets.size) log(`loop: ${knownTargets.size} target${knownTargets.size === 1 ? "" : "s"} with unchanged days keep that verdict: ${[...knownTargets.keys()].join(", ")}`);
    if (known.size) log(`loop: ${known.size} meal${known.size === 1 ? "" : "s"} unchanged since an earlier scoring keep that verdict: ${[...known.keys()].join(", ")}`);
    const json: Scores = { items };
    log(`scores (quality ${total(json).toFixed(2)}, ${failingCount(json)} failing):\n${scoresLog(json, i.household.tree)}`);
    return { ok: true as const, json };
  };
  /** A round's meals from the model, kept as the family named their dishes and portions on their steps; a locked meal dropped. A
   *  plate note is kept as written (I4, review 2): the scorer reads that a note changes no amount. */
  const take = (meals: PlannedMeal[], current: PlannedMeal[]) => meals.flatMap((m) => {
    if (i.locked.has(mealKey(m))) { log(`loop: ${mealKey(m)} is locked: the change returned for it is dropped`); return []; }
    return [onStep(ownNames(m), hh(current), numbersOf)];
  });
  /** `notMade`: the scorer's reason the change asked was not made, for a plan-again round. */
  /** The rounds dropped so far, one line each, for the next revise or plan-again (fix round 3). */
  const tried: string[] = [];
  const plan = (targets: Target[], current: PlannedMeal[], purpose: "plan" | "revise", change?: string | null, notMade?: string) => {
    trace.push(purpose);
    const keys = new Set(targets.map(mealKey));
    const withNow = targets.map((t) => ({ ...t, want: wants[mealKey(t)] ?? t.want, ...(removes[mealKey(t)] ? { remove: removes[mealKey(t)] } : {}),
      now: current.find((m) => mealKey(m) === mealKey(t)) ?? null }));
    return planStep(ask, { household: hh(current), today: i.today, targets: withNow, fixed: current.filter((m) => !keys.has(mealKey(m))), history: i.history,
      dishNotes: i.dishNotes, newDishesPerWeek: i.newDishesPerWeek, findings: [...findings(current), ...notesOf(current).map((n) => `${n.key}: ${n.text}`)],
      ...(change ? { change } : {}), ...(notMade ? { notMade } : {}), ...(numbersBook ? { numbersOf, theirs: theirNames } : {}), ...(i.told ? { told: i.told } : {}),
      targetDays: targetDaysOf(current), ...(tried.length ? { tried: [...tried] } : {}) }, purpose, log);
  };

  // The first plan: the meals that must be planned, and with a change every unlocked cooked meal (it returns only those it changes).
  let best = i.range;
  // Each with the portions now of the people a portion may move for, so a change about how much someone eats is a portion row.
  const openOf = (current: PlannedMeal[], skip: ReadonlySet<string> = new Set()): Target[] => i.change ? current.filter((m) => mayChange(m) && m.status === "cook" && !mustPlan.has(mealKey(m)) && !skip.has(mealKey(m))).map((m) => {
    const portions = numbersBook ? portionLines(m, hh(current), numbersOf) : [];
    return { date: m.date, meal: m.meal, optional: true, ...(portions.length ? { portions } : {}) };
  }) : [];
  const first0 = [...i.targets.filter((t) => !i.locked.has(mealKey(t))), ...openOf(i.range)];
  if (i.planned) best = merge(i.range, take(i.planned.filter((m) => startLine.get(mealKey(m)) !== mealLine(m)), i.range));
  else if (first0.length) {
    const first = await plan(first0, i.range, "plan", i.change);
    if (!first.ok) return { ok: false, code: first.code, message: first.message, trace };
    // A plan step that planned none of the meals it had to is a failed step: nothing is scored, saved or said as planned.
    if (mustPlan.size && !first.json.meals.some((m) => mustPlan.has(mealKey(m)))) return { ok: false, code: "empty_plan", message: "the planner planned none of the meals asked", trace };
    first.json.newToFamily.forEach((d) => { if (!isOwn(d)) { newToFamily.add(d); namedNew.add(d); } });
    leftOut = first.json.leftOut ?? [];
    best = merge(i.range, take(first.json.meals, i.range));
    if (i.change && !changedIn(best).length) log("loop: the plan changed no meal for this change");
    await learnContents(best);
  }
  await learnNumbers(best);
  if (numbersBook) {
    const first = i.baseline ? merge(i.range, i.baseline) : best;
    const firstDays = dayNumbers(plateNumbers(first, hh(first), numbersOf, { leftovers: true }));
    const start = startDays();
    baseDays = [...start, ...firstDays.filter((d) => !start.some((x) => x.who === d.who && x.date === d.date))];
  }
  scope = scopeOf(best);
  const snapshots: PlannedMeal[][] = [best];
  const snap = (k: number) => { snapshots[k] = best; log(`loop: round ${k} kept plan: ${JSON.stringify(changedIn(best))}`); };
  snap(0);
  // A first plan that cannot be scored (the scorer asked twice: decide.ts) is kept unscored, with a warning: the run never fails for
  // its scoring (fix round 2, 21 Dec). With nothing failing, no revise round runs.
  const scored = await score(best);
  if (!scored.ok) log(`loop: WARNING the first plan could not be scored (${scored.code}): kept unscored`);
  let bestScores: Scores = scored.ok ? scored.json : { items: [] };

  /** Model calls that failed in a row in the revise rounds. */
  let failedCalls = 0;
  /** A plan-again for an ask not made runs at most once a run (fix round 3), then the ask stays failed (NOT_FITTED). */
  let plannedAgain = false;
  /** An item's name for the revise's "tried before" lines. */
  const itemName = (x: Verdict) => x.kind === "meal" ? `${dayLabel(x.id.slice(0, 10))} ${x.id.slice(11)}` : x.kind === "ask" ? "the change asked"
    : x.kind === "target" ? `${nameOf(i.household.tree, x.who ?? "")}'s target (${x.id.slice(x.id.indexOf(":") + 1).replace(/_g$/, "")})` : x.kind;
  /** The ask as a dropped round's scoring failed it (fix round 4, ruling 1): it still plans again. */
  let droppedAsk: Verdict | undefined;
  for (let round = 1; round <= rounds; round++) {
    // A failing target sends back every changeable meal that person eats on each day over the limit or noticeably lowered, from the
    // kept plan this round (fix round 4, ruling 5); none found, the meals its verdict named.
    const facts = factsOf(best);
    // The changeable meals the scorer named for it go back too (fix round 6, ruling 5: its what to change names only these).
    const sent: Scores = { items: bestScores.items.map((x) => x.kind === "target" && !x.ok && facts.get(x.id)?.send.length ? { ...x, meals: sendBack(x, facts.get(x.id)!.send) } : x) };
    // The scorer's failing meals in scope that may change, with its reasons (score.ts failing): code adds none of its own.
    const fails = [...failing(sent)].filter(([k]) => scope.has(k) && best.some((m) => mealKey(m) === k && mayChange(m)));
    // The ask failing, now or in a dropped round, whether or not it named a meal (fix round 4, ruling 1; I1, review 2): the plan call
    // again with the change, the scorer's reason, and every meal it may change; at most once a run.
    const askNoMeal = i.change && !plannedAgain ? bestScores.items.find((x) => x.kind === "ask" && !x.ok) ?? droppedAsk : undefined;
    if (!fails.length && !askNoMeal) break;
    if (askNoMeal && askNoMeal === droppedAsk) for (const k of askNoMeal.meals) {
      const m = best.find((x) => mealKey(x) === k && mayChange(x));
      if (m && !fails.some(([f]) => f === k)) fails.push([k, [`the change asked: ${reasonOf(askNoMeal)}`]]);
    }
    // Each with the portions now of the tracked people who eat it (nutrition.ts portionLines), for a portion step (PORTION_RULE).
    const targets: Target[] = fails.map(([k, why]) => {
      const m = best.find((x) => mealKey(x) === k)!;
      const portions = numbersBook ? portionLines(m, hh(best), numbersOf) : [];
      // A meal only the ask named is one the plan-again may change, never one it must (fix round 4, ruling 1).
      const onlyAsk = !!askNoMeal && why.every((w) => w.startsWith("the change asked: "));
      return { date: m.date, meal: m.meal, why, ...(onlyAsk ? { optional: true } : {}), ...(portions.length ? { portions } : {}) };
    });
    if (askNoMeal) plannedAgain = true;
    // The meals sent back for an item other than the ask: a change there is that item's, never the ask's (fix round 3).
    for (const x of sent.items) if (!x.ok && x.kind !== "ask") for (const k of x.meals) if (targets.some((t) => mealKey(t) === k)) askedBy.set(k, new Set([...(askedBy.get(k) ?? []), x.kind]));
    const next = askNoMeal
      ? await plan([...targets, ...openOf(best, new Set(targets.map(mealKey)))], best, "plan", i.change, reasonOf(askNoMeal) || "the change asked was not made")
      : await plan(targets, best, "revise");
    // Two failed calls in a row end the loop, the last plan kept.
    if (!next.ok) { snap(round); if (++failedCalls >= 2) { log(`loop: revise failed (${next.code}) twice in a row, the last plan is kept`); break; } log(`loop: revise failed (${next.code}), asked again next round`); continue; }
    next.json.newToFamily.forEach((d) => { if (!isOwn(d)) namedNew.add(d); });
    const candidate = merge(best, take(next.json.meals, best));
    // A plan-again's own left_out replaces the kept one; a revise that gives none keeps it.
    const candidateLeft = next.json.leftOut?.length ? next.json.leftOut : askNoMeal ? [] : leftOut;
    if (askNoMeal) await learnContents(candidate);
    await learnNumbers(candidate);
    // A plan-again round brings the meals it changed into scope (scored as meal items from now on, once kept).
    const candidateScope = askNoMeal ? scopeOf(candidate, scope) : scope;
    const s = await score(candidate, candidateScope, candidateLeft, { base: best, kept: bestScores });
    // A round whose plan cannot be scored is dropped: the previous kept plan stays (fix round 2).
    if (!s.ok) { snap(round); log(`loop: round ${round} could not be scored (${s.code}): its plan dropped, the kept plan stays`); if (++failedCalls >= 2) { log("loop: two failed calls in a row, the last plan is kept"); break; } continue; }
    failedCalls = 0;
    // The keep rule (owner, 20 Dec; fix round 4 ruling 4 on a tie): keepCandidate.
    const was = failingCount(bestScores), now = failingCount(s.json);
    const ruleMeals = new Set(checkPlan(candidate, hh(candidate), { locked: i.locked, asked: askedNow, ...(has ? { has } : {}) }).map((p) => p.key));
    const distOf = (f: ReturnType<typeof factsOf>) => new Map([...f].map(([k, x]) => [k, x.distance]));
    const kept = keepCandidate(bestScores, s.json, { ruleMeals, ...(numbersBook ? { distance: { was: distOf(facts), now: distOf(factsOf(candidate, candidateScope)) } } : {}) });
    const better = kept.keep;
    log(`loop: round ${round} ${better ? "kept" : "not better, dropped"} (${targets.map(mealKey).join(", ")}): failing ${was}→${now}, quality ${total(bestScores).toFixed(2)}→${total(s.json).toFixed(2)}; ${kept.why}`);
    if (better) {
      next.json.newToFamily.forEach((d) => { if (!isOwn(d)) newToFamily.add(d); });
      best = candidate;
      bestScores = s.json;
      scope = candidateScope;
      leftOut = candidateLeft;
    } else {
      const lostAsk = s.json.items.find((x) => x.kind === "ask" && !x.ok);
      if (lostAsk) droppedAsk = lostAsk;
      // What the dropped round changed and the items it made fail, with the scorer's reasons, for the next round (fix round 3).
      const tries = candidate.filter((m) => { const b = best.find((x) => mealKey(x) === mealKey(m)); return !b || mealLine(b) !== mealLine(m); });
      const failedBefore = new Set(bestScores.items.filter((x) => !x.ok).map((x) => `${x.kind}|${x.id}`));
      const worse = s.json.items.filter((x) => !x.ok && !failedBefore.has(`${x.kind}|${x.id}`));
      const lost = worse.length ? worse.map((x) => `${itemName(x)}: ${reasonOf(x)}`).join(" | ")
        : `no fewer items failed (${s.json.items.filter((x) => !x.ok).map((x) => `${itemName(x)}: ${reasonOf(x)}`).join(" | ") || "none"}), and it was judged no better`;
      tried.push(`- Round ${round} changed: ${tries.map(mealLine).join(" || ") || "nothing"}. Dropped because: ${lost}`);
    }
    snap(round);
  }
  // Code's findings left on the kept plan go to the log only: the plan is the scorer's best round.
  const unfixed = [...new Set(notesOf(best).map((n) => `${n.key}: ${n.text}`))];
  for (const l of unfixed) log(`loop: code still finds after the last round: ${l}`);
  const changed = changedIn(best);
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
  // The ask failing leaves every need this message changed unmet; the 5.6 scorer's needs are checked one by one.
  const askFailed = bestScores.items.some((x) => x.kind === "ask" && !x.ok);
  const failedNeeds = new Set(bestScores.items.filter((x) => x.kind === "need" && !x.ok).map((x) => x.id));
  const unmet = allNeeds(i.household).filter((n) => !!i.changedNeeds?.has(n.id) && (askFailed || failedNeeds.has(n.id))).map((n) => ({ id: n.id, who: n.node, text: n.text }));
  for (const u of unmet) log(`loop: changed need still not met after the last round: ${u.who} "${u.text}"`);
  return { ok: true, plan: best, changed, scores: bestScores, newToFamily: newSaved, trace, unfixed, rounds: snapshots, portions, unmet, askFailed };
}

/** The keep rule (owner, 20 Dec): fewer items the scorer fails (a failing meal once, then the ask, variety, each target) wins. A tie
 *  (fix round 4, ruling 4): the candidate when it fixed one of the kept plan's failing items and added no new failing rule (a meal
 *  code finds a hard rule or slot list broken at: `ruleMeals`) or target item; else, with a target failing on both, the plan closer to
 *  it (code's distance summed over days); else the higher quality; else the kept plan. */
export function keepCandidate(was: Scores, now: Scores, o: { ruleMeals?: ReadonlySet<string>; distance?: { was: ReadonlyMap<string, number>; now: ReadonlyMap<string, number> } } = {}): { keep: boolean; why: string } {
  const a = failingCount(was), b = failingCount(now);
  if (a !== b) return { keep: b < a, why: b < a ? "fewer failing" : "more failing" };
  const fk = (x: Verdict) => `${x.kind}|${x.id}`;
  const wasF = new Set(was.items.filter((x) => !x.ok).map(fk)), nowF = now.items.filter((x) => !x.ok), nowK = new Set(nowF.map(fk));
  const fixed = [...wasF].filter((k) => !nowK.has(k));
  const added = nowF.filter((x) => !wasF.has(fk(x)) && (x.kind === "target" || (x.kind === "meal" && !!o.ruleMeals?.has(x.id))));
  if (fixed.length && !added.length) return { keep: true, why: `a tie: it fixed ${fixed.join(", ")}` };
  const both = nowF.filter((x) => x.kind === "target" && wasF.has(fk(x))).map((x) => x.id);
  if (both.length && o.distance) {
    const sum = (m: ReadonlyMap<string, number>) => both.reduce((s, k) => s + (m.get(k) ?? 0), 0);
    const dw = sum(o.distance.was), dn = sum(o.distance.now);
    if (Math.abs(dw - dn) >= 0.5) return { keep: dn < dw, why: `a tie: target distance ${Math.round(dw)}→${Math.round(dn)}` };
  }
  return { keep: total(now) > total(was), why: "a tie: by quality" };
}

/** How many items a scoring fails (score.ts failingCount): the keep rule's first measure (owner, 20 Dec). */
export const failingItems = (s: Scores): number => failingCount(s);

const fmtCount = (n: number) => String(Math.round(n * 100) / 100);
/** What changed at a meal against the plan before the request, person by person, portions included, in one line ("<name>: <dish> 1
 *  katori, was 1.5; added <dish>"; "everyone: ..." when all present changed alike; a note with no amount said as such). "" when no
 *  plate differs. */
export function whatChanged(was: PlannedMeal, now: PlannedMeal, hWas: Household, hNow: Household, numbersOf?: (dish: string) => DishNumbers | null): string {
  const say = (m: PlannedMeal) => (m.status === "cook" ? m.dishes.join(", ") || "no dishes" : m.status.replace("_", " "));
  if (was.status !== now.status || now.status !== "cook") return was.status === now.status && say(was) === say(now) ? "" : `was ${say(was)}; now ${say(now)}`;
  const present = presentAt(hNow.tree, hNow.routine.where, now.date, now.meal, hNow.routine.meals);
  const a = platesFor(was, present, hWas.tree), b = platesFor(now, present, hNow.tree);
  const count = (h: Household, m: PlannedMeal, who: string, dish: string) => {
    const person = h.tree.find((n) => n.id === who);
    return person ? servingsOf(dish, numbersOf?.(dish) ?? null, m.meal, person, person.needs ?? [], m.date) : null;
  };
  const unit = (dish: string) => { const n = numbersOf?.(dish); return n ? ` ${n.unit}` : ""; };
  const per = present.map((e) => {
    const pa = a.find((p) => p.who === e.who), pb = b.find((p) => p.who === e.who);
    const da = pa?.dishes ?? [], db = pb?.dishes ?? [];
    const parts: string[] = [];
    for (const d of db) {
      const old = da.find((x) => dishKey(x) === dishKey(d));
      const cb = count(hNow, now, e.who, d);
      if (!old) { parts.push(`added ${d}${cb !== null ? ` ${fmtCount(cb)}${unit(d)}` : ""}`); continue; }
      const ca = count(hWas, was, e.who, old);
      if (ca !== null && cb !== null && Math.abs(ca - cb) > 1e-9) parts.push(`${d} ${fmtCount(cb)}${unit(d)}, was ${fmtCount(ca)}`);
    }
    for (const d of da) if (!db.some((x) => dishKey(x) === dishKey(d))) parts.push(`dropped ${d}`);
    if ((pa?.note ?? "") !== (pb?.note ?? "")) parts.push(pb?.note ? `note "${pb.note}"${parts.length ? "" : " (a note changes no amount)"}` : "note taken off");
    return { who: e.who, text: parts.join("; ") };
  });
  const moved = per.filter((x) => x.text);
  if (!moved.length) return "";
  if (moved.length === present.length && present.length > 1 && moved.every((x) => x.text === moved[0].text)) return `everyone: ${moved[0].text}`;
  return `${moved.map((x) => `${nameOf(hNow.tree, x.who)}: ${x.text}`).join(" | ")}${moved.length < present.length ? " (nobody else's plate changed)" : ""}`;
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

