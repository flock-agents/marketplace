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
/** What the app does with the fields the Butler sends: who, meals, and dates when a day was named. */
const wish = (h: Household, meals: string[], person: string | null = null, dates?: string[]): Household =>
  ({ ...h, routine: { ...h.routine, meals: withWishedMeals(h.routine.meals, [{ meals, person, ...(dates ? { dates } : {}) }]).meals } });
const read = (h: Household, slot: object) => applyChanges(h, { routine: { slots: { upsert: [slot] } } } as any, TODAY);
const names = (h: Household) => h.routine.meals.map((m) => m.name);

describe("a wish for a meal they do not have adds it", () => {
  it("every day, at 17:00, for them alone; another person's joins; the family's opens it", () => {
    const mine = wish(home(), ["evening snack"], "self");
    expect(mine.routine.meals[2]).toMatchObject({ name: "Evening snack", time: "17:00", for: ["self"], weekdays: [] });
    const both = wish(mine, ["Snack"], "naveen");
    expect(names(both)).toEqual(["Lunch", "Breakfast", "Evening snack"]);
    expect(both.routine.meals[2]!.for).toEqual(["self", "naveen"]);
    expect(wish(mine, ["Evening snack"]).routine.meals[2]!.for).toBeUndefined();
  });
  it("a main meal is the family's, whoever asked", () => expect(wish(home(), ["Dinner"], "self").routine.meals[2]!.for).toBeUndefined());
  it("today only: that date; asked for every day later, every day", () => {
    const day = wish(home(), ["Evening snack"], null, [TODAY]);
    expect(day.routine.meals[2]!.dates).toEqual([TODAY]);
    expect(wish(day, ["Evening snack"]).routine.meals[2]!.dates).toBeUndefined();
  });
  it("no meal at all, or a meal they have, adds nothing", () => {
    for (const m of [[], ["every meal"], ["lunch"], ["Lunch box"]]) expect(names(wish(home(), m))).toEqual(["Lunch", "Breakfast"]);
  });
  it("a special dinner is not Dinner, and a morning snack is not the evening one", () => {
    expect(names(wish(home([slot("Festival dinner")]), ["Dinner"]))).toEqual(["Festival dinner", "Dinner"]);
    expect(withWishedMeals([slot("Evening snack")] as any, [{ meals: ["Morning snack"], person: null }]).added).toEqual(["Morning snack"]);
  });
});

describe("a meal the read writes is saved as it wrote it", () => {
  const today = () => home([slot("Lunch"), slot("Evening snack", { id: "evening-snack", for: ["self"], dates: [TODAY] })]);
  const ALL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  it("a snack one person had today, wanted by all every day, is every day and everyone's", () => {
    const s = read(today(), { name: "Evening snack", for: ["household"], weekdays: ALL, dates: [] }).routine.meals[1]!;
    expect(s.dates).toBeUndefined();
    expect(s.for ?? []).toEqual([]);
    expect(s.weekdays).toEqual(ALL);
  });
  it("a change that says no days keeps its dates", () =>
    expect(read(today(), { name: "Evening snack", usual: "fruit", weekdays: [], dates: [] }).routine.meals[1]!.dates).toEqual([TODAY]));
  it("a wish with no meal written adds none: the read is the one to write it", () => {
    const h = applyChanges(home(), { needs: { upsert: [{ node: "self", text: "light", meals: ["Evening snack"], hard: false }] } } as any, TODAY);
    expect(names(h)).toEqual(["Lunch", "Breakfast"]);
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
