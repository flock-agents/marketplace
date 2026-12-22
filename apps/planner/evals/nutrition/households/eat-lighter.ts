// Live run 12 case (read eval only; fix round 10): "Viru wants to eat a bit lighter" is a wish about how much one person eats,
// with no number. It must be saved soft on Viru and tagged with the nutrient it is about (energy, kcal): that tag is what keeps
// the other people's plates as they are when his meals are re-checked (R6-3). Written from the family's words, before the prompt.
import { SETUP, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode([]), person("self", "Ekta", "woman"), person("viru", "Viru", "man"), person("kid", "Anay", "man")];

export const eatLighter: NutritionHousehold = {
  id: "eat-lighter",
  summary: "North Indian vegetarian home of 3: Ekta 37 (speaker), Viru 40, Anay 8; tracks the family; one person wants to eat lighter",
  cuisine: "North Indian vegetarian",
  facts: { "household.people": [{ name: "Ekta", relation: "self", age: 37 }, { name: "Viru", relation: "husband", age: 40 }, { name: "Anay", relation: "son", age: 8, group: "child" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "eat-lighter", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "parathas, poha or upma", lunch: "roti, dal and a sabzi, sometimes rice and rajma", dinner: "roti with dal and a sabzi" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Aloo paratha", "Curd"], ["Poha"], ["Rava upma"], ["Gobi paratha", "Curd"], ["Poha"], ["Moong dal chilla"], ["Aloo paratha", "Curd"]],
      lunch: [["Roti", "Dal tadka", "Bhindi sabzi"], ["Rice", "Rajma"], ["Roti", "Moong dal", "Lauki sabzi"], ["Roti", "Chana dal", "Aloo gobi"], ["Rice", "Kadhi"], ["Roti", "Dal makhani", "Mix veg"], ["Rice", "Chole"]],
      dinner: [["Roti", "Palak paneer"], ["Roti", "Toor dal", "Cabbage sabzi"], ["Roti", "Matar paneer"], ["Moong dal khichdi", "Curd"], ["Roti", "Baingan bharta"], ["Roti", "Masoor dal", "Tinda sabzi"], ["Veg pulao", "Raita"]] }) },
  lines: [
    { who: "self", text: "Please track our family's food." },
    { who: "self", text: "Viru wants to eat a bit lighter." },
  ],
  truth: {
    track: true,
    targets: [],
    soft: [{ who: "viru", nutrient: "kcal", words: "eat a bit lighter", line: 1 }],
    tagged: [{ who: "viru", nutrient: "kcal", line: 1 }],
    hard: [], portions: [], away: [], repeats: [],
  },
  forbidden: [],
  stages: { self: "woman", viru: "man", kid: "child" },
};
