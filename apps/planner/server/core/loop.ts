// Plan, score, revise: the asked meals are planned, the whole range is scored, and the meals the scorer says fail go back to the
// planner with its own reasons. A round is kept only when the household-weighted score is higher; the loop stops when nothing
// fails, nothing can be changed, or a round is no better. Plates of a meal that did not change keep their score.
import type { Ask } from "./ask";
import { mealLine } from "./context";
import { planStep, type Target } from "./plan";
import { failing, scoresLog, scoreStep, total, type MealScore, type Scores } from "./score";
import { mealKey, type Household, type PlannedMeal } from "./types";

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
};
export type LoopResult = { ok: true; plan: PlannedMeal[]; changed: PlannedMeal[]; scores: Scores; newToFamily: string[]; trace: string[] }
  | { ok: false; code: string; message: string; trace: string[] };

const merge = (range: PlannedMeal[], planned: PlannedMeal[]): PlannedMeal[] => {
  const byKey = new Map(planned.map((m) => [mealKey(m), m]));
  const out = range.map((m) => byKey.get(mealKey(m)) ?? m);
  for (const m of planned) if (!range.some((r) => mealKey(r) === mealKey(m))) out.push(m);
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

export async function planLoop(ask: Ask, i: LoopInput, log: (l: string) => void = () => {}): Promise<LoopResult> {
  const trace: string[] = [];
  const plateCache = new Map<string, MealScore>();
  const newToFamily = new Set<string>();

  const plan = async (targets: Target[], current: PlannedMeal[], purpose: "plan" | "revise") => {
    trace.push(purpose);
    const keys = new Set(targets.map(mealKey));
    return planStep(ask, { household: i.household, today: i.today, targets, fixed: current.filter((m) => !keys.has(mealKey(m))), history: i.history,
      dishNotes: i.dishNotes, newDishesPerWeek: i.newDishesPerWeek }, purpose, log);
  };
  const score = async (current: PlannedMeal[], asked: Target[]) => {
    trace.push("score");
    const toScore = current.filter((m) => m.status === "cook" && !plateCache.has(mealLine(m)));
    const missing = asked.filter((t) => !current.some((m) => mealKey(m) === mealKey(t)));
    const unused = current.flatMap((m) => m.status !== "cook" || !m.plates.length ? [] : m.dishes.filter((d) => !m.plates.some((p) => p.dishes.includes(d))).map((d) => `${mealKey(m)}: ${d} is cooked but on nobody's plate.`));
    const observations = [...missing.map((t) => `${mealKey(t)} was asked for but has no plan.`), ...unused];
    const r = await scoreStep(ask, { household: i.household, plan: current, history: i.history, toScore, observations });
    if (!r.ok) return r;
    for (const m of r.json.meals) { const meal = current.find((x) => mealKey(x) === mealKey(m)); if (meal) plateCache.set(mealLine(meal), m); }
    const meals = current.flatMap((m) => plateCache.get(mealLine(m)) ?? []);
    const scores = { ...r.json, meals };
    log(`scores (total ${total(scores, i.household.weights).toFixed(2)}):\n${scoresLog(scores, i.household.tree)}`);
    return { ok: true as const, json: scores };
  };

  // No meal asked (a new rule or stay): the plan as it is is checked, and only what now fails is planned again.
  let best = i.range;
  if (i.targets.length) {
    const first = await plan(i.targets, i.range, "plan");
    if (!first.ok) return { ok: false, code: first.code, message: first.message, trace };
    // A plan step that planned none of its meals is a failed step: nothing is scored, saved or said as planned.
    if (!first.json.meals.length) return { ok: false, code: "empty_plan", message: "the planner planned none of the meals asked", trace };
    first.json.newToFamily.forEach((d) => newToFamily.add(d));
    best = merge(i.range, first.json.meals);
  }
  const scored = await score(best, i.targets);
  if (!scored.ok) return { ok: false, code: scored.code, message: scored.message, trace };
  let bestScores = scored.json;

  for (let round = 0; round < MAX_REVISE_ROUNDS; round++) {
    const fails = [...failing(bestScores)].filter(([k]) => !i.locked.has(k) && best.some((m) => mealKey(m) === k));
    if (!fails.length) break;
    const targets: Target[] = fails.map(([k, why]) => { const m = best.find((x) => mealKey(x) === k)!; return { date: m.date, meal: m.meal, why }; });
    const next = await plan(targets, best, "revise");
    if (!next.ok) { log(`loop: revise failed (${next.code}), the last plan is kept`); break; }
    const candidate = merge(best, next.json.meals);
    const s = await score(candidate, targets);
    if (!s.ok) { log(`loop: score failed (${s.code}), the last plan is kept`); break; }
    const better = total(s.json, i.household.weights) > total(bestScores, i.household.weights);
    log(`loop: round ${round + 1} ${better ? "kept" : "not better, stopped"}`);
    if (!better) break;
    next.json.newToFamily.forEach((d) => newToFamily.add(d));
    best = candidate;
    bestScores = s.json;
  }
  const before = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
  const changed = best.filter((m) => before.get(mealKey(m)) !== mealLine(m));
  return { ok: true, plan: best, changed, scores: bestScores, newToFamily: [...newToFamily], trace };
}
