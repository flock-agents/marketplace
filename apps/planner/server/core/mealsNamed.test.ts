import { describe, expect, it } from "bun:test";
import { applyChanges } from "./edits";
import { emptyHousehold } from "./householdStore";
import { withMainMeals, withWishedMeals } from "./mealsNamed";
import type { Household } from "./types";

const TODAY = "2026-12-28";
const node = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true, stays: [], away: [] }, said: [] });
const slot = (name: string, more = {}) => ({ id: name.toLowerCase(), name, weekdays: [], off: [], ...more });
function home(meals = [slot("Lunch"), slot("Breakfast")]): Household {
  const e = emptyHousehold();
  const top = e.tree.length ? e.tree : [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }];
  return { ...e, tree: [...top, node("self", "Me"), node("naveen", "Naveen")] as any, routine: { ...e.routine, meals: meals as any } };
}
const wish = (h: Household, text: string, meals: string[], who = "household", more = {}) =>
  applyChanges(h, { needs: { upsert: [{ node: who, text, meals, hard: false, said: { quote: text, by: "Asha", on: TODAY }, ...more }] } } as any, TODAY);
const names = (h: Household) => h.routine.meals.map((m) => m.name);

describe("a wish for a meal they do not have adds it", () => {
  it("live 28 Dec: 'And protein packed dinner' adds Dinner, every day, and keeps the wish", () => {
    const h = wish(home(), "Protein packed dinner", ["Dinner"]);
    expect(names(h)).toEqual(["Lunch", "Breakfast", "Dinner"]);
    expect(h.routine.meals[2]).toMatchObject({ weekdays: [] });
    expect(h.tree.find((n) => n.kind === "household")!.needs.map((n) => n.text)).toEqual(["Protein packed dinner"]);
  });
  it("'I want something light for evening snack': every day, at 17:00, for them alone; another person's joins; the family's opens it", () => {
    const mine = wish(home(), "something light", ["evening snack"], "self");
    expect(mine.routine.meals[2]).toMatchObject({ name: "Evening snack", time: "17:00", for: ["self"] });
    const both = wish(mine, "fruit", ["Snack"], "naveen");
    expect(names(both)).toEqual(["Lunch", "Breakfast", "Evening snack"]);
    expect(both.routine.meals[2]!.for).toEqual(["self", "naveen"]);
    expect(wish(mine, "something light", ["Evening snack"]).routine.meals[2]!.for).toBeUndefined();
  });
  it("a main meal is the family's, whoever asked", () => expect(wish(home(), "more protein", ["Dinner"], "self").routine.meals[2]!.for).toBeUndefined());
  it("today only: that date; asked for every day later, every day", () => {
    const day = wish(home(), "something light", ["Evening snack"], "household", { from: TODAY, to: TODAY });
    expect(day.routine.meals[2]!.dates).toEqual([TODAY]);
    expect(wish(day, "something light", ["Evening snack"]).routine.meals[2]!.dates).toBeUndefined();
  });
  it("a refusal, no meal at all, or a meal they have adds nothing", () => {
    for (const [t, m] of [["no evening snack", ["Evening snack"]], ["no sweets", ["Snack"]], ["less oil", []], ["less oil", ["every meal"]], ["more veg", ["lunch"]], ["dry food", ["Lunch box"]]] as const)
      expect(names(wish(home(), t, [...m]))).toEqual(["Lunch", "Breakfast"]);
  });
  it("a special dinner is not Dinner, and a morning snack is not the evening one", () => {
    expect(names(wish(home([slot("Festival dinner")]), "light", ["Dinner"]))).toEqual(["Festival dinner", "Dinner"]);
    expect(withWishedMeals([slot("Evening snack")] as any, [{ text: "fruit", meals: ["Morning snack"], person: null }]).added).toEqual(["Morning snack"]);
  });
  it("a meal taken away in the same change stays away", () => {
    const h = applyChanges(home([slot("Lunch"), slot("Dinner")]), { needs: { upsert: [{ node: "household", text: "light", meals: ["Dinner"], hard: false }] }, routine: { slots: { remove: ["dinner"] } } } as any, TODAY);
    expect(names(h)).toEqual(["Lunch"]);
  });
});

describe("breakfast, lunch and dinner for everyone", () => {
  it("a missing one is added; one they left out is not", () => {
    expect(names(withMainMeals(home(), []))).toEqual(["Lunch", "Breakfast", "Dinner"]);
    expect(names(withMainMeals(home([slot("Dinner")]), ["breakfast", "lunch"]))).toEqual(["Dinner"]);
  });
  it("a meal eaten out is not one to plan, and nothing missing changes nothing", () => {
    const h = home([slot("Breakfast"), slot("Dinner")]);
    expect(names(withMainMeals({ ...h, routine: { ...h.routine, where: [{ who: "self", meal: "Lunch", weekdays: [], where: "out" }] } }, []))).toEqual(["Breakfast", "Dinner"]);
    const all = home([slot("Breakfast"), slot("Lunch"), slot("Dinner")]);
    expect(withMainMeals(all, [])).toBe(all);
  });
});
