// Ask once (docs/2026-12-02-v5-live-run-fixes.md §7): the reply's question is stored, and the next reply sees every question asked.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { REPLY_SYSTEM } from "./reply";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });
const light = (dish: string): PlannedMeal => ({ ...dinner("2026-12-05"), dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"];
const touch = (want: string) => ({ touches: [{ date: "2026-12-05", meal: "Dinner", want }], answered: [], saved: [], plan_ok: false });
const Q = "When the cook has one hour, should the light dish come first?";

describe("ask once", () => {
  it("reply question is stored and shown next time", async () => {
    const model = fakeModel({ read: [touch("something lighter"), touch("lighter still")], plan: [{ meals: [light("Moong dal khichdi")] }, { meals: [light("Vegetable soup")] }],
      score: [allPass(DATES.map(dinner))], reply: [{ message: "Done.", question: Q }, { message: "Done again.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: DATES[0], to: DATES[2] } } }, "test");
    k.planner.week.plans.save(DATES.map(dinner), "app");
    await k.op("tell", { lines: [{ text: "make Saturday dinner lighter", who: "Shiva" }] });
    const qs = k.planner.week.households.load().setup.questions;
    expect(qs[qs.length - 1]!.text).toBe(Q);
    await k.op("tell", { lines: [{ text: "even lighter please", who: "Shiva" }] });
    const replies = model.calls.filter((c) => c.purpose === "reply");
    expect(replies[0]!.user).not.toContain(Q);
    expect(replies[1]!.user).toContain("Questions already asked");
    expect(replies[1]!.user.split("Questions already asked")[1]).toContain(Q);
    expect(k.planner.week.households.load().setup.questions.filter((x) => x.text === Q)).toHaveLength(1);
  });

  it("the reply system never asks again about asked, answered or accepted-for-now things", () => {
    expect(REPLY_SYSTEM).toContain("Questions already asked");
    expect(REPLY_SYSTEM).toMatch(/never ask again/i);
    expect(REPLY_SYSTEM).toMatch(/accepted for now/i);
  });
});
