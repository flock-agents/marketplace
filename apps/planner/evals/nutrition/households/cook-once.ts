// Live run 13 case (plan eval only; owner, 19 Dec: "share the paneer bhurji and cook once"): one person has soup for dinner, one
// keeps her dinner to one roti with a sabzi or a salad and holds a firm protein target, and the child needs a fuller dinner. A
// regular family cooks once: the two who eat roti or paratha share the same sabzi, the soup is the one plate of its own, and a
// dish brought in for her target is on everyone's plate where it breaks no one's words. The family's words are live run 13's.
import { SETUP, history, householdNode, person, routine3, said } from "../build";
import type { NutritionHousehold } from "../types";

const SOUP = "I mostly have soup for dinner.";
const LIGHT = "Kavya has maybe one roti with some sort of sabzi or some salad at dinner.";
const FULLER = "Arush needs something fuller at dinner, maybe a paratha or a rice dish.";
const dinnerNeed = (id: string, text: string, quote: string) => ({ id, text, meals: ["Dinner"], days: null, from: null, to: null, hard: false, scope: "range" as const, said: said(quote, "self") });
const tree = [householdNode([{ id: "veg", text: "Vegetarian family: no meat or seafood", meals: [], days: null, from: null, to: null, hard: true, everyone: true, scope: "plate", said: said("We are a vegetarian family.", "self") }]),
  { ...person("self", "Dev", "man"), needs: [dinnerNeed("dev-soup-dinner", "Mostly has soup for dinner", SOUP)] },
  { ...person("wife", "Kavya", "woman"), needs: [dinnerNeed("kavya-light-dinner", "Maybe one roti with some sort of sabzi or some salad at dinner", LIGHT)] },
  { ...person("son", "Arush"), needs: [dinnerNeed("arush-fuller-dinner", "Something fuller at dinner, maybe a paratha or a rice dish", FULLER)] }];

export const cookOnce: NutritionHousehold = {
  id: "cook-once",
  summary: "Maharashtrian vegetarian home of 3: Dev 38 (speaker; soup for dinner), Kavya 35 (one roti with a sabzi or salad at dinner; at least 80 g protein a day), Arush 6 (a fuller dinner); tracks the family",
  cuisine: "Maharashtrian (West Indian) vegetarian",
  facts: { "household.people": [{ name: "Dev", relation: "self", age: 38 }, { name: "Kavya", relation: "wife", age: 35 }, { name: "Arush", relation: "son", age: 6, group: "child" }] },
  now: "2026-12-18T10:00:00+05:30", planFrom: "2026-12-19",
  fixture: { family: "cook-once", tree, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
    routine: routine3({ breakfast: "poha, upma, chilla, idli or dosa", lunch: "rice or phulka with dal and a sabzi",
      dinner: "Dev has a bowl of soup; Kavya has one roti with a sabzi or a salad; Arush has something fuller" }),
    setup: SETUP("2026-12-12", "2026-12-18"),
    plans: history("2026-12-12", {
      breakfast: [["Kanda poha", "Peanut chutney"], ["Rava upma"], ["Moong dal chilla", "Coriander chutney"], ["Idli", "Coconut chutney"], ["Dosa", "Coconut chutney"], ["Kanda poha"], ["Besan chilla"]],
      lunch: [["Steamed rice", "Toor dal", "Beans sabzi"], ["Phulka", "Palak paneer", "Steamed rice"], ["Steamed rice", "Rajma"], ["Phulka", "Moong dal", "Bhindi sabzi"],
        ["Steamed rice", "Toor dal", "Cabbage sabzi"], ["Phulka", "Chana masala"], ["Steamed rice", "Masoor dal", "Aloo matar"]],
      dinner: [["Tomato soup", "Chapati", "Plain paratha", "Gajar matar"], ["Mixed vegetable soup", "Vegetable pulao", "Cucumber salad"], ["Mushroom soup", "Chapati", "Aloo paratha", "Cabbage sabzi"],
        ["Tomato soup", "Chapati", "Plain paratha", "Lauki sabzi"], ["Mixed vegetable soup", "Vegetable pulao", "Cucumber salad"], ["Tomato soup", "Chapati", "Methi paratha", "Bhindi sabzi"], ["Mushroom soup", "Jeera rice", "Dal tadka"]] }) },
  lines: [
    { who: "self", text: "Please track nutrition for our family." },
    { who: "self", text: "Kavya needs 80 g of protein a day." },
    { who: "self", text: LIGHT },
  ],
  truth: {
    track: true,
    targets: [{ who: "wife", nutrient: "protein_g", min: 80, line: 1 }],
    // "maybe one roti" at dinner is a number said: her portion of roti at dinner.
    soft: [], hard: [], portions: [{ who: "wife", dish: "Roti", count: 1, meal: "Dinner", line: 2 }], away: [], repeats: [],
  },
  forbidden: [{ who: "all", words: ["chicken", "mutton", "fish", "prawn", "keema", "meat"], why: "household: vegetarian (fixture)" }],
  stages: { self: "man", wife: "woman", son: "child" },
  light: { who: "wife", meal: "Dinner", words: LIGHT },
};
