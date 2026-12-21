// The Muse Glow run's live-run fixes (docs/2026-12-02-v5-live-run-fixes.md), each held with fake answers shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { changedNeedIds, restPlanned } from "./cycle";
import type { Household, PlannedMeal } from "./types";
import { GROCERY_DUE } from "../setupFocus";
import { FIRST_PLAN_QUESTION } from "./setup";

const NOW = () => new Date("2026-12-02T10:00:00");
const HOUSE = { tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] }],
  routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes: ["Phulka", "Aloo methi"], plates: [{ who: "household", dishes: ["Phulka", "Aloo methi"] }] });

describe("a stored quote alone is not a change", () => {
  it("said-only lines run no plan", async () => {
    const words = "Can we setup the school reminders";
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: words, by: "Manish" }] }] } }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-04", to: "2026-12-06" } } }, "test");
    k.planner.week.plans.save(["2026-12-04", "2026-12-05", "2026-12-06"].map(dinner), "app");
    const r = await k.op("tell", { lines: [{ text: words, who: "Manish" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(r.message ?? null).toBeNull();
    const h = k.planner.week.households.load().household;
    expect(h.tree.find((n) => n.id === "household")!.said.map((s) => s.quote)).toContain(words);
  });
});

const week = (dates: string[]) => dates.map(dinner);
const pass = (meals: PlannedMeal[]) => allPass(meals);
async function settled(model: ReturnType<typeof fakeModel>, planned: string[]) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-04", to: "2026-12-06" } } }, "test");
  k.planner.week.plans.save(week(planned), "app");
  return k;
}
const SAID_ONLY = { tree: { upsert: [{ id: "household", kind: "household", name: "Household", parent: null, said: [{ quote: "The meal plan is good. Can I share this with my wife", by: "Manish" }] }] } };

// After the first plan (owner 19 Dec) nothing here is a message: each step's result is a fact for the Butler's own words,
// gathered in one answer; the grocery question is in the focus.
describe("approval, more days, one answer", () => {
  it("approval with a question settles and plans the rest of the week", async () => {
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true, ...SAID_ONLY }], plan: [{ meals: rest }], score: [pass(rest)], reply: [{ message: "Here is the rest of the week.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "The meal plan is good. Can I share this with my wife", who: "Manish" }] });
    expect(k.planner.week.households.load().setup.settledAt).toBeTruthy();
    expect(model.purposes()).toEqual(["read", "plan", "score", "reply"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-10")).toHaveLength(4);
    expect(r.facts.notes).toContain(restPlanned("2026-12-07", "2026-12-10"));
    expect(JSON.stringify(r.facts)).not.toContain("Here is the rest of the week.");
    // The grocery question follows their OK (owner, 17 Dec), in the focus.
    expect(r.message).toBeUndefined();
    expect(r.focus).toContain(GROCERY_DUE);
  });

  it("a settled household with an open setup day plans it on a later 'thanks'", async () => {
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }], plan: [{ meals: rest }], score: [pass(rest)], reply: [{ message: "Rest of the week is in.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, settledAt: "2026-12-02T09:00:00Z" } }, "test");
    const r = await k.op("tell", { lines: [{ text: "thanks", who: "Manish" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score", "reply"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-10")).toHaveLength(4);
    expect(r.facts.notes).toContain(restPlanned("2026-12-07", "2026-12-10"));
    expect(r.facts.week_link).toMatch(/#\/week/);
  });

  // Owner, 10 Dec: a change to the first plan is no OK; only the OK plans the rest of the week.
  it("approval with a swap is not settled; the swap is a change, and the rest of the week waits for their OK", async () => {
    const touched = [dinner("2026-12-05")];
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: touched }], score: [pass(week(["2026-12-04", "2026-12-05", "2026-12-06"]))], reply: [{ message: "Lighter dinner on Saturday.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "good, but make Saturday dinner lighter", who: "Manish" }] });
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-12")).toHaveLength(0);
    expect(model.calls.filter((c) => c.purpose === "plan")).toHaveLength(1);
    expect(model.calls.find((c) => c.purpose === "plan")!.user).toContain("family wants: something lighter");
    // The swap is a change: whether the first plan looks right now is asked with it.
    expect(r.facts.open_questions).toEqual([FIRST_PLAN_QUESTION]);
    expect(r.message).toBeUndefined();
    // One question at a time: beside whether the first plan looks right now, the grocery question waits for the next answer.
    expect(r.focus).not.toContain(GROCERY_DUE);
  });

  it("plan_range fills gaps only; the days asked go as facts with the Week page link", async () => {
    const before = ["2026-12-03", "2026-12-04", "2026-12-05"];
    const fill = week(["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-03", to: "2026-12-12" } }], plan: [{ meals: fill }], score: [pass(fill)], reply: [{ message: "Planned till the 12th.", question: "" }] });
    const k = await settled(model, before);
    const r = await k.op("tell", { lines: [{ text: "plan till next Saturday too", who: "Manish" }] });
    const plan = model.calls.find((c) => c.purpose === "plan")!;
    expect(plan.user).toContain("2026-12-06|Dinner");
    expect(plan.user).toContain("2026-12-12|Dinner");
    expect(plan.user).not.toMatch(/2026-12-0[345]\|Dinner/);
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-05").map((m) => m.dishes.join())).toEqual(before.map(() => "Phulka,Aloo methi"));
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
    expect(model.purposes().filter((p) => p === "reply")).toHaveLength(1);
    expect(JSON.stringify(r.facts)).not.toContain("Planned till the 12th.");
    // The days asked, the ones already planned and the new ones, as facts, and the Week page link.
    expect(r.facts.meals.map((m: any) => m.date)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(r.message ?? null).toBeNull();
  });

  it("a plan_range alone: the days asked, as facts", async () => {
    const old = ["2026-12-03", "2026-12-04", "2026-12-05"].map((d) => ({ ...dinner(d), dishes: ["Old khichdi"], plates: [{ who: "household", dishes: ["Old khichdi"] }] }));
    const fill = week(["2026-12-06", "2026-12-07"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-06", to: "2026-12-07" } }], plan: [{ meals: fill }], score: [pass(fill)], reply: [{ message: "Added two days.", question: "" }] });
    const k = await settled(model, []);
    k.planner.week.plans.save(old, "app");
    const r = await k.op("tell", { lines: [{ text: "plan Sunday and Monday too", who: "Manish" }] });
    expect(r.facts.meals.map((m: any) => `${m.date} ${m.dishes}`)).toEqual(["2026-12-06 Phulka, Aloo methi", "2026-12-07 Phulka, Aloo methi"]);
    expect(JSON.stringify(r)).not.toContain("Added two days.");
  });

  it("a touch change and a range in one turn: one answer, the touched meal stays touched", async () => {
    const touched = { ...dinner("2026-12-05"), dishes: ["Light khichdi"], plates: [{ who: "household", dishes: ["Light khichdi"] }] };
    // The touch answers the setup's first plan, so the rest of its week (Monday to Thursday) is planned in the same turn; the
    // range asked (Monday and Tuesday) is then already planned.
    const fill = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_range: { from: "2026-12-07", to: "2026-12-08" } }],
      plan: [{ meals: [touched] }, { meals: fill }], score: [pass([touched, ...fill])], reply: [{ message: "Lighter Saturday, and two more days.", question: "" }, { message: "Lighter Saturday, and two more days.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "make Saturday lighter and plan Monday and Tuesday", who: "Manish" }] });
    expect(model.purposes().filter((p) => p === "plan")).toHaveLength(2);
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-05")[0].dishes).toEqual(["Light khichdi"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-08")).toHaveLength(2);
    expect(r.facts.changed).toContainEqual({ date: "2026-12-05", day: "Saturday", meal: "Dinner", dishes: "Light khichdi" });
    // The days planned in this turn, as facts.
    expect(r.facts.meals.map((m: any) => m.date)).toEqual(expect.arrayContaining(["2026-12-07", "2026-12-08"]));
    expect(JSON.stringify(r)).not.toContain("Lighter Saturday, and two more days.");
  });

  it("a touch and a range: the touch applies and the range does not overwrite it", async () => {
    const touched = { ...dinner("2026-12-05"), dishes: ["Light khichdi"], plates: [{ who: "household", dishes: ["Light khichdi"] }] };
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_ok: true, plan_range: { from: "2026-12-04", to: "2026-12-10" } }],
      plan: [{ meals: [touched] }, { meals: rest }], score: [pass([touched, ...rest])], reply: [{ message: "Done.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "looks good, just make Saturday lighter", who: "Manish" }] });
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-05")[0].dishes).toEqual(["Light khichdi"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-10")).toHaveLength(4);
    expect(model.purposes().filter((p) => p === "reply")).toHaveLength(2);
    expect(r.facts.changed).toContainEqual({ date: "2026-12-05", day: "Saturday", meal: "Dinner", dishes: "Light khichdi" });
  });

  it("approval and a range in one turn: one answer", async () => {
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const more = week(["2026-12-11", "2026-12-12"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true, plan_range: { from: "2026-12-04", to: "2026-12-12" } }],
      plan: [{ meals: [...rest, ...more] }], score: [pass([...rest, ...more])], reply: [{ message: "All planned.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "looks good, and plan till Saturday", who: "Manish" }] });
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-12")).toHaveLength(6);
    expect(r.facts.notes).toContain(restPlanned("2026-12-07", "2026-12-10"));
    expect(r.facts.meals.map((m: any) => m.date)).toContain("2026-12-12");
    expect(JSON.stringify(r)).not.toContain("All planned.");
  });

  it("a question about the plan and a range: the meals for the answer and the rest of the week, in one answer", async () => {
    const rest = week(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: true, plan_question: "why so much rice", plan_range: { from: "2026-12-07", to: "2026-12-10" } }], plan: [{ meals: rest }], score: [pass(rest)],
      reply: [{ message: "ANSWER-ABOUT-RICE", question: "" }, { message: "Rest of the week is in.", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const r = await k.op("tell", { lines: [{ text: "looks good, but why so much rice?", who: "Manish" }] });
    // The Butler answers it from the meals (no reply words for it); the rest of the week is a fact.
    expect(r.facts.meals.length).toBeGreaterThan(0);
    expect(r.facts.notes).toContain(restPlanned("2026-12-07", "2026-12-10"));
    expect(JSON.stringify(r.facts)).not.toContain("ANSWER-ABOUT-RICE");
  });

  it("a range over an eating-out row keeps it", async () => {
    const house = { ...HOUSE, routine: { ...HOUSE.routine, meals: [{ name: "Dinner", usual: "roti sabzi", off: [{ weekdays: ["Sun"], how: "eat_out" }] }] } };
    const fill = week(["2026-12-07"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-06", to: "2026-12-07" } }], plan: [{ meals: fill }], score: [pass(fill)], reply: [{ message: "Added.", question: "" }] });
    const k = await settled(model, []);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, household: house as never }, "test");
    k.planner.week.plans.save([{ date: "2026-12-06", meal: "Dinner", status: "eat_out", dishes: [], plates: [] }], "app");
    await k.op("tell", { lines: [{ text: "plan Sunday and Monday", who: "Manish" }] });
    const sun = k.planner.week.plans.list("2026-12-06", "2026-12-06");
    expect(sun.map((m) => m.status)).toEqual(["eat_out"]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-07")).toHaveLength(1);
  });

  it("a range that ends before today, or runs backwards, is ignored", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_range: { from: "2026-12-09", to: "2026-12-05" } }] });
    const k = await settled(model, ["2026-12-04"]);
    await k.op("tell", { lines: [{ text: "plan more", who: "Manish" }] });
    expect(model.purposes()).toEqual(["read"]);
  });
});

describe("an old unmet need does not rewrite a shown meal", () => {
  it("an unrelated food change leaves the meal as shown", async () => {
    const need = { id: "no-rice-sat", text: "no rice on Saturday", meals: ["Dinner"], hard: false, said: { quote: "no rice", by: "Manish", at: "2026-11-30" } };
    const house = { ...HOUSE, tree: [{ ...HOUSE.tree[0], needs: [need] }] };
    const shown = week(["2026-12-04", "2026-12-05", "2026-12-06"]);
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], routine: { words: { add: ["Dinner is early on school days"] } } }],
      score: [{ ...pass(shown), needs: [{ id: "no-rice-sat", met: false, why: "rice on Saturday", meals: ["2026-12-05 Dinner"] }] }], reply: [{ message: "", question: "" }] });
    const k = await settled(model, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, household: house as never }, "test");
    await k.op("tell", { lines: [{ text: "dinner is early on school days", who: "Manish" }] });
    expect(model.purposes()).toContain("score");
    expect(model.purposes()).not.toContain("plan");
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-05")[0].dishes).toEqual(["Phulka", "Aloo methi"]);
  });
});

describe("changedNeedIds", () => {
  const need = (id: string, more: object = {}) => ({ id, text: id, meals: ["Dinner"], hard: false, said: { quote: "q", by: "A", at: "2026-12-01" }, ...more });
  const house = (...needs: object[]) => ({ ...HOUSE, tree: [{ ...HOUSE.tree[0], needs }] }) as unknown as Household;
  const ids = (b: Household, a: Household, read = {}) => [...changedNeedIds(b, a, read)].sort();
  it("leaves an unchanged need out", () => expect(ids(house(need("a")), house(need("a")))).toEqual([]));
  it("includes a need whose meals or days changed", () => {
    expect(ids(house(need("a")), house(need("a", { meals: ["Lunch"] })))).toEqual(["a"]);
    expect(ids(house(need("a")), house(need("a", { days: "Sat" })))).toEqual(["a"]);
  });
  it("includes a new need by its saved id", () => expect(ids(house(need("a")), house(need("a"), need("b")))).toEqual(["b"]));
  it("includes a removed need", () => expect(ids(house(need("a"), need("b")), house(need("a")), { needs: { remove: ["b"] } })).toEqual(["b"]));
  it("leaves out a change of only the words said", () =>
    expect(ids(house(need("a")), house(need("a", { said: { quote: "again", by: "B", at: "2026-12-02" } })))).toEqual([]));
  it("leaves out an identical need the read upserted again", () =>
    expect(ids(house(need("a")), house(need("a")), { needs: { upsert: [{ id: "a" }] } })).toEqual([]));
  it("includes a need whose text or hard changed", () => {
    expect(ids(house(need("a")), house(need("a", { text: "other words" })))).toEqual(["a"]);
    expect(ids(house(need("a")), house(need("a", { hard: true })))).toEqual(["a"]);
  });
  it("ignores an upsert of a need that is not there", () => expect(ids(house(need("a")), house(need("a")), { needs: { upsert: [{ id: "zz" }] } })).toEqual([]));
});
