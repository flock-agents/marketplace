// Boxes (family-a and family-b, 7-8 Dec): a box the family calls separate ("a snack box, different from breakfast", "a bus
// snack") is a meal of its own, eaten only by that child; a box that is part of a meal (Yash's tiffin is one side of the breakfast)
// is that meal's packed plate. Written from the family's words, before the prompts were changed.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { emptyHousehold, emptySetup } from "./householdStore";
import { packedByWhere } from "./presence";
import { READ_SCHEMA } from "./read";
import { presentAt } from "./presence";
import { slotDays } from "./slots";
import { keepWhatWasSaid } from "./guard";
import type { ModelRequest } from "../model";
import type { WhereRule } from "./types";

const NOW = new Date("2026-12-08T10:00:00+05:30");
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...extra });
const tree = [...emptyHousehold().tree, person("self", "Jaya"), person("husband", "Navi"), person("son", "Chirag")] as any[];
const plate = (who: string, extra: object = {}) => ({ who, dishes: ["Poha"], ...extra });

describe("a separate box is its own slot", () => {
  const snackBox = { name: "Snack box", for: ["son"], time: "10:30", weekdays: WEEKDAYS, usual: "fresh fruit, maybe a pancake or a paneer pakora; finger food" };
  const withBox = { meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }, snackBox],
    where: [{ who: "son", meal: "Snack box", weekdays: WEEKDAYS, where: "home" }, ...["self", "husband"].map((who) => ({ who, meal: "Snack box", weekdays: [], where: "out" }))] as WhereRule[],
    cooks: [], words: [] };

  it("Navi's snack box, different from breakfast, is saved as a slot Mon to Fri that only Chirag eats", async () => {
    const read = { touches: [], answered: [], skipped: [], saved: ["a snack box for Chirag"], partly: [], plan_ok: false, question: null,
      routine: { slots: { upsert: [snackBox] }, where: { upsert: withBox.where }, cooks: {}, words: {} } };
    const k = await boot({ model: fakeModel({ read: [read] }), now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    await k.op("tell", { lines: [{ text: "Chirag also takes a snack box to his school, which is different from what we eat in breakfast", who: "Navi", relation: "husband" }] });
    const meals = k.planner.week.households.load().household.routine.meals;
    expect(meals.map((m) => m.name)).toContain("Snack box");
    const { where: saved, meals: savedMeals } = k.planner.week.households.load().household.routine;
    expect(presentAt(tree, saved, "2026-12-14", "Snack box", savedMeals).map((e) => e.who)).toEqual(["son"]);
    expect(slotDays(withBox.meals, "2026-12-14", 7).filter((t) => t.meal === "Snack box").map((t) => t.date))
      .toEqual(["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
  });

  it("a one-person slot added after the plan was made is planned the next time (spec call 6)", async () => {
    const asked = (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "son", dishes: ["Poha"] }] })) });
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => NOW });
    const s = k.planner.week.households.load();
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...s, household: { ...s.household, tree, routine: { ...withBox, meals: withBox.meals.slice(0, 3), where: [] } }, setup: { ...emptySetup(), answered: all } }, "test");
    k.planner.week.plans.save([{ date: "2026-12-08", meal: "Lunch", status: "cook", dishes: ["Poha"], plates: [plate("son")] } as any], "test");
    // The slot arrives after the plan exists.
    const now = k.planner.week.households.load();
    k.planner.week.households.save({ ...now, household: { ...now.household, routine: withBox } }, "test");
    await k.op("plan", { from: "2026-12-14", days: 7 });
    const targets = [...model.calls.filter((c) => c.purpose === "plan")[0].user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|Snack box)$/gm)].map((m) => m[1]);
    // Next week's school days are all there (the range also covers the days of this week left to plan), and no weekend.
    expect(targets).toEqual(expect.arrayContaining(["2026-12-14|Snack box", "2026-12-15|Snack box", "2026-12-16|Snack box", "2026-12-17|Snack box", "2026-12-18|Snack box"]));
    expect(targets.some((t) => /2026-12-1[2-3]|2026-12-19|2026-12-20/.test(t))).toBe(false);
  });
});

describe("a slot of one person's own", () => {
  it("a slot for Chirag alone is eaten by Chirag; a shared snack with one adult out still feeds the others; Lunch is everyone's", () => {
    const meals = [{ name: "Snack", for: ["son"] }, { name: "Evening snack" }];
    const where = [{ who: "husband", meal: "Evening snack", weekdays: WEEKDAYS, where: "out" as const }, { who: "son", meal: "Snack", weekdays: WEEKDAYS, where: "packed" as const }];
    expect(presentAt(tree, where, "2026-12-14", "Snack", meals).map((e) => e.who)).toEqual(["son"]);
    expect(presentAt(tree, where, "2026-12-14", "Evening snack", meals).map((e) => e.who)).toEqual(["self", "son"]);
    expect(presentAt(tree, where, "2026-12-14", "Lunch", meals).map((e) => e.who)).toEqual(["self", "husband", "son"]);
  });
});

describe("a box that is part of a meal is that meal's packed plate", () => {
  const where: WhereRule[] = [{ who: "yash", meal: "Breakfast", weekdays: WEEKDAYS, where: "packed" }];

  it("Yash's tiffin is breakfast packed on school days, not on Saturday", () => {
    // 2026-12-14 is a Monday, 2026-12-19 a Saturday.
    expect(packedByWhere([{ who: "yash", dishes: ["Idli"] }], where, "2026-12-14", "Breakfast")).toEqual([{ who: "yash", dishes: ["Idli"], packed: true }]);
    expect(packedByWhere([{ who: "yash", dishes: ["Idli"] }], where, "2026-12-19", "Breakfast")).toEqual([{ who: "yash", dishes: ["Idli"] }]);
  });

  it("a plate the model marked packed on Saturday lunch for someone with no packed rule is unpacked", () => {
    const out = packedByWhere([{ who: "husband", dishes: ["Dal"], packed: true }, { who: "yash", dishes: ["Rice"] }], where, "2026-12-19", "Lunch");
    expect(out).toEqual([{ who: "husband", dishes: ["Dal"] }, { who: "yash", dishes: ["Rice"] }]);
  });
});

describe("a meal marked skip while people eat it", () => {
  it("is asked again, once, with the reason (family-b, Monday breakfast skipped, 8 Dec)", async () => {
    const answer = (skipFirst: boolean) => (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => skipFirst
      ? { id: `${m[1]}|${m[2]}`, status: "skip", dishes: [], plates: [] }
      : { id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Idli"], plates: [{ who: "son", dishes: ["Idli"] }] }) });
    const model = fakeModel({ plan: [answer(true), answer(false)], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => NOW });
    const s = k.planner.week.households.load();
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...s, household: { ...s.household, tree, routine: { meals: [{ name: "Breakfast" }], where: [], cooks: [], words: [] } }, setup: { ...emptySetup(), answered: all } }, "test");
    await k.op("plan", { from: "2026-12-14", days: 1 });
    const asks = model.calls.filter((c) => c.purpose === "plan");
    expect(asks.length).toBe(2);
    expect(asks[1].user).toContain("as not cooked");
    expect(k.planner.week.plans.list("2026-12-14", "2026-12-14").find((m) => m.meal === "Breakfast")?.status).toBe("cook");
  });
});

describe("the check never undoes what the fresh lines said", () => {
  const quiet = { touches: [], answered: [], skipped: [], saved: ["x"], partly: [], plan_ok: false, question: null };
  async function told(read: object, verify: object, routine: object) {
    const k = await boot({ model: fakeModel({ read: [{ ...quiet, ...read }], verify: [verify] }), now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree, routine: { meals: [{ name: "Breakfast" }, { name: "Lunch" }], where: [], cooks: [], words: [], ...routine } } }, "test");
    await k.op("tell", { lines: [{ text: "Chirag takes his lunch in a tiffin", who: "Jaya", relation: "self" }] });
    return k.planner.week.households.load().household.routine;
  }
  const packed = { id: "son-lunch-packed", who: "son", meal: "Lunch", weekdays: WEEKDAYS, where: "packed" };

  it("a packed where item the read added stays when the check removes it, and replaces the saved home one", async () => {
    const r = await told({ routine: { where: { upsert: [packed] } } }, { routine: { where: { remove: ["son-lunch-packed"] } } },
      { where: [{ id: "son-lunch", who: "son", meal: "Lunch", weekdays: WEEKDAYS, where: "home" }] });
    expect(r.where.map((w) => `${w.who} ${w.meal} ${w.where}`)).toEqual(["son Lunch packed"]);
  });

  it("a slot the read added stays when the check removes it with nothing in its place; a slot saved before is never the check's to remove", async () => {
    const r = await told({ routine: { slots: { upsert: [{ id: "bus-snack", name: "Bus snack", time: "15:30", weekdays: WEEKDAYS }] } } }, { routine: { slots: { remove: ["bus-snack", "old-slot"] } } },
      { meals: [{ name: "Breakfast" }, { id: "old-slot", name: "Old slot" }] });
    expect(r.meals.map((m) => m.name)).toEqual(["Breakfast", "Old slot", "Bus snack"]);
  });

  it("a slot saved before this message stays when the check removes it", async () => {
    const r = await told({ touches: [] }, { routine: { slots: { remove: ["bus-snack"] } } },
      { meals: [{ name: "Breakfast" }, { id: "bus-snack", name: "Bus snack", for: ["son"], time: "15:00", weekdays: WEEKDAYS }] });
    expect(r.meals.map((m) => m.name)).toEqual(["Breakfast", "Bus snack"]);
  });

  describe("needs", () => {
    const old = { id: "old-need", text: "No mixture at breakfast", meals: [], days: null, from: null, to: null, hard: true, scope: "plate", said: { quote: "", by: null, on: "2026-12-01" } };
    const needsAfter = async (read: object, verify: object) => {
      const k = await boot({ model: fakeModel({ read: [{ ...quiet, ...read }], verify: [verify] }), now: () => NOW });
      const s = k.planner.week.households.load();
      const withOld = tree.map((n: any) => (n.id === "household" ? { ...n, needs: [old] } : n));
      k.planner.week.households.save({ ...s, household: { ...s.household, tree: withOld, routine: { meals: [{ name: "Breakfast" }], where: [], cooks: [], words: [] } } }, "test");
      await k.op("tell", { lines: [{ text: "The child takes his lunch in a tiffin", who: "Parent A", relation: "self" }] });
      return k.planner.week.households.load().household.tree.flatMap((n) => n.needs.map((x) => x.id));
    };
    it("a need saved before this message stays when the check removes it", async () => {
      expect(await needsAfter({}, { needs: { remove: ["old-need"] } })).toContain("old-need");
    });
    it("a need the read added in this message is the check's to remove", async () => {
      const ids = await needsAfter({ needs: { upsert: [{ node: "household", id: "new-need", text: "No egg", hard: false, scope: "range" }] } }, { needs: { remove: ["new-need"] } });
      expect(ids).toContain("old-need");
      expect(ids).not.toContain("new-need");
    });
  });

  it("the check may remove a bogus slot made for a tiffin that is a meal, putting the packed where item in its place", async () => {
    const r = await told({ routine: { slots: { upsert: [{ id: "tiffin", name: "School tiffin", time: "08:00", weekdays: WEEKDAYS }] } } },
      { routine: { slots: { remove: ["school-tiffin"] }, where: { upsert: [{ id: "son-lunch-packed", who: "son", meal: "Lunch", weekdays: WEEKDAYS, where: "packed" }] } } }, {});
    expect(r.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch"]);
    expect(r.where.map((w) => `${w.who} ${w.meal} ${w.where}`)).toEqual(["son Lunch packed"]);
  });

  it("the check may dedupe two where items the read added for one person and meal: the latest stays", async () => {
    const r = await told({ routine: { where: { upsert: [{ ...packed }, { ...packed, where: "out", weekdays: ["Mon", "Tue"] }] } } }, { routine: { where: { remove: ["son-lunch"] } } }, {});
    expect(r.where.map((w) => `${w.id} ${w.where}`)).toEqual(["son-lunch-2 out"]);
  });

  it("a saved where item with no id is replaced too, matched by person, meal and days", () => {
    const base = { tree: [], weights: {}, bars: {} } as any;
    const old = { who: "son", meal: "Lunch", weekdays: WEEKDAYS, where: "home" as const };
    const before = { ...base, routine: { meals: [], where: [old], cooks: [], words: [] } };
    const read = { ...base, routine: { meals: [], where: [old, { ...packed }], cooks: [], words: [] } };
    const out = keepWhatWasSaid(before, read, {});
    expect(out.routine?.where?.remove).toEqual(["son|lunch|home"]);
  });
});

describe("a status that is not cooked comes from the family's words for that day", () => {
  const plan = async (dates: string[], routine: object) => {
    const answer = (first: boolean) => (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => first
      ? { id: `${m[1]}|${m[2]}`, status: "order_in", dishes: [], plates: [] }
      : { id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Idli"], plates: [{ who: "son", dishes: ["Idli"] }] }) });
    const model = fakeModel({ plan: [answer(true), answer(false)], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => new Date(`${dates[0]}T10:00:00+05:30`) });
    const s = k.planner.week.households.load();
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...s, household: { ...s.household, tree, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [], ...routine } }, setup: { ...emptySetup(), answered: all } }, "test");
    await k.op("plan", { from: dates[0], days: dates.length });
    const again = model.calls.filter((c) => c.purpose === "plan")[1]?.user.split("Your last answer")[1] ?? "";
    return { again, status: k.planner.week.plans.list(dates[0], dates[0])[0]?.status };
  };

  it("Monday dinner ordered in, when the family's words name only Sundays, is asked again (family-b, 8 Dec)", async () => {
    const r = await plan(["2026-12-14"], { words: ["On Sundays, dinner is almost always eaten outside or ordered from outside"] });
    expect(r.again).toContain("2026-12-14|Dinner");
    expect(r.status).toBe("cook");
  });

  it("the same status stands where the words name that weekday, or a word names no day; a slot's off day is never asked", async () => {
    expect((await plan(["2026-12-13"], { words: ["On Sundays, dinner is ordered from outside"] })).again).not.toContain("2026-12-13|Dinner");
    expect((await plan(["2026-12-14"], { words: ["We order in now and then"] })).again).toBe("");
    const off = await plan(["2026-12-13"], { meals: [{ name: "Dinner", off: [{ weekdays: ["Sun"], how: "order_in" }] }] });
    expect(off.again).not.toContain("2026-12-13|Dinner");
  });

  it("a dated need (everyone out on the 14th for a wedding dinner) keeps eat_out that day", async () => {
    const wedding = { id: "wedding", text: "All out on the 14th for a wedding dinner", meals: ["Dinner"], from: "2026-12-14", to: "2026-12-14", hard: false, said: { quote: "we're all out on the 14th for a wedding dinner" } };
    const withNeed = tree.map((n) => (n.id === "household" ? { ...n, needs: [wedding] } : n));
    const answer = (req: ModelRequest) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m) => ({ id: `${m[1]}|${m[2]}`, status: "eat_out", dishes: [], plates: [] })) });
    const model = fakeModel({ plan: [answer], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: () => new Date("2026-12-14T10:00:00+05:30") });
    const s = k.planner.week.households.load();
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
    k.planner.week.households.save({ ...s, household: { ...s.household, tree: withNeed as never, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } }, setup: { ...emptySetup(), answered: all } }, "test");
    await k.op("plan", { from: "2026-12-14", days: 1 });
    const again = model.calls.filter((c) => c.purpose === "plan")[1]?.user.split("Your last answer")[1] ?? "";
    expect(again).not.toContain("2026-12-14|Dinner");
  });
});


describe("a read missing its non-essential fields is still a read", () => {
  it("touches, answered, saved and plan_ok default instead of dropping the family's message (family-b, 8 Dec)", async () => {
    expect((READ_SCHEMA as { required?: string[] }).required ?? []).toEqual([]);
    const k = await boot({ model: fakeModel({ read: [{ routine: { where: { upsert: [{ id: "son-breakfast", who: "son", meal: "Breakfast", weekdays: WEEKDAYS, where: "packed" }] } } }] }), now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    const r = await k.op("tell", { lines: [{ text: "Chirag's tiffin is one side of the breakfast", who: "Jaya", relation: "self" }] });
    expect(r.ok).toBe(true);
    expect(k.planner.week.households.load().household.routine.where.map((w) => `${w.who} ${w.meal} ${w.where}`)).toContain("son Breakfast packed");
  });
});

// Final review I4: the read wrote Chirag's snack box `for: ["Chirag"]` (his name, not his node `son`), and nobody ate it: the slot
// was there and nothing was planned, the very bug of "Chirag's snack box missing".
describe("a box's `for` holds a name", () => {
  it("old data `for: [\"Chirag\"]` is read as Chirag (node son): he eats the snack box, nobody else", () => {
    expect(presentAt(tree, [], "2026-12-14", "Snack box", [{ name: "Snack box", for: ["Chirag"] }]).map((e) => e.who)).toEqual(["son"]);
  });

  it("a `for` that is no one in the household keeps the box visible: everyone at the meal eats it, never no one", () => {
    expect(presentAt(tree, [], "2026-12-14", "Snack box", [{ name: "Snack box", for: ["Kunal"] }]).map((e) => e.who)).toEqual(["self", "husband", "son"]);
  });

  it("\"Chirag also takes a snack box to his school\" saved with `for: [\"Chirag\"]` is kept as his node id", async () => {
    const read = { touches: [], answered: [], skipped: [], saved: ["a snack box for Chirag"], partly: [], plan_ok: false, question: null,
      routine: { slots: { upsert: [{ name: "Snack box", for: ["Chirag"], weekdays: WEEKDAYS }] } } };
    const k = await boot({ model: fakeModel({ read: [read] }), now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    await k.op("tell", { lines: [{ text: "Chirag also takes a snack box to his school, which is different from what we eat in breakfast", who: "Navi", relation: "husband" }] });
    const box = k.planner.week.households.load().household.routine.meals.find((m) => m.name === "Snack box");
    expect(box?.for).toEqual(["son"]);
  });

  it("a `for` saved with no one the household holds is saved without it (the box is the family's)", async () => {
    const read = { touches: [], answered: [], skipped: [], saved: ["a snack box"], partly: [], plan_ok: false, question: null,
      routine: { slots: { upsert: [{ name: "Snack box", for: ["Kunal"], weekdays: WEEKDAYS }] } } };
    const k = await boot({ model: fakeModel({ read: [read] }), now: () => NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree } }, "test");
    await k.op("tell", { lines: [{ text: "we also make a snack box", who: "Navi", relation: "husband" }] });
    const box = k.planner.week.households.load().household.routine.meals.find((m) => m.name === "Snack box");
    expect(box).toBeTruthy();
    expect(box?.for ?? []).toEqual([]);
  });
});
