// The Muse Glow run's live-run fixes (docs/2026-12-02-v5-live-run-fixes.md), each held with fake answers shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });

describe("a stored quote alone is not a change", () => {
  it("said-only lines run no plan", async () => {
    const words = "Can we setup the school reminders";
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: words, by: "Shiva" }] }] } }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-04", to: "2026-12-06" } } }, "test");
    k.planner.week.plans.save(["2026-12-04", "2026-12-05", "2026-12-06"].map(dinner), "app");
    const r = await k.op("tell", { lines: [{ text: words, who: "Shiva" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(r.message ?? null).toBeNull();
    const h = k.planner.week.households.load().household;
    expect(h.tree.find((n) => n.id === "household")!.said.map((s) => s.quote)).toContain(words);
  });
});

const week = (dates: string[]) => dates.map(dinner);
const pass = (meals: PlannedMeal[]) => allPass(meals);
async function settled(model: ReturnType<typeof fakeModel>, planned: string[]) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-04", to: "2026-12-06" } } }, "test");
  k.planner.week.plans.save(week(planned), "app");
  return k;
}
const SAID_ONLY = { tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: "The meal plan is good. Can I share this with my wife", by: "Shiva" }] }] } };

describe("approval, more days, one message", () => {
  it("approval with a question settles and plans the week", async () => {
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true, ...SAID_ONLY }], plan: [{ meals: rest }], score: [pass(rest)], reply: [{ message: "Here is the rest of the week.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "The meal plan is good. Can I share this with my wife", who: "Shiva" }] });
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
    expect(model.purposes()).toEqual(["read", "plan", "score", "reply"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-10")).toHaveLength(4);
    expect(r.message).toContain("Here is the rest of the week.");
  });

  it("approval with a swap is not settled", async () => {
    const touched = [dinner("2026-12-05")];
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: touched }], score: [pass(week(["2026-12-04", "2026-12-05", "2026-12-06"]))], reply: [{ message: "Lighter dinner on Saturday.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    await k.op("tell", { lines: [{ text: "good, but make Saturday dinner lighter", who: "Shiva" }] });
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-12")).toHaveLength(0);
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain("family wants: something lighter");
  });

  it("plan_range fills gaps only, in one message showing the whole plan", async () => {
    const before = ["2026-12-03", "2026-12-04", "2026-12-05"];
    const fill = week(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-03", to: "2026-12-12" } }], plan: [{ meals: fill }], score: [pass(fill)], reply: [{ message: "Planned till the 12th.", question: "" }] });
    const k = await settled(model, before);
    const r = await k.op("tell", { lines: [{ text: "plan till next Saturday too", who: "Shiva" }] });
    const plan = model.calls.find((c) => c.purpose === "plan")!;
    expect(plan.user).toContain("2026-12-06|Dinner");
    expect(plan.user).toContain("2026-12-12|Dinner");
    expect(plan.user).not.toMatch(/2026-12-0[345]\|Dinner/);
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-05").map((m) => m.dishes.join())).toEqual(before.map(() => "Phulka,Aloo methi"));
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    expect(model.purposes().filter((p) => p === "reply")).toHaveLength(1);
    expect(r.message).toContain("Planned till the 12th.");
  });

  it("a range that ends before today, or runs backwards, is ignored", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-09", to: "2026-12-05" } }] });
    const k = await settled(model, ["2026-12-04"]);
    await k.op("tell", { lines: [{ text: "plan more", who: "Shiva" }] });
    expect(model.purposes()).toEqual(["read"]);
  });
});
