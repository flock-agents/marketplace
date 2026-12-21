// Each meal's facts are its own full dishes (review of #195): nothing the chat's list hides is hidden from the agent.
import { describe, it, expect } from "bun:test";
import { mealFacts } from "./render";
import type { PlannedMeal, RoutineMeal, TreeNode } from "./types";

const TUE = "2026-11-24";
const one = (id: string, name: string): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
const TREE = [one("asha", "Asha"), one("noor", "Noor"), one("ravi", "Ravi")];
const SLOTS = [{ name: "Lunch" }, { name: "Noor's box", for: ["noor"] }, { name: "Dinner" }] as unknown as RoutineMeal[];
const meal = (slot: string, plates: PlannedMeal["plates"], date = TUE): PlannedMeal => ({ date, meal: slot, status: "cook", dishes: [...new Set(plates.flatMap((p) => p.dishes))], plates });
const dishes = (meals: PlannedMeal[]) => Object.fromEntries(mealFacts(meals, TREE, SLOTS).map((f) => [f.meal, f.dishes]));

describe("a meal's facts", () => {
  it("a dish made for one person stays in the family meal when their box holds it too", () => {
    expect(dishes([
      meal("Noor's box", [{ who: "noor", dishes: ["Egg curry", "Rice"] }]),
      meal("Dinner", [{ who: "asha", dishes: ["Phulka", "Dal"] }, { who: "ravi", dishes: ["Phulka", "Dal"] }, { who: "noor", dishes: ["Phulka", "Dal", "Egg curry"] }]),
    ])).toEqual({ "Noor's box": "Egg curry, Rice", Dinner: "Phulka, Dal, Egg curry for Noor" });
  });
  it("a dish most have says who does not", () => {
    expect(dishes([meal("Dinner", [{ who: "asha", dishes: ["Phulka", "Dal"] }, { who: "ravi", dishes: ["Phulka", "Dal"] }, { who: "noor", dishes: ["Phulka", "Curd rice"] }])]))
      .toEqual({ Dinner: "Phulka, Dal (not for Noor), Curd rice for Noor" });
    expect(dishes([meal("Dinner", [{ who: "household", dishes: ["Phulka", "Dal"] }, { who: "noor", dishes: ["Phulka"] }])])).toEqual({ Dinner: "Phulka, Dal (not for Noor)" });
    expect(dishes([meal("Dinner", [{ who: "household", dishes: ["Phulka"] }, { who: "noor", dishes: ["Phulka", "Egg curry"] }, { who: "ravi", dishes: ["Phulka", "Egg curry"] }])])).toEqual({ Dinner: "Phulka, Egg curry for Noor and Ravi" });
  });
  it("every plate's note is there, also on a box only one person eats: what they can't have is never left out", () => {
    const [box] = mealFacts([meal("Noor's box", [{ who: "noor", dishes: ["Vegetable poha"], note: "no onion" }])], TREE, SLOTS);
    expect(box.notes).toEqual(["no onion for Noor"]);
    const [f] = mealFacts([meal("Dinner", [{ who: "asha", dishes: ["Dal"], note: "less salt" }, { who: "noor", dishes: ["Dal", "Egg curry"], note: "two eggs" }])], TREE, SLOTS);
    expect(f.notes).toEqual(["less salt for Asha", "two eggs for Noor"]);
  });
  it("a meal only one person eats says who it is for; one most eat does not list them", () => {
    const [solo, most] = mealFacts([meal("Lunch", [{ who: "noor", dishes: ["Curd rice"] }]), meal("Dinner", [{ who: "asha", dishes: ["Dal"] }, { who: "ravi", dishes: ["Dal"] }])], TREE, SLOTS);
    expect([solo.for, solo.dishes]).toEqual(["Noor", "Curd rice"]);
    expect(most.for).toBeUndefined();
  });
  it("one person who is two entries of the household is named once", () => {
    const tree = [...TREE, one("mother", "Asha"), one("kabir", "Kabir")];
    const [solo, dish] = mealFacts([meal("Lunch", [{ who: "asha", dishes: ["Poha"] }, { who: "mother", dishes: ["Poha"] }]),
      meal("Dinner", [{ who: "asha", dishes: ["Dal", "Curd"] }, { who: "mother", dishes: ["Dal", "Curd"] }, { who: "noor", dishes: ["Dal"] }, { who: "ravi", dishes: ["Dal"] }, { who: "kabir", dishes: ["Dal"] }])], tree, SLOTS);
    expect([solo.for, dish.dishes]).toEqual(["Asha", "Dal, Curd for Asha"]);
  });
  it("a meal for some says for whom, one with no dishes yet says so, one not cooked has its reason", () => {
    const facts = mealFacts([meal("Noor's box", [{ who: "noor", dishes: ["Rice"] }]), meal("Lunch", []), { ...meal("Dinner", []), status: "eat_out" }], TREE, SLOTS);
    expect(facts.map((f) => [f.meal, f.for, f.dishes])).toEqual([["Noor's box", "Noor", "Rice"], ["Lunch", undefined, "no dishes yet"], ["Dinner", undefined, "eating out"]]);
  });
});
