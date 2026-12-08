// Plan, score, revise: the asked meals are planned, the whole range is scored, and the meals the scorer says fail go back to the
// planner with its own reasons. Only the asked meals may change, and any meal a need the scorer says is not met names, when the
// need is new or changed in this message (or the plan is new); an older unmet need, a repeat or an effort finding on another
// meal never rewrites it. When variety fails and the scorer names no meal at all, code names the asked meals
// that bring a dish back (findings.ts repeatedMeals). A round is kept only when the household-weighted score is higher; a
// round that is not better is dropped and the next one tries the failing meals not tried yet (also those the dropped round's
// scoring found). The loop stops when nothing is left to try or after the last round. Plates of a meal that did not change keep
// their score. Scoring is the scorer handed in (score.ts llmScorer, or decide.ts decisionScorer).
import type { Ask } from "./ask";
import { mealLine } from "./context";
import { planStep, type Target } from "./plan";
import { repeatedMeals, varietyFindings } from "./findings";
import { failing, scoresLog, total, type MealScore, type Scorer, type Scores } from "./score";
import { mealKey, type Household, type PlannedMeal, type TreeNode } from "./types";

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
};
export type LoopResult = { ok: true; plan: PlannedMeal[]; changed: PlannedMeal[]; scores: Scores; newToFamily: string[]; trace: string[] }
  | { ok: false; code: string; message: string; trace: string[] };

const merge = (range: PlannedMeal[], planned: PlannedMeal[]): PlannedMeal[] => {
  const byKey = new Map(planned.map((m) => [mealKey(m), m]));
  const out = range.map((m) => byKey.get(mealKey(m)) ?? m);
  for (const m of planned) if (!range.some((r) => mealKey(r) === mealKey(m))) out.push(m);
  return out.sort((a, b) => a.date.localeCompare(b.date));
};

/** A meal's asks in one line for the plan and the check: one as it is; several in order, the later holding where they clash. */
export const asksText = (asks: readonly string[]): string =>
  asks.length === 1 ? asks[0] : `${asks.map((a) => `"${a}"`).join(", then ")} (all of these, in the order asked; where two clash, the later one holds)`;

/** The nodes a family's wish for one meal names: by id or name, as whole words (plumbing, no meaning). */
const namedIn = (want: string, tree: readonly TreeNode[]): Set<string> => {
  const text = ` ${want.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const has = (w: string) => { const k = w.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); return !!k && text.includes(` ${k} `); };
  return new Set(tree.filter((n) => n.kind !== "household" && (has(n.id) || has(n.name))).map((n) => n.id));
};

/** A touched meal planned again keeps the plates of the people the family's wish does not name (owner, 8 Dec: "curd rice for
 *  Aarav for dinner" also put a soup on Viru's plate): when the wish names someone, every other plate the meal had stays as it
 *  was, and the meal's dishes are those on its plates. A plate is the named one's when it is theirs, a group's they are in, or
 *  a member's of a group named. A wish naming nobody, or a meal not cooked before or after, is kept as planned. */
export function keepUnasked(now: PlannedMeal, next: PlannedMeal, want: string, tree: readonly TreeNode[]): PlannedMeal {
  if (now.status !== "cook" || next.status !== "cook" || !now.plates.length) return next;
  const named = namedIn(want, tree);
  if (!named.size) return next;
  const parentOf = new Map(tree.map((n) => [n.id, n.parent ?? null]));
  const line = (id: string): string[] => { const out: string[] = []; for (let x: string | null = id; x && !out.includes(x); x = parentOf.get(x) ?? null) out.push(x); return out; };
  const touched = (who: string) => line(who).some((x) => named.has(x)) || [...named].some((n) => line(n).includes(who));
  const plates = next.plates.map((p) => (touched(p.who) ? p : now.plates.find((q) => q.who === p.who) ?? p));
  const dishes = [...new Set([...next.dishes, ...now.dishes])].filter((d) => plates.some((p) => p.dishes.includes(d)));
  return { ...next, dishes, plates };
}

export async function planLoop(ask: Ask, scoreWith: Scorer, i: LoopInput, log: (l: string) => void = () => {}): Promise<LoopResult> {
  const trace: string[] = [];
  const plateCache = new Map<string, MealScore>();
  const newToFamily = new Set<string>();
  const asked = new Set(i.targets.map(mealKey).filter((k) => !i.locked.has(k)));
  const findings = (current: PlannedMeal[]) => varietyFindings([...i.history, ...current]);
  /** What the family asked for at each meal: every scoring judges those meals by it. */
  // Every ask on a meal holds, this message's last (owner 8 Dec: "no spinach for Viru" must not undo "Thursday, something with paneer").
  const allAsks: Record<string, string[]> = Object.fromEntries(Object.entries(i.asked ?? {}).map(([k, v]) => [k, [...v]]));
  for (const t of i.targets) if (t.want) {
    const k = mealKey(t), had = (allAsks[k] ?? []).filter((x) => x.trim().toLowerCase() !== t.want!.trim().toLowerCase());
    allAsks[k] = [...had, t.want];
  }
  const wants: Record<string, string> = Object.fromEntries(Object.entries(allAsks).filter(([, v]) => v.length).map(([k, v]) => [k, asksText(v)]));
  /** The asks a scoring checks: only at meals this run plans or changed; a meal left as it was is not judged again. */
  const startLine = new Map(i.range.map((m) => [mealKey(m), mealLine(m)]));
  const wantsAt = (current: PlannedMeal[]) => Object.fromEntries(Object.entries(wants).filter(([k]) =>
    asked.has(k) || current.some((m) => mealKey(m) === k && startLine.get(k) !== mealLine(m))));

  const plan = async (targets: Target[], current: PlannedMeal[], purpose: "plan" | "revise") => {
    trace.push(purpose);
    const keys = new Set(targets.map(mealKey));
    // Each meal is planned again from what it is now: only what is wanted or failed changes.
    const withNow = targets.map((t) => ({ ...t, want: wants[mealKey(t)] ?? t.want, now: current.find((m) => mealKey(m) === mealKey(t)) ?? null }));
    return planStep(ask, { household: i.household, today: i.today, targets: withNow, fixed: current.filter((m) => !keys.has(mealKey(m))), history: i.history,
      dishNotes: i.dishNotes, newDishesPerWeek: i.newDishesPerWeek, findings: findings(current) }, purpose, log);
  };
  const score = async (current: PlannedMeal[], wanted: Target[]) => {
    trace.push("score");
    const toScore = current.filter((m) => m.status === "cook" && !plateCache.has(mealLine(m)));
    const missing = wanted.filter((t) => !current.some((m) => mealKey(m) === mealKey(t)));
    const unused = current.flatMap((m) => m.status !== "cook" || !m.plates.length ? [] : m.dishes.filter((d) => !m.plates.some((p) => p.dishes.includes(d))).map((d) => `${mealKey(m)}: ${d} is cooked but on nobody's plate.`));
    const observed = [...missing.map((t) => `${mealKey(t)} was asked for but has no plan.`), ...unused, ...findings(current)];
    const r = await scoreWith({ household: i.household, plan: current, history: i.history, toScore, changeable: [...asked], findings: observed, wants: wantsAt(current) });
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
    // A wish about one meal changes only what it asks: the plates of people it does not name stay as they were.
    const kept = first.json.meals.map((m) => {
      const t = i.targets.find((x) => mealKey(x) === mealKey(m));
      const now = i.range.find((x) => mealKey(x) === mealKey(m));
      return t?.want && now ? keepUnasked(now, m, t.want, i.household.tree) : m;
    });
    best = merge(i.range, kept);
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
    if (s.variety.ok || s.variety.meals.length) return out;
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
