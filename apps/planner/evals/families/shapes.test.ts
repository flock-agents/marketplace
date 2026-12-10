import { expect, test } from "bun:test";
import type { Household, Need, TreeNode } from "../../server/core/types";
import { BUILD_SET, scoreShapes, type BuildCase } from "./shapes";

const need = (id: string, text: string, shape?: Need["shape"]): Need => ({ id, text, meals: [], hard: !!shape, said: { quote: "", by: null, on: null }, ...(shape ? { shape } : {}) });
const node = (id: string, needs: Need[] = []): TreeNode => ({ id, kind: id === "household" ? "household" : "person", name: id, about: [], needs, presence: { usuallyHome: true }, said: [] });
const house = (tree: TreeNode[], meals: Household["routine"]["meals"] = [], rest: Partial<Household["routine"]> = {}): Household =>
  ({ tree, routine: { meals, where: [], cooks: [], words: [], ...rest }, weights: {} as never, bars: {} as never });

const SET: BuildCase[] = ([
  { family: "A", node: "grandpa", about: "no egg or mushroom", expect: { shape: { exclude: [{ group: "egg" }, { group: "mushroom" }] } } },
  { family: "A", node: "child", about: "tiffin fill", expect: { fill: { slot: "Tiffin", from: { meal: "Breakfast" }, always: [{ kind: "Fruit" }] } } },
  { family: "C", node: "household", about: "school lunch not planned", expect: { planned: { slot: "School lunch" } } },
  { family: "A", node: "household", about: "dal is soft", expect: { none: true, mention: "dal" } },
] as Omit<BuildCase, "kind">[]).map((c) => ({ ...c, kind: "firm" as const }));

test("scoreShapes passes what was saved, in any target order", () => {
  const h = house([node("grandpa", [need("n1", "no egg or mushroom", { exclude: [{ group: "mushroom" }, { group: "egg" }] })]), node("household")],
    [{ name: "tiffin", for: ["child"], fill: { from: { meal: "breakfast" }, always: [{ kind: "Fruit" }] } }, { name: "School lunch", planned: false }]);
  const r = scoreShapes(h, SET);
  expect(r.fail).toEqual([]);
  expect(r.pass).toBe(4);
});

test("scoreShapes fails a missing shape, a wrong fill, a planned slot and a soft line that became a shape", () => {
  const h = house([node("grandpa", [need("n1", "no egg", { exclude: [{ group: "egg" }] })]),
    node("household", [need("n2", "dal once a week", { include: [{ kind: "Dal" }], count: 1 })])],
    [{ name: "Tiffin", fill: { always: [{ kind: "Fruit" }] } }, { name: "School lunch" }]);
  const r = scoreShapes(h, SET);
  expect(r.pass).toBe(0);
  expect(r.fail.map((f) => f.about)).toEqual(["no egg or mushroom", "tiffin fill", "school lunch not planned", "dal is soft"]);
  expect(r.fail[0].got).toEqual([{ exclude: [{ group: "egg" }] }]);
});

test("a soft line kept as words, or not saved at all, passes", () => {
  expect(scoreShapes(house([node("household", [need("n2", "dal once a week")])]), [SET[3]]).pass).toBe(1);
  expect(scoreShapes(house([node("household")]), [SET[3]]).pass).toBe(1);
});

test("ids maps the set's node ids to the household's own", () => {
  const h = house([node("father-in-law", [need("n1", "x", { exclude: [{ group: "egg" }, { group: "mushroom" }] })])]);
  expect(scoreShapes(h, [SET[0]]).pass).toBe(0);
  expect(scoreShapes(h, [SET[0]], { grandpa: "father-in-law" }).pass).toBe(1);
});

test("where and cook expectations read the routine", () => {
  const h = house([node("child")], [], { where: [{ who: "child", meal: "Lunch", weekdays: [], where: "packed" }], cooks: [{ cook: "parent-a", days: "Sundays", meals: ["Lunch"] }] });
  const set: BuildCase[] = [
    { family: "A", node: "child", about: "packed", expect: { where: { meal: "lunch", where: "packed" } } },
    { family: "A", node: "parent-a", about: "sunday cook", expect: { cook: { weekday: "Sun" } } }];
  expect(scoreShapes(h, set).pass).toBe(2);
});

test("the protein-dense sabzi line is soft: kept as words it passes, made a paneer-or-soya shape it fails", () => {
  const set = BUILD_SET.filter((c) => c.family === "C" && c.node === "household" && c.expect.none);
  expect(set.map((c) => c.kind)).toEqual(["soft", "soft"]);
  const words = house([node("household", [need("n1", "lunch sabzi protein-dense, like paneer or soya"), need("n2", "good protein and fibre overall")])]);
  expect(scoreShapes(words, set)).toEqual({ pass: 2, fail: [] });
  const shaped = house([node("household", [need("n1", "sabzi with protein: paneer or soya", { when: { has: [{ kind: "Sabzi" }], then: [{ dish: "paneer" }, { dish: "soya" }] } }),
    need("n2", "good protein and fibre overall")])]);
  expect(scoreShapes(shaped, set).fail.map((f) => f.about)).toEqual(["the lunch sabzi is protein-dense (e.g. paneer, soya)"]);
});

test("an empty household passes only the soft lines", () => {
  const r = scoreShapes(house([node("household")]), BUILD_SET);
  expect(r.pass).toBe(11);
  expect(r.fail).toHaveLength(22);
});

test("the build set has 14 firm rules, 8 layout statements, 11 soft lines, in anonymised words", () => {
  const by = (k: BuildCase["kind"]) => BUILD_SET.filter((c) => c.kind === k);
  expect([by("firm").length, by("layout").length, by("soft").length]).toEqual([14, 8, 11]);
  expect(by("soft").every((c) => c.expect.none && c.expect.mention)).toBe(true);
  expect(by("firm").some((c) => c.expect.none)).toBe(false);
  expect(new Set(BUILD_SET.map((c) => c.node))).toEqual(new Set(["child", "grandpa", "parent-a", "parent-b", "household"]));
  expect(new Set(BUILD_SET.map((c) => c.family))).toEqual(new Set(["A", "B", "C"]));
});

test("planned with is: true passes only while the slot stays planned", () => {
  const set = [{ family: "C", kind: "layout", node: "household", about: "lunch stays planned", expect: { planned: { slot: "Lunch", is: true } } }] as BuildCase[];
  const slots = (planned?: boolean) => house([node("household")], [{ name: "Lunch", ...(planned === undefined ? {} : { planned }) } as never]);
  expect(scoreShapes(slots(), set).pass).toBe(1);
  expect(scoreShapes(slots(false), set).fail.map((f) => f.got)).toEqual(["unplanned slot"]);
});
