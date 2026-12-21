// update_plan after the setup (spec 2026-12-21-simple-chat-path-design.md, owner decisions 21 Dec): the Butler sends the family's
// request in their words and the dated meals it names; the planner is given only those meals (a meal the family names overrides
// its Week-page edit; one not named is never listed, and code drops it if the model returns it anyway). What it left out goes to
// the Butler as the planner wrote it, with code's day totals; a target still missed is said once. No read, no reply call.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel, numbersAnswer } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import { lockedSoon, PLAN_FITS } from "./cycle";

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
async function home(model: ReturnType<typeof fakeModel>, o: { firstPlan?: { from: string; to: string }; settled?: boolean; plan?: PlannedMeal[] } = {}) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSEHOLD as never,
    setup: { ...stored.setup, firstPlan: o.firstPlan ?? THIS_WEEK, ...(o.settled ? { settledAt: "2026-11-30T10:00:00Z", answered: [...stored.setup.answered, "apps"] } : {}) } }, "test");
  if (o.plan ?? WEEK) k.planner.week.plans.save(o.plan ?? WEEK, "app");
  return k;
}
const dinner = (k: Awaited<ReturnType<typeof home>>, date: string) => k.planner.week.plans.list(date, date).find((m) => m.meal === "Dinner")!.dishes;

describe("update_plan: only the meals named", () => {
  it("a named meal set on the Week page is planned as asked; an edited meal not named is never listed, and code drops it if returned", async () => {
    const wed = meal("2026-12-02", "Dinner", ["Roti", "Paneer bhurji"]), thu = meal("2026-12-03", "Dinner", ["Roti", "Palak paneer"]);
    const model = fakeModel({ plan: [{ meals: [wed, thu] }] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const edited = ["Roti", "Aloo gobi", "Kachumber salad"];
    k.planner.week.plans.saveEdit({ date: "2026-12-02", meal: "Dinner", dishes: [{ dish: "Roti" }, { dish: "Bhindi sabzi" }] }, "Yogesh");
    k.planner.week.plans.saveEdit({ date: "2026-12-03", meal: "Dinner", dishes: edited.map((dish) => ({ dish })) }, "family");
    const r = await k.op("update_plan", { change: "paneer at Wednesday dinner", meals: [{ date: "2026-12-02", meal: "Dinner" }] });
    expect(r.ok).toBe(true);
    const plan = model.calls.find((c) => c.purpose === "plan")!.user;
    expect(plan).toContain("- 2026-12-02|Dinner");
    expect(plan).not.toContain("2026-12-03|Dinner");
    expect(dinner(k, "2026-12-02")).toEqual(["Roti", "Paneer bhurji"]);
    expect(dinner(k, "2026-12-03")).toEqual(edited);
  });

  it("the request the plan already fits: nothing changed, the fit as a fact, no revise", async () => {
    const model = fakeModel({ plan: [{ meals: [meal("2026-12-03", "Dinner", ["Roti", "Aloo gobi"])] }] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true });
    const r = await k.op("update_plan", { change: "something light Thursday night", meals: [{ date: "2026-12-03", meal: "Dinner" }] });
    expect(r.facts.changed).toBeUndefined();
    expect(r.facts.notes).toContain(PLAN_FITS);
    expect(model.purposes().filter((p) => p === "plan").length).toBeLessThanOrEqual(1);
    expect(model.purposes()).not.toContain("reply");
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

describe("update_plan with a target still missed", () => {
  const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 200, protein_g: 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
  const two = (date: string, m: string, dishes: string[]): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: [{ who: "dad", dishes }, { who: "mom", dishes }] });
  const week = WEEK.map((m) => two(m.date, m.meal, m.dishes));
  const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, ...extra });
  async function family(model: ReturnType<typeof fakeModel>) {
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: week });
    const stored = k.planner.week.households.load();
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), person("dad", "Dad"),
      person("mom", "Mom", { targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Mom needs 200 g protein" } }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    return k;
  }

  it("the target reaches the plan call as the family's firm numbers", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ plan: [{ meals: [pasta] }], numbers: [numbers] });
    const k = await family(model);
    await k.op("update_plan", { change: "pasta for dad Wednesday breakfast", meals: [{ date: week[0]!.date, meal: week[0]!.meal }] });
    const plan = model.calls.find((c) => c.purpose === "plan")!;
    expect(plan.user).toContain("Their nutrition targets (firm):");
  });

  it("said once: a later change that leaves the same numbers does not repeat it, and the next plan call is told it was said", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const after = week.map((m, i) => (i === 0 ? pasta : m));
    const model = fakeModel({ plan: [{ meals: [pasta] }, { meals: [] }], numbers: [numbers] });
    const k = await family(model);
    const r1 = await k.op("update_plan", { change: "pasta for dad Wednesday breakfast", meals: [{ date: week[0]!.date, meal: week[0]!.meal }] });
    expect(r1.facts.still_short.some((x: { person: string }) => x.person === "Mom")).toBe(true);
    expect(k.planner.week.households.load().setup.shortSaid).toEqual(["mom|protein_g|200|"]);
    const r2 = await k.op("update_plan", { change: "rolls for dad Wednesday lunch", meals: [{ date: week[1]!.date, meal: week[1]!.meal }] });
    expect(r2.facts?.still_short).toBeUndefined();
    expect(model.calls.filter((c) => c.purpose === "plan")[1]!.user).toContain("told");
  });

  // Fix round 5 (live 15 t8) and live 16 bug 5: days inside the weeks said, with totals inside the range said or closer to the
  // minimum, are nothing new; a new low is.
  it("over two weeks, a day inside the range said is not repeated; a new low is", async () => {
    const span = [two("2026-12-06", "Lunch", ["Rice", "Toor dal"]), two("2026-12-07", "Lunch", ["Rice", "Moong dal"])];
    const changed = two("2026-12-07", "Lunch", ["Rice", "Masoor dal"]);
    const run = async (sig: string) => {
      const model = fakeModel({ plan: [{ meals: [changed] }], numbers: [numbers] });
      const k = await family(model);
      k.planner.week.plans.save(span, "app");
      const cur = k.planner.week.households.load();
      k.planner.week.households.save({ ...cur, setup: { ...cur.setup, shortSaid: ["mom|protein_g|200|"], shortSaidAs: { "mom|protein_g|200|": { on: "2026-12-01", sig } } } }, "test");
      return k.op("update_plan", { change: "masoor dal Monday lunch", meals: [{ date: "2026-12-07", meal: "Lunch" }] });
    };
    const inside = await run("2026-12-06..2026-12-07|10-20");
    expect(inside.facts.changed.map((m: { date: string }) => m.date)).toEqual(["2026-12-07"]);
    expect(inside.facts?.still_short).toBeUndefined();
    expect((await run("2026-12-06..2026-12-07|0-1")).facts?.still_short).toBeUndefined();
    expect((await run("2026-12-06..2026-12-07|150-160")).facts?.still_short?.length).toBe(1);
  });

  // Owner, 21 Dec: left_out goes to the Butler as the planner wrote it, in its order, with code's day totals over the days the
  // change would alter; nothing is dropped or turned into choices, and nothing on the plan changes for it.
  const blocked = (x: object) => ({ what: "Paneer tikka", why: "dinner kept light", who: "mom", nutrient: "protein_g", meal: "Dinner", days: ["2026-12-02", "2026-12-04"], instead: null, ...x });
  it("what the planner left out, as it wrote it, with the day totals code works out", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const ways = [blocked({}), blocked({ what: "Rajma", why: "lunch is rice and dal", meal: "Lunch", days: ["2026-12-03"], instead: "Moong dal" }),
      blocked({ who: "Mom", nutrient: "protein", what: "Aloo gobi", why: "dinner kept light.", days: ["2026-12-02", "2026-12-03"] }), { what: "Pasta every day", why: "they asked for it once" }];
    const model = fakeModel({ plan: [{ meals: [pasta], left_out: ways }], numbers: [numbers] });
    const k = await family(model);
    const r = await k.op("update_plan", { change: "pasta for dad Wednesday breakfast", meals: [{ date: week[0]!.date, meal: week[0]!.meal }] });
    expect(r.facts.left_out).toEqual([
      { what: "Paneer tikka", why: "dinner kept light", who: "Mom", meal: "Dinner", days: ["2026-12-02", "2026-12-04"], instead: null, day_totals: "about 33–35 g protein a day for Mom on those days, with it" },
      { what: "Rajma", why: "lunch is rice and dal", who: "Mom", meal: "Lunch", days: ["2026-12-03"], instead: "Moong dal", day_totals: "about 21 g protein a day for Mom on those days, with it" },
      // Thursday's plate has Aloo gobi already: only Wednesday changes.
      { what: "Aloo gobi", why: "dinner kept light.", who: "Mom", meal: "Dinner", days: ["2026-12-02", "2026-12-03"], instead: null, day_totals: "about 32 g protein a day for Mom on those days, with it" },
      { what: "Pasta every day", why: "they asked for it once" },
    ]);
    expect(r.facts_say).toContain("`left_out` is what the planner could not fit and why");
    expect(r.facts_say).not.toContain("in_the_way");
    expect(k.planner.week.plans.list("2026-12-02", "2026-12-04").some((m) => m.dishes.includes("Paneer tikka"))).toBe(false);
  });

  it("a change the left out names that breaks a hard rule is still given, as the planner wrote it", async () => {
    const pasta = two(week[0]!.date, week[0]!.meal, ["Pasta"]);
    const model = fakeModel({ plan: [{ meals: [pasta], left_out: [blocked({})] }], numbers: [numbers] });
    const k = await family(model);
    const stored = k.planner.week.households.load();
    const tree = stored.household.tree.map((n) => (n.id === "mom" ? { ...n, needs: [{ id: "no-paneer", text: "no paneer", meals: [], hard: true, said: { quote: "no paneer for mom" } }] } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const r = await k.op("update_plan", { change: "pasta for dad Wednesday breakfast", meals: [{ date: week[0]!.date, meal: week[0]!.meal }] });
    expect(r.facts.left_out.map((x: { what: string }) => x.what)).toEqual(["Paneer tikka"]);
  });

  // Fix b5 (live 28 t4: "short on all 5 days" for only the days the change touched, while all 9 were short; t12: a day no change
  // had touched was said as new): the shortfall is counted over every planned day ahead, so it names every short day and the
  // said-once signature compares like with like.
  it("counted over every planned day ahead: a change touching 2 of 9 short days says all 9; one that moves nothing says nothing; one that moves it says it", async () => {
    const dates = Array.from({ length: 9 }, (_, n) => `2026-12-${String(n + 2).padStart(2, "0")}`);
    const nine = dates.flatMap((date) => [two(date, "Breakfast", ["Poha"]), two(date, "Lunch", ["Rice", "Toor dal"]), two(date, "Dinner", ["Roti", "Bhindi sabzi"])]);
    const per = numbersAnswer((dish) => ({ unit: "katori", kcal: 200, protein_g: dish === "Cucumber salad" ? 1 : 6, carbs_g: 30, fat_g: 5, fibre_g: 3 }));
    const model = fakeModel({ plan: [{ meals: [two(dates[0]!, "Breakfast", ["Upma"]), two(dates[1]!, "Breakfast", ["Upma"])] },
      { meals: [two(dates[4]!, "Lunch", ["Rice", "Moong dal"])] }, { meals: [two(dates[5]!, "Breakfast", ["Cucumber salad"])] }], numbers: [per] });
    const k = await home(model, { firstPlan: PAST_WEEK, settled: true, plan: nine });
    const stored = k.planner.week.households.load();
    const tree = [...stored.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)), person("dad", "Dad"),
      person("mom", "Mom", { targets: [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Mom needs 200 g protein" } }] })];
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const r1 = await k.op("update_plan", { change: "upma for breakfast Wednesday and Thursday", meals: dates.slice(0, 2).map((date) => ({ date, meal: "Breakfast" })) });
    expect(r1.facts.changed.map((m: { date: string }) => m.date)).toEqual(dates.slice(0, 2));
    const mom = r1.facts.still_short.find((x: { person: string }) => x.person === "Mom");
    expect(mom.dates).toEqual(dates);
    expect(mom.fact).toContain("short on all 9 days");
    const r2 = await k.op("update_plan", { change: "moong dal Sunday lunch", meals: [{ date: dates[4]!, meal: "Lunch" }] });
    expect(r2.facts.changed.map((m: { date: string }) => m.date)).toEqual([dates[4]]);
    expect(r2.facts?.still_short).toBeUndefined();
    const r3 = await k.op("update_plan", { change: "just a salad Monday breakfast", meals: [{ date: dates[5]!, meal: "Breakfast" }] });
    expect(r3.facts.still_short.find((x: { person: string }) => x.person === "Mom").dates).toEqual(dates);
  });

  it("the plan prompt asks for the blocker in left_out, in plain words; the schema carries its fields", async () => {
    const { PLAN_SCHEMA, TARGET_HABIT_RULE } = await import("./plan");
    const flat = (t: string) => t.replace(/\s+/g, " ");
    expect(flat(TARGET_HABIT_RULE)).toContain("When one of the family's own rules keeps out the change that would close a gap, put that change in left_out as you would make it if they allowed it: who, the nutrient, why (that rule, in their words), the dish, the meal, the days, and the dish on their plate it replaces (none when it goes beside). Offer changes a family would accept, spread over the short days. A hard rule is never one of these.");
    expect(PLAN_SCHEMA.properties.left_out.items.properties.days.description).toBe("Only for a target still short: the dates (YYYY-MM-DD) it goes in.");
    expect(Object.keys(PLAN_SCHEMA.properties.left_out.items.properties)).toEqual(["what", "why", "who", "nutrient", "meal", "days", "instead"]);
  });
});
