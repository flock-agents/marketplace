// A meal's own staples repeat on that meal by design and are never a variety failure (docs/2026-12-02-v5-live-run-fixes.md §8).
import { describe, expect, it } from "bun:test";
import { familyText, scoreItems, SCORER_SYSTEM } from "./decide";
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
  // Removal round: code no longer works out the staples; the scorer reads them from the family's recent days and each meal's words.
  it("the plan scorer: staples are never repeats, judged from their own recent days and each meal's usual words, never listed by code", () => {
    expect(SCORER_SYSTEM.replace(/\s+/g, " ")).toContain("Their staples, the bases and sides eaten alongside the main dish, and repeats they asked for are never repeats.");
    const history = ["2026-11-28", "2026-11-29", "2026-11-30"].map(dinner);
    const plan = ["2026-12-02", "2026-12-03", "2026-12-04"].map(dinner);
    const i = { household, plan, history, toScore: plan, changeable: [] };
    expect(scoreItems(i).items.find((x) => x.id === "VARIETY")!.text).not.toContain("Their staples");
    expect(familyText(i)).toContain("- Dinner: phulka and a sabzi");
  });
});
