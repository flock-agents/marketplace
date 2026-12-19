// Ask once (docs/2026-12-02-v5-live-run-fixes.md §7): a question the planner puts to the family is stored once. Round 4: the planner
// writes no reply (no reply call); its open questions are the answer's `ask`, and only the read's own question is stored.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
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
  async function settled(model: ReturnType<typeof fakeModel>) {
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: DATES[0], to: DATES[2] }, settledAt: "2026-12-01T10:00:00.000Z" } }, "test");
    k.planner.week.plans.save(DATES.map(dinner), "app");
    return k;
  }

  it("the read's question is asked first (confirm, ask) and stored as asked", async () => {
    const model = fakeModel({ read: [{ ...touch("something lighter"), question: Q }],
      plan: [{ meals: [light("Moong dal khichdi")] }], score: [allPass(DATES.map(dinner))] });
    const k = await settled(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "make Saturday dinner lighter", who: "Shiva" }] });
    // After the first plan setup is done (stage 5.6.2, owner 17 Dec): the read's question is the answer's `confirm`, and its first ask.
    expect(r.confirm).toEqual([Q]);
    expect(r.ask[0]).toEqual({ id: "confirm", text: Q });
    expect(model.purposes()).not.toContain("reply");
    expect(k.planner.week.households.load().setup.questions.filter((x) => x.text === Q)).toHaveLength(1);
  });

  it("questions are capped at 20", async () => {
    const model = fakeModel({ read: [{ ...touch("lighter"), question: Q }], plan: [{ meals: [light("Moong dal khichdi")] }], score: [allPass(DATES.map(dinner))] });
    const k = await settled(model);
    const st = k.planner.week.households.load();
    const old = Array.from({ length: 25 }, (_, n) => ({ text: `Old question ${n}?`, at: "2026-11-01T00:00:00.000Z" }));
    k.planner.week.households.save({ ...st, setup: { ...st.setup, questions: old } }, "test");
    await tellAndUpdate(k, { lines: [{ text: "make Saturday lighter", who: "Shiva" }] });
    const texts = k.planner.week.households.load().setup.questions.map((q) => q.text);
    expect(texts.length).toBeLessThanOrEqual(20);
    expect(texts.at(-1)).toBe(Q);
    expect(texts).not.toContain("Old question 0?");
  });
});
