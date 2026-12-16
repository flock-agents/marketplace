import { describe, expect, test } from "bun:test";
import { convert, dayNumbers, gapText, nutritionFindings, plateNumbers, servingsOf, targetGaps, tracked, type DishNumbers, type NutritionTarget, type Portion } from "./nutrition";
import type { Household, Need, PlannedMeal, TreeNode } from "./types";

const n = (kcal: number, protein_g: number, carbs_g: number, fat_g: number, fibre_g: number) => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });
const book: Record<string, DishNumbers> = {
  phulka: { unit: "piece", per: n(70, 2.5, 15, 0.4, 2), from: "model" },
  roti: { unit: "piece", per: n(80, 3, 16, 1, 2), from: "model" },
  "toor dal": { unit: "bowl", per: n(150, 9, 22, 3, 4), from: "model" },
  poha: { unit: "bowl", per: n(250, 5, 45, 6, 3), from: "model" },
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
const house = (dad: Partial<TreeNode> = {}, where: Household["routine"]["where"] = []): Household => ({
  tree: [
    { id: "hh", kind: "household", name: "Home", parent: null, about: [], needs: [], said: [], presence: { usuallyHome: true } },
    person("dad", { nutrition: { on: true }, portions, ...dad }),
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
  test("plateNumbers counts only tracked people", () => {
    const h = house();
    const r = plateNumbers([meal("2026-12-15", "Lunch", { dad: ["Phulka", "Toor dal"], appa: ["Paratha"], mom: ["Phulka"] })], h, numbersOf);
    expect(r).toHaveLength(1);
    expect(r[0].who).toBe("dad");
    expect(r[0].numbers.kcal).toBeCloseTo(360);
    expect(r[0].numbers.protein_g).toBeCloseTo(16.5);
    expect(tracked(h).map((p) => p.id)).toEqual(["dad"]);
  });
  test("servings: dish name count wins", () => {
    const h = house({ portions: [{ dish: "Boiled eggs", count: 2, by: "family" }] });
    expect(servingsOf("Four boiled eggs", nums("boiled eggs"), "Lunch", dad(h), [])).toBe(4);
    expect(servingsOf("Boiled eggs", nums("boiled eggs"), "Lunch", dad(h), [])).toBe(2);
    expect(servingsOf("half Idli", nums("idli"), "Lunch", dad(h), [])).toBe(0.5);
    expect(servingsOf("1.5 Idli", nums("idli"), "Lunch", dad(h), [])).toBe(1.5);
  });
  test("servings: a weight or volume in a dish name is never a count (owner, 15 Dec)", () => {
    const h = house({ portions: [{ dish: "100 g roasted soybeans", count: 1, by: "model" }] });
    const soy: DishNumbers = { unit: "bowl", per: n(450, 38, 30, 20, 10), from: "model" };
    // never a count: the person's portion of the dish decides, and with none it is not counted yet (round 6)
    expect(servingsOf("100 g roasted soybeans", soy, "Lunch", dad(h), [])).toBe(1);
    expect(servingsOf("200g paneer bhurji", soy, "Lunch", dad(h), [])).toBeNull();
    expect(servingsOf("2 cups poha", nums("poha"), "Breakfast", dad(h), [])).toBeNull();
    expect(servingsOf("Half a bowl of toor dal", nums("toor dal"), "Lunch", dad(h), [])).toBeNull();
    expect(servingsOf("250 ml lassi", nums("tea"), "Lunch", dad(h), [])).toBeNull();
    // a bare count still counts
    expect(servingsOf("2 phulka", nums("phulka"), "Lunch", dad(h), [])).toBe(2);
    expect(servingsOf("Two gulab jamun", nums("idli"), "Lunch", dad(h), [])).toBe(2);
    // and the plan's numbers stay sane: one bowl, not 100
    const r = plateNumbers([meal("2026-12-16", "Lunch", { dad: ["100 g roasted soybeans"] })], h, () => soy);
    expect(r[0].numbers.kcal).toBe(450);
  });
  test("the plan and revise prompts keep amounts out of dish names", async () => {
    const { PLAN_SYSTEM, REVISE_SYSTEM } = await import("./plan");
    for (const s of [PLAN_SYSTEM, REVISE_SYSTEM]) expect(s).toContain("never a weight or volume in a dish name");
  });
  test("servings (round 6): the dish at this meal, then at no meal, then at another meal, then a need's count, else none", () => {
    const h = house();
    expect(servingsOf("Roti", nums("roti"), "Dinner", dad(h), [])).toBe(3);
    // Only a row for another meal: it is the person's portion of that dish.
    expect(servingsOf("Roti", nums("roti"), "Lunch", dad(h), [])).toBe(3);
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
    Object.assign(h.tree.find((x) => x.id === "mom")!, { nutrition: { on: true }, portions: [{ dish: "Tea", count: 1, by: "model" }] });
    const r = plateNumbers([meal("2026-12-15", "Breakfast", { dad: ["Tea"], mom: ["Tea"] })], h, numbersOf);
    const d = r.find((x) => x.who === "dad")!, m = r.find((x) => x.who === "mom")!;
    expect(d.numbers.kcal).toBeCloseTo(30 + 40);
    expect(d.numbers.carbs_g).toBeCloseTo(4 + 10);
    expect(m.numbers.kcal).toBeCloseTo(30);
  });
  test("untracked person with counts gets no numbers", () => {
    expect(plateNumbers([meal("2026-12-15", "Lunch", { appa: ["Paratha"] })], house(), numbersOf)).toEqual([]);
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
  const side = (protein_g: number, carbs_g: number): DishNumbers => ({ unit: "bowl", per: n(100, protein_g, carbs_g, 1, 1), from: "model" });
  const gbook: Record<string, DishNumbers> = { a: side(7, 50), b: side(19, 70), c: side(13, 65) };
  const gof = (d: string) => gbook[d.toLowerCase()] ?? null;
  const target = (t: Partial<NutritionTarget>): NutritionTarget => ({ id: "t1", nutrient: "protein_g", said: { quote: "70 g protein" }, ...t });
  const day = [meal("2026-12-15", "Breakfast", { dad: ["A"] }), meal("2026-12-15", "Lunch", { dad: ["B"] }), meal("2026-12-15", "Dinner", { dad: ["C"] })];
  const hh = (t: NutritionTarget) => house({ name: "Dad", targets: [t], portions: ["A", "B", "C"].map((dish) => ({ dish, count: 1, by: "model" as const })) });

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

describe("a need that repeats a number target (owner, 15 Dec)", () => {
  test("is never scored and goes at the next save; needs about other things stay", async () => {
    const { withoutNumberTwins } = await import("./nutrition");
    const { applyChanges } = await import("./edits");
    const target: NutritionTarget = { id: "dad:protein_g", nutrient: "protein_g", min: 70, said: { quote: "at least 70 g protein" } };
    const needs: Need[] = [
      { id: "wants-more-protein-at-least-70-g-a-day", text: "wants more protein, at least 70 g a day", meals: [], hard: false, said: { quote: "70 g protein" } } as Need,
      { id: "protein-60", text: "60 g protein most days", meals: [], hard: false, said: { quote: "60 g protein" } } as Need,
      { id: "more-paneer", text: "more paneer at lunch", meals: [], hard: false, said: { quote: "more paneer" } } as Need,
      { id: "carbs-100", text: "under 100 g carbs", meals: [], hard: false, said: { quote: "under 100 g carbs" } } as Need,
    ];
    const h = house({ targets: [target], needs });
    const kept = ["protein-60", "more-paneer", "carbs-100", "breakfast-20", "hard-72"];
    const h2 = house({ targets: [target], needs: [...needs,
      { id: "breakfast-20", text: "at least 20 g protein at breakfast", meals: ["Breakfast"], hard: false, said: { quote: "20 g at breakfast" } } as Need,
      { id: "hard-72", text: "70 g protein, doctor's orders", meals: [], hard: true, said: { quote: "70 g protein, doctor's orders" } } as Need] });
    // Only the soft, day-wide twin with the target's own number goes; another number, a per-meal or a hard rule stays (review I3).
    expect(dad(withoutNumberTwins(h2)).needs.map((x) => x.id)).toEqual(kept);
    expect(dad(applyChanges(h2, {}, "2026-12-15")).needs.map((x) => x.id)).toEqual(kept);
    expect(dad(withoutNumberTwins(h)).needs.map((x) => x.id)).toEqual(["protein-60", "more-paneer", "carbs-100"]);
    // Nobody with a target: nothing goes.
    expect(dad(withoutNumberTwins(house({ needs }))).needs).toHaveLength(4);
  });
});

describe("a soft nutrient wish keeps the numbers from before it (owner, 15 Dec)", () => {
  test("saved with the person's mean a day on the plan as it was; the scorer is shown before and now, and judges", async () => {
    const { needBaselines, baselineNote, WISH_MET } = await import("./nutrition");
    const before = house();
    const plan = [meal("2026-12-16", "Lunch", { dad: ["Phulka", "Toor dal"] }), meal("2026-12-17", "Lunch", { dad: ["Poha"] })];
    const wish = { id: "more-protein", text: "should have more protein", meals: [], hard: false, scope: "range", said: { quote: "more protein" } } as Need;
    const after = { ...before, tree: before.tree.map((x) => (x.id === "dad" ? { ...x, needs: [wish] } : x)) };
    const saved = needBaselines(before, after, plan, numbersOf);
    // Wed: 3 phulka 7.5 + 1 bowl toor dal 9 = 16.5; Thu: 1 bowl poha 5 -> mean 10.75, kept whole
    expect(dad(saved).needs[0].baseline).toEqual({ protein_g: 11 });
    // Saved again later (the read upserts it): the baseline stays as it was.
    const again = needBaselines(saved, after, [meal("2026-12-18", "Lunch", { dad: ["Toor dal"] })], numbersOf);
    expect(dad(again).needs[0].baseline).toEqual({ protein_g: 11 });
    // A need with a number, a hard one, or one on an untracked person gets none.
    const other = { ...before, tree: before.tree.map((x) => (x.id === "dad" ? { ...x, needs: [{ ...wish, id: "p70", text: "70 g protein" }, { ...wish, id: "h", hard: true }] }
      : x.id === "mom" ? { ...x, needs: [{ ...wish, id: "m" }] } : x)) };
    const none = needBaselines(before, other, plan, numbersOf);
    expect([...dad(none).needs, ...none.tree.find((x) => x.id === "mom")!.needs].map((x) => x.baseline)).toEqual([undefined, undefined, undefined]);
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
  test("portionsMissing: a tracked person's dishes with no portion, once each, with the dish's unit when known; untracked people none", async () => {
    const { portionsMissing } = await import("./nutrition");
    const plan = [meal("2026-12-15", "Lunch", { dad: ["Phulka", "Idli", "Mystery"], appa: ["Idli"] }), meal("2026-12-16", "Lunch", { dad: ["Idli", "Tea"] }),
      meal("2026-12-17", "Dinner", { dad: ["Boiled eggs"] }, "eat_out")];
    expect([...portionsMissing(plan, house(), numbersOf)].map(([who, m]) => [who, [...m]])).toEqual([["dad", [["Idli", "piece"], ["Mystery", null], ["Tea", "cup"]]]]);
  });
  test("the read-back template: life stage, 'you' for the sender, one line a meal, short amounts, a dish not counted yet", async () => {
    const { readBack } = await import("../messages");
    const meals = [{ meal: "Breakfast", dishes: [{ dish: "Aloo paratha", count: 2, unit: "piece" }, { dish: "Curd", count: 0.5, unit: "bowl" }] },
      { meal: "Dinner", dishes: [{ dish: "Rice", count: 1.5, unit: "cup" }, { dish: "Ghee", count: 1, unit: "tsp" }, { dish: "Dal", count: null, unit: "bowl" }] }];
    expect(readBack("child", "Kabir", false, "Tomorrow", meals)).toBe("I have assumed child portion sizes for Kabir, correct me if I am wrong.\nTomorrow:\n"
      + "Breakfast: Aloo paratha 2 · Curd ½ bowl\nDinner: Rice 1½ cups · Ghee 1 tsp · Dal (not counted yet)");
    expect(readBack("adult", "Ravi", true, "Friday", meals.slice(0, 1))).toBe("I have assumed adult portion sizes for you, correct me if I am wrong.\nFriday:\nBreakfast: Aloo paratha 2 · Curd ½ bowl");
    expect(readBack("adult", "Ravi", false, null, [])).toBe("I have assumed adult portion sizes for Ravi, correct me if I am wrong.");
  });
});
