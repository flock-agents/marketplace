// One meal's score (design 07): the gates first, then Household, each eater's Person, Variety and Ease (each 0 to 10) combined
// from the factors the household's profile counts, People the lowest Person, and the overall the weighted mean of the four. A busy
// meal shifts weight from People to Ease and relaxes likes and shoulds, never a gate.
//
// The combine of a score's factors (owner, round 16: "a badly low factor drags the score; unrelated highs never average it
// away"): a weighted power mean with exponent POWER = -2, M = (sum w * x^-2 / sum w)^(-1/2). Chosen over a soft-min because it keeps the household's
// weights meaning what they say (a factor weighted twice counts twice), is 10 when every factor is 10, and falls toward the
// lowest factor in proportion to how low it is: 3 and 10 at equal weight make 4.1 (the plain mean said 6.5). A factor below 1 is
// read at FLOOR (1), so one zero drags hard but never alone erases the rest (no hard limits: only the hard gates zero a meal).
// The Ease bar (ease_cutoff) is no gate: a meal below it is sent to repair and, kept, said or asked (never rejected). Pure.
import { FACTORS, isPersonFactor, type FactorId } from "./factors";
import { criticalGate, easeGate, fullPlateGate, realDishGate } from "./gates";
import type { ScoreProfile } from "./profile";
import { PARTS, type EaterView, type MealScore, type MealView, type Measure, type PartName, type ScoreName } from "./types";

/** A score with nothing to weigh: nothing counts against it. */
const NOTHING_AGAINST = 10;
/** On a busy meal: weight moved from People and Variety to Ease, and likes and shoulds counted at this share. */
export const BUSY_SHIFT: Record<PartName, number> = { household: 0, people: -10, variety: -5, ease: 15 };
export const RELAXED = ["likes", "shoulds"] as const;
const RELAX_SHARE = 0.5;
/** Variety's weight at a meal by its variety place. */
const PLACE_WEIGHT = { low: 0.5, medium: 1, high: 1.5 } as const;

const round = (x: number) => Math.round(x * 10) / 10;
type Weighed = { value: number; reasons: string[] };

/** The combine's exponent and the least value a factor is read at. */
export const POWER = -2, FLOOR = 1;
/** The weighted power mean of values (0 to 10) with their weights; none: NOTHING_AGAINST. */
export function combine(xs: { w: number; x: number }[]): number {
  const weight = xs.reduce((n, v) => n + v.w, 0);
  if (!weight) return NOTHING_AGAINST;
  const m = xs.reduce((n, v) => n + v.w * Math.max(FLOOR, v.x) ** POWER, 0) / weight;
  return round(Math.min(10, m ** (1 / POWER)));
}
/** The measures that say something, combined; none: NOTHING_AGAINST. */
function weigh(factors: Partial<Record<FactorId, number>>, measure: (id: FactorId) => Measure, share: (id: FactorId) => number = () => 1): Weighed {
  const xs: { w: number; x: number }[] = [];
  const reasons: string[] = [];
  for (const [id, w] of Object.entries(factors) as [FactorId, number][]) {
    const x = measure(id);
    if (!x) continue;
    xs.push({ w: w * share(id), x: x.value });
    reasons.push(`${id} ${x.value}: ${x.reason}`);
  }
  return { value: combine(xs), reasons };
}
/** The gates that zero a meal: a hard food rule, a plate that is no meal, a dish type, each by the model's answer where it gave one
 *  (gates.ts). The Ease bar only sends it to repair. */
export const isHardGate = (g: { gate: string }): boolean => g.gate !== "ease_cutoff";
// A factor the model answered (score/sections.ts) is its answer; else its formula (the fallback).
const mealMeasure = (m: MealView, p: ScoreProfile) => (id: FactorId): Measure => { const f = FACTORS[id]; return isPersonFactor(f) ? null : m.judged?.meal[id] ?? f.meal(m, p); };
const personMeasure = (m: MealView, e: EaterView, p: ScoreProfile) => (id: FactorId): Measure => { const f = FACTORS[id]; return isPersonFactor(f) ? m.judged?.person[e.name]?.[id] ?? f.person(m, e, p) : null; };

function scoreOf(s: Exclude<ScoreName, "person">, m: MealView, p: ScoreProfile): Weighed {
  return weigh(p.factors[s], mealMeasure(m, p));
}
function personOf(m: MealView, e: EaterView, p: ScoreProfile): Weighed {
  const relaxed = (id: FactorId) => (m.window.busy && (RELAXED as readonly string[]).includes(id) ? RELAX_SHARE : 1);
  return weigh(p.factors.person, personMeasure(m, e, p), relaxed);
}

/** The meal's weights: the profile's, a busy meal's shift, Variety scaled by the meal's variety place; percent of their sum. */
export function mealWeights(p: ScoreProfile, m: Pick<MealView, "meal" | "window">): Record<PartName, number> {
  const raw = Object.fromEntries(PARTS.map((k) => [k, Math.max(1, p.weights[k] + (m.window.busy ? BUSY_SHIFT[k] : 0))
    * (k === "variety" ? PLACE_WEIGHT[p.variety_place[m.meal]] : 1)])) as Record<PartName, number>;
  const sum = PARTS.reduce((n, k) => n + raw[k], 0);
  return Object.fromEntries(PARTS.map((k) => [k, round((100 * raw[k]) / sum)])) as Record<PartName, number>;
}

export function scoreMeal(m: MealView, p: ScoreProfile): MealScore {
  const household = scoreOf("household", m, p), variety = scoreOf("variety", m, p), ease = scoreOf("ease", m, p);
  const persons = m.eaters.map((e) => ({ name: e.name, ...personOf(m, e, p) }));
  // Someone who adjusts counts half (their score halfway to 10): the others come first.
  const flex = (n: string) => (p.flexible ?? []).some((x) => x.toLowerCase() === n.toLowerCase());
  const people = persons.length ? Math.min(...persons.map((x) => (flex(x.name) ? (x.value + 10) / 2 : x.value))) : NOTHING_AGAINST;
  const gates = [criticalGate(m), fullPlateGate(m, p.plates), easeGate(ease.value, p.ease_cutoff), realDishGate(m)];
  const valid = gates.every((g) => g.ok || !isHardGate(g));
  const weights = mealWeights(p, m);
  const scores = { household: household.value, people, variety: variety.value, ease: ease.value };
  // Across the four parts the household's weights trade one against another (a plain weighted mean); a part below its bar
  // (a person's, the Ease bar) is sent to repair on its own, never averaged away.
  const overall = valid ? round(PARTS.reduce((n, k) => n + weights[k] * scores[k], 0) / 100) : 0;
  const reasons = [...gates.filter((g) => !g.ok).map((g) => `gate ${g.gate}: ${g.reason}`),
    ...household.reasons.map((r) => `household ${r}`), ...persons.flatMap((x) => x.reasons.map((r) => `person ${x.name} ${r}`)),
    ...variety.reasons.map((r) => `variety ${r}`), ...ease.reasons.map((r) => `ease ${r}`), ...(m.window.busy ? [`busy: ${m.window.reason}`] : [])];
  const sameDay = [...new Set([...(m.dishRepeats ?? []).filter((r) => r.days === 0).map((r) => r.name), ...(m.foodToday ?? [])])];
  const noticed = m.judged?.noticed;
  return { date: m.date, slot: m.slot, gates, valid, scores: { ...scores, person: Object.fromEntries(persons.map((x) => [x.name, x.value])) }, weights, overall, reasons,
    ...(sameDay.length ? { sameDay } : {}), ...(noticed ? { noticed: noticed === "unknown" ? "unknown" as const : { value: noticed.value, why: noticed.reason.replace(/^judged: /, "") } } : {}),
    ...(m.judged?.incompatible?.length ? { incompatible: m.judged.incompatible } : {}), ...(m.judged?.breaks?.length ? { breaks: m.judged.breaks } : {}) };
}

/** The plan's score: the mean of its meals' overall scores (an invalid meal counts 0). */
export const planMean = (scores: MealScore[]): number => (scores.length ? round(scores.reduce((n, s) => n + s.overall, 0) / scores.length) : 0);
