// The owner-family eval home on v5-11 (fixtures/owner-v5-11-home.json, the household as its read saved it). There, a blanket
// "low oil, high protein: plain phulka or chapati" need held at every meal and "extra ghee on her chapati" at breakfasts with no
// chapati, so every egg breakfast and dosa dinner failed. With the check's corrections (split, dish-conditional, the duplicate cook
// visit gone), applied through the read's own edit path, the decision questions carry only the needs that hold on each plate, and
// every question sees the family's usual food. The model's judgement is faked; what is proven is what each question carries.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { Decide, DecideRequest, DecisionAnswer } from "../model";
import { applyChanges, type Changes } from "./edits";
import { fakeModel } from "./fakeModel.fixture";
import { DEFAULT_BARS, DEFAULT_WEIGHTS, type Household, type PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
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

function fakeDecider(): Decide & { calls: DecideRequest[] } {
  const calls: DecideRequest[] = [];
  const decide = (async (req: DecideRequest) => {
    calls.push(req);
    const answers: Record<string, DecisionAnswer> = Object.fromEntries(Object.entries(req.questions).map(([name, q]) => [name,
      q.type === "noul" ? { type: "noul", noul: 0.9 } : { type: "score", score: 3.5, probabilities: {}, confidence: 0.8 }] as const));
    return { ok: true, answers, model: "fake-decider" };
  }) as Decide & { calls: DecideRequest[] };
  decide.calls = calls;
  return decide;
}

/** Every plate question's instructions on one day of this home, keyed by "Person Meal". */
async function plateQuestions(h: Household) {
  const decide = fakeDecider();
  const k = await boot({ model: fakeModel({ plan: [{ meals: DAY }], reply: [{ message: "", question: "" }] }), now: NOW, decide, scorer: "decide" });
  k.planner.week.households.save({ ...k.planner.week.households.load(), household: h }, "test");
  await k.op("plan", { from: "2026-12-02", days: 1 });
  const all = decide.calls.flatMap((c) => Object.values(c.questions).map((q) => q.instructions));
  const plates = Object.fromEntries(all.filter((t) => t.includes("'s plate at")).map((t) => [/^(\w+)'s plate at \w+ \S+ (\w+)/.exec(t)!.slice(1).join(" "), t]));
  return { plates, all, states: decide.calls.map((c) => c.state) };
}

describe("the v5-11 owner home", () => {
  it("as saved on v5-11: the roti need sits on the egg breakfast and the dosa dinner, the ghee need on breakfast", async () => {
    const { plates } = await plateQuestions(V511);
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

  it("corrected: the egg breakfast and the dosa dinner carry no roti or ghee need; the phulka lunch does", async () => {
    const { plates, all, states } = await plateQuestions(FIXED);
    for (const key of ["Yogesh Breakfast", "Kritika Breakfast", "Yogesh Dinner", "Kritika Dinner"]) {
      expect(plates[key]).not.toContain("phulka or chapati when roti");
      expect(plates[key]).toContain("less oil in the sabzis");
    }
    expect(plates["Yogesh Breakfast"]).not.toContain("some protein");
    expect(plates["Evani Breakfast"]).not.toContain("ghee");
    expect(plates["Evani Dinner"]).not.toContain("ghee");
    expect(plates["Yogesh Lunch"]).toContain("plain wheat phulka or chapati when roti is served");
    expect(plates["Yogesh Lunch"]).toContain("Is this the kind of food this family eats");
    // No yes-or-no about the roti or ghee need at a meal without roti.
    expect(all.filter((t) => t.startsWith("At ") && /when roti is served|add ghee/.test(t)).map((t) => /^At \w+ \S+ (\w+)/.exec(t)![1])).toEqual(["Lunch", "Lunch"]);
    // Every state carries the family's usual food: eggs are their breakfast.
    for (const s of states) expect(s).toContain("- Breakfast: mostly eggs, omelette or bhurji; poha once or twice a week");
  });
});
