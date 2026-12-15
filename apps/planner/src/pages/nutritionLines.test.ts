import { describe, expect, it } from "bun:test";
import { dayTotalLines, firstMealIds, mealNumberLines, trackedNames } from "./nutritionLines";

const n = (kcal: number, protein_g: number, carbs_g: number, fibre_g: number) => ({ kcal, protein_g, carbs_g, fat_g: 9.4, fibre_g });
const plates = [
  { who: "self", date: "2026-12-16", meal: "Breakfast", numbers: n(419.6, 14.38, 60.2, 5.51), unknown: [] },
  { who: "wife", date: "2026-12-16", meal: "Breakfast", numbers: n(300, 9, 45, 4), unknown: ["Chutney"] },
  { who: "self", date: "2026-12-16", meal: "Lunch", numbers: n(600, 20, 80, 8), unknown: [] },
];
const names = { self: "Asha", wife: "Nila" };

describe("the Week page's nutrition lines (owner, 15 Dec: in front of the meal, not a footnote)", () => {
  it("one line per tracked person on the meal, whole numbers, no fat, no aims; partial said after the name", () => {
    expect(mealNumberLines(plates, "2026-12-16", "breakfast", names)).toEqual([
      "Asha · 420 kcal · 14 g protein · 60 g carbs · 6 g fibre",
      "Nila (partial) · 300 kcal · 9 g protein · 45 g carbs · 4 g fibre"]);
    expect(mealNumberLines(plates, "2026-12-16", "Dinner", names)).toEqual([]);
    expect(mealNumberLines([], "2026-12-16", "Lunch", names)).toEqual([]);
  });
  it("the day's totals with their aims, one line per tracked person", () => {
    const day = [{ who: "self", name: "Asha", numbers: n(1650.4, 52.2, 210, 24), meals: {}, partial: false, targets: [{ id: "p", nutrient: "protein_g" as const, min: 70, said: { quote: "" } }] }];
    expect(dayTotalLines(day as never)).toEqual(["Day total: Asha · 1650 kcal · 52 g protein (aim ≥70 g protein) · 210 g carbs · 24 g fibre"]);
    expect(dayTotalLines(undefined)).toEqual([]);
    expect(trackedNames([{ nutrition: day as never }, {}])).toEqual({ self: "Asha" });
  });
  it("the day's totals go on its first meal by the slots' order", () => {
    const meals = [{ id: "l", date: "2026-12-16", slot: "Lunch" }, { id: "b", date: "2026-12-16", slot: "Breakfast" }, { id: "d", date: "2026-12-17", slot: "Dinner" }];
    expect([...firstMealIds(meals, ["Breakfast", "Lunch", "Dinner"])].sort()).toEqual(["b", "d"]);
  });
});
