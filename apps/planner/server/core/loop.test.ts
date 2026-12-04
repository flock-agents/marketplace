import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { planLoop } from "./loop";
import type { Scorer, Scores } from "./score";
import type { Household, PlannedMeal } from "./types";

const household = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
  routine: { meals: [{ name: "Lunch", off: [{ weekdays: ["Sun"], how: "eat_out" }] }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
} as unknown as Household;

const cooked: PlannedMeal = { date: "2026-12-05", meal: "Lunch", status: "cook", dishes: ["Rajma chawal"], plates: [{ who: "household", dishes: ["Rajma chawal"] }] };
const out: PlannedMeal = { date: "2026-12-06", meal: "Lunch", status: "eat_out", dishes: [], plates: [] };

describe("revising a plan", () => {
  it("never plans a meal the family eats out, even when a finding names it", async () => {
    const asked: string[][] = [];
    const ask: Ask = async (_purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      asked.push(ids);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Lemon rice"], plates: [{ who: "household", dishes: ["Lemon rice"] }] })) } as any };
    };
    let round = 0;
    const scorer: Scorer = async () => {
      const met = round++ > 0;
      const s: Scores = { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
        needs: [{ id: "rice-not-twice", met, why: "rice on both days", meals: ["2026-12-05 Lunch", "2026-12-06 Lunch"] }] } as unknown as Scores;
      return { ok: true, json: s };
    };
    const r = await planLoop(ask, scorer, { household, today: "2026-12-04", range: [cooked, out], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    expect(asked).toEqual([["2026-12-05|Lunch"]]);
    expect(r.ok && r.plan.find((m) => m.date === "2026-12-06")).toEqual(out);
  });

  const thu: PlannedMeal = { date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["Dal"], plates: [{ who: "household", dishes: ["Dal"] }] };
  const sat: PlannedMeal = { date: "2026-12-05", meal: "Dinner", status: "cook", dishes: ["Pasta"], plates: [{ who: "household", dishes: ["Pasta"] }] };
  const run = async (needId: string, meal: string, changedNeeds: Set<string> | null) => {
    const asked: string[][] = [];
    const ask: Ask = async (_p, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      asked.push(ids);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] })) } as any };
    };
    let round = 0;
    const scorer: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
      needs: [{ id: needId, met: round++ > 0, why: "not met", meals: [meal] }] } as unknown as Scores });
    const r = await planLoop(ask, scorer, { household, today: "2026-12-02", range: [thu, sat], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds });
    return { asked, r };
  };
  it("old unmet need never rewrites a shown meal", async () => {
    const { asked, r } = await run("milk-daily", "2026-12-03 Lunch", new Set());
    expect(asked).toEqual([]);
    expect(r.ok && r.plan).toEqual([thu, sat]);
  });
  it("need changed now may revise", async () => {
    const { asked } = await run("sat-dinner", "2026-12-05 Dinner", new Set(["sat-dinner"]));
    expect(asked).toEqual([["2026-12-05|Dinner"]]);
  });
});
