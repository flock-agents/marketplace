// The meal score's view of a faster's plate (score/views.ts, design 07) on a hand-made week, no database and no model: where a
// fast with its foods binds, a dish on their plate that is not fasting food fails their critical need; with the common dishes
// not for them, their plate is their fasting food and passes the gates.
import { describe, expect, it } from "bun:test";
import { dishKey } from "../dishText";
import { slotFacts, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { DietProfile } from "../profiles";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import { FACTORS, isPersonFactor } from "./factors";
import { scoreMeal } from "./mealScore";
import { DEFAULT_PROFILE } from "./profile";
import { mealViews, type PastMeal, type PlannedDish } from "./views";

const PEOPLE = ["Lalitha", "Ravi"];
const slot = (name: string, order: number): Slot => ({ id: name, name, kind: "main", addon_of: null, usual_people: PEOPLE, days: [], skip_days: [], order, active: true,
  extras: false, templates: null });
const SLOTS = [slot("Breakfast", 10), slot("Lunch", 30)];
const lib = (name: string, slotName: string, kind: string | null): LibraryDish => ({ id: `${slotName}|${name}`, key: dishKey(name), slot: slotName, name, frequency: null,
  days: null, said: null, contains: [], contains_read: ["egg", "meat", "fish", "onion_garlic"], origin: "setup_named", suggested: false, untried: false, offers: 0,
  disliked: false, prep: null, video_url: null, video_title: null, video_thumbnail: null, rating: null, rating_note: null, rated_on: null, rated_by: null, ratings: [],
  kind, sub: null, catalog_item: null });
const LIBRARY = [lib("Poha", "Breakfast", "Poha"), lib("Aloo sabzi", "Lunch", "Sabzi"), lib("Dal", "Lunch", "Dal"), lib("Rice", "Lunch", "Rice")];
const fast = (o: Partial<Rule>): Rule => ({ id: "f", hard: true, what: "fasting", who: "Lalitha", slots: null, days: null, items: null, to: null, targets: null, gives: null,
  frequency: null, per_meal: null, fasting_food: null, quote: "", ...o });
const NAVRATRI = fast({ slots: ["Breakfast"], fasting_food: ["sabudana", "fruit"], from_date: "2026-12-01", to_date: "2026-12-03", quote: "Navratri: only sabudana and fruit" });
const EKADASHI = fast({ days: ["Wed"], fasting_food: ["fruit", "milk", "sabudana"], quote: "no grains on Ekadashi" });

const day = (date: string, slotName: string): PlanDay => ({ date, slot: slotName, people: PEOPLE, guests: [], occasion: null, new_dishes_allowed: null, skip: null,
  edited: false, fixed: true, why: [], fasting: [], dishes: [], note: null });
const planned = (name: string, notFor: string[] = []): PlannedDish => ({ name, new: false, not_for: notFor, for_people: [] });

/** One meal of a week with this rule, scored: its view and its gates. */
function scored(rule: Rule, date: string, slotName: string, dishes: PlannedDish[]) {
  const d = { ...day(date, slotName), dishes: dishes.map((x) => x.name) };
  const w: Week = { days: [d], slots: new Map(SLOTS.map((s) => [s.name.toLowerCase(), slotFacts(s, LIBRARY, [])])), rules: [rule], library: LIBRARY, facts: new Map(),
    done: new Set(), newDishes: new Map() };
  const [view] = mealViews({ w, meals: [{ day: d, dishes }], past: [], people: PEOPLE.map((name) => ({ name, age: 40 })), profiles: [],
    kitchen: { cooks: [], weekly: null, slots: SLOTS }, profile: DEFAULT_PROFILE, cuisines: [], today: null });
  const gates = scoreMeal(view, DEFAULT_PROFILE).gates;
  return { view, gate: (g: string) => gates.find((x) => x.gate === g)!, plate: (e: string) => view.eaters.find((x) => x.name === e)!.plate.map((x) => x.name) };
}

describe("a fast with its foods in the critical gate", () => {
  it("Navratri: Sabudana khichdi on her plate keeps her fast", () => {
    const s = scored(NAVRATRI, "2026-12-01", "Breakfast", [planned("Sabudana khichdi")]);
    expect(s.gate("critical").ok).toBe(true);
    expect(s.plate("Lalitha")).toEqual(["Sabudana khichdi"]);
  });
  it("Navratri: Poha, or roti and sabzi, on her plate breaks it, in plain words", () => {
    expect(scored(NAVRATRI, "2026-12-01", "Breakfast", [planned("Poha")]).gate("critical"))
      .toMatchObject({ ok: false, who: ["Lalitha"], reason: 'Poha is not fasting food: against Lalitha\'s fast "Navratri: only sabudana and fruit"' });
    expect(scored(NAVRATRI, "2026-12-01", "Breakfast", [planned("Chapati"), planned("Aloo sabzi")]).gate("critical")).toMatchObject({ ok: false, who: ["Lalitha"] });
  });
  it("Navratri: Poha not for her, her plate is her fasting food: both gates pass, and it costs no cooking", () => {
    const s = scored(NAVRATRI, "2026-12-01", "Breakfast", [planned("Poha", ["Lalitha"])]);
    expect(s.gate("critical").ok).toBe(true);
    expect(s.gate("full_plate").ok).toBe(true);
    expect(s.plate("Lalitha")).toEqual(["Sabudana, fruit"]);
    expect(s.plate("Ravi")).toEqual(["Poha"]);
    expect(s.view.eaters[0].plate[0]).toMatchObject({ role: "complete", forPeople: ["Lalitha"], made: true });
    expect(s.view.dishes.map((x) => x.name)).toEqual(["Poha"]);
  });
  it("Navratri: Poha not for her and only an aloo bhaja left: her plate still gets her fasting food", () => {
    const s = scored(NAVRATRI, "2026-12-01", "Breakfast", [planned("Poha", ["Lalitha"]), planned("Alu bhaja")]);
    expect(s.gate("critical").ok).toBe(true);
    expect(s.plate("Lalitha")).toEqual(["Alu bhaja", "Sabudana, fruit"]);
  });
  it("Ekadashi, no grains: rice and dal on her plate break it; not for her, she has fruit, milk and sabudana", () => {
    expect(scored(EKADASHI, "2026-12-02", "Lunch", [planned("Rice"), planned("Dal")]).gate("critical")).toMatchObject({ ok: false, who: ["Lalitha"] });
    const off = scored(EKADASHI, "2026-12-02", "Lunch", [planned("Rice", ["Lalitha"]), planned("Dal", ["Lalitha"])]);
    expect(off.gate("critical").ok).toBe(true);
    expect(off.gate("full_plate").ok).toBe(true);
    expect(off.plate("Lalitha")).toEqual(["Fruit, milk, sabudana"]);
  });
  it("a day the fast does not bind changes nothing", () => {
    const s = scored(NAVRATRI, "2026-11-30", "Breakfast", [planned("Poha")]);
    expect(s.gate("critical").ok).toBe(true);
    expect(s.plate("Lalitha")).toEqual(["Poha"]);
    expect(scored(EKADASHI, "2026-12-01", "Lunch", [planned("Rice"), planned("Dal")]).gate("critical").ok).toBe(true);
  });
});

describe("a protein food on more days of the week than a few (owner, 28 Nov: \"paneer 2-3 times\")", () => {
  const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
  const PANEER = ["Palak paneer", "Bhindi sabzi", "Matar paneer", "Aloo gobi", "Kadai paneer", "Lauki sabzi", "Shahi paneer"];
  /** A week of lunches, each roti and its dish, scored: each meal's view. `past`: the meals before it. */
  function week(templates: Slot["templates"] = null, past: PastMeal[] = []) {
    const slots = [{ ...SLOTS[1], templates }];
    const meals = WEEK.map((date, i) => ({ day: { ...day(date, "Lunch"), dishes: ["Phulka", PANEER[i]] }, dishes: [planned("Phulka"), planned(PANEER[i])] }));
    const w: Week = { days: meals.map((m) => m.day), slots: new Map(slots.map((s) => [s.name.toLowerCase(), slotFacts(s, LIBRARY, [])])), rules: [], library: LIBRARY, facts: new Map(),
      done: new Set(), newDishes: new Map() };
    return mealViews({ w, meals, past, people: PEOPLE.map((name) => ({ name, age: 40 })), profiles: [], kitchen: { cooks: [], weekly: null, slots }, profile: DEFAULT_PROFILE,
      cuisines: [], today: null });
  }
  const variety = (v: ReturnType<typeof week>[number]) => { const f = FACTORS.ingredient_repeat; return isPersonFactor(f) ? null : f.meal(v, DEFAULT_PROFILE); };
  it("a paneer day past its source's days (2 a week by the catalog, round 14) lowers Variety, in plain words; the ones before it do not", () => {
    const vs = week();
    expect(vs.map((v) => v.foodsOverWeek?.length ?? 0)).toEqual([0, 0, 0, 0, 1, 0, 1]);
    expect(vs[6].foodsOverWeek).toEqual([{ food: "paneer", days: 4, most: 2 }]);
    expect(variety(vs[6])).toEqual({ value: 4, reason: "paneer on 4 days this week" });
    expect(variety(vs[2])?.reason ?? "").not.toContain("this week");
  });
  it("the meals before the plan count: paneer the day before the week makes its third day the fourth", () => {
    expect(week(null, [{ date: "2026-11-29", slot: "Lunch", dishes: ["Paneer bhurji"] }])[4].foodsOverWeek).toEqual([{ food: "paneer", days: 4, most: 2 }]);
  });
  it("a family that said paneer most days has it as often as they said", () => {
    expect(week([{ parts: [{ kind: "Roti" }, { kind: "Gravy", sub: "Paneer" }], share: "usually" }]).every((v) => !v.foodsOverWeek?.length)).toBe(true);
  });
});

describe("a person's standing portion practice keeps their goal at every meal it holds (\"Kritika gives her more ghee and butter\")", () => {
  const GOAL = { who: "Lalitha", goals: ["high_calorie"] } as DietProfile;
  const note = (quote: string, o: Partial<Rule> = {}) => fast({ hard: false, what: "note", quote, ...o });
  /** One meal of a week with these rules and Lalitha's goal, viewed: Lalitha at it and her goals factor. */
  function goalAt(rules: Rule[], slotName: string, dishes: string[], profiles: DietProfile[] = [GOAL]) {
    const d = { ...day("2026-12-01", slotName), dishes };
    const w: Week = { days: [d], slots: new Map(SLOTS.map((s) => [s.name.toLowerCase(), slotFacts(s, LIBRARY, [])])), rules, library: LIBRARY, facts: new Map(),
      done: new Set(), newDishes: new Map() };
    const [view] = mealViews({ w, meals: [{ day: d, dishes: dishes.map((n) => planned(n)) }], past: [], people: PEOPLE.map((name) => ({ name, age: 40 })), profiles,
      kitchen: { cooks: [], weekly: null, slots: SLOTS }, profile: DEFAULT_PROFILE, cuisines: [], today: null });
    const e = view.eaters.find((x) => x.name === "Lalitha")!, f = FACTORS.goals;
    return { noted: e.goalsNoted, measure: isPersonFactor(f) ? f.person(view, e, DEFAULT_PROFILE) : null };
  }
  it("her note naming ghee keeps her calories at a poha breakfast, in plain words", () => {
    expect(goalAt([note("Lalitha: add ghee or paneer", { who: "Lalitha", source: "profile:Lalitha:notes", keeps: ["high_calorie"] })], "Breakfast", ["Poha"]))
      .toEqual({ noted: ["high_calorie"], measure: { value: 10, reason: "Lalitha: 0 of 1 goals on the plate, 1 by their note" } });
  });
  it("the house's note holds for her too; with no note her plate alone decides", () => {
    expect(goalAt([note("more butter on the rotis", { keeps: ["high_calorie"] })], "Lunch", ["Chapati", "Aloo sabzi"]).noted).toEqual(["high_calorie"]);
    expect(goalAt([], "Breakfast", ["Poha"])).toEqual({ noted: [], measure: { value: 4, reason: "Lalitha: 0 of 1 goals on the plate" } });
  });
  it("only at the meals the note is kept to, and never someone else's note", () => {
    const lunch = note("Lalitha: ghee with lunch", { who: "Lalitha", slots: ["Lunch"], keeps: ["high_calorie"] });
    expect(goalAt([lunch], "Lunch", ["Chapati", "Aloo sabzi"]).noted).toEqual(["high_calorie"]);
    expect(goalAt([lunch], "Breakfast", ["Poha"]).noted).toEqual([]);
    expect(goalAt([note("Ravi: add ghee", { who: "Ravi" })], "Breakfast", ["Poha"]).noted).toEqual([]);
  });
  it("a food the week keeps to a few days is no standing practice: \"add paneer, dal or curd\" keeps more protein only where its dish is", () => {
    const protein = [{ who: "Lalitha", goals: ["high_protein"] } as DietProfile];
    const extra = note("Lalitha: less oil, add paneer, dal or curd", { who: "Lalitha" });
    expect(goalAt([extra], "Breakfast", ["Poha"], protein).noted).toEqual([]);
    expect(goalAt([extra], "Lunch", ["Chapati", "Dal"], protein).measure?.value).toBe(10);
  });
});
