// The family's meals as categories (mealRead.ts, design 06): the shape checks, templates, new words only adding, and the people
// whose own needs are still undecided (one common menu by default).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { plainPlates } from "./kinds";
import { addTemplates, checkMeals, correctedAway, splitMeal, templateOf, undecidedPeople, type MealPart, type ReadMeal } from "./mealRead";
import type { MealTemplate } from "./kinds";
import { commit, upsertSlot, addRule } from "./slotStore";
import { savePerson, saveProfile } from "./profiles";

const part = (kind: string, dishes: string[] = [], words = "", sub: string | null = null): MealPart => ({ kind, sub, dishes, words });
const meal = (slot: string, parts: MealPart[], frequency: ReadMeal["frequency"] = null, quote = "q"): ReadMeal => ({ slot, parts, frequency, days: null, often: "", quote });
const kinds = (m: ReadMeal) => m.parts.map((p) => p.kind);
const noDish = () => null;
const LUNCH = plainPlates("lunch");

describe("a meal's shape: one plate of many parts stays whole, options glued together split", () => {
  it("keeps roti, sabzi and dal one plate; rice, sambar, sabzi and curd one plate", () => {
    expect(splitMeal(meal("Dinner", [part("Roti"), part("Sabzi"), part("Dal")])).map(kinds)).toEqual([["Roti", "Sabzi", "Dal"]]);
    expect(splitMeal(meal("Lunch", [part("Rice"), part("Rice curry", ["Sambar"]), part("Sabzi"), part("Curd")])).map(kinds)).toEqual([["Rice", "Rice curry", "Sabzi", "Curd"]]);
  });
  it("a Tamil Brahmin lunch (docs 04 scenario 14): rice, sambar, rasam, poriyal and curd is one plate", () => {
    const lunch = meal("Lunch", [part("Rice"), part("Rice curry", ["Sambar"], "sambar", "Sambar"), part("Rice curry", ["Rasam"], "rasam", "Rasam"),
      part("Sabzi", [], "poriyal", "Poriyal/Thoran"), part("Curd")], "daily", "rice, sambar, rasam, poriyal, curd every day");
    expect(checkMeals([lunch], LUNCH).meals.map(kinds)).toEqual([["Rice", "Rice curry", "Rice curry", "Sabzi", "Curd"]]);
  });
  it("a Gujarati thali (docs 04 scenario 15): dal, kadhi, rotli, rice and the weekend farsan stay one plate each", () => {
    const thali = (more: MealPart[]) => meal("Lunch", [part("Dal", [], "dal", "Gujarati dal"), part("Rice curry", ["Kadhi"], "kadhi", "Kadhi"), part("Roti", ["Rotli"]), part("Rice"), ...more]);
    const read = [thali([]), thali([part("Dhokla", [], "farsan")]), meal("Lunch", [part("Dal", [], "dal", "Gujarati dal"), part("Sabzi", [], "shaak"), part("Roti", ["Rotli"]), part("Rice")])];
    expect(checkMeals(read, LUNCH).meals.map(kinds)).toEqual([["Dal", "Rice curry", "Roti", "Rice"], ["Dal", "Rice curry", "Roti", "Rice", "Dhokla"], ["Dal", "Sabzi", "Roti", "Rice"]]);
  });
  it("splits options glued onto one plate: each dish that is a meal by itself alone, the curries with their bread as one more", () => {
    const all = meal("Dinner", [part("Paratha"), part("Roti"), part("Sabzi"), part("Dal"), part("Pasta"), part("Dosa"), part("Noodles")]);
    expect(splitMeal(all).map(kinds)).toEqual([["Paratha"], ["Roti", "Sabzi", "Dal"], ["Pasta"], ["Dosa"], ["Noodles"]]);
  });
  it("the owner's breakfast glued as one plate is its options, the chutney with each; a dosa with sambar and chutney stays one", () => {
    const glued = meal("Breakfast", [part("Dosa", ["Dosa", "Uttapam"]), part("Poha"), part("Sandwich"), part("Egg", ["Egg omelette"], "egg omelette", "Eggs"), part("Chilla", [], "chilla type things"), part("Chutney")]);
    expect(splitMeal(glued).map(kinds)).toEqual([["Dosa", "Chutney"], ["Poha", "Chutney"], ["Sandwich", "Chutney"], ["Egg", "Chutney"], ["Chilla", "Chutney"]]);
    expect(splitMeal(meal("Breakfast", [part("Dosa"), part("Rice curry", ["Sambar"]), part("Chutney")])).map(kinds)).toEqual([["Dosa", "Rice curry", "Chutney"]]);
  });
  it("drops a staple alone at a shared meal, keeps it for a person's own meal", () => {
    const shared = checkMeals([meal("Lunch", [part("Rice")]), meal("Lunch", [part("Roti"), part("Sabzi", ["Bhindi"])])], LUNCH);
    expect(shared.meals.map(kinds)).toEqual([["Roti", "Sabzi"]]);
    expect(shared.dropped[0]).toContain("alone is no meal");
    expect(checkMeals([meal("Appa's dinner", [part("Roti", ["Phulka"])])], null).meals).toHaveLength(1);
  });
  it("a staple alone said with how often is its own meal with the plain main (\"rice maybe once a week\": rice and dal, 1/week)", () => {
    const c = checkMeals([meal("Lunch", [part("Rice")], "1/week", "rice maybe once a week"), meal("Dinner", [part("Roti")], null, "roti")], LUNCH);
    expect(c.meals.map((m) => [kinds(m), m.frequency])).toEqual([[["Rice", "Dal"], "1/week"]]);
    expect(c.dropped).toHaveLength(1);
    expect(checkMeals([{ ...meal("Lunch", [part("Roti")]), days: ["Sun"] }], LUNCH).meals.map(kinds)).toEqual([["Roti", "Dal"]]);
  });
});

describe("a meal as a template", () => {
  it("a category word has the kind's variety; a named dish is filled first; usually and sometimes are its share", () => {
    expect(templateOf(meal("Breakfast", [part("Chilla", [], "chilla type things")]), noDish)).toEqual({ parts: [{ kind: "Chilla", words: "chilla type things" }], share: null, said: null });
    const dishOf = (kind: string, name: string) => (kind === "Dal" && name === "Rajma" ? "Rajma" : null);
    expect(templateOf(meal("Lunch", [part("Rice"), part("Dal", ["Rajma"], "rajma", "Rajma/Chole")], "sometimes", "sometimes rice and rajma"), dishOf)).toEqual({
      parts: [{ kind: "Rice", words: "rice" }, { kind: "Dal", sub: "Rajma/Chole", words: "rajma", dish: "Rajma" }], share: "sometimes", said: "sometimes rice and rajma" });
    expect(templateOf(meal("Dinner", [part("Momo platter", ["Momos"])]), noDish).parts).toEqual([{ items: ["Momos"] }]);
  });
  it("new words only add: a meal said again keeps its parts, a new one comes after", () => {
    const saved = [templateOf(meal("Breakfast", [part("Dosa", [], "dosa or uttapam")]), noDish), templateOf(meal("Breakfast", [part("Poha")]), noDish)];
    const next = addTemplates(saved, [templateOf(meal("Breakfast", [part("Egg", [], "egg omelette")]), noDish), templateOf(meal("Breakfast", [part("Dosa", [], "masala dosa")]), noDish)]);
    expect(next.map((t) => t.parts.map((p) => ("kind" in p ? p.kind : "")))).toEqual([["Dosa"], ["Poha"], ["Egg"]]);
    expect(next[0].parts[0]).toMatchObject({ words: "dosa or uttapam or masala dosa" });
  });
  it("the same words said in two replies are joined once, and a how-often said later stands (live run x-owner-family)", () => {
    const said = (frequency: ReadMeal["frequency"]) => templateOf(meal("Breakfast", [part("Dosa", [], "uttapam or dosa")], frequency, "uttapam or dosa every week"), noDish);
    const next = addTemplates([said(null)], [said("1/week")]);
    expect(next).toHaveLength(1);
    expect(next[0].parts[0]).toMatchObject({ words: "uttapam or dosa" });
    expect(next[0].share).toBe("1/week");
    expect(addTemplates([said(null)], [templateOf(meal("Breakfast", [part("Dosa", [], "dosa or masala dosa")]), noDish)])[0].parts[0]).toMatchObject({ words: "uttapam or dosa or masala dosa" });
  });
  it("two meals of one kind but different sub-kinds stay two: rice with a bhaja is not rice with a torkari", () => {
    const bhaja = templateOf(meal("Lunch", [part("Rice"), part("Sabzi", [], "bhaja", "Bhaja")]), noDish);
    const torkari = templateOf(meal("Lunch", [part("Rice"), part("Sabzi", [], "torkari", "Torkari/Ghonto")]), noDish);
    expect(addTemplates([bhaja], [torkari]).map((t) => t.parts.map((p) => ("sub" in p ? p.sub : null)))).toEqual([[null, "Bhaja"], [null, "Torkari/Ghonto"]]);
    expect(addTemplates([bhaja], [bhaja])).toHaveLength(1);
  });
});

describe("one common menu: whose own needs are still undecided (owner 27 Nov)", () => {
  it("asks about a person whose needs differ only until an own meal, a swap or cooking apart says how", async () => {
    const k = await boot();
    const db = k.kit.db, emit = k.kit.emitChange;
    commit(db, emit, (tx, ch) => {
      for (const name of ["Appa", "Meera", "Ravi"]) savePerson(tx, { name }, "t", ch);
      saveProfile(tx, { who: "house", diet: "veg_egg" }, "t", ch);
      saveProfile(tx, { who: "Appa", health: ["diabetic"] }, "t", ch);
      saveProfile(tx, { who: "Meera", diet: "veg" }, "t", ch);
      saveProfile(tx, { who: "Ravi", spice: "mild" }, "t", ch);
    });
    expect(undecidedPeople(db)).toEqual(["Appa", "Meera"]);
    commit(db, emit, (tx, ch) => {
      upsertSlot(tx, { name: "Appa's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Appa"], order: 60 }, "t", ch);
      addRule(tx, { hard: true, what: "swap", who: "Meera", items: ["egg"], to: "paneer", quote: "paneer for Meera when we have eggs" } as any, "t", ch);
    });
    expect(undecidedPeople(db)).toEqual([]);
  });
});

describe("a list of curries is one of them on a plate (spec 2026-11-29 B5)", () => {
  const sub = (s: string, w: string) => part("Rice curry", [], w, s);
  it("\"rice plus some sambar, rasam, kootu, vatakuzhambu, et cetera, and dal\" is one plate per curry, each with the rice", () => {
    const m = meal("Lunch", [part("Rice", [], "rice"), sub("Sambar", "sambar"), sub("Rasam", "rasam"), sub("Kootu", "kootu"), sub("Kuzhambu/Pulusu", "vatakuzhambu"), part("Dal", [], "dal")],
      null, "rice plus some South Indian, uh, sambar, rasam, kootu, vatakuzhambu, et cetera, and, uh, dal");
    expect(splitMeal(m).map((x) => x.parts.map((p) => p.words))).toEqual([["rice", "sambar"], ["rice", "rasam"], ["rice", "kootu"], ["rice", "vatakuzhambu"], ["rice", "dal"]]);
  });
  it("the sides and a dry sabzi go on every plate of the list", () => {
    const m = meal("Lunch", [part("Rice"), sub("Sambar", "sambar"), sub("Rasam", "rasam"), part("Sabzi", [], "dry sabji"), part("Curd")], null, "rice, sambar or rasam, a dry sabji and curd");
    expect(splitMeal(m).map(kinds)).toEqual([["Rice", "Rice curry", "Sabzi", "Curd"], ["Rice", "Rice curry", "Sabzi", "Curd"]]);
  });
  it("a thali's two different curries (dal and kadhi), or sambar and rasam said as one plate, stay one plate", () => {
    expect(splitMeal(meal("Lunch", [part("Rice"), part("Dal"), sub("Kadhi", "kadhi"), part("Roti")], null, "dal, kadhi, rotli and rice")).length).toBe(1);
    expect(splitMeal(meal("Lunch", [part("Rice"), sub("Sambar", "sambar"), sub("Rasam", "rasam"), part("Curd")], null, "rice with sambar and rasam and curd")).length).toBe(1);
  });
});

describe("a correction replaces the meal it corrects (spec 2026-11-29 B1)", () => {
  const k = (kind: string, words: string, more: object = {}) => ({ kind, words, ...more });
  const T = (...parts: object[]): MealTemplate => ({ parts: parts as MealTemplate["parts"], share: null, said: null });
  const SAVED = [T(k("Rice", "rice"), k("Rice curry", "sambar", { sub: "Sambar" }), k("Dal", "dal")), T(k("Rice", "rice"), k("Rice curry", "rasam", { sub: "Rasam" }), k("Dal", "dal")),
    T(k("Rice", "rice"), k("Dal", "dal")), T(k("Biryani", "biryani"))];
  const FIX = [T(k("Rice", "rice"), k("Rice curry", "sambar", { sub: "Sambar" }), k("Sabzi", "dry sabji")), T(k("Rice", "rice"), k("Rice curry", "rasam", { sub: "Rasam" }), k("Sabzi", "dry sabji"))];
  it("\"we dont make sambar rasam and kootu every day, either one of them\": the rice plates go, the biryani stays", () => {
    expect(correctedAway(SAVED, FIX, ["we dont make sambar rasam and kootu every day", "we make either one of them"])).toEqual([SAVED[3]]);
  });
  it("words that only add (no change said, or no saved meal named) keep every saved meal", () => {
    expect(correctedAway(SAVED, FIX, ["we also have sambar with a dry sabji"])).toEqual(SAVED);
    expect(correctedAway(SAVED, FIX, ["we dont eat out much"])).toEqual(SAVED);
  });
});
