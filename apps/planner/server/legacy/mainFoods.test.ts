// A dish's main foods (mainFoods.ts): its catalog item's main ingredients, never what a bread or rice is made of; the protein
// foods a week keeps to a few days, unless the family's own words have them more often.
import { describe, expect, it } from "bun:test";
import type { MealTemplate } from "./kinds";
import { cappedFoods, FOOD_WEEK_DAYS, kindFoods, mainFoods, templateFoods, weekFoods, weekFull } from "./mainFoods";

describe("main foods", () => {
  it("aloo paratha and aloo methi share potato; the atta of a paratha and a phulka is no repeat; an unknown dish has none", () => {
    expect(mainFoods("Aloo paratha")).toContain("potato");
    expect(mainFoods("Aloo methi")).toContain("potato");
    expect(mainFoods("Aloo paratha")).not.toContain("atta");
    expect(mainFoods("Phulka")).toEqual([]);
    expect(mainFoods("Nani's special")).toEqual([]);
    expect(mainFoods("Our aloo", "Jeera aloo")).toContain("potato");
  });
  it("a dish the catalog does not know is its kind's food: the family's Omelet of Egg is egg; a sabzi or dal kind has no one food", () => {
    expect(mainFoods("Omelet", null, { kind: "Egg", sub: "Eggs" })).toEqual(["egg"]);
    expect(kindFoods("Gravy", "Paneer")).toEqual(["paneer"]);
    expect(kindFoods("Sabzi")).toEqual([]);
    expect(kindFoods("Dal", "Dal")).toEqual([]);
    expect(kindFoods("Curd")).toEqual([]);
  });
});

describe("a protein food a few days a week (owner, 28 Nov: \"eggs a few times a week unless they said daily; paneer 2-3 times\")", () => {
  const T = (parts: MealTemplate["parts"], share: MealTemplate["share"] = null): MealTemplate => ({ parts, share });
  const paneerPlate = [{ kind: "Roti" }, { kind: "Sabzi" }, { kind: "Gravy", sub: "Paneer" }];
  it("a plate's foods: its named dish's, else its kind's", () => {
    expect(templateFoods(T([{ kind: "Egg", sub: "Eggs", dish: "Boiled eggs" }]))).toEqual(["egg"]);
    expect(templateFoods(T(paneerPlate))).toEqual(["paneer"]);
    expect(templateFoods(T([{ kind: "Roti" }, { kind: "Sabzi" }]))).toEqual([]);
  });
  it("the week keeps egg, paneer and meat to a few days, never dal or curd", () => {
    for (const f of ["egg", "paneer", "chicken"]) expect(weekFoods().has(f)).toBe(true);
    for (const f of ["toor dal", "curd", "potato", "tomato"]) expect(weekFoods().has(f)).toBe(false);
  });
  it("a food the family has more often by their own words is not kept to a few days; sometimes or no count is", () => {
    expect(cappedFoods([T(paneerPlate, "usually")]).has("paneer")).toBe(false);
    expect(cappedFoods([T(paneerPlate, "4/week")]).has("paneer")).toBe(false);
    expect(cappedFoods([T(paneerPlate, "sometimes"), T([{ kind: "Egg", sub: "Eggs" }])])).toEqual(new Set(weekFoods()));
  });
  it("a food's week is full on a date when some 7 days in a row with it already have it on FOOD_WEEK_DAYS other days", () => {
    expect(FOOD_WEEK_DAYS).toBe(3);
    expect(weekFull(new Set(["2026-11-30", "2026-12-02", "2026-12-04"]), "2026-12-06")).toBe(true);
    expect(weekFull(new Set(["2026-11-30", "2026-12-02", "2026-12-04"]), "2026-12-07")).toBe(false);
    expect(weekFull(new Set(["2026-12-03", "2026-12-05", "2026-12-07"]), "2026-12-01")).toBe(true);
    expect(weekFull(new Set(["2026-11-30", "2026-12-01", "2026-12-02"]), "2026-12-01")).toBe(false);
  });
});
