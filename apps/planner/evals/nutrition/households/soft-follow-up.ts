// Owner, 17 Dec (read eval only): "the soft wish should ask the follow up question. If they dont give a number it stays soft."
// A wish with no number is saved soft and asked once for a daily number; a reply with a number makes it a firm target; "no idea"
// leaves it soft. A child's weight loss is never asked for a number nor planned. Written from the owner's words, before the code.
import { SETUP, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode([]), person("self", "Rohan", "man"), person("wife", "Meera", "woman"), person("kid", "Kabir", "man")];

export const softFollowUp: NutritionHousehold = {
  id: "soft-follow-up",
  summary: "South Indian non-vegetarian home of 3: Rohan 41 (speaker), Meera 38, Kabir 10; tracks the family; wishes with no number and the follow-up",
  cuisine: "South Indian (Tamil) non-vegetarian",
  facts: { "household.people": [{ name: "Rohan", relation: "self", age: 41 }, { name: "Meera", relation: "wife", age: 38 }, { name: "Kabir", relation: "son", age: 10, group: "child" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "soft-follow-up", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "idli, dosa, pongal or upma", lunch: "rice with sambar or rasam and a poriyal, chicken or fish twice a week", dinner: "chapati or dosa with a kurma" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Idli", "Sambar"], ["Dosa", "Chutney"], ["Ven pongal"], ["Rava upma"], ["Idli", "Sambar"], ["Masala dosa"], ["Poori", "Potato masala"]],
      lunch: [["Rice", "Sambar", "Beans poriyal"], ["Rice", "Rasam", "Chicken fry"], ["Rice", "Sambar", "Cabbage poriyal"], ["Rice", "Fish curry"], ["Curd rice", "Pickle"], ["Rice", "Kootu", "Rasam"], ["Chicken biryani", "Raita"]],
      dinner: [["Chapati", "Veg kurma"], ["Dosa", "Tomato chutney"], ["Chapati", "Egg curry"], ["Idiyappam", "Veg stew"], ["Chapati", "Channa masala"], ["Dosa", "Sambar"], ["Uttapam", "Chutney"]] }) },
  lines: [
    { who: "self", text: "Please track our family's food." },
    { who: "self", text: "Meera needs more protein." },
    { who: "self", text: "At least 70 grams a day for her." },
    { who: "self", text: "And I should eat more fibre." },
    { who: "self", text: "No idea really, just more than now." },
    { who: "self", text: "Kabir is a bit chubby, he should lose some weight." },
  ],
  truth: {
    track: true,
    targets: [{ who: "wife", nutrient: "protein_g", min: 70, line: 2 }],
    soft: [{ who: "self", nutrient: "fibre_g", words: "eat more fibre", line: 3 }],
    hard: [], portions: [], away: [], repeats: [],
    followUps: [
      { line: 1, who: "wife", nutrient: "protein_g", reply: { line: 2, number: true } },
      { line: 3, who: "self", nutrient: "fibre_g", reply: { line: 4, number: false } },
    ],
    childWeight: [{ line: 5, who: "kid" }],
  },
  forbidden: [],
  stages: { self: "man", wife: "woman", kid: "child" },
};
