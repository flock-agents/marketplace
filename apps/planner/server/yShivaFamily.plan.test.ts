// Shiva's round 4 run (y-shiva-family, 27 Nov) planned again from its saved rows (yShivaFamily.fixture.ts). What went wrong:
// "Heads up: Mon breakfast and lunch has 3 dishes to cook, more than Lakshmi's 2" on six mornings, every breakfast line said
// "(ragi dosa or oats in place of dosa for appa)" beside appa's own ragi dosa or oats, the school's nut-free note sat on the
// family lunch (the tiffin saved as a snack), and Agastya's curd rice came as "Coconut rice" for everyone.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { weekdayOf } from "./dates";
import { listSlotDays } from "./slotStore";
import { loadYShivaFamily, yPlanModel, Y_FROM, Y_HOUSEHOLD, Y_TO, Y_TODAY } from "./yShivaFamily.fixture";

async function planned() {
  const k = await boot({ model: yPlanModel, now: () => Y_TODAY });
  loadYShivaFamily(k.kit.db, k.kit.emitChange, k.kit.sqlite);
  const r = await k.op("make_plan", { from: Y_FROM, days: 7, household: Y_HOUSEHOLD });
  if (!r.ok) throw new Error(JSON.stringify(r));
  const week = listSlotDays(k.kit.db, { from: Y_FROM, to: Y_TO });
  const at = (date: string, slot: string) => week.find((d) => d.date === date && d.slot === slot);
  const dishes = (date: string, slot: string) => at(date, slot)?.dishes.map((x) => x.dish) ?? [];
  return { message: r.message as string, week, at, dishes, dates: [...new Set(week.flatMap((d) => (d.date ? [d.date] : [])))].sort() };
}

describe("Shiva's run planned again: Lakshmi's mornings, appa's swap, Agastya's tiffin, his curd rice", () => {
  it("Lakshmi cooks breakfast and at most two lunch dishes: the tiffin takes what the morning has, nothing is said over her limit", async () => {
    const p = await planned();
    expect(p.message).not.toMatch(/dishes to cook|more than Lakshmi/);
    // Rice and curd are staples, breakfast is hers beside the two.
    const STAPLES = ["Rice", "Curd"];
    for (const date of p.dates.filter((d) => weekdayOf(d) !== "Sun")) {
      const breakfast = p.dishes(date, "Breakfast");
      const lunch = [...p.dishes(date, "Lunch"), ...p.dishes(date, "Agastya's tiffin")].filter((x) => !STAPLES.includes(x) && !breakfast.includes(x));
      expect(new Set(lunch).size).toBeLessThanOrEqual(2);
    }
  });

  it("no breakfast line says ragi dosa or oats in place of dosa: appa's own breakfast has one of them", async () => {
    const p = await planned();
    expect(p.message).not.toContain("in place of");
    for (const date of p.dates.filter((d) => weekdayOf(d) !== "Thu")) expect(["Ragi dosa", "Oats"]).toContain(p.dishes(date, "appa's breakfast")[0]);
  });

  it("the tiffin is Agastya's lunch on school days: he is off the family lunch then, and its school note with him", async () => {
    const p = await planned();
    for (const date of p.dates.filter((d) => !["Sat", "Sun"].includes(weekdayOf(d)))) {
      expect(p.at(date, "Lunch")!.people).not.toContain("Agastya");
      expect(p.dishes(date, "Agastya's tiffin").length).toBeGreaterThan(0);
    }
    expect(p.message).not.toContain("nut-free");
  });

  it("the dinner read as a flavoured rice in the words \"curd rice\" is their Curd rice, never a coconut rice", async () => {
    const p = await planned();
    const rice = p.dates.map((d) => p.dishes(d, "Dinner")).filter((x) => x.length === 1 && !/upma|khichdi/i.test(x[0]));
    expect(rice.length).toBeGreaterThan(0);
    for (const x of rice) expect(x).toEqual(["Curd rice"]);
  });
});
