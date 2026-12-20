// After the first plan, everything is dynamic (owner, 19 Dec): no answer to a family message carries plan text to send or asks
// Flock to post it. The Butler is given what happened as facts (`facts`, with `facts_say`) and answers in its own words; only
// the planner's own grocery question still goes as written, alone in `message` with post_message. The first plan, and any plan
// made before it, stay as written.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import type { Stored } from "./householdStore";
import { factsSay, SEND_ASK, SEND_PLAN, UPDATE_PLAN_NEXT, UPDATE_PLAN_NEXT_AS_WRITTEN } from "./routes";
import { GROCERY_ASK } from "./grocery";
import { PLAN_FITS, restPlanned } from "./cycle";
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

describe("a change after the first plan: facts, never the plan sent", () => {
  it("tell owes the update and says nothing to send; update_plan answers the changed meal as facts, with no reply call", async () => {
    const curd = meal("2026-12-03", "Dinner", ["Curd rice"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-03", meal: "Dinner", want: "curd rice", keep: "this_time" }], answered: [], saved: [] }],
      plan: [{ meals: [curd] }], score: [allPass([...WEEK, curd])], reply: [{ message: "Thursday dinner is curd rice now.", question: "" }] });
    const k = await home(model);
    const told = await k.op("tell", { lines: [{ text: "make thursday dinner curd rice", who: "Riya" }] });
    noText(told);
    expect(told.next).toBe(UPDATE_PLAN_NEXT);
    expect(UPDATE_PLAN_NEXT).not.toContain("word for word");
    // Owner, 21 Dec: plan_update only says a change is needed, with no change words or meals; the Butler writes the change.
    expect(told.plan_update).toEqual({ kept: ["Thursday dinner: curd rice, for this Thursday only"] });
    const done = await k.op("update_plan", { change: "Curd rice at Thursday's dinner", meals: [{ date: "2026-12-03", meal: "Dinner", want: "curd rice" }], ...told.plan_update });
    expect(done.ok).toBe(true);
    noText(done);
    expect(done.facts.changed).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Dinner", dishes: "Curd rice" }]);
    // A small change: no days ahead, no link.
    expect(done.facts.meals).toBeUndefined();
    expect(done.facts.week_link).toBeUndefined();
    expect(done.facts_say).toBe(factsSay(false));
    expect(done.facts_say).toContain("Answer in your own words");
    expect(done.facts_say).toContain("Keep dish names, days and rule numbers exactly as given here");
    expect(done.send_to).toBeDefined();
    // The planner's own reply writer is not called: its sentence would never be sent.
    expect(model.purposes()).not.toContain("reply");
    // What it says about what was kept is one reply with the facts.
    expect(done.kept).toMatchObject({ plan: "changed" });
    expect(String(done.kept_say)).toContain("same reply as `facts`");
  });

  it("a rule the plan already fits: no message, the fit as a fact", async () => {
    // 5.7 (the slim cycle, owner 20 Dec): the read says whether to re-plan, and the Butler writes the change (owner, 21 Dec); the
    // plan changes no meal for it.
    const model = fakeModel({ read: [{ needs: { upsert: [{ node: "household", text: "no mushrooms", hard: true, said: { quote: "nobody eats mushrooms" } }] }, touches: [], answered: [], saved: [],
      replan: true, change: "nobody eats mushrooms" }], plan: [{ meals: [] }], score: [allPass(WEEK)] });
    const k = await home(model);
    const told = await k.op("tell", { lines: [{ text: "nobody eats mushrooms", who: "Riya" }] });
    noText(told);
    const done = told.plan_update ? await k.op("update_plan", { change: "nobody eats mushrooms", ...told.plan_update }) : told;
    noText(done);
    expect(model.purposes()).not.toContain("reply");
    // Either tell (nothing owed) or update_plan carries that the plan fits, as a fact, never a line to send.
    const fits = (done.facts?.notes ?? []).includes(PLAN_FITS) || done.kept?.plan === "already fits";
    expect(fits).toBe(true);
  });

  it("update_plan failing: the reason as a fact, never a `say` to send", async () => {
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-03", meal: "Dinner", want: "curd rice", keep: "this_time" }], answered: [], saved: [] }] });
    const k = await home(model);
    const told = await k.op("tell", { lines: [{ text: "make thursday dinner curd rice", who: "Riya" }] });
    const done = await k.op("update_plan", { change: "Curd rice at Thursday's dinner", meals: [{ date: "2026-12-03", meal: "Dinner" }], ...told.plan_update });
    expect(done.ok).toBe(false);
    expect(done.say).toBeUndefined();
    expect(done.facts.failed).toMatch(/couldn't update the plan/);
    expect(done.facts_say).toBe(factsSay(false));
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
    expect(r.facts_say).toBe(factsSay(false));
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
  it("no day-by-day list; the grocery question alone in message, posted as written, the facts beside it", async () => {
    const rest = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true }], plan: [{ meals: rest }], score: [allPass(rest)],
      reply: [{ message: "Here is the rest of the week.", question: "" }] });
    const k = await home(model, { firstPlan: THIS_WEEK });
    const r = await k.op("tell", { lines: [{ text: "ok looks good", who: "Riya" }] });
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(12);
    expect(r.facts.notes).toContain(restPlanned("2026-12-05", "2026-12-08"));
    expect(restPlanned("2026-12-05", "2026-12-08")).toBe("The rest of the week is planned: Saturday to Tuesday.");
    expect(r.facts.week_link).toMatch(/#\/week\?week=2026-11-30$/);
    expect(r.facts.meals).toBeUndefined();
    expect(r.facts.changed).toBeUndefined();
    // The grocery question, alone and exact, so Flock's own-message rule applies only to it.
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.post_message).toBe(true);
    expect(r.messages).toBeUndefined();
    expect(r.instructions).toBe(SEND_ASK);
    expect(r.facts_say).toBe(factsSay(true));
    expect(r.facts_say).toContain("`message` is the Meal Planner's own question");
    // The reply's words are never sent (only its question would be, as `confirm`).
    expect(JSON.stringify(r)).not.toContain("Here is the rest of the week.");
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
  });
});

describe("a change carrying the grocery question", () => {
  it("a change to the open first plan: message is only the grocery question, the change and the first plan's close as facts", async () => {
    const lighter = meal("2026-12-04", "Dinner", ["Moong dal khichdi"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter" }], answered: [], saved: [] }],
      plan: [{ meals: [lighter] }], score: [allPass([...WEEK, lighter])], reply: [{ message: "Friday is lighter.", question: "" }] });
    const k = await home(model, { firstPlan: THIS_WEEK });
    const r = await k.op("tell", { lines: [{ text: "make friday dinner lighter", who: "Riya" }] });
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.post_message).toBe(true);
    expect(r.facts.changed).toEqual([{ date: "2026-12-04", day: "Friday", meal: "Dinner", dishes: "Moong dal khichdi" }]);
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(JSON.stringify(r.facts)).not.toContain("Friday is lighter.");
    expect(r.facts_say).toBe(factsSay(true));
    expect(k.planner.week.households.load().setup.firstPlan?.changed).toBeTruthy();
  });
});

describe("a plan asked for after the first plan: facts", () => {
  it("plan { from, days } for days not planned: the meals and the Week page link, no message, no post", async () => {
    const more = ["2026-12-05", "2026-12-06"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const model = fakeModel({ plan: [{ meals: more }], score: [allPass(more)], reply: [{ message: "Here you go.", question: "" }] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-05", days: 2 });
    expect(r.ok).toBe(true);
    noText(r);
    expect(r.instructions).toBeUndefined();
    expect(r.facts.meals).toHaveLength(6);
    expect(r.facts.week_link).toMatch(/#\/week\?week=2026-11-30$/);
    expect(r.facts_say).toBe(factsSay(false));
    // The reply's words are never sent; only its question would be, as `confirm` (none here).
    expect(JSON.stringify(r)).not.toContain("Here you go.");
    expect(r.confirm).toEqual([]);
  });

  // 5.7 has no reply writer (round 4, owner 15 Dec): no plan's question comes from a reply call. The planner's own questions after
  // the first plan go as `confirm` (nutritionAsk.test.ts).
  it.skip("a clash question from the reply goes as `confirm`, never inside a message", async () => {
    const more = ["2026-12-05"].flatMap((d) => [meal(d, "Breakfast", ["Upma"]), meal(d, "Lunch", ["Chapati", "Bhindi"]), meal(d, "Dinner", ["Chapati", "Dal"])]);
    const q = "When the cook has one hour, should the light dish come first?";
    const k = await home(fakeModel({ plan: [{ meals: more }], score: [allPass(more)], reply: [{ message: "Here you go.", question: q }] }));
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
  it("a change with a quick plan out and no first plan: update_plan's message, sent as written", async () => {
    const curd = meal("2026-12-03", "Dinner", ["Curd rice"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-03", meal: "Dinner", want: "curd rice", keep: "this_time" }], answered: [], saved: [] }],
      plan: [{ meals: [curd] }], score: [allPass([...WEEK, curd])], reply: [{ message: "", question: "" }] });
    const k = await home(model, {});
    const told = await k.op("tell", { lines: [{ text: "make thursday dinner curd rice", who: "Riya" }] });
    expect(told.facts).toBeUndefined();
    expect(told.next).toBe(UPDATE_PLAN_NEXT_AS_WRITTEN);
    const done = await k.op("update_plan", { change: "Curd rice at Thursday's dinner", meals: [{ date: "2026-12-03", meal: "Dinner" }], ...told.plan_update });
    expect(done.facts).toBeUndefined();
    expect(String(done.message)).toStartWith("Updated the plan:");
  });

  it("the first plan itself: posted as written with its close", async () => {
    const at = new Date("2026-12-03T05:00:00");
    const asked = (req: any) => ({ meals: [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(.+)$/gm)].map((m: any) => ({ id: `${m[1]}|${m[2]}`, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
    const k = await boot({ model: fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "", question: "" }] }), now: () => at });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
      setup: { ...cur.setup, answered: ["familyBreakfast", "familyLunch", "familyDinner", "special"] } }, "test");
    const first = await k.op("plan", {});
    expect(first.ok).toBe(true);
    expect(first.post_message).toBe(true);
    expect(first.instructions).toBe(SEND_PLAN);
    expect(first.facts).toBeUndefined();
    expect(String(first.message)).toContain(FIRST_PLAN_CLOSE);
    expect(String(first.message)).toContain("Poha");
  });
});
