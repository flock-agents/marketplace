// The family's meals as categories (mealRead.ts, design 06): the shape checks, templates, new words only adding, and the people
// whose own needs are still undecided (one common menu by default).
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addTemplates, checkMeals, splitMeal, templateOf, undecidedPeople, type MealPart, type ReadMeal } from "./mealRead";
import { commit, upsertSlot, addRule } from "./slotStore";
import { savePerson, saveProfile } from "./profiles";

const part = (kind: string, dishes: string[] = [], words = "", sub: string | null = null): MealPart => ({ kind, sub, dishes, words });
const meal = (slot: string, parts: MealPart[], frequency: ReadMeal["frequency"] = null, quote = "q"): ReadMeal => ({ slot, parts, frequency, days: null, often: "", quote });
const kinds = (m: ReadMeal) => m.parts.map((p) => p.kind);
const noDish = () => null;

describe("a meal's shape: at most two mains with their bread or rice and sides", () => {
  it("keeps roti, sabzi and dal one plate; rice, sambar, sabzi and curd one plate", () => {
    expect(splitMeal(meal("Dinner", [part("Roti"), part("Sabzi"), part("Dal")])).map(kinds)).toEqual([["Roti", "Sabzi", "Dal"]]);
    expect(splitMeal(meal("Lunch", [part("Rice"), part("Rice curry", ["Sambar"]), part("Sabzi"), part("Curd")])).map(kinds)).toEqual([["Rice", "Rice curry", "Sabzi", "Curd"]]);
  });
  it("splits a long list into one meal per main: a whole dish alone, a curry with the bread", () => {
    const all = meal("Dinner", [part("Paratha"), part("Roti"), part("Sabzi"), part("Dal"), part("Pasta"), part("Dosa"), part("Noodles")]);
    expect(splitMeal(all).map(kinds)).toEqual([["Paratha"], ["Roti", "Sabzi"], ["Roti", "Dal"], ["Pasta"], ["Dosa"], ["Noodles"]]);
  });
  it("drops a staple alone at a shared meal, keeps it for a person's own meal, and joins the same meal said twice", () => {
    const rows = [meal("Lunch", [part("Rice")]), meal("Lunch", [part("Roti"), part("Sabzi", ["Bhindi"])]), meal("Lunch", [part("Roti"), part("Sabzi", ["Aloo gobi"])])];
    const shared = checkMeals(rows, true);
    expect(shared.meals.map(kinds)).toEqual([["Roti", "Sabzi"]]);
    expect(shared.meals[0].parts[1].dishes).toEqual(["Bhindi", "Aloo gobi"]);
    expect(shared.dropped[0]).toContain("alone is no meal");
    expect(checkMeals([meal("Appa's dinner", [part("Roti", ["Phulka"])])], false).meals).toHaveLength(1);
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
