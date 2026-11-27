// The meal score's view of a faster's plate (score/views.ts, design 07) on a hand-made week, no database and no model: where a
// fast with its foods binds, a dish on their plate that is not fasting food fails their critical need; with the common dishes
// not for them, their plate is their fasting food and passes the gates.
import { describe, expect, it } from "bun:test";
import { dishKey } from "../dishText";
import { slotFacts, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";
import { scoreMeal } from "./mealScore";
import { DEFAULT_PROFILE } from "./profile";
import { mealViews, type PlannedDish } from "./views";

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
