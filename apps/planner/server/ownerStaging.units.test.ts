// The owner's rules of 29 Nov (A to J), piece by piece: the relation words of the household facts, a name corrected, one day's
// meal, a meal by itself with only its own parts, a side said of one dish, how often said later, the notes in a few words, a
// share counted over a week planned in two parts, a person's own dinner made at home while the family eats out, and the light
// sides of a light eater. The whole staging run is ownerStaging.test.ts.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { eq } from "drizzle-orm";
import { house as house_t, people as people_t, profiles as profiles_t } from "./db/schema";
import { getHouse } from "./family";
import { isUnnamedPlaceholder, listProfiles, renamePerson, savePerson, saveProfile } from "./profiles";
import { addRule, commit, listRules, listSlots, saveSlotDay, upsertSlot, listSlotDays } from "./slotStore";
import { addTemplates, asSaid, asSide, sideOn, templateOf, withOwnParts, type MealPart, type ReadMeal, type Said } from "./mealRead";
import { noteText, portionNote, standingLines } from "./notes";
import { templateCounts } from "./fillWeek";
import { madeWhenOut } from "./planDays";
import { goalSidesOf } from "./score/factors";
import { foldPlaceholders, placePerson, plainWords, quoteHasHowOften, withoutPlaceholders } from "./setup";
import { S_HOUSEHOLD } from "./ownerStaging.fixture";
import type { MealTemplate } from "./kinds";
import type { Rule } from "./slotStore";

const said = (...lines: string[]): Said => ({ sentences: lines.flatMap((l) => l.split(/[.!?;]+/)).map(plainWords).filter(Boolean), howOften: quoteHasHowOften });
const part = (kind: string, dishes: string[] = [], words = kind.toLowerCase(), sub: string | null = null): MealPart => ({ kind, sub, dishes, words });
const meal = (slot: string, parts: MealPart[], quote: string, frequency: ReadMeal["frequency"] = null): ReadMeal => ({ slot, parts, frequency, days: null, often: "", quote });

describe("E: the household's placeholders with no name are no one at the table", () => {
  it("Flock's labels leave the facts the status asks about; the family's own words for a person stay", () => {
    expect(["spouse", "kid", "parents", "siblings", "friends", "my parents"].every(isUnnamedPlaceholder)).toBe(true);
    expect(["Yogesh", "appa", "Amma", "dad", "Parents visiting"].some(isUnnamedPlaceholder)).toBe(false);
    expect((withoutPlaceholders(S_HOUSEHOLD) as any)["household.people"]).toEqual([{ name: "Yogesh", relation: "self", group: "adult" }]);
  });
  it("a placeholder is one named person only when it is clear: never one of two children; else no one, never a person \"kid\"", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { savePerson(tx, { name: "Evaani", relationship: "daughter", group: "child" }, "t", ch); });
    expect(placePerson(k.kit.db, { name: "kid" })).toEqual({ to: "Evaani" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { savePerson(tx, { name: "Kabir", relationship: "son", group: "child" }, "t", ch); });
    expect(placePerson(k.kit.db, { name: "kid" })).toEqual({ none: true });
  });
  it("the staging Home's saved rows: the kid and the spouse are the people they clearly are; siblings and friends sit at no meal", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Yogesh", relationship: "self" }, "t", ch);
      // The rows the run saved from Flock's facts, as they were.
      for (const w of ["spouse", "parents", "siblings", "friends"]) tx.insert(people_t).values({ name: w, relationship: w, updated_by: "t" }).run();
      tx.insert(people_t).values({ name: "kid", relationship: "kid", age: 5, updated_by: "t" }).run();
      savePerson(tx, { name: "Kritika", relationship: "wife" }, "t", ch);
      savePerson(tx, { name: "Evaani", relationship: "daughter" }, "t", ch);
      tx.insert(profiles_t).values({ who: "kid", words: "eats lunch in daycare only", updated_by: "t" }).run();
      addRule(tx, { hard: false, what: "note", who: "kid", quote: "a little extra ghee on her chapati" }, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "spouse", quote: "Kritika and I follow high protein" }, "t", ch);
    });
    const left = commit(k.kit.db, k.kit.emitChange, (tx, ch) => foldPlaceholders(tx, "t", ch));
    expect(left.sort()).toEqual(["friends", "kid", "parents", "siblings", "spouse"]);
    const people = k.rows("people").filter((p) => p.active !== 0);
    expect(people.filter((p) => p.usually_home !== 0).map((p) => [p.name, p.age]).sort()).toEqual([["Evaani", 5], ["Kritika", null], ["Yogesh", null]]);
    expect(people.filter((p) => p.usually_home === 0).map((p) => p.name).sort()).toEqual(["friends", "parents", "siblings"]);
    expect(listProfiles(k.kit.db).map((p) => [p.who, p.words])).toEqual([["Evaani", "eats lunch in daycare only"]]);
    expect(listRules(k.kit.db).filter((r) => !r.source).map((r) => [r.who, r.quote]).sort()).toEqual([["Evaani", "a little extra ghee on her chapati"], ["Kritika", "Kritika and I follow high protein"]]);
    // Silent and once: nothing is left to fold the next boot.
    expect(commit(k.kit.db, k.kit.emitChange, (tx, ch) => foldPlaceholders(tx, "t", ch))).toEqual([]);
  });
  it("Flock's label is never saved as a person; a visit of \"Parents\" the family names still is", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      expect(savePerson(tx, { name: "kid" }, "t", ch)).toBeNull();
      expect(savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch)).toBe("Parents");
    });
    expect(commit(k.kit.db, k.kit.emitChange, (tx, ch) => foldPlaceholders(tx, "t", ch))).toEqual([]);
  });
});

describe("E: a name corrected renames the one person everywhere", () => {
  it("Ivani is Evaani in people, profiles, rules, her own meal, its planned days, stays and roles; a second Evaani folds in", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Ivani", relationship: "daughter" }, "t", ch);
      savePerson(tx, { name: "Evaani" }, "t", ch);
      saveProfile(tx, { who: "Ivani", goals: ["high_calorie"] }, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "Ivani", slots: ["Ivani's dinner"], quote: "a little at home" }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch);
      upsertSlot(tx, { name: "Ivani's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Ivani"], days: ["Sun"], order: 60 }, "t", ch);
      saveSlotDay(tx, { date: "2026-12-06", slot: "Ivani's dinner", people: ["Ivani"], dishes: [] }, "t", ch);
      tx.update(house_t).set({ roles: JSON.stringify({ decides: ["Ivani"], shops: [] }) }).where(eq(house_t.id, getHouse(tx).id)).run();
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => renamePerson(tx, "Ivani", "Evaani", "t", ch));
    expect(k.rows("people").map((p) => [p.name, p.relationship])).toEqual([["Evaani", "daughter"]]);
    expect(listProfiles(k.kit.db).map((p) => [p.who, p.goals])).toEqual([["Evaani", ["high_calorie"]]]);
    expect(listRules(k.kit.db).filter((r) => !r.source).map((r) => [r.who, r.slots])).toEqual([["Evaani", ["Evaani's dinner"]]]);
    expect(listSlots(k.kit.db).find((s) => s.kind === "addon")).toMatchObject({ name: "Evaani's dinner", usual_people: ["Evaani"] });
    expect(listSlotDays(k.kit.db).map((d) => [d.slot, d.people])).toEqual([["Evaani's dinner", ["Evaani"]]]);
    expect(JSON.parse(k.rows("house")[0].roles).decides).toEqual(["Evaani"]);
  });
});

describe("A to D: a meal as the family's sentences hold it", () => {
  const A4 = "Yesterday lunch we had mixed veg sabji and roti, and for dinner we had pasta. For most days, we generally have roti and some form of sabji for lunch and for dinner. In dinner, we generally have dal almost every day.";
  it("A: one day's dish is no dish of the usual plate; a meal told only as one day's comes now and then", () => {
    const lunch = asSaid(meal("Lunch", [part("Roti"), part("Sabzi", ["Mixed veg sabji"], "mixed veg sabji", "Sabzi")], A4, "usually"), said(A4));
    expect(lunch.parts).toEqual([part("Roti"), part("Sabzi", [], "sabzi", "Sabzi")]);
    const pasta = asSaid(meal("Dinner", [part("Pasta")], "for dinner we had pasta"), said(A4));
    expect(pasta.oneDay).toBe(true);
    expect(templateOf(pasta, () => null)).toEqual({ parts: [{ kind: "Pasta", words: "pasta" }], share: "rarely", said: null });
    // Said with how often, a dish named once is theirs: "usually idli" stays.
    expect(asSaid(meal("Breakfast", [part("Idli", ["Idli"])], "usually idli", "usually"), said("We usually have idli.")).parts[0].dishes).toEqual(["Idli"]);
  });
  it("C: a meal by itself keeps only what was said with it: no dal of another sentence on the pasta; a dosa with its sambar stays", () => {
    expect(withOwnParts(meal("Dinner", [part("Pasta"), part("Dal", [], "dal", "Dal")], "for dinner we had pasta"), said(A4)).parts.map((p) => p.kind)).toEqual(["Pasta"]);
    const dosa = meal("Breakfast", [part("Dosa", ["Dosa"]), part("Rice curry", ["Sambar"], "sambar", "Sambar")], "dosa with sambar");
    expect(withOwnParts(dosa, said("Mostly dosa with sambar."))).toEqual(dosa);
  });
  it("B: a side said of one dish is that dish's side, its family's most particular name, on its plates only", () => {
    const s = said("We generally have bread, garlic bread most, mostly with pasta.");
    const side = asSide(meal("Dinner", [part("Toast", [], "bread, garlic bread mostly")], "We generally have bread, garlic bread most, mostly with pasta"), "dinner", ["Bread", "Garlic bread"], s);
    expect(side).toMatchObject({ sideOf: "Pasta", parts: [{ kind: "Garlic bread", dishes: ["Garlic bread"] }] });
    const roti: MealTemplate = { parts: [{ kind: "Roti" }, { kind: "Sabzi" }], share: "usually", said: "most days" };
    const out = sideOn([roti, { parts: [{ kind: "Pasta", words: "pasta" }], share: "rarely", said: null }], templateOf(side, () => null), "Pasta");
    expect(out).toEqual([roti, { parts: [{ kind: "Pasta", words: "pasta" }, { items: ["Garlic bread"] }], share: "rarely", said: null }]);
    // A side at a meal its kind is had at ("dosa with chutney"): as read.
    const chutney = meal("Breakfast", [part("Chutney", ["Coconut chutney"])], "dosa with coconut chutney");
    expect(asSide(chutney, "breakfast", ["Coconut chutney"], said("Dosa with coconut chutney."))).toEqual(chutney);
  });
  it("D: how often said later is every plate of that dish whose how often was never said; one said stays its own", () => {
    const pasta = { parts: [{ kind: "Pasta", words: "pasta" }, { items: ["Garlic bread"] }], share: "rarely", said: null } as MealTemplate;
    const roti = { parts: [{ kind: "Roti" }, { kind: "Sabzi" }], share: "usually", said: "most days" } as MealTemplate;
    expect(addTemplates([roti, pasta], [{ parts: [{ kind: "Pasta", words: "pasta" }], share: "fortnightly", said: "maybe once in two weeks" }]))
      .toEqual([roti, { ...pasta, share: "fortnightly", said: "maybe once in two weeks" }]);
    // A dish named on a plate is only that dish's: an egg roll's "sometimes" is never the plain paratha's.
    const plain = { parts: [{ kind: "Paratha", dish: "Plain paratha" }], share: null, said: null } as MealTemplate;
    expect(addTemplates([plain], [{ parts: [{ kind: "Paratha", dish: "Egg paratha roll" }], share: "sometimes", said: "sometimes" }])).toHaveLength(2);
  });
});

describe("D, F, I: notes in a few words, a portion never a question", () => {
  it("a note says the need without the family's sentence around it", () => {
    expect(noteText("we generally put a little bit of extra ghee on her chapati")).toBe("a little extra ghee on her chapati");
    expect(noteText("uh, less oil and all that")).toBe("less oil");
    expect(noteText("we make a little bit at home")).toBe("we make a little at home");
    expect(portionNote("a little extra ghee on her chapati")).toBe(true);
    expect(portionNote("Ragi is good for her")).toBe(false);
  });
  it("All week: the people in the order they are saved, the house last", () => {
    const note = (who: string | null, quote: string, source: string | null = null) => ({ id: quote, hard: false, what: "note", who, slots: null, days: null, items: null,
      quote, source }) as Rule;
    expect(standingLines([note(null, "Everyone: medium spice", "profile:house:notes"), note("Evaani", "a little extra ghee on her chapati"),
      note("Yogesh", "Yogesh: less oil, extra protein", "profile:Yogesh:notes"), note("Kritika", "Kritika: less oil, extra protein", "profile:Kritika:notes")], ["Yogesh", "Kritika", "Evaani"]))
      .toEqual(["Yogesh and Kritika: less oil, extra protein", "Evaani: a little extra ghee on her chapati", "Medium spice"]);
  });
});

describe("the week: a share over two plans, a dinner at home while out, light sides", () => {
  it("D: a count of the week had on the days planned before is what is left (rice once a week, had Monday: none Thursday to Sunday)", () => {
    const ts: MealTemplate[] = [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }], share: "usually", said: "most days" }, { parts: [{ kind: "Rice" }, { kind: "Dal" }], share: "1/week", said: "once a week" }];
    expect(templateCounts(ts, 4)[1]).toBe(1);
    expect(templateCounts(ts, 4, undefined, undefined, [2, 1])).toEqual([4, 0]);
  });
  it("H: a person's own dinner kept to the days the family eats out is made at home then", () => {
    const dinner = { name: "Dinner", skip_days: [{ day: "Sun" as const, skip: "eaten_out" as const }] };
    expect(madeWhenOut({ kind: "addon", addon_of: "Dinner", days: ["Sun"], usual_people: ["Evaani"] }, [dinner])).toBe(dinner);
    expect(madeWhenOut({ kind: "addon", addon_of: "Dinner", days: ["Sat", "Sun"], usual_people: ["Evaani"] }, [dinner])).toBeNull();
    expect(madeWhenOut({ kind: "addon", addon_of: "Dinner", days: [], usual_people: ["Evaani"] }, [dinner])).toBeNull();
  });
  it("G: a light eater's protein sides are light ones, never a paneer gravy or rajma", () => {
    const light = goalSidesOf("high_protein", ["high_protein", "low_calorie"]).map((o) => `${o.kind}${o.sub ? `/${o.sub}` : ""}`);
    expect(light).toEqual(["Dal/Dal", "Curd", "Raita", "Egg/Egg curry"]);
    expect(goalSidesOf("high_protein", ["high_protein"]).length).toBeGreaterThan(light.length);
  });
});
