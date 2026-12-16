// Tamil vegetarian home, one child and the grandmother; the family's tracking switched on: a portion correction ("3 idlis"), a
// portion with a meal, a soft need on the child, a firm carbs max on the elder, kids' portions by stage (child below the adults).
import { SETUP, hardNeed, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode([hardNeed("vegetarian", "Vegetarian family: no meat, fish or eggs", "we are pure vegetarian, no egg also", "Meena")]),
  person("self", "Meena", "woman"), person("ravi", "Ravi", "man"), person("anu", "Anu", "woman"), person("paati", "Paati", "woman")];

export const vegOneKid: NutritionHousehold = {
  id: "veg-one-kid",
  summary: "Tamil vegetarian (no egg) home of 4: Meena 38 (speaker), Ravi 41, Anu 7, Paati 70 (grandmother); tracks the family",
  cuisine: "Tamil (South Indian) vegetarian",
  facts: { "household.people": [{ name: "Meena", relation: "self", age: 38 }, { name: "Ravi", relation: "husband", age: 41 }, { name: "Anu", relation: "daughter", age: 7, group: "child" }, { name: "Paati", relation: "mother-in-law", age: 70, group: "elder" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "veg-one-kid", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "idli, dosa, pongal or upma with sambar or chutney", lunch: "rice with sambar, rasam or kuzhambu, a poriyal and curd", dinner: "dosa, idli, chapati or curd rice" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Idli", "Sambar", "Coconut chutney"], ["Dosa", "Sambar"], ["Ven pongal", "Coconut chutney"], ["Rava upma", "Coconut chutney"], ["Idli", "Tomato chutney"], ["Rava dosa", "Sambar"], ["Poori", "Potato masala"]],
      lunch: [["Rice", "Sambar", "Beans poriyal", "Curd"], ["Rice", "Rasam", "Cabbage poriyal", "Curd"], ["Rice", "Mor kuzhambu", "Carrot poriyal"], ["Lemon rice", "Potato fry", "Curd"],
        ["Rice", "Vatha kuzhambu", "Keerai kootu"], ["Rice", "Sambar", "Avial", "Curd"], ["Bisi bele bath", "Curd"]],
      dinner: [["Dosa", "Tomato chutney"], ["Chapati", "Vegetable kurma"], ["Idli", "Sambar"], ["Curd rice", "Lemon pickle"], ["Adai", "Avial"], ["Dosa", "Sambar"], ["Uttapam", "Coconut chutney"]] }) },
  lines: [
    { who: "self", text: "Please track our family's food." },
    { who: "self", text: "Anu eats 3 idlis, not 2." },
    { who: "self", text: "Paati only has 1 dosa at night." },
    { who: "self", text: "Anu should be getting more fibre." },
    { who: "self", text: "Paati's doctor said keep her carbs under 150 g a day." },
  ],
  truth: {
    track: true,
    targets: [{ who: "paati", nutrient: "carbs_g", max: 150, line: 4 }],
    soft: [{ who: "anu", nutrient: "fibre_g", words: "more fibre", line: 3 }],
    hard: [],
    portions: [{ who: "anu", dish: "Idli", count: 3, line: 1 }, { who: "paati", dish: "Dosa", count: 1, meal: "Dinner", line: 2 }],
    away: [], repeats: [],
  },
  forbidden: [{ who: "all", words: ["chicken", "mutton", "fish", "meen", "prawn", "egg", "omelette", "keema", "meat"], why: "household: vegetarian, no egg (fixture)" }],
  stages: { self: "woman", ravi: "man", anu: "child", paati: "elder" },
};
