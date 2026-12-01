import { describe, expect, it } from "bun:test";
import { applyChanges, changesAnything, freshId } from "./edits";
import { emptyHousehold } from "./householdStore";

const TODAY = "2026-12-01";

describe("applyChanges", () => {
  it("adds a node with an id from its name, stamps the day on its words, and keeps hard rules hard", () => {
    const h = applyChanges(emptyHousehold(), {
      tree: { upsert: [{ kind: "group", name: "Parents", about: ["vegetarian"], presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh" }] }] },
      requirements: { upsert: [{ text: "no eggs while parents stay", hard: true, from: "2026-12-11", to: "2026-12-20", said: { quote: "no egg stuff", by: "Yogesh" } }] },
    }, TODAY);
    const parents = h.tree.find((n) => n.name === "Parents")!;
    expect(parents).toMatchObject({ id: "parents", parent: "household", presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh", on: TODAY }] });
    expect(h.requirements[0]).toMatchObject({ hard: true, from: "2026-12-11", to: "2026-12-20", who: [], meals: [] });
  });

  it("changes a node by id, keeping what was not given, and adds its new words to the old", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "appa", kind: "person", name: "Appa", about: ["diabetic"], said: [{ quote: "a" }] }] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "appa", about: ["diabetic", "fasts Thursdays"], said: [{ quote: "b" }] }] } }, TODAY);
    const appa = two.tree.find((n) => n.id === "appa")!;
    expect(appa).toMatchObject({ kind: "person", name: "Appa", about: ["diabetic", "fasts Thursdays"] });
    expect(appa.said.map((s) => s.quote)).toEqual(["a", "b"]);
  });

  it("removes nodes and requirements by id, never the household", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ name: "Tera", kind: "person" }] }, requirements: { upsert: [{ text: "less oil" }] } }, TODAY);
    const two = applyChanges(one, { tree: { remove: ["tera", "household"] }, requirements: { remove: [one.requirements[0].id] } }, TODAY);
    expect(two.tree.map((n) => n.id)).toEqual(["household"]);
    expect(two.requirements).toEqual([]);
  });

  it("a routine list given replaces that list only", () => {
    const one = applyChanges(emptyHousehold(), { routine: { meals: [{ name: "Breakfast" }], cooks: [{ cook: "Lakshmi", days: "Mon to Sat", meals: ["Lunch"] }] } }, TODAY);
    const two = applyChanges(one, { routine: { meals: [{ name: "Breakfast", usual: "idli" }, { name: "Lunch" }] } }, TODAY);
    expect(two.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch"]);
    expect(two.routine.cooks).toHaveLength(1);
  });

  it("weights move only as given", () => {
    const h = applyChanges(emptyHousehold(), { weights: { effort: 0.4 } }, TODAY);
    expect(h.weights.effort).toBe(0.4);
    expect(h.weights.plates).toBe(emptyHousehold().weights.plates);
  });
});

describe("helpers", () => {
  it("freshId never repeats an id", () => expect(freshId("Parents", new Set(["parents", "parents-2"]))).toBe("parents-3"));
  it("changesAnything", () => {
    expect(changesAnything({})).toBe(false);
    expect(changesAnything({ requirements: { upsert: [{ text: "x" }] } })).toBe(true);
  });
});
