// How a meal reads to the family: its dishes, and what is made especially for someone. Plates are internal: never listed, never
// "X's plate", never "(not for X and Y)"; a packed copy the same as the meal is not repeated.
import { describe, expect, it } from "bun:test";
import { mealText } from "./render";
import type { PlannedMeal, TreeNode } from "./types";

const node = (id: string, name: string): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
const TREE = [node("yogesh", "Yogesh"), node("kritika", "Kritika"), node("evani", "Evani"), node("appa", "Appa")];
const meal = (dishes: string[], plates: PlannedMeal["plates"], m = "Dinner"): PlannedMeal => ({ date: "2026-12-03", meal: m, status: "cook", dishes, plates });

describe("a meal as the family reads it", () => {
  it("dishes everyone eats show plainly; a dish made for some shows as made for them", () => {
    const m = meal(["Phulka", "Lauki sabzi", "Missi roti"], [
      { who: "yogesh", dishes: ["Phulka", "Lauki sabzi"] }, { who: "kritika", dishes: ["Phulka", "Lauki sabzi"] }, { who: "evani", dishes: ["Missi roti", "Lauki sabzi"] }]);
    expect(mealText(m, TREE)).toBe("Dinner: Phulka, Lauki sabzi, Missi roti for Evani");
  });

  it("everyone's same plate reads as the dishes alone; no plate, no 'not for' list", () => {
    const m = meal(["Phulka", "Dal fry"], TREE.map((n) => ({ who: n.id, dishes: ["Phulka", "Dal fry"] })));
    const text = mealText(m, TREE);
    expect(text).toBe("Dinner: Phulka, Dal fry");
    expect(text).not.toMatch(/plate|not for/i);
  });

  it("boxes never show: packed copies of the meal read as the meal; a packed plate that differs is only a dish for that person", () => {
    const lunch = ["Chapati", "Bhindi sabzi"];
    const same = meal(lunch, [{ who: "appa", dishes: lunch }, { who: "yogesh", dishes: lunch, packed: true }, { who: "kritika", dishes: lunch, packed: true }], "Lunch");
    expect(mealText(same, TREE)).toBe("Lunch: Chapati, Bhindi sabzi");
    const m = meal([...lunch, "Curd rice"], [{ who: "appa", dishes: lunch }, { who: "yogesh", dishes: lunch, packed: true }, { who: "evani", dishes: ["Curd rice"], packed: true }], "Lunch");
    const text = mealText(m, TREE);
    expect(text).toBe("Lunch: Chapati, Bhindi sabzi, Curd rice for Evani");
    expect(text).not.toMatch(/box|tiffin|pack/i);
  });


  it("a kitchen note says whom it is for", () => {
    const m = meal(["Phulka", "Toor dal tadka"], [{ who: "yogesh", dishes: ["Phulka", "Toor dal tadka"] }, { who: "appa", dishes: ["Phulka", "Toor dal tadka"], note: "two phulkas, no rice" }]);
    expect(mealText(m, TREE)).toBe("Dinner: Phulka, Toor dal tadka. two phulkas, no rice for Appa");
  });
});

describe("notes", () => {
  it("only a person's own instruction shows, for them; a meal note never shows", () => {
    const m: PlannedMeal = { ...meal(["Phulka", "Toor dal tadka"], [{ who: "yogesh", dishes: ["Phulka", "Toor dal tadka"] },
      { who: "evani", dishes: ["Phulka", "Toor dal tadka"], note: "less spicy" }]), note: "soak the dal the night before" };
    const text = mealText(m, TREE);
    expect(text).toBe("Dinner: Phulka, Toor dal tadka. less spicy for Evani");
    expect(text).not.toContain("soak");
  });
});

describe("the message and the Week page", () => {
  it("list the same dishes in the same order, a dish for someone said the same way", async () => {
    const { boot } = await import("../testkit");
    const k = await boot({ now: () => new Date("2026-12-01T10:00:00") });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree: [...s.household.tree, ...TREE] } }, "test");
    const m = meal(["Phulka", "Missi roti", "Moong dal"], [{ who: "yogesh", dishes: ["Phulka", "Moong dal"] }, { who: "kritika", dishes: ["Phulka", "Moong dal"] },
      { who: "evani", dishes: ["Missi roti", "Moong dal"], packed: true }]);
    k.planner.week.plans.save([m], "app");
    const week = (await k.owner("GET", "/api/weeks/2026-11-30")).body;
    const view = week.days.find((d: { date: string }) => d.date === "2026-12-03").meals[0];
    const page = view.dishes.map((d: { name: string; for_people: string[] | null }) => (d.for_people ? `${d.name} for ${d.for_people.join(" and ")}` : d.name));
    expect(`Dinner: ${page.join(", ")}`).toBe(mealText(m, TREE));
    expect(view.notes).toEqual([]);
  });
});
