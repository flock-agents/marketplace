import { describe, expect, it } from "bun:test";
import { applyChanges, changesAnything, freshId } from "./edits";
import { emptyHousehold } from "./householdStore";

const TODAY = "2026-12-01";

describe("applyChanges", () => {
  it("adds a node with the model's id, stamps the day on its words, and puts its needs on it, hard kept hard", () => {
    const h = applyChanges(emptyHousehold(), {
      tree: { upsert: [{ id: "parents", kind: "group", name: "Parents", presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh" }] }] },
      needs: { upsert: [{ node: "parents", text: "no egg dishes for anyone while they are here", everyone: true, hard: true, from: "2026-12-11", to: "2026-12-20", said: { quote: "no egg stuff", by: "Yogesh" } }] },
    }, TODAY);
    const parents = h.tree.find((n) => n.name === "Parents")!;
    expect(parents).toMatchObject({ id: "parents", parent: "household", presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh", on: TODAY }] });
    expect(parents.needs[0]).toMatchObject({ hard: true, everyone: true, from: "2026-12-11", to: "2026-12-20", meals: [] });
    expect(h.tree.find((n) => n.id === "household")!.needs).toEqual([]);
  });

  it("a need for a node the tree lacks makes that node, never widens to the household", () => {
    const h = applyChanges(emptyHousehold(), { needs: { upsert: [{ node: "Appa", text: "diabetic: less rice", hard: true }] } }, TODAY);
    expect(h.tree.find((n) => n.name === "Appa")!.needs.map((x) => x.text)).toEqual(["diabetic: less rice"]);
    expect(h.tree.find((n) => n.id === "household")!.needs).toEqual([]);
  });

  it("changes a node by id, keeping what was not given, and adds its new words to the old", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "appa", kind: "person", name: "Appa", about: ["diabetic"], said: [{ quote: "a" }] }] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "appa", about: ["diabetic", "fasts Thursdays"], said: [{ quote: "b" }] }] } }, TODAY);
    const appa = two.tree.find((n) => n.id === "appa")!;
    expect(appa).toMatchObject({ kind: "person", name: "Appa", about: ["diabetic", "fasts Thursdays"] });
    expect(appa.said.map((s) => s.quote)).toEqual(["a", "b"]);
  });

  it("removes nodes and needs by id, never the household", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ name: "Tera", kind: "person" }] }, needs: { upsert: [{ node: "household", text: "less oil" }] } }, TODAY);
    const two = applyChanges(one, { tree: { remove: ["tera", "household"] }, needs: { remove: ["less-oil"] } }, TODAY);
    expect(two.tree.map((n) => n.id)).toEqual(["household"]);
    expect(two.tree[0].needs).toEqual([]);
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
    expect(changesAnything({ needs: { upsert: [{ node: "household", text: "x" }] } })).toBe(true);
  });
});
