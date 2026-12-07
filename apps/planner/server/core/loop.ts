// Plan, score, revise: the asked meals are planned, the whole range is scored, and the meals the scorer says fail go back to the
// planner with its own reasons. Only the asked meals may change, and any meal a need the scorer says is not met names, when the
// need is new or changed in this message (or the plan is new); an older unmet need, a repeat or an effort finding on another
// meal never rewrites it. When variety fails and the scorer names no meal (or fewer than code counts), code names the asked meals
// that bring a dish back (findings.ts repeatedMeals). A round is kept only when the household-weighted score is higher; a
// round that is not better is dropped and the next one tries the failing meals not tried yet (also those the dropped round's
// scoring found). The loop stops when nothing is left to try or after the last round. Plates of a meal that did not change keep
// their score. Scoring is the scorer handed in (score.ts llmScorer, or decide.ts decisionScorer).
import type { Ask } from "./ask";
import { mealLine } from "./context";
import { planStep, type Target } from "./plan";
import { repeatedMeals, varietyFindings } from "./findings";
import { failing, scoresLog, total, type MealScore, type Scorer, type Scores } from "./score";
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
  /** The needs this message saved, changed or removed: only these may rewrite a meal not asked for. `null` is a new plan,
   *  where every unmet need may revise. */
  changedNeeds: ReadonlySet<string> | null;
};
export type LoopResult = { ok: true; plan: PlannedMeal[]; changed: PlannedMeal[]; scores: Scores; newToFamily: string[]; trace: string[] }
  | { ok: false; code: string; message: string; trace: string[] };

const merge = (range: PlannedMeal[], planned: PlannedMeal[]): PlannedMeal[] => {
  const byKey = new Map(planned.map((m) => [mealKey(m), m]));
  const out = range.map((m) => byKey.get(mealKey(m)) ?? m);
  for (const m of planned) if (!range.some((r) => mealKey(r) === mealKey(m))) out.push(m);
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

export async function planLoop(ask: Ask, scoreWith: Scorer, i: LoopInput, log: (l: string) => void = () => {}): Promise<LoopResult> {
  const trace: string[] = [];
  const plateCache = new Map<string, MealScore>();
  const newToFamily = new Set<string>();
  const asked = new Set(i.targets.map(mealKey).filter((k) => !i.locked.has(k)));
  const findings = (current: PlannedMeal[]) => varietyFindings([...i.history, ...current]);
  /** What the family asked for at each meal: every scoring judges those meals by it. */
  const wants = Object.fromEntries(i.targets.filter((t) => t.want).map((t) => [mealKey(t), t.want!]));

  const plan = async (targets: Target[], current: PlannedMeal[], purpose: "plan" | "revise") => {
    trace.push(purpose);
    const keys = new Set(targets.map(mealKey));
    // Each meal is planned again from what it is now: only what is wanted or failed changes.
    const withNow = targets.map((t) => ({ ...t, now: current.find((m) => mealKey(m) === mealKey(t)) ?? null }));
    return planStep(ask, { household: i.household, today: i.today, targets: withNow, fixed: current.filter((m) => !keys.has(mealKey(m))), history: i.history,
      dishNotes: i.dishNotes, newDishesPerWeek: i.newDishesPerWeek, findings: findings(current) }, purpose, log);
  };
  const score = async (current: PlannedMeal[], wanted: Target[]) => {
    trace.push("score");
    const toScore = current.filter((m) => m.status === "cook" && !plateCache.has(mealLine(m)));
    const missing = wanted.filter((t) => !current.some((m) => mealKey(m) === mealKey(t)));
    const unused = current.flatMap((m) => m.status !== "cook" || !m.plates.length ? [] : m.dishes.filter((d) => !m.plates.some((p) => p.dishes.includes(d))).map((d) => `${mealKey(m)}: ${d} is cooked but on nobody's plate.`));
    const observed = [...missing.map((t) => `${mealKey(t)} was asked for but has no plan.`), ...unused, ...findings(current)];
    const r = await scoreWith({ household: i.household, plan: current, history: i.history, toScore, changeable: [...asked], findings: observed, wants });
    if (!r.ok) return r;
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
    first.json.newToFamily.forEach((d) => newToFamily.add(d));
    best = merge(i.range, first.json.meals);
  }
  const scored = await score(best, i.targets);
  if (!scored.ok) return { ok: false, code: scored.code, message: scored.message, trace };
  let bestScores = scored.json;

  /** The cooked meals a scoring says fail that may change: asked, or named by a need not met; never locked, never tried and
   *  dropped, never a meal the family eats out or orders in. */
  const tried = new Set<string>();
  const mayChange = (k: string) => !i.locked.has(k) && !tried.has(k) && best.some((m) => mealKey(m) === k && m.status === "cook");
  const revisable = (s: Scores): [string, string[]][] => {
    const out = [...failing(s)].filter(([k]) => mayChange(k)
      && (asked.has(k) || s.needs.some((r) => !r.met && r.meals.includes(k) && (i.changedNeeds === null || i.changedNeeds.has(r.id)))));
    if (s.variety.ok) return out;
    // Variety fails but the scorer named no meal, or fewer than code counts: code names the asked meals that bring a dish back,
    // most repeated first (repeats the family asked for and staples aside), so the revise round changes them.
    const named = s.variety.meals.filter((k) => out.some(([x]) => x === k)).length;
    const ours = repeatedMeals(i.household, i.history, best).filter((t) => asked.has(t.key) && mayChange(t.key));
    if (named >= ours.length) return out;
    const byKey = new Map(out);
    for (const t of ours) {
      const why = byKey.get(t.key) ?? [];
      byKey.set(t.key, [...why, ...(s.variety.why && !why.includes(s.variety.why) ? [s.variety.why] : []), t.why]);
    }
    return [...byKey];
  };
  let dropped: Scores | null = null;

  for (let round = 1; round <= MAX_REVISE_ROUNDS; round++) {
    const fails = new Map(revisable(bestScores));
    // A dropped round's scoring may see failures on meals it did not change that the kept scoring missed: they are tried too.
    if (dropped) for (const [k, why] of revisable(dropped)) if (!fails.has(k)) fails.set(k, why);
    if (!fails.size) break;
    const targets: Target[] = [...fails].map(([k, why]) => { const m = best.find((x) => mealKey(x) === k)!; return { date: m.date, meal: m.meal, why }; });
    const next = await plan(targets, best, "revise");
    if (!next.ok) { log(`loop: revise failed (${next.code}), the last plan is kept`); break; }
    const candidate = merge(best, next.json.meals);
    const s = await score(candidate, targets);
    if (!s.ok) { log(`loop: score failed (${s.code}), the last plan is kept`); break; }
    const better = total(s.json, i.household.weights) > total(bestScores, i.household.weights);
    log(`loop: round ${round} ${better ? "kept" : "not better, dropped"} (${targets.map(mealKey).join(", ")})`);
    if (!better) { targets.forEach((t) => tried.add(mealKey(t))); dropped = s.json; continue; }
    next.json.newToFamily.forEach((d) => newToFamily.add(d));
    best = candidate;
    bestScores = s.json;
    dropped = null;
    tried.clear();
  }
  const before = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
  const changed = best.filter((m) => before.get(mealKey(m)) !== mealLine(m));
  return { ok: true, plan: best, changed, scores: bestScores, newToFamily: [...newToFamily], trace };
}
