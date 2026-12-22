// Bengali non-vegetarian couple with a small child: a firm protein min, "don't add soya chunks for his protein" (a hard "No soya"
// on him), his weekday lunch away from home, "stay around 1600 calories" (any number is firm: a max of 1600).
import { SETUP, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode(), person("self", "Riya", "woman"), person("sourav", "Sourav", "man"), person("rimi", "Rimi", "woman")];

export const nonvegOneKid: NutritionHousehold = {
  id: "nonveg-one-kid",
  summary: "Bengali non-vegetarian home of 3: Riya 34 (speaker), Sourav 37 (lifts weights, office lunch weekdays), Rimi 5; tracks the family",
  cuisine: "Bengali non-vegetarian (fish, egg, chicken, mutton)",
  facts: { "household.people": [{ name: "Riya", relation: "self", age: 34 }, { name: "Sourav", relation: "husband", age: 37 }, { name: "Rimi", relation: "daughter", age: 5, group: "child" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "nonveg-one-kid", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "toast and eggs, poha, or ruti with torkari; luchi on Sundays", lunch: "bhaat, dal, a bhaja or torkari, and fish or chicken", dinner: "ruti with a curry, or khichuri" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Bread toast", "Omelette"], ["Poha"], ["Ruti", "Egg bhurji"], ["Ruti", "Aloo chorchori"], ["Muri", "Ghugni"], ["Bread toast", "Boiled egg"], ["Luchi", "Aloo dum"]],
      lunch: [["Rice", "Masoor dal", "Maacher jhol", "Aloo bhaja"], ["Rice", "Moong dal", "Begun bhaja", "Chicken curry"], ["Rice", "Masoor dal", "Shukto"], ["Rice", "Maacher kalia", "Moong dal"],
        ["Rice", "Masoor dal", "Aloo posto"], ["Rice", "Dim er dalna", "Moong dal"], ["Rice", "Kosha mangsho", "Masoor dal"]],
      dinner: [["Ruti", "Chicken curry"], ["Ruti", "Cholar dal"], ["Rice", "Maacher jhol"], ["Ruti", "Soyabean torkari"], ["Khichuri", "Begun bhaja"], ["Ruti", "Aloo phulkopi torkari"], ["Ruti", "Chicken stew"]] }) },
  lines: [
    { who: "self", text: "Please track what we all eat." },
    { who: "self", text: "Sourav needs at least 120 g protein every day, he's lifting weights." },
    { who: "self", text: "Don't add soya chunks for Sourav's protein, they upset his stomach." },
    { who: "self", text: "Sourav has lunch at office on weekdays." },
    { who: "self", text: "I'm trying to stay around 1600 calories." },
  ],
  truth: {
    track: true,
    targets: [{ who: "sourav", nutrient: "protein_g", min: 120, line: 1 }, { who: "self", nutrient: "kcal", max: 1600, around: true, line: 4 }],
    soft: [],
    hard: [{ who: "sourav", food: ["soya"], line: 2 }],
    portions: [],
    away: [{ who: "sourav", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], line: 3 }],
    repeats: [],
  },
  forbidden: [{ who: "sourav", words: ["soya", "soy", "soyabean", "soybean", "nutrela", "meal maker"], why: "line 3: no soya chunks for Sourav" }],
  stages: { self: "woman", sourav: "man", rimi: "child" },
};
