// Night-before prep (owner, 11 Dec: "if the meal plan has dishes that need soaking, then the reminder needs to send it before"):
// each planned dish keeps what it needs the night before (the catalog's word, else the plan step's prep_ahead) on its row, and
// the 19:00 reminder about tomorrow says one line for each such dish. A dish that needs nothing says nothing.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { prepLine } from "./messages";
import type { PlannedMeal } from "./core/types";

const MON = "2026-11-23", TUE = "2026-11-24";
const meal = (date: string, slot: string, dishes: string[], prep?: PlannedMeal["prep"]): PlannedMeal =>
  ({ date, meal: slot, status: "cook", dishes, plates: [{ who: "household", dishes }], ...(prep ? { prep } : {}) });

const start = async () => {
  const k = await boot({ now: () => new Date(2026, 10, 23, 19) });
  // The once-only "different time?" line is asked already: these tests read the plan message only.
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  const evening = async (): Promise<any> => k.op("get_reminder", { which: "evening" });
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

describe("the evening reminder says what tomorrow needs tonight", () => {
  it("one line per prep dish, at its meal, after the meals; a catalog dish and a tagged one; none for a dish with no prep", async () => {
    const k = await start();
    k.planner.week.plans.save([
      meal(MON, "Dinner", ["Chole", "Phulka"]),
      meal(TUE, "Breakfast", ["Idli", "Coconut chutney"]),
      meal(TUE, "Lunch", ["Ajji's kadale usli", "Phulka"], { "Ajji's kadale usli": "soak_overnight" }),
      meal(TUE, "Dinner", ["Chicken tikka", "Jeera rice"]),
    ], "app");
    const r = await k.evening();
    expect(r.empty).toBe(false);
    expect(r.messages[0].split("\n\n")[0]).toBe([
      "Tomorrow's meal plan:",
      "Breakfast: Idli, Coconut chutney",
      "Lunch: Ajji's kadale usli, Phulka",
      "Dinner: Chicken tikka, Jeera rice",
      "Tonight: set the idli batter to ferment for tomorrow's breakfast.",
      "Tonight: soak the ajji's kadale usli for tomorrow's lunch.",
      "Tonight: marinate the chicken for tomorrow's dinner (Chicken tikka).",
    ].join("\n"));
    // Today's chole is today's: the evening reminder is about tomorrow only.
    expect(r.messages.join("\n")).not.toContain("chickpeas");
  });

  it("no line when tomorrow's dishes need nothing ahead", async () => {
    const k = await start();
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Bhindi sabzi", "Phulka"])], "app");
    const r = await k.evening();
    expect(r.messages.join("\n")).not.toContain("Tonight:");
  });

  it("a reminder with only a prep dish tomorrow and nothing to buy is not empty", async () => {
    const k = await start();
    k.planner.week.plans.save([meal(TUE, "Lunch", ["Rajma", "Steamed rice"])], "app");
    const r = await k.evening();
    expect(r.empty).toBe(false);
    expect(r.messages[0]).toContain("Tonight: soak the rajma for tomorrow's lunch.");
  });

  it("each kind of prep reads as the family would say it", () => {
    expect(prepLine("Rajma", "soak_overnight", "Lunch", "rajma")).toBe("Tonight: soak the rajma for tomorrow's lunch.");
    expect(prepLine("Chole", "soak_overnight", "Dinner", "chickpeas")).toBe("Tonight: soak the chickpeas for tomorrow's dinner (Chole).");
    expect(prepLine("Idli", "ferment_overnight", "Breakfast")).toBe("Tonight: set the idli batter to ferment for tomorrow's breakfast.");
    expect(prepLine("Curd rice", "set_curd", "Leo's tiffin")).toBe("Tonight: set the curd for tomorrow's Leo's tiffin (curd rice).");
    expect(prepLine("Poha", null, "Breakfast")).toBeNull();
  });
});
