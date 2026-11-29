// Profiles (design 03 option B, C1 to C5): rules derived by code from diet profiles, allergies as a field, three strengths,
// dated scope, visitors at the table through stays, and several cooks. No model.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { checkProfile, deriveRules, HOUSE, listCooks, listStays, rederive, saveCook, savePerson, saveProfile, saveStay, stayDates, syncAges, type DietProfile } from "./profiles";
import { commit, listRules, upsertLibrary, type Rule, type LibraryDish, type Slot } from "./slotStore";
import { isAllergyRule } from "./allergy";
import { ruleHolds, type PlanDay } from "./planDays";
import { notFor, type Week } from "./planChecks";
import { fillWeek } from "./fillWeek";
import { dishKey } from "./dishText";
import { kitchenCooks } from "./makePlan";

const said = (quote: string) => ({ quote, said_at: "2026-11-27T10:00:00Z", source: "chat" as const, confirmed: true });
const tags = (r: { targets?: unknown }) => ((r.targets ?? []) as { tag?: string }[]).map((t) => t.tag).filter(Boolean).sort();

describe("diet profiles: code derives the rules (C1)", () => {
  it("a veg house with eggs for one person: only the others are kept from eggs, nobody else is restricted by the exception", () => {
    const profiles: DietProfile[] = [{ who: HOUSE, diet: "veg", said: said("Vegetarian.") }, { who: "Vivaan", may: ["egg"], dislikes: ["karela"], said: said("Eggs okay for Vivaan. He won't eat karela.") }];
    const rules = deriveRules(profiles, ["Anjali", "Vivaan"]);
    const diet = rules.filter((r) => r.source?.endsWith(":diet"));
    expect(diet.map((r) => [r.who, tags(r)])).toEqual([["Anjali", ["egg", "fish", "meat"]], ["Vivaan", ["fish", "meat"]]]);
    // No borrowed quote: Anjali's rule is the house's own words.
    expect(diet[0].quote).toBe("Vegetarian.");
    const dislike = rules.find((r) => r.source === "profile:Vivaan:dislikes")!;
    expect([dislike.hard, dislike.strength, dislike.what, dislike.who]).toEqual([false, "should", "avoid", "Vivaan"]);
  });

  it("allergies are a field with severity; the rule is an allergy by its field, never by its words", () => {
    const rules = deriveRules([{ who: "Ishaan", allergies: [{ tag: "peanut", severity: "severe" }], said: said("He can't have peanuts") }], ["Ishaan"]);
    const a = rules.find((r) => r.source === "profile:Ishaan:allergy:peanut")!;
    expect([a.hard, a.allergy, tags(a)]).toEqual([true, "severe", ["peanut"]]);
    expect(isAllergyRule(a as Rule)).toBe(true);
    // A derived rule whose words say allergy but that has no field is no allergy.
    expect(isAllergyRule({ ...(a as Rule), allergy: null, quote: "allergic to nothing" })).toBe(false);
  });

  it("a diabetic's rice-heavy dish is a should-avoid beside the must on sugar (Shiva's run: rice kanji for Appa's breakfast)", () => {
    const rules = deriveRules([{ who: "Appa", health: ["diabetic"] }], ["Appa"]);
    const less = rules.find((r) => r.source === "profile:Appa:health_should")!;
    expect([less.hard, less.strength, less.what, tags(less)]).toEqual([false, "should", "avoid", ["white_rice"]]);
    expect(tags(rules.find((r) => r.source === "profile:Appa:health")!)).toEqual(["sugar"]);
  });

  it("a health need with a tag is a must; goals, spice, a separate plate and a portion form are one note for the plan", () => {
    const rules = deriveRules([{ who: "Dadaji", health: ["diabetic", "low_salt"], goals: ["high_protein"], separate_plate: true, portion_form: "soft" }], ["Dadaji"]);
    expect(tags(rules.find((r) => r.source === "profile:Dadaji:health")!)).toEqual(["sugar"]);
    expect(rules.find((r) => r.what === "note")!.quote).toBe("Dadaji: less salt, add paneer, dal or curd, cooked for separately, soft food");
  });

  it("a goal is a hint on that person's plate, said once; none with dairy for someone who has none (run x: Evani's high calorie was only a word)", () => {
    const note = (ps: DietProfile[], who: string) => deriveRules(ps, ["Yogesh", "Evani", "Asha"]).find((r) => r.what === "note" && r.who === who)?.quote;
    expect(note([{ who: "Evani", goals: ["high_calorie"] }], "Evani")).toBe("Evani: add ghee or paneer");
    expect(note([{ who: "Yogesh", health: ["low_oil"], goals: ["high_protein", "low_oil"] }], "Yogesh")).toBe("Yogesh: less oil, add paneer, dal or curd");
    expect(note([{ who: "Asha", diet: "vegan", goals: ["high_protein"] }], "Asha")).toBe("Asha: add dal or chana");
    expect(note([{ who: HOUSE, diet: "vegan" }, { who: "Evani", goals: ["high_calorie", "mystery_goal"] }], "Evani")).toBe("Evani: a bigger portion, mystery goal");
  });

  it("checkProfile keeps what fits no closed value in words, and a must that does not fit is flagged, never guessed", () => {
    const c = checkProfile({ who: "Meera", diet: "eggetarian-ish", allergies: [{ tag: "peanuts", severity: "mild" }, "dust"], health: ["diabetic", "thyroid"] });
    expect(c.profile.allergies).toEqual([{ tag: "peanut", severity: "mild" }]);
    expect(c.profile.diet).toBeUndefined();
    expect(c.musts).toEqual(['diet "eggetarian-ish"', "allergy to dust"]);
    expect(c.profile.health).toEqual(["diabetic"]);
    expect(c.profile.words).toContain("thyroid");
  });
});

describe("saved profiles, people, stays and cooks (C5, smaller changes)", () => {
  it("saving rebuilds only the derived rules; a newer statement wins and the older one stays in history", async () => {
    const { kit } = await boot();
    commit(kit.db, kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Kritika" }, "app", ch);
      saveProfile(tx, { who: HOUSE, diet: "veg", said: said("We are veg") }, "app", ch);
      saveProfile(tx, { who: HOUSE, diet: "veg_egg", said: said("We eat eggs") }, "app", ch);
    });
    const derived = listRules(kit.db).filter((r) => r.source);
    expect(derived.map((r) => [r.who, tags(r)])).toEqual([["Kritika", ["fish", "meat"]]]);
    const row = kit.sqlite.query("SELECT said FROM profiles WHERE who = 'house'").get() as { said: string };
    const s = JSON.parse(row.said);
    expect(s.quote).toBe("We eat eggs");
    expect(s.history.map((h: { quote: string }) => h.quote)).toEqual(["We are veg"]);
  });

  it("a visitor saved by label keeps their profile when a name comes; a stay makes them a visitor", async () => {
    const { kit } = await boot();
    commit(kit.db, kit.emitChange, (tx, ch) => {
      saveStay(tx, { who: ["Parents"], from: "2026-12-01", to: "2026-12-03", meals: null, said: said("Parents come Tuesday to Thursday") }, "app", ch);
      saveProfile(tx, { who: "Parents", diet: "veg" }, "app", ch);
    });
    expect(kit.sqlite.query("SELECT name, usually_home FROM people").all()).toEqual([{ name: "Parents", usually_home: 0 }]);
    expect(listStays(kit.db).map((s) => [s.who, s.from, s.to])).toEqual([[["Parents"], "2026-12-01", "2026-12-03"]]);
    expect(stayDates(listStays(kit.db)[0])).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(listRules(kit.db).filter((r) => r.who === "Parents").map(tags)).toEqual([["egg", "fish", "meat"]]);
  });

  it("several cooks, a name optional, each with their visits; the plan reads them all", async () => {
    const { kit } = await boot();
    commit(kit.db, kit.emitChange, (tx, ch) => {
      saveCook(tx, { name: null, visits: [{ days: ["Mon", "Tue"], at: "07:30", meals: ["Breakfast", "Lunch"] }], makes: [], words: null }, "app", ch);
      saveCook(tx, { name: "Dadi", visits: [{ days: ["Sun"], meals: ["Lunch"] }], makes: ["Kadhi"], words: null }, "app", ch);
    });
    expect(listCooks(kit.db).map((c) => c.name)).toEqual([null, "Dadi"]);
    expect(kitchenCooks(kit.db).map((c) => [c.name, c.days])).toEqual([[null, ["Mon", "Tue"]], ["Dadi", ["Sun"]]]);
  });
});

describe("set_cook writes the cooks list", () => {
  it("one row for the cook, renamed in place; the plan reads it from the list", async () => {
    const { op, kit } = await boot();
    await op("set_cook", { name: "Lakshmi", days: ["Mon", "Tue"], arrival: [{ at: "07:30", meals: ["Breakfast"] }] , time_limit: "an hour" });
    await op("set_cook", { name: "Laxmi" });
    expect(listCooks(kit.db).map((c) => [c.name, c.visits, c.words])).toEqual([["Laxmi", [{ days: ["Mon", "Tue"], at: "07:30", meals: ["Breakfast"] }], "an hour"]]);
    expect(kitchenCooks(kit.db)).toEqual([{ name: "Laxmi", visits: [{ at: "07:30", meals: ["Breakfast"] }], days: ["Mon", "Tue"] }]);
  });
});

describe("scope and strength (C3, C4)", () => {
  const slot: Slot = { id: "d", name: "Dinner", kind: "main", addon_of: null, usual_people: [], days: [], skip_days: [], order: 50, active: true, extras: false, templates: null };
  it("a dated rule holds only on its dates; an occasion with no dates never binds", () => {
    const r = { days: null, slots: null, when_present: null, from_date: "2026-12-01", to_date: "2026-12-03" };
    expect(["2026-11-30", "2026-12-01", "2026-12-03", "2026-12-04"].map((d) => ruleHolds(r, d, slot, "Dinner", [slot]))).toEqual([false, true, true, false]);
    expect(ruleHolds({ days: null, slots: null, occasion: "Navratri" }, "2026-12-01", slot, "Dinner", [slot])).toBe(false);
  });

  it("a should-avoid is no block but ranks the plate: the disliked dish waits while another fits", () => {
    const lib = (n: string): LibraryDish => ({ id: n, key: dishKey(n), slot: "Dinner", name: n, frequency: null, days: null, said: null, contains: [],
      contains_read: ["egg", "meat", "fish"], origin: "setup_named", suggested: false, untried: false, offers: 0, disliked: false, prep: null, video_url: null,
      video_title: null, video_thumbnail: null, rating: null, rating_note: null, rated_on: null, rated_by: null, ratings: [], kind: "Sabzi", sub: null, catalog_item: null });
    const day = (date: string): PlanDay => ({ date, slot: "Dinner", people: ["Asha"], guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false,
      fixed: false, why: [], fasting: [], dishes: [], note: null });
    const dislike: Rule = { id: "x", hard: false, strength: "should", what: "avoid", who: "Asha", slots: null, days: null, items: ["karela"], to: null,
      targets: [{ type: "item", item: "Karela sabzi", kind: "Sabzi" }], gives: null, frequency: null, per_meal: null, fasting_food: null, quote: "no karela" };
    const r = fillWeek({ days: [day("2026-11-30")], slots: [{ ...slot, templates: [{ parts: [{ kind: "Sabzi" }] }] }], library: [lib("Karela sabzi"), lib("Aloo gobi")],
      rules: [dislike], history: new Map(), cuisines: [], newCap: 0 });
    expect([...r.plates.values()][0].map((x) => x.name)).toEqual(["Aloo gobi", "Phulka"]);
    // Never a block: nothing else fits, and it is planned.
    const only = fillWeek({ days: [day("2026-11-30")], slots: [{ ...slot, templates: [{ parts: [{ items: ["Karela sabzi"] }] }] }], library: [lib("Karela sabzi")],
      rules: [dislike], history: new Map(), cuisines: [], newCap: 0 });
    expect([...only.plates.values()][0].map((x) => [x.name, x.not_for])).toEqual([["Karela sabzi", []], ["Phulka", []]]);
  });

  it("a visitor's veg profile keeps egg dishes from them while they are at the table, with no rule of its own", () => {
    const rules = deriveRules([{ who: HOUSE, diet: "veg_egg" }, { who: "Parents", diet: "veg" }], ["Kritika", "Parents"]).map((r, i) => ({ ...r, id: `r${i}` })) as Rule[];
    const w: Week = { days: [], slots: new Map(), rules, library: [], facts: new Map([[dishKey("Egg curry"), { tags: new Set(["egg"]), read: new Set(["egg", "meat", "fish"]) }]]),
      done: new Set(), newDishes: new Map() };
    const d = (people: string[]): PlanDay => ({ date: "2026-12-01", slot: "Dinner", people, guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false,
      fixed: false, why: [], fasting: [], dishes: [], note: null });
    expect(notFor(w, d(["Kritika"]), "Egg curry")).toEqual([]);
    expect(notFor(w, d(["Kritika", "Parents"]), "Egg curry")).toEqual(["Parents"]);
  });
});

describe("set_rule: strength, when, allergy, who as a list; an unscoped only and a slot-less cap refused (W10)", () => {
  it("saves what the plan can keep and refuses what it cannot", async () => {
    const { op, kit } = await boot();
    await op("set_person", { name: "Asha" });
    await op("set_person", { name: "Ravi" });
    const two = await op("set_rule", { strength: "must", what: "avoid", who: ["Asha", "Ravi"], items: ["mushroom"], quote: "no mushrooms for us",
      when: { from: "2026-12-01", to: "2026-12-07", occasion: "Lent" } });
    expect(two.rules.map((r: Rule) => [r.who, r.hard, r.strength, r.from_date, r.occasion])).toEqual([["Asha", true, "must", "2026-12-01", "Lent"], ["Ravi", true, "must", "2026-12-01", "Lent"]]);
    const soft = await op("set_rule", { strength: "prefer", what: "avoid", who: "Asha", items: ["brinjal"], quote: "not too much brinjal" });
    expect([soft.rule.hard, soft.rule.strength]).toEqual([false, "prefer"]);
    const allergy = await op("set_rule", { hard: true, what: "avoid", who: "Ravi", items: ["peanut"], allergy: "severe", quote: "Ravi: peanuts" });
    expect(isAllergyRule(allergy.rule)).toBe(true);
    expect((await op("set_rule", { hard: true, what: "only", items: ["chicken"], quote: "chicken only" })).error).toContain("needs days or meals");
    expect((await op("set_rule", { hard: true, what: "cap", per_meal: 2, quote: "two dishes" })).error).toContain("needs the meals");
    expect(listRules(kit.db)).toHaveLength(4);
  });
});

describe("a family dish's prep (C6)", () => {
  it("comes from its catalog item or sub-kind and is written on its row; set by hand for today, it is said once", async () => {
    const { op, kit } = await boot({ now: () => new Date(2026, 10, 27, 10, 0) });
    await op("set_person", { name: "Asha" });
    await op("add_dish", { name: "Rajma", slot: "Dinner" });
    commit(kit.db, kit.emitChange, (tx, ch) => upsertLibrary(tx, { name: "Amma's rajma", slot: "Dinner", kind: "Dal", sub: "Rajma/Chole" }, "app", ch));
    const prep = Object.fromEntries(kit.sqlite.query("SELECT name, prep FROM library").all().map((r: any) => [r.name, r.prep]));
    expect(prep).toEqual({ Rajma: "soak_overnight", "Amma's rajma": "soak_overnight" });
    const r = await op("set_slot_day", { date: "2026-11-27", slot: "Dinner", dishes: ["Amma's rajma"] });
    expect(r.needs_prep).toBe("Amma's rajma usually needs getting ready the night before. Fine to keep it for today?");
    expect((await op("set_slot_day", { date: "2026-11-28", slot: "Dinner", dishes: ["Rajma"] })).needs_prep).toBeUndefined();
  });
});

describe("age sets a default portion form", () => {
  it("a baby's food pureed, a toddler's cut small, an elder's only as the family said; the household's ages are read by code", async () => {
    const notes = (eaters: { name: string; age: number | null }[], profiles: DietProfile[] = []) =>
      deriveRules(profiles, eaters).filter((r) => r.what === "note").map((r) => r.quote);
    expect(notes([{ name: "Mia", age: 0.75 }, { name: "Kabir", age: 3 }, { name: "Dadi", age: 80 }, { name: "Asha", age: 34 }]))
      .toEqual(["Mia: pureed food", "Kabir: food cut small"]);
    expect(notes([{ name: "Dadi", age: 80 }], [{ who: "Dadi", portion_form: "soft" }])).toEqual(["Dadi: soft food"]);
    // The family's own word wins over the age.
    expect(notes([{ name: "Kabir", age: 3 }], [{ who: "Kabir", portion_form: "mashed" }])).toEqual(["Kabir: mashed food"]);
    const { kit } = await boot();
    commit(kit.db, kit.emitChange, (tx, ch) => { savePerson(tx, { name: "Mia" }, "app", ch); syncAges(tx, { "household.people": [{ name: "Mia", age: "1" }] }); rederive(tx, "app", ch); });
    expect(listRules(kit.db).filter((r) => r.what === "note").map((r) => r.quote)).toEqual(["Mia: mashed food"]);
  });
});
