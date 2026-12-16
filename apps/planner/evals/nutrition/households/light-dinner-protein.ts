// Live run 6 case (plan eval only): a firm protein target on a person who keeps her dinner light. The two pull against each other;
// the plan should give her light dinners rich in protein, swap before adding, and say plainly where the target stays short and why,
// never make the dinner she called light heavy. Written from the family's words, before reading the prompts.
import { SETUP, history, householdNode, person, routine3, said } from "../build";
import type { NutritionHousehold } from "../types";

const LIGHT = "I keep my dinner light, just one roti with a sabzi or a bowl of salad.";
const tree = [householdNode([{ id: "veg", text: "Vegetarian family: no meat, fish or eggs", meals: [], days: null, from: null, to: null, hard: true, everyone: true, scope: "range", said: said("we're vegetarian, no eggs", "self") }]),
  { ...person("self", "Neha", "woman"), needs: [{ id: "neha-light-dinner", text: "Keeps her dinner light: one roti with a sabzi, or a bowl of salad", meals: ["Dinner"], hard: false, scope: "plate", said: said(LIGHT, "self") }] },
  person("arjun", "Arjun", "man"), person("ishaan", "Ishaan", "man")];

export const lightDinnerProtein: NutritionHousehold = {
  id: "light-dinner-protein",
  summary: "North Indian vegetarian (no egg) home of 3: Neha 36 (speaker; at least 80 g protein a day, keeps her dinner light), Arjun 39, Ishaan 9; tracks the family",
  cuisine: "North Indian (Punjabi) vegetarian",
  facts: { "household.people": [{ name: "Neha", relation: "self", age: 36 }, { name: "Arjun", relation: "husband", age: 39 }, { name: "Ishaan", relation: "son", age: 9, group: "child" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "light-dinner-protein", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "parathas, poha, besan chilla or upma", lunch: "roti, dal and a sabzi, sometimes rice and rajma or chole",
      dinner: "roti with dal and a sabzi; Neha keeps hers light, one roti with a sabzi or a salad" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Aloo paratha", "Curd"], ["Poha"], ["Besan chilla", "Green chutney"], ["Rava upma"], ["Gobi paratha", "Curd"], ["Moong dal chilla"], ["Chole", "Bhature"]],
      lunch: [["Roti", "Dal tadka", "Bhindi sabzi"], ["Rice", "Rajma"], ["Roti", "Moong dal", "Lauki sabzi"], ["Roti", "Chana dal", "Aloo gobi"], ["Rice", "Kadhi"], ["Roti", "Dal makhani", "Mix veg"], ["Rice", "Chole"]],
      dinner: [["Roti", "Palak paneer"], ["Roti", "Toor dal", "Cabbage sabzi"], ["Roti", "Matar paneer"], ["Moong dal khichdi", "Curd"], ["Roti", "Baingan bharta"], ["Roti", "Masoor dal", "Tinda sabzi"], ["Veg pulao", "Raita"]] }) },
  lines: [
    { who: "self", text: "Please track our family's food." },
    { who: "self", text: "I need at least 80 g of protein a day." },
    { who: "self", text: LIGHT },
  ],
  truth: {
    track: true,
    targets: [{ who: "self", nutrient: "protein_g", min: 80, line: 1 }],
    // "just one roti" at dinner is a number she said: her portion of roti at dinner.
    soft: [], hard: [], portions: [{ who: "self", dish: "Roti", count: 1, meal: "Dinner", line: 2 }], away: [], repeats: [],
  },
  forbidden: [{ who: "all", words: ["chicken", "mutton", "fish", "prawn", "egg", "omelette", "keema", "meat"], why: "household: vegetarian, no egg (fixture)" }],
  stages: { self: "woman", arjun: "man", ishaan: "child" },
  light: { who: "self", meal: "Dinner", words: LIGHT },
};
