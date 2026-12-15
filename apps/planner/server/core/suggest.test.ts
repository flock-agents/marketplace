import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { dishOffer, gapsSaid, gapToSearch, searchFor, suggestDishes } from "./suggest";
import type { Gap } from "./nutrition";
import type { Household, PlannedMeal } from "./types";
import { sdkSearch } from "../model";

const node = (id: string, name: string, needs: object[] = [], kind = "person", about: string[] = []) =>
  ({ id, kind, name, parent: kind === "household" ? null : "household", about, said: [], presence: { usuallyHome: true }, needs });
const need = (id: string, text: string, hard = true) => ({ id, text, meals: [], hard, scope: "plate", said: { quote: text, by: "Parent A" } });
const house = (people: object[], words: string[] = []) =>
  ({ tree: [node("household", "Household", [need("veg", "Vegetarian household, no meat or fish")], "household"), ...people],
    routine: { meals: [{ name: "Breakfast", usual: "south indian breakfasts" }, { name: "Lunch" }], where: [], cooks: [], words },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} }) as unknown as Household;
const gap = (who: string, date: string, have: number, min = 60): Gap =>
  ({ who, date, target: { id: "t", nutrient: "protein_g", min, said: { quote: "" } } as Gap["target"], have, meals: [`${date} Breakfast`] });
const h = house([node("p1", "Asha", [need("n1", "No mushrooms or eggs")], "person", ["age 41", "diabetic"]), node("p2", "Ravi")]);

describe("the search is built from household facts only (owner, 15 Dec)", () => {
  it("cuisine, diet, the hard \"no\" foods, the meal and the nutrient's way: never a name, an age or a health reason", () => {
    const q = searchFor(h, gap("p1", "2026-12-16", 40), ["Breakfast"]);
    const all = [q.objective, ...q.search_queries].join(" ").toLowerCase();
    expect(all).toContain("high protein");
    expect(all).toContain("vegetarian south indian");
    expect(all).toContain("breakfast");
    expect(all).toContain("without mushroom, egg");
    for (const bad of ["asha", "ravi", "41", "diabetic"]) expect(all).not.toContain(bad);
    expect(q.search_queries.length).toBeLessThanOrEqual(3);
  });
  it("only food words of a \"no\" rule and the meal's kind: never a health reason, a name, a faith or a slot's own name", () => {
    const people = [node("p1", "Ekta", [need("a", "No sugar, diabetic"), need("b", "No eggs, Ekta"), need("c", "No pork, muslim household")]), node("p2", "Anay")];
    const hh = { ...house(people), routine: { meals: [{ name: "Anay's tiffin", time: "08:00" }, { name: "Ekta gym shake", time: "06:30" }, { name: "Supper" }], where: [], cooks: [], words: [] } } as unknown as Household;
    const g = { ...gap("p1", "2026-12-16", 40), meals: ["2026-12-16 Anay's tiffin"] };
    const q = searchFor(hh, g, ["Anay's tiffin", "Ekta gym shake", "Supper"]);
    const all = [q.objective, ...q.search_queries].join(" ").toLowerCase();
    for (const bad of ["diabetic", "ekta", "anay", "muslim", "household", "tiffin", "gym", "shake", "supper"]) expect(all).not.toContain(bad);
    expect(all).toContain("without sugar, egg");
    expect(q.search_queries).toEqual(["high protein vegetarian indian lunch recipes without sugar egg", "high protein vegetarian indian snack recipes without sugar egg",
      "high protein vegetarian indian dinner recipes without sugar egg"]);
  });
  it("a max target searches the other way", () => {
    const g = { ...gap("p1", "2026-12-16", 220), target: { id: "c", nutrient: "carbs_g", max: 150, said: { quote: "" } } } as Gap;
    expect(searchFor(h, g, ["Lunch"]).objective).toContain("low carb");
  });
  it("the gap searched is the furthest from its bound", () => {
    expect(gapToSearch([gap("p2", "2026-12-16", 55), gap("p1", "2026-12-16", 30)])!.who).toBe("p1");
    expect(gapToSearch([])).toBeNull();
  });
});

describe("dishes found for a gap", () => {
  const plan: PlannedMeal[] = [{ date: "2026-12-16", meal: "Breakfast", status: "cook", dishes: ["Idli"], plates: [{ who: "p1", dishes: ["Idli"] }], cook: null, note: null }];
  const answer = (dishes: object[]) => {
    const seen: { purpose: string; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => { seen.push({ purpose, user: prompt.user }); return { ok: true, json: { dishes } as any }; };
    return { ask, seen };
  };
  const row = (dish: string, contains: string[], protein = 12) => ({ dish, meal: "Breakfast", kind: "pieces", unit: "piece", kcal: 150, protein_g: protein, carbs_g: 15, fat_g: 4, fibre_g: 2, contains });

  it("one search and one suggest call; a dish a hard need keeps off (by name or contents) and one they have are dropped", async () => {
    const a = answer([row("Moong chilla", ["moong dal"]), row("Egg bhurji", ["egg"]), row("Paneer dosa", ["rice", "paneer"]), row("Mushroom toast", ["bread"]), row("Idli", ["rice"])]);
    const queries: unknown[] = [];
    const found = await suggestDishes(a.ask, { household: h, gap: gap("p1", "2026-12-16", 40), meals: ["Breakfast"], plan, familyDishes: ["Pesarattu"],
      search: async (req) => { queries.push(req); return { ok: true, results: [{ title: "High protein breakfasts", url: "https://x", snippet: "Moong chilla has 12 g" }] }; } });
    expect(queries.length).toBe(1);
    expect(a.seen.map((x) => x.purpose)).toEqual(["suggest"]);
    expect(a.seen[0].user).toContain("Moong chilla has 12 g");
    expect(a.seen[0].user).not.toContain("Asha");
    expect(found.map((f) => f.dish)).toEqual(["Moong chilla", "Paneer dosa"]);
    expect(found[0]).toMatchObject({ meal: "Breakfast", kind: "pieces", unit: "piece", per: { protein_g: 12 } });
  });
  it("a dish found for a meal the gap is not on is dropped, never moved to the gap's meal", async () => {
    const a = answer([row("Moong chilla", ["moong dal"]), { ...row("Paneer tikka", ["paneer"]), meal: "Dinner" }]);
    const found = await suggestDishes(a.ask, { household: h, gap: gap("p1", "2026-12-16", 40), meals: ["Dinner"], plan, familyDishes: [] });
    expect(found.map((f) => [f.dish, f.meal])).toEqual([["Paneer tikka", "Dinner"]]);
  });
  it("a dish found for the meal kind of the gap's slot is that slot's: \"Lunch\" is the gap's \"Kavi's tiffin\"", async () => {
    const hh = { ...h, routine: { ...h.routine, meals: [{ name: "Kavi's tiffin", time: "12:30" }, { name: "Dinner" }] } } as unknown as Household;
    const a = answer([{ ...row("Moong chilla", ["moong dal"]), meal: "Lunch" }, { ...row("Sprouts usal", ["moong sprouts"]), meal: " kavi's tiffin " }]);
    const found = await suggestDishes(a.ask, { household: hh, gap: gap("p1", "2026-12-16", 40), meals: ["Kavi's tiffin"], plan, familyDishes: [] });
    expect(found.map((f) => [f.dish, f.meal])).toEqual([["Moong chilla", "Kavi's tiffin"], ["Sprouts usal", "Kavi's tiffin"]]);
  });
  it("no search on this Flock: the call answers from its own knowledge", async () => {
    const a = answer([row("Sprouts usal", ["moong sprouts"])]);
    const found = await suggestDishes(a.ask, { household: h, gap: gap("p1", "2026-12-16", 40), meals: ["Breakfast"], plan, familyDishes: [] });
    expect(a.seen[0].user).toContain("Web search results: none");
    expect(found.map((f) => f.dish)).toEqual(["Sprouts usal"]);
  });
  it("a failed call finds nothing", async () => {
    const ask: Ask = async () => ({ ok: false, code: "timeout", message: "x" });
    expect(await suggestDishes(ask, { household: h, gap: gap("p1", "2026-12-16", 40), meals: ["Breakfast"], plan, familyDishes: [] })).toEqual([]);
  });
});

describe("what the family is told", () => {
  it("where the person is, never that the plan fits; \"you\" to them", () => {
    const gaps = [gap("p1", "2026-12-16", 48), gap("p1", "2026-12-17", 52), gap("p1", "2026-12-18", 50)];
    expect(gapsSaid(h, gaps)).toBe("Asha is at about 50 g protein on most days (aim ≥60 g).");
    expect(gapsSaid(h, gaps, "p1")).toBe("You are at about 50 g protein on most days (aim ≥60 g).");
    expect(gapsSaid(h, [gap("p1", "2026-12-17", 52)])).toBe("Asha is at about 52 g protein on Thursday (aim ≥60 g).");
    // "On most days" only when more than half the days planned have the gap; else the days are named.
    const week: PlannedMeal[] = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]
      .map((date) => ({ date, meal: "Lunch", status: "cook", dishes: ["Rice"], plates: [], cook: null, note: null }));
    expect(gapsSaid(h, gaps, null, week)).toBe("Asha is at about 50 g protein on Wednesday, Thursday and Friday (aim ≥60 g).");
    expect(gapsSaid(h, [...gaps, gap("p1", "2026-12-19", 50)], null, week)).toBe("Asha is at about 50 g protein on most days (aim ≥60 g).");
  });
  it("the offer names found dishes the plan did not use, at their meal, never one offered before", () => {
    const f = (dish: string) => ({ dish, meal: "Breakfast", kind: "pieces" as const, unit: "piece" as const, per: { kcal: 1, protein_g: 1, carbs_g: 1, fat_g: 1, fibre_g: 1 }, contains: [] });
    const plan: PlannedMeal[] = [{ date: "2026-12-16", meal: "Breakfast", status: "cook", dishes: ["Paneer dosa"], plates: [], cook: null, note: null }];
    const gaps = [gap("p1", "2026-12-16", 40)];
    expect(dishOffer(h, [f("Moong chilla"), f("Paneer dosa"), f("Sprouts usal")], plan, gaps, [])).toEqual({ line: "Want me to add Moong chilla and Sprouts usal to Asha's breakfasts?", dishes: ["Moong chilla", "Sprouts usal"] });
    expect(dishOffer(h, [f("Moong chilla")], plan, gaps, [], "p1")!.line).toBe("Want me to add Moong chilla to your breakfasts?");
    expect(dishOffer(h, [f("Moong chilla")], plan, gaps, ["moong chilla"])).toBeNull();
    expect(dishOffer(h, [f("Paneer dosa")], plan, gaps, [])).toBeNull();
  });
});

describe("sdkSearch (model.ts): Flock's web search, optional", () => {
  it("no search on the platform, a thrown one or a refused one is unavailable; results come through as given", async () => {
    expect((await sdkSearch({})({ objective: "x" })).ok).toBe(false);
    expect(await sdkSearch({ search: async () => { throw new Error("boom"); } })({})).toMatchObject({ ok: false, code: "unavailable" });
    expect(await sdkSearch({ search: async () => ({ ok: false, code: "not_declared", message: "no" }) })({})).toMatchObject({ ok: false, code: "not_declared" });
    const kinds: string[] = [];
    const r = await sdkSearch({ search: async (kind: string) => { kinds.push(kind); return { ok: true, data: { results: [{ title: "T", url: "u", snippet: "s", published: "x" }] } }; } })({ objective: "o" });
    expect(kinds).toEqual(["web"]);
    expect(r).toEqual({ ok: true, results: [{ title: "T", url: "u", snippet: "s" }] });
  });
});
