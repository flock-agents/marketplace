// Step 3, Score: one call judges the plan on the four criteria: each person's plate at each meal against their own needs, each
// cooking session's effort against the cook's time, variety across the range, and every need on the tree. Code lists who eats each
// meal (presence.ts) and each one's plate and needs; the judgement is the model's. Code only weighs it (the household's weights)
// to compare rounds, and lists the meals the model says fail.
import type { Ask, Asked } from "./ask";
import { CHECKED_BY_CODE, codeChecked, dishesText, nameOf, needsText, planningText } from "./context";
import { findingsSection } from "./findings";
import { addedNote, baselineNote, DESCRIBED_MEAL, familyWordsAt, NUMBERS_INFO_ONLY, PORTION_SANE, plateNumbersNote, portionChangeNote, targetsText, type DishNumbers } from "./nutrition";
import { needsFor, platesFor, presentAt } from "./presence";
import { allNeeds, mealKey, type Household, type PlannedMeal, type Weights } from "./types";

export type PlateScore = { who: string; score: number; ok: boolean; why: string };
export type MealScore = { date: string; meal: string; plates: PlateScore[] };
export type Finding = { score: number; ok: boolean; why: string; meals: string[] };
export type NeedScore = { id: string; met: boolean; why: string; meals: string[] };
export type Scores = { meals: MealScore[]; sessions: Finding[]; variety: Finding; needs: NeedScore[] };

export const SCORE_SYSTEM = `You check an Indian family's planned meals, honestly, as someone who cooks for this family would see them. Judge
four things and return JSON. Judge only from the household and the plan given (the family's own words first); never assume more.

1. meals: for each meal under "Plates to score", the plate of every person eating it (listed with their plate and the needs that
   hold for them there). Judge each person on their own: is it a complete meal for them as this family eats it (their own words
   about the meal define complete: a roti and sabzi lunch can be complete without dal; someone skipping roti for health still has a
   full plate)? Do its dishes go well together on one plate (dishes nobody would serve together are not compatible, unless the family
   eats them so)? Does it keep that person's needs, and every hard need that holds for them that day (diet, allergy, health, a fast,
   a box that must travel well)? A dish that suits someone else, who is not at this meal, but goes against this person's needs
   (a ghee-rich paratha for an adult on low oil and high protein) scores low for them. Is every dish one specific dish someone can
   cook from its name? A category of food ("Dal": which dal?, "Sabzi", "Usual sabji", "Curry", "Rice dish", "Salad") fails the
   plate; why names it and asks for a specific dish ("Moong dal", "Bhindi sabzi"). During a fast the plate is what the fast
   allows; accompaniments alone are no plate. Check the plate against every need listed for that person, one by one,
   in its own words: "plain phulka or chapati" is broken by a missi roti or a paratha on their plate; a person's usual dish at a
   meal ("oats in the morning") is kept only when it is on their plate, as their own dish beside the family's. Someone
   listed with no plate at a meal they fast through keeps their fast; someone with no plate who should eat there fails. A
   standing need is kept by the dishes themselves and needs no note: a plate with no note is fine, and why never asks for a
   note ("less spicy", "less salt"): it names the dish to change or set aside for them. A note is only for what is different on that plate at
   that meal (their own dish, or a one-off instruction for this meal); a note that only restates a standing need ("less oil",
   "extra ghee on her chapati"), a prep step or a cooking tip is a minor issue: score the plate a little lower, never fail it for
   that alone. ${DESCRIBED_MEAL} ${PORTION_SANE} who: the person's id as listed. score 0 to 10 (10: complete, goes together, keeps
   their needs; 0: not a meal for them), ok false when it fails, why.
2. sessions: each cooking session (a cook's visit, or whoever cooks a meal: the meals made in one go). Judge its effort by what its
   dishes share, not by counting them: variations from the same dough, batter, pan or pot in the same session add little (missi
   roti or a paratha from the roti dough, a ghee roast dosa from the same batter, a less spicy portion set aside before the
   tempering); a dish with its own separate preparation adds more. Judge it against the time the family said that cook has.
   score 0 to 10 (10: fits easily; 0: cannot be done), ok, why naming what makes it too much, and meals: the meals it covers
   that may change.
3. variety: the whole plan with the recent meals. What the family said must come back comes as often as they said: never a fault,
   and a required repeat that comes less often than said is a problem. Their everyday staple (the roti or rice they eat at every
   meal) is no repeat. Dishes named in a meal's usual words (the family's own words for what that meal is, such as
   a bread or rice) repeat on that meal by design: that is never a variety failure, however many days in a row, and only the
   other dishes are judged for repeats. Everything else varies: no dish or main vegetable again too soon (a sabzi or a dal twice in three days is
   too soon), never at two meals of one day, never on back-to-back days, no main food twice in a day, no dish they swapped out
   coming back. A dish the family keeps for a set day ("Friday is khichdi night") comes on that day, not on others. Go
   through every repeat in the findings and judge each one. score 0 to 10, ok, why naming each repeat that is a
   problem, and meals: the meals best changed, only from "Meals that may change" (of a repeat between a meal that may change and
   one that may not, name the one that may change).
4. needs: every need on the checklist (each with its id and whose it is), met or not by the plan as a whole, why, and meals: where
   it is broken (for one not met, the meals best changed to meet it).

Meals are written as "YYYY-MM-DD Meal". "why" is for the planner: say exactly what is wrong and what would fix it. Findings come
from code: they are automatic observations, not rules, and may be wrong or not matter; use them only where they hold. A need marked
"(checked by code)" is checked by code, exactly: do not judge it again, never fail a plate for it, and return it in needs as met.`;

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
    needs: { type: "array", items: { type: "object", properties: { id: { type: "string" }, met: { type: "boolean" }, why: { type: "string" }, meals: KEYS },
      required: ["id", "met", "why", "meals"] } },
  },
  required: ["meals", "sessions", "variety", "needs"],
};

/** `changeable`: the meals a failure may name for change (sessions, variety); `findings`: code's automatic observations. */
export type ScoreInput = { household: Household; plan: PlannedMeal[]; history: PlannedMeal[]; toScore: PlannedMeal[]; changeable: string[]; findings: string[];
  /** What the family asked for at a meal, by its key ("2026-12-05 Breakfast"): their word for that meal outranks the usual. */
  wants?: Record<string, string>;
  /** The dishes the family asked to take off a meal, by its key: never on any plate of it. */
  removed?: Record<string, readonly string[]>;
  /** Tracked people's dish numbers (nutrition.ts): plates show their numbers and targets. Absent: no numbers anywhere. */
  numbersOf?: (dish: string) => DishNumbers | null };

/** The family's own ask for a meal, and what they took off it, as a scorer reads it: for that meal only, what they asked beats the
 *  standing needs ("egg curry on weekends", each person's boiled eggs); the needs stay for every other meal. */
export const wantText = (want: string | undefined, removed: readonly string[] = []): string =>
  (want ? ` The family asked for this meal: "${want}"; what they asked is right for it, and beats standing needs for this meal only, except hard needs (allergy, diet, health, a fast), which still hold on that person's plate.` : "")
  + (removed.length ? ` Removed here: ${removed.join(", ")} — never on any plate of this meal; what they asked beats standing needs for this meal only, except hard needs (allergy, diet, health, a fast), which still hold on that person's plate.` : "");

/** A meal's plates to score, one per person eating it, each with the needs that hold for them there; someone listed for the meal
 *  with no plate (a fast through it) is shown as having none. */
export function platesText(h: Household, m: PlannedMeal, numbersOf?: (dish: string) => DishNumbers | null): string {
  const present = presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals);
  const plates = platesFor(m, present, h.tree);
  const needs = (who: string) => needsFor(h.tree, who, present, m.date, m.meal).map((x) => `${x.text}${codeChecked(x) ? CHECKED_BY_CODE : ""}`).join("; ") || "none said";
  return [`${mealKey(m)}:`, ...present.map((e) => {
    const p = plates.find((x) => x.who === e.who);
    const shown = p ? plateNumbersNote(m, h, e.who, numbersOf) : "";
    const plate = p ? `${p.dishes.join(", ")}${p.note ? ` [${p.note}]` : ""}${portionChangeNote(m, h, e.who, numbersOf)}${addedNote(m, h, e.who)}${shown}` : "no plate at this meal";
    const aims = numbersOf ? targetsText(h, e.who) : "";
    const words = familyWordsAt(needsFor(h.tree, e.who, present, m.date, m.meal), m.meal);
    return `  - ${e.who} (${nameOf(h.tree, e.who)}${p?.packed ? ", packed" : ""}): ${plate} | needs: ${needs(e.who)}${words.length ? ` | the family's own words about this meal: ${words.map((q) => `"${q}"`).join("; ")}` : ""}${aims ? ` | Their nutrition targets (code checks the day): ${aims}` : ""}${shown || aims ? ` | ${NUMBERS_INFO_ONLY}` : ""}`;
  })].join("\n");
}

/** Each soft nutrient wish's numbers, before it and on the plan now (nutrition.ts baselineNote), for the needs checklist: the
 *  LLM scorer saw none (round 14 fix 8, live run 13: "eat a bit lighter" judged met on an unchanged plan). None: nothing. */
function wishNumbers(i: ScoreInput): string[] {
  const lines = allNeeds(i.household).flatMap((n) => { const t = baselineNote(i.household, n, i.plan, i.numbersOf).trim(); return t ? [`- ${n.id}: ${t}`] : []; });
  return lines.length ? ["Numbers for the wishes about a nutrient (code's, per day):", ...lines, ""] : [];
}

export function scorePrompt(i: ScoreInput): { system: string; user: string; schema: object } {
  const user = [
    "Household (the needs are in the checklist below):", planningText(i.household, { needs: false }), "",
    "The plan (each meal's dishes; the plates to score are below):", dishesText(i.plan), "",
    "Recent meals (history):", dishesText(i.history), "",
    "Plates to score:", i.toScore.length ? i.toScore.map((m) => platesText(i.household, m, i.numbersOf) + wantText(i.wants?.[mealKey(m)], i.removed?.[mealKey(m)])).join("\n") : "(none: their scores are known)", "",
    "Needs checklist:", needsText(i.household), "",
    ...wishNumbers(i),
    "Meals that may change:", i.changeable.join(", ") || "(none)", "",
    ...findingsSection(i.findings),
  ].join("\n");
  return { system: SCORE_SYSTEM, user, schema: SCORE_SCHEMA };
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(10, v)) : 0);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const keys = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const finding = (f: Partial<Finding> | undefined): Finding => ({ score: num(f?.score), ok: f?.ok === true, why: str(f?.why), meals: keys(f?.meals) });

/** A way of scoring a range: the LLM's (scoreStep) or the decision model's (decide.ts). One run uses the one it was set to. */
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
    needs: (Array.isArray(j.needs) ? j.needs : []).map((x) => ({ id: str(x?.id), met: x?.met === true, why: str(x?.why), meals: keys(x?.meals) })),
  } };
}

const mean = (xs: number[], empty = 1) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : empty);

/** The model's scores weighed by the household's weights, 0 to 1: how rounds are compared. */
export function total(s: Scores, w: Weights): number {
  const plates = mean(s.meals.flatMap((m) => m.plates.map((p) => p.score / 10)));
  const effort = mean(s.sessions.map((x) => x.score / 10));
  const variety = s.variety.score / 10;
  const needs = mean(s.needs.map((r) => (r.met ? 1 : 0)));
  const sum = w.plates + w.effort + w.variety + w.needs || 1;
  return (w.plates * plates + w.effort * effort + w.variety * variety + w.needs * needs) / sum;
}

/** A scoring's need rows less those code checks itself (context.ts codeChecked: a hard need with a shape, check.ts): the scorer's
 *  (or the decision model's) word on them is ignored, so it never makes a meal revisable or counts in a round's ranking. */
export function withoutCodeChecked(rows: readonly NeedScore[], h: Pick<Household, "tree">): NeedScore[] {
  const checked = new Set(allNeeds(h).filter(codeChecked).map((x) => x.id));
  return rows.filter((r) => !checked.has(r.id));
}

/** Every meal the model says fails, with its reasons, by meal key. */
export function failing(s: Scores): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (key: string, why: string) => { if (why) out.set(key, [...(out.get(key) ?? []), why]); };
  for (const m of s.meals) for (const p of m.plates.filter((x) => !x.ok)) add(mealKey(m), `${p.who}: ${p.why}`);
  for (const f of [...s.sessions, s.variety].filter((x) => !x.ok)) for (const k of f.meals) add(k, f.why);
  for (const r of s.needs.filter((x) => !x.met)) for (const k of r.meals) add(k, r.why);
  return out;
}

/** Does anything fail at all (a failure the model tied to no meal included). */
export const anyFails = (s: Scores): boolean =>
  s.meals.some((m) => m.plates.some((p) => !p.ok)) || s.sessions.some((x) => !x.ok) || !s.variety.ok || s.needs.some((r) => !r.met);

/** The scores in a few lines, for the planner's log (internal, never shown to the family). */
export function scoresLog(s: Scores, tree: Household["tree"]): string {
  // A reason kept whole up to 400 characters (live run 8: cut at 90, it could be read only in the db).
  const short = (w: string) => (w.length > 400 ? `${w.slice(0, 397)}...` : w);
  return [
    ...s.meals.map((m) => `${mealKey(m)}: ${m.plates.map((p) => `${nameOf(tree, p.who)} ${p.score}${p.ok ? "" : ` FAIL (${short(p.why)})`}`).join("; ")}`),
    ...s.sessions.map((x) => `effort ${x.meals.join("+")}: ${x.score}${x.ok ? "" : ` FAIL (${short(x.why)})`}`),
    `variety: ${s.variety.score}${s.variety.ok ? "" : ` FAIL (${short(s.variety.why)}) at ${s.variety.meals.join(", ")}`}`,
    ...s.needs.map((x) => `need ${x.id}: ${x.met ? (x.why ? `met (${short(x.why)})` : "met") : `NOT MET (${short(x.why)}) at ${x.meals.join(", ")}`}`),
  ].join("\n");
}
