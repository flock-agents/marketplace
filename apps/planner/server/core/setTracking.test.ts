// Round 4 C: planner_set_tracking { person, on } turns tracking on or off and nothing else: no read, plan, score, search or model
// call, nothing owed.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { joinOwed } from "./owed";
import { keepReadNumbers } from "../dishBook";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
const MODEL_ROWS = [{ kind: "bread", count: 2, unit: "piece", by: "model" }, { kind: "dal_curry", count: 1, unit: "bowl", by: "model" }];
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
  person("self", "Ravi", { nutrition: { on: true }, portions: MODEL_ROWS }),
  person("son", "Kabir", { nutrition: { on: false }, portions: MODEL_ROWS, targets: [{ id: "son:protein_g", nutrient: "protein_g", min: 40, said: { quote: "x", by: "Ravi" } }] }),
  person("wife", "Meera")],
  routine: { meals: [{ name: "Lunch" }, { name: "Dinner" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const PLAN: PlannedMeal[] = ["2026-12-03", "2026-12-04"].flatMap((date) => ["Lunch", "Dinner"].map((meal) => ({ date, meal, status: "cook" as const, dishes: ["Phulka", "Dal"], plates: [{ who: "household", dishes: ["Phulka", "Dal"] }] })));

async function home() {
  const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
  k.planner.week.plans.save(PLAN, "app");
  return { k, model };
}
const nodeOf = (k: Awaited<ReturnType<typeof home>>["k"], id: string) => k.planner.week.households.load().household.tree.find((n) => n.id === id)!;

describe("set_tracking (round 4 C)", () => {
  it("on: saved and that person's assumed portions read back as the view, with the portions ask; no model call, nothing owed", async () => {
    const { k, model } = await home();
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"));
    const r = await k.op("set_tracking", { person: "Kabir", on: true });
    expect(r.ok).toBe(true);
    expect(r.saved).toEqual(["Tracking on for Kabir."]);
    expect(r.view).toContain("Kabir");
    expect(r.view).toContain("2 rotis");
    expect(r.view).not.toContain("Ravi");
    expect(r.ask).toEqual([{ id: "portions", text: "Tell me if that's off." }]);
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

  // Fix round C1 (owner: the model sets default portions by life stage and they are read back when tracking turns on): one
  // portions call and one numbers call for the plan's dishes, the read-back in this answer; no read, plan, score or search.
  it("someone with no portions yet: one portions call, the read-back by meal in this answer; nothing re-read later", async () => {
    const numbersFor = (req: { user: string }) => ({ dishes: (JSON.parse(req.user.slice(req.user.indexOf("\n") + 1)) as string[]).map((dish) =>
      ({ dish, kind: dish === "Phulka" ? "bread" : "dal_curry", unit: dish === "Phulka" ? "piece" : "bowl", kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 })) });
    const model = fakeModel({ portions: [{ people: [{ id: "wife", portions: { bread: 3, rice: 1, dal_curry: 1, dry_sabzi: 1 } }] }], numbers: [numbersFor],
      read: [{ touches: [], answered: [], saved: [] }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    k.planner.week.plans.save(PLAN, "app");
    const r = await k.op("set_tracking", { person: "Meera", on: true, who: "Meera" });
    expect(r.saved).toEqual(["Tracking on for you."]);
    expect(r.view).toBe("I've assumed you have: lunch 3 rotis and a bowl of dal; dinner 3 rotis and a bowl of dal.");
    expect(r.ask).toEqual([{ id: "portions", text: "Tell me if that's off." }]);
    expect(model.purposes()).toEqual(["portions", "numbers"]);
    expect(joinOwed(k.planner.week.households.owed().entries).meals).toEqual([]);
    expect(nodeOf(k, "wife").portions?.length).toBeGreaterThan(0);
    // A later, unrelated message: no second portions call, no read-back and no gaps for her ride along.
    const later = await k.op("tell", { lines: [{ id: "x", text: "we're eating out Saturday", who: "Ravi" }] });
    expect(model.purposes()).toEqual(["portions", "numbers", "read"]);
    expect(later.view ?? null).toBeNull();
    expect(later.still_short).toEqual([]);
  });

  it("a portions call that fails: tracking is on, a note says the portions come later; no view", async () => {
    const { k, model } = await home();
    const r = await k.op("set_tracking", { person: "Meera", on: true });
    expect(r.saved).toEqual(["Tracking on for Meera."]);
    expect(r.view).toBeNull();
    expect(r.notes).toEqual(["Meera's usual portions could not be assumed just now: they are, and said back, on a later message about food."]);
    expect(model.purposes()).toEqual(["portions"]);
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

  // Round 4 F (live: "3 rotis at dinner" read back at breakfast, a paratha read back as "2 rotis"): the read-back says only the
  // person's own rows that the plate counts at that meal (that meal's row, else a row for no meal), a bread by its own name
  // unless it is a roti.
  it("the read-back puts each portion under its own meal, and says a paratha as a paratha", async () => {
    const model = fakeModel({});
    const k = await boot({ model, now: NOW });
    const rows = (bread: object) => [{ kind: "bread", count: 3, unit: "piece", meal: "Dinner", by: "model" }, { kind: "one_dish", count: 1, unit: "bowl", by: "model" }, bread];
    const house = { ...HOUSE, routine: { ...HOUSE.routine, meals: [{ name: "Breakfast" }, { name: "Dinner" }] }, tree: [HOUSE.tree[0],
      person("self", "Ravi", { nutrition: { on: false }, portions: rows({ kind: "rice", count: 1, unit: "cup", by: "model" }) }),
      person("son", "Kabir", { nutrition: { on: false }, portions: rows({ kind: "bread", count: 2, unit: "piece", by: "model" }) })] };
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: house as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    const per = { kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 6, fibre_g: 3 };
    keepReadNumbers(k.kit.db, [{ dish: "Aloo paratha", meal: "Breakfast", kind: "bread", unit: "piece", per }, { dish: "Phulka", meal: "Dinner", kind: "bread", unit: "piece", per },
      { dish: "Soy chunk soup", meal: "Dinner", kind: "one_dish", unit: "bowl", per }], "test");
    k.planner.week.plans.save(["2026-12-03", "2026-12-04"].flatMap((date) => [
      { date, meal: "Breakfast", status: "cook" as const, dishes: ["Aloo paratha"], plates: [{ who: "household", dishes: ["Aloo paratha"] }] },
      { date, meal: "Dinner", status: "cook" as const, dishes: ["Phulka", "Soy chunk soup"], plates: [{ who: "household", dishes: ["Phulka", "Soy chunk soup"] }] }]), "app");
    // Ravi's only bread row is for dinner: nothing is said at breakfast, where the paratha counts a serving by default.
    expect((await k.op("set_tracking", { person: "Ravi", on: true })).view).toBe("I've assumed Ravi has: dinner 3 rotis and a bowl of soy chunk soup.");
    // Kabir has a bread row for no meal in particular too: at breakfast it is his aloo parathas; at dinner his dinner row wins.
    expect((await k.op("set_tracking", { person: "Kabir", on: true })).view).toBe("I've assumed Kabir has: breakfast 2 aloo parathas; dinner 3 rotis and a bowl of soy chunk soup.");
    expect(model.calls).toHaveLength(0);
  });
});
