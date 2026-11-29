// Which meal a rule is about, from the family's own sentence (Shiva's family, 29 Nov): A2 and A3.
import { describe, expect, it } from "bun:test";
import { mealOfQuote, notForMeal, scopedToMeal } from "./ruleScope";

const avoid = (items: string[], quote: string, who: string | null = null) => ({ what: "avoid" as const, who, items, slots: null, quote });

describe("a dish said to be another meal's is its kind kept off that meal (A2)", () => {
  it("\"lemon rice is more of a quick lunch, not dinner\": flavoured rice off dinner, never lemon rice off every meal", () => {
    expect(notForMeal("lemon rice is more of a leftover thing or quick lunch, not dinner")).toBe("Dinner");
    expect(notForMeal("that's more of a lunch dish, not dinner really")).toBe("Dinner");
    expect(scopedToMeal(avoid(["lemon_rice"], "lemon rice is more of a leftover thing or quick lunch, not dinner"))).toMatchObject({ items: ["flavoured rice"], slots: ["Dinner"] });
    expect(scopedToMeal(avoid(["capsicum_rice"], "that's more of a lunch thing, not dinner"))).toMatchObject({ items: ["flavoured rice"], slots: ["Dinner"] });
  });
  it("a plain dislike names no meal and keeps its reach", () => {
    expect(notForMeal("we don't like mushrooms")).toBeNull();
    expect(scopedToMeal(avoid(["mushroom"], "no mushrooms please"))).toMatchObject({ items: ["mushroom"], slots: null });
  });
});

describe("a person's rule keeps the meal their sentence says (A3)", () => {
  const S = "at lunch he has less rice, like maybe half what we have, and then sabji and sambar the same. at dinner he has two phulkas, no rice at all, so like dal or a dry sabji with the phulkas. and no sugar anywhere obviously, less salt too";
  it("Appa's \"no rice\" is his dinner's (at lunch he has half rice); \"no sugar anywhere\" is every meal's", () => {
    expect(mealOfQuote("no rice", S)).toBe("Dinner");
    expect(scopedToMeal(avoid(["rice"], "no rice", "Appa"), S)).toMatchObject({ slots: ["Dinner"] });
    expect(scopedToMeal(avoid(["sugar"], "no sugar anywhere obviously", "Appa"), S)).toMatchObject({ slots: null });
  });
  it("a house rule, or one with its meals said, is never narrowed by a sentence", () => {
    expect(scopedToMeal(avoid(["rice"], "no rice"), S)).toMatchObject({ slots: null });
    expect(scopedToMeal({ ...avoid(["rice"], "no rice", "Appa"), slots: ["Lunch"] }, S)).toMatchObject({ slots: ["Lunch"] });
  });
});

describe("a visitor's food kept off the whole table while they are there (C2)", async () => {
  const { whileHere } = await import("./ruleScope");
  const S = "My parents come and stay sometimes, they don't eat eggs and they don't know we eat eggs, so no eggs when they are here.";
  it("the owner's parents: no eggs anywhere while they stay, never a \"Bread omelette (not for Parents)\"", () => {
    expect(whileHere({ what: "avoid", who: "Parents", items: ["egg"], quote: "they don't eat eggs", hard: true }, S)).toMatchObject({ who: null, when_present: ["Parents"], items: ["egg"], hard: true });
  });
  it("a person's own avoid with no word of the table is theirs alone", () => {
    expect(whileHere({ what: "avoid", who: "Appa", items: ["sugar"], quote: "no sugar", hard: true }, "and no sugar anywhere obviously, less salt too")).toBeNull();
  });
});

describe("a how often said once is never asked again (C4)", async () => {
  const { weeklyCountIn } = await import("./setup");
  it("\"millets, hmm, maybe like twice a week?\" is twice a week for the millets note; no count said: none", () => {
    const S = ["at lunch he has less rice", "millets, hmm, maybe like twice a week?", "ragi dosa for breakfast sometimes, or oats, he likes that"];
    expect(weeklyCountIn(S, ["millets"])).toBe("2/week");
    expect(weeklyCountIn(S, ["oats"])).toBeNull();
  });
});
