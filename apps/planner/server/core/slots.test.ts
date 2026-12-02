// Slots: the family's own meals of the day, on the days they happen. The plan's targets are exactly the slot-days of the range, in
// the family's order and names; a meal eaten out or ordered in on set days is saved as that, not planned.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { slotDays, slotsOf } from "./slots";
import type { RoutineMeal } from "./types";
import type { ModelRequest } from "../model";

const MON_TO_SAT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const keys = (meals: RoutineMeal[], from: string, days: number) => slotDays(meals, from, days).map((t) => `${t.date} ${t.meal}${t.off ? ` (${t.off})` : ""}`);

describe("slot order", () => {
  it("a family's own meal time wins over the default", () => {
    const saved = [{ name: "Dinner", time: "18:30" }, { name: "Evening snack", time: "19:00" }, { name: "Lunch" }];
    expect(slotsOf(saved).map((s) => s.name)).toEqual(["Lunch", "Dinner", "Evening snack"]);
  });

  it("the main meals keep the day's order however they were saved; another slot goes by its time", () => {
    const saved = [{ name: "Dinner" }, { name: "Evening snack", time: "17:00" }, { name: "Lunch" }, { name: "breakfast" }, { name: "Late tea" }];
    expect(slotsOf(saved).map((s) => s.name)).toEqual(["breakfast", "Lunch", "Evening snack", "Dinner", "Late tea"]);
  });
});

describe("slot-days", () => {
  it("lunch and dinner only", () => {
    expect(keys([{ name: "Lunch" }, { name: "Dinner" }], "2026-12-05", 2)).toEqual(["2026-12-05 Lunch", "2026-12-05 Dinner", "2026-12-06 Lunch", "2026-12-06 Dinner"]);
  });

  it("a Sunday brunch in place of breakfast and lunch", () => {
    const meals = [{ name: "Breakfast", weekdays: MON_TO_SAT }, { name: "Sunday brunch", weekdays: ["Sun"], time: "11:00" }, { name: "Lunch", weekdays: MON_TO_SAT }, { name: "Dinner" }];
    expect(keys(meals, "2026-12-05", 2)).toEqual(["2026-12-05 Breakfast", "2026-12-05 Lunch", "2026-12-05 Dinner", "2026-12-06 Sunday brunch", "2026-12-06 Dinner"]);
  });

  it("a festival dinner on one date, in place of dinner that day", () => {
    const meals = [{ name: "Lunch" }, { name: "Dinner", except: ["2026-12-06"] }, { name: "Diwali dinner", dates: ["2026-12-06"] }];
    expect(keys(meals, "2026-12-05", 2)).toEqual(["2026-12-05 Lunch", "2026-12-05 Dinner", "2026-12-06 Lunch", "2026-12-06 Diwali dinner"]);
  });

  it("Saturday dinner ordered in is still the dinner slot, ordered in", () => {
    const meals: RoutineMeal[] = [{ name: "Lunch" }, { name: "Dinner", off: [{ weekdays: ["Sat"], how: "order_in" }] }];
    expect(keys(meals, "2026-12-05", 2)).toEqual(["2026-12-05 Lunch", "2026-12-05 Dinner (order_in)", "2026-12-06 Lunch", "2026-12-06 Dinner"]);
  });
});

describe("a plan over the family's slots", () => {
  it("plans exactly the cooked slot-days, saves the ordered-in one as that, and lists them in the family's order and names", async () => {
    const routine = { meals: [{ name: "breakfast", weekdays: MON_TO_SAT }, { name: "Sunday Brunch", weekdays: ["Sun"], time: "11:00" }, { name: "lunch", weekdays: MON_TO_SAT },
      { name: "Dinner", off: [{ weekdays: ["Sat"], how: "order_in" as const }] }], where: [], cooks: [], words: [] };
    const asked = (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => new Date("2026-12-01T10:00:00") });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, routine } }, "test");
    const r = await k.op("plan", { from: "2026-12-05", days: 2 });
    const targets = [...model.calls[0].user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
    expect(targets).toEqual(["2026-12-05|breakfast", "2026-12-05|lunch", "2026-12-06|Sunday Brunch", "2026-12-06|Dinner"]);
    expect(r.message).toContain("*Saturday*\nbreakfast: Poha\nlunch: Poha\nDinner: ordering in\n\n*Sunday*\nSunday Brunch: Poha\nDinner: Poha");
  });
});
