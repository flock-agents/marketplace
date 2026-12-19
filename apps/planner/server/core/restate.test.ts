// Round 4 D (live, 15 Dec): a soft need said again, or tracking turned off, owed the whole week (26 meals, 19-29 model calls).
// Slim cycle (owner, 20 Dec): the read says whether to re-plan, and code still re-plans nothing for a need saved already word for word.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
const WISH = { id: "should-have-more-protein", text: "should have more protein", meals: [], days: null, from: null, to: null, hard: false, scope: "range", said: { quote: "Ekta needs more protein", by: "Viru" } };
const MODEL_ROW = { kind: "rice", count: 1, unit: "katori", by: "model" };
const SAID = { quote: "x", by: "Viru", on: "2026-12-01" };
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [], nutrition: { on: true } },
  person("self", "Viru", { targets: [{ id: "self:protein_g", nutrient: "protein_g", min: 70, said: SAID }], portions: [{ kind: "bread", meal: "Dinner", count: 3, unit: "piece", by: "family", said: SAID }, MODEL_ROW] }),
  person("wife", "Ekta", { targets: [{ id: "wife:carbs_g", nutrient: "carbs_g", max: 120, said: SAID }], needs: [{ ...WISH, baseline: { protein_g: 50 } }], portions: [MODEL_ROW] }),
  person("son", "Anay", { needs: [{ ...WISH, id: "something-fuller-for-dinner", text: "something fuller for dinner", meals: ["Dinner"], scope: "plate", said: SAID }], portions: [{ dish: "paratha", count: 2, unit: "piece", by: "family", said: SAID }, { kind: "bread", count: 2, unit: "piece", by: "model" }] })],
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

describe("a need said again changes nothing (round 4 D)", () => {
  it("the same soft need restated, with a new quote, though the read says to re-plan: no plan update", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Ekta should have a bit more protein (her existing need, restated)."],
      needs: { upsert: [{ ...WISH, node: "wife", said: { quote: "Ekta needs a bit more protein too", by: "Viru" } }], remove: [] }, replan: true, change: "Ekta needs a bit more protein too" });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Ekta needs a bit more protein too", who: "Viru" }] });
    expect(r.plan_update).toBeNull();
    // After the first plan (5.7.0-beta.7, stage's answers): facts, nothing kept or changed.
    expect(r.kept).toBeUndefined();
    expect(r.facts.notes).toEqual(["Already noted: should have more protein."]);
    expect(r.facts.changed).toBeUndefined();
    expect(model.purposes()).toEqual(["read"]);
  });

  // Round 7 C2: code compares a need's text as saved (no English softener list); the read sends a restated need back word for
  // word (the case above). Reworded, it is a change: re-planned when the read says so, with the change in their words.
  it("the same soft need sent back reworded is a change: the plan update carries their words", async () => {
    const { k } = await home({ touches: [], answered: [], saved: ["Ekta should have a bit more protein too."],
      needs: { upsert: [{ ...WISH, node: "wife", text: "Should have a bit more protein, too", said: { quote: "Ekta needs a bit more protein too", by: "Viru" } }], remove: [] },
      replan: true, change: "Ekta needs a bit more protein too" });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Ekta needs a bit more protein too", who: "Viru" }] });
    // Review 2 I6: what the update says about it travels inside plan_update (needs, kept).
    expect(r.plan_update).toMatchObject({ change: "Ekta needs a bit more protein too", meals: [] });
    expect(r.plan_update.needs).toHaveLength(1);
  });

  // Re-review R1: a degree word is what the need asks ("not too spicy" is not "not spicy"): a change.
  it("a degree word changed is a change", async () => {
    const { k } = await home({ touches: [], answered: [], saved: ["Ekta's food should not be too spicy."],
      needs: { upsert: [{ ...WISH, node: "wife", text: "should not be too spicy", said: { quote: "not too spicy for Ekta", by: "Viru" } }], remove: [] },
      replan: true, change: "not too spicy for Ekta" }, "should not be spicy");
    const r = await k.op("tell", { lines: [{ id: "1", text: "not too spicy for Ekta", who: "Viru" }] });
    // Review 2 I6: what the update says about it travels inside plan_update (needs, kept).
    expect(r.plan_update).toMatchObject({ change: "not too spicy for Ekta", meals: [] });
    expect(r.plan_update.needs).toHaveLength(1);
  });

  it("a need that asks something else is a change", async () => {
    const { k } = await home({ touches: [], answered: [], saved: ["Ekta should have more protein at dinner."],
      needs: { upsert: [{ ...WISH, node: "wife", meals: ["Dinner"], said: { quote: "more protein for Ekta at dinner", by: "Viru" } }], remove: [] },
      replan: true, change: "more protein for Ekta at dinner" });
    const r = await k.op("tell", { lines: [{ id: "1", text: "more protein for Ekta at dinner", who: "Viru" }] });
    expect(r.plan_update).not.toBeNull();
  });

  it("a change the read says not to re-plan for: saved, no plan update", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Ekta should have more protein at dinner."],
      needs: { upsert: [{ ...WISH, node: "wife", meals: ["Dinner"], said: { quote: "more protein for Ekta at dinner", by: "Viru" } }], remove: [] }, replan: false, change: null });
    const r = await k.op("tell", { lines: [{ id: "1", text: "more protein for Ekta at dinner", who: "Viru" }] });
    expect(r.plan_update).toBeNull();
    expect(model.purposes()).toEqual(["read"]);
  });

  it("tracking turned off by tell: nothing re-planned", async () => {
    const { k, model } = await home({ touches: [], answered: [], saved: ["Stopped nutrition tracking for now."],
      nutrition: { track: false } });
    const r = await k.op("tell", { lines: [{ id: "1", text: "Stop tracking nutrition for now.", who: "Viru" }] });
    expect(r.plan_update).toBeNull();
    expect(model.purposes()).toEqual(["read"]);
    expect(r.facts.notes).toContain("Tracking off for the family.");
  });
});
