// One meal's score (design 07): the gates first, then Household, each eater's Person, Variety and Ease (each 0 to 10) as the
// weighted mean of the factors the household's profile counts, People the lowest Person, and the overall as the weighted mean
// of the four. A busy meal shifts weight from People to Ease and relaxes likes and shoulds, never a gate. Pure.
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

/** The weighted mean of the measures that say something; none: NOTHING_AGAINST. */
function weigh(factors: Partial<Record<FactorId, number>>, measure: (id: FactorId) => Measure, share: (id: FactorId) => number = () => 1): Weighed {
  let total = 0, weight = 0;
  const reasons: string[] = [];
  for (const [id, w] of Object.entries(factors) as [FactorId, number][]) {
    const x = measure(id);
    if (!x) continue;
    const ww = w * share(id);
    total += ww * x.value; weight += ww;
    reasons.push(`${id} ${x.value}: ${x.reason}`);
  }
  return { value: weight ? round(total / weight) : NOTHING_AGAINST, reasons };
}
const mealMeasure = (m: MealView, p: ScoreProfile) => (id: FactorId): Measure => { const f = FACTORS[id]; return isPersonFactor(f) ? null : f.meal(m, p); };
const personMeasure = (m: MealView, e: EaterView, p: ScoreProfile) => (id: FactorId): Measure => { const f = FACTORS[id]; return isPersonFactor(f) ? f.person(m, e, p) : null; };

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
  const valid = gates.every((g) => g.ok);
  const weights = mealWeights(p, m);
  const scores = { household: household.value, people, variety: variety.value, ease: ease.value };
  const overall = valid ? round(PARTS.reduce((n, k) => n + weights[k] * scores[k], 0) / 100) : 0;
  const reasons = [...gates.filter((g) => !g.ok).map((g) => `gate ${g.gate}: ${g.reason}`),
    ...household.reasons.map((r) => `household ${r}`), ...persons.flatMap((x) => x.reasons.map((r) => `person ${x.name} ${r}`)),
    ...variety.reasons.map((r) => `variety ${r}`), ...ease.reasons.map((r) => `ease ${r}`), ...(m.window.busy ? [`busy: ${m.window.reason}`] : [])];
  return { date: m.date, slot: m.slot, gates, valid, scores: { ...scores, person: Object.fromEntries(persons.map((x) => [x.name, x.value])) }, weights, overall, reasons };
}

/** The plan's score: the mean of its meals' overall scores (an invalid meal counts 0). */
export const planMean = (scores: MealScore[]): number => (scores.length ? round(scores.reduce((n, s) => n + s.overall, 0) / scores.length) : 0);
