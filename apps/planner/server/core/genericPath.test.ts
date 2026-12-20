// The generic path (owner, 10 Dec; slim cycle 20 Dec): a household change with no meal named, that the read says to re-plan for,
// goes to the plan call with the whole plan ahead (unlocked meals) and the change in the family's words; it returns only the meals
// it changes, and the same scorer and revise loop as every plan checks them. Locked meals (past, the family's own edits, today's
// meals less than four hours away) are never listed, and code drops any the model returns. The message is code's: the first plan
// again while it is open, else the changed days; nothing to change says nothing. No reply call.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, numbersAnswer, tellAndUpdate, said } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import { FIRST_PLAN_CLOSE } from "./keep";
import { lockedSoon, mealsNamedIn, namedLeftOut, NOT_FITTED, PLAN_FITS } from "./cycle";
import { GROCERY_ASK } from "./grocery";
import { PLAN_LAST } from "./plan";
import { READ_SYSTEM } from "./read";

const NOW = () => new Date("2026-12-01T10:00:00");
const plate = (dishes: string[]) => [{ who: "household", dishes }];
const meal = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: plate(dishes) });

const HOUSEHOLD = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [],
    needs: [{ id: "veg", text: "vegetarian", meals: [], hard: true, said: { quote: "we're vegetarian" } }] }],
  routine: { meals: [{ name: "Breakfast", usual: "poha or upma" }, { name: "Lunch", usual: "rice and dal" }, { name: "Dinner", usual: "roti sabzi" }],
    where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const WEEK: PlannedMeal[] = [
  meal("2026-12-02", "Breakfast", ["Poha"]), meal("2026-12-02", "Lunch", ["Rice", "Toor dal"]), meal("2026-12-02", "Dinner", ["Roti", "Bhindi sabzi"]),
  meal("2026-12-03", "Breakfast", ["Upma"]), meal("2026-12-03", "Lunch", ["Rice", "Moong dal"]), meal("2026-12-03", "Dinner", ["Roti", "Aloo gobi"]),
  meal("2026-12-04", "Breakfast", ["Poha"]), meal("2026-12-04", "Lunch", ["Rice", "Masoor dal"]), meal("2026-12-04", "Dinner", ["Roti", "Matar masala"]),
];
const THIS_WEEK = { from: "2026-12-02", to: "2026-12-04" };
const PAST_WEEK = { from: "2026-11-24", to: "2026-11-26" };
const FANCY = "a little fancy like pasta, burger, rolls, made in the airfryer";
const LINE = "we also make dinner a little fancy like pasta, burger, rolls etc. Order stuff from online and make it airfryer";
/** The live run's read: a household change only (dinner's usual words), no touch, no meal named; to re-plan for, in their words. */
const READ = { routine: { slots: { upsert: [{ name: "Dinner", usual: FANCY }] } }, touches: [], answered: [], saved: ["Dinner is sometimes fancy, airfryer."], replan: true, change: LINE };

/** A scoring where `fail` plates fail (by meal key) and everything else passes. */
const failing = (meals: PlannedMeal[], fail: string[]) => {
  const s = allPass(meals, ["veg"]);
  return { ...s, meals: s.meals.map((m) => (fail.includes(`${m.date} ${m.meal}`) ? { ...m, plates: m.plates.map((p) => ({ ...p, score: 3, ok: false, why: "not the fancy airfryer dinner they make now" })) } : m)) };
};

async function home(model: ReturnType<typeof fakeModel>, o: { firstPlan?: { from: string; to: string }; settled?: boolean; plan?: PlannedMeal[] } = {}) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSEHOLD as never,
    setup: { ...stored.setup, firstPlan: o.firstPlan ?? THIS_WEEK, ...(o.settled ? { settledAt: "2026-11-30T10:00:00Z", answered: [...stored.setup.answered, "apps"] } : {}) } }, "test");
  if (o.plan ?? WEEK) k.planner.week.plans.save(o.plan ?? WEEK, "app");
  return k;
}
const dinner = (k: Awaited<ReturnType<typeof home>>, date: string) => k.planner.week.plans.list(date, date).find((m) => m.meal === "Dinner")!.dishes;

describe("the generic path: a household change re-plans the plan ahead", () => {
  it("first plan open, a routine change: the plan sees every unlocked meal and the change, returns one dinner; the first plan again, closed by its line", async () => {
    const pasta = meal("2026-12-04", "Dinner", ["Airfryer veg pasta"]);
    const after = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? pasta : m));
    const model = fakeModel({ read: [READ], plan: [{ meals: [pasta] }], score: [allPass(after, ["veg"])] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    // The plan call: the change in their words, every meal ahead it may change, and only the changed ones back.
    const plan = model.calls[1].user;
    expect(plan).toContain(`What the family asked now: "${LINE}"`);
    expect(plan.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    for (const m of WEEK) expect(plan).toContain(`- ${m.date}|${m.meal}`);
    expect(dinner(k, "2026-12-04")).toEqual(["Airfryer veg pasta"]);
    expect(dinner(k, "2026-12-03")).toEqual(["Roti", "Aloo gobi"]);
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Bhindi sabzi"]);
    // After the first plan (stage's answers, owner 20 Dec): the change, what was kept and the first plan's close as facts; the
    // grocery question alone in `message` (firstPlan.changed).
    expect(r.facts.changed).toEqual([{ date: "2026-12-04", day: "Friday", meal: "Dinner", dishes: "Airfryer veg pasta" }]);
    expect(r.kept.facts).toEqual([`dinner: ${FANCY}`]);
    expect(r.facts.notes).toContain(FIRST_PLAN_CLOSE);
    expect(r.message).toBe(GROCERY_ASK);
    expect(r.post_message).toBe(true);
    expect(r.facts.week_link).toBeUndefined();
    expect(said(r)).not.toContain("Updated the plan:");
    expect(r.then ?? null).toBeNull();
    expect(r.messages).toBeUndefined();
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    // The rest of the week is not planned: only their OK does that.
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(0);
  });

  it("a meal the scorer fails after the plan call is revised alone, with its reasons", async () => {
    // Review 2 I2: a change run revises only the meals it changed: the plan call changes Friday's dinner, not well enough.
    const first = meal("2026-12-04", "Dinner", ["Roti", "Veg kurma"]);
    const pasta = meal("2026-12-04", "Dinner", ["Airfryer veg pasta"]);
    const planned = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? first : m));
    const after = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? pasta : m));
    const model = fakeModel({ read: [READ], plan: [{ meals: [first] }], score: [failing(planned, ["2026-12-04 Dinner"]), allPass(after, ["veg"])], revise: [{ meals: [pasta], new_to_family: [] }] });
    const k = await home(model);
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score", "revise", "score"]);
    const revise = model.calls[3].user;
    expect(revise).toContain("- 2026-12-04|Dinner");
    expect(revise).toContain("failed because: household: not the fancy airfryer dinner they make now");
    expect(revise).not.toContain("- 2026-12-03|Dinner");
    expect(dinner(k, "2026-12-04")).toEqual(["Airfryer veg pasta"]);
  });

  it("one sentence kept in three places (a need, the slot's usual words, a routine word): no line of the planner's own, the facts for the Butler", async () => {
    const quote = "Dinner is fancy now and then, otherwise roti sabzi.";
    const read = { routine: { slots: { upsert: [{ name: "Dinner", usual: FANCY }] }, words: { add: [quote] } },
      needs: { upsert: [{ node: "household", text: "fancy dinner now and then", meals: ["Dinner"], said: { quote } }] }, touches: [], answered: [], saved: [], replan: true, change: quote };
    const model = fakeModel({ read: [read], plan: [{ meals: [] }], score: [allPass(WEEK, ["veg"])] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: quote, who: "Yogesh" }] });
    expect(said(r)).not.toMatch(/Saved/);
    expect(r.kept.facts).toHaveLength(1);
  });

  it("the same change when the plan already fits it: the plan changes nothing, no revise, no reply; the saved line and the first plan's ask, no view", async () => {
    const model = fakeModel({ read: [READ], plan: [{ meals: [] }], score: [allPass(WEEK, ["veg"])] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(said(r)).toBe(`dinner: ${FANCY}\n\n${FIRST_PLAN_CLOSE}\n\n${GROCERY_ASK}`);
    expect(r.kept.plan).toBe("already fits");
    expect(r.facts.changed).toBeUndefined();
    expect(dinner(k, "2026-12-04")).toEqual(["Roti", "Matar masala"]);
  });

  // Review 2 I7: the scorer found the change not made and no meal changed: said as not done, never as fitting already. Removal
  // round: no plan-again for it.
  it("the change could not be fitted and no meal changed: said as not done, never as fitting already", async () => {
    const notMade = { ...allPass(WEEK, ["veg"]), needs: [{ id: "veg", met: true, why: "", meals: [] }, { id: "fancy", met: false, why: "no dinner is fancy", meals: [] }] };
    const model = fakeModel({ read: [READ], plan: [{ meals: [] }], score: [notMade] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    // Never planned again, never a revise of every meal; said as not done.
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(r.facts.notes).toContain(NOT_FITTED);
    expect(r.facts.notes).not.toContain(PLAN_FITS);
    expect(r.kept?.plan ?? null).not.toBe("already fits");
    expect(r.facts.changed).toBeUndefined();
  });

  // Review 2 M2: a meal they named that update_plan leaves out (set on the Week page, past) is said, with why.
  // Fix round 6, ruling 8: a meal the family names overrides its Week-page edit lock (review 2 M2's "left out" was for this lock).
  it("a named meal set on the Week page is planned as asked, never left out for its edit", async () => {
    const pasta = meal("2026-12-02", "Dinner", ["Roti", "Pasta"]);
    const model = fakeModel({ plan: [{ meals: [pasta] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-02" && m.meal === "Dinner" ? pasta : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    k.planner.week.plans.saveEdit({ date: "2026-12-02", meal: "Dinner", dishes: [{ dish: "Roti" }, { dish: "Bhindi sabzi" }] }, "Yogesh");
    const r = await k.op("update_plan", { change: null, meals: [{ date: "2026-12-02", meal: "Dinner", want: "pasta" }] });
    expect(r.facts.notes ?? []).not.toContain(namedLeftOut({ date: "2026-12-02", meal: "Dinner" }, "edited"));
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Pasta"]);
  });

  it("a change the read says not to re-plan for: saved, nothing planned or scored", async () => {
    const model = fakeModel({ read: [{ ...READ, replan: false, change: null }] });
    const k = await home(model);
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(k.planner.week.households.load().household.routine.meals.find((m) => m.name === "Dinner")!.usual).toBe(FANCY);
  });

  it("after the OK: tell hands update_plan the change in their words; an edited meal is never listed, and one the model returns anyway is dropped", async () => {
    const wrap = meal("2026-12-03", "Dinner", ["Paneer kathi roll"]);
    const overEdit = meal("2026-12-02", "Dinner", ["Airfryer veg burger"]);
    const model = fakeModel({ read: [READ], plan: [{ meals: [wrap, overEdit] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-03" && m.meal === "Dinner" ? wrap : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    // Wednesday's dinner is the family's own edit: never planned over.
    k.planner.week.plans.saveEdit({ date: "2026-12-02", meal: "Dinner", dishes: [{ dish: "Roti" }, { dish: "Bhindi sabzi" }] }, "Yogesh");
    const told = await k.op("tell", { lines: [{ text: LINE, who: "Yogesh" }] });
    // Owner, 21 Dec: plan_update says a change is needed, with none of its words; the Butler writes the change.
    expect(told.plan_update).toEqual({ kept: [`dinner: ${FANCY}`] });
    const r = await k.op("update_plan", { change: LINE, ...told.plan_update });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(model.calls[1].user).toContain(`What the family asked now: "${LINE}"`);
    expect(model.calls[1].user).not.toContain("- 2026-12-02|Dinner");
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Bhindi sabzi"]);
    expect(dinner(k, "2026-12-03")).toEqual(["Paneer kathi roll"]);
    expect(r.facts.changed).toEqual([{ date: "2026-12-03", day: "Thursday", meal: "Dinner", dishes: "Paneer kathi roll" }]);
    expect(said(r)).not.toContain(FIRST_PLAN_CLOSE);
  });

  it("no plan ahead: the change is saved only, nothing is planned or scored", async () => {
    const model = fakeModel({ read: [READ] });
    const k = await home(model, { plan: [] });
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).not.toContain("score");
    expect(model.purposes()).not.toContain("plan");
    expect(k.planner.week.households.load().household.routine.meals.find((m) => m.name === "Dinner")!.usual).toBe(FANCY);
  });

  it("a line that changes nothing about food: the planner says nothing", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await tellAndUpdate(k, { lines: [{ text: "thanks, see you later", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(said(r)).toBe("");
  });

  it("a meal less than four hours away today is never planned again", async () => {
    const today = [meal("2026-12-01", "Lunch", ["Rice", "Chana dal"]), meal("2026-12-01", "Dinner", ["Roti", "Lauki sabzi"])];
    const plan = [...today, ...WEEK];
    const burger = meal("2026-12-01", "Dinner", ["Airfryer veg burger"]);
    const model = fakeModel({ read: [READ], plan: [{ meals: [burger] }], score: [allPass(plan.map((m) => (m.date === "2026-12-01" && m.meal === "Dinner" ? burger : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan });
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    // 10:00 now: lunch (13:00) is under four hours away, dinner (20:00) is not.
    expect(model.calls[1].user).toContain("- 2026-12-01|Dinner");
    expect(model.calls[1].user).not.toContain("- 2026-12-01|Lunch");
    expect(k.planner.week.plans.list("2026-12-01", "2026-12-01").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Rice", "Chana dal"]);
    expect(dinner(k, "2026-12-01")).toEqual(["Airfryer veg burger"]);
  });

  it("lockedSoon: past days, edits, and today's meals under four hours away; no clock keeps all of today", () => {
    const row = (date: string, m: string, edited = false) => ({ ...meal(date, m, ["X"]), id: `${date}${m}`, edited, created_at: "", asked: [] }) as never;
    const meals = [row("2026-11-30", "Dinner"), row("2026-12-01", "Breakfast"), row("2026-12-01", "Lunch"), row("2026-12-01", "Dinner"), row("2026-12-02", "Lunch", true), row("2026-12-02", "Dinner")];
    const slots = HOUSEHOLD.routine.meals;
    expect([...lockedSoon(meals, "2026-12-01", "10:00", slots)].sort()).toEqual(["2026-11-30 Dinner", "2026-12-01 Breakfast", "2026-12-01 Lunch", "2026-12-02 Lunch"]);
    expect([...lockedSoon(meals, "2026-12-01", "16:30", slots)]).toContain("2026-12-01 Dinner");
    expect([...lockedSoon(meals, "2026-12-01", undefined, slots)]).toContain("2026-12-01 Dinner");
  });
});

// Fix round 5 (live 15 t9/t9b): "Change Tuesday dinner" → "You pick" on a dinner set on the Week page went to update_plan with
// meals [] and nothing changed ("couldn't fit"). The edited meal is still named, and update_plan says why it stays; a change that
// names a meal by weekday and meal, sent with no meals, plans that meal.
describe("a change naming one meal", () => {
  const pick = { touches: [{ date: "2026-12-03", meal: "Dinner", want: "the assistant picks a new dinner", remove: [], keep: "this_time" }], answered: [], saved: [] };
  // Fix round 6, ruling 8: a meal the family names in chat overrides its Week-page edit lock; an unnamed re-plan still keeps it.
  it("a meal set on the Week page and named in chat is changed; a re-plan that does not name it keeps it as the family set it", async () => {
    const changed = meal("2026-12-03", "Dinner", ["Roti", "Paneer bhurji"]);
    const edited = ["Roti", "Aloo gobi", "Kachumber salad"];
    const model = fakeModel({ read: [pick], plan: [{ meals: [changed] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-03" && m.meal === "Dinner" ? changed : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    k.planner.week.plans.saveEdit({ date: "2026-12-03", meal: "Dinner", dishes: edited.map((dish) => ({ dish })) }, "family");
    const told = await k.op("tell", { lines: [{ text: "Change Thursday dinner.", who: "Yogesh" }, { text: "You pick.", who: "Yogesh" }] });
    expect(told.plan_update).toEqual({ kept: ["Thursday dinner: the assistant picks a new dinner, for this Thursday only"] });
    const r = await k.op("update_plan", { change: null, meals: [{ date: "2026-12-03", meal: "Dinner", want: "the assistant picks a new dinner" }], ...told.plan_update });
    expect(r.ok).toBe(true);
    expect(r.facts.notes ?? []).not.toContain(namedLeftOut({ date: "2026-12-03", meal: "Dinner" }, "edited"));
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain("2026-12-03|Dinner");
    expect(dinner(k, "2026-12-03")).toEqual(["Roti", "Paneer bhurji"]);
  });

  it("an unnamed re-plan keeps a meal set on the Week page: it is never listed for the plan, and code drops it if returned", async () => {
    const wed = meal("2026-12-02", "Dinner", ["Roti", "Paneer bhurji"]), thu = meal("2026-12-03", "Dinner", ["Roti", "Palak paneer"]);
    const after = WEEK.map((m) => (m.date === "2026-12-02" && m.meal === "Dinner" ? wed : m));
    const model = fakeModel({ plan: [{ meals: [wed, thu] }], score: [allPass(after, ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const edited = ["Roti", "Aloo gobi", "Kachumber salad"];
    k.planner.week.plans.saveEdit({ date: "2026-12-03", meal: "Dinner", dishes: edited.map((dish) => ({ dish })) }, "family");
    const r = await k.op("update_plan", { change: "we like paneer at dinner", meals: [] });
    expect(r.ok).toBe(true);
    expect(model.calls.find((c) => c.purpose === "plan")!.user).not.toContain("2026-12-03|Dinner");
    expect(dinner(k, "2026-12-03")).toEqual(edited);
  });

  it("update_plan with no meals but a change naming Thursday dinner plans that dinner", async () => {
    const changed = meal("2026-12-03", "Dinner", ["Roti", "Paneer bhurji"]);
    const model = fakeModel({ plan: [{ meals: [changed] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-03" && m.meal === "Dinner" ? changed : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await k.op("update_plan", { change: "Change Thursday dinner; Yogesh said 'You pick.'", meals: [] });
    expect(r.ok).toBe(true);
    expect(dinner(k, "2026-12-03")).toEqual(["Roti", "Paneer bhurji"]);
    expect(mealsNamedIn("Change Thursday dinner", WEEK)).toEqual([{ date: "2026-12-03", meal: "Dinner" }]);
    expect(mealsNamedIn("Change dinner", WEEK)).toEqual([]);
    expect(mealsNamedIn("Thursday is busy", WEEK)).toEqual([]);
  });
});

// A target still missed after the last round (owner, 15 Dec; 20 Dec): said as data with what is in the way, once: again only when
// its numbers change, a new week is planned, or the family asks about that person.
describe("update_plan with a target still missed", () => {
  const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
  const two = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
  const week = WEEK.map((m) => two(m.date, m.meal, m.dishes));
  const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, ...extra });
  const like = (text: string) => ({ touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text, hard: false, said: { quote: `dad ${text.toLowerCase()}` } }] },
    replan: true, change: `dad ${text.toLowerCase()}` });
  async function family(model: ReturnType<typeof fakeModel>) {
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = k.planner.week.households.load();
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), person("dad", "Dad"),
      person("mom", "Mom", { targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Mom needs 200 g protein" } }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    return k;
  }

  // No meal changed: nothing shown, and no shortfall said for days not shown (the smallest reading of "said once"; report Q).
  it("nothing changed: no changed meals and no shortfall, the fit as a fact", async () => {
    const model = fakeModel({ read: [like("Likes less oil")], plan: [{ meals: [] }], score: [allPass(week, ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const told = await k.op("tell", { lines: [{ text: "dad likes less oil", who: "Yogesh" }] });
    // Review 2 I6: the needs saved and what was kept travel inside plan_update.
    expect(told.plan_update).toEqual({ needs: ["likes-less-oil"], kept: ["Dad: likes less oil"] });
    const r = await k.op("update_plan", { change: "Dad likes less oil", ...told.plan_update });
    expect(r.facts.changed).toBeUndefined();
    // Stage's answers (owner 20 Dec): that the plan already fits is a fact for the Butler (PLAN_FITS), never a line to send.
    expect(r.message).toBeUndefined();
    expect(r.facts.still_short).toBeUndefined();
  });

  it("the target reaches the plan call as the family's firm numbers, never the scorer as a plate finding", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ read: [like("Likes pasta")], plan: [{ meals: [pasta] }], score: [allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const told = await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] });
    await k.op("update_plan", { change: "Dad likes pasta", ...told.plan_update });
    const plan = model.calls.find((c) => c.purpose === "plan")!;
    expect(plan.user).toContain("Their nutrition targets (the family's own numbers, firm: choose dishes that meet them, never by changing portions):");
    const score = model.calls.find((c) => c.purpose === "score")!;
    // The scorer judges a target on its own item from the day totals (decide.ts, 5.7.0-beta.8), never as a finding on a plate.
    expect(score.user).not.toContain("of their 200 g a day");
  });

  it("said once: a later change that leaves the same numbers does not repeat it; a question naming her says it again", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const after = week.map((m, i) => (i === 0 ? pasta : m));
    const ask = { touches: [], answered: [], saved: [], plan_question: "is mom getting enough protein?", plan_meals: [] };
    const model = fakeModel({ read: [like("Likes pasta"), like("Likes rolls"), ask], plan: [{ meals: [pasta] }, { meals: [] }], score: [allPass(after, ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const r1 = await k.op("update_plan", { change: "dad likes pasta", ...(await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] })).plan_update });
    expect(r1.facts.still_short.some((x: { person: string }) => x.person === "Mom")).toBe(true);
    expect(k.planner.week.households.load().setup.shortSaid).toEqual(["mom|protein_g|200|"]);
    expect(Object.keys(k.planner.week.households.load().setup.shortSaidAs ?? {})).toEqual(["mom|protein_g|200|"]);
    const r2 = await k.op("update_plan", { change: "dad likes rolls", ...(await k.op("tell", { lines: [{ text: "dad likes rolls", who: "Yogesh" }] })).plan_update });
    expect(r2.facts?.still_short).toBeUndefined();
    // Said before, the next plan call is told so: never chased, never lowered.
    expect(model.calls.filter((c) => c.purpose === "plan")[1]!.user).toContain("told");
    const r3 = await k.op("tell", { lines: [{ text: "is mom getting enough protein?", who: "Yogesh" }] });
    expect(r3.facts.still_short.some((x: { person: string }) => x.person === "Mom")).toBe(true);
  });

  // Fix round 5 (live 15 t8): said over Sunday to Sunday, a later answer showing only Monday said it again (the week of its first
  // day differed). Days inside the weeks said, with totals inside the range said, are nothing new.
  it("said over two weeks, a later answer showing one day of the second week does not repeat it", async () => {
    const span = [two("2026-12-06", "Lunch", ["Rice", "Toor dal"]), two("2026-12-07", "Lunch", ["Rice", "Moong dal"])];
    const changed = two("2026-12-07", "Lunch", ["Rice", "Masoor dal"]);
    const model = fakeModel({ read: [like("Likes rolls")], plan: [{ meals: [changed] }], score: [allPass([span[0]!, changed], ["veg"])], numbers: [numbers] });
    const k = await family(model);
    k.planner.week.plans.save(span, "app");
    const cur = k.planner.week.households.load();
    // Said before (as an earlier answer left it) over 6 to 7 Dec: Sunday, then Monday of the next week, at 10 to 20 g a day.
    k.planner.week.households.save({ ...cur, setup: { ...cur.setup, shortSaid: ["mom|protein_g|200|"], shortSaidAs: { "mom|protein_g|200|": { on: "2026-12-01", sig: "2026-12-06..2026-12-07|10-20" } } } }, "test");
    const r = await k.op("update_plan", { change: "dad likes rolls", ...(await k.op("tell", { lines: [{ text: "dad likes rolls", who: "Yogesh" }] })).plan_update });
    expect(r.facts.changed.map((m: { date: string }) => m.date)).toEqual(["2026-12-07"]);
    expect(r.facts?.still_short).toBeUndefined();
  });

  // Live 16 bug 5 (t9b): a shortfall said at 35 to 47 g was said again when a day moved up to 48 g, closer to the minimum. For an
  // "at least" target only a new low is new; for an "at most" target only a new high.
  it("a day moving closer to a minimum, past the range said, does not repeat the shortfall; a new low does", async () => {
    const span = [two("2026-12-06", "Lunch", ["Rice", "Toor dal"]), two("2026-12-07", "Lunch", ["Rice", "Moong dal"])];
    const changed = two("2026-12-07", "Lunch", ["Rice", "Masoor dal"]);
    const run = async (sig: string) => {
      const model = fakeModel({ read: [like("Likes rolls")], plan: [{ meals: [changed] }], score: [allPass([span[0]!, changed], ["veg"])], numbers: [numbers] });
      const k = await family(model);
      k.planner.week.plans.save(span, "app");
      const cur = k.planner.week.households.load();
      k.planner.week.households.save({ ...cur, setup: { ...cur.setup, shortSaid: ["mom|protein_g|200|"], shortSaidAs: { "mom|protein_g|200|": { on: "2026-12-01", sig } } } }, "test");
      return k.op("update_plan", { change: "dad likes rolls", ...(await k.op("tell", { lines: [{ text: "dad likes rolls", who: "Yogesh" }] })).plan_update });
    };
    // Said at 0 to 1 g a day: every day now is higher, closer to the 200 g minimum: nothing new.
    expect((await run("2026-12-06..2026-12-07|0-1")).facts?.still_short).toBeUndefined();
    // Said at 150 to 160 g a day: the days now are lower, further from it: said again.
    expect((await run("2026-12-06..2026-12-07|150-160")).facts?.still_short?.length).toBe(1);
  });

  // Fix round 5 (live 15 t10): "how much protein did Ekta get today" read as no plan question, and four tell calls returned no
  // numbers. The read is told it is a plan question about that day's meals; its answer carries her whole-day numbers.
  it("a question about someone's numbers on a day answers that day's whole-day numbers", async () => {
    const q = { touches: [], answered: [], saved: [], plan_question: "how much protein did mom get on Wednesday?",
      plan_meals: [{ date: "2026-12-02", meal: "Breakfast" }, { date: "2026-12-02", meal: "Lunch" }, { date: "2026-12-02", meal: "Dinner" }] };
    // The dishes' numbers are known from an earlier plan update, as in the live run.
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ read: [like("Likes pasta"), q], plan: [{ meals: [pasta] }], score: [allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], numbers: [numbers] });
    const k = await family(model);
    await k.op("update_plan", { change: "dad likes pasta", ...(await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] })).plan_update });
    const r = await k.op("tell", { lines: [{ text: "how much protein did mom get on Wednesday?", who: "Yogesh" }] });
    expect(READ_SYSTEM).toContain("A question about someone's numbers on a day");
    const mom = r.facts.nutrition.find((x: { person?: string; who?: string }) => (x.person ?? x.who) === "Mom");
    expect(mom.date).toBe("2026-12-02");
  });

  // Owner, 21 Dec: the planner's last round names what blocks a target still short, in its left_out (the family's rule, and the
  // change it would make if allowed: who, the meal, the days, the dish, what it replaces); code works out the day totals and drops
  // none but a plate breaking a rule. No model call words them.
  const blocked = (x: object) => ({ what: "Paneer tikka", why: "dinner kept light", who: "mom", nutrient: "protein_g", meal: "Dinner", days: ["2026-12-02", "2026-12-04"], instead: null, ...x });
  it("what is in the way: the planner's own change, with who, the meal, the days, the dish and what it replaces, and the day total code works out", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    // The third names a day whose plate has the dish already (Thursday's Aloo gobi): that day is no day of the choice.
    const ways = [blocked({}), blocked({ what: "Rajma", why: "lunch is rice and dal", meal: "Lunch", days: ["2026-12-03"], instead: "Moong dal" }),
      blocked({ what: "Aloo gobi", why: "dinner kept light.", days: ["2026-12-02", "2026-12-03"] })];
    const ask = { touches: [], answered: [], saved: [], plan_question: "is mom getting enough protein?", plan_meals: [] };
    const model = fakeModel({ read: [like("Likes pasta"), ask], plan: [{ meals: [pasta], left_out: ways }], score: [allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const r = await k.op("update_plan", { change: "Dad likes pasta", ...(await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] })).plan_update });
    const mom = r.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    expect(mom.in_the_way).toHaveLength(3);
    expect(mom.in_the_way[0]).toMatch(/^dinner kept light: Paneer tikka for Mom at Dinner on Wed 2 and Fri 4, added beside what they have \(about \d+(–\d+)? g protein a day\)$/);
    expect(mom.in_the_way[1]).toMatch(/^lunch is rice and dal: Rajma for Mom at Lunch on Thu 3, in place of Moong dal \(about \d+(–\d+)? g protein a day\)$/);
    expect(mom.in_the_way[2]).toMatch(/^dinner kept light: Aloo gobi for Mom at Dinner on Wed 2, added beside what they have \(about \d+(–\d+)? g protein a day\)$/);
    expect(model.purposes()).not.toContain("in_the_way");
    // Saying them as choices is facts_say's (owner 20 Dec), never the fact's.
    expect(mom.fact).not.toContain("nothing changes until they pick one");
    expect(r.facts_say).toContain("say these once as choices, with those as given; nothing changes until they pick one");
    // Nothing on the plan changed for it.
    expect(k.planner.week.plans.list("2026-12-02", "2026-12-04").some((m) => m.dishes.includes("Paneer tikka"))).toBe(false);
    // A plain question about her numbers after it (no plan run) says the shortfall and offers no fresh choices.
    const q = await k.op("tell", { lines: [{ text: "is mom getting enough protein?", who: "Yogesh" }] });
    expect(q.plan_update ?? null).toBeNull();
    const again = q.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    expect(again.fact).toStartWith("Mom's target of at least 200 g protein a day is not reachable");
    expect(again.in_the_way).toBeUndefined();
  });

  it("the plan and revise prompts ask for the blocker in left_out, in plain words; the schema carries its fields", async () => {
    const { PLAN_SCHEMA, REVISE_SYSTEM, TARGET_HABIT_RULE } = await import("./plan");
    const flat = (t: string) => t.replace(/\s+/g, " ");
    expect(flat(TARGET_HABIT_RULE)).toContain("When a person's target stays short because one of the family's own rules (a need, how they eat a meal, what they said about a dish) keeps out the change that would close it, put that change in left_out as you would make it if they allowed it: who, the target's nutrient, why (that rule, in their words), the dish, the meal, the days it goes in, and the dish on their plate it replaces (none when it goes beside what they have). Offer changes a family would accept: varied dishes spread over the days it stays short, each on some of those days, never one dish on every meal. A change really meant for every day has every day it stays short as its days. A hard rule is never one of these.");
    expect(PLAN_SCHEMA.properties.left_out.items.properties.days.description).toBe("Only for a target still short: the dates (YYYY-MM-DD) it goes in.");
    expect(flat(REVISE_SYSTEM)).toContain(flat(TARGET_HABIT_RULE));
    expect(Object.keys(PLAN_SCHEMA.properties.left_out.items.properties)).toEqual(["what", "why", "who", "nutrient", "meal", "days", "instead"]);
  });

  // Live 16 bugs 3 and 4 (prompt text): with no choices the Butler says the plan can't reach it and offers nothing; a yes to an offer
  // of its own saves nothing; a meal asked changed with no dish named is the planner's pick, never a "what instead" question.
  it("the words for no choices, a yes to nothing on offer, and a meal changed with no dish named", async () => {
    const { factsSay } = await import("./routes");
    expect(factsSay(false, { short: true })).toContain("With no `in_the_way`, say this plan can't reach it and offer nothing");
    const s = READ_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("A yes to something the assistant offered on its own (no choice the planner gave, no question in the plan's own words) saves nothing and touches no meal");
    expect(s).toContain("A planned meal they only ask to change, naming no dish and no reason: a touch with keep \"this_time\" and nothing in \"question\".");
  });

  // The planner naming the person or the nutrient in words (live 16 bug 3: such answers were dropped as no match) is still named.
  it("what is in the way given with the person's name and the nutrient's word is still named", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ read: [like("Likes pasta")], plan: [{ meals: [pasta], left_out: [blocked({ who: "Mom", nutrient: "protein" })] }], score: [allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const r = await k.op("update_plan", { change: "Dad likes pasta", ...(await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] })).plan_update });
    const mom = r.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    expect(mom.in_the_way[0]).toMatch(/^dinner kept light: Paneer tikka for Mom at Dinner/);
  });

  // Fix round 5 (live 15 t4): "80 g a day" was saved with no re-plan and no choices ("in the way: nothing named"). A new or changed
  // number target goes to the planner like a new like; still short after the rounds, the answer says it once, new, with what is in
  // the way, even when no meal changed; tell itself says nothing of it (the update's answer does).
  it("a changed number target re-plans, and still short after it, the update's answer says it with the planner's choices", async () => {
    const read = { touches: [], answered: [], saved: ["Mom's protein target: at least 250 g a day."], replan: false,
      nutrition: { targets: { upsert: [{ node: "mom", nutrient: "protein_g", min: 250, said: { quote: "250 g a day" } }] } } };
    const model = fakeModel({ read: [read], plan: [{ meals: [], left_out: [blocked({ days: [] })] }], score: [allPass(week, ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const told = await k.op("tell", { lines: [{ text: "250 g a day", who: "Yogesh" }] });
    expect(told.plan_update?.targets).toEqual(["mom"]);
    expect(told.plan_update?.change).toBeUndefined();
    expect(told.facts?.still_short ?? []).toEqual([]);
    const r = await k.op("update_plan", { change: "Mom: at least 250 g protein a day", ...told.plan_update });
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    const mom = r.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    // No days given: the short days.
    expect(mom.in_the_way[0]).toStartWith("dinner kept light: Paneer tikka for Mom at Dinner on Wed 2, Thu 3 and Fri 4, added beside what they have");
  });

  // Review 2 I8: a hard rule is never a choice: a change whose plate breaks a hard rule code checks is dropped.
  it("what is in the way never offers a hard rule: a change breaking one is dropped", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ read: [like("Likes pasta")], plan: [{ meals: [pasta], left_out: [blocked({}), blocked({ what: "Sprouts salad" })] }], score: [allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], numbers: [numbers] });
    const k = await family(model);
    const stored = k.planner.week.households.load();
    const tree = stored.household.tree.map((n) => (n.id === "mom" ? { ...n, needs: [{ id: "no-paneer", text: "no paneer", meals: [], hard: true, said: { quote: "no paneer for mom" } }] } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const r = await k.op("update_plan", { change: "Dad likes pasta", ...(await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] })).plan_update });
    const mom = r.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    expect(mom.in_the_way).toHaveLength(1);
    expect(mom.in_the_way[0]).toContain("Sprouts salad");
  });
});

// Fix round 10 (live run 12): "Viru wants to eat a bit lighter" was judged NOT MET on the plan as a whole, with no meal named; the
// Butler claimed lighter plates. Still unmet after the plan call, the answer says so as a fact.
describe("update_plan with a soft wish the scorer ties to no meal", () => {
  it("still not met, the facts say so", async () => {
    const both = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes,
      plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
    const week = [both("2026-12-02", "Lunch", ["Rice", "Toor dal"]), both("2026-12-03", "Lunch", ["Rice", "Moong dal"])];
    const read = { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text: "Eat a bit lighter", hard: false, nutrients: ["kcal"], said: { quote: "dad wants to eat a bit lighter" } }] },
      replan: true, change: "dad wants to eat a bit lighter" };
    let kit: Awaited<ReturnType<typeof home>> | null = null;
    const lighterId = () => kit!.planner.week.households.load().household.tree.flatMap((n) => n.needs ?? []).find((x) => x.text === "Eat a bit lighter")!.id;
    const score = () => ({ ...allPass(week, ["veg"]), needs: [{ id: "veg", met: true, why: "kept", meals: [] }, { id: lighterId(), met: false, why: "the meals are as heavy as before", meals: [] }] });
    const model = fakeModel({ read: [read], plan: [{ meals: [] }], score: [score] });
    kit = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = kit.planner.week.households.load();
    const person = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true } });
    kit.planner.week.households.save({ ...stored, household: { ...stored.household, tree: [...stored.household.tree, person("dad", "Dad"), person("mom", "Mom")] } as never }, "test");
    const told = await kit.op("tell", { lines: [{ text: "dad wants to eat a bit lighter", who: "Yogesh" }] });
    expect(told.plan_update).toBeTruthy();
    const r = await kit.op("update_plan", { change: "Dad wants to eat a bit lighter", ...told.plan_update });
    expect(said(r)).toContain(`Dad's "Eat a bit lighter" is not met by the plan yet`);
  });
});

// 5.7.0-beta.8 (the rounds eval: a like was saved and nothing re-planned): a newly saved like always goes to the planner, with the
// family's words when the read gave none; when no meal fits it, it waits for the next plan and the answer says so.
describe("a new like re-plans", () => {
  const likeRead = { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "household", text: "likes a new dish", hard: false, said: { quote: "we like a new dish" } }] }, replan: false, change: null };

  it("the read said not to re-plan: re-planned anyway, with the family's own words as the change", async () => {
    const dish = meal("2026-12-04", "Dinner", ["New dish"]);
    const model = fakeModel({ read: [likeRead], plan: [{ meals: [dish] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? dish : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await tellAndUpdate(k, { lines: [{ text: "we like a new dish", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(model.calls[1]!.user).toContain('What the family asked now: "we like a new dish"');
    expect(dinner(k, "2026-12-04")).toEqual(["New dish"]);
    expect(r.facts.next_plan).toBeUndefined();
  });

  // Review 2 M1: a like the plan placed nowhere still waits for the next plan when another meal changed for something else (here a
  // hard rule saved in the same message breaks Wednesday's dinner, which is planned again).
  it("a like placed nowhere waits for the next plan even when a meal changed for a hard rule beside it", async () => {
    const read = { touches: [], answered: [], saved: [], replan: false, change: null, needs: { upsert: [
      { node: "household", text: "likes a new dish", hard: false, said: { quote: "we like a new dish" } },
      { node: "household", text: "no bhindi", hard: true, said: { quote: "and no bhindi from now on" } }] } };
    const fixed = meal("2026-12-02", "Dinner", ["Roti", "Aloo matar"]);
    const model = fakeModel({ read: [read], plan: [{ meals: [fixed] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-02" && m.meal === "Dinner" ? fixed : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const told = await k.op("tell", { lines: [{ text: "we like a new dish, and no bhindi from now on", who: "Yogesh" }] });
    // Owner, 21 Dec: plan_update names no meal; update_plan finds the meal the hard rule breaks from the needs it saved.
    expect(told.plan_update.meals).toBeUndefined();
    const r = await k.op("update_plan", { change: "We like a new dish, and no bhindi from now on", ...told.plan_update });
    expect(r.facts.changed.map((m: any) => `${m.date} ${m.meal}`)).toEqual(["2026-12-02 Dinner"]);
    expect(r.facts.next_plan).toEqual(["Household: likes a new dish"]);
  });

  // Fix round 3 (the controller's ruling): a like is placed only when its dish is on a changed meal, whatever else changed.
  it("a meal changed but the like's dish is on none of the changed meals: it waits for the next plan", async () => {
    const read = { ...likeRead, needs: { upsert: [{ node: "household", text: "likes pasta", hard: false, said: { quote: "we like pasta" } }] } };
    const other = meal("2026-12-04", "Dinner", ["Roti", "Aloo matar"]);
    const model = fakeModel({ read: [read], plan: [{ meals: [other] }], score: [allPass(WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? other : m)), ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await tellAndUpdate(k, { lines: [{ text: "we like pasta", who: "Yogesh" }] });
    expect(dinner(k, "2026-12-04")).toEqual(["Roti", "Aloo matar"]);
    expect(r.facts.next_plan).toEqual(["Household: likes pasta"]);
  });

  it("no meal changed for it: the facts say it is saved for the next plan, and facts_say tells the Butler to say so", async () => {
    const model = fakeModel({ read: [likeRead], plan: [{ meals: [] }], score: [allPass(WEEK, ["veg"])] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const told = await k.op("tell", { lines: [{ text: "we like a new dish", who: "Yogesh" }] });
    expect(told.plan_update).toBeTruthy();
    const r = await k.op("update_plan", { change: "We like a new dish", ...told.plan_update });
    expect(r.facts.next_plan).toEqual(["Household: likes a new dish"]);
    expect(r.facts.notes ?? []).not.toContain(expect.stringContaining("already fits"));
    expect(r.facts_say).toContain("`next_plan` is a like no meal this week fits: say plainly it is saved for the next plan");
  });
});
