import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { dishOffer, gapToSearch, MAX_RICH, richDishes, searchFor, SUGGEST_SYSTEM, suggestDishes, suggestSchema } from "./suggest";
import { catalogDishNumbers, catalogNumbers, IDEAS_TEXT, kindOf } from "./catalog";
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
  // Round 7 S11: cuisine and diet are the suggest model's to judge from the family's rules and words, never the search's.
  it("the hard \"no\" foods, the meal and the nutrient's way: never a name, an age, a health reason, a cuisine or a diet word", () => {
    const q = searchFor(h, gap("p1", "2026-12-16", 40), ["Breakfast"]);
    const all = [q.objective, ...q.search_queries].join(" ").toLowerCase();
    expect(all).toContain("high protein");
    expect(all).not.toContain("indian");
    expect(all).not.toContain("vegetarian");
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
    expect(all).toContain("without sugar, egg, pork");
    // The meal's kind by its time only (round 7 S12): 08:00 is breakfast, 06:30 breakfast, Supper (no time) by the default.
    expect(q.search_queries[0]).toBe("high protein home-cooked breakfast recipes without sugar egg pork");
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
  const row = (dish: string, contains: string[], protein = 12) => ({ dish, meal: "Breakfast", unit: "piece", kcal: 150, protein_g: protein, carbs_g: 15, fat_g: 4, fibre_g: 2, contains });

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
    expect(found[0]).toMatchObject({ meal: "Breakfast", unit: "piece", per: { protein_g: 12 } });
  });
  it("a dish found for a meal the gap is not on is dropped, never moved to the gap's meal", async () => {
    const a = answer([row("Moong chilla", ["moong dal"]), { ...row("Paneer tikka", ["paneer"]), meal: "Dinner" }]);
    const found = await suggestDishes(a.ask, { household: h, gap: gap("p1", "2026-12-16", 40), meals: ["Dinner"], plan, familyDishes: [] });
    expect(found.map((f) => [f.dish, f.meal])).toEqual([["Paneer tikka", "Dinner"]]);
  });
  // Round 7 S12: the answer's meal is one of the given slot names (an enum); a dish for any other meal is dropped, never matched back.
  it("a dish's meal is one of the gap's slots by name; the hard rules and their food words reach the suggest model, not the search", async () => {
    const hh = { ...h, routine: { ...h.routine, meals: [{ name: "Kavi's tiffin", time: "12:30" }, { name: "Dinner" }] } } as unknown as Household;
    const a = answer([{ ...row("Moong chilla", ["moong dal"]), meal: "Lunch" }, { ...row("Sprouts usal", ["moong sprouts"]), meal: " kavi's tiffin " }]);
    const found = await suggestDishes(a.ask, { household: hh, gap: gap("p1", "2026-12-16", 40), meals: ["Kavi's tiffin"], plan, familyDishes: [] });
    expect(found.map((f) => [f.dish, f.meal])).toEqual([["Sprouts usal", "Kavi's tiffin"]]);
    expect(JSON.stringify(suggestSchema(["Kavi's tiffin"]))).toContain(`"meal":{"type":"string","enum":["Kavi's tiffin"]}`);
    expect(a.seen[0].user).toContain("Their rules for this person (judge diet from these):");
  });
  // Round 14 fix 6 (live run 13): "Paneer Tikka and Dal Makhani" were offered for her dinner, which the family keeps light. The
  // suggest call is given what the family said about the person's meals and keeps it (the model judges).
  it("what the family said about the person's meals reaches the suggest call, which keeps it; no name", async () => {
    const light = { ...need("light", "light dinner", false), meals: ["Dinner"] };
    const hh = house([node("p1", "Asha", [light, { ...need("oats", "oats in the morning", false), meals: ["Breakfast"] }])]);
    const a = answer([{ ...row("Moong dal soup", ["moong dal"]), meal: "Dinner" }]);
    await suggestDishes(a.ask, { household: hh, gap: gap("p1", "2026-12-16", 40), meals: ["Dinner"], plan, familyDishes: [] });
    expect(a.seen[0].user).toContain("What the family said about this person's meals (keep these): Dinner: light dinner.");
    expect(a.seen[0].user).not.toContain("oats");
    expect(a.seen[0].user).not.toContain("Asha");
    expect(SUGGEST_SYSTEM.replace(/\s+/g, " ")).toContain("Each dish keeps what the family said about this person's meals");
    expect(SUGGEST_SYSTEM.replace(/\s+/g, " ")).toContain("at a meal they want light, only a light dish");
    expect(SUGGEST_SYSTEM.replace(/\s+/g, " ")).toContain("at a meal whose dishes they described for this person, only a dish that could be had in place of one they described, never one more beside them");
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
  it("the offer names found dishes the plan did not use, at their meal, never one offered before", () => {
    const f = (dish: string) => ({ dish, meal: "Breakfast", unit: "piece" as const, per: { kcal: 1, protein_g: 1, carbs_g: 1, fat_g: 1, fibre_g: 1 }, contains: [] });
    const plan: PlannedMeal[] = [{ date: "2026-12-16", meal: "Breakfast", status: "cook", dishes: ["Paneer dosa"], plates: [], cook: null, note: null }];
    const gaps = [gap("p1", "2026-12-16", 40)];
    expect(dishOffer(h, [f("Moong chilla"), f("Paneer dosa"), f("Sprouts usal")], plan, gaps, [])).toEqual({ line: "Want me to add Moong chilla and Sprouts usal to Asha's breakfasts?", dishes: ["Moong chilla", "Sprouts usal"] });
    expect(dishOffer(h, [f("Moong chilla")], plan, gaps, [], "p1")!.line).toBe("Want me to add Moong chilla to your breakfasts?");
    expect(dishOffer(h, [f("Moong chilla")], plan, gaps, ["moong chilla"])).toBeNull();
    expect(dishOffer(h, [f("Paneer dosa")], plan, gaps, [])).toBeNull();
  });

  // Live run 14 t5: "add Matar paneer to Ekta's dinners" against the dinner her family described ("maybe one roti with some sort of
  // sabzi or some salad"): one dish was found a meal and the tie fell to the found order. A meal the family said nothing about for
  // her comes first, then the meal with most dishes found, then the earlier meal of the day.
  it("the offer goes to a meal the family said nothing about for that person, before one whose dishes they described", () => {
    const at = (dish: string, meal: string) => ({ dish, meal, unit: "piece" as const, per: { kcal: 1, protein_g: 1, carbs_g: 1, fat_g: 1, fibre_g: 1 }, contains: [] });
    const dinnerWords = { id: "d", text: "maybe one roti with some sort of sabzi at dinner", meals: ["Dinner"], hard: false, scope: "plate", said: { quote: "" } };
    const hh = { ...house([node("p1", "Asha", [dinnerWords])]), routine: { meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Snack for Asha", for: ["p1"] }, { name: "Dinner" }], where: [], cooks: [], words: [] } } as unknown as Household;
    const gaps = [gap("p1", "2026-12-16", 40)];
    expect(dishOffer(hh, [at("Matar paneer", "Dinner"), at("Paneer tikka", "Snack for Asha")], [], gaps, [])!.line).toBe("Want me to add Paneer tikka to Asha's snacks?");
    expect(dishOffer(hh, [at("Matar paneer", "Dinner"), at("Paneer tikka", "Snack for Asha")], [], gaps, [])!.dishes).toEqual(["Paneer tikka"]);
    // Most found at an undescribed meal wins; a tie goes to the earlier meal.
    expect(dishOffer(hh, [at("Chilla", "Lunch"), at("Sprouts", "Breakfast")], [], gaps, [])!.dishes).toEqual(["Sprouts"]);
    expect(dishOffer(hh, [at("Chilla", "Lunch"), at("Usal", "Lunch"), at("Sprouts", "Breakfast")], [], gaps, [])!.dishes).toEqual(["Chilla", "Usal"]);
    // Only the described meal has dishes: offered there, as before.
    expect(dishOffer(hh, [at("Matar paneer", "Dinner")], [], gaps, [])!.dishes).toEqual(["Matar paneer"]);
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

describe("catalog dishes rich in a short nutrient, for the revise (owner, 16 Dec)", () => {
  const dishOf = (line: string) => /^- (.+?) \((?:the family.s own dish; )?per /.exec(line)![1];
  const protein = (d: string) => catalogDishNumbers().find((x) => x.dish === d)!.numbers.per.protein_g;
  // Owner, 17 Dec: swap before adding: the options are ranked by density (the nutrient per 100 kcal), not by grams per portion, and
  // each says its numbers at that person's portion beside the density.
  const density = (d: string) => { const p = catalogDishNumbers().find((x) => x.dish === d)!.numbers.per; return p.protein_g / p.kcal; };
  it("the densest per 100 kcal first, at most two of a kind, at most 8, none their hard rules keep off", () => {
    const veg = house([node("p1", "Asha", [need("n1", "No meat, fish, seafood or eggs")])]);
    const lines = richDishes(veg, gap("p1", "2026-12-17", 30), "Lunch");
    expect(lines.length).toBe(MAX_RICH);
    const dishes = lines.map(dishOf);
    expect(dishes.map(density)).toEqual([...dishes.map(density)].sort((a, b) => b - a));
    for (const l of lines) expect(l).toMatch(/; \d+(\.\d)? g protein per 100 kcal\)$/);
    const kinds = dishes.map((d) => kindOf(d)!);
    for (const k of new Set(kinds)) expect(kinds.filter((x) => x === k).length).toBeLessThanOrEqual(2);
    expect(dishes.join(" ")).not.toMatch(/chicken|mutton|keema|fish|prawn|egg|pork/i);
    expect(lines[0]).toMatch(/^- .+ \(per (piece|katori|big bowl|glass|cup|tbsp|tsp): \d+(\.\d)? kcal, \d+(\.\d)? g protein, .+ g fibre; \d+(\.\d)? g protein per 100 kcal\)$/);
  });
  it("with no rule against them, the densest dishes may be any kind", () => {
    const free = { ...h, tree: h.tree.map((n) => ({ ...n, needs: [] })) } as Household;
    const top = catalogDishNumbers().filter((x) => x.numbers.per.kcal > 0 && x.numbers.per.protein_g > 0).sort((a, b) => density(b.dish) - density(a.dish))[0].dish;
    expect(richDishes(free, gap("p2", "2026-12-17", 30), "Lunch").map(dishOf)[0]).toBe(top);
  });
  it("a dish whose portion gives too little to move a day (under 3 g at their portion, else per unit) is not listed (protein tune)", () => {
    // Live eval, protein tune: two chutneys (about 1 g at her portion, dense only because they are tiny) took 2 of the 8 places.
    const woman = house([{ ...node("p1", "Asha", [need("n1", "No meat, fish, seafood or eggs")]), sex: "woman", adult: true }]);
    const lines = richDishes(woman, gap("p1", "2026-12-17", 30), "Lunch");
    expect(lines.length).toBe(MAX_RICH);
    for (const l of lines) expect(Number(/Asha's portion [^:]+: ≈ \d+ kcal, (\d+(?:\.\d)?) g protein/.exec(l)?.[1] ?? 0)).toBeGreaterThanOrEqual(3);
    expect(lines.join(" ")).not.toMatch(/chutney/i);
  });
  // Protein tune T4: prawn dishes passed a "no meat, fish or eggs" need, and a diet rule kept as a shape was not read at all.
  it("a diet rule filters the list as the plan's own rule check does: its words or its shape, the person's or the household's", () => {
    const meatFishEggs = house([node("p1", "Asha", [need("n1", "No meat, fish or eggs")])]);
    const a = richDishes(meatFishEggs, gap("p1", "2026-12-17", 30), "Lunch").map(dishOf);
    expect(a.filter((d) => /prawn|royyala|fish|chicken|egg|mutton|pork/i.test(d) || ["prawn", "fish", "chicken", "egg", "mutton", "pork"].some((f) => (catalogDishNumbers().find((x) => x.dish === d)!.numbers.ingredients.map((i) => i.name).join(" ")).includes(f)))).toEqual([]);
    const shaped = { ...need("veg2", "Vegetarian family"), shape: { exclude: [{ group: "meat" }, { group: "fish" }, { group: "egg" }] } };
    const fam = house([node("p1", "Asha")]);
    const byShape = { ...fam, tree: fam.tree.map((n) => (n.id === "household" ? { ...n, needs: [shaped] } : n)) } as Household;
    const b = richDishes(byShape, gap("p1", "2026-12-17", 30), "Lunch").map(dishOf);
    expect(b.length).toBeGreaterThan(0);
    expect(b.filter((d) => ["prawn", "fish", "chicken", "egg", "mutton", "pork"].some((f) => (catalogDishNumbers().find((x) => x.dish === d)!.numbers.ingredients.map((i) => i.name).join(" ").toLowerCase()).includes(f)))).toEqual([]);
  });
  // Round 14 fix 5 (live run 13): the family's own dishes were ranked first whatever their density, so Phulka and Methi paratha were
  // "rich in protein" and curd, paneer and soya were left out. Ranked by code's density alone, above a floor: the person's day
  // when known (only a denser dish moves it), else the catalog's middle; a dish of theirs is marked, never moved up.
  it("ranked by density alone above a floor: a family dish below it is left out, one above it keeps its place and is marked theirs", () => {
    const veg = house([node("p1", "Asha", [need("n1", "No meat, fish, seafood or eggs")])]);
    const plain = richDishes(veg, gap("p1", "2026-12-17", 30), "Lunch").map(dishOf);
    const own = plain[plain.length - 1];
    const lines = richDishes(veg, gap("p1", "2026-12-17", 30), "Lunch", { theirs: [own, "Phulka", "Methi paratha"] });
    expect(lines.map(dishOf)).toEqual(plain);
    expect(lines.at(-1)).toContain(`- ${own} (the family's own dish; per `);
    expect(lines.map(dishOf)).not.toEqual(expect.arrayContaining(["Phulka", "Methi paratha"]));
    // With the day known (30 g in 600 kcal: 5 g per 100 kcal), every dish listed is denser than the day.
    const day = richDishes(veg, { ...gap("p1", "2026-12-17", 30), kcal: 600 }, "Lunch").map(dishOf);
    expect(day.length).toBeGreaterThan(0);
    for (const d of day) expect(density(d) * 100).toBeGreaterThan(5);
  });
  it("a person whose stage is known: each dish also at their portion (the catalog's for their stage)", () => {
    const woman = house([{ ...node("p1", "Asha"), sex: "woman", adult: true }]);
    const line = richDishes(woman, gap("p1", "2026-12-17", 30), "Lunch")[0];
    expect(line).toMatch(/; Asha's portion \d+(\.\d+)? (piece|katori|big bowl|glass|cup|tbsp|tsp): ≈ \d+ kcal, \d+(\.\d)? g protein; /);
  });
});

// Review round 4, R4-1: the everyday drinks are in the catalog so a family's glass of milk or cup of chai gets real numbers, but
// the planner never plans them: never in the plan step's dish ideas, never on a dense-dish list.
describe("a recognised-only kind (Milk and tea)", () => {
  const DRINKS = ["Milk", "Masala chai", "Filter coffee"];
  it("is never in the plan step's dish ideas", () => {
    expect(IDEAS_TEXT).not.toMatch(/Milk and tea|Masala chai|Filter coffee|(^|[:;] )Milk(;|$)/m);
    expect(IDEAS_TEXT).toMatch(/^Buttermilk: /m);
  });
  it("is never on a dense-dish list, yet keeps its numbers for a dish the family names", () => {
    expect(catalogDishNumbers().map((x) => x.dish)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(Milk|Masala chai|Filter coffee)$/)]));
    for (const d of DRINKS) expect(catalogNumbers(d)?.unit).toBeTruthy();
    expect(catalogDishNumbers({ all: true }).map((x) => x.dish)).toEqual(expect.arrayContaining(DRINKS));
    const free = { ...h, tree: h.tree.map((n) => ({ ...n, needs: [] })) } as Household;
    for (const nutrient of ["protein_g", "kcal", "fat_g", "carbs_g"] as const) {
      const g = { ...gap("p2", "2026-12-17", 30), target: { id: "t", nutrient, min: 60, said: { quote: "" } } } as Gap;
      const lines = richDishes(free, g, "Breakfast").join(" ");
      for (const d of DRINKS) expect(lines).not.toContain(`- ${d} (`);
    }
  });
});
