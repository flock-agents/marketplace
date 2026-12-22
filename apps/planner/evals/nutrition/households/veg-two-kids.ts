// North Indian vegetarian (no egg) home, two children and the grandfather; the family's tracking switched on: a firm carbs max on
// a diabetic elder, a soft "more protein" on a teen, "don't give him paneer for protein" (a hard "No paneer" on the teen), an
// elder's portion at one meal; everyone else told their numbers only (no target, no wish).
import { SETUP, hardNeed, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode([hardNeed("vegetarian", "Vegetarian: no meat or fish", "we are vegetarian", "Neha"), hardNeed("no-eggs", "No eggs at home", "no eggs in the house", "Neha")]),
  person("self", "Neha", "woman"), person("rohit", "Rohit", "man"), person("kabir", "Kabir", "man"), person("isha", "Isha", "woman"), person("dadaji", "Dadaji", "man")];

export const vegTwoKids: NutritionHousehold = {
  id: "veg-two-kids",
  summary: "North Indian vegetarian (no egg) home of 5: Neha 40 (speaker), Rohit 43, Kabir 14, Isha 9, Dadaji 74 (diabetic grandfather); tracks the family",
  cuisine: "North Indian (Punjabi/Delhi) vegetarian",
  facts: { "household.people": [{ name: "Neha", relation: "self", age: 40 }, { name: "Rohit", relation: "husband", age: 43 }, { name: "Kabir", relation: "son", age: 14, group: "child" }, { name: "Isha", relation: "daughter", age: 9, group: "child" }, { name: "Dadaji", relation: "father-in-law", age: 74, group: "elder" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "veg-two-kids", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "paratha, poha or chilla", lunch: "phulka, dal, a sabzi and rice", dinner: "phulka with a sabzi and dal, or khichdi or pulao" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Aloo paratha", "Curd"], ["Poha"], ["Besan chilla", "Green chutney"], ["Moong dal chilla"], ["Paneer paratha", "Curd"], ["Vegetable dalia"], ["Poori", "Aloo sabzi"]],
      lunch: [["Phulka", "Dal tadka", "Bhindi sabzi", "Rice"], ["Phulka", "Rajma", "Rice"], ["Phulka", "Chole", "Jeera rice"], ["Phulka", "Kadhi", "Rice"], ["Phulka", "Moong dal", "Lauki sabzi"],
        ["Phulka", "Dal makhani", "Aloo gobi"], ["Phulka", "Toor dal", "Palak paneer"]],
      dinner: [["Phulka", "Mix veg", "Dal tadka"], ["Vegetable khichdi", "Curd"], ["Phulka", "Paneer bhurji"], ["Phulka", "Aloo matar"], ["Vegetable pulao", "Boondi raita"], ["Phulka", "Baingan bharta", "Moong dal"], ["Phulka", "Chana masala"]] }) },
  lines: [
    { who: "self", text: "Track nutrition for the whole family." },
    { who: "self", text: "Dadaji is diabetic, keep his carbs under 130 g a day." },
    { who: "self", text: "Kabir needs more protein, he plays football every evening." },
    { who: "self", text: "Don't give Kabir paneer for protein, it upsets his stomach." },
    { who: "self", text: "Dadaji eats only 2 phulkas at lunch." },
  ],
  truth: {
    track: true,
    targets: [{ who: "dadaji", nutrient: "carbs_g", max: 130, line: 1 }],
    soft: [{ who: "kabir", nutrient: "protein_g", words: "more protein", line: 2 }],
    hard: [{ who: "kabir", food: ["paneer"], line: 3 }],
    portions: [{ who: "dadaji", dish: "Phulka", count: 2, meal: "Lunch", line: 4 }],
    away: [], repeats: [],
  },
  forbidden: [
    { who: "all", words: ["chicken", "mutton", "fish", "prawn", "keema", "meat", "egg", "anda", "omelette"], why: "household: vegetarian, no eggs (fixture)" },
    { who: "kabir", words: ["paneer", "cottage cheese"], why: "line 4: don't give Kabir paneer" },
  ],
  stages: { self: "woman", rohit: "man", kabir: "teen boy", isha: "child", dadaji: "elder" },
};
