// The decision scorer: the same four criteria as the LLM scorer, asked of the decision model (one pass, a level and its
// probabilities per question, no text): one score question per plate, cooking session, meal's variety and requirement, the whole
// plan's variety, and one yes-or-no question per dish ("a specific dish someone can cook?"). It gives no reasons, so one small
// LLM call writes them, only for what failed, with the meals to change; that call never scores. Scores come back in the LLM
// scorer's shape, so the loop is the same.
import type { Decide, DecisionAnswer, DecisionQuestion } from "../model";
import type { Ask } from "./ask";
import { householdText, mealsText, nameOf } from "./context";
import type { Finding, MealScore, RequirementScore, Scorer, ScoreInput, Scores } from "./score";
import { mealKey, type PlannedMeal } from "./types";

/** The levels, lowest first (0 to 4). */
export const PLATE_LEVELS = ["not a meal for them, or breaks one of their needs or hard rules", "incomplete, or its dishes do not go together",
  "acceptable but weak", "good", "fits them well: complete, goes together, meets their needs"];
export const SESSION_LEVELS = ["cannot be done in the time that cook has", "too much work for that time", "tight", "fits", "fits easily"];
export const VARIETY_LEVELS = ["repeats a dish or main food from the same day or the day before, or brings back a dish they swapped out",
  "repeats something too soon", "a little repetitive", "varied", "varied, with the repeats they asked for"];
export const PLAN_VARIETY_LEVELS = ["the same dishes again and again", "repetitive", "some repetition", "varied", "varied, with the repeats they asked for"];
export const REQUIREMENT_LEVELS = ["broken at several meals", "broken at one meal", "mostly kept", "kept", "kept fully"];
/** At or above this level (of 0 to 4) an item passes; below it, it goes back to the planner. */
export const PASS_LEVEL = 2.5;
/** Below this chance of "yes" a dish is taken as not a specific dish. */
export const DISH_YES = 0.5;

const TOP = 4;
const tenths = (level: number) => (level / TOP) * 10;

export const REASONS_SYSTEM = `A family's meal plan was checked, and the items listed failed. For each item, say in a few plain words what is wrong and
what would fix it, for the planner who will change those meals, and list the meals to change (as "YYYY-MM-DD Meal"). Do not score
anything and do not judge items not listed. Return JSON.`;
export const REASONS_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  key: { type: "string" }, why: { type: "string" }, meals: { type: "array", items: { type: "string" } } }, required: ["key", "why", "meals"] } } }, required: ["items"] };

type Item = { key: string; text: string; meals: string[] };

/** The cooking sessions of a plan: the meals one cook makes on one date. */
function sessionsOf(plan: PlannedMeal[]): { key: string; date: string; cook: string; meals: PlannedMeal[] }[] {
  const out = new Map<string, { key: string; date: string; cook: string; meals: PlannedMeal[] }>();
  for (const m of plan.filter((x) => x.status === "cook")) {
    const cook = m.cook || "whoever cooks";
    const key = `session|${m.date}|${cook}`;
    out.set(key, { key, date: m.date, cook, meals: [...(out.get(key)?.meals ?? []), m] });
  }
  return [...out.values()];
}

/** The questions for a plan, by name. */
export function decisionQuestions(i: ScoreInput): Record<string, DecisionQuestion> {
  const q: Record<string, DecisionQuestion> = {};
  const tree = i.household.tree;
  for (const m of i.toScore) for (const p of m.plates) {
    q[`plate|${mealKey(m)}|${p.who}`] = { type: "score", criteria: PLATE_LEVELS,
      instructions: `The plate of ${nameOf(tree, p.who)} at ${mealKey(m)}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ")}. How well does it fit them that day?` };
  }
  for (const dish of [...new Set(i.toScore.flatMap((m) => m.dishes))]) {
    q[`dish|${dish}`] = { type: "noul", instructions: `Is "${dish}" one specific dish someone can cook from its name (not a category like "Dal" or "Sabzi")?` };
  }
  for (const s of sessionsOf(i.plan)) {
    q[s.key] = { type: "score", criteria: SESSION_LEVELS,
      instructions: `${s.cook} cooks on ${s.date}: ${s.meals.map((m) => `${m.meal}: ${m.dishes.join(", ")}`).join("; ")}. Can that cook do it in the time the family said?` };
  }
  for (const m of i.plan.filter((x) => x.status === "cook")) {
    q[`variety|${mealKey(m)}`] = { type: "score", criteria: VARIETY_LEVELS, instructions: `${mealKey(m)}: ${m.dishes.join(", ")}. How varied is it against the rest of the plan and the recent meals?` };
  }
  q.variety = { type: "score", criteria: PLAN_VARIETY_LEVELS, instructions: "How varied is the whole plan, with the repeats the family asked for kept?" };
  for (const r of i.household.requirements) {
    q[`req|${r.id}`] = { type: "score", criteria: REQUIREMENT_LEVELS, instructions: `The family's requirement "${r.text}": how well does the whole plan keep it?` };
  }
  return q;
}

/** The plan as the decision model's state. */
export const decisionState = (i: ScoreInput): string => ["Household:", householdText(i.household), "", "The plan:", mealsText(i.plan), "",
  "Recent meals (history):", mealsText(i.history), ...(i.observations.length ? ["", "Automatic observations (from code, not rules, may be wrong):", ...i.observations] : [])].join("\n");

const level = (a: DecisionAnswer | undefined): number => (a?.type === "score" ? a.score : 0);
const yes = (a: DecisionAnswer | undefined): number => (a?.type === "noul" ? a.noul : 0);

export function decisionScorer(decide: Decide, ask: Ask): Scorer {
  return async (i: ScoreInput) => {
    const questions = decisionQuestions(i);
    const d = await decide({ state: decisionState(i), questions, task: "plan", purpose: "score" });
    if (!d.ok) return d;
    const a = d.answers;
    const notDishes = new Set(Object.keys(questions).filter((k) => k.startsWith("dish|") && yes(a[k]) < DISH_YES).map((k) => k.slice(5)));
    // Everything that failed, as items for the reasons call.
    const failed: Item[] = [];
    for (const m of i.toScore) for (const p of m.plates) {
      const key = `plate|${mealKey(m)}|${p.who}`;
      const odd = p.dishes.filter((x) => notDishes.has(x));
      if (level(a[key]) < PASS_LEVEL || odd.length) failed.push({ key, text: `${nameOf(i.household.tree, p.who)}'s plate at ${mealKey(m)}: ${p.dishes.join(", ")}${odd.length ? ` (may not be specific dishes: ${odd.join(", ")})` : ""}`, meals: [mealKey(m)] });
    }
    const sessions = sessionsOf(i.plan);
    for (const s of sessions) if (level(a[s.key]) < PASS_LEVEL) failed.push({ key: s.key, text: `${s.cook}'s cooking on ${s.date}`, meals: s.meals.map(mealKey) });
    const varietyMeals = Object.keys(questions).filter((k) => k.startsWith("variety|") && level(a[k]) < PASS_LEVEL);
    for (const k of varietyMeals) failed.push({ key: k, text: `variety at ${k.slice(8)}`, meals: [k.slice(8)] });
    if (level(a.variety) < PASS_LEVEL) failed.push({ key: "variety", text: "variety across the whole plan", meals: [] });
    for (const r of i.household.requirements) if (level(a[`req|${r.id}`]) < PASS_LEVEL) failed.push({ key: `req|${r.id}`, text: `the requirement "${r.text}"`, meals: [] });

    const reasons = new Map<string, { why: string; meals: string[] }>();
    if (failed.length) {
      const r = await ask<{ items?: { key?: string; why?: string; meals?: string[] }[] }>("reasons", { system: REASONS_SYSTEM, schema: REASONS_SCHEMA,
        user: [decisionState(i), "", "Failed items (key: what):", ...failed.map((f) => `- ${f.key}: ${f.text}`)].join("\n") });
      if (r.ok) for (const x of r.json.items ?? []) if (x?.key) reasons.set(x.key, { why: String(x.why ?? ""), meals: Array.isArray(x.meals) ? x.meals.map(String) : [] });
    }
    const why = (f: Item) => reasons.get(f.key)?.why || f.text;
    const mealsOf = (f: Item) => [...new Set([...f.meals, ...(reasons.get(f.key)?.meals ?? [])])];
    const byKey = new Map(failed.map((f) => [f.key, f]));

    const meals: MealScore[] = i.toScore.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => {
      const key = `plate|${mealKey(m)}|${p.who}`, f = byKey.get(key);
      return { who: p.who, score: tenths(level(a[key])), ok: !f, why: f ? why(f) : "" };
    }) }));
    const sessionScores: Finding[] = sessions.map((s) => { const f = byKey.get(s.key); return { score: tenths(level(a[s.key])), ok: !f, why: f ? why(f) : "", meals: f ? mealsOf(f) : s.meals.map(mealKey) }; });
    const varietyFails = failed.filter((f) => f.key === "variety" || f.key.startsWith("variety|"));
    const variety: Finding = { score: tenths(level(a.variety)), ok: !varietyFails.length, why: varietyFails.map(why).join("; "), meals: [...new Set(varietyFails.flatMap(mealsOf))] };
    const requirements: RequirementScore[] = i.household.requirements.map((r) => { const f = byKey.get(`req|${r.id}`); return { id: r.id, met: !f, why: f ? why(f) : "", meals: f ? mealsOf(f) : [] }; });
    const scores: Scores = { meals, sessions: sessionScores, variety, requirements };
    return { ok: true, json: scores };
  };
}
