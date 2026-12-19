// The generic path (owner, 10 Dec): a household change with no meal named re-checks the plan ahead against the household as it
// is now, with the same scorer and revise loop as every plan. Only the meals that no longer fit change; locked ones (past, the
// family's own edits, today's meals less than four hours away) never do. The message is code's: the first plan again while it is
// open, else "Updated the plan:" with the changed days; nothing to change says so in one line. No reply call.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, numbersAnswer, tellAndUpdate, said } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import { FIRST_PLAN_CLOSE } from "./keep";
import { lockedSoon } from "./cycle";
import { GROCERY_ASK } from "./grocery";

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
/** The live run's read: a household change only (dinner's usual words), no touch, no meal named. */
const READ = { routine: { slots: { upsert: [{ name: "Dinner", usual: FANCY }] } }, touches: [], answered: [], saved: ["Dinner is sometimes fancy, airfryer."] };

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

describe("the generic path: a household change re-checks the plan ahead", () => {
  it("a change to dinner never re-plans a lunch that fails on an old score", async () => {
    const model = fakeModel({ read: [READ], score: [failing(WEEK, ["2026-12-04 Lunch"])] });
    const k = await home(model);
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "score"]);
  });

  it("first plan open, a routine change breaks one dinner: only it is planned again; the first plan again, closed by its line", async () => {
    const pasta = meal("2026-12-04", "Dinner", ["Airfryer veg pasta"]);
    const after = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? pasta : m));
    const model = fakeModel({ read: [READ], score: [failing(WEEK, ["2026-12-04 Dinner"]), allPass(after, ["veg"])], revise: [{ meals: [pasta], new_to_family: [] }] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "score", "revise", "score"]);
    // Only the failing meal went to the revise call.
    const revise = model.calls[2].user;
    expect(revise).toContain("- 2026-12-04|Dinner");
    expect(revise).not.toContain("- 2026-12-03|Dinner");
    expect(dinner(k, "2026-12-04")).toEqual(["Airfryer veg pasta"]);
    expect(dinner(k, "2026-12-03")).toEqual(["Roti", "Aloo gobi"]);
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Bhindi sabzi"]);
    expect(r.post_message).toBeUndefined();
    expect(said(r)).toStartWith("Wednesday to Friday is planned.\n\n*Wednesday*\n• Breakfast: Poha\n");
    expect(said(r)).toContain("*Friday*\n• Breakfast: Poha\n• Lunch: Rice, Masoor dal\n• Dinner: Airfryer veg pasta");
    expect(said(r)).toContain(`Saved for dinner: ${FANCY}.`);
    // Stage 5.6.2: a change to the open first plan brings the grocery question after its close (firstPlan.changed).
    expect(said(r)).toEndWith(`\n\n${FIRST_PLAN_CLOSE}\n\n${GROCERY_ASK}`);
    expect(said(r)).not.toContain("Week page");
    expect(said(r)).not.toContain("Updated the plan:");
    expect(r.then ?? null).toBeNull();
    expect(r.messages).toBeUndefined();
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    // The rest of the week is not planned: only their OK does that.
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-08")).toHaveLength(0);
  });

  it("a round that fixes the meal the change is about is kept, even when the scorer's noise fails a meal it is not about", async () => {
    const pasta = meal("2026-12-04", "Dinner", ["Airfryer veg pasta"]);
    const after = WEEK.map((m) => (m.date === "2026-12-04" && m.meal === "Dinner" ? pasta : m));
    const model = fakeModel({ read: [READ], score: [failing(WEEK, ["2026-12-04 Dinner"]), failing(after, ["2026-12-02 Lunch", "2026-12-03 Lunch"])],
      revise: [{ meals: [pasta], new_to_family: [] }] });
    const k = await home(model);
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(dinner(k, "2026-12-04")).toEqual(["Airfryer veg pasta"]);
  });

  it("one sentence kept in three places (a need, the slot's usual words, a routine word): no line of the planner's own, the facts for the Butler", async () => {
    const quote = "Dinner is fancy now and then, otherwise roti sabzi.";
    const read = { routine: { slots: { upsert: [{ name: "Dinner", usual: FANCY }] }, words: { add: [quote] } },
      needs: { upsert: [{ node: "household", text: "fancy dinner now and then", meals: ["Dinner"], said: { quote } }] }, touches: [], answered: [], saved: [] };
    const model = fakeModel({ read: [read], score: [allPass(WEEK, ["veg"])] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: quote, who: "Yogesh" }] });
    expect(said(r).match(/Saved/g)).toHaveLength(1);
  });

  it("the same change when the plan already fits it: no revise, no reply; the saved line and the first plan's ask, no view", async () => {
    const model = fakeModel({ read: [READ], score: [allPass(WEEK, ["veg"])] });
    const k = await home(model);
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "score"]);
    expect(said(r)).toBe(`Saved for dinner: ${FANCY}.\n\n${FIRST_PLAN_CLOSE}\n\n${GROCERY_ASK}`);
    expect(r.view).toBeNull();
    expect(r.post_message).toBeUndefined();
    expect(dinner(k, "2026-12-04")).toEqual(["Roti", "Matar masala"]);
  });

  it("after the OK, a change breaking a meal mid-week: the changed meal as a fact; an edited meal is kept", async () => {
    const wrap = meal("2026-12-03", "Dinner", ["Paneer kathi roll"]);
    const model = fakeModel({ read: [READ], score: [failing(WEEK, ["2026-12-02 Dinner", "2026-12-03 Dinner"]), allPass(WEEK.map((m) => (m.date === "2026-12-03" && m.meal === "Dinner" ? wrap : m)), ["veg"])],
      revise: [{ meals: [wrap], new_to_family: [] }] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    // Wednesday's dinner is the family's own edit: never planned over.
    k.planner.week.plans.saveEdit({ date: "2026-12-02", meal: "Dinner", dishes: [{ dish: "Roti" }, { dish: "Bhindi sabzi" }] }, "Yogesh");
    const r = await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "score", "revise", "score"]);
    expect(model.calls[2].user).not.toContain("- 2026-12-02|Dinner");
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Bhindi sabzi"]);
    expect(dinner(k, "2026-12-03")).toEqual(["Paneer kathi roll"]);
    expect(r.changed.map((c: { date: string }) => c.date)).toEqual(["2026-12-03"]);
    expect(said(r)).toContain("*Thursday*\n• Breakfast: Upma\n• Lunch: Rice, Moong dal\n• Dinner: Paneer kathi roll");
    expect(said(r)).not.toContain("*Friday*");
    expect(said(r)).toContain(`Saved for dinner: ${FANCY}.`);
    expect(said(r)).not.toContain("already fits");
    expect(said(r)).not.toContain(FIRST_PLAN_CLOSE);
  });

  it("no plan ahead: the change is saved only, nothing is scored", async () => {
    const model = fakeModel({ read: [READ] });
    const k = await home(model, { plan: [] });
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    expect(model.purposes()).not.toContain("score");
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
    const model = fakeModel({ read: [READ], score: [failing(plan, ["2026-12-01 Lunch", "2026-12-01 Dinner"]), allPass(plan.map((m) => (m.date === "2026-12-01" && m.meal === "Dinner" ? burger : m)), ["veg"])],
      revise: [{ meals: [burger], new_to_family: [] }] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan });
    await tellAndUpdate(k, { lines: [{ text: LINE, who: "Yogesh" }] });
    // 10:00 now: lunch (13:00) is under four hours away, dinner (20:00) is not.
    expect(model.calls[2].user).toContain("- 2026-12-01|Dinner");
    expect(model.calls[2].user).not.toContain("- 2026-12-01|Lunch");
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

// update_plan with a target still missed after the last round (owner, 15 Dec): nothing changed, and the reply says where the
// person is, never "The plan already fits that."
describe("update_plan with a target still missed", () => {
  it("nothing changed: the gap line in place of the fits line", async () => {
    const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
    const read = { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text: "Less oil in his food", hard: false, said: { quote: "less oil for dad" } }] } };
    const model = fakeModel({ read: [read], score: [allPass(WEEK, ["veg"])], revise: [{ meals: WEEK, new_to_family: [] }], numbers: [numbers] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const stored = k.planner.week.households.load();
    const dad = { id: "dad", kind: "person", name: "Dad", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true },
      targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Dad needs 200 g protein" } }] };
    // Tracking is the family's switch (owner, 16 Dec): on, on the household node.
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), dad];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const told = await k.op("tell", { lines: [{ text: "less oil for dad", who: "Yogesh" }] });
    expect(told.plan_update).toBeTruthy();
    const r = await k.op("update_plan", { meals: told.plan_update.meals });
    expect(r.changed).toEqual([]);
    expect(said(r)).not.toContain("Updated the plan");
    expect(said(r)).not.toContain("already fits");
    // Dad's own target is what this change is about: his gap is said as data, though nothing changed (round 4: no view then).
    expect(r.still_short.length).toBeGreaterThan(0);
    expect(r.still_short[0]).toMatchObject({ person: "Dad", what: "protein", aim: "at least 200 g" });
  });

  // Owner, 19 Dec ("do the 4 rounds of review that we do today and then call it quits after that"; live run 14: "Anay likes pasta"
  // re-planned 49 plates for Ekta's protein, and the Butler repeated her shortfall): a like about one person never revises for
  // another person's target, and a target already said to be out of reach is not said again on it, though her plate changed.
  // Supersedes re-review 8 R8-1.
  it("a like about one person: another's target is not chased, and her shortfall said before is not said again", async () => {
    const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
    const read = { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text: "Likes pasta", hard: false, said: { quote: "dad likes pasta" } }] } };
    const two = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
    const week = WEEK.map((m) => two(m.date, m.meal, m.dishes));
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const fail = (meals: PlannedMeal[]) => { const s = allPass(meals, ["veg"]); return { ...s, meals: s.meals.map((m, i) => (i === 0 ? { ...m, plates: m.plates.map((p) => (p.who === "dad" ? { ...p, score: 3, ok: false, why: "no pasta" } : p)) } : m)) }; };
    const model = fakeModel({ read: [read], score: [fail(week), allPass(week.map((m, i) => (i === 0 ? pasta : m)), ["veg"])], revise: [{ meals: [pasta], new_to_family: [] }], numbers: [numbers] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = k.planner.week.households.load();
    const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, ...extra });
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), person("dad", "Dad"),
      person("mom", "Mom", { targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Mom needs 200 g protein" } }] })];
    // Her 200 g was said to be out of reach on an earlier turn.
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never, setup: { ...stored.setup, shortSaid: ["mom|protein_g|200|"] } }, "test");
    const told = await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] });
    expect(told.plan_update).toBeTruthy();
    const r = await k.op("update_plan", { meals: told.plan_update.meals });
    // The pasta went in for both (cook once); no revise was asked for her protein.
    expect(k.planner.week.plans.list(pasta.date, pasta.date).find((m) => m.meal === pasta.meal)!.dishes).toEqual(["Pasta"]);
    expect(model.calls.filter((c) => c.purpose === "revise").every((c) => !c.user.includes("protein of their"))).toBe(true);
    expect(model.calls.filter((c) => c.purpose === "revise").every((c) => !c.user.includes("Mom: at least"))).toBe(true);
    expect(r.still_short).toEqual([]);
    expect(said(r)).not.toContain("not reachable");
  });

  it("a target never said short before is said once, on the turn its person's plate changed; a later unrelated change does not repeat it", async () => {
    const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
    const like = (text: string) => ({ touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text, hard: false, said: { quote: `dad ${text.toLowerCase()}` } }] } });
    const two = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
    const week = WEEK.map((m) => two(m.date, m.meal, m.dishes));
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]), rolls = two(week[2]!.date, week[2]!.meal, ["Rolls"]);
    const failAt = (meals: PlannedMeal[], i0: number) => { const s = allPass(meals, ["veg"]); return { ...s, meals: s.meals.map((m, i) => (i === i0 ? { ...m, plates: m.plates.map((p) => (p.who === "dad" ? { ...p, score: 3, ok: false, why: "not what he likes" } : p)) } : m)) }; };
    const after1 = week.map((m, i) => (i === 0 ? pasta : m)), after2 = after1.map((m, i) => (i === 2 ? rolls : m));
    const model = fakeModel({ read: [like("Likes pasta"), like("Likes rolls")], score: [failAt(week, 0), allPass(after1, ["veg"]), failAt(after1, 2), allPass(after2, ["veg"])],
      revise: [{ meals: [pasta], new_to_family: [] }, { meals: [rolls], new_to_family: [] }], numbers: [numbers, numbers] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = k.planner.week.households.load();
    const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, ...extra });
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), person("dad", "Dad"),
      person("mom", "Mom", { targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Mom needs 200 g protein" } }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const told = await k.op("tell", { lines: [{ text: "dad likes pasta", who: "Yogesh" }] });
    const r1 = await k.op("update_plan", { meals: told.plan_update.meals });
    expect(r1.still_short.some((x: { person: string }) => x.person === "Mom")).toBe(true);
    expect(k.planner.week.households.load().setup.shortSaid).toEqual(["mom|protein_g|200|"]);
    const told2 = await k.op("tell", { lines: [{ text: "dad likes rolls", who: "Yogesh" }] });
    const r2 = await k.op("update_plan", { meals: told2.plan_update.meals });
    expect(k.planner.week.plans.list(rolls.date, rolls.date).find((m) => m.meal === rolls.meal)!.dishes).toEqual(["Rolls"]);
    expect(r2.still_short).toEqual([]);
  });
});

// Fix round 10 (live run 12): "Viru wants to eat a bit lighter" was judged NOT MET on the plan as a whole, with no meal named:
// nothing was revised, update_plan said nothing had to change, and the Butler claimed lighter plates. Now that person's re-check
// meals are revised; still unmet after the last round, the answer says so as a fact.
describe("update_plan with a soft wish the scorer ties to no meal", () => {
  it("revises the person's meals; still not met, the facts say so", async () => {
    const both = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes,
      plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
    const week = [both("2026-12-02", "Lunch", ["Rice", "Toor dal"]), both("2026-12-03", "Lunch", ["Rice", "Moong dal"])];
    const read = { touches: [], answered: [], saved: [], needs: { upsert: [{ node: "dad", text: "Eat a bit lighter", hard: false, nutrients: ["kcal"], said: { quote: "dad wants to eat a bit lighter" } }] } };
    let kit: Awaited<ReturnType<typeof home>> | null = null;
    const lighterId = () => kit!.planner.week.households.load().household.tree.flatMap((n) => n.needs ?? []).find((x) => x.text === "Eat a bit lighter")!.id;
    const score = () => ({ ...allPass(week, ["veg"]), needs: [{ id: "veg", met: true, why: "kept", meals: [] }, { id: lighterId(), met: false, why: "the meals are as heavy as before", meals: [] }] });
    const revised = week.map((m) => ({ ...m, plates: m.plates.map((p) => (p.who === "dad" ? { ...p, dishes: ["Clear soup"] } : p)) }));
    const model = fakeModel({ read: [read], score: [score], revise: [{ meals: revised, new_to_family: [] }] });
    kit = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = kit.planner.week.households.load();
    const person = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true } });
    kit.planner.week.households.save({ ...stored, household: { ...stored.household, tree: [...stored.household.tree, person("dad", "Dad"), person("mom", "Mom")] } as never }, "test");
    const told = await kit.op("tell", { lines: [{ text: "dad wants to eat a bit lighter", who: "Yogesh" }] });
    expect(told.plan_update).toBeTruthy();
    const r = await kit.op("update_plan", { meals: told.plan_update.meals });
    expect(model.purposes()).toContain("revise");
    expect(said(r)).toContain(`Dad's "Eat a bit lighter" is not met by the plan yet`);
  });
});
