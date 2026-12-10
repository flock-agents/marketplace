import { describe, expect, test } from "bun:test";
import { buildTable, entryPasses, groupEntries, setJobs, startHousehold, type ExternalSet, type Setting } from "./read-lines";
import type { BuildCase } from "../evals/families/shapes";
import type { Household } from "../server/core/types";

const SET: BuildCase[] = [
  { family: "A", kind: "firm", node: "child", about: "no egg for the child", expect: { shape: { exclude: [{ group: "egg" }] } } },
  { family: "A", kind: "layout", node: "household", about: "a snack slot", expect: { fill: { slot: "Snack box" } } },
  { family: "B", kind: "soft", node: "household", about: "dal now and then", expect: { none: true, mention: "dal" } },
];
const node = (id: string, needs: unknown[] = []) => ({ id, kind: id === "household" ? "household" : "person", name: id, parent: null, about: [], needs, presence: {} });
const house = (o: { needs?: unknown[]; meals?: unknown[] } = {}): Household => ({
  tree: [node("household"), node("kid", o.needs ?? [])], routine: { meals: o.meals ?? [], where: [], cooks: [], words: {} }, weights: {}, bars: {},
} as unknown as Household);

describe("entryPasses (a fake read's saved household, one entry scored)", () => {
  test("a shape on the mapped node passes; none fails", () => {
    const shaped = house({ needs: [{ id: "n1", text: "no egg", meals: [], hard: true, shape: { exclude: [{ group: "egg" }] } }] });
    expect(entryPasses(shaped, SET[0], { child: "kid" })).toBe(true);
    expect(entryPasses(house(), SET[0], { child: "kid" })).toBe(false);
    expect(entryPasses(shaped, SET[0], {})).toBe(false); // "child" is not a node of this household
  });
  test("a slot entry passes once the slot exists; a soft line passes with no shaped need", () => {
    expect(entryPasses(house({ meals: [{ id: "s", name: "Snack box", usual: [] }] }), SET[1], {})).toBe(true);
    expect(entryPasses(house(), SET[1], {})).toBe(false);
    expect(entryPasses(house(), SET[2], {})).toBe(true);
  });
});

describe("groupEntries", () => {
  test("entries on the same family line and slots share one read", () => {
    const g = groupEntries({ families: {}, entries: [{ i: 0, src: 5 }, { i: 1, src: 5 }, { i: 2, src: 5 }, { i: 1, src: 5, slots: [{ name: "Snack box" }] }] }, SET);
    expect(g.map((x) => [x.family, x.src, x.cases])).toEqual([["A", 5, [0, 1]], ["B", 5, [2]], ["A", 5, [1]]]);
  });
  test("an unknown entry throws", () => expect(() => groupEntries({ families: {}, entries: [{ i: 9, src: 1 }] }, SET)).toThrow());
});

describe("startHousehold", () => {
  test("keeps the people without needs, the main meals without fill, and adds the given slots", () => {
    const base = house({ needs: [{ id: "n" }], meals: [{ id: "b", name: "Breakfast", usual: ["x"], fill: { own: [] } }, { id: "t", name: "Tiffin", usual: [] }] });
    const h = startHousehold(house(), base, [{ name: "Tiffin", fill: { always: [{ kind: "Fruit" }] } }]);
    expect(h.tree.every((n) => n.needs.length === 0)).toBe(true);
    expect(h.routine.meals.map((m) => [m.name, m.fill ?? null, m.usual])).toEqual([["Breakfast", null, []], ["Tiffin", { always: [{ kind: "Fruit" }] }, []]]);
  });
});

describe("buildTable", () => {
  const settings: Setting[] = [
    { name: "temp 0.4", runs: [{ pass: new Set([0, 2]), cost: 0.1, calls: 3, failed: 0 }, { pass: new Set([2]), cost: 0.2, calls: 3, failed: 1 }] },
    { name: "temp 0", runs: [{ pass: new Set([0, 1, 2]), cost: 0.1, calls: 3, failed: 0 }, { pass: new Set([0, 1, 2]), cost: 0.1, calls: 3, failed: 0 }] },
  ];
  const t = buildTable([{ i: 0, src: 11 }, { i: 1, src: 12 }, { i: 2, src: 13 }], settings, SET);
  test("one row per entry, its passes per run per setting", () => {
    expect(t).toContain("| 0 | A: no egg for the child | firm | 11 | 1/2 +- | 2/2 ++ |");
    expect(t).toContain("| 1 | A: a snack slot | layout | 12 | 0/2 -- | 2/2 ++ |");
  });
  test("totals: mean, range, per kind, cost, flaky entries", () => {
    expect(t).toContain("- temp 0.4: mean 1.5 / 3, runs 2, 1 (range 1–2)");
    expect(t).toContain("  - firm: mean 0.5 / 1 (runs 1, 0)");
    expect(t).toContain("  - cost $0.300 (runs $0.100, $0.200), 6 calls, 1 failed");
    expect(t).toContain("- temp 0: mean 3.0 / 3, runs 3, 3 (range 3–3)");
    expect(t).toContain("- temp 0.4: 1 entries pass in some runs and not others");
  });
});

describe("setJobs (an external set, made-up inline)", () => {
  const ext: ExternalSet = { items: [
    { id: "x-a", people: [{ id: "self", name: "Ann" }, { id: "kid", name: "Bo" }], chatters: ["Ann"], ids: { child: "kid" },
      slots: [{ name: "Snack box" }], context: [{ who: "Ann", text: "hi" }, { who: "Ann", text: "plan please" }], line: { who: "Ann", text: "Bo takes no egg" },
      cases: [{ orig: 0, case: SET[0] }, { orig: 3, case: SET[1] }] },
    { id: "x-b", people: [{ id: "self", name: "Cy" }], chatters: ["Cy", "Di"], ids: {}, context: [], line: { who: "Di", text: "dal now and then" }, cases: [{ case: SET[2] }] },
  ] };
  const j = setJobs(ext);
  test("cases are one flat list; each job holds its own case numbers and the build entry it rewords", () => {
    expect(j.cases).toEqual([SET[0], SET[1], SET[2]]);
    expect(j.origs).toEqual([0, 3, undefined]);
    expect(j.jobs.map((x) => [x.key, x.cases, x.src, x.ids])).toEqual([["x-a", [0, 1], 2, { child: "kid" }], ["x-b", [2], 0, {}]]);
  });
  test("the script is the context then the target line; the base holds the item's people and the three main meals", () => {
    expect(j.jobs[0].script.lines.map((l) => l.text)).toEqual(["hi", "plan please", "Bo takes no egg"]);
    expect(Object.values(j.jobs[0].script.people)).toEqual(["Ann"]);
    expect(j.jobs[0].base.tree.map((n) => n.id)).toEqual(["household", "self", "kid"]);
    expect(j.jobs[0].base.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(j.jobs[0].slots).toEqual([{ name: "Snack box" }]);
  });
  test("a saved household is scored with the item's own node ids", () => {
    const h = house({ needs: [{ id: "n1", text: "no egg", meals: [], hard: true, shape: { exclude: [{ group: "egg" }] } }] });
    expect(entryPasses(h, j.cases[0], j.jobs[0].ids)).toBe(true);
    expect(entryPasses(h, j.cases[0], {})).toBe(false);
  });
});
