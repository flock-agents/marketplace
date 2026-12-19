// The live test of 8 Dec on Flock (Family group, Tuesday afternoon) and the owner's decisions after it: a change shows only the
// changed meals; the reply's words match the meals shown; a one-meal ask changes that one meal and nobody else's plate; the
// first plan made before 16:00 starts with today's dinner, from 16:00 tomorrow. Fake answers are shaped like that run's.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { allPass, fakeModel, tellAndUpdate, said } from "./fakeModel.fixture";
import { changeShown, oneMealTouches, WHOLE_PLAN_SHARE, wholePlanShown } from "./cycle";
import { keepUnasked } from "./loop";
import { READ_SYSTEM } from "./read";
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

  it("shows only the changed dinner, not the whole week", async () => {
    const model = live(CURD);
    const k = await family(model, true);
    const r = await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi", relation: "spouse" }] });
    // Round 4: the view is the changed day as saved, `changed` says what it was and became, `saved` the keep line.
    expect(r.view).toBe("*Tuesday*\n• Dinner: Moong dal khichdi, Bhindi sabzi, Curd, Curd rice for Aarav");
    expect(r.saved).toContain("Saved for this Tuesday only.");
    expect(r.changed).toHaveLength(1);
    expect(r.changed[0]).toMatchObject({ day: "Tuesday", meal: "Dinner", to: ["Moong dal khichdi", "Bhindi sabzi", "Curd", "Curd rice for Aarav"] });
    for (const day of ["*Wednesday*", "*Thursday*", "*Sunday*"]) expect(said(r)).not.toContain(day);
  });

  it("after the first plan: only the changed dinner, as a fact; no reply call", async () => {
    const model = live(CURD);
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: CURD, who: "Navi", relation: "spouse" }] });
    // In 5.7's answer shape (merged 5.7.0-beta.5; stage's `facts.changed`, owner to decide): only the changed dinner.
    expect(r.changed).toHaveLength(1);
    expect(r.changed[0]).toMatchObject({ date: "2026-12-08", day: "Tuesday", meal: "Dinner", to: ["Moong dal khichdi", "Bhindi sabzi", "Curd", "Curd rice for Aarav"] });
    expect(r.view).toBe("*Tuesday*\n• Dinner: Moong dal khichdi, Bhindi sabzi, Curd, Curd rice for Aarav");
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
    // The whole plan, five days of it in the chat (owner, 10 Dec): Sunday, the sixth, is on the Week page.
    for (const day of ["*Tuesday*", "*Wednesday*", "*Thursday*", "*Saturday*"]) expect(said(r)).toContain(day);
    expect(said(r)).not.toContain("*Sunday*");
    expect(said(r)).toMatch(/\n\n[A-Z][a-z]+day( (and|to) [A-Z][a-z]+day)? (is|are) on the Week page\./);
  });

  it("one dinner changed and 'send the week' asked: the whole plan", async () => {
    const model = fakeModel({ read: [{ touches: [four[0]], answered: [], saved: [], plan_question: "send the week" }], plan: [rewrite], score: [allPass([])], reply: [{ message: "Thursday is lauki now.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "no rajma thursday, and send the week", who: "Jaya" }] });
    for (const day of ["*Tuesday*", "*Thursday*", "*Saturday*"]) expect(said(r)).toContain(day);
    expect(said(r)).toMatch(/\n\n[A-Z][a-z]+day( (and|to) [A-Z][a-z]+day)? (is|are) on the Week page\./);
  });
});

describe("'whats dinner tomorrow': only the dinner asked about is shown", () => {
  const ask = (...messages: string[]) => fakeModel({
    read: [{ touches: [], answered: [], saved: [], plan_question: "what's dinner tomorrow", plan_meals: [{ date: "2026-12-09", meal: "Dinner" }] }],
    reply: messages.map((message) => ({ message, question: "" })) });
  const LIVE = "Tomorrow's dinner is moong dal khichdi, bhindi sabzi and curd.";

  it("the answer is the shown dinner as a view and no words of the planner's own (round 4: no reply call)", async () => {
    const model = ask(LIVE);
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "whats dinner tomorrow", who: "Navi" }] });
    expect(model.purposes()).toEqual(["read"]);
    expect(r.view).toBe("*Wednesday*\n• Dinner: Tomato soup, Phulka, One ghee roti for Aarav");
    expect(said(r)).not.toContain("khichdi");
    expect(r.changed).toEqual([]);
  });

  it("the guide tells the Butler dish names come only from the answer (round 4: the planner writes no reply)", () => {
    expect(readFileSync(join(import.meta.dir, "../../skills/planner/instructions.md"), "utf8")).toContain("Dish names and numbers only from this answer, never from earlier in the chat");
  });
});

describe("the Week page link goes only with the whole plan (owner, 8 Dec; after the first plan as facts, owner 19 Dec)", () => {
  const rewrite = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: ["Lauki sabzi", "Phulka"], plates: EVERYONE.map((who) => ({ who, dishes: ["Lauki sabzi", "Phulka"] })) })) });

  it("a one-meal question ('what's for dinner tonight?'): no link", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "what's for dinner tonight", plan_meals: [{ date: "2026-12-08", meal: "Dinner" }] }],
      reply: [{ message: "Moong dal khichdi with bhindi sabzi and curd.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "what's for dinner tonight?", who: "Navi" }] });
    expect(said(r)).toContain("*Tuesday*");
    expect(said(r)).not.toContain("Week page");
  });

  it("a change of one meal: no link", async () => {
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-10", meal: "Dinner", want: "no rajma thursday" }], answered: [], saved: [] }],
      plan: [rewrite], score: [allPass([])], reply: [{ message: "Thursday is lauki now.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "no rajma on thursday", who: "Jaya" }] });
    expect(r.view).toContain("*Thursday*");
    expect(said(r)).not.toContain("Week page");
  });

  it("the whole plan shown ('send the week'): the link", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_question: "send the week", plan_meals: [] }],
      reply: [{ message: "Here is the week.", question: "" }] });
    const k = await family(model);
    const r = await tellAndUpdate(k, { lines: [{ text: "send the week", who: "Jaya" }] });
    for (const day of ["*Tuesday*", "*Saturday*"]) expect(said(r)).toContain(day);
    expect(said(r)).not.toContain("*Sunday*");
    expect(said(r)).toContain("[Week page](/");
    // A later whole-plan message keeps its link inline, and is one message.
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
    expect(said(r)).not.toContain("Week page");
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
