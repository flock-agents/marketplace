import { describe, expect, it } from "bun:test";
import { halves, measureWord, portionText, portionsToSave, stepPortion } from "./portions";

describe("portions on the dish panel", () => {
  it("steps in halves, from none up to 1, never below a half or past the most", () => {
    expect(stepPortion(null, 1)).toBe(1);
    expect(stepPortion(null, -1)).toBeNull();
    expect(stepPortion(1, 1)).toBe(1.5);
    expect(stepPortion(1, -1)).toBe(0.5);
    expect(stepPortion(0.5, -1)).toBe(0.5);
    expect(stepPortion(50, 1)).toBe(50);
    // A model's count that is not a half lands on one.
    expect(stepPortion(1.3, 1)).toBe(2);
  });

  it("says a count with its measure", () => {
    expect(halves(0.5)).toBe("½");
    expect(halves(2.5)).toBe("2½");
    expect(halves(3)).toBe("3");
    expect(portionText(1.5, "bowl")).toBe("1½ bowls");
    expect(portionText(1, "piece")).toBe("1 piece");
    expect(portionText(0.5, "cup")).toBe("½ cup");
    expect(portionText(2, "tbsp")).toBe("2 tbsp");
    expect(portionText(null, "bowl")).toBe("Not set yet");
    expect(portionText(2, null)).toBe("2");
    expect(measureWord(null, "piece")).toBe("piece");
  });

  it("sends only the counts changed, with the measure when there is one", () => {
    const read = [{ who: "a", name: "A", count: 2 }, { who: "b", name: "B", count: null }, { who: "c", name: "C", count: 1 }];
    expect(portionsToSave(read, { a: 2.5, b: null, c: 1 }, "piece", "Phulka")).toEqual([{ who: "a", dish: "Phulka", count: 2.5, unit: "piece" }]);
    expect(portionsToSave(read, { b: 1 }, null, "Dal")).toEqual([{ who: "b", dish: "Dal", count: 1 }]);
    expect(portionsToSave(read, {}, "bowl", "Dal")).toEqual([]);
  });
});
