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
  it("live 28 Dec: \"And protein packed dinner\" read as a wish only: dinner is in the first plan", async () => {
    const h = await home(["Lunch", "Breakfast"], { answered: REST },
      [{ touches: [], answered: ["familyBreakfast", "familyLunch", "familyDinner"], saved: [], needs: { upsert: [{ node: "household", text: "protein packed dinner", meals: ["Dinner"], hard: false }] } }]);
    await h.k.op("tell", { lines: [{ text: "And protein packed dinner", who: "Riya" }] });
    expect(h.slots().map((m) => m.name)).toContain("Dinner");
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

describe("the first plan is made, the setup's last questions are still open: messages come as lines", () => {
  const upsert = (x: object) => [{ touches: [], answered: [], saved: [], needs: { upsert: [{ node: "riya", text: "something light", meals: ["Evening snack"], hard: false, ...x }] } }];
  const open = { answered: [...REST, "familyBreakfast", "familyLunch", "familyDinner"], firstPlan: { from: "2026-12-28", to: "2026-12-30" } };
  it("live 30 Dec: a snack for today is planned at once, today only, and told to the Butler", async () => {
    const h = await home(["Breakfast", "Lunch", "Dinner"], open, upsert({ from: "2026-12-28", to: "2026-12-28" }));
    const r = await h.k.op("tell", { lines: [{ text: "I want a light evening snack today", who: "Riya" }] });
    expect(r.added).toEqual([expect.objectContaining({ meal: "Evening snack", days: "2026-12-28", for: "Riya", first: { date: "2026-12-28", dishes: ["Poha"] } })]);
    expect(h.days("Evening snack")).toEqual(["2026-12-28"]);
  });
  it("with no day it is every day", async () => {
    const h = await home(["Breakfast", "Lunch", "Dinner"], open, upsert({}));
    const r = await h.k.op("tell", { lines: [{ text: "I want something light for evening snack", who: "Riya" }] });
    expect(r.added[0]).toMatchObject({ meal: "Evening snack", days: "every day" });
    expect(h.days("Evening snack")).toHaveLength(7);
    // Live 30 Dec: only the new meal; the other meals' days still wait for the OK to the first plan.
    expect(h.names()).toEqual(["Evening snack"]);
  });
});

describe("a snack one person asked for today, then wished for by others", () => {
  const today = async () => {
    const h = await home(["Breakfast", "Lunch", "Dinner"], setupDone);
    await h.k.op("update_plan", { change: "a light snack today", meals: [{ date: "2026-12-28", meal: "Evening snack" }] });
    await h.k.op("tell", { who: "Riya", meals: ["Evening snack"], what: "something light", kind: "wish" });
    return h;
  };
  it("live 30 Dec: \"we all want it every day\" makes it everyone's", async () => {
    const read = [{ touches: [], answered: [], saved: [], needs: { upsert: [{ node: "riya", text: "something light", meals: ["Evening snack"], hard: false, from: "2026-12-28", to: "2026-12-28" }] } },
      { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "household", text: "something light", meals: ["Evening snack"], hard: false }] } }];
    const h = await home(["Breakfast", "Lunch", "Dinner"], { answered: [...REST, "familyBreakfast", "familyLunch", "familyDinner"], firstPlan: { from: "2026-12-28", to: "2026-12-30" } }, read);
    await h.k.op("tell", { lines: [{ text: "I want a light evening snack today", who: "Riya" }] });
    expect(h.slots().find((m) => m.name === "Evening snack")).toMatchObject({ for: ["riya"], dates: ["2026-12-28"] });
    const r = await h.k.op("tell", { lines: [{ text: "We all want something light for evening snack every day", who: "Riya" }] });
    expect(r.added[0]).toMatchObject({ days: "every day", for: "everyone" });
    expect(h.slots().find((m) => m.name === "Evening snack")?.for ?? []).toEqual([]);
  });
  it("a snack added for a day for nobody in particular stays everyone's", async () => {
    expect((await today()).slots().find((m) => m.name === "Evening snack")?.for ?? []).toEqual([]);
  });
});

describe("after the setup", () => {
  it("\"I want something light for evening snack\": every day, for that person, planned now and told to the Butler", async () => {
    const h = await home(["Breakfast", "Lunch", "Dinner"], setupDone);
    const r = await h.k.op("tell", { who: "Riya", meals: ["Evening snack"], what: "something light", kind: "wish" });
    expect(r.added).toEqual([expect.objectContaining({ meal: "Evening snack", days: "every day", time: "17:00", for: "Riya", first: { date: "2026-12-28", dishes: ["Poha"] } })]);
    expect(r.added_say).toContain("Ask nothing");
    expect(h.days("Evening snack")).toHaveLength(7);
  });

  it("\"for us\" is the whole family's; \"no evening snack\" adds nothing; \"snack\" is the Evening snack they have", async () => {
    const us = await home(["Breakfast", "Lunch", "Dinner"], setupDone);
    expect((await us.k.op("tell", { who: "family", meals: ["Evening snack"], what: "something light", kind: "wish" })).added[0].for).toBe("everyone");
    expect((await us.k.op("tell", { who: "family", meals: ["Snack"], what: "fruit", kind: "wish" })).added).toBeUndefined();
    expect(us.slots()).toHaveLength(4);
    const no = await home(["Breakfast", "Lunch", "Dinner"], setupDone);
    expect((await no.k.op("tell", { who: "family", meals: ["Evening snack"], what: "evening snack", kind: "never" })).added).toBeUndefined();
    expect(no.slots()).toHaveLength(3);
  });

  it("\"a light snack today\": today only", async () => {
    const h = await home(["Breakfast", "Lunch", "Dinner"], setupDone);
    const r = await h.k.op("update_plan", { change: "a light snack today", meals: [{ date: "2026-12-28", meal: "Evening snack" }] });
    expect(r.ok).toBe(true);
    expect(h.days("Evening snack")).toEqual(["2026-12-28"]);
    expect(h.slots().find((m) => m.name === "Evening snack")?.dates).toEqual(["2026-12-28"]);
  });

  it("a dinner-only family asking for breakfast later gets it, every day or for the one day named", async () => {
    const only = { ...setupDone, answered: [...REST, "familyDinner"], skipped: ["familyBreakfast", "familyLunch"] };
    const daily = await home(["Dinner"], only);
    const r = await daily.k.op("tell", { who: "family", meals: ["Breakfast"], what: "something light", kind: "wish" });
    expect(r.added.map((a: { meal: string }) => a.meal)).toEqual(["Breakfast"]);
    expect(daily.days("Breakfast").length).toBeGreaterThanOrEqual(6);
    expect(daily.load().setup.skipped).toEqual(["familyLunch"]);
    expect(daily.names()).not.toContain("Lunch");
    const once = await home(["Dinner"], only);
    await once.k.op("update_plan", { change: "poha for breakfast tomorrow", meals: [{ date: "2026-12-29", meal: "Breakfast" }] });
    expect(once.days("Breakfast")).toEqual(["2026-12-29"]);
  });
});
