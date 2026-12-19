// The owner-family eval home on v5-11 (fixtures/owner-v5-11-home.json, the household as its read saved it). There, a blanket
// "low oil, high protein: plain phulka or chapati" need held at every meal and "extra ghee on her chapati" at breakfasts with no
// chapati, so every egg breakfast and dosa dinner failed. With the check's corrections (split, dish-conditional, the duplicate cook
// visit gone), applied through the read's own edit path, the scorer's meal items carry only the needs that hold on each plate, and
// every item sees the family's usual food. The model's judgement is faked; what is proven is what each question carries.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { familyText, scoreItems } from "./decide";
import { applyChanges, type Changes } from "./edits";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household, type PlannedMeal } from "./types";

const HOME = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "owner-v5-11-home.json"), "utf8")) as Pick<Household, "tree" | "routine">;
const V511: Household = { ...HOME, weights: { ...DEFAULT_WEIGHTS }, bars: { ...DEFAULT_BARS } };

const ROTI = ["roti", "chapati", "phulka", "paratha"];
/** What the read's check returns for this home under the v5-12 rules (faked here: the real-model run is still to do). */
const CORRECTIONS: Changes = {
  needs: {
    remove: ["low-oil-high-protein-plain-phulka-or-chapati-sabzi-with-less-oil", "low-oil-high-protein-plain-phulka-or-chapati-sabzi-with-less-oil-2", "eats-whatever-the-family-eats-extra-ghee-on-her-chapati"],
    upsert: [
      ...["yogesh", "kritika"].flatMap((node) => [
        { node, text: "less oil in the sabzis on their plate", hard: false, scope: "plate" as const },
        { node, text: "plain wheat phulka or chapati when roti is served", hard: false, scope: "plate" as const, when: ROTI },
        { node, text: "some protein at lunch and dinner, from the family's usual foods (dal, paneer, curd, eggs)", meals: ["Lunch", "Dinner"], hard: false, scope: "plate" as const },
      ]),
      { node: "evani", text: "when there is roti or chapati, add ghee to hers", hard: false, scope: "plate", when: ["roti", "chapati", "phulka"] },
    ],
  },
  routine: { cooks: { remove: ["the-cook-06-00"] } },
};
const FIXED = applyChanges(V511, CORRECTIONS, "2026-12-01");

const meal = (m: string, dishes: string[], who: string[]): PlannedMeal => ({ date: "2026-12-02", meal: m, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })), cook: "the cook" });
const DAY = [meal("Breakfast", ["Masala omelette"], ["yogesh", "kritika", "evani"]), meal("Lunch", ["Phulka", "Bhindi sabzi"], ["yogesh", "kritika"]),
  meal("Dinner", ["Plain dosa", "Sambar", "Beans poriyal"], ["yogesh", "kritika", "evani"])];

/** Every plate as the plan scorer's meal items show it on one day of this home (decide.ts), keyed by "Person Meal": the plate line
 *  and the needs that hold on it there; and what every item reads about the family. */
function plateQuestions(h: Household) {
  const i = { household: h, plan: DAY, history: [], toScore: DAY, changeable: [], findings: [] };
  const plates: Record<string, string> = {};
  for (const item of scoreItems(i).items.filter((x) => x.kind === "meal")) {
    const mealName = /^M\d+: \w+ \d+ \w+ (\w+)/.exec(item.text)![1]!;
    // Fix round 2: each wish once, with whose it is ("text (Yogesh, Kritika)" or "(everyone here)"); a person's plate is their dishes.
    const names = [...new Set([...item.text.matchAll(/^  - [^:]+: (.+)$/gm)].flatMap((x) => x[1]!.split(", ").map((y) => y.split(" ")[0]!)))];
    for (const n of names) plates[`${n} ${mealName}`] = "";
    const wishes = /^  Their wishes here: (.+)$/m.exec(item.text)?.[1] ?? "";
    for (const w of wishes.matchAll(/(.+?) \(([^()]+)\)(?:; |$)/g)) for (const n of w[2] === "everyone here" ? names : w[2]!.split(", ")) plates[`${n} ${mealName}`] += `${w[1]}; `;
  }
  return { plates, family: familyText(i) };
}

describe("the v5-11 owner home", () => {
  it("as saved on v5-11: the roti need sits on the egg breakfast and the dosa dinner, the ghee need on breakfast", () => {
    const { plates } = plateQuestions(V511);
    expect(plates["Yogesh Breakfast"]).toContain("plain phulka or chapati");
    expect(plates["Yogesh Dinner"]).toContain("plain phulka or chapati");
    expect(plates["Evani Breakfast"]).toContain("extra ghee on her chapati");
  });

  it("the check's corrections split the blanket needs, make the dish ones conditional and drop the duplicate cook visit", () => {
    const yogesh = FIXED.tree.find((n) => n.id === "yogesh")!.needs;
    expect(yogesh.map((x) => x.text)).toEqual(["less oil in the sabzis on their plate", "plain wheat phulka or chapati when roti is served",
      "some protein at lunch and dinner, from the family's usual foods (dal, paneer, curd, eggs)"]);
    expect(yogesh[1].when).toEqual(ROTI);
    expect(FIXED.tree.find((n) => n.id === "evani")!.needs.map((x) => [x.text, x.when])).toEqual([["when there is roti or chapati, add ghee to hers", ["roti", "chapati", "phulka"]]]);
    expect(FIXED.routine.cooks.map((c) => c.id)).toEqual(["the-cook-06-00-2", "the-cook-17-00"]);
  });

  it("corrected: the egg breakfast and the dosa dinner carry no roti or ghee need; the phulka lunch does", () => {
    const { plates, family } = plateQuestions(FIXED);
    for (const key of ["Yogesh Breakfast", "Kritika Breakfast", "Yogesh Dinner", "Kritika Dinner"]) {
      expect(plates[key]).not.toContain("phulka or chapati when roti");
      expect(plates[key]).toContain("less oil in the sabzis");
    }
    expect(plates["Yogesh Breakfast"]).not.toContain("some protein");
    expect(plates["Evani Breakfast"]).not.toContain("ghee");
    expect(plates["Evani Dinner"]).not.toContain("ghee");
    expect(plates["Yogesh Lunch"]).toContain("plain wheat phulka or chapati when roti is served");
    // Every item reads the family's usual food: eggs are their breakfast.
    expect(family).toContain("- Breakfast: mostly eggs, omelette or bhurji; poha once or twice a week");
  });
});
