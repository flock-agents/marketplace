// What the family asked for a meal in chat stays on it (owner 8 Dec): saved with the plan, read back with the meal, and gone
// once they edit the meal themselves.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string, dish = "Aloo methi"): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", dish], plates: [{ who: "household", dishes: ["Phulka", dish] }] });
const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"];

describe("an ask kept on the meal", () => {
  it("is saved on the meal it touched, only that one, and the family's own edit clears it", async () => {
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something with paneer" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: [dinner("2026-12-05", "Paneer bhurji")] }], score: [allPass([dinner("2026-12-04"), dinner("2026-12-05", "Paneer bhurji"), dinner("2026-12-06")])],
      reply: [{ message: "Done.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: DATES[0], to: DATES[2] } } }, "test");
    k.planner.week.plans.save(DATES.map((d) => dinner(d)), "app");
    await k.op("tell", { lines: [{ text: "make Saturday dinner something with paneer", who: "Ekta" }] });
    const asked = () => Object.fromEntries(k.planner.week.plans.list(DATES[0], DATES[2]).map((m) => [m.date, m.asked]));
    expect(asked()).toEqual({ "2026-12-04": null, "2026-12-05": "something with paneer", "2026-12-06": null });
    k.planner.week.plans.saveEdit({ date: "2026-12-05", meal: "Dinner", dishes: [{ dish: "Khichdi" }] }, "Ekta");
    expect(asked()["2026-12-05"]).toBeNull();
  });
});
