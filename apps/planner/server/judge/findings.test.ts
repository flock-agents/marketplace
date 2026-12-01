// Findings (owner, exp.6): what code notices is a neutral sentence for the model, never an order, and every prompt that carries
// findings says plainly that they are code's observations, not rules, and may be wrong.
import { describe, expect, it } from "bun:test";
import { CANDIDATE_NOTES, FINDINGS_NOTE, FINDINGS_NOTE_NO_ASK, askedChangeFinding, emptyFinding, forNobodyFinding, habitDaysFinding, keptMissingFinding, madeFinding, newPastFinding, notAtMealFinding,
  notListedFinding, notPlannedFinding, nothingFinding, pastPlateFinding, ruleFinding, ruleFindingsOf, ruleWho, sameDayFinding, twiceFinding, typeFinding } from "./findings";
import { MEAL_CHOICE_SYSTEM } from "./mealChoice";
import { PLAN_EDIT_SCHEMA, PLAN_EDIT_SYSTEM } from "./planEdit";
import { atomSystem } from "../score/atoms";
import { dishKey } from "../dishText";
import { slotFacts, type Week } from "../planChecks";
import type { PlanDay } from "../planDays";
import type { LibraryDish, Rule, Slot } from "../slotStore";

/** Words that would make a finding an order or a verdict. */
const IMPERATIVE = /\b(remove|must|not allowed|never|replace|drop|swap|change|should|don't|do not|cannot|forbidden|refuse[ds]?|wrong|invalid|fix)\b/i;

const ALL = [
  ruleFinding("Egg bhurji", "has egg", "no eggs at all", ["Asha", "Ravi"]), twiceFinding("Ravi", "Rice", "Steamed rice"), sameDayFinding("Bhindi sabzi", "Dinner"),
  sameDayFinding("Potato", null), notListedFinding("Uttapam", "Dinner"), madeFinding(), notPlannedFinding("2026-12-02|Lunch"), typeFinding("Sabzi"), newPastFinding("Pasta", 2),
  forNobodyFinding("Omelette"), nothingFinding("Ravi"), askedChangeFinding("Poha"), keptMissingFinding("Undhiyu"), notAtMealFinding("Ravi"), emptyFinding(),
  pastPlateFinding(["Palak dal"]), habitDaysFinding("Ravi's Breakfast", 5, 2),
];

describe("findings are neutral sentences with their data", () => {
  it("no finding orders or judges: it says what code noticed", () => {
    for (const f of ALL) {
      expect(IMPERATIVE.test(f.text), f.text).toBe(false);
      expect(f.text.endsWith("."), f.text).toBe(true);
      expect(f.text).not.toMatch(/[—–]/);
    }
    for (const n of Object.values(CANDIDATE_NOTES)) expect(IMPERATIVE.test(n), n).toBe(false);
  });
  it("a rule finding names the dish, what it is or has, the rule in the family's words and who keeps it", () => {
    const f = ruleFinding("Egg bhurji", "has egg", "no eggs at all", ["Asha", "Ravi"]);
    expect(f.text).toBe(`Egg bhurji has egg; Asha and Ravi, who keep "no eggs at all", are at this meal.`);
    expect(f).toMatchObject({ kind: "rule", dish: "Egg bhurji", who: ["Asha", "Ravi"] });
    expect(ruleFinding("Egg bhurji", "has egg", "no eggs", ["Ravi"]).text).toBe(`Egg bhurji has egg; Ravi, who keeps "no eggs", is at this meal.`);
  });
  it("the rule findings of a meal are read from the week, one per dish and rule, with who", () => {
    const slot: Slot = { id: "Lunch", name: "Lunch", kind: "main", addon_of: null, usual_people: [], days: [], skip_days: [], order: 30, active: true, extras: false, templates: null };
    const lib = (name: string, contains: string[]): LibraryDish => ({ id: name, key: dishKey(name), slot: "Lunch", name, frequency: null, days: null, said: null, contains, contains_read: ["egg"],
      origin: "setup_named", suggested: false, untried: false, offers: 0, disliked: false, prep: null, video_url: null, video_title: null, video_thumbnail: null, rating: null, rating_note: null,
      rated_on: null, rated_by: null, ratings: [], kind: null, sub: null, catalog_item: null });
    const rule: Rule = { id: "r", hard: true, what: "avoid", who: "Ravi", slots: null, days: null, items: ["egg"], to: null, targets: null, gives: null, frequency: null, per_meal: null,
      fasting_food: null, quote: "no eggs for Ravi" } as Rule;
    const library = [lib("Egg curry", ["egg"]), lib("Dal", [])];
    const d: PlanDay = { date: "2026-12-01", slot: "Lunch", people: ["Asha", "Ravi"], guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false, fixed: false, why: [],
      fasting: [], dishes: [], note: null };
    const w: Week = { days: [d], slots: new Map([["lunch", slotFacts(slot, library, [])]]), rules: [rule], library, facts: new Map(), done: new Set(), newDishes: new Map() };
    const fs = ruleFindingsOf(w, d, ["Egg curry", "Dal"]);
    expect(fs.map((f) => f.text)).toEqual([`Egg curry has egg; Ravi, who keeps "no eggs for Ravi", is at this meal.`]);
    expect(ruleWho(fs, "Egg curry")).toEqual(["Ravi"]);
    expect(ruleWho(fs, "Dal")).toEqual([]);
  });
});

describe("every prompt that carries findings says what they are", () => {
  it("the statement: code's observations, not rules, maybe wrong, weighed against the family's words, the model decides", () => {
    expect(FINDINGS_NOTE).toContain("automatic observations by code, not rules");
    expect(FINDINGS_NOTE).toContain("may be wrong");
    expect(FINDINGS_NOTE).toContain("family's own words");
    expect(FINDINGS_NOTE).toContain("decide yourself");
    expect(FINDINGS_NOTE).not.toMatch(/[—–]/);
  });
  it("is in the meal choice, the plan edit and the scoring questions that get findings", () => {
    expect(PLAN_EDIT_SYSTEM.includes(FINDINGS_NOTE)).toBe(true);
    for (const [name, prompt] of [["meal choice", MEAL_CHOICE_SYSTEM], ["rules score", atomSystem("rules")], ["noticed score", atomSystem("noticed")]] as const)
      expect(prompt.includes(FINDINGS_NOTE_NO_ASK), name).toBe(true);
  });
  it("offers a question only where the answer has a question field", () => {
    expect(FINDINGS_NOTE).toContain("ask one question");
    expect(FINDINGS_NOTE_NO_ASK).not.toContain("question");
    expect("question" in PLAN_EDIT_SCHEMA.properties).toBe(true);
    for (const prompt of [MEAL_CHOICE_SYSTEM, atomSystem("rules"), atomSystem("noticed")]) expect(prompt).not.toContain("ask one question");
  });
});
