import { expect, test } from "bun:test";
import { checkPlan, codeChecked, daysHold, daysReadable, dishCount, hardNeedBreakList } from "./check";
import { hardNeedBreakList as fromLoop } from "./loop";
import type { Household, PlannedMeal, Shape } from "./types";

const TUE = "2026-12-15";
const node = (id: string, name: string, needs: object[] = [], kind = "person") =>
  ({ id, kind, name, parent: kind === "household" ? null : "household", about: [], said: [], presence: { usuallyHome: true }, needs });
const need = (id: string, shape: Shape | undefined, meals: string[] = [], text = id, hard = true) =>
  ({ id, text, meals, hard, scope: "plate", said: { quote: text, by: "Parent A" }, ...(shape ? { shape } : {}) });
const house = (people: object[], meals: object[] = [{ name: "Breakfast" }, { name: "Lunch" }], extra: object = {}) =>
  ({ tree: [node("household", "Household", [], "household"), ...people], routine: { meals, where: [], cooks: [], words: [], ...extra },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} }) as unknown as Household;
const meal = (m: string, plates: Record<string, string[]>, date = TUE, status: PlannedMeal["status"] = "cook"): PlannedMeal =>
  ({ date, meal: m, status, dishes: [...new Set(Object.values(plates).flat())], plates: Object.entries(plates).map(([who, dishes]) => ({ who, dishes })) });
const shared = (m: string, dishes: string[], date = TUE, status: PlannedMeal["status"] = "cook"): PlannedMeal => ({ date, meal: m, status, dishes, plates: [] });
const none = new Set<string>();

const PARATHAS = house([node("child", "the child", [need("two-parathas", { include: [{ dish: "plain paratha" }], count: 2 }, ["Lunch"])]), node("parent", "Parent A")]);

test("one plain paratha against two is a problem, worded exactly", () => {
  const p = checkPlan([meal("Lunch", { child: ["Plain paratha", "Dal"], parent: ["Rice", "Dal"] })], PARATHAS, { locked: none });
  expect(p).toEqual([{ key: `${TUE} Lunch`, who: "child", need: "two-parathas", exclude: false,
    text: "Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1 plain paratha." }]);
});

test("Two plain parathas / 2 plain parathas pass", () => {
  expect(checkPlan([meal("Lunch", { child: ["Two plain parathas", "Dal"] })], PARATHAS, { locked: none })).toEqual([]);
  expect(checkPlan([meal("Lunch", { child: ["2 plain parathas", "Dal"] })], PARATHAS, { locked: none })).toEqual([]);
  // No paratha at all: the plate's dishes are named.
  expect(checkPlan([meal("Lunch", { child: ["Rice", "Dal"] })], PARATHAS, { locked: none })[0].text).toBe(
    "Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has Rice, Dal.");
});

test("dishCount reads words and digits", () => {
  expect(dishCount("Four boiled eggs")).toBe(4);
  expect(dishCount("2 plain parathas")).toBe(2);
  expect(dishCount("One boiled egg")).toBe(1);
  expect(dishCount("A banana")).toBe(1);
  expect(dishCount("Boiled eggs")).toBe(1);
  expect(dishCount("10 almonds")).toBe(10);
});

const TIFFIN = { name: "Tiffin", for: ["child"], fill: { from: { meal: "Breakfast", when: [{ kind: "Idli" }, { kind: "Dosa" }] }, own: [{ dish: "pancake" }], always: [{ kind: "Fruit" }] } };
const SCHOOL = house([node("child", "the child"), node("parent", "Parent A")], [{ name: "Breakfast" }, TIFFIN]);

test("tiffin with poha when breakfast is upma and own is pancake is a problem", () => {
  const p = checkPlan([shared("Breakfast", ["Upma", "Coconut chutney"]), meal("Tiffin", { child: ["Poha", "Seasonal fruit"] })], SCHOOL, { locked: none });
  expect(p).toEqual([{ key: `${TUE} Tiffin`, who: null, need: "fill:Tiffin", exclude: false,
    text: "Tue 15 Dec Tiffin: should be the breakfast's dish (idli or dosa) or pancake, plus fruit; it has Poha." }]);
  // Pancake, the own dish, passes.
  expect(checkPlan([shared("Breakfast", ["Upma"]), meal("Tiffin", { child: ["Pancake", "Banana"] })], SCHOOL, { locked: none })).toEqual([]);
});

test("tiffin with masala dosa when breakfast is masala dosa passes", () => {
  expect(checkPlan([shared("Breakfast", ["Masala dosa", "Coconut chutney"]), meal("Tiffin", { child: ["Masala dosa", "Seasonal fruit"] })], SCHOOL, { locked: none })).toEqual([]);
  // The breakfast's other dish is no match for `when`: still a problem.
  expect(checkPlan([shared("Breakfast", ["Masala dosa", "Upma"]), meal("Tiffin", { child: ["Upma", "Seasonal fruit"] })], SCHOOL, { locked: none })).toHaveLength(1);
});

test("tiffin from a skipped breakfast expects own", () => {
  const plan = (t: string[]) => [shared("Breakfast", [], TUE, "skip"), meal("Tiffin", { child: t })];
  expect(checkPlan(plan(["Pancake", "Seasonal fruit"]), SCHOOL, { locked: none })).toEqual([]);
  expect(checkPlan(plan(["Idli", "Seasonal fruit"]), SCHOOL, { locked: none }).map((x) => x.text)).toEqual([
    "Tue 15 Dec Tiffin: should be pancake (no breakfast is cooked that day), plus fruit; it has Idli."]);
});

test("missing always fruit is a problem", () => {
  expect(checkPlan([shared("Breakfast", ["Idli"]), meal("Tiffin", { child: ["Idli"] })], SCHOOL, { locked: none }).map((x) => x.text)).toEqual([
    "Tue 15 Dec Tiffin: should be the breakfast's dish (idli or dosa) or pancake, plus fruit; it has no fruit."]);
});

const UPMA: Shape = { when: { has: [{ kind: "Upma" }], then: [{ dish: "pancake" }], not: [{ kind: "Upma" }] } };
test("when upma: no pancake on the child's plate is a problem; under oneMeal too", () => {
  const h = house([node("child", "the child", [need("upma-pancake", UPMA, ["Breakfast"])]), node("parent", "Parent A")]);
  const bad = meal("Breakfast", { child: ["Upma"], parent: ["Upma"] });
  expect(checkPlan([bad], h, { locked: none })).toEqual([{ key: `${TUE} Breakfast`, who: "child", need: "upma-pancake", exclude: false,
    text: "Tue 15 Dec Breakfast, the child: the rule says when Breakfast is upma, pancake and no upma; the plate has Upma." }]);
  expect(checkPlan([meal("Breakfast", { child: ["Pancake"], parent: ["Upma"] })], h, { locked: none })).toEqual([]);
  // No upma at the meal: the rule does not apply.
  expect(checkPlan([meal("Breakfast", { child: ["Idli"], parent: ["Idli"] })], h, { locked: none })).toEqual([]);
  const one = { ...h, routine: { ...h.routine, oneMeal: { said: { quote: "we eat one meal" } } } } as Household;
  const p = checkPlan([shared("Breakfast", ["Upma", "Coconut chutney"])], one, { locked: none });
  expect(p.map((x) => x.who)).toEqual(["child"]);
  expect(p[0].text).toContain("holds on their plate even though the family eats one meal together");
});

test("max_dishes counts non-staples only", () => {
  const h = house([node("child", "the child", [need("one-item", { max_dishes: 1 }, ["Breakfast"])])]);
  expect(checkPlan([meal("Breakfast", { child: ["Upma", "Curd"] })], h, { locked: none })).toEqual([]);
  expect(checkPlan([meal("Breakfast", { child: ["Upma", "Poha", "Curd"] })], h, { locked: none }).map((x) => x.text)).toEqual([
    "Tue 15 Dec Breakfast, the child: the rule says one item; the plate has 2: Upma, Poha."]);
});

test("mixture on the shared breakfast is a problem; pancake from the child's when shape is not", () => {
  const h = house([node("child", "the child", [need("upma-pancake", UPMA, ["Breakfast"])]), node("parent", "Parent A")],
    [{ name: "Breakfast" }, { name: "Bus snack", fill: { own: [{ kind: "Namkeen" }, { dish: "pancake" }] } }]);
  expect(checkPlan([shared("Breakfast", ["Upma", "Mixture"])], h, { locked: none }).filter((x) => x.need.startsWith("fill:")).map((x) => x.text))
    .toEqual(["Tue 15 Dec Breakfast: Mixture belongs to the Bus snack list, not to Breakfast."]);
  expect(checkPlan([meal("Breakfast", { child: ["Pancake"], parent: ["Upma"] })], h, { locked: none })).toEqual([]);
  // The same pancake on Parent A's plate (no shape sets it there) is a problem.
  expect(checkPlan([meal("Breakfast", { child: ["Pancake"], parent: ["Upma", "Pancake"] })], h, { locked: none }).map((x) => x.text))
    .toEqual(["Tue 15 Dec Breakfast: Pancake belongs to the Bus snack list, not to Breakfast."]);
});

test("exclude by group through contents", () => {
  const h = house([node("grandpa", "Grandpa", [need("no-egg", { exclude: [{ group: "egg" }, { dish: "mushroom" }] }, [], "Never egg or mushroom")]), node("parent", "Parent A")]);
  const has = (d: string) => (d === "Special fried rice" ? ["rice", "egg", "onion"] : null);
  const p = checkPlan([meal("Lunch", { grandpa: ["Special fried rice"], parent: ["Special fried rice"] })], h, { locked: none, has });
  expect(p).toEqual([{ key: `${TUE} Lunch`, who: "grandpa", need: "no-egg", exclude: true,
    text: "Tue 15 Dec Lunch, Grandpa: the rule says never egg or mushroom; the plate has Special fried rice." }]);
  // Without contents the name has no egg; the shaped need is never reported twice through its "no X" words either.
  expect(checkPlan([meal("Lunch", { grandpa: ["Special fried rice"] })], h, { locked: none })).toEqual([]);
  expect(checkPlan([meal("Lunch", { grandpa: ["Egg curry"] })], h, { locked: none })).toHaveLength(1);
});

test("a one-off ask for the plate is not flagged", () => {
  const plan = [meal("Lunch", { child: ["Rice", "Dal"], parent: ["Rice"] })];
  expect(checkPlan(plan, PARATHAS, { locked: none, asked: new Map([[`${TUE} Lunch`, "rice for the child today"]]) })).toEqual([]);
  expect(checkPlan(plan, PARATHAS, { locked: none, asked: new Map([[`${TUE} Lunch`, "make it lighter"]]) })).toEqual([]);
  // An ask naming someone else keeps the child's rule.
  expect(checkPlan(plan, PARATHAS, { locked: none, asked: new Map([[`${TUE} Lunch`, "rice for Parent A"]]) })).toHaveLength(1);
});

test("locked meals are not flagged", () => {
  expect(checkPlan([meal("Lunch", { child: ["Rice"] })], PARATHAS, { locked: new Set([`${TUE} Lunch`]) })).toEqual([]);
  expect(checkPlan([shared("Breakfast", ["Upma"]), meal("Tiffin", { child: ["Poha"] })], SCHOOL, { locked: new Set([`${TUE} Tiffin`]) })).toEqual([]);
});

test("an unshaped need is checked as today", () => {
  const h = house([node("grandpa", "Grandpa", [need("no-eggs", undefined, [], "No eggs or mushrooms")]), node("parent", "Parent A")]);
  const plan = [meal("Lunch", { grandpa: ["Egg curry", "Rice"], parent: ["Egg curry"] })];
  expect(hardNeedBreakList(plan, h).map((b) => [b.who, b.dishes])).toEqual([["grandpa", ["Egg curry"]]]);
  expect(fromLoop).toBe(hardNeedBreakList);
  expect(checkPlan(plan, h, { locked: none })).toEqual([{ key: `${TUE} Lunch`, who: "grandpa", need: "no-eggs", exclude: true,
    text: "Tue 15 Dec Lunch, Grandpa: the rule says \"No eggs or mushrooms\"; the plate has Egg curry." }]);
});

test("daysHold reads weekday names, ranges and the common words", () => {
  for (const d of [null, undefined, "", "every day", "daily"]) expect(daysHold(d, "Tue")).toBe(true);
  for (const d of ["school days", "on school days", "weekdays", "working days", "Mon-Fri", "monday to friday", "Tuesdays", "Mondays and Tuesdays"]) {
    expect(daysHold(d, "Tue")).toBe(true);
    expect(daysHold(d, "Sat")).toBe(false);
  }
  expect(daysHold("weekends", "Sun")).toBe(true);
  expect(daysHold("weekends", "Wed")).toBe(false);
  expect(daysHold("Saturday", "Saturday")).toBe(true);
  expect(daysHold("Fri to Mon", "Sun")).toBe(true);
  expect(daysHold("Fri to Mon", "Wed")).toBe(false);
});

test("unreadable days words skip the need", () => {
  for (const d of ["alternate days", "except Sunday", "when he has sports", "school days except holidays"]) expect(daysHold(d, "Tue")).toBeNull();
  const h = house([node("child", "the child", [{ ...need("two-parathas", { include: [{ dish: "plain paratha" }], count: 2 }, ["Lunch"]), days: "when there is a test" }])]);
  expect(checkPlan([meal("Lunch", { child: ["Rice"] })], h, { locked: none })).toEqual([]);
});

test("a school-days shaped need is checked on a Tuesday and not on a Saturday", () => {
  const h = house([node("child", "the child", [{ ...need("two-parathas", { include: [{ dish: "plain paratha" }], count: 2 }, ["Lunch"]), days: "school days" }])]);
  expect(checkPlan([meal("Lunch", { child: ["Plain paratha"] })], h, { locked: none }).map((x) => x.text)).toEqual([
    "Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1 plain paratha."]);
  expect(checkPlan([meal("Lunch", { child: ["Plain paratha"] }, "2026-12-19")], h, { locked: none })).toEqual([]);
});

test("a slot with nothing to match that day raises no main-dish problem; its always items are still checked", () => {
  const h = house([node("child", "the child"), node("parent", "Parent A")],
    [{ name: "Breakfast" }, { name: "Tiffin", for: ["child"], fill: { from: { meal: "Breakfast", when: [{ kind: "Idli" }] }, always: [{ kind: "Fruit" }] } }]);
  expect(checkPlan([shared("Breakfast", ["Upma"]), meal("Tiffin", { child: ["Poha", "Banana"] })], h, { locked: none })).toEqual([]);
  expect(checkPlan([shared("Breakfast", ["Upma"]), meal("Tiffin", { child: ["Poha"] })], h, { locked: none }).map((x) => x.text)).toEqual([
    "Tue 15 Dec Tiffin: should be the breakfast's dish (idli), plus fruit; it has no fruit."]);
});

test("a when rule reads the person's own plate when the meal has plates", () => {
  const h = house([node("child", "the child", [need("upma-pancake", UPMA, ["Breakfast"])]), node("parent", "Parent A")]);
  expect(checkPlan([meal("Breakfast", { child: ["Idli"], parent: ["Upma"] })], h, { locked: none })).toEqual([]);
  // One shared plate: the meal's dishes are the child's.
  expect(checkPlan([shared("Breakfast", ["Upma"])], h, { locked: none })).toHaveLength(1);
});

test("a slot for some people reads only their plates", () => {
  const h = house([node("child", "the child"), node("parent", "Parent A")], [{ name: "Breakfast" }, TIFFIN]);
  // Parent A's plate at the same slot (no fruit, a dish off the list) is not the child's tiffin.
  expect(checkPlan([shared("Breakfast", ["Idli"]), meal("Tiffin", { child: ["Idli", "Banana"], parent: ["Poha"] })], h, { locked: none })).toEqual([]);
});

test("dishCount reads a trailing count", () => {
  expect(dishCount("Plain paratha x2")).toBe(2);
  expect(dishCount("Plain parathas (2)")).toBe(2);
  expect(dishCount("Chicken 65")).toBe(1);
  expect(checkPlan([meal("Lunch", { child: ["Plain paratha x2"] })], PARATHAS, { locked: none })).toEqual([]);
  expect(checkPlan([meal("Lunch", { child: ["Plain paratha (1)"] })], PARATHAS, { locked: none })[0].text).toBe(
    "Tue 15 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1 plain paratha.");
});

test("daysReadable: no days and words code reads are readable; anything else is the scorer's", () => {
  expect(daysReadable(undefined)).toBe(true);
  expect(daysReadable("weekdays")).toBe(true);
  expect(daysReadable("Mon to Fri")).toBe(true);
  expect(daysReadable("except Sunday")).toBe(false);
  expect(daysReadable("alternate days")).toBe(false);
  const shape: Shape = { include: [{ dish: "plain paratha" }], count: 2 };
  expect(codeChecked({ shape, hard: true, scope: "plate", days: "except Sunday" })).toBe(false);
  expect(codeChecked({ shape, hard: true, scope: "plate", days: "weekdays" })).toBe(true);
  expect(codeChecked({ shape, hard: false, scope: "plate" })).toBe(false);
});

const counts = (fill: object) => house([node("child", "the child"), node("parent", "Parent A")], [{ name: "Breakfast" }, { name: "Tiffin", for: ["child"], fill }]);
const fillProblems = (h: Household, dishes: string[]) => checkPlan([meal("Tiffin", { child: dishes })], h, { locked: none }).filter((x) => x.need === "fill:Tiffin");

test("a tiffin fill with a count checks how many", () => {
  const h = counts({ own: [{ dish: "paratha", count: 2 }] });
  expect(fillProblems(h, ["Plain paratha"]).map((x) => x.text)).toEqual([
    "Tue 15 Dec Tiffin: the tiffin should have 2 parathas; it has 1 plain paratha."]);
  expect(fillProblems(h, ["2 plain parathas"])).toEqual([]);
  expect(fillProblems(h, ["Two plain parathas"])).toEqual([]);
});

test("an always target with a count checks how many", () => {
  const h = counts({ always: [{ dish: "almond", count: 5 }] });
  const p = fillProblems(h, ["Almonds"]);
  expect(p).toHaveLength(1);
  expect(p[0].text).toContain("should have 5 almonds");
  expect(fillProblems(h, ["5 almonds"])).toEqual([]);
});

test("a countless fill target is unchanged", () => {
  expect(fillProblems(counts({ own: [{ dish: "paratha" }] }), ["Plain paratha"])).toEqual([]);
  expect(fillProblems(counts({ always: [{ dish: "almond" }] }), ["Almonds"])).toEqual([]);
});

// Live run 10 Dec: Augustu's lunch box always holds 2 paratha, a dry sabzi and a fruit. "2 paratha rolls with beans sabzi and
// cheese" and a Banana keep all three; the check flagged "no dry sabzi and no 1 fruit" on every day.
const LUNCH_BOX = { name: "Augustu's lunch box", for: ["son"], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  fill: { always: [{ dish: "paratha", count: 2 }, { dish: "dry sabzi" }, { dish: "1 fruit" }] } };
const BOX_HOME = house([node("son", "Augustu"), node("self", "Manish")], [{ name: "Lunch" }, LUNCH_BOX]);
const boxProblems = (dishes: string[]) => checkPlan([meal("Augustu's lunch box", { son: dishes })], BOX_HOME, { locked: none }).filter((x) => x.need.startsWith("fill:"));

test("the live lunch box: a paratha roll that names its sabzi and a banana meet 2 paratha, dry sabzi and 1 fruit", () => {
  expect(boxProblems(["2 paratha rolls with beans sabzi and cheese", "Banana"])).toEqual([]);
  expect(boxProblems(["2 paratha rolls with beans sabzi and cheese", "Apple slices"])).toEqual([]);
});

test("the live lunch box still finds what is really missing, its always parts joined with and", () => {
  expect(boxProblems(["2 paratha rolls with beans sabzi and cheese"]).map((x) => x.text)).toEqual([
    "Tue 15 Dec Augustu's lunch box: should be plus 2 paratha and dry sabzi and 1 fruit; it has no 1 fruit."]);
  // One paratha roll against two: the count is short.
  expect(boxProblems(["1 paratha roll with beans sabzi", "Banana"]).map((x) => x.text)).toEqual([
    "Tue 15 Dec Augustu's lunch box: the augustu's lunch box should have 2 parathas; it has 1 paratha roll with beans sabzi."]);
});

test("a named fruit is a fruit; a dish that only has a fruit word in it is not", () => {
  expect(boxProblems(["2 paratha rolls with beans sabzi", "2 bananas"])).toEqual([]);
  expect(boxProblems(["2 paratha rolls with beans sabzi", "Apple pie"]).map((x) => x.text)).toEqual([
    "Tue 15 Dec Augustu's lunch box: should be plus 2 paratha and dry sabzi and 1 fruit; it has no 1 fruit."]);
});

test("a family meal's sabzi is no dish of a box's own list just for being a sabzi", () => {
  const h = house([node("son", "Augustu"), node("self", "Manish")], [{ name: "Lunch" },
    { name: "Lunch box", for: ["son"], fill: { own: [{ dish: "dry sabzi" }] } }]);
  expect(checkPlan([shared("Lunch", ["Rice", "Bhindi sabzi"])], h, { locked: none })).toEqual([]);
});

test("a box that takes breakfast's dish and sometimes its own: idli at the family breakfast is no problem", () => {
  const h = house([node("child", "the child"), node("parent", "Parent A")],
    [{ name: "Breakfast" }, { name: "Breakfast box", for: ["child"], fill: { from: { meal: "Breakfast" }, own: [{ dish: "pancake" }, { kind: "Idli" }] } }]);
  expect(checkPlan([shared("Breakfast", ["Idli", "Coconut chutney"])], h, { locked: none }).filter((x) => x.need.startsWith("fill:"))).toEqual([]);
});
