// Step 3, Score: one call judges the plan on the four criteria: each plate, each cooking session's effort against the cook's
// time, variety across the range, and every requirement. The answer is the model's; code only weighs it (the household's
// weights) to compare rounds, and lists the meals the model says fail.
import type { Ask, Asked } from "./ask";
import { householdText, mealsText } from "./context";
import { mealKey, type Household, type PlannedMeal, type Weights } from "./types";

export type PlateScore = { who: string; score: number; ok: boolean; why: string };
export type MealScore = { date: string; meal: string; plates: PlateScore[] };
export type Finding = { score: number; ok: boolean; why: string; meals: string[] };
export type RequirementScore = { id: string; met: boolean; why: string; meals: string[] };
export type Scores = { meals: MealScore[]; sessions: Finding[]; variety: Finding; requirements: RequirementScore[] };

export const SCORE_SYSTEM = `You check an Indian family's planned meals, honestly, as someone who cooks for this family would see them. Judge
four things and return JSON. Judge only from the household and the plan given (the family's own words first); never assume more.

1. meals: for each meal listed under "Plates to score", every plate on it (each group or person eating it). Is it a complete meal
   for them as this family eats it (their own words about the meal define complete: a roti and sabzi lunch can be complete without
   dal; someone skipping roti for health still has a full plate)? Do its dishes go well together on one plate (dishes nobody
   would serve together are not compatible, unless the family eats them so)? Does it keep that person's or group's needs and every
   hard requirement that holds for them that day (diet, allergy, health, a fast, a box that must travel well)? Is every dish one
   specific dish someone can cook from its name? A category of food ("Dal": which dal?, "Sabzi", "Usual sabji", "Curry", "Rice
   dish", "Salad") fails the plate; why names it and asks for a specific dish ("Moong dal", "Bhindi sabzi"). During a fast the plate is what the fast allows; accompaniments alone are no plate.
   score 0 to 10 (10: complete, goes together, keeps their needs; 0: not a meal for them), ok false when it fails, why.
2. sessions: each cooking session (a cook's visit, or whoever cooks a meal: the meals made in one go). Judge its dishes together,
   with what can cook at the same time and shared work counted once (one dough for roti and paratha, one pot of rice), against the
   time the family said that cook has. score 0 to 10 (10: fits easily; 0: cannot be done), ok, why naming what makes it too much,
   and meals: the meals it covers.
3. variety: the whole plan with the recent meals. What the family said must come back comes as often as they said: never a fault,
   and a required repeat that comes less often than said is a problem. Everything else varies: no dish or main vegetable again
   too soon, never at two meals of one day, no main food twice in a day, no dish they swapped out coming back. score 0 to 10, ok,
   why, and meals: the meals best changed.
4. requirements: every requirement given, met or not by the plan as a whole, why, and meals: where it is broken (for one not met,
   the meals best changed to meet it).

Meals are written as "YYYY-MM-DD Meal". "why" is for the planner: say exactly what is wrong and what would fix it. Notes marked as
automatic observations come from code: they are not rules and may be wrong; use them only if they hold.`;

const KEYS = { type: "array", items: { type: "string" } };
const FINDING = { type: "object", properties: { score: { type: "number" }, ok: { type: "boolean" }, why: { type: "string" }, meals: KEYS }, required: ["score", "ok", "why", "meals"] };
export const SCORE_SCHEMA = {
  type: "object",
  properties: {
    meals: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" },
      plates: { type: "array", items: { type: "object", properties: { who: { type: "string" }, score: { type: "number" }, ok: { type: "boolean" }, why: { type: "string" } },
        required: ["who", "score", "ok", "why"] } } }, required: ["date", "meal", "plates"] } },
    sessions: { type: "array", items: FINDING },
    variety: FINDING,
    requirements: { type: "array", items: { type: "object", properties: { id: { type: "string" }, met: { type: "boolean" }, why: { type: "string" }, meals: KEYS },
      required: ["id", "met", "why", "meals"] } },
  },
  required: ["meals", "sessions", "variety", "requirements"],
};

export type ScoreInput = { household: Household; plan: PlannedMeal[]; history: PlannedMeal[]; toScore: PlannedMeal[]; observations: string[] };

export function scorePrompt(i: ScoreInput): { system: string; user: string; schema: object } {
  const user = [
    "Household:", householdText(i.household), "",
    "The plan:", mealsText(i.plan), "",
    "Recent meals (history):", mealsText(i.history), "",
    "Plates to score:", i.toScore.length ? i.toScore.map(mealKey).join("\n") : "(none: their scores are known)", "",
    ...(i.observations.length ? ["Automatic observations (from code, not rules, may be wrong):", ...i.observations.map((o) => `- ${o}`), ""] : []),
  ].join("\n");
  return { system: SCORE_SYSTEM, user, schema: SCORE_SCHEMA };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(10, v)) : 0);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const keys = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const finding = (f: Partial<Finding> | undefined): Finding => ({ score: num(f?.score), ok: f?.ok === true, why: str(f?.why), meals: keys(f?.meals) });

/** A way of scoring a plan: the LLM's (below) or the decision model's (decide.ts). */
export type Scorer = (i: ScoreInput) => Promise<Asked<Scores>>;

/** The LLM scorer: one call for the four criteria. */
export const llmScorer = (ask: Ask): Scorer => (i) => scoreStep(ask, i);

export async function scoreStep(ask: Ask, i: ScoreInput): Promise<Asked<Scores>> {
  const r = await ask<Partial<Scores>>("score", scorePrompt(i));
  if (!r.ok) return r;
  const j = r.json;
  return { ok: true, json: {
    meals: (Array.isArray(j.meals) ? j.meals : []).map((m) => ({ date: str(m?.date), meal: str(m?.meal),
      plates: (Array.isArray(m?.plates) ? m.plates : []).map((p) => ({ who: str(p?.who), score: num(p?.score), ok: p?.ok === true, why: str(p?.why) })) })),
    sessions: (Array.isArray(j.sessions) ? j.sessions : []).map(finding),
    variety: finding(j.variety),
    requirements: (Array.isArray(j.requirements) ? j.requirements : []).map((x) => ({ id: str(x?.id), met: x?.met === true, why: str(x?.why), meals: keys(x?.meals) })),
  } };
}

const mean = (xs: number[], empty = 1) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : empty);

/** The model's scores weighed by the household's weights, 0 to 1: how rounds are compared. */
export function total(s: Scores, w: Weights): number {
  const plates = mean(s.meals.flatMap((m) => m.plates.map((p) => p.score / 10)));
  const effort = mean(s.sessions.map((x) => x.score / 10));
  const variety = s.variety.score / 10;
  const reqs = mean(s.requirements.map((r) => (r.met ? 1 : 0)));
  const sum = w.plates + w.effort + w.variety + w.requirements || 1;
  return (w.plates * plates + w.effort * effort + w.variety * variety + w.requirements * reqs) / sum;
}

/** Every meal the model says fails, with its reasons, by meal key. */
export function failing(s: Scores): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (key: string, why: string) => { if (why) out.set(key, [...(out.get(key) ?? []), why]); };
  for (const m of s.meals) for (const p of m.plates.filter((x) => !x.ok)) add(mealKey(m), `${p.who}: ${p.why}`);
  for (const f of [...s.sessions, s.variety].filter((x) => !x.ok)) for (const k of f.meals) add(k, f.why);
  for (const r of s.requirements.filter((x) => !x.met)) for (const k of r.meals) add(k, r.why);
  return out;
}

/** Does anything fail at all (a failure the model tied to no meal included). */
export const anyFails = (s: Scores): boolean =>
  s.meals.some((m) => m.plates.some((p) => !p.ok)) || s.sessions.some((x) => !x.ok) || !s.variety.ok || s.requirements.some((r) => !r.met);
