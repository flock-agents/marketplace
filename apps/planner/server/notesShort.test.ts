// Notes short, in plain words, never the family's sentence (D1), and a food word as it is spelt (D2). Both families' words.
import { describe, expect, it } from "bun:test";
import { compactNote, mealAside, speltRight, standingLines } from "./notes";
import type { Rule } from "./slotStore";

const note = (who: string | null, quote: string, more: Partial<Rule> = {}): Rule => ({ id: quote, hard: false, what: "note", who, quote, slots: null, days: null, items: null,
  to: null, frequency: null, per_meal: null, fasting_food: null, targets: null, gives: null, when_present: null, ...more } as Rule);

describe("a note in a few words (D1)", () => {
  it("the owner's: \"take less of the sabzi and more dal or paneer\", \"she gets more ghee or butter in her portion\"", () => {
    expect(compactNote("take less of the sabzi and more dal or paneer")).toBe("less sabzi, more dal or paneer");
    expect(compactNote("she gets more ghee or butter in her portion")).toBe("more ghee or butter");
    expect(compactNote("a little extra ghee on her chapati")).toBe("a little extra ghee on her chapati");
  });
  it("Shiva's: \"millets are good for him\" is some millets", () => {
    expect(compactNote("millets are good for him")).toBe("some millets");
  });
  it("All week says each person's needs short, never their sentence", () => {
    const lines = standingLines([note("Yogesh", "take less of the sabzi and more dal or paneer"), note("Evani", "she gets more ghee or butter in her portion"),
      note("Appa", "millets are good for him"), note("Appa", "Appa: less salt")], ["Yogesh", "Evani", "Appa"]);
    expect(lines).toEqual(["Yogesh: less sabzi, more dal or paneer", "Evani: more ghee or butter", "Appa: some millets, less salt"]);
  });
});

describe("a food word as the catalog spells it (D2)", () => {
  it("\"two phukkas\" is two phulkas; a word that is no food stays", () => {
    expect(speltRight("two phukkas")).toBe("two phulkas");
    expect(speltRight("light dinner")).toBe("light dinner");
    expect(mealAside([note("Appa", "he has like two phukkas at night", { slots: ["Dinner"] })], (w) => w)).toBe("Appa: two phulkas");
  });
});
