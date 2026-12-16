// Round 4 (owner, 15 Dec): the planner no longer writes the chat reply. A chat turn's answer is facts the Butler words in its own
// voice, and one code-made view it sends unchanged (facts.ts).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { changedMeals, nutritionSaved, shortOf } from "./facts";
import type { Household, PlannedMeal, TreeNode } from "./types";

const person = (id: string, name: string, extra: object = {}): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra } as never);
const TREE: TreeNode[] = [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] } as never, person("asha", "Asha"), person("ravi", "Ravi")];
const meal = (date: string, name: string, dishes: string[], plates?: { who: string; dishes: string[] }[]): PlannedMeal =>
  ({ date, meal: name, status: "cook", dishes, plates: plates ?? [{ who: "household", dishes }] });
const house = (tree: TreeNode[]): Household => ({ tree, routine: { meals: [], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} } as never);

describe("facts in code's words", () => {
  it("changedMeals: day, meal, from and to, only meals that had a row; a dish of one person's own is named for them", () => {
    const before = [meal("2026-12-16", "Dinner", ["Phulka", "Aloo methi"]), meal("2026-12-17", "Lunch", ["Rice", "Dal"])];
    const after = [meal("2026-12-16", "Dinner", ["Phulka", "Palak paneer", "Curd rice"], [{ who: "asha", dishes: ["Phulka", "Palak paneer"] }, { who: "ravi", dishes: ["Phulka", "Palak paneer", "Curd rice"] }]),
      meal("2026-12-17", "Lunch", ["Rice", "Dal"]), meal("2026-12-18", "Lunch", ["Poha"])];
    expect(changedMeals(before, after, TREE)).toEqual([{ day: "Wednesday", date: "2026-12-16", meal: "Dinner", from: ["Phulka", "Aloo methi"], to: ["Phulka", "Palak paneer", "Curd rice for Ravi"] }]);
  });

  it("shortOf: one entry a person, nutrient and day; \"you\" for the sender; amounts with their unit, the aim as at least / at most", () => {
    const target = { id: "p", nutrient: "protein_g", min: 75 } as never;
    const gaps = [{ who: "asha", date: "2026-12-17", target, have: 58.4, meals: [] }, { who: "asha", date: "2026-12-17", target, have: 58.4, meals: ["x"] },
      { who: "ravi", date: "2026-12-16", target: { id: "k", nutrient: "kcal", max: 1800 } as never, have: 1934, meals: [] }];
    expect(shortOf(gaps, TREE, "asha")).toEqual([
      { person: "Ravi", what: "calories", day: "Wednesday", date: "2026-12-16", have: "1930 kcal", aim: "at most 1800 kcal" },
      { person: "you", what: "protein", day: "Thursday", date: "2026-12-17", have: "58 g", aim: "at least 75 g" }]);
  });

  it("nutritionSaved: the family's tracking on or off, a target set or removed, a portion the family gave, from the tree before and after", () => {
    const before = house(TREE);
    const after = house([{ ...TREE[0], nutrition: { on: true } }, person("asha", "Asha", { targets: [{ id: "p", nutrient: "protein_g", min: 75 }] }),
      person("ravi", "Ravi", { portions: [{ kind: "bread", count: 3, unit: "piece", by: "family", dish: "Phulka", meal: "Dinner" }] })]);
    expect(nutritionSaved(before, after, "asha", TREE)).toEqual(["Tracking on for the family.", "Daily target for you: at least 75 g protein.", "Portion for Ravi: 3 phulkas at dinner."]);
    expect(nutritionSaved(after, before, null, TREE)).toEqual(["Tracking off for the family.", "Daily target removed for Asha: at least 75 g protein."]);
  });

  it("a portion is said by its dish in the family's words; a stored row with no dish (an old food kind) is left out (round 6)", () => {
    const after = house([TREE[0], TREE[1], person("ravi", "Ravi", { portions: [{ dish: "Aloo paratha", count: 3, unit: "piece", by: "family", meal: "Dinner" }, { dish: "Toor dal", count: 1, unit: "bowl", by: "family" },
      { kind: "bread", count: 2, by: "family" } as never] })]);
    expect(nutritionSaved(house(TREE), after, null, TREE)).toEqual(["Portion for Ravi: 3 aloo parathas at dinner, a bowl of toor dal."]);
  });
});

describe("tell's answer is facts, never a message (round 4)", () => {
  it("a change: saved, changed, view; no message, post_message or instructions; no reply call", async () => {
    const NOW = () => new Date("2026-12-02T10:00:00");
    const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"];
    const dinner = (date: string, dishes = ["Phulka", "Aloo methi"]) => meal(date, "Dinner", dishes);
    const HOUSE = { tree: [TREE[0]], routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: [dinner("2026-12-05", ["Moong dal khichdi"])] }], score: [allPass(DATES.map((d) => dinner(d)))] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    k.planner.week.plans.save(DATES.map((d) => dinner(d)), "app");
    const told = await k.op("tell", { lines: [{ id: "1", text: "make Saturday dinner lighter", who: "Shiva" }] });
    for (const gone of ["message", "messages", "post_message", "instructions"]) expect(told[gone]).toBeUndefined();
    expect(told.plan_update.meals).toEqual([{ date: "2026-12-05", meal: "Dinner" }]);
    const done = await k.op("update_plan", { meals: told.plan_update.meals });
    for (const gone of ["message", "post_message", "say"]) expect(done[gone]).toBeUndefined();
    expect(done).toMatchObject({ ok: true, saved: ["Saved for this Saturday only."], still_short: [], ask: [],
      changed: [{ day: "Saturday", date: "2026-12-05", meal: "Dinner", from: ["Phulka", "Aloo methi"], to: ["Moong dal khichdi"] }] });
    expect(done.view).toContain("*Saturday*\n• Dinner: Moong dal khichdi");
    expect(done.view).not.toMatch(/Updated the plan|already fits/);
    expect(done.send_to).toBeDefined();
    expect(model.purposes()).not.toContain("reply");
  });
});
