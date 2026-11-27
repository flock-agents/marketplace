// A dish's main foods (mainFoods.ts): its catalog item's main ingredients, never what a bread or rice is made of.
import { describe, expect, it } from "bun:test";
import { mainFoods } from "./mainFoods";

describe("main foods", () => {
  it("aloo paratha and aloo methi share potato; the atta of a paratha and a phulka is no repeat; an unknown dish has none", () => {
    expect(mainFoods("Aloo paratha")).toContain("potato");
    expect(mainFoods("Aloo methi")).toContain("potato");
    expect(mainFoods("Aloo paratha")).not.toContain("atta");
    expect(mainFoods("Phulka")).toEqual([]);
    expect(mainFoods("Nani's special")).toEqual([]);
    expect(mainFoods("Our aloo", "Jeera aloo")).toContain("potato");
  });
});
