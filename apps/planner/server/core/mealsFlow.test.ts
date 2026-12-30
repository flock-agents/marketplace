// The two meal rules through the app's own operations (owner, 29 Dec; live 28 Dec: dinner was asked for and never planned).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { ModelRequest } from "../model";

const NOW = () => new Date("2026-12-28T10:00:00+05:30"); // Monday 10:00
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!);
const asked = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
const person = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [] });
const TREE = [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }, person("riya", "Riya"), person("dev", "Dev")];
const REST = ["whoCooks", "cook", "otherDays", "roles", "lunchWhere", "childSame", "childMeals", "apps", "connectLater"];
const PAST = { from: "2026-12-21", to: "2026-12-23" };

async function home(meals: string[], setup: object, read: object[] = []) {
  const model = fakeModel({ read: read as never, plan: Array(6).fill(asked), reply: Array(6).fill({ message: "", question: "" }) });
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: { ...s.household, tree: TREE, routine: { meals: meals.map((name) => ({ name })), where: [], cooks: [], words: [] } } as never,
    setup: { ...s.setup, ...setup } }, "test");
  const load = () => k.planner.week.households.load();
  const plan = () => k.planner.week.plans.list("2026-12-28", "2027-01-03").filter((m) => m.dishes.length);
  return { k, load, slots: () => load().household.routine.meals, days: (meal: string) => plan().filter((m) => m.meal === meal).map((m) => m.date), names: () => [...new Set(plan().map((m) => m.meal))].sort() };
}
const setupDone = { answered: [...REST, "familyBreakfast", "familyLunch", "familyDinner"], firstPlan: PAST, feedbackAt: "2026-12-24T05:00:00Z", settledAt: "2026-12-24T05:00:00Z", grocery: { askedAt: "2026-12-24T05:00:00Z" } };

describe("during the setup", () => {
  it("live 28 Dec: \"And protein packed dinner\" read as a wish only: dinner is still in the first plan", async () => {
    const h = await home(["Lunch", "Breakfast"], { answered: REST },
      [{ touches: [], answered: ["familyBreakfast", "familyLunch", "familyDinner"], saved: [], needs: { upsert: [{ node: "household", text: "protein packed dinner", meals: ["Dinner"], hard: false }] } }]);
    await h.k.op("tell", { lines: [{ text: "And protein packed dinner", who: "Riya" }] });
    await h.k.op("plan", {});
    expect(h.names()).toEqual(["Breakfast", "Dinner", "Lunch"]);
  });

  it("a meal nobody mentioned is planned too", async () => {
    const h = await home(["Lunch"], { answered: [...REST, "familyBreakfast", "familyLunch", "familyDinner"] });
    await h.k.op("plan", {});
    expect(h.names()).toEqual(["Breakfast", "Dinner", "Lunch"]);
  });

  it("only dinner asked for: only dinner is planned", async () => {
    const h = await home([], { answered: [...REST, "familyDinner"], skipped: ["familyBreakfast", "familyLunch"] });
    await h.k.op("plan", {});
    expect(h.names()).toEqual(["Dinner"]);
  });
});

const SNACK = "Evening snack";
/** The Butler's second call: the days tell gave it. */
const planIt = (h: Awaited<ReturnType<typeof home>>, r: { added: { to_plan: { date: string; meal: string }[] }[] }, change = "something light") =>
  h.k.op("update_plan", { change, meals: r.added.flatMap((a) => a.to_plan) });

describe("the first plan is made, the setup's last questions are still open: messages come as lines", () => {
  const read = (slot: object, need: object = {}) => ({ touches: [], answered: [], saved: [], routine: { slots: { upsert: [{ name: SNACK, time: "17:00", ...slot }] } },
    needs: { upsert: [{ node: "riya", text: "something light", meals: [SNACK], hard: false, ...need }] } });
  const open = { answered: [...REST, "familyBreakfast", "familyLunch", "familyDinner"] };
  const planned = async (reads: object[]) => { const h = await home(["Breakfast", "Lunch", "Dinner"], open, reads); await h.k.op("plan", {}); return h; };
  it("live 30 Dec: a snack for today is saved, told to the Butler as not planned, and planned by its next call", async () => {
    const h = await planned([read({ for: ["riya"], dates: ["2026-12-28"] }, { from: "2026-12-28", to: "2026-12-28" })]);
    const r = await h.k.op("tell", { lines: [{ text: "I want a light evening snack today", who: "Riya" }] });
    expect(r.added).toEqual([{ meal: SNACK, days: "2026-12-28", time: "17:00", for: "Riya", to_plan: [{ date: "2026-12-28", meal: SNACK }] }]);
    expect(h.days(SNACK)).toEqual([]);
    await planIt(h, r);
    expect(h.days(SNACK)).toEqual(["2026-12-28"]);
  });
  it("with no day it is every day, planned for the days the plan covers; the other meals' days still wait for the OK", async () => {
    const h = await planned([read({ for: ["riya"] })]);
    const before = h.days("Dinner");
    const r = await h.k.op("tell", { lines: [{ text: "I want something light for evening snack", who: "Riya" }] });
    expect(r.added[0]).toMatchObject({ days: "every day", for: "Riya" });
    await planIt(h, r);
    expect(h.days(SNACK)).toEqual(before);
    expect(h.days("Dinner")).toEqual(before);
  });
  it("live 30 Dec: one person's snack for today, then \"we all want it every day\": everyone's, every day", async () => {
    const h = await planned([read({ for: ["riya"], dates: ["2026-12-28"] }), read({ for: ["household"], weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], dates: [] }, { node: "household" })]);
    await planIt(h, await h.k.op("tell", { lines: [{ text: "I want a light evening snack today", who: "Riya" }] }));
    const r = await h.k.op("tell", { lines: [{ text: "We all want something light for evening snack every day", who: "Riya" }] });
    expect(r.added[0]).toMatchObject({ days: "every day", for: "everyone" });
    expect(r.added[0].to_plan.map((t: { date: string }) => t.date)).not.toContain("2026-12-28");
    await planIt(h, r);
    expect(h.days(SNACK)).toEqual(h.days("Dinner"));
  });
});

describe("after the setup", () => {
  const home7 = async (more = setupDone) => { const h = await home(["Breakfast", "Lunch", "Dinner"], more); await h.k.op("plan", { from: "2026-12-28", days: 7 }); return h; };
  it("\"I want something light for evening snack\": tell saves it for that person and plans nothing; update_plan plans only it", async () => {
    const h = await home7(), dinners = h.days("Dinner");
    const r = await h.k.op("tell", { who: "Riya", meals: [SNACK], what: "something light", kind: "wish" });
    expect(r.added[0]).toMatchObject({ meal: SNACK, days: "every day", time: "17:00", for: "Riya" });
    expect(r.added[0].to_plan).toHaveLength(7);
    expect(r.added_say).toContain("planner_update_plan");
    expect(h.days(SNACK)).toEqual([]);
    const done = await planIt(h, r);
    expect(done.facts.changed).toHaveLength(7);
    expect(h.days(SNACK)).toHaveLength(7);
    expect(h.days("Dinner")).toEqual(dinners);
  });

  it("\"for us\" is the whole family's; a never adds nothing; \"snack\" is the Evening snack they have", async () => {
    const us = await home7();
    expect((await us.k.op("tell", { who: "family", meals: [SNACK], what: "something light", kind: "wish" })).added[0].for).toBe("everyone");
    expect((await us.k.op("tell", { who: "family", meals: ["Snack"], what: "fruit", kind: "wish" })).added).toBeUndefined();
    expect(us.slots()).toHaveLength(4);
    const no = await home7();
    expect((await no.k.op("tell", { who: "family", meals: [SNACK], what: "evening snack", kind: "never" })).added).toBeUndefined();
    expect(no.slots()).toHaveLength(3);
  });

  it("\"no onion snack in the evening\" sent as a wish is a wish for a snack", async () => {
    const h = await home7();
    expect((await h.k.op("tell", { who: "family", meals: [SNACK], what: "no onion snack", kind: "wish" })).added[0].meal).toBe(SNACK);
  });

  it("\"a light snack today\": today only", async () => {
    const h = await home7();
    const r = await h.k.op("update_plan", { change: "a light snack today", meals: [{ date: "2026-12-28", meal: SNACK }] });
    expect(r.ok).toBe(true);
    expect(h.days(SNACK)).toEqual(["2026-12-28"]);
    expect(h.slots().find((m) => m.name === SNACK)?.dates).toEqual(["2026-12-28"]);
  });

  it("a dinner-only family asking for breakfast later gets it, every day or for the one day named", async () => {
    const only = { ...setupDone, answered: [...REST, "familyDinner"], skipped: ["familyBreakfast", "familyLunch"] };
    const daily = await home(["Dinner"], only);
    await daily.k.op("plan", { from: "2026-12-28", days: 7 });
    const r = await daily.k.op("tell", { who: "family", meals: ["Breakfast"], what: "something light", kind: "wish" });
    expect(r.added.map((a: { meal: string }) => a.meal)).toEqual(["Breakfast"]);
    await planIt(daily, r);
    expect(daily.days("Breakfast").length).toBeGreaterThanOrEqual(6);
    expect(daily.load().setup.skipped).toEqual(["familyLunch"]);
    expect(daily.names()).not.toContain("Lunch");
    const once = await home(["Dinner"], only);
    await once.k.op("update_plan", { change: "poha for breakfast tomorrow", meals: [{ date: "2026-12-29", meal: "Breakfast" }] });
    expect(once.days("Breakfast")).toEqual(["2026-12-29"]);
  });
});
