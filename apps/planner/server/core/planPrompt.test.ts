// The plan prompt's principles, pinned on its own words (5.8.0-beta.9: moved here from the plan scorer's tests when the scorer and the
// revise went; the prompt is the Y' rewrite of 22 Dec, states rather than steps). No test here judges a plan: they pin what the one
// plan call is told.
import { describe, expect, it } from "bun:test";
import { PLAN_LAST, planPrompt } from "./plan";
import type { Household, PlannedMeal } from "./types";

const need = (id: string, text: string, scope = "plate", hard = false) => ({ id, text, meals: [], hard, scope, said: { quote: text } });
const person = (id: string, name: string, needs: object[] = [], extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [], ...extra });
const HOME = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("veg", "vegetarian", "plate", true)], presence: { usuallyHome: true }, said: [] },
    person("asha", "Asha", [need("a-oil", "low oil")]), person("ravi", "Ravi"),
  ],
  routine: { meals: [{ name: "Lunch", usual: "bread and a side" }, { name: "Dinner", usual: "a base and a stew" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
} as unknown as Household;
const ALL = ["asha", "ravi"];
const meal = (date: string, m: string, dishes: string[], who: string[] = ALL): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })) });
const day = (date: string) => [meal(date, "Lunch", ["Bread", "Side A"]), meal(date, "Dinner", ["Base", "Stew A"])];
const base = { household: HOME, today: "2026-12-01", history: [], dishNotes: [], newDishesPerWeek: 2, targets: [{ date: "2026-12-03", meal: "Dinner" }], fixed: day("2026-12-04") };
const flat = (s: string) => s.replace(/\s+/g, " ");

describe("the planner prompt's principles (fix round 3)", () => {
  it("variety follows the family's own weeks; an added dish takes the place of part of the plate; what is left out says why", () => {
    const p = planPrompt({ ...base, change: "Ravi likes a new dish" } as never);
    const all = flat(`${p.system}\n${p.user}`);
    expect(all).toContain("Each meal rotates through about as many options as their own recent weeks show.");
    expect(all).toContain("a dish added takes the place of part of it");
    expect(JSON.stringify(p.schema)).toContain("left_out");
  });
  // Live 17 t5 (owner, prompt only): a picked "X in place of Y" added X on top and kept Y. Said plainly; the emphasized line stays last.
  it("one dish asked instead of another is a swap, not both", () => {
    const p = planPrompt({ ...base, change: "X at Dinner in place of Y" } as never);
    expect(flat(p.system)).toContain("Asking for one dish instead of another means the swap, not both.");
    expect(p.user.trim().endsWith(PLAN_LAST)).toBe(true);
  });
});

describe("the planner prompt's last line", () => {
  it("the plan ends on the one rule about which meals to change, said nowhere else", () => {
    const plan = planPrompt({ ...base, change: "a little lighter" } as never);
    expect(plan.user.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    const all = `${plan.system}\n${plan.user}`;
    expect(all.split(PLAN_LAST).length).toBe(2);
    expect(all).not.toContain("Change only the meals this needs");
    expect(all).not.toContain("The other meals are fixed");
  });
});

describe("fix round 6", () => {
  // Ruling 2: a dish added for one person's like goes where the family eats that kind of dish and replaces one of the same role.
  it("the plan prompt places a like by the family's own meal pattern, replacing a dish of the same role", () => {
    const p = flat(planPrompt({ household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 } as never).system);
    expect(p).toContain("A dish one person likes or has a lasting wish for is made for everyone at a meal where this family eats that kind of dish, in place of a dish of the same role");
    expect(p).not.toContain("likes or asks for");
  });
  // Owner, 21 Dec (beta.24): every day, always or daily has to be said; otherwise only the meals the request names.
  it("a request's dish goes only on the meals it names", () => {
    const p = flat(planPrompt({ household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 } as never).system);
    expect(p).toContain("A request changes only the meals it names, and in them only what it asks");
    expect(p).not.toContain("every meal it fits");
  });
});

// Fix round 31 (live 24 t12: Ekta's plate, nobody asked about it, was swapped to meet a saved wish).
describe("a plate this request does not ask about", () => {
  // Live 30 t12 (5.8.0-beta.10): curd rice asked for Anay went on Ekta's plate too; a request for some people changes only theirs.
  // Owner, 22 Dec (beta.11): that holds for a one-off; a lasting need, wish, liking or target still shapes the shared dishes.
  it("stays as it is in the plan unless a hard rule breaks on it; a one-off request for some people changes only their plates", () => {
    const p = flat(planPrompt({ household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 } as never).system);
    expect(p).toContain("A one-off request for some people changes only their plates; every other plate stays as it is, unless a hard rule breaks on it.");
    expect(p).toContain("A request that repeats a lasting need, wish, liking or target already saved for them is not a one-off: it shapes the shared dishes as that does.");
    expect(p).not.toContain("an asked dish reaches it because the meal is cooked once");
  });
});
