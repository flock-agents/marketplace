// The live test of 8 Dec on Flock (Family group, Tuesday afternoon) and the owner's decisions after it: a change shows only the
// changed meals; the reply's words match the meals shown; a one-meal ask changes that one meal and nobody else's plate; the
// first plan made before 16:00 starts with today's dinner, from 16:00 tomorrow. Fake answers are shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { allPass, fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { changeShown, oneMealTouches, shownWords, strayDishes, WHOLE_PLAN_SHARE, wholePlanShown } from "./cycle";
import { keepUnasked } from "./loop";
import { READ_SYSTEM } from "./read";
import { REPLY_SYSTEM } from "./reply";
import { FIRST_PLAN_CUTOFF_HOUR, firstPlanStart } from "./setup";
import { mealMinutes } from "./slots";
import type { PlannedMeal, RoutineMeal, TreeNode } from "./types";

const NOW = () => new Date("2026-12-08T15:00:00+05:30"); // Tuesday afternoon in India (the household clock; bun test runs on UTC)
const EVERYONE = ["jaya", "navi", "aarav"];
const person = (id: string, name: string) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
const TREE = [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
  person("jaya", "Jaya"), person("navi", "Navi"), person("aarav", "Aarav")];
const HOUSE = { tree: TREE, routine: { meals: [{ name: "Dinner", usual: "dal or khichdi with a sabzi" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
const dinner = (date: string, dishes: string[], plates = EVERYONE.map((who) => ({ who, dishes }))): PlannedMeal => ({ date, meal: "Dinner", status: "cook", dishes, plates });
/** Tuesday to Sunday's dinners as the live plan had them. */
const WEEK: PlannedMeal[] = [
  dinner("2026-12-08", ["Moong dal khichdi", "Bhindi sabzi", "Curd"]),
  dinner("2026-12-09", ["Tomato soup", "Phulka", "One ghee roti"], [{ who: "jaya", dishes: ["Tomato soup", "Phulka"] }, { who: "navi", dishes: ["Tomato soup", "Phulka"] }, { who: "aarav", dishes: ["Tomato soup", "One ghee roti"] }]),
  dinner("2026-12-10", ["Rajma", "Jeera rice"]),
  dinner("2026-12-11", ["Palak paneer", "Phulka"]),
  dinner("2026-12-12", ["Chole", "Bhature"]),
  dinner("2026-12-13", ["Veg pulao", "Raita"]),
];

/** `beforeFirstPlan`: the same plan out with no first plan made (a quick plan during the setup questions), where the planner
 *  still writes the message (owner 19 Dec: after the first plan the Butler answers from facts). */
async function family(model: ReturnType<typeof fakeModel>, beforeFirstPlan = false) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: HOUSE as never, setup: { ...s.setup, ...(beforeFirstPlan ? {} : { firstPlan: { from: "2026-12-07", to: "2026-12-09" }, settledAt: "2026-12-08T05:00:00Z" }), answered: [...s.setup.answered, "apps"] } }, "test");
  k.planner.week.plans.save(WEEK, "app");
  return k;
}
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
const saved = (k: Awaited<ReturnType<typeof family>>, date: string) => k.planner.week.plans.list(date, date).find((m) => m.meal === "Dinner")!;

describe("'can we make it curd rice for Aarav for dinner' (Navi, Tuesday 15:00)", () => {
  const CURD = "can we make it curd rice for Aarav for dinner";
  /** The planner as it answered live: curd rice for Aarav, and a soup for Navi nobody asked for. */
  const planned = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Moong dal khichdi", "Bhindi sabzi", "Curd", "Curd rice", "Mixed vegetable soup"],
    plates: [{ who: "jaya", dishes: ["Moong dal khichdi", "Bhindi sabzi", "Curd"] }, { who: "navi", dishes: ["Mixed vegetable soup"] }, { who: "aarav", dishes: ["Curd rice"] }] })) });
  const live = (line: string, reply = "Aarav gets curd rice at dinner tonight.") => fakeModel({
    // The read as it answered live: Tuesday's and Wednesday's dinner.
    read: [{ touches: [{ date: "2026-12-08", meal: "Dinner", want: "curd rice for Aarav" }, { date: "2026-12-09", meal: "Dinner", want: "curd rice for Aarav" }], answered: [], saved: ["Curd rice for Aarav at dinner."] }],
    plan: [planned], score: [allPass([])], reply: [{ message: reply, question: "" }] });

  it("changes only the next dinner ahead (tonight's), and only Aarav's plate: Navi gets no soup, Wednesday stays", async () => {
    const model = live(CURD);
    const k = await family(model);
    await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi", relation: "spouse" }] });
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual(["2026-12-08|Dinner"]);
    const tue = saved(k, "2026-12-08");
    expect(tue.plates.find((p) => p.who === "aarav")!.dishes).toEqual(["Curd rice"]);
    expect(tue.plates.find((p) => p.who === "navi")!.dishes).toEqual(["Moong dal khichdi", "Bhindi sabzi", "Curd"]);
    expect(tue.dishes).not.toContain("Mixed vegetable soup");
    expect(saved(k, "2026-12-09").dishes).toEqual(["Tomato soup", "Phulka", "One ghee roti"]);
  });

  it("shows only the changed dinner, not the whole week, and the words are given only that dinner (before the first plan)", async () => {
    const model = live(CURD);
    const k = await family(model, true);
    const r = await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi", relation: "spouse" }] });
    expect(r.message).toStartWith("Updated the plan:\n\n*Tuesday*\n• Dinner: Moong dal khichdi, Bhindi sabzi, Curd, Curd rice for Aarav\n\nAarav gets curd rice at dinner tonight.");
    for (const day of ["*Wednesday*", "*Thursday*", "*Sunday*"]) expect(r.message).not.toContain(day);
    const reply = model.calls.find((c) => c.purpose === "reply")!.user;
    expect(reply).toContain("The meals they will see (only these; your words are about these meals and no others):\n*Tuesday*\n• Dinner:");
    expect(reply).not.toContain("Rajma");
  });

  it("after the first plan: only the changed dinner, as a fact; no reply call", async () => {
    const model = live(CURD);
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi", relation: "spouse" }] });
    expect(r.facts.changed).toEqual([{ date: "2026-12-08", day: "Tuesday", meal: "Dinner", dishes: "Moong dal khichdi (not for Aarav), Bhindi sabzi (not for Aarav), Curd (not for Aarav), Curd rice for Aarav" }]);
    expect(r.facts.meals).toBeUndefined();
    expect(model.purposes()).not.toContain("reply");
  });

  it("a day or a span said keeps every meal the read gave", async () => {
    const line = "curd rice for Aarav for dinner today and tomorrow";
    const model = live(line);
    const k = await family(model);
    await tellAndUpdate(k, { lines: [{ text: line, who: "Navi" }] });
    expect(ids(model.calls.find((c) => c.purpose === "plan")!)).toEqual(["2026-12-08|Dinner", "2026-12-09|Dinner"]);
  });

  it("the read sees the time now and is told a meal named with no day is the next one still ahead, one touch, for the person named", async () => {
    const model = live(CURD);
    const k = await family(model);
    await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi" }] });
    expect(model.calls[0].user).toContain("Today: 2026-12-08, now 15:00");
    expect(READ_SYSTEM).toContain("is about the next\none of that meal still ahead: today's when it has not been eaten yet");
    expect(READ_SYSTEM).toContain("else tomorrow's. That is one touch.");
    expect(READ_SYSTEM).toContain("never a dish or a change for someone they did not name");
  });
});

describe("a change to most of the plan, or a change with 'show me the week', shows the whole plan", () => {
  const rewrite = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Lauki sabzi", "Phulka"], plates: EVERYONE.map((who) => ({ who, dishes: ["Lauki sabzi", "Phulka"] })) })) });
  const four = ["2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"].map((date) => ({ date, meal: "Dinner", want: "no paneer, chole or rajma this week" }));

  it("four of six dinners changed (more than half): the whole plan", async () => {
    const model = fakeModel({ read: [{ touches: four, answered: [], saved: [] }], plan: [rewrite], score: [allPass([])], reply: [{ message: "Changed the dinners from Thursday.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "no paneer, chole or rajma this week", who: "Jaya" }] });
    // After the first plan (owner 19 Dec): the whole plan is the subject, so the days ahead go as facts with the Week page link.
    expect(r.facts.changed).toHaveLength(4);
    expect(r.facts.meals.map((m: any) => m.day)).toEqual(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
    expect(r.facts.week_link).toMatch(/#\/week/);
  });

  it("one dinner changed and 'send the week' asked: the whole plan", async () => {
    const model = fakeModel({ read: [{ touches: [four[0]], answered: [], saved: [], plan_question: "send the week" }], plan: [rewrite], score: [allPass([])], reply: [{ message: "Thursday is lauki now.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "no rajma thursday, and send the week", who: "Jaya" }] });
    expect(r.facts.changed.map((m: any) => m.day)).toEqual(["Thursday"]);
    expect(r.facts.meals).toHaveLength(6);
    expect(r.facts.week_link).toMatch(/#\/week/);
  });
});

// The reply's words for a question about the plan are written only before the first plan (owner 19 Dec): these run there.
describe("'whats dinner tomorrow': the words match the dinner shown (before the first plan)", () => {
  const ask = (...messages: string[]) => fakeModel({
    read: [{ touches: [], answered: [], saved: [], plan_question: "what's dinner tomorrow", plan_meals: [{ date: "2026-12-09", meal: "Dinner" }] }],
    reply: messages.map((message) => ({ message, question: "" })) });
  const LIVE = "Tomorrow's dinner is moong dal khichdi, bhindi sabzi and curd.";

  it("words naming Tuesday's dishes are asked again once, with why; the right words are sent", async () => {
    const model = ask(LIVE, "Tomorrow's dinner is tomato soup and phulka, with one ghee roti for Aarav.");
    const k = await family(model, true);
    const r = await tellAndUpdate(k, { lines: [{ text: "whats dinner tomorrow", who: "Navi" }] });
    expect(model.purposes()).toEqual(["read", "reply", "reply"]);
    expect(model.calls[2].user).toContain("Your last words were not used:\nThey named Moong dal khichdi, Bhindi sabzi and Curd, which are not in the meals they will see.");
    expect(r.message).toContain("*Wednesday*\n• Dinner: Tomato soup, Phulka, One ghee roti for Aarav");
    expect(r.message).toContain("tomato soup and phulka");
    expect(r.message).not.toContain("khichdi");
  });

  it("words still naming another meal's dishes are built in code from the shown dinner", async () => {
    const model = ask(LIVE, LIVE);
    const k = await family(model, true);
    const r = await tellAndUpdate(k, { lines: [{ text: "whats dinner tomorrow", who: "Navi" }] });
    expect(r.message).toContain("Here is Wednesday dinner.");
    expect(r.message).not.toContain("khichdi");
  });

  it("words that name only the shown dinner are sent as they are, in one reply call", async () => {
    const model = ask("Tomato soup and phulka tomorrow, a ghee roti for Aarav.");
    const k = await family(model, true);
    const r = await tellAndUpdate(k, { lines: [{ text: "whats dinner tomorrow", who: "Navi" }] });
    expect(model.purposes()).toEqual(["read", "reply"]);
    expect(r.message).toContain("Tomato soup and phulka tomorrow");
  });

  it("the reply is told its words are about the meals shown only", () => {
    expect(REPLY_SYSTEM).toContain("Your words are about those meals only: never name a dish that is not in them.");
  });
});

describe("the Week page link goes only with the whole plan (owner, 8 Dec; after the first plan as facts, owner 19 Dec)", () => {
  const rewrite = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Lauki sabzi", "Phulka"], plates: EVERYONE.map((who) => ({ who, dishes: ["Lauki sabzi", "Phulka"] })) })) });

  it("a one-meal question ('what's for dinner tonight?'): no link", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "what's for dinner tonight", plan_meals: [{ date: "2026-12-08", meal: "Dinner" }] }],
      reply: [{ message: "Moong dal khichdi with bhindi sabzi and curd.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "what's for dinner tonight?", who: "Navi" }] });
    expect(r.facts.meals.map((m: any) => m.day)).toEqual(["Tuesday"]);
    expect(r.facts.week_link).toBeUndefined();
  });

  it("a change of one meal: no link", async () => {
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-10", meal: "Dinner", want: "no rajma thursday" }], answered: [], saved: [] }],
      plan: [rewrite], score: [allPass([])], reply: [{ message: "Thursday is lauki now.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "no rajma on thursday", who: "Jaya" }] });
    expect(r.facts.changed.map((m: any) => m.day)).toEqual(["Thursday"]);
    expect(r.facts.week_link).toBeUndefined();
  });

  it("the whole plan shown ('send the week'): the link", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "send the week", plan_meals: [] }],
      reply: [{ message: "Here is the week.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "send the week", who: "Jaya" }] });
    expect(r.facts.meals.map((m: any) => m.day)).toEqual(["Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]);
    expect(r.facts.week_link).toMatch(/^\//);
    expect(r.message ?? null).toBeNull();
    expect((r as { messages?: unknown }).messages).toBeUndefined();
  });

  it("wholePlanShown: every planned meal shown; some, or none planned, is not the whole plan", () => {
    expect(wholePlanShown(WEEK, WEEK)).toBe(true);
    expect(wholePlanShown(WEEK.slice(0, 1), WEEK)).toBe(false);
    expect(wholePlanShown([], [])).toBe(false);
  });
});

describe("the pieces", () => {
  it("changeShown: the changed meals; the whole plan past WHOLE_PLAN_SHARE or when they asked to see it; a question's meals beside a change", () => {
    const none = { planQuestion: null, planMeals: [] };
    expect(WHOLE_PLAN_SHARE).toBe(0.5);
    expect(changeShown(WEEK, [{ date: "2026-12-08", meal: "Dinner" }], none)).toEqual([WEEK[0]]);
    expect(changeShown(WEEK, WEEK.slice(0, 3), none)).toEqual(WEEK.slice(0, 3)); // half: still only those
    expect(changeShown(WEEK, WEEK.slice(0, 4), none)).toEqual(WEEK);
    expect(changeShown(WEEK, [WEEK[0]], { planQuestion: "send the week", planMeals: [] })).toEqual(WEEK);
    expect(changeShown(WEEK, [WEEK[0]], { planQuestion: "and sunday?", planMeals: [{ date: "2026-12-13", meal: "dinner" }] })).toEqual([WEEK[0], WEEK[5]]);
    expect(changeShown(WEEK, [], { planQuestion: "and sunday?", planMeals: [{ date: "2026-12-13", meal: "Dinner" }] })).toEqual([WEEK[5]]);
    expect(changeShown(WEEK, [], none)).toEqual([]);
  });

  it("strayDishes: another meal's dish named, never a shown dish's part ('One ghee roti' is not 'Phulka')", () => {
    const shown = [WEEK[1]];
    expect(strayDishes("Tomorrow is moong dal khichdi and curd.", shown, WEEK)).toEqual(["Moong dal khichdi", "Curd"]);
    expect(strayDishes("Tomato soup, phulka and one ghee roti for Aarav.", shown, WEEK)).toEqual([]);
    const roti = [dinner("2026-12-09", ["Ghee roti"]), dinner("2026-12-10", ["Roti", "Dal"])];
    expect(strayDishes("Ghee roti tomorrow.", [roti[0]], roti)).toEqual([]);
    expect(strayDishes("Roti and dal tomorrow.", [roti[0]], roti)).toEqual(["Roti", "Dal"]);
  });

  it("shownWords: a question's and a change's words from the shown meals", () => {
    expect(shownWords([WEEK[1]], false)).toBe("Here is Wednesday dinner.");
    expect(shownWords([WEEK[0], WEEK[1]], true)).toBe("Done: Tuesday dinner and Wednesday dinner are updated.");
  });

  it("oneMealTouches: the same meal on several days with no day said is the first; a day, a span or two meals keep all", () => {
    const t = (date: string, meal = "Dinner") => ({ date, meal, want: "curd rice for Aarav" });
    expect(oneMealTouches(["can we make it curd rice for Aarav for dinner"], [t("2026-12-09"), t("2026-12-08")])).toEqual([t("2026-12-08")]);
    for (const line of ["curd rice for Aarav every dinner", "curd rice for Aarav for dinner this week", "curd rice for Aarav on Tuesday and Wednesday", "curd rice for aarav tmrw and today", "curd rice for both dinners"])
      expect(oneMealTouches([line], [t("2026-12-08"), t("2026-12-09")])).toHaveLength(2);
    expect(oneMealTouches(["curd rice for Aarav"], [t("2026-12-08"), t("2026-12-08", "Lunch")])).toHaveLength(2);
    // A complaint about a dish each meal holds keeps every meal; a removal the family did not name does not.
    const off = (date: string, remove: string[]) => ({ date, meal: "Breakfast", want: "our normal breakfast", remove });
    expect(oneMealTouches(["so many pancakes! why is curd in breakfast?"], [off("2026-12-08", ["Banana pancakes", "Curd"]), off("2026-12-09", ["Besan pancakes"])])).toHaveLength(2);
    expect(oneMealTouches(["so many pancakes!"], [off("2026-12-08", ["Banana pancakes"]), off("2026-12-09", [])])).toHaveLength(1);
    expect(oneMealTouches(["can we make it curd rice for Aarav for dinner"], [{ ...t("2026-12-08"), remove: ["Bhindi sabzi"] }, { ...t("2026-12-09"), remove: ["Dal tadka"] }])).toHaveLength(1);
  });

  it("keepUnasked: a wish naming someone keeps everyone else's plate; one naming nobody is kept as planned", () => {
    const now = WEEK[0];
    const next: PlannedMeal = { ...now, dishes: ["Curd rice", "Mixed vegetable soup", "Moong dal khichdi"], plates: [{ who: "jaya", dishes: ["Moong dal khichdi"] }, { who: "navi", dishes: ["Mixed vegetable soup"] }, { who: "aarav", dishes: ["Curd rice"] }] };
    const kept = keepUnasked(now, next, "curd rice for Aarav", TREE as TreeNode[]);
    expect(kept.plates).toEqual([{ who: "jaya", dishes: ["Moong dal khichdi", "Bhindi sabzi", "Curd"] }, { who: "navi", dishes: ["Moong dal khichdi", "Bhindi sabzi", "Curd"] }, { who: "aarav", dishes: ["Curd rice"] }]);
    expect(kept.dishes).toEqual(["Curd rice", "Moong dal khichdi", "Bhindi sabzi", "Curd"]);
    expect(keepUnasked(now, next, "something lighter", TREE as TreeNode[])).toBe(next);
    // A group named: its members' plates are its own.
    const kids = [...TREE.map((n) => (n.id === "aarav" ? { ...n, parent: "kids" } : n)), { id: "kids", kind: "group", name: "Kids", parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }];
    expect(keepUnasked(now, next, "curd rice for the kids", kids as TreeNode[]).plates.find((p) => p.who === "aarav")!.dishes).toEqual(["Curd rice"]);
  });
});

describe("where the first plan starts (owner, 8 Dec: Jaya asked at 3 pm, lunch was already decided)", () => {
  const ALL = ["whoCooks", "cook", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently", "apps"];
  const asked = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Poha"], plates: [{ who: "household", dishes: ["Poha"] }] })) });
  async function first(at: string, meals: RoutineMeal[] = [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }]) {
    const model = fakeModel({ plan: [asked], score: [allPass([])], reply: [{ message: "Your week.", question: "" }] });
    const k = await boot({ model, now: () => new Date(at) });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, routine: { meals, where: [], cooks: [], words: [] } }, setup: { ...s.setup, answered: ALL } }, "test");
    const r = await k.op("plan", {});
    return { r, model, k, targets: ids(model.calls.find((c) => c.purpose === "plan")!) };
  }

  it("before 16:00: today's dinner first, never today's breakfast or lunch, then the next two days (3 days, owner 10 Dec)", async () => {
    const { targets, k, r } = await first("2026-12-08T15:00:00+05:30");
    // The first plan carries no Week page link (owner, 10 Dec): the link goes with the rest of the week.
    expect((r as { message?: string }).message ?? "").not.toContain("Week page");
    expect(targets.slice(0, 2)).toEqual(["2026-12-08|Dinner", "2026-12-09|Breakfast"]);
    expect(targets).not.toContain("2026-12-08|Breakfast");
    expect(targets).not.toContain("2026-12-08|Lunch");
    expect(targets.at(-1)).toBe("2026-12-10|Dinner");
    expect(k.planner.week.households.load().setup.firstPlan).toMatchObject({ from: "2026-12-08", to: "2026-12-10" });
  });

  it("from 16:00: tomorrow, the whole day", async () => {
    const { targets } = await first("2026-12-08T16:00:00+05:30");
    expect(targets[0]).toBe("2026-12-09|Breakfast");
    expect(targets.some((t) => t.startsWith("2026-12-08"))).toBe(false);
    expect(targets.at(-1)).toBe("2026-12-11|Dinner");
  });

  it("a household that orders dinner in on Tuesdays: today has nothing to cook, it is saved ordered in", async () => {
    const { targets, k } = await first("2026-12-08T11:00:00+05:30", [{ name: "Lunch" }, { name: "Dinner", off: [{ weekdays: ["Tue"], how: "order_in" }] }]);
    expect(targets[0]).toBe("2026-12-09|Lunch");
    expect(k.planner.week.plans.list("2026-12-08", "2026-12-08").map((m) => [m.meal, m.status])).toEqual([["Dinner", "order_in"]]);
  });

  it("firstPlanStart and mealMinutes: today from the first meal at least 4 hours away (owner, 10 Dec)", () => {
    expect(FIRST_PLAN_CUTOFF_HOUR).toBe(16);
    expect(firstPlanStart(new Date("2026-12-08T05:00:00+05:30"))).toEqual({ day: "2026-12-08", fromMinute: 9 * 60 });
    expect(firstPlanStart(new Date("2026-12-08T01:34:00+05:30"))).toEqual({ day: "2026-12-08", fromMinute: 5 * 60 + 34 });
    expect(firstPlanStart(new Date("2026-12-08T15:59:00+05:30"))).toEqual({ day: "2026-12-08", fromMinute: 19 * 60 + 59 });
    expect(firstPlanStart(new Date("2026-12-08T16:00:00+05:30"))).toEqual({ day: "2026-12-09", fromMinute: null });
    const meals: RoutineMeal[] = [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Evening snack", time: "17:00" }, { name: "Dinner" }, { name: "Milk", time: "22:00" }];
    expect(meals.map((m) => mealMinutes(meals, m.name))).toEqual([540, 780, 1020, 1200, 1320]);
    expect(mealMinutes(meals, "Yash breakfast box")).toBe(540);
    expect(mealMinutes(meals, "Yash lunch box")).toBe(780);
    expect(mealMinutes([...meals, { name: "Leo's tiffin", time: "07:30" }], "Leo's tiffin")).toBe(450);
    // No time and no clear part of its name: packed in the morning, at breakfast (owner, 10 Dec).
    expect(mealMinutes(meals, "Leo's tiffin")).toBe(540);
    expect(mealMinutes(meals, "School snack box")).toBe(540);
    expect(mealMinutes(meals, "Gym box")).toBe(540);
    expect(mealMinutes(meals, "Leo's evening snack")).toBe(1020);
    expect(mealMinutes(meals, "Late snack")).toBe(1350);
  });
});
