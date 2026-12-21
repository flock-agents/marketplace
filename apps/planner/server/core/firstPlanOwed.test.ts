// The first plan's edges (review of #205): a change to it that could not be made is owed, so "it is tried again with their next
// message" is true; and with no meal to plan the answer is that fact, never a plan that was sent.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelCall, ModelRequest } from "../model";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { COULD_NOT_UPDATE, NOTHING_TO_PLAN_FACT, PLAN_FAILED } from "./cycle";
import { FIRST_PLAN_QUESTION } from "./setup";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-07T10:00:00");
const DATES = ["2026-12-07", "2026-12-08", "2026-12-09"];
const dinner = (date: string, dish = "Dal"): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", dish], plates: [{ who: "household", dishes: ["Phulka", dish] }] });
const read = (more: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, ...more });

async function home(reads: unknown[], setup: object = {}, meals: object[] = [{ name: "Dinner" }]) {
  const model = fakeModel({ read: reads, plan: [{ meals: [dinner(DATES[1]!, "Rajma")] }], revise: [{ meals: [dinner(DATES[1]!, "Rajma")] }], score: [allPass(DATES.map((d) => dinner(d)))], reply: [{ message: "Done.", question: "" }] });
  const state = { down: false };
  const call = (async (req: ModelRequest) => (state.down && req.purpose !== "read" ? { ok: false, code: "unavailable", message: "down" } : model(req))) as ModelCall;
  const k = await boot({ model: call, now: NOW });
  const { households, plans } = k.planner.week;
  const s = households.load();
  households.save({ household: { ...s.household, routine: { meals, where: [], cooks: [], words: [] } } as never,
    setup: { ...s.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner", "special"], ...setup } }, "test");
  return { ...k, model, state, households, plans };
}
const open = { firstPlan: { from: DATES[0], to: DATES[2], sent: DATES[0], sentAt: "2026-12-07T09:00:00.000Z" }, doneAt: "2026-12-07T09:00:00.000Z", toldAt: null };
const change = read({ touches: [{ date: DATES[1], meal: "Dinner", want: "rajma" }] });

describe("a change to the open first plan while the model is down", () => {
  /** Told that it failed, with what they asked owed. */
  async function failed(second: object, open_: boolean) {
    const k = await home([change, second], open);
    k.plans.save(DATES.map((d) => dinner(d)), "app");
    k.state.down = true;
    const r = await k.op("tell", { lines: [{ who: "Asha", text: "make Tuesday dinner rajma" }] });
    expect(r.facts).toEqual({ failed: COULD_NOT_UPDATE });
    expect(k.households.owed().entries).toMatchObject([{ targets: [{ date: DATES[1], meal: "Dinner", want: "rajma" }] }]);
    // Still open while something of the setup waits (the grocery question): how it goes from here is not told yet.
    const s = k.households.load();
    if (open_) k.households.save({ ...s, setup: { ...s.setup, toldAt: null } }, "test");
    return k;
  }
  const tuesday = (k: Awaited<ReturnType<typeof home>>) => k.plans.list(DATES[1]!, DATES[1]!)[0]!.dishes;

  it("their next message makes it, and the plan is asked about again", async () => {
    const k = await failed(read(), true);
    k.state.down = false;
    const next = await k.op("tell", { lines: [{ who: "Asha", text: "thanks" }] });
    expect(next.facts.changed).toMatchObject([{ date: DATES[1], meal: "Dinner", dishes: "Phulka, Rajma" }]);
    expect(next.facts.open_questions).toEqual([FIRST_PLAN_QUESTION]);
    expect(k.households.owed().entries).toEqual([]);
  });

  it("with the setup over by then, the next message has the agent call update_plan for it", async () => {
    const k = await failed(read(), false);
    k.state.down = false;
    const next = await tellAndUpdate(k, { lines: [{ who: "Asha", text: "thanks" }] });
    expect(next.plan_update.meals).toEqual([{ date: DATES[1], meal: "Dinner" }]);
    expect(tuesday(k)).toEqual(["Phulka", "Rajma"]);
  });

  it("still down at the next message: said again, still owed", async () => {
    const k = await failed(read(), true);
    const next = await k.op("tell", { lines: [{ who: "Asha", text: "thanks" }] });
    expect(next.facts.failed).toBe(COULD_NOT_UPDATE);
    expect(k.households.owed().entries).toHaveLength(1);
  });

  it("their OK as the next message makes the change too", async () => {
    const k = await failed(read({ plan_ok: true }), true);
    k.state.down = false;
    const next = await k.op("tell", { lines: [{ who: "Asha", text: "ok" }] });
    expect(next.facts.changed).toMatchObject([{ date: DATES[1], meal: "Dinner" }]);
    expect(tuesday(k)).toEqual(["Phulka", "Rajma"]);
    expect(k.households.owed().entries).toEqual([]);
  });
});

describe("a first plan with nothing in it", () => {
  const skipped = { answered: ["special"], skipped: ["familyBreakfast", "familyLunch", "familyDinner"] };
  for (const [name, setup, meals] of [["every meal skipped", skipped, [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }]], ["no meal of theirs is planned", {}, [{ name: "Dinner", planned: false }]]] as const) {
    it(`${name}: the fact that there is nothing to plan yet, no question, and not marked as sent`, async () => {
      const k = await home([read()], setup, meals as never);
      const r = await k.op("plan", {});
      expect(r).toMatchObject({ ok: false, reason: "nothing_to_plan", facts: { notes: [NOTHING_TO_PLAN_FACT] } });
      expect(r.facts.open_questions).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain(PLAN_FAILED);
      expect(k.households.load().setup.firstPlan ?? null).toBeNull();
      expect(k.model.purposes()).toEqual([]);
    });
  }

  it("days planned already are still the first plan", async () => {
    const k = await home([read()]);
    k.plans.save(DATES.map((d) => dinner(d)), "app");
    const r = await k.op("plan", {});
    expect(r).toMatchObject({ ok: true, facts: { open_questions: [FIRST_PLAN_QUESTION] } });
    expect(k.households.load().setup.firstPlan).toBeTruthy();
  });
});
