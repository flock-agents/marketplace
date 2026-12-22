import { expect, test } from "bun:test";
import { matches, sayFill, sayShape, targetOf, validFill, validShape, validTarget } from "./shapes";

test("targetOf resolves group, kind, else dish", () => {
  expect(targetOf("egg")).toEqual({ group: "egg" });
  expect(targetOf("dosa")).toEqual({ kind: "Dosa" });
  expect(targetOf("mixture")).toEqual({ kind: "Namkeen" });
  expect(targetOf("pancake")).toEqual({ dish: "pancake" });
});
test("validShape drops bad shapes", () => {
  expect(validShape({ include: [{ dish: "plain paratha" }], count: 2 })).toEqual({ include: [{ dish: "plain paratha" }], count: 2 });
  expect(validShape({ include: [{ dish: "x" }], count: 0 })).toBeNull();
  expect(validShape({ exclude: [{ kind: "Salad bowl" }] })).toBeNull();
  expect(validShape({ exclude: [{ group: "tags" }] })).toBeNull();
  expect(validShape({ when: { has: [{ kind: "Upma" }] } })).toBeNull();
  expect(validShape({ max_dishes: 1 })).toEqual({ max_dishes: 1 });
});
test("matches by name words, kind, group", () => {
  expect(matches("Masala dosa", { kind: "Dosa" })).toBe(true);
  expect(matches("Two plain parathas", { dish: "plain paratha" })).toBe(true);
  expect(matches("Aloo paratha", { dish: "plain paratha" })).toBe(false);
  expect(matches("Egg curry", { group: "egg" })).toBe(true);
  expect(matches("Green salad", { dish: "salad" })).toBe(true);
  expect(matches("Cucumber raita", { dish: "salad" })).toBe(false);
});
test("said-back lines from the stored shape", () => {
  const tree = [{ id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], needs: [] }] as never;
  expect(sayShape({ id: "n1", node: "grandpa", text: "x", meals: [], hard: true, said: { quote: "", by: null, on: "" },
    shape: { exclude: [{ group: "egg" }, { dish: "mushroom" }] } } as never, tree)).toBe("Saved: Grandpa, never egg or mushroom.");
  expect(sayFill({ name: "Tiffin", for: ["child"], fill: { from: { meal: "Breakfast", when: [{ kind: "Idli" }, { kind: "Dosa" }] },
    own: [{ dish: "pancake" }], always: [{ kind: "Fruit" }] } } as never, tree))
    .toBe("Saved: Tiffin, the breakfast when it's idli or dosa, otherwise pancake, always fruit.");
});

test("validTarget stores the canonical kind", () => {
  expect(validTarget({ kind: "mixture" })).toEqual({ kind: "Namkeen" });
  expect(validTarget({ kind: "dosa" })).toEqual({ kind: "Dosa" });
});
test("validFill keeps good fills, drops bad targets", () => {
  expect(validFill({ own: [{ dish: "pancake" }], always: [{ kind: "fruit" }] })).toEqual({ own: [{ dish: "pancake" }], always: [{ kind: "Fruit" }] });
  expect(validFill({ own: [{ kind: "Salad bowl" }] })).toBeNull();
});
test("more said-back wording", () => {
  const tree = [{ id: "grandpa", kind: "person", name: "Grandpa", parent: "household", about: [], needs: [] }] as never;
  const n = (shape: unknown, meals: string[] = ["Lunch"]) => ({ id: "n", node: "grandpa", text: "x", meals, hard: true, said: { quote: "", by: null, on: "" }, shape }) as never;
  expect(sayShape(n({ include: [{ dish: "plain paratha" }], count: 2 }), tree)).toBe("Saved: Grandpa's Lunch, 2 plain parathas.");
  expect(sayShape(n({ include: [{ dish: "plain paratha", count: 3 }], count: 2 }), tree)).toBe("Saved: Grandpa's Lunch, 3 plain parathas.");
  expect(sayShape(n({ max_dishes: 1 }), tree)).toBe("Saved: Grandpa's Lunch, one item.");
  expect(sayShape(n({ max_dishes: 3 }), tree)).toBe("Saved: Grandpa's Lunch, 3 items.");
  expect(sayShape(n({ when: { has: [{ kind: "Upma" }], then: [{ dish: "banana" }], not: [{ group: "nuts" }] } }), tree))
    .toBe("Saved: when Lunch is upma, banana and no nuts for Grandpa.");
});

test("a slot's always parts all go in, joined with and; lists of options keep or", () => {
  expect(sayFill({ name: "Dinner", fill: { always: [{ kind: "Roti" }, { kind: "Sabzi" }] } }, [])).toBe("Saved: Dinner, always roti and sabzi.");
  expect(sayFill({ name: "Lunch box", fill: { own: [{ dish: "paratha" }, { dish: "sandwich" }], always: [{ dish: "paratha", count: 2 }, { dish: "dry sabzi" }, { dish: "1 fruit" }] } }, []))
    .toBe("Saved: Lunch box, paratha or sandwich, always 2 paratha and dry sabzi and 1 fruit.");
});

test("a dish target that is a kind's name takes a dish that names that part inside it, and a named fruit", () => {
  expect(matches("2 paratha rolls with beans sabzi and cheese", { dish: "dry sabzi" })).toBe(true);
  expect(matches("2 paratha rolls with beans sabzi and cheese", { dish: "sabzi" })).toBe(true);
  expect(matches("Banana", { dish: "1 fruit" })).toBe(true);
  expect(matches("Apple slices", { kind: "Fruit" })).toBe(true);
  expect(matches("Apple pie", { dish: "fruit" })).toBe(false);
  // By the named dish only: a sabzi is not "dry sabzi".
  expect(matches("Bhindi sabzi", { dish: "dry sabzi" }, undefined, { exact: true })).toBe(false);
});
test("a kind's alias that is also a food its dishes are made with names that food, never the whole kind", () => {
  // "no paneer" keeps paneer off, not every gravy; "no rajma" is not every dal. Aliases that are no food still widen.
  expect(targetOf("paneer")).toEqual({ dish: "paneer" });
  expect(targetOf("rajma")).toEqual({ dish: "rajma" });
  expect(targetOf("kofta")).toEqual({ kind: "Gravy" });
  expect(validTarget({ kind: "paneer" })).toBeNull();
  expect(matches("Palak paneer", { dish: "paneer" })).toBe(true);
  expect(matches("Aloo matar", { dish: "paneer" })).toBe(false);
  expect(matches("Dal tadka", { dish: "rajma" })).toBe(false);
  expect(matches("Rajma chawal", { dish: "rajma" })).toBe(true);
});
