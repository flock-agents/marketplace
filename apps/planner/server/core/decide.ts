// The decision scorer: the same four criteria as the LLM scorer (score.ts), asked of Flock's decision model (one pass, a level
// or a yes-probability per question, no text). Each present person's plate at each meal to score is a score question, each need
// on the checklist a yes-or-no question, each cooking session's effort a score question against the cook's time, and the variety
// of the range one score question. The state is the household, who eats each meal with their plate and needs, the plan, the
// recent meals and code's findings (marked as automatic observations, not rules). A range goes in as few calls as the decision
// model's question cap allows, in parallel. The decision model gives no reasons, so one small text call writes short reasons for
// the items below the bar only, with the meals to change; when everything passes there is no text call. The answer has the LLM
// scorer's shape, so the loop and the reply are the same. A decision model that is not there is said plainly, never another scorer.
import type { Decide, DecisionAnswer, DecisionQuestion } from "../model";
import type { Ask, Asked } from "./ask";
import { householdText, mealsText, nameOf } from "./context";
import { findingsSection } from "./findings";
import { needsFor, platesFor, presentAt } from "./presence";
import { needLine, platesText, type Finding, type MealScore, type Scorer, type ScoreInput, type Scores } from "./score";
import { allNeeds, mealKey, type Household, type PlannedMeal } from "./types";

/** The most questions the decision model takes in one call (Flock's System One check). */
export const MAX_QUESTIONS = 20;

/** The levels, lowest first (0 to 4). */
export const PLATE_LEVELS = ["breaks a need of theirs, or is not a meal for them", "incomplete for them, or its dishes do not go together",
  "acceptable, with a small issue", "good", "fits them well: complete, goes together, keeps their needs"];
export const SESSION_LEVELS = ["cannot be done in the time that cook has", "too much for that time", "tight but doable", "fits", "fits easily"];
export const VARIETY_LEVELS = ["a repeat that is clearly a problem (same day, back-to-back days, or a dish they swapped out)",
  "repeats something too soon", "a little repetitive", "varied", "varied, with the repeats they asked for"];
/** At or above this expected level (of 0 to 4) an item passes; below it, it goes back to the planner with reasons. */
export const PASS_LEVEL = 2;
/** At or above this chance of "yes" a need is met. */
export const NEED_MET = 0.5;
const TOP = 4;

export const DECIDE_GUIDE = `How to judge (an Indian family's planned meals, as someone who cooks for them would see them; the family's own words first):
- A plate is one person's plate at one meal. It is complete as this family eats that meal (their own words define complete), its
  dishes go together, it keeps every need that holds for that person there, and every dish is one specific dish someone can cook
  from its name (a category such as "Dal", "Sabzi" or "Curry" fails the plate). During a fast the plate is what the fast allows.
  A note that only restates a standing need is a small issue, never a failure.
- A cooking session is the meals one cook makes in one go. Its effort is judged by what its dishes share (a variation from the
  same dough, batter or pot adds little), against the time the family said that cook has.
- Variety: what the family said must come back is never a fault; their everyday staple is no repeat; otherwise no dish or main
  vegetable again too soon, never twice in one day, never on back-to-back days, no dish they swapped out coming back.
- A need is met when the plan keeps it at every meal where it holds.`;

/** One question and what it is about: `ref` is the plate's person or the need's id; `meals` the meals it covers. */
export type Item = { name: string; kind: "plate" | "session" | "variety" | "need"; ref: string; text: string; meals: string[]; question: DecisionQuestion };
type Session = { date: string; cook: string; time: string; meals: PlannedMeal[] };
type Reason = { why: string; meals: string[] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The cooking sessions of a plan: one cook's visit on one date (the routine's visit that makes the meal), else one cook's meals
 *  that date. */
export function sessionsOf(h: Household, plan: PlannedMeal[]): Session[] {
  const out = new Map<string, Session>();
  for (const m of plan.filter((x) => x.status === "cook")) {
    const cook = m.cook?.trim() || "whoever cooks";
    const visit = h.routine.cooks.findIndex((v) => same(v.cook, cook) && v.meals.some((x) => same(x, m.meal)));
    const key = `${m.date}|${cook}|${visit}`;
    const s = out.get(key) ?? { date: m.date, cook, time: h.routine.cooks[visit]?.time ?? "", meals: [] };
    s.meals.push(m);
    out.set(key, s);
  }
  return [...out.values()];
}

/** Every question for a range, in order: plates, sessions, variety, needs. */
export function decisionItems(i: ScoreInput): Item[] {
  const h = i.household, tree = h.tree;
  const items: Item[] = [];
  const add = (it: Omit<Item, "name">) => items.push({ ...it, name: `${it.kind}_${items.length}` });
  for (const m of i.toScore) {
    const present = presentAt(tree, h.routine.where, m.date, m.meal);
    for (const p of platesFor(m, present, tree)) {
      const needs = needsFor(tree, p.who, present, m.date, m.meal).map((x) => x.text);
      const text = `${nameOf(tree, p.who)}'s plate at ${mealKey(m)}${p.packed ? " (packed)" : ""}: ${p.dishes.join(", ") || "(nothing)"}${p.note ? ` [${p.note}]` : ""}`;
      add({ kind: "plate", ref: p.who, text, meals: [mealKey(m)], question: { type: "score", criteria: PLATE_LEVELS,
        instructions: `${text}. Their needs here: ${needs.join("; ") || "none said"}. How well does this plate fit them?` } });
    }
  }
  for (const s of sessionsOf(h, i.plan)) {
    const text = `${s.cook} cooking on ${s.date}: ${s.meals.map((m) => `${m.meal}: ${m.dishes.join(", ")}`).join("; ")}`;
    add({ kind: "session", ref: "", text, meals: s.meals.map(mealKey), question: { type: "score", criteria: SESSION_LEVELS,
      instructions: `${text}. The time this cook has: ${s.time || "as the family said"}. How well does this cooking fit that time?` } });
  }
  add({ kind: "variety", ref: "", text: "variety across the plan", meals: [], question: { type: "score", criteria: VARIETY_LEVELS,
    instructions: "The whole plan with the recent meals, and the repeats in the findings: how varied is it, with the repeats the family asked for?" } });
  for (const x of allNeeds(h)) {
    add({ kind: "need", ref: x.id, text: `the need ${needLine(h, x)}`, meals: [], question: { type: "noul",
      instructions: `The need ${needLine(h, x)}. Is this need met everywhere it holds in the plan?` } });
  }
  return items;
}

/** The range as the decision model's state. */
export const decisionState = (i: ScoreInput): string => [
  DECIDE_GUIDE, "",
  "Household:", householdText(i.household), "",
  "The plan:", mealsText(i.plan), "",
  "Recent meals (history):", mealsText(i.history), "",
  "Who eats each meal, their plate and their needs:", i.plan.filter((m) => m.status === "cook").map((m) => platesText(i.household, m)).join("\n") || "(none)", "",
  ...findingsSection(i.findings),
].join("\n");

export const REASONS_SYSTEM = `A family's meal plan was checked and the items listed failed. For each item, say in one or two plain sentences exactly
what is wrong and what would fix it, for the planner who will change those meals, and list the meals to change (as "YYYY-MM-DD
Meal"): for effort and variety only meals from "Meals that may change"; for a need, the meals that break it. Do not score anything
and do not judge items not listed. Findings come from code: automatic observations, not rules, and may be wrong. Return JSON.`;
export const REASONS_SCHEMA = { type: "object", properties: { items: { type: "array", items: { type: "object", properties: {
  name: { type: "string" }, why: { type: "string" }, meals: { type: "array", items: { type: "string" } } }, required: ["name", "why", "meals"] } } }, required: ["items"] };

/** An item's answer as a level of 0 to 4 (a need: 4 when met, 0 when not). */
function levelOf(it: Item, a: DecisionAnswer | undefined): number {
  if (it.kind === "need") return a?.type === "noul" && a.noul >= NEED_MET ? TOP : 0;
  return a?.type === "score" ? a.score : 0;
}
const ratedAs = (it: Item, level: number) => (it.question.type === "score" ? `rated "${it.question.criteria[Math.round(level)]}"` : "not met");

/** Questions in groups the decision model takes. */
const batches = <T>(xs: T[], n = MAX_QUESTIONS): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, k) => xs.slice(k * n, (k + 1) * n));

export function decisionScorer(decide: Decide, ask: Ask, log: (line: string) => void = () => {}): Scorer {
  return async (i: ScoreInput): Promise<Asked<Scores>> => {
    const items = decisionItems(i);
    const state = decisionState(i);
    const started = Date.now();
    const answered = await Promise.all(batches(items).map((group) =>
      decide({ state, questions: Object.fromEntries(group.map((it) => [it.name, it.question])), task: "plan", purpose: "score" })));
    for (const r of answered) {
      if (r.ok) continue;
      log(`decide: the decision model did not answer (${r.code}): ${r.message}`);
      return { ok: false, code: r.code, message: `The decision model could not score the plan: ${r.message}` };
    }
    const answers: Record<string, DecisionAnswer> = Object.assign({}, ...answered.map((r) => (r.ok ? r.answers : {})));
    const level = new Map(items.map((it) => [it.name, levelOf(it, answers[it.name])]));
    const below = items.filter((it) => level.get(it.name)! < PASS_LEVEL);
    log(`decide: ${items.length} questions in ${answered.length} call(s), ${below.length} below the bar (${Date.now() - started}ms)`);
    if (!below.length) return { ok: true, json: scoresOf(items, level, new Map()) };

    const r = await ask<{ items?: { name?: string; why?: string; meals?: string[] }[] }>("reasons", { system: REASONS_SYSTEM, schema: REASONS_SCHEMA,
      user: [state, "Meals that may change:", i.changeable.join(", ") || "(none)", "", "Failed items (name: what, how it was rated):",
        ...below.map((it) => `- ${it.name}: ${it.text} (${ratedAs(it, level.get(it.name)!)})`)].join("\n") });
    if (!r.ok) return { ok: false, code: r.code, message: `The reasons for what failed could not be written: ${r.message}` };
    const reasons = new Map<string, Reason>();
    for (const x of r.json.items ?? []) if (x?.name) reasons.set(x.name, { why: String(x.why ?? "").trim(), meals: Array.isArray(x.meals) ? x.meals.map(String) : [] });
    return { ok: true, json: scoresOf(items, level, reasons) };
  };
}

/** The answers in the LLM scorer's shape: each item's level in tenths, whether it passes, and for a failure its reasons and the
 *  meals to change (the reasons' meals, else the item's own). */
export function scoresOf(items: Item[], level: Map<string, number>, reasons: Map<string, Reason>): Scores {
  const view = (it: Item) => {
    const ok = level.get(it.name)! >= PASS_LEVEL;
    const r = ok ? undefined : reasons.get(it.name);
    return { score: Math.round((level.get(it.name)! / TOP) * 100) / 10, ok, why: ok ? "" : r?.why || it.text, meals: r?.meals.length ? r.meals : it.meals };
  };
  const of = (kind: Item["kind"]) => items.filter((x) => x.kind === kind);
  const byMeal = new Map<string, MealScore>();
  for (const it of of("plate")) {
    const key = it.meals[0], at = key.indexOf(" ");
    const m = byMeal.get(key) ?? { date: key.slice(0, at), meal: key.slice(at + 1), plates: [] };
    const v = view(it);
    m.plates.push({ who: it.ref, score: v.score, ok: v.ok, why: v.why });
    byMeal.set(key, m);
  }
  const finding = (it: Item): Finding => view(it);
  const variety = view(of("variety")[0]);
  return {
    meals: [...byMeal.values()],
    sessions: of("session").map(finding),
    variety: { ...variety, meals: variety.ok ? [] : variety.meals },
    needs: of("need").map((it) => { const v = view(it); return { id: it.ref, met: v.ok, why: v.why, meals: v.ok ? [] : v.meals }; }),
  };
}
