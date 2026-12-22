import { describe, expect, it } from "bun:test";
import kindsJson from "../kinds.json";
import numbersJson from "../catalog-numbers.json";
import recipesJson from "../catalog-recipes.json";
import { catalogNumbers } from "./catalog";
import { cofidFoods, usdaFoods } from "./ingredients";
import { FOODS, KEY_FOODS, recipeFoodValues } from "./recipe-foods";
import { medianGrams, recipeNumbers, type Recipe } from "./recipes";

const r = (grams: Record<string, number>): Recipe => ({ site: "s", url: "u", yield: "y", grams });
const RECIPES = (recipesJson as unknown as { dishes: Record<string, { measure: string; recipes: Recipe[]; few?: true }> }).dishes;
const NUMBERS = (numbersJson as unknown as { dishes: Record<string, { unit: string; source: string; per: unknown; ingredients: { name: string; grams: number; source: string }[] }> }).dishes;
const DISHES = (kindsJson as unknown as { kinds: { items: { name: string }[] }[] }).kinds.flatMap((k) => k.items.map((it) => it.name));

describe("recipe medians (owner, 16 Dec: shared by the eval key, the catalog build and a later live search)", () => {
  it("sums stand-ins before the median and names the role by its most used member", () => {
    expect(medianGrams([r({ ghee: 10, rice: 40 }), r({ "vegetable oil": 6, rice: 50 }), r({ "vegetable oil": 4, ghee: 4, rice: 30 })])).toEqual({ ghee: 8, rice: 40 });
    // One food under two names in the catalog's recipes counts as one.
    expect(medianGrams([r({ ragi: 30 }), r({ "ragi flour": 40 }), r({ "ragi flour": 20, "olive oil": 3 })])).toEqual({ "ragi flour": 30 });
  });
  it("values grams through the recipe foods; a name with no food gives null", () => {
    expect(recipeNumbers({ rice: 100 }, recipeFoodValues())!.kcal).toBeGreaterThan(300);
    expect(recipeNumbers({ "no such food": 10 }, recipeFoodValues())).toBeNull();
  });
  it("every recipe food exists in the bundled tables, and the key's foods are all kept", () => {
    const ids = new Set(usdaFoods().map((f) => f.id)), codes = new Set(cofidFoods().map((f) => f.id));
    for (const f of Object.values(FOODS)) expect(f.cofid ? codes.has(f.cofid) : ids.has(f.fdc!)).toBe(true);
    for (const [name, f] of Object.entries(KEY_FOODS)) expect(FOODS[name]).toEqual(f);
  });
});

describe("catalog-recipes.json, the audit trail of the recipe-built catalog numbers", () => {
  it("is catalog dishes in the catalog's unit, 1-3 recipes each with a link, positive grams, every name a recipe food", () => {
    expect(Object.keys(RECIPES).length).toBeGreaterThan(300);
    for (const [dish, x] of Object.entries(RECIPES)) {
      expect(DISHES).toContain(dish);
      expect(x.measure).toBe(NUMBERS[dish].unit);
      expect(x.recipes.length).toBeGreaterThanOrEqual(1);
      expect(x.recipes.length).toBeLessThanOrEqual(3);
      expect(new Set(x.recipes.map((y) => y.url)).size).toBe(x.recipes.length);
      for (const y of x.recipes) {
        // A two-part dish (Chole bhature) joins its two recipes' links with " + ".
        for (const u of y.url.split(" + ")) expect(u).toMatch(/^https?:\/\/[^ ]+$/);
        for (const [name, g] of Object.entries(y.grams)) { expect(FOODS[name]).toBeDefined(); expect(g).toBeGreaterThan(0); }
      }
    }
  });
  it("each recipe dish's catalog numbers are its median grams summed; every other dish is the model's", () => {
    const values = recipeFoodValues();
    for (const dish of DISHES) {
      const n = NUMBERS[dish], x = RECIPES[dish];
      if (!x) { expect(n.source).toBe("model"); continue; }
      const grams = medianGrams(x.recipes);
      expect(n.source).toBe("recipes");
      expect(n.unit).toBe(x.measure);
      expect(n.per).toEqual(recipeNumbers(grams, values)!);
      expect(n.ingredients.map((g) => [g.name, g.grams])).toEqual(Object.entries(grams));
    }
    expect(catalogNumbers("Idli")!.source).toBe("recipes");
  });
});
