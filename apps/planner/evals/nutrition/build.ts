// Builders for the nutrition households: tree nodes, a three-meal routine, a week of history, and the expected saved tree (the
// read's truth written onto the seed: what the plan eval seeds, so a read miss cannot leak into the plan step). Pure.
import type { NutritionTarget, Portion } from "../../server/core/nutrition";
import type { Need, RoutineMeal, TreeNode, WhereRule } from "../../server/core/types";
import type { FamilyFixture } from "../live-families";
import type { NutritionHousehold, ReadTruth } from "./types";

const HOME = { usuallyHome: true, stays: [], away: [] };
export const said = (quote: string, by: string | null = null, on: string | null = "2026-12-01") => ({ quote, by, on });

export const householdNode = (needs: Need[] = []): TreeNode => ({ id: "household", kind: "household", name: "Household", parent: null, about: [], needs, presence: HOME, said: [] });
/** A person as the setup saved them; `sex` as the read writes it from the family's words (owner, 16 Dec: portion stages by age and sex). */
export const person = (id: string, name: string, sex?: "man" | "woman"): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: HOME, said: [], ...(sex ? { sex } : {}) });
/** A household's diet or faith rule as the read saves it: a plate need (read.ts: "plate" for a diet, an allergy; "range" only for
 *  how often something comes), so code's checks and the dense-dish list see it as prod does. */
export const hardNeed = (id: string, text: string, quote: string, by: string): Need =>
  ({ id, text, meals: [], days: null, from: null, to: null, hard: true, everyone: true, scope: "plate", said: said(quote, by) });

export const routine3 = (usual: { breakfast: string; lunch: string; dinner: string }) => ({
  meals: (["Breakfast", "Lunch", "Dinner"] as const).map((name): RoutineMeal => ({ id: name.toLowerCase(), name, usual: usual[name.toLowerCase() as "breakfast"], time: null, weekdays: [], dates: [], except: [], off: [] })),
  where: [], cooks: [], words: [] });

export const SETUP = (from: string, to: string) => ({ answered: ["whoCooks", "lunchWhere", "familyBreakfast", "familyLunch", "familyDinner", "special"], skipped: [], questions: [], read: [], chat: [],
  handedOut: [], handedAt: {}, firstPlan: { from, to }, feedbackAt: null, settledAt: null });

/** A week of history from `from`: day i gets breakfast[i], lunch[i], dinner[i] (each a dish list), everyone's plate. */
export function history(from: string, week: { breakfast: string[][]; lunch: string[][]; dinner: string[][] }): FamilyFixture["plans"] {
  const out: FamilyFixture["plans"] = [];
  for (let i = 0; i < 7; i++) {
    const date = new Date(Date.parse(`${from}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
    for (const [meal, rows] of [["Breakfast", week.breakfast], ["Lunch", week.lunch], ["Dinner", week.dinner]] as const)
      out.push({ date, meal, status: "cook", dishes: rows[i], plates: [{ who: "household", dishes: rows[i] }], cook: null, note: null });
  }
  return out;
}

/** The tree as the read should leave it after every line: tracking, targets, soft and hard needs, family portions. Lines are
 *  quoted from `lines` by index; the speaker is the line's `who`. */
export function expectedTree(h: Pick<NutritionHousehold, "fixture" | "lines" | "truth" | "now">): TreeNode[] {
  const t: ReadTruth = h.truth, on = h.now.slice(0, 10);
  const q = (line: number) => said(h.lines[line].text, h.lines[line].who, on);
  return (h.fixture.tree as TreeNode[]).map((n) => {
    const x: TreeNode = { ...n, needs: [...(n.needs ?? [])] };
    if (t.track && n.kind === "household") x.nutrition = { on: true };
    const targets: NutritionTarget[] = t.targets.filter((g) => g.who === n.id)
      .map((g) => ({ id: `${n.id}:${g.nutrient}`, nutrient: g.nutrient, min: g.min ?? null, max: g.max ?? null, said: q(g.line) }));
    if (targets.length) x.targets = targets;
    for (const s of t.soft.filter((s) => s.who === n.id))
      x.needs.push({ id: `${n.id}-wish-${s.line}`, text: s.words[0].toUpperCase() + s.words.slice(1), meals: [], hard: false, said: q(s.line), nutrients: [s.nutrient] });
    for (const r of t.hard.filter((r) => r.who === n.id))
      x.needs.push({ id: `${n.id}-no-${r.line}`, text: `No ${r.food[0]}`, meals: [], hard: true, scope: "plate", said: q(r.line), shape: { exclude: r.food.map((dish) => ({ dish })) } });
    const portions: Portion[] = t.portions.filter((p) => p.who === n.id)
      .map((p) => ({ dish: p.dish, count: p.count, ...(p.meal ? { meal: p.meal } : {}), by: "family" as const, said: q(p.line) }));
    if (portions.length) x.portions = portions;
    return x;
  });
}

/** The routine with the said meals away: a where rule "out" per person and meal (a household-wide away is the slot's `off`). */
export function expectedRoutine(h: Pick<NutritionHousehold, "fixture" | "truth">): FamilyFixture["routine"] {
  const r = h.fixture.routine as { meals: RoutineMeal[]; where: WhereRule[] };
  const where = [...r.where, ...h.truth.away.filter((a) => a.who !== "household").map((a, i): WhereRule => ({ id: `away-${i}`, who: a.who, meal: a.meal, weekdays: a.weekdays, where: "out" }))];
  const meals = r.meals.map((m) => {
    const off = h.truth.away.filter((a) => a.who === "household" && a.meal === m.name);
    return off.length ? { ...m, off: [...(m.off ?? []), ...off.map((a) => ({ weekdays: a.weekdays, how: "eat_out" as const }))] } : m;
  });
  return { ...r, meals, where };
}
