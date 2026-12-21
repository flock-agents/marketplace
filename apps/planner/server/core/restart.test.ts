// Starting the setup again (family-a, 8 Dec): after the first plan Jaya said "lets start the meal planning from start" and "do
// the meal planning setup again"; the Butler answered "The setup's already saved". The read says setup_restart; code reopens the
// setup with a review of what is saved, keeps what the family told us, and plans a fresh week at the end.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { READ_SCHEMA, READ_SYSTEM } from "./read";
import { QUESTIONS, AFTER_PLAN } from "../setupQuestions";
import { fakeModel } from "./fakeModel.fixture";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { FIRST_PLAN_DAYS, firstPlanStart, restartSetup, REVIEW_ID, setupStatus, SETUP_OFFER } from "./setup";

const NOW = new Date("2026-12-08T10:00:00+05:30");
const quiet = (extra: object = {}) => ({ touches: [], answered: [], skipped: [], saved: [], partly: [], plan_ok: false, question: null, ...extra });
const JAYA = (text: string, n = 1) => ({ id: `${NOW.getTime() + n * 60_000}-e${n}`, who: "Jaya", relation: "self", text });
const ASKED = QUESTIONS.filter((q) => !AFTER_PLAN.has(q.id) && q.id !== "familyBreakfast").map((q) => q.id);

const household = () => ({ ...emptyHousehold(),
  tree: [...emptyHousehold().tree, { id: "navi", kind: "person", name: "Navi", parent: "household", about: [], presence: { usuallyHome: true }, said: [],
    needs: [{ id: "veg", text: "vegetarian", meals: [], hard: true, said: { quote: "vegetarian" } }] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], words: [],
    cooks: [{ cook: "Sunita", days: "Mon to Sat", at: "07:00", meals: ["Lunch"], time: "an hour", paid: true }] } });
const FIRST_DONE = { firstPlan: { from: "2026-12-02", to: "2026-12-08" }, feedbackAt: "2026-12-07T09:00:00Z", settledAt: "2026-12-07T09:00:00Z" };
const setupOf = (extra: Partial<Stored["setup"]> = {}): Stored => ({ household: household() as never,
  setup: { ...emptySetup(), answered: [...ASKED, "prepHabit", "special", "apps"], skipped: ["prepHabit", "familyBreakfast"], ...FIRST_DONE, ...extra } });
const status = (stored: Stored) => setupStatus({ stored, facts: { people: [], cookName: null, hasCook: false }, apps: { named: [], connected: [] }, now: NOW });

async function boots(read: object[], setup: Partial<Stored["setup"]> = {}) {
  const model = fakeModel({ read });
  const k = await boot({ model, now: () => NOW });
  k.planner.week.households.save(setupOf(setup), "test");
  return { k, model, load: () => k.planner.week.households.load() };
}

describe("start the setup again", () => {
  it("\"lets start the meal planning from start\" restarts the setup and reads back what is saved, never \"already saved\"", async () => {
    const { k, load } = await boots([quiet({ setup_restart: true })]);
    const before = load().household;
    const r = await k.op("tell", { lines: [JAYA("lets start the meal planning from start")] });
    const { setup, household: after } = load();
    expect(setup.review).toBeTruthy();
    expect(setup.firstPlan ?? null).toBeNull();
    expect(setup.feedbackAt ?? null).toBeNull();
    expect(setup.settledAt ?? null).toBeNull();
    expect(setup.offer ?? null).toBeNull();
    expect(setup.paused).toBe(false);
    expect(setup.skipped).toEqual(["familyBreakfast"]);
    expect(after.tree).toEqual(before.tree);
    expect(after.routine.cooks).toEqual(before.routine.cooks);
    const s = status(load());
    expect(s.step.do).toBe("review");
    const known = (s.step as { known: string[] }).known;
    expect(known.some((l) => l.includes("Sunita"))).toBe(true);
    expect(known).toContain("Breakfast: not planned");
    expect(s.stage).toBe("asking");
    expect(JSON.stringify(r)).not.toMatch(/already saved/i);
    const focus = (await k.op("status")).focus as string;
    expect(focus).not.toMatch(/already saved/i);
    expect(focus).toContain("What's wrong or missing?");
    expect(focus).toContain("Sunita");
  });

  // Final review C1 (e2e-1208 turn 1): "lets start the meal planning from start" came back with "Removed:" for ~30 needs, dad's
  // hard "No eggs or mushrooms" among them, and an "Updated the plan" from the cut-down household on the same turn.
  it("a restart removes nothing the family saved (the read's and the check's removals alike) and plans nothing that turn", async () => {
    const restart = quiet({ setup_restart: true, needs: { remove: ["veg"] }, routine: { cooks: { remove: ["Sunita"] }, words: { remove: ["x"] } },
      tree: { remove: ["navi"] }, touches: [{ date: "2026-12-09", meal: "Dinner", want: "start fresh" }] });
    const model = fakeModel({ read: [restart] });
    const k = await boot({ model, now: () => NOW });
    k.planner.week.households.save(setupOf(), "test");
    const rows = ["2026-12-09", "2026-12-10"].map((date) => ({ date, slot: "Dinner", dishes: [{ name: "Roti" }, { name: "Dal" }] }));
    k.plan(rows);
    const load = () => k.planner.week.households.load();
    const before = load().household;
    const planBefore = JSON.stringify(k.planner.week.plans.list("2026-12-09", "2026-12-10").map((m) => [m.date, m.meal, m.dishes]));
    const r = await k.op("tell", { lines: [JAYA("lets start the meal planning from start")] });
    const after = load().household;
    expect(after.tree.find((n) => n.id === "navi")?.needs.map((n) => n.text)).toEqual(["vegetarian"]);
    expect(after.routine.cooks).toEqual(before.routine.cooks);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-09", "2026-12-10").map((m) => [m.date, m.meal, m.dishes]))).toBe(planBefore);
    expect(model.purposes()).not.toContain("plan");
    expect(model.purposes().filter((p) => p === "plan").length).toBeLessThanOrEqual(1);
    expect(JSON.stringify(r)).not.toMatch(/Removed|Updated the plan/);
    expect(load().setup.review).toBeTruthy();
  });

  it("\"do the meal planning setup again\" while the quick-plan offer is open closes the offer and reviews", async () => {
    const { k, load } = await boots([quiet({ setup_restart: true })], { firstPlan: null, feedbackAt: null, settledAt: null, offer: new Date(NOW.getTime() - 3_600_000).toISOString(), answered: [] });
    expect(status(load()).step.do).toBe("offered");
    await k.op("tell", { lines: [JAYA("do the meal planning setup again")] });
    expect(load().setup.offer ?? null).toBeNull();
    expect(load().setup.paused).toBe(false);
    expect(status(load()).step.do).toBe("review");
    expect(SETUP_OFFER).toBeTruthy();
  });

  it("the review reply closes it (not as an answered question), then unasked questions, then the first plan", async () => {
    const { k, load } = await boots([quiet({ setup_restart: true }), quiet(), quiet()], { answered: ASKED.filter((id) => id !== "familyLunch").concat("prepHabit", "special", "apps") });
    await k.op("tell", { lines: [JAYA("lets start the meal planning from start")] });
    await k.op("status"); // the review is handed out
    expect(load().setup.handedOut).toContain(REVIEW_ID);
    await k.op("tell", { lines: [JAYA("the cook comes at 8 not 7", 2)] });
    expect(load().setup.review ?? null).toBeNull();
    expect(load().setup.answered).not.toContain(REVIEW_ID);
    const ask = status(load()).step;
    expect(ask.do).toBe("ask");
    expect((ask as { ids: string[] }).ids).toEqual(expect.arrayContaining(["familyLunch"]));
    expect(load().setup.answered).not.toContain("familyLunch");
    await k.op("tell", { lines: [JAYA("lunch is dal chawal", 3)] });
    // Once none is open: the first plan, 3 days (owner, 10 Dec).
    k.planner.week.households.save({ ...load(), setup: { ...load().setup, answered: [...ASKED, "prepHabit", "special", "apps"] } }, "test");
    expect(status(load()).step).toEqual({ do: "first_plan", from: firstPlanStart(NOW).day, days: FIRST_PLAN_DAYS });
  });

  it("a restart line answers no open question: the handed-out ask is still asked later", async () => {
    const { k, load } = await boots([quiet({ setup_restart: true }), quiet()], { answered: ASKED.filter((id) => id !== "familyLunch").concat("prepHabit", "special", "apps"),
      handedOut: ["familyLunch"], handedAt: { familyLunch: new Date(NOW.getTime() - 3_600_000).toISOString() } });
    await k.op("tell", { lines: [JAYA("start over")] });
    expect(load().setup.answered).not.toContain("familyLunch");
    await k.op("status");
    await k.op("tell", { lines: [JAYA("all fine", 2)] });
    expect(load().setup.review ?? null).toBeNull();
    const step = status(load()).step as { do: string; ids: string[] };
    expect(step.do).toBe("ask");
    expect(step.ids).toContain("familyLunch");
  });

  it("restartSetup keeps answered, questions, chat and read; clears the plan state and the ask counts; keeps only meal skips", () => {
    const s = { ...emptySetup(), answered: ["special"], read: ["a"], chat: [{ who: "Jaya", text: "hi" }], skipped: ["prepHabit", "familyDinner", "childName"], offer: "x", paused: true, doneAt: "d", asks: { special: { n: 1 } }, ...FIRST_DONE };
    const r = restartSetup(s, "2026-12-08T04:30:00Z");
    expect(r).toMatchObject({ review: "2026-12-08T04:30:00Z", firstPlan: null, feedbackAt: null, settledAt: null, offer: null, paused: false, doneAt: null,
      skipped: ["familyDinner"], answered: ["special"], read: ["a"], chat: s.chat, asks: {} });
  });

  it("a plan made again after a restart replaces that week's rows, never doubling them", async () => {
    const { k } = await boots([]);
    const week = ["2026-12-09", "2026-12-10"];
    const rows = (dish: string) => week.flatMap((date) => ["Breakfast", "Lunch", "Dinner"].map((slot) => ({ date, slot, dishes: [{ name: dish }] })));
    k.plan(rows("Poha")); k.plan(rows("Upma"));
    const list = k.planner.week.plans.list("2026-12-09", "2026-12-10");
    for (const meal of ["Breakfast", "Lunch", "Dinner"]) expect(list.filter((m) => m.meal === meal)).toHaveLength(2);
    expect(list.flatMap((m) => m.dishes)).not.toContain("Poha");
  });

  it("the read says when the setup is over, and stays false for changing a dish or planning a day again", () => {
    expect((READ_SCHEMA as any).properties.setup_restart).toBeDefined();
    expect(READ_SYSTEM).toContain("setup_restart");
    expect(READ_SYSTEM).toContain("change Saturday's dinner");
    expect(READ_SYSTEM).toContain("plan tomorrow again");
  });
});
