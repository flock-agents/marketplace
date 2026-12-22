// search_meal_options (owner, 22 Dec; brief search-tool-brief.md): new dishes for a need, up to 6 for it and at most 2 per meal
// (beta.15, search6-brief.md; taken richest in the nutrient first for an at-least target, lightest first for an at-most one, else as
// found), any a saved hard rule keeps off the people it is for left out, numbers on each, and nothing saved until the family says yes
// (keep). Written from the brief; the model and search are fakes.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import type { Ask } from "./ask";
import { findDishes, offeredFound, optionOf, targetOfNeed, type FoundDish } from "./find";
import { memoryStore, type IngredientValue } from "./ingredients";
import type { Household } from "./types";
import { boot } from "../testkit";
import { libraryNames } from "../dishBook";
import { fakeModel } from "./fakeModel.fixture";
import type { WebSearch } from "../model";

const node = (id: string, name: string, needs: object[] = [], kind = "person", extra: object = {}) =>
  ({ id, kind, name, parent: kind === "household" ? null : "household", about: [], said: [], presence: { usuallyHome: true }, needs, ...extra });
const noEgg = { id: "no-egg", text: "No eggs for him", meals: [], hard: true, scope: "plate", said: { quote: "No eggs for him", by: "Ekta" }, shape: { exclude: [{ group: "egg" }] } };
const house = (people: object[]) => ({ tree: [node("household", "Household", [], "household"), ...people],
  routine: { meals: [{ name: "Breakfast" }, { name: "Dinner" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} }) as unknown as Household;
const H = house([node("ekta", "Ekta", [], "person", { targets: [{ id: "t1", nutrient: "protein_g", min: 80, said: { quote: "80 g protein", by: "Ekta" } }] }), node("dad", "Dad", [noEgg])]);

const v = (name: string, protein: number, kcal: number): IngredientValue => ({ name, per: { kcal, protein_g: protein, carbs_g: 10, fat_g: 5, fibre_g: 2 }, source: "app", at: "2026-12-22" });
const store = () => memoryStore([v("paneer", 18, 290), v("egg", 13, 150), v("moong dal", 24, 350), v("oats", 13, 380), v("tofu", 8, 76)]);
const dish = (name: string, meal: string, ing: string, grams: number, contains = [ing]) => ({ dish: name, meal, unit: "piece", man: 2, contains, ingredients: [{ name: ing, grams }] });
const NAMED = [dish("Egg bhurji toast", "Breakfast", "egg", 100), dish("Moong dal chilla", "Breakfast", "moong dal", 40), dish("Paneer tikka", "Dinner", "paneer", 100),
  dish("Oats upma", "Breakfast", "oats", 50), dish("Tofu stir fry", "Dinner", "tofu", 100), dish("Idli", "Breakfast", "oats", 10)];
const askWith = (dishes: object[], seen: string[] = []): Ask => (async (purpose: string, p: { user: string }) => {
  seen.push(`${purpose}: ${p.user}`);
  return purpose === "find" ? { ok: true, json: { dishes } } : { ok: false, code: "unavailable" };
}) as unknown as Ask;
const input = (who: string[] = []) => ({ household: H, need: "more protein to reach 80 g a day", who, meals: ["Breakfast", "Dinner"], plan: [], familyDishes: ["Idli"],
  src: { store: store() } });

describe("findDishes: checked dishes with numbers", () => {
  it("every dish has one unit's numbers from its ingredients; the family's own dishes are never named", async () => {
    const found = await findDishes(askWith(NAMED), input(["ekta"]));
    expect(found.map((f) => f.dish)).toEqual(["Egg bhurji toast", "Moong dal chilla", "Paneer tikka", "Oats upma", "Tofu stir fry"]);
    expect(found.find((f) => f.dish === "Paneer tikka")!.per).toEqual({ kcal: 290, protein_g: 18, carbs_g: 10, fat_g: 5, fibre_g: 2 });
    for (const f of found) expect(f.per.protein_g).toBeGreaterThan(0);
  });

  it("a dish a saved rule keeps off the person it is for is left out; for someone else it stays", async () => {
    expect((await findDishes(askWith(NAMED), input(["dad"]))).map((f) => f.dish)).not.toContain("Egg bhurji toast");
    expect((await findDishes(askWith(NAMED), input(["ekta"]))).map((f) => f.dish)).toContain("Egg bhurji toast");
  });

  it("the search's results go to the model with the need and the family's dishes", async () => {
    const seen: string[] = [], queries: string[] = [];
    const search: WebSearch = async (r) => { queries.push(...(r.search_queries ?? [])); return { ok: true, results: [{ title: "Sprouts salad", url: "https://x", snippet: "high protein" }] }; };
    await findDishes(askWith(NAMED, seen), { ...input(["ekta"]), search });
    expect(queries[0]).toContain("more protein");
    const user = seen.find((s) => s.startsWith("find: "))!;
    expect(user).toContain("Sprouts salad: high protein");
    expect(user).toContain("What they need: more protein to reach 80 g a day");
    expect(user).toContain("never name these): Idli");
  });

  it("a failed find call finds nothing", async () => {
    const ask = (async () => ({ ok: false, code: "unavailable" })) as unknown as Ask;
    expect(await findDishes(ask, input())).toEqual([]);
  });
});

describe("up to 6 for the need, at most 2 per meal", () => {
  const f = (d: string, protein: number, kcal: number, meal = "Dinner"): FoundDish => ({ dish: d, meal, unit: "piece", man: 2, contains: [], ingredients: [],
    per: { kcal, protein_g: protein, carbs_g: 0, fat_g: 0, fibre_g: 0 } });
  const all = [f("A", 5, 300, "Breakfast"), f("B", 20, 100, "Lunch"), f("C", 12, 500, "Dinner"), f("D", 30, 250, "Breakfast"), f("E", 1, 50, "Lunch"),
    f("F", 25, 400, "Dinner"), f("G", 28, 200, "Breakfast"), f("H", 15, 150, "Lunch"), f("I", 9, 120, "Dinner")];
  it("an at-least target: the richest first, at most 2 per meal, 6 in all", () =>
    expect(offeredFound(all, { nutrient: "protein_g", min: 80 }).map((x) => x.dish)).toEqual(["D", "G", "F", "B", "H", "C"]));
  it("an at-most limit: the lightest first, at most 2 per meal", () =>
    expect(offeredFound(all, { nutrient: "kcal", max: 1800 }).map((x) => x.dish)).toEqual(["E", "B", "I", "G", "D", "F"]));
  it("no target: as found, at most 2 per meal", () =>
    expect(offeredFound(all, null).map((x) => x.dish)).toEqual(["A", "B", "C", "D", "E", "F"]));
  it("one meal only: 2 of it, never more, even with fewer than 6", () =>
    expect(offeredFound(all.filter((x) => x.meal === "Breakfast"), { nutrient: "protein_g", min: 80 }).map((x) => x.dish)).toEqual(["D", "G"]));
  it("the meal is matched in any case", () =>
    expect(offeredFound([f("X", 10, 100, "dinner"), f("Y", 9, 100, "Dinner "), f("Z", 8, 100, "DINNER")], null).map((x) => x.dish)).toEqual(["X", "Y"]));
  it("fewer than 6 found, each meal under its cap: all of them, in order", () =>
    expect(offeredFound(all.slice(0, 3), { nutrient: "protein_g", min: 80 }).map((x) => x.dish)).toEqual(["B", "C", "A"]));
  it("the target is the person's own whose nutrient the need names", () => {
    expect(targetOfNeed(H, ["ekta"], "more protein to reach 80 g a day")).toMatchObject({ nutrient: "protein_g", min: 80 });
    expect(targetOfNeed(H, ["ekta"], "more variety at breakfast")).toBeNull();
  });
  it("each option has one unit's numbers and each person's portion", () => {
    const o = optionOf(all[3], [{ id: "ekta", name: "Ekta", relation: "ekta", stage: "adult", age: 35, about: [], needs: [], said: [] } as never]);
    expect(o.one).toBe("one piece: 250 kcal, 30 g protein, 0 g carbs, 0 g fat, 0 g fibre");
    expect(o.portions?.[0].who).toBe("Ekta");
    expect(o.portions?.[0].portion).toMatch(/piece: \d+ kcal, \d+ g protein/);
  });
});

// Through the operation, on the family-b fixture: nothing is saved or changed by a search; keep makes the chosen dishes theirs.
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));
describe("search_meal_options, the operation", () => {
  it("answers its options (at most 2 per meal) with numbers and saves nothing; keep saves the chosen; a name not offered is refused", async () => {
    const model = fakeModel({ find: [{ dishes: [dish("Sprouts chaat", "Breakfast", "moong dal", 60), dish("Paneer paratha", "Dinner", "paneer", 80),
      dish("Soya chunk curry", "Dinner", "tofu", 120), dish("Besan cheela", "Breakfast", "moong dal", 30)] }] });
    const k = await boot({ model, now: () => new Date("2026-12-08T12:00:00+05:30") });
    const f = fixture();
    k.planner.week.households.save({ household: { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
    k.planner.week.plans.save(f.plans, "fixture");
    await k.op("tell", { who: "Lata", what: "80 g protein a day", kind: "target", target: { nutrient: "protein_g", amount: 80, bound: "at_least" } });
    const before = libraryNames(k.kit.db), plan = JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"));
    const r = await k.op("search_meal_options", { who: "Lata", need: "more protein to reach 80 g a day" });
    expect(r.ok).toBe(true);
    expect(r.options.map((o: { dish: string }) => o.dish).sort()).toEqual(["Besan cheela", "Paneer paratha", "Soya chunk curry", "Sprouts chaat"]);
    for (const o of r.options) expect(o.one).toMatch(/g protein/);
    expect(typeof r.say).toBe("string");
    expect(libraryNames(k.kit.db)).toEqual(before);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"))).toBe(plan);
    expect(String((await k.op("search_meal_options", { keep: ["Not offered"] }).catch((e: Error) => ({ error: e.message })) as any)?.error ?? "")).toContain("Not offered");
    const kept = await k.op("search_meal_options", { keep: [r.options[0].dish] });
    expect(kept).toMatchObject({ ok: true, kept: [r.options[0].dish] });
    expect(libraryNames(k.kit.db)).toContain(r.options[0].dish);
  });
});
