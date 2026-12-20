// The rolling plan (owner, 11 Dec: "we need to have meals planned for next 7 days"): the morning message's run (9 am since 18
// Dec, any time the family sets; the 15:00 run before) plans each day from today to six days ahead that has no meal, quietly,
// and never touches a day with meals; the Sunday run sends next week as saved. A family onboarded Thu 3 Dec had a first week of
// 4 to 10 Dec and nothing after: the first run on 11 Dec fills 11 to 17. The runs here are at 15:00 (a family that set it then).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { addDays } from "../dates";
import type { ModelRequest } from "../model";
import { routineEnv } from "../routines/ctx";
import { reminder } from "../routines/reminders";
import { weeklyPlan } from "../routines/weekly-plan";
import { NOTHING_REPLANNED, PLAN_NOT_READY } from "./cycle";

/** Fri 11 Dec 2026, 15:00 in India (the household's clock), whatever the server's zone. */
const FRI_3PM = new Date("2026-12-11T09:30:00Z");
const TODAY = "2026-12-11", TOMORROW = "2026-12-12";
const SUN_11AM = new Date("2026-12-13T05:30:00Z");

const HOUSEHOLD = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
    { id: "asha", kind: "person", name: "Asha", parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }],
  routine: { meals: [{ name: "Lunch", usual: "rice, dal, sabzi", time: "13:00" }, { name: "Dinner", usual: "roti, sabzi", time: "20:00" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};

/** The meal ids a plan or revise prompt asks for ("- 2026-12-11|Dinner"). */
const askedIds = (req: ModelRequest): { date: string; meal: string }[] => {
  const user = String(req.user ?? "");
  const part = user.split(/Meals to (?:plan|fix):/)[1]?.split(/\n\n/)[0] ?? "";
  return [...part.matchAll(/^- (\d{4}-\d{2}-\d{2})\|(\w[\w ]*)$/gm)].map((m) => ({ date: m[1], meal: m[2] }));
};
/** A plan answer for every meal asked: `dish(date, meal)`'s dishes on everyone's plate. */
const answer = (dish: (date: string, meal: string) => string[], prep?: (date: string, meal: string) => { dish: string; prep: string }[]) => (req: ModelRequest) => ({
  meals: askedIds(req).map(({ date, meal }) => ({ id: `${date}|${meal}`, status: "cook", dishes: dish(date, meal), plates: [{ who: "household", dishes: dish(date, meal) }],
    ...(prep ? { prep_ahead: prep(date, meal) } : {}) })),
  new_to_family: [],
});
const PASS = { meals: [], sessions: [], variety: { score: 8, ok: true, why: "varied", meals: [] }, needs: [] };
const everyday = (date: string, meal: string) => (meal === "Lunch" ? ["Steamed rice", "Toor dal", `Sabzi of ${date}`] : ["Phulka", `Dinner sabzi of ${date}`]);

async function home(model: ReturnType<typeof fakeModel>, setup: object, savedDays: string[], now = FRI_3PM, log?: (line: string) => void) {
  const k = await boot({ model, now: () => now, log });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSEHOLD as never, setup: { ...stored.setup, answered: ["apps"], ...setup } }, "test");
  k.planner.week.plans.save(savedDays.flatMap((date) => ["Lunch", "Dinner"].map((meal) => ({ date, meal, status: "cook" as const, dishes: ["Old dish"], plates: [{ who: "household", dishes: ["Old dish"] }] }))), "app");
  const dates = () => [...new Set(k.rows("slot_days").map((r: any) => r.date as string))].sort();
  const mealsOn = (date: string) => k.rows("slot_days").filter((r: any) => r.date === date).map((r: any) => r.slot).sort();
  return Object.assign(k, { dates, mealsOn });
}

const days = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i));
/** The love-horn home: onboarded Thu 3 Dec, a first week of 4 to 10 Dec, answered. */
const LOVE_HORN = { firstPlan: { from: "2026-12-04", to: "2026-12-10" }, settledAt: "2026-12-04T10:00:00Z" };

describe("the rolling top-up", () => {
  it("the love-horn gap: a first week of 4 to 10 Dec, the run on 11 Dec at 15:00 plans 11 to 17, today from dinner on, quietly", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-04", 7));
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    expect(r).toEqual({ ok: true, filled: days(TODAY, 7) });
    expect(k.dates()).toEqual(days("2026-12-04", 14));
    // Lunch at 13:00 is past by 15:00: today is dinner only.
    expect(k.mealsOn(TODAY)).toEqual(["Dinner"]);
    expect(k.mealsOn("2026-12-12")).toEqual(["Dinner", "Lunch"]);
    // One range, one plan call; no reply call (nothing is said).
    expect(model.purposes()).toEqual(["plan", "score"]);
    // The days of the first week are as they were.
    expect(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish")).toHaveLength(14);
  });

  it("the normal roll: only the one new day at the end is planned; days with meals are never touched", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days(TODAY, 6));
    const before = JSON.stringify(k.rows("slot_dishes"));
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    expect(r).toEqual({ ok: true, filled: ["2026-12-17"] });
    expect(askedIds(model.calls[0])).toEqual([{ date: "2026-12-17", meal: "Lunch" }, { date: "2026-12-17", meal: "Dinner" }]);
    expect(JSON.stringify(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish"))).toBe(JSON.stringify(JSON.parse(before)));
  });

  it("two gaps are two ranges, each planned alone", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, [TODAY, "2026-12-12", "2026-12-14", "2026-12-15", "2026-12-16"]);
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    expect(r).toEqual({ ok: true, filled: ["2026-12-13", "2026-12-17"] });
    expect(model.purposes().filter((p) => p === "plan")).toHaveLength(2);
  });

  it("nothing missing: no model call at all", async () => {
    const model = fakeModel({});
    const k = await home(model, LOVE_HORN, days(TODAY, 7));
    expect(await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 })).toEqual({ ok: true, filled: [], skipped: "nothing_missing" });
    expect(model.calls).toEqual([]);
  });

  it("no first plan yet: nothing is planned, and the log says why (the setup's own first plan comes first)", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const logs: string[] = [];
    const none = await home(model, {}, [], FRI_3PM, (l) => logs.push(l));
    expect(await none.planner.cycle.topUp(TODAY, 7)).toEqual({ ok: true, filled: [], skipped: "setup" });
    expect(logs).toContain("top-up: skipped for setup (no first plan yet)");
    expect(model.calls).toEqual([]);
  });

  it("a first plan nobody answered yet (owner, 15 Dec): the days after it are planned to today + 6, its own days untouched", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const logs: string[] = [];
    // A 3-day first plan from yesterday (10 to 12 Dec), a draft nobody answered: 13 to 17 Dec are planned now, not on their OK.
    const k = await home(model, { firstPlan: { from: "2026-12-10", to: "2026-12-12" } }, days("2026-12-10", 3), FRI_3PM, (l) => logs.push(l));
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    expect(r).toEqual({ ok: true, filled: days("2026-12-13", 5) });
    expect(k.dates()).toEqual(days("2026-12-10", 8));
    expect(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish")).toHaveLength(6);
    expect(logs).toContain("top-up: the first plan is not answered yet; its week's empty days are planned anyway");
    expect(logs.some((l) => l.includes("skipped for setup"))).toBe(false);
    // Still not answered: the top-up answers nothing for the family.
    expect(k.planner.week.households.load().setup.settledAt ?? null).toBeNull();
  });

  it("a first week nobody answered, now over: the rolling plan goes on", async () => {
    const quiet = await home(fakeModel({ plan: [answer(everyday)], score: [PASS] }), { firstPlan: { from: "2026-12-04", to: "2026-12-10" } }, days("2026-12-04", 7));
    expect((await quiet.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 })).ok).toBe(true);
    expect(quiet.dates()).toContain("2026-12-17");
  });

  it("feedback given but the rest of the setup week never planned (answered on an older version): the top-up plans those empty days", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const logs: string[] = [];
    const k = await home(model, { firstPlan: { from: "2026-12-10", to: "2026-12-12" }, feedbackAt: "2026-12-10T12:00:00Z" }, days("2026-12-10", 3), FRI_3PM, (l) => logs.push(l));
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    // 11 and 12 Dec have meals (the first plan); 13 to 17 Dec, the setup week's open days and after, are planned.
    expect(r).toEqual({ ok: true, filled: days("2026-12-13", 5) });
    expect(k.dates()).toEqual(days("2026-12-10", 8));
    expect(logs.some((l) => l.includes("skipped for setup"))).toBe(false);
  });

  it("a planner that fails answers ok: false and keeps nothing", async () => {
    const k = await home(fakeModel({}), LOVE_HORN, days("2026-12-04", 7));
    const r = await k.planner.cycle.topUp(TODAY, 7, { fromMinute: 19 * 60 });
    expect(r.ok).toBe(false);
    expect(k.dates()).toEqual(days("2026-12-04", 7));
  });
});

describe("the routines on the real cycle", () => {
  const ctx = (k: Awaited<ReturnType<typeof home>>, wakes: { message: string; data: any }[]) => ({
    kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: { type: "schedule", cron: "0 15 * * *" } },
    platform: { household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Asha" }] } } }) }, model: { json: async () => ({ ok: true, json: {} }) } },
    wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; },
  });

  it("love-horn at 15:00 on 11 Dec: the week is filled first, so the morning message has tomorrow's meals to send", async () => {
    const k = await home(fakeModel({ plan: [answer(everyday)], score: [PASS] }), LOVE_HORN, days("2026-12-04", 7));
    routineEnv.week = k.planner.week;
    routineEnv.cycle = k.planner.cycle;
    const wakes: { message: string; data: any }[] = [];
    await reminder(ctx(k, wakes) as never, "morning", FRI_3PM);
    expect(k.dates()).toEqual(days("2026-12-04", 14));
    expect(wakes.map((w) => w.data.which)).toEqual(["morning"]);
    const r = await k.op("get_reminder", { which: "morning", date: TOMORROW });
    expect(r.messages[0]).toContain(`Dinner: Phulka, Dinner sabzi of ${TOMORROW}`);
  });

  it("Sunday sends next week as saved, with no new plan when every day of it has meals", async () => {
    const model = fakeModel({});
    const k = await home(model, LOVE_HORN, days("2026-12-11", 10), SUN_11AM);
    routineEnv.week = k.planner.week;
    routineEnv.cycle = k.planner.cycle;
    const wakes: { message: string; data: any }[] = [];
    await weeklyPlan(ctx(k, wakes) as never, SUN_11AM);
    expect(model.calls).toEqual([]);
    expect(wakes).toHaveLength(1);
    expect(wakes[0].data.week_start).toBe("2026-12-14");
    const message: string = wakes[0].data.message;
    expect(message.startsWith("Next week is planned: [Week page](/a/t/?flock_scope=app#/week?week=2026-12-14)")).toBe(true);
    expect(message).toContain("Want to change anything?");
    expect(message).not.toContain("Old dish");
  });

  it("Sunday fills an empty day of next week first, then sends the week with it", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-11", 8), SUN_11AM);
    routineEnv.week = k.planner.week;
    routineEnv.cycle = k.planner.cycle;
    const wakes: { message: string; data: any }[] = [];
    await weeklyPlan(ctx(k, wakes) as never, SUN_11AM);
    expect(model.purposes()).toEqual(["plan", "score"]);
    expect(askedIds(model.calls[0]).map((x) => x.date)).toEqual(["2026-12-19", "2026-12-19", "2026-12-20", "2026-12-20"]);
    expect(k.dates()).toContain("2026-12-20");
    expect(wakes).toHaveLength(1);
  });

  it("Sunday while the first plan is not answered (owner, 14 Dec): next week is filled like any day, but nothing is sent", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    // A first plan from Sat 12 Dec nobody answered yet, the rest of its week planned by the top-up: still in setup on Sunday.
    const k = await home(model, { firstPlan: { from: "2026-12-12", to: "2026-12-13" } }, days("2026-12-12", 7), SUN_11AM);
    routineEnv.week = k.planner.week;
    routineEnv.cycle = k.planner.cycle;
    const wakes: { message: string; data: any }[] = [];
    await weeklyPlan(ctx(k, wakes) as never, SUN_11AM);
    expect(k.dates()).toContain("2026-12-20");
    expect(wakes).toEqual([]);
    // Once they have answered it, the next Sunday run sends the week as saved.
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, settledAt: "2026-12-13T06:00:00Z" } }, "test");
    await weeklyPlan(ctx(k, wakes) as never, SUN_11AM);
    expect(wakes).toHaveLength(1);
    expect(wakes[0].data.message).toStartWith("Next week is planned:");
  });

  it("the run on a first plan nobody answered: the rest of the week is planned first, so the morning message has tomorrow's meals", async () => {
    // Damini's case (prod, 15 Dec): a first plan Mon to Wed nobody answered left Thu to Sun empty until the setup week ended.
    const k = await home(fakeModel({ plan: [answer(everyday)], score: [PASS] }), { firstPlan: { from: "2026-12-09", to: "2026-12-10" } }, days("2026-12-09", 2));
    routineEnv.week = k.planner.week;
    routineEnv.cycle = k.planner.cycle;
    const wakes: { message: string; data: any }[] = [];
    await reminder(ctx(k, wakes) as never, "morning", FRI_3PM);
    expect(k.dates()).toEqual(days("2026-12-09", 9));
    const r = await k.op("get_reminder", { which: "morning", date: TOMORROW });
    expect(r.messages[0]).toContain(`Dinner: Phulka, Dinner sabzi of ${TOMORROW}`);
  });
});

// Live run 6: "Plan next week." re-planned Mon to Wed, which the setup had already planned. Owner, 16 Dec: plan only the days not
// planned yet. Owner, 20 Dec (stage's way): "redo the week" re-plans the week, keeping its locked meals. Live 16 bug 1: "plan next
// week" went down that path; `{ week_start }` alone fills only the days with no plan, `{ week_start, replan: true }` is the redo.
describe("plan { from, days } and { week_start } plan only the days not planned yet; { week_start, replan: true } re-plans the week", () => {
  it("next week with Mon to Wed planned: { from, days } asks only for Thu to Sun, Mon to Wed stay as they were", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-14", 3), SUN_11AM);
    const before = JSON.stringify(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish"));
    const r = await k.op("plan", { from: "2026-12-14", days: 7 });
    expect(r.ok).toBe(true);
    expect([...new Set(askedIds(model.calls.find((c) => c.purpose === "plan")!).map((x) => x.date))]).toEqual(days("2026-12-17", 4));
    expect(JSON.stringify(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish"))).toBe(before);
    expect(k.dates()).toEqual(days("2026-12-14", 7));
  });

  // Removal round (live 16 bug 1: "Plan next week" rewrote Mon to Wed, already planned, and replaced a family dish): a week asked
  // for fills only its days with no plan; the days already planned are out of the plan's scope and every revise's.
  it("{ week_start } with Mon to Wed planned: only Thu to Sun are asked for, Mon to Wed stay as they were", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-14", 3), SUN_11AM);
    const before = JSON.stringify(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish"));
    const r = await k.op("plan", { week_start: "2026-12-14" });
    expect(r.ok).toBe(true);
    expect([...new Set(askedIds(model.calls.find((c) => c.purpose === "plan")!).map((x) => x.date))]).toEqual(days("2026-12-17", 4));
    expect(JSON.stringify(k.rows("slot_dishes").filter((d: any) => d.dish === "Old dish"))).toBe(before);
    expect(k.dates()).toEqual(days("2026-12-14", 7));
  });

  it("{ week_start } with every day planned: nothing planned again, no model call, those days as they are", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-07", 7), SUN_11AM);
    const r = await k.op("plan", { week_start: "2026-12-07" });
    expect(r).toMatchObject({ ok: true, already_planned: true });
    expect(model.calls).toHaveLength(0);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-13").every((m) => m.dishes.includes("Old dish"))).toBe(true);
  });

  it("{ week_start, replan: true } with Mon to Wed planned: the whole week is asked for again (redo the week)", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-14", 3), SUN_11AM);
    const r = await k.op("plan", { week_start: "2026-12-14", replan: true });
    expect(r.ok).toBe(true);
    expect([...new Set(askedIds(model.calls.find((c) => c.purpose === "plan")!).map((x) => x.date))]).toEqual(days("2026-12-14", 7));
    expect(k.dates()).toEqual(days("2026-12-14", 7));
  });

  it("{ week_start, replan: true } keeps the locked meals: past days and today's lunch, too close to cook, are never asked for again", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-12-07", 7), SUN_11AM);
    await k.op("plan", { week_start: "2026-12-07", replan: true });
    expect(askedIds(model.calls.find((c) => c.purpose === "plan")!)).toEqual([{ date: "2026-12-13", meal: "Dinner" }]);
    expect(k.planner.week.plans.list("2026-12-07", "2026-12-13").filter((m) => m.dishes.includes("Old dish")).length).toBe(13);
  });

  // Review 2 M4: an answer never carries an empty `message` (the Butler would send nothing, or say something of its own).
  it("before the first plan, days all planned already: no message at all, never an empty one", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, {}, days("2026-12-14", 7), SUN_11AM);
    const r = await k.op("plan", { from: "2026-12-14", days: 7 });
    expect(r).toMatchObject({ ok: true, already_planned: true });
    expect("message" in r).toBe(false);
    const none = await k.op("update_plan", {});
    expect(none).toMatchObject({ ok: true, nothing_owed: true });
    expect("message" in none).toBe(false);
  });

  // Review 2 M5: "redo the week" with every meal of it locked plans nothing, and says so: never answered as planned, never as a
  // plan that failed.
  it("{ week_start, replan: true } with every meal locked: nothing planned again, no model call, said plainly", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, days("2026-11-30", 7), SUN_11AM);
    const r = await k.op("plan", { week_start: "2026-11-30", replan: true });
    expect(r).toMatchObject({ ok: false, reason: "nothing_to_replan" });
    expect(JSON.stringify(r)).toContain(NOTHING_REPLANNED);
    expect(JSON.stringify(r)).not.toContain(PLAN_NOT_READY);
    expect(model.calls).toHaveLength(0);
    expect(k.planner.week.plans.list("2026-11-30", "2026-12-06").every((m) => m.dishes.includes("Old dish"))).toBe(true);
  });

  it("some days with a gap in the middle: only the gap; every day planned already: nothing planned, no model call", async () => {
    const model = fakeModel({ plan: [answer(everyday)], score: [PASS] });
    const k = await home(model, LOVE_HORN, [...days("2026-12-14", 2), ...days("2026-12-17", 4)], SUN_11AM);
    await k.op("plan", { from: "2026-12-14", days: 7 });
    expect(askedIds(model.calls.find((c) => c.purpose === "plan")!)).toEqual([{ date: "2026-12-16", meal: "Lunch" }, { date: "2026-12-16", meal: "Dinner" }]);
    const calls = model.calls.length;
    const again = await k.op("plan", { from: "2026-12-14", days: 7 });
    expect(again).toMatchObject({ ok: true, already_planned: true });
    expect(model.calls.length).toBe(calls);
  });
});
