// The reminder's two messages (owner, 6 Dec), text in and text out: the plan (Breakfast, Lunch, Dinner, no ingredients, "change
// any of this?") and the shopping (the cart, then the items bought a while ago in one numbered list, answered by number).
import { describe, it, expect } from "bun:test";
import type { MealView } from "./meals";
import { PLAN_QUESTION, planMessage, reminderMessages, shoppingMessage, type ReminderText } from "./messages";

const meal = (slot: string, dishes: string[], extra: Partial<MealView> = {}): MealView =>
  ({ date: "2026-11-24", slot, dishes: dishes.map((name) => ({ name, ingredients: [{ item: name.toLowerCase() }] })), ...extra }) as unknown as MealView;
const base: ReminderText = { which: "evening", meals: [meal("Breakfast", ["poha"]), meal("Lunch", ["rajma chawal", "bhindi"]), meal("Dinner", ["roti", "dal"])],
  added: [], cart_items: [], asks: [], delivery_gap: null, ordered: [], carts: [], empty: false };
const REPLIES = "For each respond with: 1 - low add it; 2 - fine for 3 days; 3 - fine for a week; 4 - fine for 2 weeks; 5 - fine, not sure how long.\nA voice note is fine too.";
const asks = [{ n: 1, item: "tomato ketchup", days_ago: 20 }, { n: 2, item: "atta", days_ago: 31 }];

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

  it("the afternoon's next-day question follows the plan, and stands alone with no meals", () => {
    const feedback = [{ dish: "Besan cheela", from: "suggestion" as const }];
    const line = "Yesterday's plan had Besan cheela, which was new. Did you make it, did you like it, and should I suggest it again?";
    expect(planMessage({ ...base, which: "afternoon", meals: [meal("Dinner", ["dal"])], feedback })).toBe(`Tonight's dinner: dal\n\n${PLAN_QUESTION}\n\n${line}`);
    expect(planMessage({ ...base, which: "afternoon", meals: [], feedback })).toBe(line);
  });
});

describe("the shopping message", () => {
  it("the cart and the stale items, as the owner wrote it", () => {
    expect(shoppingMessage({ ...base, cart_items: ["milk"], asks })).toBe(
      "Your shopping cart has milk for tomorrow. A few other items were bought a while ago. Are they still in stock or should I add them to the cart?\n\n"
      + `1. Tomato ketchup, ordered 20 days ago\n2. Atta, ordered 31 days ago\n\n${REPLIES}`);
  });

  it("the cart items are a natural list, and the delivery gap follows them", () => {
    expect(shoppingMessage({ ...base, cart_items: ["milk", "bread"], delivery_gap: { app: "Zepto", rupees: 35 } }))
      .toBe("Your shopping cart has milk and bread for tomorrow. ₹35 short of free delivery on Zepto.");
    expect(shoppingMessage({ ...base, cart_items: ["milk", "bread", "curd"] })).toBe("Your shopping cart has milk, bread and curd for tomorrow.");
  });

  it("no cart: just the stale list, without \"other\"", () => {
    expect(shoppingMessage({ ...base, asks })).toBe(
      "A few items were bought a while ago. Are they still in stock or should I add them to the cart?\n\n"
      + `1. Tomato ketchup, ordered 20 days ago\n2. Atta, ordered 31 days ago\n\n${REPLIES}`);
  });

  it("one stale item is asked on its own", () => {
    expect(shoppingMessage({ ...base, cart_items: ["milk"], asks: [asks[0]] })).toBe(
      "Your shopping cart has milk for tomorrow. Tomato ketchup was ordered 20 days ago. Is it still in stock or should I add it to the cart?\n\n"
      + "Respond with: 1 - low add it; 2 - fine for 3 days; 3 - fine for a week; 4 - fine for 2 weeks; 5 - fine, not sure how long.\nA voice note is fine too.");
  });

  it("no cart and nothing to ask is no shopping message; no block anywhere", () => {
    expect(shoppingMessage(base)).toBe("");
    expect(reminderMessages(base)).toEqual([planMessage(base)]);
    const both = reminderMessages({ ...base, cart_items: ["milk"], asks });
    expect(both).toHaveLength(2);
    expect(both.join("\n\n")).not.toMatch(/Still in stock\?\.|questions, one at a time/);
  });

  it("an order placed without asking replaces the cart line", () => {
    const lines = [{ item: "milk", qty: 2, price: 30 }, { item: "bread", qty: 1, price: 45 }];
    expect(shoppingMessage({ ...base, cart_items: ["milk", "bread"], ordered: [{ order_id: "o1", app: "zepto" }], carts: [{ order_id: "o1", lines }] }))
      .toBe("I've ordered milk and bread on Zepto, about ₹105.");
  });

  it("the plan comes first, then the shopping", () => {
    const [plan, shop] = reminderMessages({ ...base, cart_items: ["milk"], asks });
    expect(plan.startsWith("Tomorrow's meal plan:")).toBe(true);
    expect(shop.startsWith("Your shopping cart has milk")).toBe(true);
    expect(reminderMessages({ ...base, meals: [], cart_items: ["milk"] })).toEqual(["Your shopping cart has milk for tomorrow."]);
  });
});
