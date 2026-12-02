// A meal's own staples repeat on that meal by design and are never a variety failure (docs/2026-12-02-v5-live-run-fixes.md §8).
import { describe, expect, it } from "bun:test";
import { decisionState } from "./decide";
import { SCORE_SYSTEM } from "./score";
import type { Household, PlannedMeal } from "./types";

const household = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "phulka and a sabzi" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } } as unknown as Household;
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });

describe("staples are expected repeats", () => {
  const RULE = /named in a meal's usual words[^.]*repeat on that meal by design[^.]*never a variety failure/i;
  it("the score prompt says a meal's own staples repeat by design", () => {
    expect(SCORE_SYSTEM.replace(/\s+/g, " ")).toMatch(RULE);
  });
  it("the decide variety state says it and carries Dinner's usual words", () => {
    const plan = ["2026-12-02", "2026-12-03", "2026-12-04"].map(dinner);
    const state = decisionState("range", { household, plan, history: [], toScore: plan, changeable: [], findings: [] }).replace(/[ \t]*\n[ \t]*(?=[a-z])/g, " ");
    expect(state).toMatch(RULE);
    expect(state).toContain("- Dinner: phulka and a sabzi");
  });
});
