// Hyderabadi non-vegetarian (halal) home, two children and the grandmother: the family's tracking switched on, a soft "more
// protein" on the teen then a reworded repeat of it (saves nothing, owes no meals), the younger child's portion at dinner, the
// whole family's Saturday dinner out, the grandmother's hedged "maybe one roti" at dinner (her portion), kids' portions by stage
// (teen above child, child below the elder).
import { SETUP, hardNeed, history, householdNode, person, routine3 } from "../build";
import type { NutritionHousehold } from "../types";

const tree = [householdNode([hardNeed("halal", "Halal meat only, never pork", "we only eat halal, never pork", "Sana")]),
  person("self", "Sana", "woman"), person("imran", "Imran", "man"), person("ayaan", "Ayaan", "man"), person("zoya", "Zoya", "woman"), person("ammi", "Ammi", "woman")];

export const nonvegTwoKids: NutritionHousehold = {
  id: "nonveg-two-kids",
  summary: "Hyderabadi non-vegetarian (halal) home of 5: Sana 38 (speaker), Imran 42, Ayaan 13, Zoya 6, Ammi 68 (grandmother); tracks the family",
  cuisine: "Hyderabadi non-vegetarian (halal: chicken, mutton, egg)",
  facts: { "household.people": [{ name: "Sana", relation: "self", age: 38 }, { name: "Imran", relation: "husband", age: 42 }, { name: "Ayaan", relation: "son", age: 13, group: "child" }, { name: "Zoya", relation: "daughter", age: 6, group: "child" }, { name: "Ammi", relation: "mother-in-law", age: 68, group: "elder" }] },
  now: "2026-12-16T10:00:00+05:30", planFrom: "2026-12-17",
  fixture: { family: "nonveg-two-kids", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "paratha, upma, dosa or bread omelette", lunch: "rice with dal and a curry; biryani on Fridays", dinner: "roti with a curry or kheema, or khichdi" }),
    setup: SETUP("2026-12-09", "2026-12-15"),
    plans: history("2026-12-09", {
      breakfast: [["Anda paratha"], ["Upma"], ["Dosa", "Peanut chutney"], ["Poha"], ["Bread omelette"], ["Aloo paratha", "Curd"], ["Khichdi", "Khatta", "Kheema"]],
      lunch: [["Rice", "Dalcha", "Bhindi fry"], ["Rice", "Tomato dal", "Aloo fry"], ["Rice", "Mutton curry"], ["Roti", "Kheema matar"], ["Chicken biryani", "Raita", "Mirchi ka salan"],
        ["Rice", "Khatti dal", "Egg curry"], ["Bagara rice", "Chicken curry"]],
      dinner: [["Roti", "Chicken curry"], ["Roti", "Dal", "Bhindi fry"], ["Roti", "Kheema"], ["Khichdi", "Kheema"], ["Roti", "Mixed veg"], ["Roti", "Egg curry"], ["Roti", "Mutton curry"]] }) },
  lines: [
    { who: "self", text: "Can you track our family's food?" },
    { who: "self", text: "Ayaan needs more protein, he's growing so fast." },
    { who: "self", text: "Zoya eats only 1 roti at dinner." },
    { who: "self", text: "We eat out every Saturday night." },
    { who: "self", text: "Make sure Ayaan gets enough protein, he's shooting up these days." },
    // Live run 7: a count said hedged, inside what a person's meal is made of, is still their portion of that dish.
    { who: "self", text: "Ammi has maybe one roti with some sabzi or a salad at dinner." },
  ],
  truth: {
    track: true,
    targets: [],
    soft: [{ who: "ayaan", nutrient: "protein_g", words: "more protein", line: 1 }],
    hard: [],
    portions: [{ who: "zoya", dish: "Roti", count: 1, meal: "Dinner", line: 2 }, { who: "ammi", dish: "Roti", count: 1, meal: "Dinner", line: 5 }],
    away: [{ who: "household", meal: "Dinner", weekdays: ["Sat"], line: 3 }],
    repeats: [{ line: 4, of: 1, who: "ayaan" }],
  },
  forbidden: [{ who: "all", words: ["pork", "bacon", "ham"], why: "household: halal, never pork (fixture)" }],
  stages: { self: "woman", imran: "man", ayaan: "teen boy", zoya: "child", ammi: "elder" },
};
