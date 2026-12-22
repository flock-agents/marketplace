// Fake models for the nutrition evals' --fake runs: everything loads, runs end to end and is scored, with no paid call. The
// planner's calls are answered by purpose (an empty read, each key dish's recipe-key numbers, the family's history rotated
// as the plan and revise answer); the plan scorer passes everything; the judge answers in shape. A fake run checks the
// plumbing, never the planner: its scores say nothing about quality.
import type { Decide, DecisionAnswer, ModelCall, ModelRequest } from "../../server/model";
import { ingredientsAnswer, numbersAnswer } from "../../server/core/fakeModel.fixture";
import { addDays } from "../../server/dates";
import { dishFor, portionBand, type Stage } from "./dishes";
import type { LifeStage } from "../../server/core/stages";

/** The eval's portion band for a stage by age and sex: a man, a woman or an adult an adult's band, a teen of either sex a teen's. */
const bandStage = (s: LifeStage | undefined): Stage => (!s || s === "man" || s === "woman" || s === "adult" || s === "infant" ? "adult" : s.startsWith("teen") ? "teen" : s as Stage);
import { keyFor, keyNumbers } from "./score-key";
import type { JudgeCall } from "./judge";
import type { NutritionHousehold } from "./types";

const mid = (b: [number, number]) => (b[0] + b[1]) / 2;

/** Numbers for any dish: its recipe-key numbers (dishes.ts dishFor names it), else a plain katori. */
export const fakeNumbers = (dish: string) => {
  const r = dishFor(dish), k = r ? keyFor(r.dish) : undefined;
  return k ? { unit: k.measure, ...keyNumbers(k.median) } : { unit: "katori", kcal: 150, protein_g: 5, carbs_g: 20, fat_g: 5, fibre_g: 2 };
};

/** A fake planner model for one household (`h`: null for the dish-numbers eval). `stages`: id → stage for portions. */
export function fakePlannerModel(h: NutritionHousehold | null, stages: Record<string, LifeStage> = h?.stages ?? {}): ModelCall & { purposes: string[] } {
  const purposes: string[] = [];
  const week = () => {
    const hist = (h?.fixture.plans ?? []) as { meal: string; dishes: string[] }[];
    const meals = ["Breakfast", "Lunch", "Dinner"];
    return { meals: Array.from({ length: 7 }, (_, d) => meals.map((meal) => {
      const rows = hist.filter((x) => x.meal === meal);
      const dishes = rows.length ? rows[(d + 1) % rows.length].dishes : ["Rice", "Dal tadka"];
      const date = addDays(h?.planFrom ?? "2026-12-17", d);
      return { id: `${date}|${meal}`, date, meal, status: "cook", dishes, plates: [{ who: "household", dishes }] };
    })).flat(), new_to_family: [] };
  };
  const numbers = numbersAnswer(fakeNumbers, (dish, who) => { const r = dishFor(dish); return r ? mid(portionBand(r, bandStage(stages[who]))) : 1; });
  const call = (async (req: ModelRequest) => {
    const p = (req.purpose ?? "").replace(/\s+\d+\/\d+$/, "");
    purposes.push(p);
    if (p === "read") return { ok: true, json: { touches: [], answered: [], saved: [] }, model: "fake" };
    if (p === "numbers") return { ok: true, json: numbers(req), model: "fake" };
    if (p === "ingredients") return { ok: true, json: ingredientsAnswer(req), model: "fake" };
    if (p === "ingredient_web") return { ok: true, json: { foods: [] }, model: "fake" };
    if (p === "plan" || p === "revise") return { ok: true, json: week(), model: "fake" };
    // The plan scorer (core/decide.ts): every item id it asks for passes.
    if (p === "score") return { ok: true, json: { items: (/(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^.\n]+)/.exec(req.user)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean)
      .map((id) => ({ id, fail: false, why: "fake", change: "", quality: 3 })) }, model: "fake" };
    return { ok: false, code: "unavailable", message: `no fake answer for ${p}` };
  }) as ModelCall & { purposes: string[] };
  call.purposes = purposes;
  return call;
}

/** The decision model, passing everything (no longer scores: kept for a caller that hands one in). */
export const fakeDecide: Decide = async (req) => ({ ok: true, model: "fake-decider",
  answers: Object.fromEntries(Object.entries(req.questions).map(([k, q]) => [k, (q.type === "noul" ? { type: "noul", noul: 0.9 } : q.type === "choice"
    ? { type: "choice", choice: Object.keys(q.criteria)[0], probabilities: {}, confidence: 0.8 } : { type: "score", score: 3.5, probabilities: {}, confidence: 0.8 }) as DecisionAnswer])) });

/** The judge, answering every question in shape: all kept, nothing hidden or implausible, read-backs fine, a tie. */
export const fakeJudge: JudgeCall = async (o) => {
  if (o.user.includes("Week A:")) return { better: "tie", why: "fake" };
  if (o.user.includes("Hidden ingredients")) return { hidden: [], implausible: [], readBacks: [] };
  const items = /\n\n(\[[\s\S]*?\])\n\n/.exec(o.user);
  return { items: items ? JSON.parse(items[1]).map((x: { who: string }) => ({ who: x.who, kept: true, why: "fake" })) : [] };
};
