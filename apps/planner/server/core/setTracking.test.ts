// Round 4 C: planner_set_tracking { person, on } turns tracking on or off and nothing else: no read, plan, score or search call,
// nothing owed. Round 6 (owner, 16 Dec): portions per person per dish; turning tracking on reads back that person's plates for
// tomorrow, by life stage.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel, numbersAnswer, numbersAsked } from "./fakeModel.fixture";
import { joinOwed } from "./owed";
import { keepReadNumbers } from "../dishBook";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
const MODEL_ROWS = [{ dish: "Phulka", count: 2, unit: "piece", by: "model" }, { dish: "Dal", count: 1, unit: "bowl", by: "model" }];
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
  person("self", "Ravi", { nutrition: { on: true }, portions: MODEL_ROWS }),
  person("son", "Kabir", { about: ["8 years old"], nutrition: { on: false }, portions: MODEL_ROWS.map((r) => ({ ...r, stage: "child" })), targets: [{ id: "son:protein_g", nutrient: "protein_g", min: 40, said: { quote: "x", by: "Ravi" } }] }),
  person("wife", "Meera")],
  routine: { meals: [{ name: "Lunch" }, { name: "Dinner" }], where: [] as object[], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const cook = (date: string, meal: string, dishes = ["Phulka", "Dal"]): PlannedMeal => ({ date, meal, status: "cook", dishes, plates: [{ who: "household", dishes }] });
const PLAN: PlannedMeal[] = ["2026-12-03", "2026-12-04"].flatMap((date) => ["Lunch", "Dinner"].map((meal) => cook(date, meal)));
const per = { kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 };
/** Numbers read from ingredients (owner, 16 Dec): kept with their grams, so never read again as an older whole-dish guess. */
const GRAMS = [{ name: "wheat flour", grams: 40 }];
const NO_CALLS = ["read", "plan", "revise", "score", "search", "suggest"];

async function home(model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] }), house: object = HOUSE, plan = PLAN, numbers = true) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: house as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
  if (numbers) keepReadNumbers(k.kit.db, [{ dish: "Phulka", meal: "Lunch", unit: "piece", per, ingredients: GRAMS }, { dish: "Dal", meal: "Lunch", unit: "bowl", per, ingredients: GRAMS }], "test");
  k.planner.week.plans.save(plan, "app");
  return { k, model };
}
const nodeOf = (k: Awaited<ReturnType<typeof home>>["k"], id: string) => k.planner.week.households.load().household.tree.find((n) => n.id === id)!;

describe("set_tracking", () => {
  // Round 7 fix I1: the read-back's stage is Flock's age first, then the stage the numbers read sized the rows for.
  it("Flock's age names the stage over the stored one", async () => {
    const k = await boot({ model: fakeModel({}), now: NOW, household: async () => ({ "household.people": [{ name: "Kabir", age: 15 }] }) });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    keepReadNumbers(k.kit.db, [{ dish: "Phulka", meal: "Lunch", unit: "piece", per, ingredients: GRAMS }, { dish: "Dal", meal: "Lunch", unit: "bowl", per, ingredients: GRAMS }], "test");
    k.planner.week.plans.save(PLAN, "app");
    expect((await k.op("set_tracking", { person: "Kabir", on: true })).view).toStartWith("I have assumed teen portion sizes for Kabir,");
  });
  it("on: saved, and that person's plates for tomorrow read back with their portions by life stage; no model call, nothing owed", async () => {
    const { k, model } = await home();
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"));
    const r = await k.op("set_tracking", { person: "Kabir", on: true });
    expect(r.ok).toBe(true);
    expect(r.saved).toEqual(["Tracking on for Kabir."]);
    expect(r.view).toBe("I have assumed child portion sizes for Kabir, correct me if I am wrong.\nTomorrow:\nLunch: Phulka 2 · Dal 1 bowl\nDinner: Phulka 2 · Dal 1 bowl");
    // The read-back asks for the correction itself: no separate question.
    expect(r.ask).toEqual([]);
    expect(r.changed).toEqual([]);
    expect(r.message).toBeUndefined();
    expect(r.post_message).toBeUndefined();
    expect(model.calls).toHaveLength(0);
    expect(joinOwed(k.planner.week.households.owed().entries).meals).toEqual([]);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"))).toBe(before);
    expect(nodeOf(k, "son").nutrition).toEqual({ on: true });
    expect(nodeOf(k, "son").targets).toHaveLength(1);
  });

  it("off: only saved; portions and targets kept; no model call", async () => {
    const { k, model } = await home();
    const r = await k.op("set_tracking", { person: "ravi", on: false });
    expect(r.ok).toBe(true);
    expect(r.saved).toEqual(["Tracking off for Ravi."]);
    expect(r.view).toBeNull();
    expect(r.ask).toEqual([]);
    expect(model.calls).toHaveLength(0);
    expect(nodeOf(k, "self").nutrition).toEqual({ on: false });
    expect(nodeOf(k, "self").portions).toHaveLength(2);
  });

  // The model sets default portions per dish by life stage, in the one numbers call (fix I1) for the dishes with none on tracked
  // people's plates.
  it("someone with no portions yet: one numbers call for the dishes and their portions, theirs only; \"you\" for the sender; nothing asked again later", async () => {
    const numbersFor = numbersAnswer((dish) => ({ unit: dish === "Dal" ? "bowl" : "piece", kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 }),
      (dish) => (dish === "Phulka" ? 3 : 0.5));
    const model = fakeModel({ numbers: [numbersFor], read: [{ touches: [], answered: [], saved: [] }] });
    const { k } = await home(model, HOUSE, PLAN, false);
    const r = await k.op("set_tracking", { person: "Meera", on: true, who: "Meera" });
    expect(r.saved).toEqual(["Tracking on for you."]);
    expect(r.view).toBe("I have assumed adult portion sizes for you, correct me if I am wrong.\nTomorrow:\nLunch: Phulka 3 · Dal ½ bowl\nDinner: Phulka 3 · Dal ½ bowl");
    expect(model.purposes()).toEqual(["numbers"]);
    // Ravi has his portions: only Meera is asked about, each dish once.
    const asked = numbersAsked(model.calls[0]);
    expect(asked.dishes).toEqual(["Phulka", "Dal"]);
    expect(asked.people.map((p) => [p.id, p.stage, p.dishes])).toEqual([["wife", null, [{ dish: "Phulka" }, { dish: "Dal" }]]]);
    // Each row keeps the stage the numbers read sized it for: the read-back names it (round 7 fix I1).
    expect(nodeOf(k, "wife").portions).toEqual([{ dish: "Phulka", count: 3, unit: "piece", by: "model", stage: "adult" }, { dish: "Dal", count: 0.5, unit: "bowl", by: "model", stage: "adult" }]);
    expect(joinOwed(k.planner.week.households.owed().entries).meals).toEqual([]);
    // A later, unrelated message: no second portions call, no read-back and no gaps for her ride along.
    const later = await k.op("tell", { lines: [{ id: "x", text: "we're eating out Saturday", who: "Ravi" }] });
    expect(model.purposes()).toEqual(["numbers", "read"]);
    expect(later.view ?? null).toBeNull();
    expect(later.still_short).toEqual([]);
  });

  it("a portions call that fails: tracking is on, nothing is stored, each dish says not counted yet (never a silent 1)", async () => {
    const { k, model } = await home(fakeModel({}));
    const r = await k.op("set_tracking", { person: "Meera", on: true });
    expect(r.saved).toEqual(["Tracking on for Meera."]);
    // The call failed: no stage from Flock and none judged, so no stage word.
    expect(r.view).toBe("I have assumed portion sizes for Meera, correct me if I am wrong.\nTomorrow:\n"
      + "Lunch: Phulka (not counted yet) · Dal (not counted yet)\nDinner: Phulka (not counted yet) · Dal (not counted yet)");
    // The failed call is tried once more (numbers.ts readBatch).
    expect(model.purposes()).toEqual(["numbers", "numbers"]);
    expect(nodeOf(k, "wife").portions ?? []).toEqual([]);
  });

  it("tomorrow with no home meal of theirs: the next planned day, named; meals away from home are left out", async () => {
    const house = { ...HOUSE, routine: { ...HOUSE.routine, where: [{ who: "son", meal: "Lunch", weekdays: ["Thu", "Fri"], where: "out" }] } };
    const plan = [cook("2026-12-03", "Lunch"), { ...cook("2026-12-03", "Dinner"), status: "eat_out" as const, dishes: [], plates: [] },
      cook("2026-12-04", "Lunch"), cook("2026-12-04", "Dinner", ["Dal"])];
    const { k, model } = await home(fakeModel({}), house, plan);
    const r = await k.op("set_tracking", { person: "Kabir", on: true });
    expect(r.view).toBe("I have assumed child portion sizes for Kabir, correct me if I am wrong.\nFriday:\nDinner: Dal 1 bowl");
    expect(model.purposes().filter((p) => NO_CALLS.includes(p))).toEqual([]);
  });

  it("no planned home meal ahead at all: the life-stage line only", async () => {
    const { k } = await home(fakeModel({}), HOUSE, []);
    expect((await k.op("set_tracking", { person: "Kabir", on: true })).view).toBe("I have assumed child portion sizes for Kabir, correct me if I am wrong.");
  });

  // Round 6 fix C1: a model default filled quietly is never a change: an unrelated message owes nothing and says no one's gaps.
  it("a dish with no portion yet and an unrelated tell: nothing owed, no plan update, no still_short, no plan call", async () => {
    const house = { ...HOUSE, tree: HOUSE.tree.map((n) => (n.id === "self" ? { ...n, portions: [MODEL_ROWS[0]],
      targets: [{ id: "self:protein_g", nutrient: "protein_g", min: 200, said: { quote: "200 g protein", by: "Ravi" } }] } : n)) };
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const { k } = await home(model, house);
    const r = await k.op("tell", { lines: [{ id: "x", text: "we're eating out Saturday", who: "Meera" }] });
    expect(r.plan_update ?? null).toBeNull();
    expect(r.still_short).toEqual([]);
    expect(joinOwed(k.planner.week.households.owed().entries).meals).toEqual([]);
    expect(model.purposes()).toEqual(["read"]);
  });

  it("already as asked: nothing saved, a note; no one by that name: ok false with a note; a bad call is refused", async () => {
    const { k } = await home();
    const same = await k.op("set_tracking", { person: "Ravi", on: true });
    expect(same.saved).toEqual([]);
    expect(same.notes).toEqual(["Tracking is already on for Ravi."]);
    const nobody = await k.op("set_tracking", { person: "Asha", on: true });
    expect(nobody.ok).toBe(false);
    expect(nobody.notes).toEqual(["No one called Asha is in the family."]);
    const bad = await k.owner("POST", "/api/tracking", { person: "Ravi" });
    expect(bad.status).toBe(400);
  });
});
