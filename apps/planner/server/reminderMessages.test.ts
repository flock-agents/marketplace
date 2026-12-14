// The reminder's two messages (owner, 6 Dec; the simple cart, 14 Dec), text in and text out: the plan (Breakfast, Lunch,
// Dinner, no ingredients, "change any of this?") and, at 7 pm only, the shopping: tomorrow's cart per shop, said once.
import { describe, it, expect } from "bun:test";
import type { MealView } from "./meals";
import { PLAN_QUESTION, planMessage, reminderMessages, shoppingMessage, type ReminderText } from "./messages";

const meal = (slot: string, dishes: string[], extra: Partial<MealView> = {}): MealView =>
  ({ date: "2026-11-24", slot, dishes: dishes.map((name) => ({ name, ingredients: [{ item: name.toLowerCase() }] })), ...extra }) as unknown as MealView;
const base: ReminderText = { which: "evening", meals: [meal("Breakfast", ["poha"]), meal("Lunch", ["rajma chawal", "bhindi"]), meal("Dinner", ["roti", "dal"])],
  added: [], cart_items: [], tomorrow: [], delivery_gap: null, ordered: [], carts: [], empty: false };
const zepto = (items: string[], total: number | null = null) => ({ app: "zepto", items, total });

describe("the plan message", () => {
  it("is the owner's text: each meal on its line, then the question; no ingredient line", () => {
    expect(planMessage(base)).toBe(`Tomorrow's meal plan:\nBreakfast: poha\nLunch: rajma chawal, bhindi\nDinner: roti, dal\n\n${PLAN_QUESTION}`);
    expect(PLAN_QUESTION).toBe("Do you want to change any of this? Or let's go ahead with this as plan?");
    expect(planMessage(base)).not.toContain("Do you have");
  });

  it("one meal is still a list; the afternoon one is tonight's dinner", () => {
    expect(planMessage({ ...base, meals: [meal("Lunch", ["rajma"])] })).toBe(`Tomorrow's meal plan:\nLunch: rajma\n\n${PLAN_QUESTION}`);
    expect(planMessage({ ...base, which: "afternoon", meals: [meal("Dinner", ["methi thepla"])] })).toBe(`Tonight's dinner: methi thepla\n\n${PLAN_QUESTION}`);
  });

  it("a meal ordered in says so; no meals and nothing else to ask is no plan message", () => {
    expect(planMessage({ ...base, meals: [meal("Dinner", [], { ordered_in: true })] })).toContain("Dinner: ordering in");
    expect(planMessage({ ...base, meals: [] })).toBe("");
    expect(planMessage({ ...base, empty: true })).toBe("");
  });

  it("the afternoon's plan message is the plan and its question, with no question about a dish (owner, 11 Dec)", () => {
    expect(planMessage({ ...base, which: "afternoon", meals: [meal("Dinner", ["dal"])] })).toBe(`Tonight's dinner: dal\n\n${PLAN_QUESTION}`);
  });
});

describe("the shopping message", () => {
  it("is tomorrow's cart on the shop, about what it costs, then remove or order (owner, 14 Dec)", () => {
    expect(shoppingMessage({ ...base, tomorrow: [zepto(["milk", "curd", "onions"], 412)] }))
      .toBe("Tomorrow's cart on Zepto: milk, curd, onions, about ₹412. Remove any, or say order.");
  });

  it("what is still on the cart from before is named after what is new, and the cost is the whole cart's (owner, 14 Dec evening)", () => {
    expect(shoppingMessage({ ...base, tomorrow: [{ ...zepto(["eggs"], 420), before: ["milk", "curd"] }] }))
      .toBe("Tomorrow's cart on Zepto: eggs. Still on it from before: milk, curd. About ₹420 in all. Remove any, or say order.");
    expect(shoppingMessage({ ...base, tomorrow: [{ app: "zomato-blinkit", items: ["ghee"], before: ["salt"], total: null }] }))
      .toBe("Tomorrow's cart on Blinkit: ghee. Still on it from before: salt. Remove any, or say order.");
  });

  it("a shop priced only at checkout (a browser shop) says no price; a line with no price says none either", () => {
    expect(shoppingMessage({ ...base, tomorrow: [{ app: "zomato-blinkit", items: ["ghee", "salt"], total: null }] }))
      .toBe("Tomorrow's cart on Blinkit: ghee, salt. Remove any, or say order.");
  });

  it("the free-delivery gap follows the carts; two shops are two lines", () => {
    expect(shoppingMessage({ ...base, tomorrow: [zepto(["milk"], 30), { app: "bigbasket", items: ["atta"], total: null }], delivery_gap: { app: "Zepto", rupees: 35 } }))
      .toBe("Tomorrow's cart on Zepto: milk, about ₹30. Tomorrow's cart on BigBasket: atta. ₹35 short of free delivery on Zepto. Remove any, or say order.");
  });

  it("nothing on tomorrow's cart is no shopping message; the afternoon never has one; no block anywhere", () => {
    expect(shoppingMessage(base)).toBe("");
    expect(reminderMessages(base)).toEqual([planMessage(base)]);
    const afternoon = { ...base, which: "afternoon" as const, meals: [meal("Dinner", ["dal"])], tomorrow: [zepto(["milk"], 30)] };
    expect(shoppingMessage(afternoon)).toBe("");
    expect(reminderMessages(afternoon)).toEqual([planMessage(afternoon)]);
    const both = reminderMessages({ ...base, tomorrow: [zepto(["milk"], 30)] });
    expect(both).toHaveLength(2);
    expect(both.join("\n\n")).not.toMatch(/in stock|bought a while ago|1 - low/);
  });

  it("an order placed without asking replaces the cart line", () => {
    const lines = [{ item: "milk", qty: 2, price: 30 }, { item: "bread", qty: 1, price: 45 }];
    expect(shoppingMessage({ ...base, tomorrow: [zepto(["milk", "bread"], 105)], ordered: [{ order_id: "o1", app: "zepto" }], carts: [{ order_id: "o1", lines }] }))
      .toBe("I've ordered milk and bread on Zepto, about ₹105.");
  });

  it("the plan comes first, then the shopping", () => {
    const [plan, shop] = reminderMessages({ ...base, tomorrow: [zepto(["milk"])] });
    expect(plan.startsWith("Tomorrow's meal plan:")).toBe(true);
    expect(shop).toBe("Tomorrow's cart on Zepto: milk. Remove any, or say order.");
    expect(reminderMessages({ ...base, meals: [], tomorrow: [zepto(["milk"])] })).toEqual(["Tomorrow's cart on Zepto: milk. Remove any, or say order."]);
  });
});
