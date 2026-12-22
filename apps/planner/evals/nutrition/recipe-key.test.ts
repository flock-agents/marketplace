// The recipe answer key's integrity and its scorer. Run outside bunfig's evals/** ignore:
//   bun --config=<an empty bunfig.toml> test ./evals/nutrition/recipe-key.test.ts
import { describe, expect, test } from "bun:test";
import { cofidFoods, usdaFoods } from "../../server/core/ingredients";
import { DISHES } from "./dishes";
import { FOODS, medianGrams, RECIPE_KEY } from "./recipes";
import { KEY_BAR, keyNumbers, keySummary, kindBias, kindOf, meanKeyLine, meanKeyShares, meetsKeyBar, meetsKeyBarMean, scoreAgainstKey } from "./score-key";

describe("recipe key", () => {
  test("one entry per eval dish, in the dish's measure, from 2-3 recipes with a site, a link and a yield note", () => {
    expect(RECIPE_KEY.map((k) => k.dish).sort()).toEqual(DISHES.map((r) => r.dish).sort());
    for (const k of RECIPE_KEY) {
      expect(k.measure).toBe(DISHES.find((r) => r.dish === k.dish)!.unit);
      expect(k.recipes.length).toBeGreaterThanOrEqual(2);
      expect(k.recipes.length).toBeLessThanOrEqual(3);
      expect(new Set(k.recipes.map((x) => x.url)).size).toBe(k.recipes.length);
      for (const x of k.recipes) {
        expect(x.url).toMatch(/^https:\/\/[^ ]+$/);
        expect(x.site.length).toBeGreaterThan(2);
        expect(x.yield.length).toBeGreaterThan(10);
        for (const g of Object.values(x.grams)) expect(g).toBeGreaterThan(0);
      }
    }
  });
  test("the median is medianGrams of the recipes, and every name has a USDA or CoFID food that exists", () => {
    const ids = new Set(usdaFoods().map((f) => f.id)), codes = new Set(cofidFoods().map((f) => f.id));
    for (const k of RECIPE_KEY) {
      expect(k.median).toEqual(medianGrams(k.recipes));
      for (const x of [k.median, ...k.recipes.map((r) => r.grams)]) for (const name of Object.keys(x)) expect(FOODS[name]).toBeDefined();
    }
    for (const f of Object.values(FOODS)) expect(f.cofid ? codes.has(f.cofid) : ids.has(f.fdc!)).toBe(true);
  });
  test("medianGrams sums stand-ins before the median and names the role by its most used member", () => {
    const r = (grams: Record<string, number>) => ({ site: "s", url: "https://x", yield: "y", grams });
    expect(medianGrams([r({ ghee: 10, rice: 40 }), r({ "vegetable oil": 6, rice: 50 }), r({ "vegetable oil": 4, ghee: 4, rice: 30 })])).toEqual({ ghee: 8, rice: 40 });
    expect(medianGrams([r({ onion: 10 }), r({ garlic: 5 }), r({ onion: 20 })])).toEqual({ onion: 10 });
  });
  test("key numbers come from the USDA values: a large boiled egg, a katori of plain curd", () => {
    const egg = keyNumbers(RECIPE_KEY.find((k) => k.dish === "Boiled egg")!.median);
    expect(Math.round(egg.kcal)).toBe(72);
    expect(egg.protein_g).toBeCloseTo(6.3, 1);
    expect(Math.round(keyNumbers({ milk: 150 }).kcal)).toBe(90);
  });
});

describe("scoring against the key", () => {
  test("a total within ±25% passes, beyond fails; a cup answer converts to the key's big bowl; a piece against a big bowl is no answer", () => {
    const k = keyNumbers(RECIPE_KEY.find((x) => x.dish === "Steamed rice")!.median);
    const at = (f: number, unit: "big bowl" | "cup" | "piece" = "big bowl") => scoreAgainstKey("Steamed rice", unit, { kcal: k.kcal * f, protein_g: k.protein_g * f })!;
    expect(at(1.24).kcalOk).toBe(true);
    expect(at(0.76).proteinOk).toBe(true);
    expect(at(1.26).kcalOk).toBe(false);
    expect(at(200 / 300, "cup").kcalPct).toBe(0);
    expect(at(1, "piece").got).toBeNull();
    expect(scoreAgainstKey("Not a key dish", "katori", { kcal: 1, protein_g: 1 })).toBeNull();
  });
  test("model names fall in the right kind", () => {
    const want: Record<string, string> = { oil: "fat", "mustard oil": "fat", ghee: "fat", "clarified butter": "fat", butter: "fat", "peanut butter": "other",
      "coconut oil": "fat", "grated coconut": "other", "coconut milk": "other", "pigeon peas": "pulse", "black gram": "pulse", "chickpea flour": "pulse", "gram flour": "pulse",
      "dried yellow peas": "pulse", "kidney beans": "pulse", "green beans": "veg", "green peas": "veg", "flattened rice": "grain", rice: "grain", "wheat flour": "grain",
      "tapioca pearls": "grain", yogurt: "dairy", "heavy cream": "dairy", paneer: "dairy", "goat meat": "meat", "chicken thigh": "meat", "rohu fish": "meat", eggs: "meat",
      onion: "veg", tomatoes: "veg", vegetables: "veg", "bitter melon": "other", "fenugreek leaves": "veg", tamarind: "other", jaggery: "other", peanuts: "other" };
    for (const [name, kind] of Object.entries(want)) expect([name, kindOf(name)]).toEqual([name, kind]);
  });
  test("the bar: kcal and protein shares each at KEY_BAR; a dish not answered counts in the share as off the key; nothing scored fails", () => {
    expect(KEY_BAR).toEqual({ kcal: 0.65, protein: 0.55 });
    const at = (kcal: number, protein: number, n = 45) => meetsKeyBar({ n, kcal, protein });
    expect(at(30, 25)).toBe(true);   // 67% / 56%
    expect(at(29, 45)).toBe(false);  // 64% kcal
    expect(at(45, 24)).toBe(false);  // 53% protein
    expect(at(0, 0, 0)).toBe(false);
    const k = keyNumbers(RECIPE_KEY.find((x) => x.dish === "Idli")!.median);
    const sum = keySummary([scoreAgainstKey("Idli", "piece", { kcal: k.kcal, protein_g: k.protein_g }), scoreAgainstKey("Rasam", null, null), scoreAgainstKey("Not a key dish", "katori", { kcal: 1, protein_g: 1 })]);
    expect(sum).toEqual({ n: 2, kcal: 1, protein: 1, both: 1 });
  });
  test("the bar is on the mean of the runs: one run a dish under the protein bar still passes when the mean meets it", () => {
    const run = (kcal: number, protein: number, n = 45) => ({ n, kcal, protein });
    // protein 24/45 (53%) in one run, 26 and 25 in the others: mean 25/45 = 56% ≥ 55%; every-run would have failed.
    const spread = [run(31, 26), run(30, 24), run(32, 25)];
    expect(meetsKeyBar(spread[1])).toBe(false);
    expect(meetsKeyBarMean(spread)).toBe(true);
    expect(meanKeyShares(spread)!.protein).toBeCloseTo(25 / 45, 6);
    expect(meanKeyLine(spread)).toBe("mean of 3 run(s): kcal 69%, protein 56%");
    // The mean below either bar fails, however one run did.
    expect(meetsKeyBarMean([run(45, 45), run(20, 20), run(20, 20)])).toBe(false);  // kcal 63%, protein 63%
    expect(meetsKeyBarMean([run(30, 30), run(30, 22), run(30, 22)])).toBe(false);  // kcal 67%, protein 74/135 = 54.8%
    // Shares are per run, so runs with different counts weigh the same; a run with nothing scored counts as 0; no runs fails.
    expect(meanKeyShares([run(2, 2, 2), run(0, 0, 4)])).toEqual({ runs: 2, kcal: 0.5, protein: 0.5 });
    expect(meetsKeyBarMean([run(3, 3, 3), run(0, 0, 0)])).toBe(false);
    expect(meetsKeyBarMean([])).toBe(false);
    expect(meanKeyLine([])).toBe("no run scored");
  });
  test("kind bias: model grams over key grams, only where the key carries the kind", () => {
    const s = scoreAgainstKey("Dal tadka", "katori", { kcal: 100, protein_g: 5 }, [{ name: "pigeon peas", grams: 44 }, { name: "oil", grams: 2 }])!;
    const b = kindBias([s]);
    expect(b.pulse.median).toBeCloseTo(44 / s.kinds.key.pulse, 2);
    expect(b.veg.median).toBe(0);
    expect(b.grain.n).toBe(0);
  });
});
