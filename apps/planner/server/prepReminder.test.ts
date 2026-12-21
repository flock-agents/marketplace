// Night-before prep (owner, 11 Dec: "if the meal plan has dishes that need soaking, then the reminder needs to send it before"):
// each planned dish keeps what it needs the night before (the catalog's word, else the plan step's prep_ahead) on its row, and
// the 19:00 prep message is about them. A dish that needs nothing says nothing; a day with nothing to do sends nothing.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { prepFact } from "./core/prep";
import type { PlannedMeal } from "./core/types";

const MON = "2026-11-23", TUE = "2026-11-24";
/** What is done on Monday evening for a meal of Tuesday. */
const prep = (task: string, dish: string, slot: string) => ({ task, dish, date: TUE, day: "Tuesday", meal: slot, evening: MON });
const meal = (date: string, slot: string, dishes: string[], tags?: PlannedMeal["prep"]): PlannedMeal =>
  ({ date, meal: slot, status: "cook", dishes, plates: [{ who: "household", dishes }], ...(tags ? { prep: tags } : {}) });

const start = async () => {
  const k = await boot({ now: () => new Date(2026, 10, 23, 19) });
  // The once-only "different time?" line is asked already: these tests read the plan message only.
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  const evening = async (): Promise<any> => k.op("get_reminder", { which: "prep" });
  const prepOf = (dish: string) => k.rows("slot_dishes").find((d) => d.dish === dish)?.prep ?? null;
  return Object.assign(k, { evening, prepOf });
};

describe("a dish's prep is kept on its row", () => {
  it("from the catalog by name; from the plan step's tag for a dish the catalog does not know; the catalog wins over a tag", async () => {
    const k = await start();
    k.planner.week.plans.save([
      meal(TUE, "Breakfast", ["Idli", "Coconut chutney"]),
      meal(TUE, "Lunch", ["Ajji's kadale usli", "Phulka"], { "Ajji's kadale usli": "soak_overnight", Phulka: "marinate" }),
      meal(TUE, "Dinner", ["Bhindi sabzi", "Rajma"]),
    ], "app");
    expect(k.prepOf("Idli")).toBe("ferment_overnight");
    expect(k.prepOf("Coconut chutney")).toBeNull();
    expect(k.prepOf("Ajji's kadale usli")).toBe("soak_overnight");
    // Phulka is in the catalog with nothing to do ahead: a stray tag is not taken.
    expect(k.prepOf("Phulka")).toBeNull();
    expect(k.prepOf("Bhindi sabzi")).toBeNull();
    expect(k.prepOf("Rajma")).toBe("soak_overnight");
  });

  it("a dish kept on its meal keeps its tag when the meal is saved again without one (a revise of another plate)", async () => {
    const k = await start();
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Ajji's kadale usli", "Phulka"], { "Ajji's kadale usli": "soak_overnight" })], "app");
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Ajji's kadale usli", "Jeera rice"])], "app");
    expect(k.prepOf("Ajji's kadale usli")).toBe("soak_overnight");
  });
});

describe("the evening message is what tomorrow needs tonight", () => {
  it("only the prep: every prep dish, and what is only assumed to be made at home; no meals, no cart, no question", async () => {
    const k = await start();
    k.planner.week.plans.save([
      meal(MON, "Dinner", ["Chole", "Phulka"]),
      meal(TUE, "Breakfast", ["Idli", "Coconut chutney"]),
      meal(TUE, "Lunch", ["Ajji's kadale usli", "Phulka"], { "Ajji's kadale usli": "soak_overnight" }),
      meal(TUE, "Dinner", ["Chicken tikka", "Jeera rice"]),
    ], "app");
    const r = await k.evening();
    expect(r.empty).toBe(false);
    // Today's chole is today's: the prep is for the meals ahead only. Batter at home is only assumed.
    expect(r.facts).toEqual({ prep: [prep("set the idli batter to ferment", "Idli", "Breakfast"), prep("soak the ajji's kadale usli", "Ajji's kadale usli", "Lunch"),
      prep("marinate the chicken", "Chicken tikka", "Dinner")], prep_assumed: ["batter"] });
  });

  it("nothing at all when tomorrow's dishes need nothing ahead", async () => {
    const k = await start();
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Bhindi sabzi", "Phulka"])], "app");
    const r = await k.evening();
    expect(r).toMatchObject({ which: "prep", empty: true, facts: {} });
  });

  it("a prep dish tomorrow makes the evening message", async () => {
    const k = await start();
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Rajma", "Steamed rice"])], "app");
    const r = await k.evening();
    expect(r.empty).toBe(false);
    expect(r.facts.prep).toEqual([prep("soak the rajma", "Rajma", "Lunch")]);
  });

  it("each kind of prep names the work, the dish and the meal it is for with its date, never a relative day", () => {
    const say = (dish: string, kind: Parameters<typeof prepFact>[1], slot: string) => prepFact(dish, kind, slot, TUE, MON);
    expect(say("Rajma", "soak_overnight", "Lunch")).toEqual(prep("soak the rajma", "Rajma", "Lunch"));
    expect(say("Idli", "ferment_overnight", "Breakfast")).toEqual(prep("set the idli batter to ferment", "Idli", "Breakfast"));
    expect(say("Curd rice", "set_curd", "Leo's tiffin")).toEqual(prep("set the curd", "Curd rice", "Leo's tiffin"));
  });
});
