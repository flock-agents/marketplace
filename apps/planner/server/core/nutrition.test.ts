import { describe, expect, test } from "bun:test";
import { convert, dayNumbers, gapText, nutritionFindings, plateNumbers, portionChangeNote, portionLines, servingsOf, withMealPortions, targetGaps, tracked, type DishNumbers, type NutritionTarget, type Portion } from "./nutrition";
import type { Household, Need, PlannedMeal, TreeNode } from "./types";

const n = (kcal: number, protein_g: number, carbs_g: number, fat_g: number, fibre_g: number) => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });
const book: Record<string, DishNumbers> = {
  phulka: { unit: "piece", per: n(70, 2.5, 15, 0.4, 2), from: "model" },
  roti: { unit: "piece", per: n(80, 3, 16, 1, 2), from: "model" },
  "toor dal": { unit: "katori", per: n(150, 9, 22, 3, 4), from: "model" },
  poha: { unit: "katori", per: n(250, 5, 45, 6, 3), from: "model" },
  idli: { unit: "piece", per: n(40, 2, 8, 0.2, 1), from: "model" },
  tea: { unit: "cup", per: n(30, 1, 4, 1, 0), from: "model" },
  sugar: { unit: "tsp", per: n(20, 0, 5, 0, 0), from: "model" },
  "boiled eggs": { unit: "piece", per: n(70, 6, 0.5, 5, 0), from: "model" },
};
const numbersOf = (d: string) => book[d.toLowerCase().replace(/^(four|\d+)\s+/, "")] ?? null;

const person = (id: string, extra: Partial<TreeNode> = {}): TreeNode => ({ id, kind: "person", name: id, parent: null, about: [], needs: [], said: [], presence: { usuallyHome: true }, ...extra });
const portions: Portion[] = [
  { dish: "Phulka", count: 3, by: "model" }, { dish: "Toor dal", count: 1, by: "model" }, { dish: "Poha", count: 1, by: "model" },
  { dish: "Roti", meal: "Dinner", count: 3, by: "family" },
];
/** Tracking is the family's switch (owner, 16 Dec): on unless `dad` says `nutrition: { on: false }`, kept on the household node. */
const house = ({ nutrition, ...dad }: Partial<TreeNode> = {}, where: Household["routine"]["where"] = []): Household => ({
  tree: [
    { id: "hh", kind: "household", name: "Home", parent: null, about: [], needs: [], said: [], presence: { usuallyHome: true }, nutrition: { on: nutrition?.on ?? true } },
    person("dad", { portions, ...dad }),
    person("appa", { portions: [{ dish: "Paratha", count: 2, by: "family" }] }),
    person("mom"),
    { id: "parents", kind: "group", name: "Parents", parent: null, about: [], needs: [], said: [], presence: { usuallyHome: true } },
  ],
  routine: { meals: [], where, cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: { plate: 2, need: 0.5, effort: 2, variety: 2, why: [] },
});
const meal = (date: string, m: string, plates: Record<string, string[]>, status: PlannedMeal["status"] = "cook"): PlannedMeal =>
  ({ date, meal: m, status, dishes: [...new Set(Object.values(plates).flat())], plates: Object.entries(plates).map(([who, dishes]) => ({ who, dishes })) });
const dad = (h: Household) => h.tree.find((x) => x.id === "dad")!;
const nums = (d: string): DishNumbers => book[d];

describe("nutrition math", () => {
  test("tracking is the family's switch: on, every person's plate is counted; off, nobody's (owner, 16 Dec)", () => {
    const h = house();
    const lunch = [meal("2026-12-15", "Lunch", { dad: ["Phulka", "Toor dal"], appa: ["Paratha"], mom: ["Phulka"] })];
    const r = plateNumbers(lunch, h, numbersOf);
    expect(r.map((x) => [x.who, x.unknown])).toEqual([["dad", []], ["appa", ["Paratha"]], ["mom", ["Phulka"]]]);
    expect(r[0].numbers.kcal).toBeCloseTo(360);
    expect(r[0].numbers.protein_g).toBeCloseTo(16.5);
    expect(tracked(h).map((p) => p.id)).toEqual(["dad", "appa", "mom"]);
    const off = house({ nutrition: { on: false } });
    expect([tracked(off), plateNumbers(lunch, off, numbersOf)]).toEqual([[], []]);
    // A house that never turned it on: off.
    expect(tracked({ ...h, tree: h.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: undefined } : n)) })).toEqual([]);
  });
  // Round 7 S5: code reads no count from a dish's name ("Five spice chicken", "Two-egg omelette"); the numbers read answers per one
  // of the servings a name gives and puts that count in the person's portion.
  test("servings: a count in a dish name is the model's portion, never code's", async () => {
    const h = house({ portions: [{ dish: "Boiled eggs", count: 2, by: "family" }] });
    // The dish key leaves the name's count out: their own count of the dish is the one used; with no row, not counted yet.
    expect(servingsOf("Four boiled eggs", nums("boiled eggs"), "Lunch", dad(h), [])).toBe(2);
    expect(servingsOf("Four boiled eggs", nums("boiled eggs"), "Lunch", dad(house()), [])).toBeNull();
    expect(servingsOf("Five spice chicken", nums("idli"), "Lunch", dad(house({ portions: [{ dish: "Five spice chicken", count: 1, by: "model" }] })), [])).toBe(1);
    const { NUMBERS_SYSTEM } = await import("./numbers");
    expect(NUMBERS_SYSTEM).toContain(`A name that gives a count of servings ("Four boiled eggs", never "Two-egg omelette" or "Five spice chicken"): answer per one of them.`);
    expect(NUMBERS_SYSTEM.replace(/\s+/g, " ")).toContain("A count of servings the dish's name gives is that count.");
  });
  test("servings: a weight or volume in a dish name is never a count (owner, 15 Dec)", () => {
    const h = house({ portions: [{ dish: "100 g roasted soybeans", count: 1, by: "model" }] });
    const soy: DishNumbers = { unit: "katori", per: n(450, 38, 30, 20, 10), from: "model" };
    // never a count: the person's portion of the dish decides, and with none it is not counted yet (round 6)
    expect(servingsOf("100 g roasted soybeans", soy, "Lunch", dad(h), [])).toBe(1);
    expect(servingsOf("200g paneer bhurji", soy, "Lunch", dad(h), [])).toBeNull();
    expect(servingsOf("2 cups poha", nums("poha"), "Breakfast", dad(h), [])).toBeNull();
    expect(servingsOf("Half a bowl of toor dal", nums("toor dal"), "Lunch", dad(h), [])).toBeNull();
    expect(servingsOf("250 ml lassi", nums("tea"), "Lunch", dad(h), [])).toBeNull();
    // and the plan's numbers stay sane: one bowl, not 100
    const r = plateNumbers([meal("2026-12-16", "Lunch", { dad: ["100 g roasted soybeans"] })], h, () => soy);
    expect(r[0].numbers.kcal).toBe(450);
  });
  test("the plan and revise prompts keep amounts out of dish names", async () => {
    const { PLAN_SYSTEM, REVISE_SYSTEM } = await import("./plan");
    for (const s of [PLAN_SYSTEM, REVISE_SYSTEM]) expect(s).toContain("Never a weight or volume in a dish name");
  });
  test("servings (round 6): the dish at this meal, then at no meal, then at another meal, then a need's count, else none", () => {
    const h = house();
    expect(servingsOf("Roti", nums("roti"), "Dinner", dad(h), [])).toBe(3);
    // T2 (owner AFK ruling, 17 Dec): a count the family said for one meal holds only at that meal; elsewhere the stage default.
    expect(servingsOf("Roti", nums("roti"), "Lunch", dad(h), [])).toBeNull();
    const staged = house({ portions: [...portions, { dish: "Roti", count: 2.5, by: "model" }] });
    expect(servingsOf("Roti", nums("roti"), "Lunch", dad(staged), [])).toBe(2.5);
    expect(servingsOf("Roti", nums("roti"), "Dinner", dad(staged), [])).toBe(3);
    // A model row for another meal is still the person's portion of that dish.
    const other = house({ portions: [{ dish: "Roti", meal: "Dinner", count: 2, by: "model" }] });
    expect(servingsOf("Roti", nums("roti"), "Lunch", dad(other), [])).toBe(2);
    const h2 = house({ portions: [...portions, { dish: "Roti", count: 2, by: "family" }] });
    expect(servingsOf("Roti", nums("roti"), "Lunch", dad(h2), [])).toBe(2);
    expect(servingsOf("Roti", nums("roti"), "Dinner", dad(h2), [])).toBe(3);
    // A count for one dish never carries over to another dish of the same sort (owner, 16 Dec).
    expect(servingsOf("Aloo paratha", nums("roti"), "Lunch", dad(h2), [])).toBeNull();
    // A stored row from before (a food kind, no dish) is ignored.
    expect(servingsOf("Phulka", nums("phulka"), "Lunch", dad(house({ portions: [{ kind: "bread", count: 3, by: "model" } as never] })), [])).toBeNull();
  });
  test("servings: family beats model at the same level", () => {
    const h = house({ portions: [{ dish: "Phulka", count: 3, by: "model" }, { dish: "Phulka", count: 4, by: "family" }] });
    expect(servingsOf("Phulka", nums("phulka"), "Lunch", dad(h), [])).toBe(4);
  });
  test("servings: volume converts", () => {
    const h = house({ portions: [{ dish: "Toor dal", count: 1, unit: "cup", by: "family" }] });
    expect(servingsOf("Toor dal", nums("toor dal"), "Lunch", dad(h), [])).toBeCloseTo(1.333, 3);
    const h2 = house({ portions: [{ dish: "Phulka", count: 1, unit: "cup", by: "family" }, { dish: "Phulka", count: 3, by: "model" }] });
    expect(servingsOf("Phulka", nums("phulka"), "Lunch", dad(h2), [])).toBe(3);
    expect(convert(2, "piece", "cup")).toBeNull();
    expect(convert(3, "tsp", "tbsp")).toBe(1);
  });
  test("extras add to the plate", () => {
    const h = house({ portions: [{ dish: "Tea", count: 1, by: "model" }, { dish: "Tea", extra: "Sugar", meal: "Breakfast", count: 2, unit: "tsp", by: "family" }] });
    Object.assign(h.tree.find((x) => x.id === "mom")!, { portions: [{ dish: "Tea", count: 1, by: "model" }] });
    const r = plateNumbers([meal("2026-12-15", "Breakfast", { dad: ["Tea"], mom: ["Tea"] })], h, numbersOf);
    const d = r.find((x) => x.who === "dad")!, m = r.find((x) => x.who === "mom")!;
    expect(d.numbers.kcal).toBeCloseTo(30 + 40);
    expect(d.numbers.carbs_g).toBeCloseTo(4 + 10);
    expect(m.numbers.kcal).toBeCloseTo(30);
  });
  test("with tracking off, a person with counts gets no numbers", () => {
    expect(plateNumbers([meal("2026-12-15", "Lunch", { appa: ["Paratha"] })], house({ nutrition: { on: false } }), numbersOf)).toEqual([]);
  });
  test("servings: portion need beats default", () => {
    const need: Need = { id: "n1", text: "3 idli", meals: [], hard: false, said: { quote: "" }, shape: { include: [{ dish: "Idli" }], count: 3 } };
    expect(servingsOf("Idli", nums("idli"), "Breakfast", person("x"), [need])).toBe(3);
    expect(servingsOf("Idli", nums("idli"), "Breakfast", person("x"), [])).toBeNull();
  });
  test("unknown dish is listed, not zero; so is a dish with numbers and no portion yet (round 6, never a silent 1)", () => {
    const r = plateNumbers([meal("2026-12-15", "Lunch", { dad: ["Phulka", "Mystery curry", "Idli"] })], house(), numbersOf);
    expect(r[0].unknown).toEqual(["Mystery curry", "Idli"]);
    expect(dayNumbers(r)[0].partial).toBe(true);
  });
  test("away meals are not counted and not partial", () => {
    const h = house({}, [{ who: "dad", meal: "Lunch", weekdays: ["Tue"], where: "out" }]);
    const plan = [meal("2026-12-15", "Breakfast", { dad: ["Poha"] }), meal("2026-12-15", "Lunch", { dad: ["Phulka"] }), meal("2026-12-15", "Dinner", { dad: ["Poha"] })];
    const days = dayNumbers(plateNumbers(plan, h, numbersOf));
    expect(days).toHaveLength(1);
    expect(Object.keys(days[0].meals).sort()).toEqual(["Breakfast", "Dinner"]);
    expect(days[0].partial).toBe(false);
    expect(plateNumbers([meal("2026-12-15", "Lunch", { dad: ["Mystery"] }, "eat_out")], house(), numbersOf)).toEqual([]);
  });
  test("group plate never tracked", () => {
    expect(plateNumbers([meal("2026-12-15", "Lunch", { parents: ["Poha"] })], house(), numbersOf)).toEqual([]);
  });
  test("absent all day", () => {
    const h = house({ presence: { usuallyHome: true, away: [{ from: "2026-12-16", to: "2026-12-16" }] } });
    const plan = [meal("2026-12-16", "Breakfast", { dad: ["Poha"] }), meal("2026-12-16", "Dinner", { dad: ["Poha"] })];
    expect(dayNumbers(plateNumbers(plan, h, numbersOf))).toEqual([]);
  });
});

describe("target gaps", () => {
  const side = (protein_g: number, carbs_g: number): DishNumbers => ({ unit: "katori", per: n(100, protein_g, carbs_g, 1, 1), from: "model" });
  const gbook: Record<string, DishNumbers> = { a: side(7, 50), b: side(19, 70), c: side(13, 65) };
  const gof = (d: string) => gbook[d.toLowerCase()] ?? null;
  const target = (t: Partial<NutritionTarget>): NutritionTarget => ({ id: "t1", nutrient: "protein_g", said: { quote: "70 g protein" }, ...t });
  const day = [meal("2026-12-15", "Breakfast", { dad: ["A"] }), meal("2026-12-15", "Lunch", { dad: ["B"] }), meal("2026-12-15", "Dinner", { dad: ["C"] })];
  const hh = (t: NutritionTarget) => house({ name: "Dad", targets: [t], portions: ["A", "B", "C"].map((dish) => ({ dish, count: 1, by: "model" as const })) });

  // Live run 12 (fix round 9, item 6): 79.8 g read "Aim met · 80 of 80 g" on the page and "0 g to go" in still_short. One rule:
  // the day's value is compared as shown, rounded.
  test("a day judged on its value as shown: 38.8 g meets 39 g, misses 40 g", () => {
    const of = (d: string) => (d.toLowerCase() === "a" ? side(6.8, 50) : gof(d));
    expect(targetGaps(dayNumbers(plateNumbers(day, hh(target({ min: 39 })), of)), hh(target({ min: 39 })), day)).toEqual([]);
    expect(targetGaps(dayNumbers(plateNumbers(day, hh(target({ min: 40 })), of)), hh(target({ min: 40 })), day)).toHaveLength(1);
    expect(targetGaps(dayNumbers(plateNumbers(day, hh(target({ max: 38 })), of)), hh(target({ max: 38 })), day)).toHaveLength(1);
    expect(targetGaps(dayNumbers(plateNumbers(day, hh(target({ max: 39 })), of)), hh(target({ max: 39 })), day)).toEqual([]);
  });

  test("targetGaps min", () => {
    const h = hh(target({ min: 60 }));
    const gaps = targetGaps(dayNumbers(plateNumbers(day, h, gof)), h, day);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].have).toBe(39);
    expect(gaps[0].meals).toEqual(["2026-12-15 Breakfast", "2026-12-15 Lunch", "2026-12-15 Dinner"]);
    expect(gapText(gaps[0], h, dayNumbers(plateNumbers(day, h, gof)))).toBe("Dad, Tue 15 Dec: 39 g protein of their 60 g a day (Breakfast 7, Lunch 19, Dinner 13)");
  });

  test("targetGaps skips partial days", () => {
    const h = hh(target({ min: 60 }));
    const partial = [...day, meal("2026-12-15", "Snack", { dad: ["Unknown dish"] })];
    expect(targetGaps(dayNumbers(plateNumbers(partial, h, gof)), h, partial)).toEqual([]);
  });

  test("targetGaps max", () => {
    const h = hh(target({ nutrient: "carbs_g", max: 150 }));
    const gaps = targetGaps(dayNumbers(plateNumbers(day, h, gof)), h, day);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].have).toBe(185);
    expect(targetGaps(dayNumbers(plateNumbers(day, hh(target({ nutrient: "carbs_g", max: 200 })), gof)), hh(target({ nutrient: "carbs_g", max: 200 })), day)).toEqual([]);
  });

  test("every target's findings name each meal of the day, as a target the family set (owner, 15 Dec: any number is firm)", () => {
    const found = nutritionFindings(day, hh(target({ min: 60 })), gof);
    expect(found.map((f) => f.key)).toEqual(["2026-12-15 Breakfast", "2026-12-15 Lunch", "2026-12-15 Dinner"]);
    for (const f of found) {
      expect(f.text.startsWith(`${f.key}: Dad, Tue 15 Dec: 39 g protein`)).toBe(true);
      expect(f.text).toContain("A target the family set");
      expect(f.text).not.toContain("preference");
    }
    // A row stored with the old guidance level reads the same.
    expect(nutritionFindings(day, hh({ ...target({ min: 60 }), level: "guidance" } as NutritionTarget), gof)).toEqual(found);
    expect(nutritionFindings(day, house({ nutrition: { on: false }, targets: [target({ min: 60 })] }), gof)).toEqual([]);
  });
});

describe("plateNumbersText", () => {
  test("kcal whole, grams to one decimal without a trailing .0", async () => {
    const { plateNumbersText } = await import("./nutrition");
    expect(plateNumbersText(n(359.6, 16.5, 59.04, 3.42, 8))).toBe("≈ 360 kcal · 16.5 g protein · 59 g carbs · 3.4 g fat · 8 g fibre");
  });
});

// Round 7 C4: no need is dropped by code for naming a target's nutrient and number ("around 1800 calories and more fibre").
describe("a need beside a number target", () => {
  test("stays at every save", async () => {
    const { applyChanges } = await import("./edits");
    const target: NutritionTarget = { id: "dad:kcal", nutrient: "kcal", max: 1800, said: { quote: "around 1800 calories" } };
    const needs: Need[] = [{ id: "kcal-fibre", text: "around 1800 calories and more fibre", meals: [], hard: false, said: { quote: "around 1800 calories and more fibre" } } as Need];
    expect(dad(applyChanges(house({ targets: [target], needs }), {}, "2026-12-15")).needs.map((x) => x.id)).toEqual(["kcal-fibre"]);
  });
});

describe("a soft nutrient wish keeps the numbers from before it (owner, 15 Dec)", () => {
  test("saved with the person's mean a day on the plan as it was; the scorer is shown before and now, and judges", async () => {
    const { needBaselines, baselineNote, WISH_MET } = await import("./nutrition");
    const before = house();
    const plan = [meal("2026-12-16", "Lunch", { dad: ["Phulka", "Toor dal"] }), meal("2026-12-17", "Lunch", { dad: ["Poha"] })];
    // Its nutrients are the read's tags (round 7 S7: no word list in code; "less sugar" is the read's carbs_g).
    const wish = { id: "more-protein", text: "should have more protein", meals: [], hard: false, scope: "range", said: { quote: "more protein" }, nutrients: ["protein_g"] } as Need;
    const after = { ...before, tree: before.tree.map((x) => (x.id === "dad" ? { ...x, needs: [wish] } : x)) };
    const saved = needBaselines(before, after, plan, numbersOf);
    // Wed: 3 phulka 7.5 + 1 katori toor dal 9 = 16.5; Thu: 1 katori poha 5 -> mean 10.75, kept whole
    expect(dad(saved).needs[0].baseline).toEqual({ protein_g: 11 });
    // Saved again later (the read upserts it): the baseline stays as it was.
    const again = needBaselines(saved, after, [meal("2026-12-18", "Lunch", { dad: ["Toor dal"] })], numbersOf);
    expect(dad(again).needs[0].baseline).toEqual({ protein_g: 11 });
    // A need the read tagged with no nutrients, a hard one, one with no plate of theirs on the plan, or any with tracking off gets none.
    const other = { ...before, tree: before.tree.map((x) => (x.id === "dad" ? { ...x, needs: [{ ...wish, id: "p70", text: "70 g protein", nutrients: [] }, { ...wish, id: "h", hard: true }] }
      : x.id === "mom" ? { ...x, needs: [{ ...wish, id: "m" }] } : x)) };
    const none = needBaselines(before, other, plan, numbersOf);
    expect([...dad(none).needs, ...none.tree.find((x) => x.id === "mom")!.needs].map((x) => x.baseline)).toEqual([undefined, undefined, undefined]);
    const off = house({ nutrition: { on: false } });
    expect(dad(needBaselines(off, { ...off, tree: off.tree.map((x) => (x.id === "dad" ? { ...x, needs: [wish] } : x)) }, plan, numbersOf)).needs[0].baseline).toBeUndefined();
    const note = baselineNote(saved, { ...dad(saved).needs[0], node: "dad" }, [meal("2026-12-18", "Lunch", { dad: ["Phulka", "Toor dal"] })], numbersOf);
    expect(note).toBe(` Their numbers a day before this wish: about 11 g protein; on the plan now: about 17 g protein. ${WISH_MET}`);
  });
});

test("the scorer's question on a soft nutrient wish carries the numbers before and now", async () => {
  const { decisionItems } = await import("./decide");
  const { WISH_MET } = await import("./nutrition");
  const wish = { id: "more-protein", text: "should have more protein", meals: [], hard: false, scope: "range", said: { quote: "more protein" }, baseline: { protein_g: 11 } } as Need;
  const h = house({ needs: [wish] });
  const plan = [meal("2026-12-18", "Lunch", { dad: ["Phulka", "Toor dal"] })];
  const items = decisionItems({ household: h, plan, history: [], toScore: [], changeable: [], findings: [], numbersOf } as never);
  const q = items.find((x) => x.ref === "more-protein")!;
  expect((q.question as { instructions: string }).instructions).toContain(`before this wish: about 11 g protein; on the plan now: about 17 g protein. ${WISH_MET}`);
});

test("a plate-scope wish with a baseline carries it to the meal's need question (review I4)", async () => {
  const { decisionItems } = await import("./decide");
  const wish = { id: "more-protein", text: "wants more protein", meals: [], hard: false, said: { quote: "more protein" }, baseline: { protein_g: 11 } } as Need;
  const h = house({ needs: [wish] });
  const m = meal("2026-12-18", "Lunch", { dad: ["Phulka", "Toor dal"] });
  const items = decisionItems({ household: h, plan: [m], history: [], toScore: [m], changeable: [], findings: [], numbersOf } as never);
  const q = items.find((x) => x.ref === "more-protein" && x.meals.length)!;
  expect((q.question as { instructions: string }).instructions).toContain("before this wish: about 11 g protein; on the plan now: about 17 g protein.");
});


describe("portions per dish (round 6, owner 16 Dec)", () => {
  test("portionsMissing: each person's dishes with no portion, once each, with the dish's unit when known; tracking off, none", async () => {
    const { portionsMissing } = await import("./nutrition");
    const plan = [meal("2026-12-15", "Lunch", { dad: ["Phulka", "Idli", "Mystery"], appa: ["Idli"] }), meal("2026-12-16", "Lunch", { dad: ["Idli", "Tea"] }),
      meal("2026-12-17", "Dinner", { dad: ["Boiled eggs"] }, "eat_out")];
    expect([...portionsMissing(plan, house(), numbersOf)].map(([who, m]) => [who, [...m]])).toEqual([["dad", [["Idli", "piece"], ["Mystery", null], ["Tea", "cup"]]], ["appa", [["Idli", "piece"]]]]);
    expect(portionsMissing(plan, house({ nutrition: { on: false } }), numbersOf).size).toBe(0);
  });
  test("the read-back template (owner, 16 Dec: one for the house): people grouped by stage word, one line a person under each meal, short amounts, a dish not counted yet", async () => {
    const { readBack } = await import("../messages");
    const kabir = { name: "Kabir", dishes: [{ dish: "Aloo paratha", count: 1, unit: "piece" }, { dish: "Curd", count: 0.5, unit: "katori" }] };
    const you = { name: "You", dishes: [{ dish: "Aloo paratha", count: 2, unit: "piece" }, { dish: "Curd", count: 1, unit: "katori" }] };
    const meals = [{ meal: "Breakfast", plates: [you, kabir] },
      { meal: "Dinner", plates: [{ name: "You", dishes: [{ dish: "Rice", count: 1.5, unit: "cup" }, { dish: "Ghee", count: 1, unit: "tsp" }, { dish: "Dal", count: null, unit: "katori" }] }] }];
    const people = [{ name: "you", stage: "adult" }, { name: "Kabir", stage: "child" }, { name: "Asha", stage: "adult" }, { name: "Nani", stage: "elder" }];
    expect(readBack(people, "Tomorrow", meals)).toBe("I have assumed adult portion sizes for you and Asha, child for Kabir, and elder for Nani, correct me if I am wrong.\nTomorrow:\n"
      + "Breakfast:\nYou: Aloo paratha 2 · Curd 1 katori\nKabir: Aloo paratha 1 · Curd ½ katori\nDinner:\nYou: Rice 1½ cups · Ghee 1 tsp · Dal (not counted yet)");
    expect(readBack(people.slice(0, 2), "Friday", meals.slice(0, 1))).toBe("I have assumed adult portion sizes for you, and child for Kabir, correct me if I am wrong.\nFriday:\n"
      + "Breakfast:\nYou: Aloo paratha 2 · Curd 1 katori\nKabir: Aloo paratha 1 · Curd ½ katori");
    // No stage word (none from Flock, none judged): listed first, without one.
    expect(readBack([{ name: "Ravi", stage: "adult" }, { name: "Meera", stage: null }], null, [])).toBe("I have assumed portion sizes for Meera, and adult for Ravi, correct me if I am wrong.");
    expect(readBack([{ name: "Ravi", stage: null }], null, [])).toBe("I have assumed portion sizes for Ravi, correct me if I am wrong.");
    expect(readBack([{ name: "Ravi", stage: "adult" }, { name: "Asha", stage: "adult" }], null, [])).toBe("I have assumed adult portion sizes for Ravi and Asha, correct me if I am wrong.");
  });
});

describe("a portion a revise changed at one meal (owner, 16 Dec)", () => {
  test("kept as the person's model row for the dish at that date and meal: read there only, and a family count still wins", async () => {
    const { withMealPortions } = await import("./nutrition");
    const raised = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs"] });
    const h = withMealPortions(house({ portions: [{ dish: "Boiled eggs", count: 2, by: "model" }] }), [{ ...raised, portions: [{ who: "dad", dish: "Boiled eggs", count: 4 }] }]);
    expect(dad(h).portions).toEqual([{ dish: "Boiled eggs", count: 2, by: "model" }, { dish: "Boiled eggs", meal: "Breakfast", date: "2026-12-15", count: 4, by: "model" }]);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Breakfast", dad(h), [], "2026-12-15")).toBe(4);
    // Another day, another meal, or no date: the usual one.
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Breakfast", dad(h), [], "2026-12-16")).toBe(2);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Lunch", dad(h), [], "2026-12-15")).toBe(2);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Breakfast", dad(h), [])).toBe(2);
    expect(plateNumbers([raised], h, numbersOf)[0].numbers.protein_g).toBe(24);
    // Changed again at the same meal: one row, the new count.
    const again = withMealPortions(h, [{ ...raised, portions: [{ who: "dad", dish: "boiled eggs", count: 3 }] }]);
    expect(dad(again).portions!.filter((r) => r.date).map((r) => r.count)).toEqual([3]);
    // The family's count for the dish (at no meal, or at this one) is read over the change.
    const theirs = withMealPortions(house({ portions: [{ dish: "Boiled eggs", count: 2, by: "family" }] }), [{ ...raised, portions: [{ who: "dad", dish: "Boiled eggs", count: 4 }] }]);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Breakfast", dad(theirs), [], "2026-12-15")).toBe(2);
    // No change on the plan: the household as it is.
    const plain = house();
    expect(withMealPortions(plain, [raised])).toBe(plain);
  });

  test("a raised row carries the dish's unit and the stage the person is sized for, like their other rows (live run 7)", async () => {
    const { withMealPortions } = await import("./nutrition");
    const raised = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs", "Toor dal"] });
    const h = withMealPortions(house({ portions: [{ dish: "Boiled eggs", count: 2, unit: "piece", by: "model", stage: "woman" }, { dish: "Toor dal", count: 0.75, by: "family" }] }),
      [{ ...raised, portions: [{ who: "dad", dish: "Boiled eggs", count: 3 }, { who: "dad", dish: "Toor dal", count: 1 }] }], { numbersOf });
    expect(dad(h).portions!.filter((r) => r.date)).toEqual([
      { dish: "Boiled eggs", meal: "Breakfast", date: "2026-12-15", count: 3, unit: "piece", by: "model", stage: "woman" },
      // Their usual one is the family's (no stage): the stage their other rows were sized for.
      { dish: "Toor dal", meal: "Breakfast", date: "2026-12-15", count: 1, unit: "katori", by: "model", stage: "woman" }]);
    // No numbers known: the unit of their usual row for the dish.
    const plain = withMealPortions(house({ portions: [{ dish: "Mystery", count: 2, unit: "piece", by: "model", stage: "man" }] }),
      [{ ...meal("2026-12-15", "Lunch", { dad: ["Mystery"] }), portions: [{ who: "dad", dish: "Mystery", count: 3 }] }], { numbersOf });
    expect(dad(plain).portions!.find((r) => r.date)).toEqual({ dish: "Mystery", meal: "Lunch", date: "2026-12-15", count: 3, unit: "piece", by: "model", stage: "man" });
  });

  test("the revise reads each person with a target and their portions at the meal; a scorer reads the change with the usual one", async () => {
    const { portionLines, portionChangeNote } = await import("./nutrition");
    const target: NutritionTarget = { id: "p", nutrient: "protein_g", min: 60, said: { quote: "" } };
    const h = house({ targets: [target], portions: [{ dish: "Boiled eggs", count: 2, by: "model", stage: "adult" }, { dish: "Phulka", count: 3, by: "family" }] });
    const m = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs", "Phulka", "Mystery"], appa: ["Phulka"] });
    // Each dish with its numbers at their portion and the target's nutrient per 100 kcal (owner, 17 Dec: swap before adding, code
    // gives the density).
    expect(portionLines(m, h, numbersOf)).toEqual(["- dad (dad, adult): Boiled eggs 2 piece (≈ 140 kcal, 12 g protein; 8.6 g protein per 100 kcal), "
      + "Phulka 3 piece (set by the family; ≈ 210 kcal, 7.5 g protein; 3.6 g protein per 100 kcal)"]);
    expect(portionChangeNote({ ...m, portions: [{ who: "dad", dish: "Boiled eggs", count: 4 }] }, h, "dad", numbersOf)).toBe(" (portion changed at this meal: Boiled eggs 4 piece, usually 2)");
    expect(portionChangeNote(m, h, "dad", numbersOf)).toBe("");
  });

  test("the revise also reads what bigger eaters at the meal have of each dish, so a raise never passes theirs (targets2 open item 1)", async () => {
    const { portionLines } = await import("./nutrition");
    const target: NutritionTarget = { id: "p", nutrient: "protein_g", min: 60, said: { quote: "" } };
    const h0 = house({ targets: [target], portions: [{ dish: "Boiled eggs", count: 2, by: "model", stage: "woman" }, { dish: "Toor dal", count: 0.75, by: "model", stage: "woman" }] });
    // mom is sized as a man (a bigger eater), appa as an elder (not bigger); a dish nobody bigger eats has no count beside it.
    const h: Household = { ...h0, tree: h0.tree.map((n) => n.id === "mom" ? { ...n, portions: [{ dish: "Boiled eggs", count: 3, by: "model", stage: "man" }] }
      : n.id === "appa" ? { ...n, portions: [{ dish: "Boiled eggs", count: 1.5, by: "model", stage: "elder" }] } : n) };
    const m = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs", "Toor dal"], mom: ["Boiled eggs"], appa: ["Boiled eggs"] });
    expect(portionLines(m, h, numbersOf)).toEqual(["- dad (dad, woman): Boiled eggs 2 piece (≈ 140 kcal, 12 g protein; 8.6 g protein per 100 kcal; bigger eaters here have: mom 3), "
      + "Toor dal 0.75 katori (≈ 113 kcal, 6.8 g protein; 6 g protein per 100 kcal)"]);
    // A count the family set for the bigger eater is theirs at this meal.
    const fam: Household = { ...h, tree: h.tree.map((n) => n.id === "mom" ? { ...n, portions: [{ dish: "Boiled eggs", count: 3, by: "model", stage: "man" }, { dish: "Boiled eggs", count: 4, by: "family" }] } : n) };
    expect(portionLines(m, fam, numbersOf)[0]).toContain("bigger eaters here have: mom 4)");
  });

  test("a row holds only while it applies: re-planned without the dish on that plate drops it, a past day's goes, the dish still on the plate keeps it (review I2; owner, 19 Dec)", async () => {
    const { withMealPortions } = await import("./nutrition");
    const raised = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs"] });
    const h = withMealPortions(house({ portions: [{ dish: "Boiled eggs", count: 2, by: "model" }, { dish: "Boiled eggs", meal: "Lunch", date: "2026-12-10", count: 3, by: "model" }] }),
      [{ ...raised, portions: [{ who: "dad", dish: "Boiled eggs", count: 4 }] }]);
    const datedOf = (x: typeof h) => dad(x).portions!.filter((r) => r.date).map((r) => `${r.date} ${r.meal} ${r.count}`);
    // The same dishes planned again (nothing re-planned), no portion said: the row stays; a past day's goes.
    const kept = withMealPortions(h, [raised], { before: [raised], today: "2026-12-14" });
    expect(datedOf(kept)).toEqual(["2026-12-15 Breakfast 4"]);
    // Re-planned with another dish beside, the eggs still on his plate (owner, 19 Dec; live run 14: an unrelated re-plan reset
    // Viru's "eat lighter" trims to full): his count holds.
    const replanned = meal("2026-12-15", "Breakfast", { dad: ["Poha", "Boiled eggs"] });
    const after = withMealPortions(kept, [replanned], { before: [raised], today: "2026-12-14" });
    expect(datedOf(after)).toEqual(["2026-12-15 Breakfast 4"]);
    // Re-planned with the eggs off his plate: the count no longer holds.
    const gone = withMealPortions(kept, [meal("2026-12-15", "Breakfast", { dad: ["Poha"], appa: ["Boiled eggs"] })], { before: [raised], today: "2026-12-14" });
    expect(datedOf(gone)).toEqual([]);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Breakfast", dad(gone), [], "2026-12-15")).toBe(2);
    // Re-planned with a new portion said: that one only.
    const again = withMealPortions(kept, [{ ...replanned, portions: [{ who: "dad", dish: "Boiled eggs", count: 3 }] }], { before: [raised] });
    expect(datedOf(again)).toEqual(["2026-12-15 Breakfast 3"]);
    // Nothing stale, nothing said: the household as it is.
    expect(withMealPortions(kept, [raised], { before: [raised], today: "2026-12-14" })).toBe(kept);
  });

  test("a scorer reads an earlier revise's portion still counted at the meal, beside the usual one (review I2)", async () => {
    const { withMealPortions, portionChangeNote } = await import("./nutrition");
    const m = meal("2026-12-15", "Breakfast", { dad: ["Boiled eggs"] });
    const h = withMealPortions(house({ portions: [{ dish: "Boiled eggs", count: 2, by: "model" }] }), [{ ...m, portions: [{ who: "dad", dish: "Boiled eggs", count: 4 }] }]);
    expect(portionChangeNote(m, h, "dad", numbersOf)).toBe(" (portion changed at this meal: Boiled eggs 4 piece, usually 2)");
    // Another day: nothing changed there.
    expect(portionChangeNote(meal("2026-12-16", "Breakfast", { dad: ["Boiled eggs"] }), h, "dad", numbersOf)).toBe("");
  });
});

describe("an old kind row (live run 5: it crashed every plan)", () => {
  // Exactly the row Viru's home kept from before round 6: a family count for a kind, no dish.
  const OLD = { kind: "bread", meal: "Dinner", count: 3, unit: "piece", by: "family", said: { quote: "I eat 3 rotis at dinner" } } as unknown as Portion;
  const viru = (row: Portion) => house({ portions: [row, { dish: "Toor dal", count: 1, by: "model" }], targets: [{ id: "dad:protein_g", nutrient: "protein_g", min: 60, said: { quote: "60 g" } } as NutritionTarget] });
  const dinner = meal("2026-12-16", "Dinner", { dad: ["Phulka", "Toor dal"] });

  test("as stored, it never throws and is not read as any dish's count", () => {
    const h = viru(OLD);
    expect(() => servingsOf("Phulka", nums("phulka"), "Dinner", dad(h), [], "2026-12-16")).not.toThrow();
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(h), [])).toBeNull();
    expect(() => portionLines(dinner, h, numbersOf)).not.toThrow();
    expect(() => portionChangeNote(dinner, h, "dad", numbersOf)).not.toThrow();
    expect(() => withMealPortions(h, [{ ...dinner, portions: [{ who: "dad", dish: "Phulka", count: 2 }] }])).not.toThrow();
    expect(() => plateNumbers([dinner], h, numbersOf)).not.toThrow();
  });

  test("named for its catalog kind (the 5.7.2 upgrade), it is the stated count for every dish of that kind at that meal", () => {
    const h = viru({ ...OLD, kind: "Roti" });
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(h), [])).toBe(3);
    expect(servingsOf("Phulka", nums("phulka"), "Lunch", dad(h), [])).toBeNull();
    expect(servingsOf("Toor dal", nums("toor dal"), "Dinner", dad(h), [])).toBe(1);
    expect(portionLines(dinner, h, numbersOf)).toEqual(["- dad (dad): Phulka 3 piece (set by the family; ≈ 210 kcal, 7.5 g protein; 3.6 g protein per 100 kcal), "
      + "Toor dal 1 katori (≈ 150 kcal, 9 g protein; 6 g protein per 100 kcal)"]);
    // A dish row for that dish still comes first.
    const both = house({ portions: [{ ...OLD, kind: "Roti" }, { dish: "Phulka", meal: "Dinner", count: 2, by: "family" }] });
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(both), [])).toBe(2);
  });
});

describe("a count said for a bare kind word (live run 8 bug 1: Ekta's \"maybe one roti\" never reached her Chapati)", () => {
  // Exactly the row 5.7.6 saved for her, next to the model's stage rows from set_tracking.
  const ROTI = { dish: "roti", meal: "dinner", count: 1, unit: "piece", by: "family", said: { quote: "maybe one roti with some sort of sabzi or some salad at dinner", by: null } } as Portion;
  const MODEL: Portion[] = [{ dish: "Chapati", count: 3, unit: "piece", by: "model", stage: "woman" }, { dish: "Missi roti", count: 2, unit: "piece", by: "model", stage: "woman" },
    { dish: "Phulka", count: 3, unit: "piece", by: "model", stage: "woman" }];
  test("counts for every dish of that kind at that meal, over the model's stage count", () => {
    const h = house({ portions: [...MODEL, ROTI] });
    for (const d of ["Chapati", "Phulka", "Missi roti", "Roti"]) expect([d, servingsOf(d, nums("roti"), "Dinner", dad(h), [])]).toEqual([d, 1]);
    // Another kind at that meal, or the same dish at another meal: as before.
    expect(servingsOf("Toor dal", nums("toor dal"), "Dinner", dad(house({ portions: [...MODEL, ROTI, { dish: "Toor dal", count: 1, by: "model" }] })), [])).toBe(1);
    expect(servingsOf("Chapati", nums("roti"), "Lunch", dad(h), [])).toBe(3);
    // And on her plate's numbers.
    expect(plateNumbers([meal("2026-12-17", "Dinner", { dad: ["Chapati"] })], h, () => nums("roti"))[0].numbers.kcal).toBe(80);
  });
  test("a plural said word too; a family count for the very dish still comes first; a named dish stays that dish's own (owner, 16 Dec)", () => {
    const plural = house({ portions: [...MODEL, { ...ROTI, dish: "rotis", count: 2 }] });
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(plural), [])).toBe(2);
    const edited = house({ portions: [...MODEL, ROTI, { dish: "Chapati", count: 2, unit: "piece", by: "family" }] });
    expect(servingsOf("Chapati", nums("roti"), "Dinner", dad(edited), [])).toBe(2);
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(edited), [])).toBe(1);
    // "Chapati" is a catalog dish of its own: its count never carries to Phulka.
    const named = house({ portions: [...MODEL, { ...ROTI, dish: "Chapati" }] });
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(named), [])).toBe(3);
    // A model row for a bare kind word is never a kind row.
    expect(servingsOf("Phulka", nums("phulka"), "Dinner", dad(house({ portions: [{ dish: "Roti", count: 5, by: "model" }] })), [])).toBeNull();
  });
  test("the revise is told it is the family's count at that meal", () => {
    const h = house({ portions: [...MODEL, ROTI], targets: [{ id: "dad:protein_g", nutrient: "protein_g", min: 60, said: { quote: "60 g" } } as NutritionTarget] });
    expect(portionLines(meal("2026-12-17", "Dinner", { dad: ["Chapati"] }), h, () => nums("roti"))[0]).toContain("Chapati 1 piece (set by the family;");
  });
});

// R6-3 (owner, 18 Dec, verbatim): "Generally, if a dish is liked by one person it is made for everyone, unless there is a strong
// dislike for one person. In that case, there is a separate dish made for that one person."
describe("a dish one person likes is made for everyone (owner, R6-3)", () => {
  test("the plan and revise prompts say so, in generic words", async () => {
    const { PLAN_SYSTEM, REVISE_SYSTEM } = await import("./plan");
    for (const sys of [PLAN_SYSTEM, REVISE_SYSTEM]) {
      const flat = sys.replace(/\s+/g, " ");
      expect(flat).toContain("A dish one person likes or asks for is made for everyone at that meal");
      expect(flat).toContain("only someone who strongly dislikes it, or whose needs it breaks, gets a separate dish of their own");
    }
  });
});

// Live run 12 (fix round 9, item 5): protein closed by stacking dairy (milk twice a day, curd twice a day, a light dinner with two
// dals and curd). Generic guidance only, no code rule, no example meals.
describe("the target habit rule varies the sources and keeps a light meal light", () => {
  test("its words", async () => {
    const { TARGET_HABIT_RULE } = await import("./plan");
    const flat = TARGET_HABIT_RULE.replace(/\s+/g, " ");
    expect(flat).toContain("Vary where the nutrient comes from across the day");
    expect(flat).toContain("never the same side, drink or snack twice in one day for that person");
    expect(flat).toContain("at a meal the family wants light, swap a dish for a denser one rather than add a dish or a side");
    expect(flat).not.toContain("at each meal where the day is still short");
  });
  // Review R9-2: "a different source at each meal" read as "no dal at both lunch and dinner", so a revise could swap out a family
  // staple; and the example list was the three items stacked in live runs 11 and 12. Only what is added is varied; no examples.
  test("it varies only what is added, never the family's usual dishes, and names no foods", async () => {
    const { TARGET_HABIT_RULE } = await import("./plan");
    const flat = TARGET_HABIT_RULE.replace(/\s+/g, " ");
    expect(flat).not.toContain("a different source at each meal");
    expect(flat).not.toMatch(/\((curd|milk|buttermilk)/i);
    expect(flat).toContain("vary what is added for the nutrient (the sides, drinks and snacks put on for it), never the family's usual dishes");
  });
});
