// After the first plan, everything is dynamic (owner, 19 Dec): no answer to a family message carries plan text to send or asks
// Flock to post it. The Butler is given what happened as facts (`facts`, with `facts_say`) and answers in its own words; only
// the planner's own grocery question still goes as written, alone in `message` with post_message. The first plan, and any plan
// made before it, stay as written.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import type { Stored } from "./householdStore";
import { factsSay, UPDATE_SAY, SEND_PLAN } from "./routes";
import { GROCERY_DUE } from "../setupFocus";
import { namedLeftOut, PLAN_FITS, restPlanned } from "./cycle";
import { FIRST_PLAN_CLOSE } from "./keep";

const NOW = () => new Date("2026-12-01T10:00:00");
const plate = (dishes: string[]) => [{ who: "household", dishes }];
const meal = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: plate(dishes) });
const HOUSEHOLD = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] },
    { id: "riya", kind: "person", name: "Riya", parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const WEEK: PlannedMeal[] = ["2026-12-02", "2026-12-03", "2026-12-04"].flatMap((d) => [
  meal(d, "Breakfast", ["Poha"]), meal(d, "Lunch", ["Chapati", "Aloo gobi"]), meal(d, "Dinner", ["Chapati", "Lauki sabzi"])]);
/** A first plan whose setup week is behind them (nothing of the setup left), and the 3-day first plan just sent. */
const PAST_WEEK = { from: "2026-11-24", to: "2026-11-26" };
const THIS_WEEK = { from: "2026-12-02", to: "2026-12-04" };
/** The grocery question already asked, so a test is about the answer alone. */
const ASKED = { grocery: { askedAt: "2026-11-25T05:00:00.000Z" } };

async function home(model: ReturnType<typeof fakeModel>, setup: Partial<Stored["setup"]> = { firstPlan: PAST_WEEK, ...ASKED }) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSEHOLD as never, setup: { ...stored.setup, ...setup } }, "test");
  k.planner.week.plans.save(WEEK, "app");
  return k;
}
const noText = (r: any) => { expect(r.message ?? null).toBeNull(); expect(r.post_message).toBeUndefined(); expect(r.messages).toBeUndefined(); };

// Owner, 21 Dec 2026: the Butler calls update_plan straight away with the family's request and the dated meals it names; no read.
describe("a change after the first plan: update_plan, facts, never the plan sent", () => {
  it("changes only the meals named, with no read and no reply call; answers the changed meal as facts", async () => {
    const curd = meal("2026-12-03", "Dinner", ["Curd rice"]);
    const model = fakeModel({ plan: [{ meals: [curd] }] });
    const k = await home(model);
    const done = await k.op("update_plan", { change: "Curd rice at Thursday's dinner", meals: [{ date: "2026-12-03", meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    noText(done);
    expect(model.purposes()).toEqual(["plan"]);
    // The plan call is given only the meal named, with the family's words.
    expect(model.calls[0]!.user).toContain(`What the family asked now, about the meals listed to plan: "Curd rice at Thursday's dinner"`);
    expect([...model.calls[0]!.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1])).toEqual(["2026-12-03|Dinner"]);
    expect(done.facts.changed).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Dinner", dishes: "Curd rice" }]);
    expect(done.facts.meals).toBeUndefined();
    expect(done.facts_say).toBe(factsSay() + UPDATE_SAY);
    expect(JSON.stringify(done)).not.toContain("send_to");
    expect(done.kept).toBeUndefined();
  });

  it("a meal named in lower case is the same meal", async () => {
    const k = await home(fakeModel({ plan: [{ meals: [meal("2026-12-03", "Dinner", ["Curd rice"])] }] }));
    const done = await k.op("update_plan", { change: "curd rice on Thursday", meals: [{ date: "2026-12-03", meal: "dinner" }] });
    expect(done.facts.changed).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Dinner", dishes: "Curd rice" }]);
  });

  it("a request the plan already fits: no message, the fit as a fact", async () => {
    const model = fakeModel({ plan: [{ meals: [meal("2026-12-03", "Dinner", ["Chapati", "Lauki sabzi"])] }] });
    const k = await home(model);
    const done = await k.op("update_plan", { change: "something light on Thursday night", meals: [{ date: "2026-12-03", meal: "Dinner" }] });
    noText(done);
    expect(done.facts.notes).toContain(PLAN_FITS);
  });

  it("a meal named that is past or not planned is said as not changed, and nothing is planned for it", async () => {
    const model = fakeModel({});
    const k = await home(model);
    const done = await k.op("update_plan", { change: "pasta on the 20th", meals: [{ date: "2026-12-20", meal: "Dinner" }, { date: "2026-11-30", meal: "Dinner" }] });
    expect(done.ok).toBe(true);
    expect(done.facts.notes).toEqual([namedLeftOut({ date: "2026-12-20", meal: "Dinner" }, "not planned"), namedLeftOut({ date: "2026-11-30", meal: "Dinner" }, "past")]);
    expect(model.purposes()).toEqual([]);
  });

  it("the request and its meals are required: no meal named is refused, never guessed", async () => {
    const k = await home(fakeModel({}));
    const none = await k.op("update_plan", { change: "something lighter" });
    expect(String(none.error ?? none.reason ?? JSON.stringify(none))).toMatch(/meals/);
    const words = await k.op("update_plan", { meals: [{ date: "2026-12-03", meal: "Dinner" }] });
    expect(String(words.error ?? words.reason ?? JSON.stringify(words))).toMatch(/change/);
  });

  it("update_plan failing: the reason as a fact, never a `say` to send", async () => {
    const k = await home(fakeModel({}));
    const done = await k.op("update_plan", { change: "Curd rice at Thursday's dinner", meals: [{ date: "2026-12-03", meal: "Dinner" }] });
    expect(done.ok).toBe(false);
    expect(done.say).toBeUndefined();
    expect(done.facts.failed).toMatch(/couldn't update the plan/);
    expect(done.facts_say).toBe(factsSay());
  });
});

describe("a question about the plan after the first plan: the meals as data, the Butler answers", () => {
  it("'what's for dinner tomorrow?': only that dinner, no message, no reply call", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "what's for dinner tomorrow?", plan_meals: [{ date: "2026-12-02", meal: "Dinner" }] }] });
    const k = await home(model);
    const r = await k.op("tell", { lines: [{ text: "what's for dinner tomorrow?", who: "Riya" }] });
    noText(r);
    expect(r.facts.meals).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Dinner", dishes: "Chapati, Lauki sabzi" }]);
    expect(r.facts.week_link).toBeUndefined();
    expect(r.facts_say).toBe(factsSay());
    expect(model.purposes()).toEqual(["read"]);
  });

  it("'show me the plan': the days ahead as data with the Week page link, no message", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "show me the plan", plan_meals: [] }] });
    const k = await home(model);
    const r = await k.op("tell", { lines: [{ text: "show me the plan", who: "Riya" }] });
    noText(r);
    expect(r.facts.meals).toHaveLength(9);
    expect(r.facts.meals[0]).toEqual({ date: "2026-12-02", day: "Wednesday", meal: "Breakfast", dishes: "Poha" });
    expect(r.facts.week_link).toMatch(/#\/week\?week=2026-11-30$/);
    expect(model.purposes()).toEqual(["read"]);
  });
});

describe("their OK to the first days: the rest of the week as a fact and the Week page link", () => {
  it("no day-by-day list, nothing to post; the grocery question is in the focus for the Butler to word, the facts beside it", async () => {
    const rest = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true }], plan: [{ meals: rest }],
      reply: [{ message: "Here is the rest of the week.", question: "" }] });
    const k = await home(model, { firstPlan: THIS_WEEK });
    const r = await k.op("tell", { lines: [{ text: "ok looks good", who: "Riya" }] });
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(12);
    expect(r.facts.notes).toContain(restPlanned("2026-12-05", "2026-12-08"));
    expect(restPlanned("2026-12-05", "2026-12-08")).toBe("The rest of the week is planned: Saturday to Tuesday.");
    expect(r.facts.week_link).toMatch(/#\/week\?week=2026-11-30$/);
    expect(r.facts.meals).toBeUndefined();
    expect(r.facts.changed).toBeUndefined();
    // The grocery question is given, never written: not kept as asked until the Butler says it asked it.
    expect(r.message).toBeUndefined();
    expect(r.focus).toContain(GROCERY_DUE);
    expect(r.post_message).toBeUndefined();
    expect(r.messages).toBeUndefined();
    expect(r.instructions).toBeUndefined();
    expect(r.facts_say).toBe(factsSay());
    // The reply's words are never sent (only its question would be, as `confirm`).
    expect(JSON.stringify(r)).not.toContain("Here is the rest of the week.");
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeFalsy();
  });
});

describe("a change carrying the grocery question", () => {
  it("a change to the open first plan: the grocery question in the focus, the change and the first plan's close as facts", async () => {
    const lighter = meal("2026-12-04", "Dinner", ["Moong dal khichdi"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter" }], answered: [], saved: [] }],
      plan: [{ meals: [lighter] }], reply: [{ message: "Friday is lighter.", question: "" }] });
    const k = await home(model, { firstPlan: THIS_WEEK });
    const r = await k.op("tell", { lines: [{ text: "make friday dinner lighter", who: "Riya" }] });
    expect(r.message).toBeUndefined();
    expect(r.focus).toContain(GROCERY_DUE);
    expect(r.post_message).toBeUndefined();
    expect(r.facts.changed).toEqual([{ date: "2026-12-04", day: "Friday", meal: "Dinner", dishes: "Moong dal khichdi" }]);
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(JSON.stringify(r.facts)).not.toContain("Friday is lighter.");
    expect(r.facts_say).toBe(factsSay());
    expect(k.planner.week.households.load().setup.firstPlan?.changed).toBeTruthy();
  });
});

describe("a plan asked for after the first plan: facts", () => {
  it("plan { from, days } for days not planned: the meals and the Week page link, no message, no post", async () => {
    const more = ["2026-12-05", "2026-12-06"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const model = fakeModel({ plan: [{ meals: more }], reply: [{ message: "Here you go.", question: "" }] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-05", days: 2 });
    expect(r.ok).toBe(true);
    noText(r);
    expect(r.instructions).toBeUndefined();
    expect(r.facts.meals).toHaveLength(6);
    expect(r.facts.week_link).toMatch(/#\/week\?week=2026-11-30$/);
    expect(r.facts_say).toBe(factsSay());
    // The reply's words are never sent; only its question would be, as `confirm` (none here).
    expect(JSON.stringify(r)).not.toContain("Here you go.");
    expect(r.confirm).toEqual([]);
  });

  // 5.7 has no reply writer (round 4, owner 15 Dec): no plan's question comes from a reply call. The planner's own questions after
  // the first plan go as `confirm` (nutritionAsk.test.ts).
  it.skip("a clash question from the reply goes as `confirm`, never inside a message", async () => {
    const more = ["2026-12-05"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const q = "When the cook has one hour, should the light dish come first?";
    const k = await home(fakeModel({ plan: [{ meals: more }], reply: [{ message: "Here you go.", question: q }] }));
    const r = await k.op("plan", { from: "2026-12-05", days: 1 });
    expect(r.confirm).toEqual([q]);
    expect(r.message).toBeUndefined();
    expect(k.planner.week.households.load().setup.questions.map((x) => x.text)).toContain(q);
  });

  it("days already planned: those days as facts", async () => {
    const k = await home(fakeModel({}));
    const r = await k.op("plan", { from: "2026-12-02", days: 1 });
    expect(r.already_planned).toBe(true);
    expect(r.message).toBeUndefined();
    expect(r.facts.meals.map((m: any) => m.meal)).toEqual(["Breakfast", "Lunch", "Dinner"]);
  });
});

describe("before the first plan: as before", () => {
  it("the first plan itself: posted as written with its close", async () => {
    const at = new Date("2026-12-03T05:00:00");
    const asked = (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const k = await boot({ model: fakeModel({ plan: [asked], reply: [{ message: "", question: "" }] }), now: () => at });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
      setup: { ...cur.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner"] } }, "test");
    const first = await k.op("plan", {});
    expect(first.ok).toBe(true);
    expect(first.post_message).toBe(true);
    expect(first.instructions).toBe(SEND_PLAN);
    expect(first.facts).toBeUndefined();
    expect(String(first.message)).toContain(FIRST_PLAN_CLOSE);
    expect(String(first.message)).toContain("Poha");
  });
});
