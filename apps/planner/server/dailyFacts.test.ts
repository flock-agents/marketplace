// The facts of the daily message (owner, 21 Dec: the app informs, the agent decides what and how to share): complete, exact,
// and never a ready message. Today is Monday 23 Nov 2026.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { cartItem, dailySay, dishNotes, filled, totalOf } from "./dailyFacts";
import { SHARE_RULE } from "./core/shareRule";
import { REMINDER_PROMPT } from "./routines/reminders";
import { WEEK_PROMPT } from "./routines/weekly-plan";
import type { PlannedMeal } from "./core/types";
import { emptySetup, emptyHousehold } from "./core/householdStore";

const TUE = "2026-11-24";

describe("what the facts are made of", () => {
  it("a cart line keeps its name on the app, quantity and price; no price is no price, never a guess", () => {
    expect(cartItem({ item: "milk", name_on_app: "Taaza 500 ml", qty: 2, price: 30 })).toEqual({ item: "milk", name_on_app: "Taaza 500 ml", qty: 2, price: 30 });
    expect(cartItem({ item: "ghee", name_on_app: null, qty: null, price: null })).toEqual({ item: "ghee", qty: 1 });
  });
  it("a total only when every line has a price", () => {
    expect(totalOf([{ item: "milk", qty: 2, price: 30 }, { item: "bread", qty: 1, price: 45 }])).toBe(105);
    expect(totalOf([{ item: "milk", qty: 2, price: 30 }, { item: "atta", qty: 1, price: null }])).toBeNull();
    expect(totalOf([])).toBeNull();
  });
  it("what holds nothing is left out", () => {
    expect(filled({ meals: [], prep: ["soak the rajma for tomorrow's lunch"], cart: [], week_link: undefined })).toEqual({ prep: ["soak the rajma for tomorrow's lunch"] });
  });
  it("a dish's note once, none for a meal ordered in or a dish with nothing to say", () => {
    const dish = (name: string, video?: string) => ({ name, video: video ? { url: video } : null, last_time: null });
    expect(dishNotes([{ dishes: [dish("Rajma", "https://v/1"), dish("Phulka")] }, { dishes: [dish("rajma", "https://v/1")] }, { ordered_in: true, dishes: [dish("Biryani", "https://v/2")] }] as never))
      .toEqual([{ dish: "Rajma", video: "https://v/1" }]);
  });
});

describe("what the agent is told about them", () => {
  it("the choice is the agent's, a day shared is shared whole, and nothing is changed; no send wording anywhere", () => {
    for (const s of ["yours to decide", "your own words", "or say nothing", "every meal of that day and every dish in it", "a box and a dish made for one person", "Never change a name, a day, a quantity or a price"])
      expect(SHARE_RULE).toContain(s);
    for (const p of [dailySay("morning"), dailySay("prep"), WEEK_PROMPT]) expect(p).toContain(SHARE_RULE);
    for (const p of [dailySay("morning"), dailySay("prep"), WEEK_PROMPT, REMINDER_PROMPT("morning"), REMINDER_PROMPT("prep")])
      expect(p).not.toMatch(/word for word|as written|exactly as|`messages?`|\bsend it\b|\u2014/i);
  });
  it("the evening's guide is about the prep only", () => {
    expect(dailySay("prep")).toContain("`prep_assumed`");
    for (const s of ["`cart`", "`meals`", "`open_questions`"]) expect(dailySay("prep")).not.toContain(s);
  });
});

describe("tomorrow is complete", () => {
  /** A home where one person eats differently and one carries a box. */
  const home = async () => {
    const k = await boot({ now: () => new Date(2026, 10, 23, 9) });
    const h = emptyHousehold();
    const one = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
    k.planner.week.households.save({ household: { ...h, tree: [h.tree[0], one("asha", "Asha"), one("noor", "Noor")] as never,
      routine: { ...h.routine, meals: [{ name: "Breakfast" }, { name: "Noor's tiffin" }, { name: "Lunch" }, { name: "Dinner" }] as never } }, setup: emptySetup() }, "test");
    const meal = (slot: string, plates: PlannedMeal["plates"]): PlannedMeal => ({ date: TUE, meal: slot, status: "cook", dishes: [...new Set(plates.flatMap((p) => p.dishes))], plates });
    k.planner.week.plans.save([
      meal("Breakfast", [{ who: "household", dishes: ["Poha"] }]),
      meal("Noor's tiffin", [{ who: "noor", dishes: ["Paneer roll", "Apple slices"] }]),
      meal("Lunch", [{ who: "asha", dishes: ["Phulka", "Lauki sabzi"] }, { who: "noor", dishes: ["Phulka", "Lauki sabzi", "Boiled egg"] }]),
      { date: TUE, meal: "Dinner", status: "order_in", dishes: [], plates: [] }], "app");
    return k;
  };
  it("every meal and every dish is there, the box and one person's dish with whom it is for, a meal ordered in too", async () => {
    const k = await home();
    const { facts } = await k.op("get_reminder", { which: "morning", date: TUE });
    expect(facts.meals.map((m: any) => [m.date, m.day, m.meal])).toEqual(["Breakfast", "Noor's tiffin", "Lunch", "Dinner"].map((s) => [TUE, "Tuesday", s]));
    const said = Object.fromEntries(facts.meals.map((m: any) => [m.meal, m.dishes]));
    expect(said.Breakfast).toContain("Poha");
    for (const d of ["Paneer roll", "Apple slices"]) expect(said["Noor's tiffin"]).toContain(d);
    for (const d of ["Phulka", "Lauki sabzi", "Boiled egg for Noor"]) expect(said.Lunch).toContain(d);
    expect(said.Dinner).toMatch(/order/i);
  });
  it("the answer has facts and what they are for, and no message to send: Flock 0.35.0 posts only an answer that asks for it", async () => {
    const k = await home();
    for (const which of ["morning", "prep"]) {
      const r = await k.op("get_reminder", { which, date: TUE });
      expect(r.facts_say).toBe(dailySay(which as "morning" | "prep"));
      for (const old of ["message", "messages", "post_message", "text", "said"]) expect(old in r, old).toBe(false);
    }
  });
});
