// Slots: the family's own meals of the day, on the days they happen. The plan's targets are exactly the slot-days of the range, in
// the family's order and names; a meal eaten out or ordered in on set days is saved as that, not planned.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, said } from "./fakeModel.fixture";
import { inSlotOrder, slotDays, slotsOf, slotsToRead } from "./slots";
import { mondayOf } from "../dates";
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

// Owner, 17 Dec (live run 7 bug 12): the Week page's "Planned" time is the week's last re-plan or update, not its first plan.
describe("the Week page's planned time", () => {
  it("moves on with every re-plan or update of the week's meals", async () => {
    const k = await boot({ model: fakeModel({}), now: () => new Date("2026-12-03T05:00:00") });
    const week = async () => (await k.owner("GET", `/api/weeks/${mondayOf("2026-12-03")}`)).body.planned_at as string;
    const lunch = (dishes: string[]) => ({ date: "2026-12-03", meal: "Lunch", status: "cook", dishes, plates: [] }) as never;
    k.planner.week.plans.save([lunch(["Phulka", "Dal"]), { date: "2026-12-04", meal: "Lunch", status: "cook", dishes: ["Rice"], plates: [] } as never], "test");
    const first = await week();
    await Bun.sleep(5);
    k.planner.week.plans.save([lunch(["Phulka", "Rajma"])], "app");
    const second = await week();
    expect(second > first).toBe(true);
  });
});

describe("a day's meals on the Week page", () => {
  // Live run 6: the Week page showed "Snack box · Nothing planned" on Saturday and Sunday, days the school box never happens.
  it("each day says the slots that happen on it, so a slot that does not happen that day is not shown as nothing planned", async () => {
    const k = await boot({ model: fakeModel({}), now: () => new Date("2026-12-03T05:00:00") });
    const s = k.planner.week.households.load();
    const routine = { meals: [{ name: "Snack box", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] }, { name: "Lunch" }, { name: "Dinner", except: ["2026-12-04"] }], where: [], cooks: [], words: [] };
    k.planner.week.households.save({ ...s, household: { ...s.household, routine } }, "test");
    const days = (await k.owner("GET", `/api/weeks/${mondayOf("2026-12-03")}`)).body.days as { date: string; slots?: string[] }[];
    expect(days.find((d) => d.date === "2026-12-03")!.slots).toEqual(["Snack box", "Lunch", "Dinner"]);
    expect(days.find((d) => d.date === "2026-12-04")!.slots).toEqual(["Snack box", "Lunch"]);
    expect(days.find((d) => d.date === "2026-12-05")!.slots).toEqual(["Lunch", "Dinner"]);
    const { slotsOnDay } = await import("../../src/pages/format");
    const all = ["Snack box", "Lunch", "Dinner"];
    // Saturday: no Snack box; a meal saved at a slot that does not happen still shows; no slots said (no routine yet): all.
    expect(slotsOnDay(all, { slots: ["Lunch", "Dinner"], meals: [] })).toEqual(["Lunch", "Dinner"]);
    expect(slotsOnDay(all, { slots: ["Lunch", "Dinner"], meals: [{ slot: "snack box", dishes: [{}], ordered_in: false }] })).toEqual(all);
    expect(slotsOnDay(all, { meals: [] })).toEqual(all);
    expect(slotsOnDay(all, undefined)).toEqual(all);
  });

  it("are listed in the family's slot order, not the order they were saved in", async () => {
    const k = await boot({ model: fakeModel({}), now: () => new Date("2026-12-03T05:00:00") });
    const s = k.planner.week.households.load();
    const routine = { meals: [{ name: "Lunch" }, { name: "Dinner", weekdays: MON_TO_SAT, off: [{ weekdays: ["Sun"], how: "order_in" as const }] }, { name: "breakfast" }], where: [], cooks: [], words: [] };
    k.planner.week.households.save({ ...s, household: { ...s.household, routine } }, "test");
    const cooked = (meal: string) => ({ date: "2026-12-06", meal, status: "cook" as const, dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] });
    // Sunday's dinner, ordered in, was saved first; then lunch; then breakfast.
    k.planner.week.plans.save([{ date: "2026-12-06", meal: "Dinner", status: "order_in", dishes: [], plates: [] }], "test");
    k.planner.week.plans.save([cooked("Lunch")], "test");
    k.planner.week.plans.save([cooked("Breakfast")], "test");
    const sunday = (await k.owner("GET", `/api/weeks/${mondayOf("2026-12-06")}`)).body.days.find((d: { date: string }) => d.date === "2026-12-06").meals;
    expect(sunday.map((m: { slot: string }) => m.slot)).toEqual(["Breakfast", "Lunch", "Dinner"]);
  });

  it("Breakfast, Lunch, Dinner always in that order, whatever times are saved (owner, 6 Dec)", () => {
    const odd = [{ name: "Dinner", time: "07:00" }, { name: "Lunch", time: "06:00" }, { name: "Breakfast", time: "21:00" }];
    const day = [{ slot: "dinner" }, { slot: "Lunch" }, { slot: "Breakfast" }];
    expect(inSlotOrder(odd, day, (x) => x.slot).map((x) => x.slot)).toEqual(["Breakfast", "Lunch", "dinner"]);
    // Names that match no saved slot (the bug: saved row order stood) are still the main meals.
    expect(inSlotOrder([{ name: "Supper" }], day, (x) => x.slot).map((x) => x.slot)).toEqual(["Breakfast", "Lunch", "dinner"]);
  });

  it("another meal goes right after the main meal before it by its time; before breakfast, after breakfast; untimed, by its name", () => {
    const meals = [{ name: "Dinner" }, { name: "Evening tea", time: "17:00" }, { name: "Leo's tiffin", time: "07:30" }, { name: "Bedtime milk", time: "22:00" },
      { name: "Lunch" }, { name: "Late snack" }, { name: "Breakfast" }];
    const day = meals.map((m) => ({ slot: m.name }));
    expect(inSlotOrder(meals, day, (x) => x.slot).map((x) => x.slot))
      .toEqual(["Breakfast", "Leo's tiffin", "Lunch", "Evening tea", "Dinner", "Bedtime milk", "Late snack"]);
    // The Week page's rows read the same way; with nothing saved, the three main meals.
    expect(slotsToRead(meals).map((m) => m.name)).toEqual(["Breakfast", "Leo's tiffin", "Lunch", "Evening tea", "Dinner", "Bedtime milk", "Late snack"]);
    expect(slotsToRead([]).map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    // A box with no time: where a part of its name puts it, else with breakfast, never after dinner (owner, 10 Dec).
    const boxes = [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }, { name: "School snack box", for: ["son"] }, { name: "Evening snack" }];
    expect(slotsToRead(boxes).map((m) => m.name)).toEqual(["Breakfast", "School snack box", "Lunch", "Evening snack", "Dinner"]);
    expect(slotsOf(boxes).map((m) => m.name)).toEqual(["Breakfast", "School snack box", "Lunch", "Evening snack", "Dinner"]);
    // A main meal's own saved time places the others around it: lunch at 14:30, a 14:00 snack is still before it.
    expect(inSlotOrder([{ name: "Lunch", time: "14:30" }, { name: "Snack", time: "14:00" }], [{ slot: "Lunch" }, { slot: "Snack" }, { slot: "Breakfast" }], (x) => x.slot)
      .map((x) => x.slot)).toEqual(["Breakfast", "Snack", "Lunch"]);
  });

  it("a meal under no saved slot's name goes after the family's slots, in its saved order", () => {
    const saved = [{ slot: "Dinner" }, { slot: "Festival dinner" }, { slot: "Late tea" }, { slot: "lunch" }];
    expect(inSlotOrder([{ name: "Lunch" }, { name: "Dinner" }], saved, (x) => x.slot).map((x) => x.slot)).toEqual(["lunch", "Dinner", "Festival dinner", "Late tea"]);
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

  it("the cook's Mon to Sat dinner ordered in on Sunday: Sunday still has its dinner, ordered in", () => {
    const meals: RoutineMeal[] = [{ name: "Lunch", weekdays: MON_TO_SAT }, { name: "Dinner", weekdays: MON_TO_SAT, off: [{ weekdays: ["Sun"], how: "order_in" }] }];
    expect(keys(meals, "2026-12-05", 2)).toEqual(["2026-12-05 Lunch", "2026-12-05 Dinner", "2026-12-06 Dinner (order_in)"]);
  });

  it("an unplanned slot has no days", () => {
    const meals: RoutineMeal[] = [{ name: "Breakfast" }, { name: "School lunch", planned: false }];
    expect(keys(meals, "2026-12-07", 7).filter((k) => k.includes("School lunch"))).toEqual([]);
    expect(keys(meals, "2026-12-07", 7)).toHaveLength(7);
  });

  it("a school-days custom slot is on every school day", () => {
    const meals: RoutineMeal[] = [{ name: "Bus snack", for: ["child"], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], time: "15:00" }];
    expect(keys(meals, "2026-12-07", 7)).toEqual(["2026-12-07 Bus snack", "2026-12-08 Bus snack", "2026-12-09 Bus snack", "2026-12-10 Bus snack", "2026-12-11 Bus snack"]);
  });

  it("an off day never brings back a date the slot is not on", () => {
    const meals: RoutineMeal[] = [{ name: "Dinner", except: ["2026-12-06"], off: [{ weekdays: ["Sun"], how: "order_in" }] }];
    expect(keys(meals, "2026-12-06", 1)).toEqual([]);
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
    expect(said(r)).toContain("*Saturday*\n• breakfast: Poha\n• lunch: Poha\n• Dinner: ordering in\n\n*Sunday*\n• Sunday Brunch: Poha\n• Dinner: Poha");
  });
});

describe("a day nobody cooks counts as planned", () => {
  // Thursday 3 Dec: the cook is off on Sundays; Sunday dinner is ordered in, said either as a set day or decided by the planner.
  const FIRST = { from: "2026-12-03", days: 3 }, REST = { from: "2026-12-06", days: 4 };
  const answer = (orderedIn: (id: string) => boolean) => (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => {
    const id = `${m[1]}|${m[2]}`;
    return orderedIn(id) ? { id, status: "order_in", dishes: [], plates: [] } : { id, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] };
  }) });
  async function run(meals: RoutineMeal[], orderedIn: (id: string) => boolean = () => false) {
    const model = fakeModel({ plan: [answer(orderedIn)], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => new Date("2026-12-03T05:00:00") });
    const s = k.planner.week.households.load();
    const routine = { meals, where: [], cooks: [], words: [] };
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...s, household: { ...s.household, routine }, setup: { ...s.setup, answered: all, grocery: { reofferedAt: "2026-12-02T10:00:00Z" } } }, "test");
    expect((await k.op("plan", FIRST)).ok).toBe(true);
    const now = k.planner.week.households.load();
    k.planner.week.households.save({ ...now, setup: { ...now.setup, feedbackAt: "2026-12-03T06:00:00Z", settledAt: "2026-12-03T06:00:00Z" } }, "test");
    expect((await k.op("plan", REST)).ok).toBe(true);
    const sunday = (await k.owner("GET", `/api/weeks/${mondayOf("2026-12-06")}`)).body.days.find((d: { date: string }) => d.date === "2026-12-06").meals;
    return { status: await k.op("status", {}), sunday };
  }

  it("a set day (the cook's Mon to Sat dinner, ordered in on Sunday): saved and shown ordered in, the setup goes past the rest of the week", async () => {
    const { status, sunday } = await run([{ name: "Lunch" }, { name: "Dinner", weekdays: MON_TO_SAT, off: [{ weekdays: ["Sun"], how: "order_in" }] }]);
    expect(sunday.map((m: { slot: string; ordered_in: boolean; skip: string | null }) => [m.slot, m.ordered_in, m.skip]).sort()).toEqual([["Dinner", true, "ordered_in"], ["Lunch", false, null]]);
    expect(status.focus).not.toContain("the rest of the week comes with planner_tell");
    expect(status.done).toBe(true);
  });

  it("the planner decides Sunday's meals are ordered in: saved and shown ordered in, the setup goes past the rest of the week", async () => {
    const { status, sunday } = await run([{ name: "Lunch" }, { name: "Dinner" }], (id) => id.startsWith("2026-12-06|"));
    expect(sunday.map((m: { slot: string; ordered_in: boolean }) => [m.slot, m.ordered_in]).sort()).toEqual([["Dinner", true], ["Lunch", true]]);
    expect(status.done).toBe(true);
  });

  it("no meal of the family's happens on Sunday at all: nothing is left to plan there, the setup goes past the rest of the week", async () => {
    const { status, sunday } = await run([{ name: "Lunch", weekdays: MON_TO_SAT }, { name: "Dinner", weekdays: MON_TO_SAT }]);
    expect(sunday).toEqual([]);
    expect(status.focus).not.toContain("the rest of the week comes with planner_tell");
    expect(status.done).toBe(true);
  });
});
