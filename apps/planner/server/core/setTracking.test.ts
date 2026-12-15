// Round 4 C: planner_set_tracking { person, on } turns tracking on or off and nothing else: no read, plan, score, search or model
// call, nothing owed.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { joinOwed } from "./owed";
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

  it("someone with no assumed portions yet: tracking on, the portions come with the next message read", async () => {
    const { k, model } = await home();
    const r = await k.op("set_tracking", { person: "Meera", on: true });
    expect(r.saved).toEqual(["Tracking on for Meera."]);
    expect(r.view).toBeNull();
    expect(r.notes).toEqual(["Meera's usual portions are assumed when the planner next reads a message about food, and said back then."]);
    expect(model.calls).toHaveLength(0);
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
