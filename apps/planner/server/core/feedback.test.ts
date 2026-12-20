// M3, feedback: what the family says about the plan updates the profile and rules (read), re-plans the meals it touches, and
// the whole plan is checked again against every requirement: an untouched meal changes only when it now breaks one. The
// family's own edits are never planned over, a touch's date is the model's own, and the reply never carries internal text.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, conversation, fakeModel, tellAndUpdate, familyLines, said } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import { NOT_READ_SAY } from "./routes";
import { GROCERY_ASK } from "./grocery";
import { CHAT_PLAN_DAYS, changedDates, PLAN_FITS, restPlanned, weekFrom, wholeDays, WORDS_SEEN_MS } from "./cycle";
import { factsSay } from "./routes";
import { FIRST_PLAN_CLOSE } from "./keep";
import { messageText, REST_ON_WEEK_PAGE } from "./render";
import { FIRST_PLAN_CLOSE } from "./keep";

const NOW = () => new Date("2026-12-01T10:00:00");
const plate = (dishes: string[]) => [{ who: "household", dishes }];
const meal = (date: string, m: string, dishes: string[], plates = plate(dishes)): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates });

/** The owner's family after setup (owner-exp25): vegetarian, eggs for the adults, roti and one sabzi at lunch. */
const OWNER = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [],
      needs: [{ id: "veg", text: "vegetarian, eggs are fine", meals: [], hard: true, said: { quote: "we're vegetarian but we eat eggs" } }] },
    ...["Yogesh", "Kritika"].map((name) => ({ id: name.toLowerCase(), kind: "person", name, parent: "household", about: [], presence: { usuallyHome: true }, said: [],
      needs: [{ id: `${name.toLowerCase()}-protein`, text: "low oil, high protein", meals: [], hard: false, said: { quote: "low oil high protein" } }] })),
    { id: "evani", kind: "person", name: "Evani", parent: "household", about: ["daycare on weekdays"], presence: { usuallyHome: true }, said: [],
      needs: [{ id: "ghee", text: "a little extra ghee on her chapati", meals: [], hard: false, said: { quote: "extra ghee on her chapati" } }] },
  ],
  routine: { meals: [{ name: "Breakfast", usual: "eggs often, omelette or bhurji" }, { name: "Lunch", usual: "roti and one sabzi" }, { name: "Dinner", usual: "roti sabzi, sometimes dal" }],
    where: [{ who: "evani", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" }], cooks: [{ cook: "cook", days: "every day", at: "06:00", meals: ["Breakfast", "Lunch"], time: "in a rush in the morning" }], words: ["order in now and then"] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const WEEK: PlannedMeal[] = [
  meal("2026-12-02", "Breakfast", ["Masala omelette", "Toast"]), meal("2026-12-02", "Lunch", ["Chapati", "Aloo gobi", "Moong dal", "Steamed rice"]), meal("2026-12-02", "Dinner", ["Chapati", "Lauki sabzi", "Toor dal"]),
  meal("2026-12-03", "Breakfast", ["Egg bhurji", "Toast"]), meal("2026-12-03", "Lunch", ["Chapati", "Bhindi sabzi", "Masoor dal"]), meal("2026-12-03", "Dinner", ["Chapati", "Cabbage sabzi", "Dal fry"]),
  meal("2026-12-04", "Breakfast", ["Uttapam", "Coconut chutney"]), meal("2026-12-04", "Lunch", ["Chapati", "Mixed veg sabzi"]), meal("2026-12-04", "Dinner", ["Chapati", "Palak paneer"]),
];

/** The setup's first plan: by default one whose setup week is behind them (no rest of the week left to plan), so a test is
 *  about the feedback alone; THIS_WEEK is the 3-day first plan just sent, its week's rest still to plan. */
const PAST_WEEK = { from: "2026-11-24", to: "2026-11-26" };
const THIS_WEEK = { from: "2026-12-02", to: "2026-12-04" };
async function owner(model: ReturnType<typeof fakeModel>, firstPlan: { from: string; to: string } = PAST_WEEK) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: OWNER as never, setup: { ...stored.setup, firstPlan } }, "test");
  k.planner.week.plans.save(WEEK, "app");
  return k;
}
const ownerLine = (has: string) => familyLines(conversation("owner-exp25")).find((l) => l.text.includes(has))!.text;

describe("M3: feedback", () => {
  // After the first plan (owner 19 Dec: "everything is dynamic"): the rest of the week is a fact with the Week page link, never
  // its days listed; the grocery question, alone, is the only message posted as written.
  it("'ok looks good' on the 3-day first plan: the same tell plans the rest of the setup week, told as a fact with the Week page link", async () => {
    const rest = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].flatMap((d) => [meal(d, "Breakfast", ["Egg bhurji"]), meal(d, "Lunch", ["Chapati", "Bhindi sabzi"]), meal(d, "Dinner", ["Chapati", "Lauki sabzi"])]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true }], plan: [{ meals: rest }], score: [allPass(rest, ["veg"])],
      reply: [{ message: "Here is the rest of the week.", question: "" }] });
    const k = await owner(model, THIS_WEEK);
    const r = await tellAndUpdate(k, { lines: [{ text: "ok looks good", who: "Yogesh" }] });
    // Round 4: the planner writes no reply words (no reply call); the Butler writes the reply from the facts.
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(12);
    // 5.7.0-beta.7 (stage's answers, owner 20 Dec): the rest of the week as a fact with the Week page link, never its days.
    expect(r.facts.notes).toContain(restPlanned("2026-12-05", "2026-12-08"));
    expect(r.facts.week_link).toMatch(/^\/\S*#\/week\?week=2026-11-30$/);
    expect(r.facts.meals).toBeUndefined();
    expect(JSON.stringify(r.facts)).not.toContain("Here is the rest of the week.");
    // The grocery question goes with the reply, alone in `message`, posted as written (owner, 17 Dec).
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.messages).toBeUndefined();
    expect(r.post_message).toBe(true);
    expect(r.facts_say).toBe(factsSay(true));
  });

  // Owner, 10 Dec: a change to the first plan is no OK. The change is made and the first plan's days are shown again in full,
  // closed by the one line; only their OK plans the rest of the week and sends the Week page line.
  it("a change on the 3-day first plan updates it: the change and FIRST_PLAN_CLOSE as facts, then the grocery question; no rest, no link", async () => {
    const lighter = meal("2026-12-04", "Dinner", ["Moong dal khichdi"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter" }], answered: [], saved: [] }],
      plan: [{ meals: [lighter] }], score: [allPass([...WEEK, lighter])], reply: [{ message: "Friday is lighter.", question: "Anything else?" }] });
    const k = await owner(model, THIS_WEEK);
    const r = await tellAndUpdate(k, { lines: [{ text: "make friday dinner lighter", who: "Yogesh" }] });
    expect(k.planner.week.plans.list("2026-12-04", "2026-12-04").find((m) => m.meal === "Dinner")!.dishes).toEqual(["Moong dal khichdi"]);
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(0);
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    // After the first plan (owner 19 Dec): what changed and the first plan's close, as facts; no reply words or question, no link.
    expect(r.facts.changed).toEqual([{ date: "2026-12-04", day: "Friday", meal: "Dinner", dishes: "Moong dal khichdi" }]);
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(JSON.stringify(r.facts)).not.toContain("Friday is lighter.");
    expect(JSON.stringify(r)).not.toContain("Anything else?");
    expect(r.facts.week_link).toBeUndefined();
    // 5.6.1-beta.6: the grocery question goes with it, once; alone in `message` (5.6.1-beta.8).
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.messages).toBeUndefined();
    expect(k.planner.week.households.load().setup.grocery?.askedAt).toBeTruthy();
  });

  it("their OK after a change plans the rest of the week, told as a fact with the Week page link", async () => {
    const rest = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].flatMap((d) => [meal(d, "Breakfast", ["Egg bhurji"]), meal(d, "Lunch", ["Chapati", "Bhindi sabzi"]), meal(d, "Dinner", ["Chapati", "Lauki sabzi"])]);
    const lighter = meal("2026-12-04", "Dinner", ["Moong dal khichdi"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter" }], answered: [], saved: [] }, { touches: [], answered: [], saved: [], plan_ok: true }],
      plan: [{ meals: [lighter] }, { meals: rest }], score: [allPass([...WEEK, lighter]), allPass(rest, ["veg"])],
      reply: [{ message: "Friday is lighter.", question: "" }, { message: "Here is the rest of the week.", question: "" }] });
    const k = await owner(model, THIS_WEEK);
    await tellAndUpdate(k, { lines: [{ text: "make friday dinner lighter", who: "Yogesh" }] });
    const r = await tellAndUpdate(k, { lines: [{ text: "ok", who: "Yogesh" }] });
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(12);
    expect(r.facts.notes).toContain(restPlanned("2026-12-05", "2026-12-08"));
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(r.messages).toBeUndefined();
  });

  // Owner, 15 Dec: the rolling top-up plans the days after the first plan before the family answers it. Their OK plans
  // nothing again: those days are shown as the rest of the week, then the Week page line; a change still shows the first plan.
  const TOPPED = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].flatMap((d) => [meal(d, "Breakfast", ["Poha"]), meal(d, "Lunch", ["Chapati", "Rajma"]), meal(d, "Dinner", ["Chapati", "Tinda sabzi"])]);
  it("their OK when the top-up planned the rest of the week already: nothing planned again, told as a fact with the Week page link", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true }] });
    const k = await owner(model, THIS_WEEK);
    k.planner.week.plans.save(TOPPED, "app");
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-05", "2026-12-08"));
    const r = await tellAndUpdate(k, { lines: [{ text: "ok looks good", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-05", "2026-12-08"))).toBe(before);
    // The rest of the week as a fact (its days never listed), the Week page link, then the grocery question (owner, 17 Dec).
    expect(r.facts.notes).toEqual([restPlanned("2026-12-05", "2026-12-08")]);
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(r.facts.meals).toBeUndefined();
    expect(r.message).toBe(GROCERY_ASK);
  });

  it("a change on the first plan while the top-up has planned the rest: the change with the first plan's close; the rest untouched", async () => {
    const lighter = meal("2026-12-04", "Dinner", ["Moong dal khichdi"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter" }], answered: [], saved: [] }],
      plan: [{ meals: [lighter] }], score: [allPass([...WEEK, ...TOPPED, lighter])], reply: [{ message: "Friday is lighter.", question: "" }] });
    const k = await owner(model, THIS_WEEK);
    k.planner.week.plans.save(TOPPED, "app");
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-05", "2026-12-08"));
    const r = await tellAndUpdate(k, { lines: [{ text: "make friday dinner lighter", who: "Yogesh" }] });
    expect(k.planner.week.plans.list("2026-12-04", "2026-12-04").find((m) => m.meal === "Dinner")!.dishes).toEqual(["Moong dal khichdi"]);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-05", "2026-12-08"))).toBe(before);
    expect(r.facts.changed).toEqual([{ date: "2026-12-04", day: "Friday", meal: "Dinner", dishes: "Moong dal khichdi" }]);
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.messages ?? null).toBeNull();
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
  });

  it("a new need said about the open first plan is checked on the days the top-up planned after it too", async () => {
    const all = [...WEEK, ...TOPPED];
    // Review 2 C1: the hard rule saved now is checked in code on the plan ahead; every top-up lunch with rajma breaks it, so each is
    // named to the plan call (a meal the family did not name is still changed for a hard rule it breaks).
    const fixedAll = TOPPED.filter((m) => m.meal === "Lunch").map((m) => meal(m.date, "Lunch", ["Chapati", "Chole"]));
    const model = fakeModel({ read: [{ needs: { upsert: [{ node: "household", text: "no rajma", meals: ["Lunch"], hard: true, said: { quote: "we don't eat rajma" } }] }, touches: [], answered: [], saved: [],
      replan: true, change: "we don't eat rajma" }], plan: [{ meals: fixedAll }],
      score: [allPass(all.map((m) => fixedAll.find((x) => x.date === m.date && x.meal === m.meal) ?? m), ["veg", "no-rajma"])],
      reply: [{ message: "No rajma.", question: "" }] });
    const k = await owner(model, THIS_WEEK);
    k.planner.week.plans.save(TOPPED, "app");
    const r = await tellAndUpdate(k, { lines: [{ text: "we don't eat rajma", who: "Yogesh" }] });
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain("- 2026-12-06|Lunch");
    expect(k.planner.week.plans.list("2026-12-06", "2026-12-06").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Chapati", "Chole"]);
    expect(r.facts.changed).toContainEqual({ date: "2026-12-06", day: "Sunday", meal: "Lunch", dishes: "Chapati, Chole" });
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(r.message).toBe(GROCERY_ASK);
  });

  it("one message that swaps a first-plan dish and saves a lasting hard need: a top-up day that breaks the need is re-planned too", async () => {
    // Paneer on a top-up day (Sun 6 Dec dinner), and a swap on the first plan's Friday lunch in the same message.
    const topped = TOPPED.map((m) => (m.date === "2026-12-06" && m.meal === "Dinner" ? meal(m.date, m.meal, ["Chapati", "Paneer butter masala"]) : m));
    const swap = meal("2026-12-04", "Lunch", ["Chapati", "Bhindi sabzi"]);
    const fixed = meal("2026-12-06", "Dinner", ["Chapati", "Chana masala"]);
    const after = [...WEEK, ...topped].map((m) => (m.date === "2026-12-04" && m.meal === "Lunch" ? swap : m));
    const read = { needs: { upsert: [{ node: "household", everyone: true, text: "no paneer", meals: [], hard: true, said: { quote: "no paneer for anyone from now on" } }] },
      touches: [{ date: "2026-12-04", meal: "Lunch", want: "bhindi instead of mixed veg" }], answered: [], saved: [], replan: true, change: "no paneer for anyone from now on, and bhindi instead of mixed veg on friday lunch" };
    const fails = { ...allPass(after, ["veg", "no-paneer"]),
      needs: [{ id: "veg", met: true, why: "", meals: [] }, { id: "no-paneer", met: false, why: "Sunday dinner has paneer", meals: ["2026-12-06 Dinner"] }] };
    // Fix round 4 (ruling 1): the ask failing, a meal named or not, plans again (the meal it named one the plan may change).
    const model = fakeModel({ read: [read], plan: [{ meals: [swap] }, { meals: [fixed] }], score: [fails, allPass(after.map((m) => (m.date === "2026-12-06" && m.meal === "Dinner" ? fixed : m)), ["veg", "no-paneer"])],
      reply: [{ message: "Done.", question: "" }] });
    const k = await owner(model, THIS_WEEK);
    k.planner.week.plans.save(topped, "app");
    const r = await tellAndUpdate(k, { lines: [{ text: "no paneer for anyone from now on, and bhindi instead of mixed veg on friday lunch", who: "Yogesh" }] });
    const dinner = k.planner.week.plans.list("2026-12-06", "2026-12-06").find((m) => m.meal === "Dinner")!;
    expect(dinner.dishes.some((x) => /paneer/i.test(x))).toBe(false);
    expect(k.planner.week.plans.list("2026-12-04", "2026-12-04").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Chapati", "Bhindi sabzi"]);
    // Still the open first plan: its close goes with the facts.
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(r.message).toBe(GROCERY_ASK);
  });

  it("feedback alone (no OK) never plans the rest of the week on a later turn", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model, THIS_WEEK);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, feedbackAt: "2026-12-01T09:00:00Z" } }, "test");
    const r = await tellAndUpdate(k, { lines: [{ text: "thanks", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(0);
    expect(r.messages ?? null).toBeNull();
  });

  it("'no dal at lunch' becomes a rule, the touched lunch is re-planned, an untouched lunch that breaks it is fixed, one that keeps it stays", async () => {
    const words = ownerLine("dal at lunch every day is too much");
    const read = {
      needs: { upsert: [{ node: "household", text: "lunch is roti and one sabzi, no dal", meals: ["Lunch"], hard: false, said: { quote: "just roti and one sabzi for lunch, dal at night is fine", by: "Yogesh" } }] },
      touches: [{ date: "2026-12-02", meal: "Lunch", want: "roti and one sabzi, no dal or rice" }], answered: [], saved: ["No dal at lunch."], replan: true, change: "just roti and one sabzi for lunch, dal at night is fine" };
    // Review 2 I2: in a change run only the meals this run changed are revised. The plan call sees every meal ahead and changes
    // Thursday's lunch too, still with a dal; the scorer fails it, and the revise fixes it (a lunch the plan left alone is no meal
    // to revise).
    const planWed = { meals: [meal("2026-12-02", "Lunch", ["Chapati", "Aloo gobi"]), meal("2026-12-03", "Lunch", ["Chapati", "Bhindi sabzi", "Moong dal"])] };
    const all = WEEK.map((m) => planWed.meals.find((x) => x.date === m.date && x.meal === m.meal) ?? m);
    const scoreFails = { ...allPass(all, ["veg", "lunch-is-roti-and-one-sabzi-no-dal"]),
      needs: [{ id: "veg", met: true, why: "", meals: [] }, { id: "lunch-is-roti-and-one-sabzi-no-dal", met: false, why: "Thursday lunch still has moong dal", meals: ["2026-12-03 Lunch"] }] };
    const reviseThu = { meals: [meal("2026-12-03", "Lunch", ["Chapati", "Bhindi sabzi"])] };
    // Fix round 4 (ruling 1): the ask failing, a meal named or not, plans again (the meal it named one the plan may change).
    const model = fakeModel({ read: [read], plan: [planWed, reviseThu], score: [scoreFails, allPass(all, ["veg", "lunch-is-roti-and-one-sabzi-no-dal"])],
      reply: [{ message: "No more dal at lunch: just roti and one sabzi.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score", "plan", "score"]);
    // The read sees the plan it is about.
    expect(model.calls[0].user).toContain("2026-12-03 Lunch: Chapati, Bhindi sabzi, Masoor dal");
    // The rule is saved; the touched meal is re-planned; the whole range was scored, and only the breaking meal revised.
    const h = k.planner.week.households.load().household;
    expect(h.tree.find((n) => n.id === "household")!.needs.map((x) => x.text)).toContain("lunch is roti and one sabzi, no dal");
    // The touched meal is planned from what it is now: only what the family wants changes.
    expect(model.calls[1].user).toContain("- 2026-12-02|Lunch\n  now: Chapati, Aloo gobi, Moong dal, Steamed rice | plates: household: Chapati, Aloo gobi, Moong dal, Steamed rice\n  eating: yogesh (Yogesh), kritika (Kritika); not at this meal: Evani\n  family wants: roti and one sabzi, no dal or rice");
    // The scorer sees the whole plan: the meals this run did not change as context only (review 2 I2), no items.
    expect(model.calls[2].user).toContain("The rest of the plan (no items here; for variety and what the plan already has):\n");
    expect(model.calls[2].user).toContain("- Fri 4 Dec Dinner: Chapati, Palak paneer");
    // Fix round 3: the plan's repeat was there before the request and this change made it no worse: context, no variety item.
    expect(model.calls[2].user).toContain("Answer each of these ids exactly once: M1, M2, ASK.");
    expect(model.calls[3].user).toContain("- 2026-12-03|Lunch\n  now: Chapati, Bhindi sabzi, Moong dal");
    // Fix round 4 (ruling 1): the plan-again lists the meal the ask named among those it may change, with the scorer's reason.
    expect(model.calls[3].user).toContain("The last plan did not make this change. Why, as the plan's checker saw it: Thursday lunch still has moong dal");
    expect(model.calls[3].user).toContain("  eating: yogesh (Yogesh), kritika (Kritika); not at this meal: Evani\n  failed because: the change asked: Thursday lunch still has moong dal");
    const lunches = k.planner.week.plans.list("2026-12-02", "2026-12-04").filter((m) => m.meal === "Lunch").map((m) => m.dishes.join(", "));
    expect(lunches).toEqual(["Chapati, Aloo gobi", "Chapati, Bhindi sabzi", "Chapati, Mixed veg sabzi"]);
    // After the first plan (owner 19 Dec): the changed lunches as facts, no message (everyone at them changed alike: no per-person line).
    expect(r.update.message).toBeUndefined();
    expect(r.facts.changed.map((m: any) => `${m.day} ${m.meal}: ${m.dishes}`)).toEqual(["Wednesday Lunch: Chapati, Aloo gobi", "Thursday Lunch: Chapati, Bhindi sabzi"]);
    expect(said(r)).not.toContain("No more dal at lunch");
    expect(JSON.stringify(r.facts)).not.toContain("Masoor dal");
  });

  it("the parents' stay: the model's own dates are kept, the plan's meals in that stay are touched; the Parents' meat plate is replaced", async () => {
    const k0 = { read: [{ tree: { upsert: [{ kind: "group", name: "Parents", about: ["vegetarian", "no eggs"], presence: { usuallyHome: false, stays: [{ from: "2026-12-04", to: "2026-12-13" }] } }] },
      needs: { upsert: [{ node: "parents", everyone: true, text: "no egg dishes while the parents stay", meals: [], from: "2026-12-04", to: "2026-12-13", hard: true, said: { quote: "no egg stuff while theyre here" } }] },
      touches: [{ date: "2026-12-04", meal: "Dinner", want: "parents are here: vegetarian, no eggs" }], answered: [], saved: [] }] };
    const chicken = { meals: [meal("2026-12-04", "Dinner", ["Chapati", "Palak paneer", "Chicken curry"], [{ who: "household", dishes: ["Chapati", "Palak paneer"] }, { who: "parents", dishes: ["Chapati", "Chicken curry"] }])] };
    const all = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? chicken.meals[0] : m));
    const fails = { ...allPass(all), meals: allPass(all).meals.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner"
      ? { ...m, plates: [{ who: "household", score: 9, ok: true, why: "" }, { who: "parents", score: 0, ok: false, why: "the parents are vegetarian: chicken curry" }] } : m)) };
    const fixed = { meals: [meal("2026-12-04", "Dinner", ["Chapati", "Palak paneer", "Dal fry"])] };
    const model = fakeModel({ ...k0, plan: [chicken], score: [fails, allPass(all)], revise: [fixed], reply: [{ message: "Parents' dinner is vegetarian.", question: "" }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ text: "parents come next friday for 10 days, no egg stuff then", who: "Yogesh" }] });
    // The read said 2026-12-04 for "next friday": code keeps the model's date, it does not work one out.
    const parents = k.planner.week.households.load().household.tree.find((n) => n.name === "Parents")!;
    expect(parents.presence.stays).toEqual([{ from: "2026-12-04", to: "2026-12-13" }]);
    const fri = k.planner.week.plans.list("2026-12-04", "2026-12-04").find((m) => m.meal === "Dinner")!;
    expect(fri.dishes).not.toContain("Chicken curry");
    expect(fri.plates.some((p) => p.dishes.includes("Chicken curry"))).toBe(false);
  });

  it("a rule with no meal touched: the plan is checked, nothing fails, nothing is planned and no reply call is made", async () => {
    const model = fakeModel({ read: [{ needs: { upsert: [{ node: "household", text: "no mushrooms", hard: true, said: { quote: "nobody eats mushrooms" } }] }, touches: [], answered: [], saved: [],
      replan: true, change: "nobody eats mushrooms" }], plan: [{ meals: [] }], score: [allPass(WEEK)] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "nobody eats mushrooms", who: "Yogesh" }] });
    // Owner, 20 Dec: the plan sees the whole plan with the change and returns none; the scorer passes it.
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    // What was saved is a fact, worded from the saved need (Task 9 fix round 1); no reply call. The plan ahead was checked against
    // it and nothing had to change: no canned "already fits" sentence (round 4), nothing changed and no view.
    // No line of the planner's own (owner 18 Dec): tell says nothing, update_plan's answer carries what was kept and that the
    // plan fits, for the Butler's own words.
    expect(r.update.message).toBeUndefined();
    expect(r.kept).toEqual({ facts: ["no mushrooms"], plan: "already fits" });
    expect(r.facts.notes).toEqual([PLAN_FITS]);
    expect(String(r.kept_say)).toContain("never the word \"saved\"");
  });

  // Fix round 6, ruling 8: a meal the family names in chat overrides its Week-page edit; an unnamed meal's repeat is never rewritten.
  it("the family's own edit from the Week page changes when they name it in chat; a repeat on an untouched meal never rewrites it", async () => {
    const light = meal("2026-12-04", "Lunch", ["Moong dal khichdi"]);
    const after = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Lunch" ? light : m));
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Lunch", want: "something lighter" }], answered: [], saved: [] }],
      score: [{ ...allPass(after), variety: { score: 3, ok: false, why: "chapati every lunch", meals: ["2026-12-04 Lunch", "2026-12-03 Lunch"] } }, allPass(after)],
      plan: [{ meals: [light] }], revise: [{ meals: [meal("2026-12-03", "Lunch", ["Chapati", "Tinda sabzi"])] }], reply: [{ message: "", question: "" }] });
    const k = await owner(model);
    await k.owner("POST", "/api/slot-days", { date: "2026-12-04", slot: "Lunch", dishes: [{ dish: "Rajma chawal" }] });
    await tellAndUpdate(k, { lines: [{ text: "friday lunch lighter", who: "Yogesh" }] });
    // The named lunch is planned even though the family set it on the Week page; Thursday's lunch was not named, so its repeat stays.
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    expect(model.calls.filter((c) => c.purpose === "revise")).toHaveLength(0);
    expect(k.planner.week.plans.list("2026-12-04", "2026-12-04").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Moong dal khichdi"]);
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-03").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Chapati", "Bhindi sabzi", "Masoor dal"]);
  });

  it("a read that fails is not taken (503): Flock sends the lines again, the Butler is told to come back to it", async () => {
    const model = fakeModel({});
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "change friday", who: "Yogesh" }] });
    expect(r).toMatchObject({ status: 503, error: NOT_READ_SAY, detail: { not_read_yet: true } });
    expect(r.view).toBeUndefined();
  });
});

describe("feedback in several lines", () => {
  const read = (touch?: { date: string; meal: string; want: string }) => ({ touches: touch ? [touch] : [], answered: [], saved: ["noted"] });
  const lunchPlan = { meals: [meal("2026-12-04", "Lunch", ["Chapati", "Tinda sabzi"])] };

  it("three lines in one call are read together, in order, in one read; the answer says which were read", async () => {
    const model = fakeModel({ read: [read({ date: "2026-12-04", meal: "Lunch", want: "lighter, and Friday not Thursday" })], plan: [lunchPlan], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await owner(model);
    const chat = [{ id: "f1", who: "Yogesh", text: "thursday lunch is heavy" }, { id: "f2", who: "Yogesh", text: "make it lighter" }, { id: "f3", who: "Yogesh", text: "actually make that friday" }];
    const r = await tellAndUpdate(k, { lines: chat });
    expect(model.purposes().filter((p) => p === "read")).toHaveLength(1);
    expect(model.calls[0].user).toContain("New lines to read:\nYogesh: thursday lunch is heavy\nYogesh: make it lighter\nYogesh: actually make that friday");
    expect(r.applied).toEqual(["f1", "f2", "f3"]);
  });

  it("the same lines again, by id or by words, make no model call and no re-plan", async () => {
    const model = fakeModel({ read: [read({ date: "2026-12-04", meal: "Lunch", want: "lighter" })], plan: [lunchPlan], score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ id: "f1", who: "Yogesh", text: "friday lunch lighter please" }] });
    const before = model.calls.length;
    const again = await tellAndUpdate(k, { lines: [{ id: "f1", who: "Yogesh", text: "friday lunch lighter please" }] });
    const sameWords = await tellAndUpdate(k, { lines: [{ text: "Friday lunch  lighter please", who: "Yogesh" }] });
    expect(model.calls.length).toBe(before);
    expect(again.applied).toEqual([]);
    expect(said(sameWords)).toBe("");
  });

  // Round 4: a line is known by its message id. A second real "yes" (a new id, the same words) is a new message and is read; only
  // a line with no id is known by its words, and only for WORDS_SEEN_MS (a retried call).
  it("the same words with a new id are read again; words with no id only within the retry window", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model);
    await k.op("tell", { lines: [{ id: "y1", who: "Yogesh", text: "show me this week's plan" }] });
    const second = await k.op("tell", { lines: [{ id: "y2", who: "Yogesh", text: "show me this week's plan" }] });
    expect(second.applied).toEqual(["y2"]);
    expect(model.purposes().filter((p) => p === "read")).toHaveLength(2);
    // The same id twice in one call is one line.
    const twice = await k.op("tell", { lines: [{ id: "y3", who: "Yogesh", text: "yes" }, { id: "y3", who: "Yogesh", text: "yes" }] });
    expect(twice.applied).toEqual(["y3"]);
    // A line with no id read long ago is read again; within the window it is not.
    const st = k.planner.week.households.load();
    const old = Date.now() - WORDS_SEEN_MS - 1000;
    k.planner.week.households.save({ ...st, setup: { ...st.setup, read: [...st.setup.read, `t:ok@${old}`] } }, "test");
    expect((await k.op("tell", { lines: [{ who: "Yogesh", text: "ok" }] })).applied).toEqual(["ok"]);
    expect((await k.op("tell", { lines: [{ who: "Yogesh", text: "OK" }] })).applied).toEqual([]);
  });

  // Review M6, M7: two people's "yes" with their own ids in one call are two lines; a line sent first with no id and then with
  // its id is one line.
  it("two ids with the same words in one call are two lines; a line read with no id is not read again with its id", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model);
    const both = await k.op("tell", { lines: [{ id: "m1", who: "Asha", text: "yes" }, { id: "d1", who: "Ravi", text: "yes" }] });
    expect(both.applied).toEqual(["m1", "d1"]);
    await k.op("tell", { lines: [{ who: "Yogesh", text: "no curd this week" }] });
    const reads = model.purposes().filter((p) => p === "read").length;
    const again = await k.op("tell", { lines: [{ id: "c9", who: "Yogesh", text: "no curd this week" }] });
    expect(again.applied).toEqual([]);
    expect(model.purposes().filter((p) => p === "read")).toHaveLength(reads);
  });

  it("two calls at once are applied one after the other, the second on top of the first; nothing is lost", async () => {
    const model = fakeModel({
      read: [{ needs: { upsert: [{ node: "household", text: "no dal at lunch", hard: false }] }, touches: [], answered: [], saved: [] },
        { needs: { upsert: [{ node: "evani", text: "less spicy", hard: false }] }, touches: [], answered: [], saved: [] }],
      score: [allPass(WEEK)] });
    const k = await owner(model);
    const [a, b] = await Promise.all([tellAndUpdate(k, { lines: [{ text: "no dal at lunch", who: "Yogesh" }] }), tellAndUpdate(k, { lines: [{ text: "evani less spicy", who: "Yogesh" }] })]);
    expect([a.applied, b.applied]).toEqual([["no dal at lunch"], ["evani less spicy"]]);
    // The second read saw the first one's need: it ran after it, on its result.
    expect(model.calls.filter((c) => c.purpose === "read")[1].user).toContain("no dal at lunch");
    const h = k.planner.week.households.load().household;
    expect(h.tree.find((n) => n.id === "household")!.needs.map((x) => x.text)).toContain("no dal at lunch");
    expect(h.tree.find((n) => n.id === "evani")!.needs.map((x) => x.text)).toContain("less spicy");
  });
});

describe("why is this in the plan (owner, 7 Dec, Esha)", () => {
  it("answered with where it came from, who said it, never the plan sent again", async () => {
    const answer = "Yogesh said Evani gets a little extra ghee on her chapati, so I kept that. Want me to change it?";
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: false, plan_question: "why extra ghee for Evani", plan_why: true }],
      reply: [{ message: answer, question: "" }] });
    const k = await owner(model);
    const st = k.planner.week.households.load();
    const tree = st.household.tree.map((n) => (n.id === "evani" ? { ...n, needs: n.needs.map((x) => ({ ...x, said: { quote: "extra ghee on her chapati", by: "Yogesh" } })) } : n));
    k.planner.week.households.save({ ...st, household: { ...st.household, tree } }, "test");
    const r = await tellAndUpdate(k, { lines: [{ text: "Why are u giving extra ghee to Evani?", who: "Kritika" }] });
    // Round 4: answered with a `sources` fact, where each rule came from and who said it; the Butler words it. No reply call.
    expect(model.purposes()).toEqual(["read"]);
    expect(r.facts.sources).toContain("a little extra ghee on her chapati (Evani): Yogesh said \"extra ghee on her chapati\"");
    expect(r.facts.meals).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain(answer);
    expect(r.messages).toBeUndefined();
  });
});

describe("a question about the plan shows only the meals it is about (owner, 7 Dec: \"what's for dinner tonight?\" got the whole week)", () => {
  const ask = (planMeals: { date: string; meal: string }[] | undefined, question = "what's for dinner tomorrow") => fakeModel({
    read: [{ touches: [], answered: [], saved: [], plan_ok: false, plan_question: question, ...(planMeals ? { plan_meals: planMeals } : {}) }],
    reply: [{ message: "Tomorrow's dinner is chapati, lauki sabzi and toor dal.", question: "" }] });

  it("'what's for dinner tomorrow?': only that dinner is shown with the answer, and only that dinner is given to the reply (owner, 8 Dec)", async () => {
    const model = ask([{ date: "2026-12-02", meal: "dinner" }]);
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "Butler, what's for dinner tomorrow?", who: "Kritika" }] });
    expect(model.purposes()).toEqual(["read"]);
    // After the first plan (owner 19 Dec): the meal as data for the Butler's own answer, no reply call, no message.
    expect(r.message ?? "").toBe("");
    expect(r.facts.meals).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Dinner", dishes: "Chapati, Lauki sabzi, Toor dal" }]);
    expect(r.facts.week_link).toBeUndefined();
  });

  it("'what's on Thursday?': each of that day's meals, no other day", async () => {
    const model = ask(["Breakfast", "Lunch", "Dinner"].map((meal) => ({ date: "2026-12-03", meal })), "what's on Thursday");
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "what's on Thursday?", who: "Kritika" }] });
    expect(r.facts.meals.map((m: any) => `${m.day} ${m.meal}: ${m.dishes}`)).toEqual(["Thursday Breakfast: Egg bhurji, Toast",
      "Thursday Lunch: Chapati, Bhindi sabzi, Masoor dal", "Thursday Dinner: Chapati, Cabbage sabzi, Dal fry"]);
  });

  it("'show me the week' (no meals named) still shows the whole plan", async () => {
    const model = ask(undefined, "show the week's plan");
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "show me the week", who: "Kritika" }] });
    expect([...new Set(r.facts.meals.map((m: any) => m.day))]).toEqual(["Wednesday", "Thursday", "Friday"]);
    expect(r.facts.week_link).toMatch(/#\/week/);
  });

  // Owner, 10 Dec: "Show me the full plan" got nothing from the planner; it is the planner's own view, nothing re-planned: the
  // days from today on, in date order. After the first plan (owner 19 Dec) they go to the Butler as data, with the Week page link.
  it("'show me the full plan': the plan from today by date, seven days, and the link; nothing planned", async () => {
    const model = ask(undefined, "show the full plan");
    const k = await owner(model);
    const more = ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"].map((d) => meal(d, "Dinner", ["Phulka", "Moong dal"]));
    k.planner.week.plans.save(more, "app");
    const r = await tellAndUpdate(k, { lines: [{ text: "Show me the full plan", who: "Kritika" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect([...new Set(r.facts.meals.map((m: any) => m.day))]).toEqual(["Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday"]);
    expect(r.facts.week_link).toMatch(/#\/week/);
  });

  it("the read is told that asking to see the plan is a question about it, never a range to plan or sharing", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ text: "ok", who: "Yogesh" }] });
    expect(model.calls[0].system).toContain("Asking to see, be sent or be shown the plan as it stands");
    expect(model.calls[0].system).toContain("sharing\n  the plan with someone else");
  });

  it("the whole-plan view runs from today for seven days by date (Thursday to next Wednesday), never a calendar week", () => {
    const plan = ["2026-12-16", "2026-12-09", "2026-12-17", "2026-12-12", "2026-12-14", "2026-12-10", "2026-12-13", "2026-12-11", "2026-12-15"].map((d) => meal(d, "Dinner", ["Dal"]));
    const shown = weekFrom(plan, "2026-12-10");
    expect([...new Set(shown.map((m) => m.date))].sort()).toEqual(["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16"]);
    expect(CHAT_PLAN_DAYS).toBe(7);
    const text = messageText({ title: "", meals: shown, tree: [] });
    expect([...text.matchAll(/^\*(\w+)\*$/gm)].map((x) => x[1])).toEqual(["Thursday", "Friday", "Saturday", "Sunday", "Monday"]);
  });

  it("every planned day is in the message: a week planned from tomorrow runs to its seventh day (live run 15 Dec: Tuesday left out)", () => {
    const plan = ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"].map((d) => meal(d, "Dinner", ["Dal"]));
    const shown = weekFrom(plan, "2026-12-15");
    expect([...new Set(shown.map((m) => m.date))].sort()).toEqual(["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
    const text = messageText({ title: "", meals: shown, tree: [] });
    expect([...text.matchAll(/^\*(\w+)\*$/gm)].map((x) => x[1])).toEqual(["Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
    expect(text).toContain("Monday and Tuesday are on the Week page.");
  });

  it("meals the read names that are not planned fall back to the whole plan, never an empty list", async () => {
    const model = ask([{ date: "2026-12-20", meal: "Dinner" }]);
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "what's for dinner on the 20th?", who: "Kritika" }] });
    expect([...new Set(r.facts.meals.map((m: any) => m.day))]).toEqual(["Wednesday", "Thursday", "Friday"]);
  });

  it("the read is asked for the meals a question is about", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ text: "ok", who: "Yogesh" }] });
    expect(JSON.stringify(model.calls[0].schema)).toContain("plan_meals");
    expect(model.calls[0].system).toContain("\"what's for dinner tonight?\" is today's Dinner");
  });
});

describe("askedMeals", () => {
  it("picks the asked meals by date and meal name, any case; the whole plan when none matches", async () => {
    const { askedMeals } = await import("./cycle");
    expect(askedMeals(WEEK, [{ date: "2026-12-03", meal: "LUNCH" }])).toEqual([WEEK[4]]);
    expect(askedMeals(WEEK, [])).toEqual(WEEK);
    expect(askedMeals(WEEK, [{ date: "2026-12-09", meal: "Lunch" }])).toEqual(WEEK);
  });
});

describe("tell answers facts, never a message for Flock to post (round 4: the reply is the Butler's, with or without Flock #679)", () => {
  it("an answer with facts sets no post_message and no message; the setup focus is kept beside it", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: false, plan_question: "what's for dinner tomorrow", plan_meals: [{ date: "2026-12-02", meal: "Dinner" }] }],
      reply: [{ message: "Tomorrow's dinner is chapati, lauki sabzi and toor dal.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "what's for dinner tomorrow?", who: "Kritika" }] });
    expect(r.post_message).toBeUndefined();
    expect(r.message).toBeUndefined();
    expect(r.instructions).toBeUndefined();
    expect(r.facts.meals).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Dinner", dishes: "Chapati, Lauki sabzi, Toor dal" }]);
    expect(r.send_to).toBeDefined();
    expect(typeof r.focus).toBe("string");
  });

  it("an answer with nothing to show has no facts and asks nothing to be posted", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true }] });
    const k = await owner(model);
    // The grocery question already went, and so did the offer of tracking (it is the OK turn's message otherwise).
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, grocery: { askedAt: "2026-12-01T09:00:00Z" }, nutritionOffered: "2026-12-01T09:00:00Z" } }, "test");
    const r = await tellAndUpdate(k, { lines: [{ text: "ok looks good", who: "Yogesh" }] });
    expect(said(r)).toBe("");
    expect(r.post_message).toBeUndefined();
  });
});

// Owner, 10 Dec: "Updated the plan:" listed only Breakfast for Mon to Wed although the same turn dropped the box on those days.
describe("an update lists each changed day in full", () => {
  const box = (date: string, dishes: string[]): PlannedMeal => meal(date, "Yash breakfast box", dishes);
  const before = [meal("2026-12-02", "Breakfast", ["Upma"]), box("2026-12-02", ["Upma"]), meal("2026-12-02", "Dinner", ["Phulka"]),
    meal("2026-12-03", "Breakfast", ["Idli"]), box("2026-12-03", ["Idli"]), meal("2026-12-04", "Breakfast", ["Dosa"])];
  it("a day whose box was dropped or changed is a changed day; an untouched day is not", () => {
    const after = [meal("2026-12-02", "Breakfast", ["Poha"]), meal("2026-12-02", "Dinner", ["Phulka"]),
      meal("2026-12-03", "Breakfast", ["Idli"]), box("2026-12-03", ["Fruit"]), meal("2026-12-04", "Breakfast", ["Dosa"])];
    expect([...changedDates(before, after)].sort()).toEqual(["2026-12-02", "2026-12-03"]);
  });
  it("every meal of a changed day is listed, boxes included, beside a question's own meals", () => {
    const shown = wholeDays(before, [before[5]!], new Set(["2026-12-03"]));
    expect(shown.map((m) => `${m.date} ${m.meal}`)).toEqual(["2026-12-03 Breakfast", "2026-12-03 Yash breakfast box", "2026-12-04 Breakfast"]);
  });
});
