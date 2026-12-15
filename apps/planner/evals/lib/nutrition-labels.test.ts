import { describe, expect, it } from "bun:test";
import { MEASURES, NUTRIENTS, PORTION_KINDS } from "../../server/core/nutrition";
import { NUMBERS_LABELS } from "./nutrition-labels";

describe("numbers labels", () => {
  it("holds the 15 dishes the eval names, once each", () => {
    expect(NUMBERS_LABELS.map((l) => l.dish)).toEqual(["Phulka", "Plain rice", "Toor dal", "Moong dal", "Rajma", "Chole", "Paneer bhurji",
      "Aloo gobi", "Bhindi sabzi", "Poha", "Upma", "Idli", "Plain dosa", "Curd", "Boiled egg"]);
  });
  it("every row has the 5 numbers, a known kind and measure, its serving and a source", () => {
    for (const l of NUMBERS_LABELS) {
      expect(Object.keys(l.per).sort()).toEqual([...NUTRIENTS].sort());
      for (const k of NUTRIENTS) { expect(Number.isFinite(l.per[k])).toBe(true); expect(l.per[k]).toBeGreaterThanOrEqual(0); }
      expect(PORTION_KINDS).toContain(l.kind);
      expect(MEASURES).toContain(l.unit);
      expect(l.serving.length).toBeGreaterThan(0);
      expect(l.source.length).toBeGreaterThan(0);
    }
  });
  it("a row's energy is about what its macros give (4/4/9 kcal per g), so a typo shows", () => {
    for (const l of NUMBERS_LABELS) {
      const fromMacros = 4 * l.per.protein_g + 4 * l.per.carbs_g + 9 * l.per.fat_g;
      expect(Math.abs(fromMacros - l.per.kcal) / l.per.kcal).toBeLessThan(0.25);
    }
  });
  it("a row not read at a source says how its numbers were made", () => {
    for (const l of NUMBERS_LABELS.filter((x) => !x.verified)) expect(l.note?.length ?? 0).toBeGreaterThan(0);
  });
});
