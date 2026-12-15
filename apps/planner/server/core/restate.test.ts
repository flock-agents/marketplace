// Round 4 D (live, 15 Dec): a soft need said again, or tracking turned off, owed the whole week (26 meals, 19-29 model calls).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { joinOwed } from "./owed";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
const WISH = { id: "should-have-more-protein", text: "should have more protein", meals: [], days: null, from: null, to: null, hard: false, scope: "range", said: { quote: "Ekta needs more protein", by: "Viru" } };
const MODEL_ROW = { kind: "rice", count: 1, unit: "bowl", by: "model" };
const SAID = { quote: "x", by: "Viru", on: "2026-12-01" };
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
  person("self", "Viru", { nutrition: { on: true }, targets: [{ id: "self:protein_g", nutrient: "protein_g", min: 70, said: SAID }], portions: [{ kind: "bread", meal: "Dinner", count: 3, unit: "piece", by: "family", said: SAID }, MODEL_ROW] }),
  person("wife", "Ekta", { nutrition: { on: true }, targets: [{ id: "wife:carbs_g", nutrient: "carbs_g", max: 120, said: SAID }], needs: [{ ...WISH, baseline: { protein_g: 50 } }], portions: [MODEL_ROW] }),
  person("son", "Anay", { nutrition: { on: true }, needs: [{ ...WISH, id: "something-fuller-for-dinner", text: "something fuller for dinner", meals: ["Dinner"], scope: "plate", said: SAID }], portions: [{ dish: "paratha", count: 2, unit: "piece", by: "family", said: SAID }, { kind: "bread", count: 2, unit: "piece", by: "model" }] })],
  routine: { meals: [{ name: "Breakfast" }, { name: "Dinner" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const DATES = ["2026-12-03", "2026-12-04", "2026-12-05"];
const PLAN: PlannedMeal[] = DATES.flatMap((date) => ["Breakfast", "Dinner"].map((meal) => ({ date, meal, status: "cook" as const, dishes: ["Phulka", "Dal"], plates: [{ who: "household", dishes: ["Phulka", "Dal"] }] })));

/** `wishText`: the saved wish's text, when another than WISH's. */
async function home(read: object, wishText?: string) {
  const model = fakeModel({ read: [read] });
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  const house = wishText ? { ...HOUSE, tree: HOUSE.tree.map((n: any) => (n.id === "wife" ? { ...n, needs: n.needs.map((x: any) => ({ ...x, text: wishText })) } : n)) } : HOUSE;
  k.planner.week.households.save({ ...stored, household: house as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
  k.planner.week.plans.save(PLAN, "app");
  return { k, model };
}
const owedOf = (k: Awaited<ReturnType<typeof home>>["k"]) => joinOwed(k.planner.week.households.owed().entries);

describe("a need said again changes nothing (round 4 D)", () => {
  it("the same soft need restated, with a new quote: nothing owed, no plan update", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Ekta should have a bit more protein (her existing need, restated)."],
      needs: { upsert: [{ ...WISH, node: "wife", said: { quote: "Ekta needs a bit more protein too", by: "Viru" } }], remove: [] } });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Ekta needs a bit more protein too", who: "Viru" }] });
    expect(r.plan_update).toBeNull();
    expect(r.saved).toEqual([]);
    expect(r.notes).toEqual(["Already noted: should have more protein."]);
    expect(r.changed).toEqual([]);
    expect(r.view).toBeNull();
    expect(owedOf(k).meals).toEqual([]);
    expect(model.purposes()).toEqual(["read"]);
  });

  // Fix round I2: the read reworded the need it restated ("a bit more", "too"); still the same need, nothing owed.
  it("the same soft need restated in softer words: nothing owed, no plan update", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Ekta should have a bit more protein too."],
      needs: { upsert: [{ ...WISH, node: "wife", text: "Should have a bit more protein, too", said: { quote: "Ekta needs a bit more protein too", by: "Viru" } }], remove: [] } });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Ekta needs a bit more protein too", who: "Viru" }] });
    expect(r.saved).toEqual([]);
    expect(r.notes).toEqual(["Already noted: Should have a bit more protein, too."]);
    expect(r.plan_update).toBeNull();
    expect(owedOf(k).meals).toEqual([]);
    expect(model.purposes()).toEqual(["read"]);
  });

  // Re-review R1: a degree word is what the need asks ("not too spicy" is not "not spicy"): a change, owed.
  it("a degree word changed is a change: owed", async () => {
    const { k } = await home({ touches: [], answered: [], saved: ["Ekta's food should not be too spicy."],
      needs: { upsert: [{ ...WISH, node: "wife", text: "should not be too spicy", said: { quote: "not too spicy for Ekta", by: "Viru" } }], remove: [] } }, "should not be spicy");
    const r = await k.op("tell", { lines: [{ id: "1", text: "not too spicy for Ekta", who: "Viru" }] });
    expect(r.plan_update).not.toBeNull();
    expect(owedOf(k).meals.length).toBeGreaterThan(0);
  });

  it("a need that asks something else is a change: owed", async () => {
    const { k } = await home({ touches: [], answered: [], saved: ["Ekta should have more protein at dinner."],
      needs: { upsert: [{ ...WISH, node: "wife", meals: ["Dinner"], said: { quote: "more protein for Ekta at dinner", by: "Viru" } }], remove: [] } });
    const r = await k.op("tell", { lines: [{ id: "1", text: "more protein for Ekta at dinner", who: "Viru" }] });
    expect(r.plan_update).not.toBeNull();
  });

  it("tracking turned off by tell: nothing owed, nothing re-planned", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Stopped nutrition tracking for Anay for now."],
      tree: { upsert: [{ id: "son", kind: "person", name: "Anay", parent: "household", said: [{ quote: "Stop tracking nutrition for Anay for now.", by: "Viru" }] }] },
      nutrition: { track: [{ node: "son", on: false }] } });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Stop tracking nutrition for Anay for now.", who: "Viru" }] });
    expect(r.plan_update).toBeNull();
    expect(owedOf(k).meals).toEqual([]);
    expect(model.purposes()).toEqual(["read"]);
    expect(r.saved).toContain("Tracking off for Anay.");
  });
});
