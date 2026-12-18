import { describe, expect, it } from "bun:test";
import { changesLeft, chipWords, countText, ownLine, dishColour, dollops, measureWord, ownText, portionKey, portionMin, savedText, stepOf, stepPortion, withChanges } from "./portions";

const n = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 0, fat_g: 0, fibre_g: 0 });

describe("portion chips", () => {
  it("steps a piece by halves, a katori, big bowl, glass or cup by quarters, a spoon by wholes; from none up to 1; never below one step or past 50 (live run 7)", () => {
    expect([stepOf("piece"), stepOf(null), stepOf("katori"), stepOf("big bowl"), stepOf("glass"), stepOf("tbsp"), stepOf("tsp")]).toEqual([0.5, 0.5, 0.25, 0.25, 0.25, 1, 1]);
    expect([portionMin("piece"), portionMin(null), portionMin("katori"), portionMin("cup")]).toEqual([0.5, 0.5, 0.25, 0.25]);
    expect(stepPortion(2, 1, "piece")).toBe(2.5);
    expect(stepPortion(1, -1, "piece")).toBe(0.5);
    expect(stepPortion(0.5, -1, "piece")).toBe(0.5);
    // A ¾ katori one up is 1, one down ½ (it jumped ¾ → 1½).
    expect(stepPortion(0.75, 1, "katori")).toBe(1);
    expect(stepPortion(0.75, -1, "katori")).toBe(0.5);
    expect(stepPortion(1, 1, "katori")).toBe(1.25);
    expect(stepPortion(0.25, -1, "katori")).toBe(0.25);
    expect(stepPortion(null, 1, "katori")).toBe(1);
    expect(stepPortion(null, -1, "katori")).toBeNull();
    expect(stepPortion(50, 1, "piece")).toBe(50);
    // A model's count that is off the step lands on one.
    expect(stepPortion(1.3, 1, "katori")).toBe(1.5);
    expect(stepPortion(2.2, 1, "piece")).toBe(2.5);
  });

  it("says a chip as the mockup does: count, measure (none for pieces), dish", () => {
    expect(chipWords("Paneer bhurji", 1, "katori")).toEqual({ q: "1", label: "katori paneer bhurji" });
    expect(chipWords("Toast", 2, "piece")).toEqual({ q: "2", label: "toast" });
    expect(chipWords("Dal", 1.5, "katori")).toEqual({ q: "1½", label: "katoris dal" });
    expect(chipWords("Chutney", 1, "tbsp")).toEqual({ q: "1", label: "tbsp chutney" });
    expect(chipWords("Mystery", null, null)).toEqual({ q: "", label: "mystery" });
    expect([countText(0.5, "piece"), countText(2.5, "piece"), countText(3, "piece")]).toEqual(["½", "2½", "3"]);
    expect(measureWord(null, "piece")).toBe("piece");
  });

  it("a katori, big bowl, glass or cup shows its quarters, a spoon its wholes; a piece its halves (live run 7: ¾ katori read as ½)", () => {
    expect([0.25, 0.75, 1.25, 1.75, 2].map((c) => countText(c, "katori"))).toEqual(["¼", "¾", "1¼", "1¾", "2"]);
    expect([countText(1.75, "tbsp"), countText(1.5, "tsp")]).toEqual(["2", "1"]);
    expect(chipWords("Rice", 1.5, "big bowl")).toEqual({ q: "1½", label: "big bowls rice" });
    expect(chipWords("Milk", 2, "glass")).toEqual({ q: "2", label: "glasses milk" });
    expect(chipWords("Toor dal", 0.75, "katori")).toEqual({ q: "¾", label: "katori toor dal" });
    expect(chipWords("Toor dal", 1.75, "katori")).toEqual({ q: "1¾", label: "katoris toor dal" });
    expect(savedText("Ekta", "Gajar matar", 1, "katori")).toBe("Ekta’s gajar matar: 1 katori at every meal from now");
    expect(savedText("Ekta", "Gajar matar", 0.75, "katori")).toBe("Ekta’s gajar matar: ¾ katori at every meal from now");
    // A piece in halves, a count off the step to the nearest one.
    expect([countText(2.5, "piece"), countText(2.25, null), countText(1.8, "piece")]).toEqual(["2½", "2", "2"]);
  });

  it("the toast and the own-dish line", () => {
    expect(savedText("Ekta", "Phulka", 3, "piece")).toBe("Ekta’s phulka: 3 at every meal from now");
    expect(savedText("Anay", "Dal", 1.5, "katori")).toBe("Anay’s dal: 1½ katoris at every meal from now");
    expect(ownText([{ dish: "Vegetable pulao", instead: "Soup" }])).toBe("Own dish: vegetable pulao instead of the soup");
    expect(ownText([{ dish: "Khichdi", instead: null }])).toBe("Own dish: khichdi");
    expect(ownText([])).toBeNull();
  });
});

describe("portions changed ahead of the read", () => {
  const plate = { who: "ekta", date: "2026-12-16", meal: "Lunch", numbers: n(370, 14), unknown: ["Dal"],
    dishes: [{ dish: "Phulka", count: 2, unit: "piece" as const, numbers: n(140, 5) }, { dish: "Bhindi", count: 1, unit: "katori" as const, numbers: n(230, 9) },
      { dish: "Dal", count: null, unit: "katori" as const, numbers: null }] };
  const other = { ...plate, who: "viru" };

  it("scales a counted dish and its plate with the new count; a dish not counted only shows its count; other people are untouched", () => {
    const [mine, his] = withChanges([plate, other], { [portionKey("ekta", "phulka")]: 3, [portionKey("ekta", "Dal")]: 1 });
    expect(mine!.dishes![0]).toEqual({ dish: "Phulka", count: 3, unit: "piece", numbers: n(210, 7.5) });
    expect(mine!.numbers).toEqual(n(440, 16.5));
    expect(mine!.dishes![2]).toEqual({ dish: "Dal", count: 1, unit: "katori", numbers: null });
    expect(his).toBe(other);
    expect(withChanges([plate], {})[0]).toBe(plate);
  });

  it("drops a change once the read carries it, and keeps one it does not yet", () => {
    const changed = { [portionKey("ekta", "Phulka")]: 3, [portionKey("ekta", "Bhindi")]: 1 };
    expect(changesLeft([plate], changed)).toEqual({ [portionKey("ekta", "Phulka")]: 3 });
  });
});

describe("the week list's own-dish line", () => {
  it("names each person with a dish of their own at that meal, from their plates", () => {
    const p = (who: string, meal: string, own: { dish: string; instead: string | null }[]) => ({ who, date: "2026-12-16", meal, numbers: n(0, 0), unknown: [], own });
    const plates = [p("anay", "Dinner", [{ dish: "Vegetable pulao", instead: "Soup" }]), p("ekta", "Dinner", []), p("viru", "Lunch", [{ dish: "Khichdi", instead: null }])];
    const name = (who: string) => who[0]!.toUpperCase() + who.slice(1);
    expect(ownLine(plates, "2026-12-16", "dinner", name)).toBe("Anay: vegetable pulao");
    expect(ownLine(plates, "2026-12-17", "Dinner", name)).toBeNull();
    expect(ownLine(plates, "2026-12-16", "Breakfast", name)).toBeNull();
  });
});

describe("the plate drawing", () => {
  it("one dollop a dish (four at most) in the dish's colour, sized by its kcal; a box has its own spots", () => {
    const ds = dollops([{ dish: "Phulka", numbers: n(140, 5) }, { dish: "Dal", numbers: null }], false);
    expect(ds.map((d) => [d.x, d.y])).toEqual([[36, 48], [60, 48]]);
    expect(ds[1]!.r).toBe(7);
    expect(ds[0]!.r).toBeCloseTo(5 + Math.sqrt(140) * 0.62, 1);
    expect(ds[0]!.colour).toBe(dishColour("phulka "));
    expect(dollops([{ dish: "A", numbers: n(9000, 0) }], true)[0]).toMatchObject({ x: 48, y: 48, r: 13 });
    expect(dollops(Array.from({ length: 6 }, (_, i) => ({ dish: `D${i}`, numbers: null })), false)).toHaveLength(4);
    expect(dollops([], false)).toEqual([]);
  });
});
