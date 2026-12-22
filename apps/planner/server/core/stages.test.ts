// Portion stages by age and sex (owner, 16 Dec): a person's share of the dish's MAN portion by their life stage, rounded to the
// nearest ½ piece or ¼ of a volume measure, never 0 for someone who eats it; an infant is not planned (shown, not counted).
import { describe, expect, it } from "bun:test";
import { lifeStage, roundPortion, STAGE_SHARE, stagePortion } from "./stages";

describe("the share of the man's portion by stage (the owner's table)", () => {
  it("man 1, woman ¾, teen girl ¾, teen boy 1, a teen of unknown sex ⅞, elder ⅔, child ½, toddler ⅓", () => {
    expect(STAGE_SHARE).toEqual({ man: 1, woman: 0.75, "teen girl": 0.75, "teen boy": 1, teen: 0.875, adult: 0.875, elder: 2 / 3, child: 0.5, toddler: 1 / 3 });
  });
});

describe("rounding", () => {
  it("pieces to the nearest ½, a tie down (the low end: a woman's besan chilla is 2, not 2½)", () => {
    expect(roundPortion(2.25, "piece")).toBe(2);
    expect(roundPortion(2.3, "piece")).toBe(2.5);
    expect(roundPortion(1.33, "piece")).toBe(1.5);
    expect(roundPortion(2.625, "piece")).toBe(2.5);
  });
  it("a katori or cup to the nearest ¼, a tbsp to the nearest 1", () => {
    expect(roundPortion(2 / 3, "katori")).toBe(0.75);
    expect(roundPortion(1 / 3, "katori")).toBe(0.25);
    expect(roundPortion(1.5, "cup")).toBe(1.5);
    expect(roundPortion(1.1, "tbsp")).toBe(1);
  });
  it("never 0 for someone who eats the dish: the smallest step", () => {
    expect(roundPortion(0.1, "piece")).toBe(0.5);
    expect(roundPortion(0.05, "katori")).toBe(0.25);
  });
});

describe("a stage's portion from the dish's man portion", () => {
  it("besan chilla (man 3): woman 2, teen boy 3, teen girl 2, a teen ⅞ 2½, elder 2, child 1½, toddler 1", () => {
    const at = (s: Parameters<typeof stagePortion>[2]) => stagePortion(3, "piece", s);
    expect([at("man"), at("woman"), at("teen boy"), at("teen girl"), at("teen"), at("elder"), at("child"), at("toddler")]).toEqual([3, 2, 3, 2, 2.5, 2, 1.5, 1]);
  });
  it("a katori of dal (man 1): woman ¾, elder ¾, child ½, toddler ¼", () => {
    expect((["woman", "elder", "child", "toddler"] as const).map((s) => stagePortion(1, "katori", s))).toEqual([0.75, 0.75, 0.5, 0.25]);
  });
  it("roti (man 4): woman 3, child 2, toddler 1½", () => {
    expect((["woman", "child", "toddler"] as const).map((s) => stagePortion(4, "piece", s))).toEqual([3, 2, 1.5]);
  });
  it("in the person's own unit, rounded in that unit; a piece and a volume do not convert", () => {
    // An elder's ⅔ of a 150 ml katori is 100 ml: ½ cup (never the katori's ¾ rounded first, then converted).
    expect(stagePortion(1, "katori", "elder", "cup")).toBe(0.5);
    expect(stagePortion(1, "katori", "child", "piece")).toBeNull();
  });
  it("an infant has no portion: not planned", () => {
    expect(stagePortion(3, "piece", "infant")).toBeNull();
  });
});

describe("a person's stage from their age and sex", () => {
  it("by age: under 1 infant, 1-3 toddler, 4-12 child, 13-17 teen by sex, 18-60 man or woman, over 60 elder", () => {
    expect(lifeStage({ age: 0.5 })).toBe("infant");
    expect(lifeStage({ age: 0 })).toBe("infant");
    expect(lifeStage({ age: 1 })).toBe("toddler");
    expect(lifeStage({ age: 3, sex: "woman" })).toBe("toddler");
    expect(lifeStage({ age: 4, sex: "man" })).toBe("child");
    expect(lifeStage({ age: 12 })).toBe("child");
    expect(lifeStage({ age: 13, sex: "woman" })).toBe("teen girl");
    expect(lifeStage({ age: 17, sex: "man" })).toBe("teen boy");
    expect(lifeStage({ age: 18, sex: "man" })).toBe("man");
    expect(lifeStage({ age: 60, sex: "woman" })).toBe("woman");
    expect(lifeStage({ age: 61, sex: "woman" })).toBe("elder");
  });
  it("a teen of unknown sex is a teen (the girl/boy midpoint); an adult by age of unknown sex is an adult (the same midpoint)", () => {
    expect(lifeStage({ age: 15 })).toBe("teen");
    expect(lifeStage({ age: 35 })).toBe("adult");
  });
  it("no age: clearly an adult goes by sex alone; a child by Flock's group; else unknown (the model judges)", () => {
    expect(lifeStage({ sex: "woman", adult: true })).toBe("woman");
    expect(lifeStage({ sex: "man", adult: true })).toBe("man");
    expect(lifeStage({ adult: true })).toBe("adult");
    expect(lifeStage({ child: true })).toBe("child");
    expect(lifeStage({ sex: "man" })).toBeNull();
    expect(lifeStage({})).toBeNull();
  });
  it("no age: of the grandparents' generation (the model read them so: a grandparent, a parent-in-law) is an elder (owner, 17 Dec)", () => {
    expect(lifeStage({ sex: "man", adult: true, elder: true })).toBe("elder");
    expect(lifeStage({ elder: true })).toBe("elder");
    // An age said comes first.
    expect(lifeStage({ age: 45, sex: "woman", elder: true })).toBe("woman");
  });
});

// Portions leftover B (live run 7: Viru adult → man): when a person's stage changes, their model rows sized for another stage are
// sized again: a catalog dish's from the catalog at the new stage, with no call; any other (and a revise's one-meal row) cleared, for
// the numbers read to size again. Family rows are never touched.
describe("restaged", () => {
  const { restaged } = require("./stages") as typeof import("./stages");
  const { catalogNumbers } = require("./catalog") as typeof import("./catalog");
  const person = (extra: object) => ({ id: "self", kind: "person", name: "Viru", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra }) as never;
  const rows = [{ dish: "Idli", count: 3.5, unit: "piece", by: "model", stage: "adult" }, { dish: "Mushroom soup", count: 1, unit: "katori", by: "model", stage: "adult" },
    { dish: "Rajma", meal: "Lunch", date: "2026-12-18", count: 1.5, unit: "katori", by: "model", stage: "adult" }, { dish: "Roti", meal: "Dinner", count: 1, by: "family" },
    { dish: "Toor dal", count: 1, unit: "katori", by: "model", stage: "man" }];
  it("sizes a catalog dish again at the new stage, clears the rest of the other stage's model rows, keeps family rows", () => {
    const before = [person({ adult: true, portions: rows })], after = [person({ adult: true, sex: "man", portions: rows })];
    const out = restaged(before, after) as any[];
    const idli = catalogNumbers("Idli")!;
    expect(out[0].portions).toEqual([{ dish: "Idli", count: idli.man, unit: "piece", by: "model", stage: "man" }, { dish: "Roti", meal: "Dinner", count: 1, by: "family" },
      { dish: "Toor dal", count: 1, unit: "katori", by: "model", stage: "man" }]);
  });
  it("no stage change (or no stage known now): the same tree", () => {
    const same = [person({ adult: true, sex: "man", portions: rows })];
    expect(restaged(same, same)).toBe(same);
    const unknown = [person({ portions: rows })];
    expect(restaged([person({ adult: true, portions: rows })], unknown)).toBe(unknown);
  });
  it("someone whose appetite the family described: every other stage's model row cleared (the numbers read judges them)", () => {
    const out = restaged([person({ adult: true, portions: rows })], [person({ adult: true, sex: "man", appetite: "eats a lot", portions: rows })]) as any[];
    expect(out[0].portions.map((r: any) => r.dish)).toEqual(["Roti", "Toor dal"]);
  });
});
