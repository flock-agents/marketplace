// The four routines, run by hand with a context that records each wake of the agent: the Sunday plan, the morning message
// (9 am) and the evening prep message (7 pm), the daily order clock; the family gate in front of them; and an order's unpaid and stuck jobs (orderJobs.ts),
// which do the order clock's work on time. The weekly run's planning is the core's cycle (tested
// there): here a stand-in cycle answers it.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "./testkit";
import { householdClock } from "./dates";
import { routines } from "./routines";
import { routineEnv } from "./routines/ctx";
import { FESTIVAL_PROMPT, fitted, FLOCK_CANNOT_PLAN, NEWS_PROMPT, WEEK_NOT_PLANNED, WEEK_PROMPT, weeklyPlan } from "./routines/weekly-plan";
import { dailyTime, reminder, REMINDER_PROMPT, scheduleTime } from "./routines/reminders";
import { mountOrderJobs, orderJobHandlers } from "./orderJobs";
import { emptyHousehold, emptySetup } from "./core/householdStore";
import type { Cycle, TopUpResult, WeekFacts } from "./core/cycle";
import type { TreeNode } from "./core/types";

const MON = "2026-11-23";
/** Next week as the cycle hands it over. */
const WEEK: WeekFacts = { meals: [{ date: MON, day: "Monday", meal: "Lunch", dishes: "Rajma, Steamed rice, Boiled egg for Asha" }], prep: ["soak rajma Sun"], week_link: "/week" };
const SUN_MORNING = new Date(2026, 10, 22, 11, 0);   // Sun 22 Nov, 11:00: the weekly run
const WEEKLY = { type: "schedule", cron: "0 11 * * 0" }, DAILY_9AM = { type: "schedule", cron: "0 9 * * *" }, DAILY_7PM = { type: "schedule", cron: "0 19 * * *" };

type Wake = { message: string; data: any };
// What Flock carries of a wake (flock-app/server/src/app-routine-runs.ts wakeAppRoutineAgent): a message of 4,000 characters
// and data of 20,000 characters as JSON.stringify(data, null, 2). A wake over either is refused there, so it is here.
const WAKE_MESSAGE_MAX_CHARS = 4_000, WAKE_DATA_MAX_CHARS = 20_000;
const dataChars = (data: unknown): number => (data === undefined ? 0 : JSON.stringify(data, null, 2).length);
function flockRefusal(message: string, data: unknown): string | null {
  if (message.trim().length > WAKE_MESSAGE_MAX_CHARS) return `message is longer than ${WAKE_MESSAGE_MAX_CHARS} characters`;
  return dataChars(data) > WAKE_DATA_MAX_CHARS ? `data is larger than ${WAKE_DATA_MAX_CHARS} characters as JSON` : null;
}

const person = (name: string, usuallyHome = true): TreeNode =>
  ({ id: name.toLowerCase(), kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome }, said: [] });

/** What Flock tells the app of the household (people and help), and a model call: the platform a routine runs on. */
const platformOf = (facts: Record<string, unknown> = { people: [{ name: "Asha" }] }, model = true) => ({
  household: { get: async () => ({ ok: true, data: { household: facts } }) },
  ...(model ? { model: { json: async () => ({ ok: true, json: {} }) } } : {}),
});

/** A stand-in for the core's cycle: topUp answers `fill` (or throws it) and records each call in `calls` ([from, days]) with its
 *  options in `opts`; weekFacts answers `saved` (the week as saved) and records its calls in `shown`. Nothing plans a whole
 *  range any more (planRange throws). */
function standInCycle(o: { fill?: TopUpResult | Error; saved?: WeekFacts | null } = {}) {
  const calls: [string, number][] = [], opts: unknown[] = [], shown: [string, number][] = [];
  const fill = o.fill ?? { ok: true, filled: [] };
  const c = {
    topUp: async (from: string, days: number, op?: unknown) => { calls.push([from, days]); opts.push(op); if (fill instanceof Error) throw fill; return fill; },
    weekFacts: (from: string, days: number) => { shown.push([from, days]); return o.saved === undefined ? WEEK : o.saved; },
    planRange: async () => { throw new Error("the weekly run plans no range"); }, message: async () => { throw new Error("not used"); } };
  return Object.assign(c as unknown as Cycle, { calls, opts, shown });
}

/** An app and a routine context on it that records the wakes. `family: false` leaves the household unsaved (not known yet). */
async function app(opts: { family?: boolean; now?: () => Date; holdBusy?: () => () => void } = {}) {
  const k = await boot({ now: opts.now, holdBusy: opts.holdBusy });
  /** Save the household model: from then on the family is known. */
  const knownFamily = (tree: TreeNode[] = [person("Asha")], quotes: string[] = []) => {
    const h = emptyHousehold();
    const needs = quotes.map((q, n) => ({ id: `r${n}`, text: q, meals: [], hard: true, said: { quote: q } }));
    k.planner.week.households.save({ household: { ...h, tree: [{ ...h.tree[0], needs }, ...tree] }, setup: { ...emptySetup(), firstPlan: { from: MON, to: "2026-11-29" }, settledAt: "2026-11-22T09:00:00Z" } }, "app");
  };
  if (opts.family !== false) knownFamily();
  const cycle = standInCycle();
  routineEnv.week = k.planner.week;
  routineEnv.cycle = cycle;
  routineEnv.orderJobs = k.orderJobs;
  const wakes: Wake[] = [];
  /** `answer` is what the platform says to a wake; by default every wake goes. A wake that did not go is not in `wakes`. */
  const ctx = (trigger: unknown = null, answer: (data: any) => { ok: boolean; reason?: string; data?: unknown } = () => ({ ok: true, data: {} }), platform: unknown = platformOf()) => ({
    kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange },
    routine: { trigger },
    platform,
    wakeAgent: async (message: string, data?: unknown) => {
      const refused = flockRefusal(message, data);
      const r = refused ? { ok: false, reason: refused } : answer(data);
      if (r.ok) wakes.push({ message, data });
      return r;
    },
  });
  const house = () => k.rows("house")[0];
  return { ...k, wakes, ctx, house, cycle, knownFamily };
}

describe("weekly plan", () => {
  it("Sunday 11:00 is a reminder of next week (Monday tomorrow): any empty day filled, then the agent woken once with the week as facts, under Flock's limits", async () => {
    const k = await app({ family: false });
    k.knownFamily([person("Asha")], ["Thursday fast"]);
    await weeklyPlan(k.ctx(WEEKLY), SUN_MORNING);
    // The safety net fills next Monday to Sunday (no time cut: none of it is today); the facts are the saved week's.
    expect(k.cycle.calls).toEqual([[MON, 7]]);
    expect(k.cycle.shown).toEqual([[MON, 7]]);
    expect(k.wakes).toHaveLength(1);
    expect(flockRefusal(k.wakes[0].message, k.wakes[0].data)).toBeNull();
    expect(k.house().plan_time).toBe("11:00");
    const { message, data } = k.wakes[0];
    expect(message).toBe(`${NEWS_PROMPT} ${WEEK_PROMPT} ${FESTIVAL_PROMPT(MON)}`);
    for (const banned of ["saturday", "long-life", "long life", "place_order"]) expect(message.toLowerCase()).not.toContain(banned);
    // What the festival question is judged from: the family's names and their own words about fasts.
    expect(data).toEqual({ week_start: MON, facts: WEEK, family: ["Asha"], observances: ["Thursday fast"] });
  });

  it("the festival question is the agent's own judgement, always a question, never a change it makes, the date checked when it can", () => {
    const p = FESTIVAL_PROMPT(MON);
    for (const said of ["Mon 23 Nov to Sun 29 Nov", "people's names in `family`", "`observances`", "calendar or search tool", "worth asking whether they want anything changed", "Ask, never state", "Never change the plan"])
      expect(p).toContain(said);
    expect(p).not.toContain("\u2014");
    expect(`${NEWS_PROMPT} ${WEEK_PROMPT} ${FESTIVAL_PROMPT(MON)}`.length).toBeLessThanOrEqual(WAKE_MESSAGE_MAX_CHARS);
  });

  it("a run on a Monday is about the week after", async () => {
    const k = await app();
    await weeklyPlan(k.ctx(), new Date(2026, 10, 23, 18, 0));
    expect(k.cycle.calls).toEqual([["2026-11-30", 7]]);
    expect(k.wakes[0].data.week_start).toBe("2026-11-30");
  });

  it("a fill that fails, or a Flock with no model call: the week goes out as saved", async () => {
    const k = await app();
    const part: WeekFacts = { ...WEEK, prep: undefined };
    for (const fill of [{ ok: false as const, code: "unavailable", filled: [] }, new Error("model down")]) {
      routineEnv.cycle = standInCycle({ fill, saved: part });
      await weeklyPlan(k.ctx(), SUN_MORNING);
    }
    routineEnv.cycle = k.cycle;
    await weeklyPlan(k.ctx(null, undefined, platformOf(undefined, false)), SUN_MORNING);
    expect(k.wakes.map((w) => w.data.facts)).toEqual([part, part, WEEK]);
    // No model call on this Flock: nothing is filled, the saved week still goes.
    expect(k.cycle.calls).toEqual([]);
  });

  it("nothing saved for next week: the agent is woken with why; nothing at all while the setup still owes its first week", async () => {
    const k = await app();
    routineEnv.cycle = standInCycle({ fill: { ok: false, code: "unavailable", filled: [] }, saved: null });
    await weeklyPlan(k.ctx(), SUN_MORNING);
    // The week it names is the one it is about, never "this week": on Sunday that is the week behind.
    expect(k.wakes[0].data.facts.failed).toStartWith("The meals of the week from Mon 23 Nov could not be planned yet.");
    expect(k.wakes[0]).toEqual({ message: WEEK_PROMPT, data: { week_start: MON, facts: { failed: WEEK_NOT_PLANNED(MON) } } });
    routineEnv.cycle = standInCycle({ saved: null });
    await weeklyPlan(k.ctx(null, undefined, platformOf(undefined, false)), SUN_MORNING);
    expect(k.wakes[1]).toEqual({ message: WEEK_PROMPT, data: { week_start: MON, facts: { failed: FLOCK_CANNOT_PLAN } } });
    // The top-up waited for the setup and nothing is saved: nothing is sent (the daily top-up plans once it is answered).
    routineEnv.cycle = standInCycle({ fill: { ok: true, filled: [], skipped: "setup" }, saved: null });
    await weeklyPlan(k.ctx(), SUN_MORNING);
    expect(k.wakes).toHaveLength(2);
  });

  /** A very big home's week as the cycle hands it over: 7 meals a day, 6 dishes each, one of them for some only. */
  const bigWeek = (dishes = 6): WeekFacts["meals"] => Array.from({ length: 49 }, (_, i) => ({ date: `2026-11-${23 + Math.floor(i / 7)}`, day: "Monday", meal: `Meal ${i % 7}`,
    dishes: [...Array.from({ length: dishes - 1 }, (_x, n) => `Dish number ${n}`), "Egg curry for Asha and Noor"].join(", ") }));

  it("a very big home with much said about observances: every meal goes, the observances that do not fit are left out", async () => {
    const k = await app({ family: false });
    k.knownFamily([person("Asha")], Array.from({ length: 80 }, (_, i) => `Fast number ${i}: ${"no grains that day, ".repeat(6)}`));
    routineEnv.cycle = standInCycle({ saved: { ...WEEK, meals: bigWeek() } });
    await weeklyPlan(k.ctx(), SUN_MORNING);
    const { message, data } = k.wakes[0];
    expect(flockRefusal(message, data)).toBeNull();
    expect(data.facts.meals).toEqual(bigWeek());
    expect(data.observances.length).toBeGreaterThan(0);
    expect(data.observances.length).toBeLessThan(80);
    // Nothing it is told can plan the week again.
    expect(message + JSON.stringify(data.facts)).not.toMatch(/plan \{/);
  });

  it("a week too long even alone: whole days from the last are named as on the Week page, never a meal cut out of a day", () => {
    const { facts, observances } = fitted({ facts: { ...WEEK, meals: bigWeek(20) }, observances: ["Thursday fast"] });
    expect(observances).toBeUndefined();
    const listed = [...new Set(facts.meals!.map((m) => m.date))], left = facts.days_on_week_page!.map((d) => d.date);
    expect(left.length).toBeGreaterThan(0);
    expect([...listed, ...left]).toEqual([...new Set(bigWeek()!.map((m) => m.date))]);
    expect(facts.meals).toHaveLength(listed.length * 7);
  });

  it("a first plan nobody answered yet: next week is still filled, but nothing is sent on Sunday (owner, 14 and 15 Dec)", async () => {
    const k = await app();
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, settledAt: null } }, "test");
    routineEnv.cycle = k.cycle;
    await weeklyPlan(k.ctx(), SUN_MORNING);
    expect(k.cycle.calls).toEqual([[MON, 7]]);
    expect(k.cycle.shown).toEqual([]);
    expect(k.wakes).toEqual([]);
    // Once they answer it (feedback is an answer too), the week goes out as saved.
    k.planner.week.households.save({ ...st, setup: { ...st.setup, settledAt: null, feedbackAt: "2026-11-22T10:00:00Z" } }, "test");
    await weeklyPlan(k.ctx(), SUN_MORNING);
    expect(k.wakes.map((w) => w.data.facts)).toEqual([WEEK]);
  });

  it("a weekly cron of 30 10 * * 0 stores 10:30; one that is not one time a week stores nothing", async () => {
    const k = await app();
    await weeklyPlan(k.ctx({ type: "schedule", cron: "30 10 * * 0" }), SUN_MORNING);
    expect(k.house().plan_time).toBe("10:30");
    await weeklyPlan(k.ctx({ type: "schedule", cron: "0 11 * * 0,3" }), SUN_MORNING);
    expect(k.house().plan_time).toBeNull();
  });
});


describe("a wake that does not go", () => {
  it("fails the weekly run, so the run is not recorded as done", async () => {
    const k = await app();
    await expect(weeklyPlan(k.ctx(null, () => ({ ok: false, reason: "agent busy" })), SUN_MORNING)).rejects.toThrow("the agent was not woken: agent busy");
    expect(k.wakes).toEqual([]);
  });
});

describe("the family gate", () => {
  it("has the four routines, by their handlers", () => {
    expect(Object.keys(routines).sort()).toEqual(["evening-prep", "evening-reminder", "order-clock", "weekly-plan"]);
  });

  it("before the family is known: the reminders are silent", async () => {
    const k = await app({ family: false });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await routines["evening-reminder"](k.ctx(DAILY_9AM), new Date(2026, 10, 23, 9, 0));
    await routines["evening-prep"](k.ctx(DAILY_7PM), new Date(2026, 10, 23, 19, 0));
    expect(k.wakes).toEqual([]);
  });

  it("gated: no household saved → no plan and no wake; once it is saved the weekly run sends the week", async () => {
    const k = await app({ family: false });
    await routines["weekly-plan"](k.ctx(), SUN_MORNING);
    expect(k.wakes).toEqual([]);
    expect(k.cycle.calls).toEqual([]);

    k.knownFamily();
    await routines["weekly-plan"](k.ctx(), SUN_MORNING);
    expect(k.wakes.map((w) => w.data.week_start)).toEqual([MON]);
  });
});

describe("the manifest", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));

  it("the manifest has the four routines: Sun 11:00, the morning message at 9:00 (the old evening reminder's id), the prep at 19:00, the order clock daily at 9:15; no 15:00 one", () => {
    expect(manifest.routines.map((r: any) => [r.id, r.trigger.type, r.trigger.cron, r.executionMode, r.handler])).toEqual([
      ["weekly-plan", "schedule", "0 11 * * 0", "app-relay", "weekly-plan"],
      ["evening-reminder", "schedule", "0 9 * * *", "app-relay", "evening-reminder"],
      ["evening-prep", "schedule", "0 19 * * *", "app-relay", "evening-prep"],
      ["order-clock", "schedule", "15 9 * * *", "app-relay", "order-clock"]]);
    expect(manifest.routines.map((r: any) => r.name)).toEqual(["Weekly meal plan", "Tomorrow's meals and cart", "Tonight's prep", "Order clock"]);
    expect(manifest.routines.some((r: any) => r.id === "afternoon-reminder" || r.trigger.cron === "0 15 * * *")).toBe(false);
    expect(manifest.routines.find((r: any) => r.id === "order-clock").description).not.toMatch(/15 minutes/);
    for (const r of manifest.routines) {
      expect(routines[r.handler], r.handler).toBeFunction();
      expect(r.name && r.description, r.id).toBeTruthy();
      for (const banned of ["Saturday", "long-life", "\u2014"]) expect(r.description, r.id).not.toContain(banned);
    }
  });
});

describe("the run's time of day", () => {
  it("reads a fixed daily time from a schedule trigger, and a weekly one for the plan", () => {
    expect(dailyTime({ type: "schedule", cron: "0 15 * * *" })).toBe("15:00");
    expect(dailyTime("30 16 * * *")).toBe("16:30");
    for (const cron of ["*/15 * * * *", "0 15 * * 1", "0 9,15 * * *", "60 15 * * *", ""]) expect(dailyTime({ type: "schedule", cron })).toBeNull();
    for (const trigger of [null, undefined, {}, { type: "schedule", cron: 15 }]) expect(dailyTime(trigger)).toBeNull();
    expect(scheduleTime(WEEKLY, "weekly")).toBe("11:00");
    expect(scheduleTime({ type: "schedule", cron: "5 9 * * 6" }, "weekly")).toBe("09:05");
    for (const cron of ["0 11 * * *", "0 11 * * 0,3", "0 11 * * 1-5", "0 11 1 * 0", "0 11 * * 8"]) expect(scheduleTime({ type: "schedule", cron }, "weekly")).toBeNull();
  });
});

describe("the reminders", () => {
  const MON_9AM = new Date(2026, 10, 23, 9, 0), MON_7PM = new Date(2026, 10, 23, 19, 0), TUE = "2026-11-24";
  const run = (k: Awaited<ReturnType<typeof app>>, which: "morning" | "prep", now: Date, answer?: (data: any) => { ok: boolean; reason?: string }) =>
    reminder(k.ctx(which === "morning" ? DAILY_9AM : DAILY_7PM, answer), which, now);
  /** A family with tomorrow's dinner planned (Tue 24 Nov), curd every day, and Zepto connected. */
  const family = async (o: { dinner?: boolean; curd?: boolean; connected?: boolean } = {}) => {
    let t = MON_9AM.getTime();
    const k = await app({ now: () => new Date(t) });
    // The main app is always among the connected ones: a family with none connected has not set its shopping apps.
    if (o.connected !== false) await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    if (o.connected !== false) await k.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
    if (o.curd) await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1 });
    if (o.dinner) k.plan([{ date: TUE, slot: "Dinner", dishes: [{ name: "methi thepla", ingredients: [{ item: "methi", amount: 1, unit: "pc" }] }] }]);
    return Object.assign(k, { clock: (d: Date) => { t = d.getTime(); } });
  };

  it("each message records its time; nothing for a family the app does not know", async () => {
    const k = await app({ family: false });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await reminder(k.ctx({ type: "schedule", cron: "15 8 * * *" }), "morning", MON_9AM);
    await reminder(k.ctx({ type: "schedule", cron: "30 20 * * *" }), "prep", MON_7PM);
    expect(k.wakes).toEqual([]);
    expect([k.house().morning_time, k.house().prep_time]).toEqual(["08:15", "20:30"]);
    // Each writes only its own; a trigger that is not one daily time clears it. The old columns are never written.
    await reminder(k.ctx({ type: "schedule", cron: "0 9 * * 1-5" }), "morning", MON_9AM);
    expect([k.house().morning_time, k.house().prep_time, k.house().afternoon_time, k.house().evening_time]).toEqual([null, "20:30", null, null]);
  });

  describe("the rolling top-up (owner, 11 Dec: always 7 days planned ahead)", () => {
    it("the morning run tops up today and the six days after it first, today only from the meals 4 hours away; the prep run does not", async () => {
      const k = await family({ dinner: true });
      await run(k, "morning", MON_9AM);
      expect(k.cycle.calls).toEqual([[MON, 7]]);
      // The household's clock (India), whatever the server's zone.
      const ist = householdClock(MON_9AM);
      expect(k.cycle.opts).toEqual([{ fromMinute: ist.getHours() * 60 + ist.getMinutes() + 4 * 60 }]);
      expect(k.wakes).toHaveLength(1);
      await run(k, "prep", MON_7PM);
      expect(k.cycle.calls).toHaveLength(1);
    });

    it("a top-up that fails or throws never stops the message: it goes out with what is planned", async () => {
      for (const fill of [{ ok: false as const, code: "unavailable", filled: [] }, new Error("planner down")]) {
        const k = await family({ dinner: true });
        routineEnv.cycle = standInCycle({ fill });
        await run(k, "morning", MON_9AM);
        expect(k.wakes.map((w) => w.data.which)).toEqual(["morning"]);
      }
    });

    it("no top-up before the first plan, or on a Flock with no model call", async () => {
      const k = await family({ dinner: true });
      k.planner.week.households.save({ household: emptyHousehold(), setup: emptySetup() }, "t");
      await run(k, "morning", MON_9AM);
      expect(k.cycle.calls).toEqual([]);
      const none = await family({ dinner: true });
      await reminder(none.ctx(DAILY_9AM, undefined, platformOf(undefined, false)), "morning", MON_9AM);
      expect(none.cycle.calls).toEqual([]);
      expect(none.wakes).toHaveLength(1);
    });
  });

  it("the prep run with no prep tonight does not wake; the morning run wakes for the history read when an app is connected", async () => {
    const k = await family({ dinner: true });
    await run(k, "prep", MON_7PM);
    expect(k.wakes).toEqual([]);
    await run(k, "morning", MON_9AM);
    expect(k.wakes).toEqual([{ message: REMINDER_PROMPT("morning"), data: { which: "morning", date: TUE, connected: ["zepto"], since: {} } }]);
    // The dry run changed nothing.
    expect(k.rows("orders")).toEqual([]);
    expect(k.rows("item_events")).toEqual([]);

    // With no app connected and nothing to say, the morning is silent too.
    const none = await family({ connected: false });
    await run(none, "morning", MON_9AM);
    expect(none.wakes).toEqual([]);
  });

  describe("with no meal plan", () => {
    /** A known family with no first plan, Zepto connected, curd every day, and only today's dinner on the plan (a plan is not a first plan). */
    const noPlan = async () => {
      const k = await family({ curd: true });
      k.plan([{ date: MON, slot: "Dinner", dishes: [{ name: "methi thepla" }] }]);
      k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), grocery: { refill: true } } }, "t");
      return k;
    };
    it("no plan, the prep run sends nothing", async () => {
      const k = await noPlan();
      k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "Rajma" }] }]);
      await run(k, "prep", MON_7PM);
      expect(k.wakes).toEqual([]);
    });
    it("no plan, morning, something due: one wake, the cart only (no meals)", async () => {
      const k = await noPlan();
      await run(k, "morning", MON_9AM);
      expect(k.wakes).toHaveLength(1);
      const r = await k.op("get_reminder", { which: "morning", date: TUE });
      expect(Object.keys(r.facts)).toEqual(["cart", "open_questions"]);
      expect(r.facts.cart).toEqual([{ app: "Zepto", for_date: TUE, day: "Tuesday", items: [{ item: "curd", qty: 1, price_estimate: null }], total_estimate: null }]);
    });
    it("no plan, morning, nothing due and no cart: the message is empty", async () => {
      const none = await app({ now: () => MON_9AM });
      none.planner.week.households.save({ household: emptyHousehold(), setup: emptySetup() }, "t");
      await none.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
      await none.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
      const r = await none.op("get_reminder", { which: "morning", date: TUE });
      expect(r.empty).toBe(true);
      expect(r.facts).toEqual({});
    });
  });

  it("the routines' words are only what it is about: where it goes is Flock's", () => {
    for (const p of [REMINDER_PROMPT("morning"), REMINDER_PROMPT("prep"), WEEK_PROMPT, NEWS_PROMPT, FESTIVAL_PROMPT(MON)])
      expect(p).not.toMatch(/send_to|send this message|in every chat|--- between/i);
  });

  it("the morning run's dry run puts nothing on a cart", async () => {
    const k = await family({ dinner: true, curd: true });
    await run(k, "morning", MON_9AM);
    expect(k.wakes).toEqual([{ message: REMINDER_PROMPT("morning"), data: { which: "morning", date: TUE, connected: ["zepto"], since: {} } }]);
    expect(k.rows("orders")).toEqual([]);
    expect(k.rows("order_lines")).toEqual([]);
  });

  it("the message wake's message and data fit Flock's limits and name get_reminder", async () => {
    const k = await family({ curd: true });
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-10-20", order_ref: "Z1", items: [{ item: "atta", group: "monthly", pack: "10 kg" }] }] });
    await run(k, "morning", MON_9AM);
    expect(k.wakes).toHaveLength(1);
    const { message, data } = k.wakes[0];
    expect(flockRefusal(message, data)).toBeNull();
    expect(data).toEqual({ which: "morning", date: TUE, connected: ["zepto"], since: { zepto: "2026-10-20" } });
    // `since` is the woken agent's own reading. Another person's agent read its own account of the same app further: the
    // wake of this agent does not move, so none of its own orders are skipped.
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-22", order_ref: "M1", items: [{ item: "milk", group: "daily", pack: "500 ml" }] }] }, "meera-agent");
    await reminder({ ...k.ctx(DAILY_9AM), agentId: "meal-agent" }, "morning", MON_9AM);
    expect(k.wakes[1].data.since).toEqual({ zepto: "2026-10-20" });
    await reminder({ ...k.ctx(DAILY_9AM), agentId: "meera-agent" }, "morning", MON_9AM);
    expect(k.wakes[2].data.since).toEqual({ zepto: "2026-11-22" });
    // An agent that has read nothing yet has no `since`: it reads the last 3 months. A date kept before readers were told
    // apart is the woken agent's.
    await reminder({ ...k.ctx(DAILY_9AM), agentId: "new-agent" }, "morning", MON_9AM);
    expect(k.wakes[3].data.since).toEqual({});
    k.kit.sqlite.run(`UPDATE house SET history_synced = '{"zepto":"2026-11-01"}'`);
    await reminder({ ...k.ctx(DAILY_9AM), agentId: "new-agent" }, "morning", MON_9AM);
    expect(k.wakes[4].data.since).toEqual({ zepto: "2026-11-01" });
    // An agent holding two accounts of an app has a `since` per account it read, "<app>:<account>", beside the plain one.
    await k.op("import_order_history", { app: "zepto", account: "Zepto (Ankita)", orders: [{ date: "2026-11-05", order_ref: "A1", items: [{ item: "atta", group: "monthly", pack: "5 kg" }] }] }, "new-agent");
    await reminder({ ...k.ctx(DAILY_9AM), agentId: "new-agent" }, "morning", MON_9AM);
    expect(k.wakes[5].data.since).toEqual({ zepto: "2026-11-01", "zepto:Zepto (Ankita)": "2026-11-05" });
    expect(flockRefusal(k.wakes[5].message, k.wakes[5].data)).toBeNull();
    // The planner reads the shops' orders itself (shopReads.ts): the wake never tells the agent to read them.
    expect(message).toContain("Never read the shops' orders yourself");
    for (const s of ["import_order_history", "about 8 orders a call", "read_orders_first"]) expect(message, s).not.toContain(s);
    for (const s of ["get_reminder", "`date`", "`since`", "`empty`", "`facts`", "`facts_say`", "whether, what and how",
      "sync: true", "sync_cart", "`facts.ordered`", "record_order", "`free_delivery_short`"]) expect(message, s).toContain(s);
    expect(message).not.toContain("answer_running_low");
    // The steps in their order: history, the facts, copy its carts to the apps, the facts again, what to tell them, check out.
    // The carts are copied before anything is told, so the delivery gap it names is the app's cart as it now is.
    for (const p of [message, REMINDER_PROMPT("prep")]) {
      const at = (s: string, from = 0) => p.indexOf(s, from);
      const first = at("get_reminder"), again = at("get_reminder", first + 1);
      const steps = [at("Never read the shops"), first, at("sync_cart"), again, at("whether, what and how"), at("`facts.ordered`")];
      expect(steps.every((i) => i >= 0)).toBe(true);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
      expect(p).toContain("again with the same date");
      for (const old of ["`messages`", "word for word", "`text`"]) expect(p).not.toContain(old);
      expect(p).toContain("only a Zepto or Instamart cart");
      // What a reply means stands in the skill alone: the turn that reads the reply has the skill, not this prompt.
      for (const s of ["order_cart", "set_cart_line", "set_reminder_time", "replies"]) expect(p, s).not.toContain(s);
      for (const s of ["\"1 3 2 5 4\"", "by `n`", "in_stock", "15:00", "afternoon"]) expect(p, s).not.toContain(s);
      expect(p).not.toContain("\u2014");
      expect(p).not.toMatch(/about 20 orders/);
    }
    expect(REMINDER_PROMPT("morning")).toContain("The morning message about the next day's meals and cart is due.");
    expect(REMINDER_PROMPT("prep")).toContain("The evening message about the prep to do at home is due.");
  });

  it("a message whose wake did not go fails the run", async () => {
    const k = await family({ dinner: true });
    await expect(run(k, "morning", MON_9AM, () => ({ ok: false, reason: "agent busy" }))).rejects.toThrow("the agent was not woken: agent busy");
    expect(k.house().morning_time).toBe("09:00");
  });

  it("a wake near midnight: the agent's get_reminder builds the message the routine checked, by the date in the wake", async () => {
    const k = await family({ curd: true });
    await run(k, "morning", new Date(2026, 10, 23, 23, 59));
    expect(k.wakes[0].data.date).toBe(TUE);
    // The agent answers after midnight: with the wake's date it is still Monday's message, for Tuesday.
    k.clock(new Date(2026, 10, 24, 0, 10));
    const r = await k.op("get_reminder", { which: "morning", date: k.wakes[0].data.date });
    expect(r).toMatchObject({ which: "morning", date: TUE, added: [{ app: "zepto", item: "curd" }] });
    expect(k.rows("order_lines").map((l) => [l.item, l.for_date])).toEqual([["curd", TUE]]);
    // A retry is the same message: nothing added twice.
    expect((await k.op("get_reminder", { which: "morning", date: TUE })).added).toEqual([]);
    // Without a date it is the message of the agent's own clock: Tuesday's, for Wednesday.
    expect((await k.op("get_reminder", { which: "morning" })).date).toBe("2026-11-25");
    // A date that is not this message's, yesterday's or today's, is refused; so is the 15:00 message, gone.
    for (const date of ["2026-11-20", "2026-11-27", "24 Nov"]) expect((await k.op("get_reminder", { which: "morning", date })).code, date).toBe("APP_REFUSED");
    expect((await k.op("get_reminder", { which: "afternoon" })).code).toBe("APP_REFUSED");
    // A wake from before the two messages (which: "evening", held past the update) builds the morning message.
    expect((await k.op("get_reminder", { which: "evening", date: TUE })).which).toBe("morning");
  });
});

describe("an order's jobs, and the daily order clock", () => {
  const T0 = new Date(2026, 10, 23, 18, 5);   // Mon 23 Nov, 18:05
  const later = (min: number) => new Date(T0.getTime() + min * 60_000);
  /** Rice on the Zepto cart, ordered at T0. `run(handler, at)` runs the order's job as Flock would, at the app's clock. */
  const ordering = async (opts: { holdBusy?: () => () => void } = {}) => {
    let t = T0.getTime();
    const k = await app({ now: () => new Date(t), holdBusy: opts.holdBusy });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const id = (await k.op("order_cart", { app: "zepto" })).order_id as string;
    expect(id).toBeString();
    await k.orderJobs.settled();
    const order = () => k.rows("orders").find((o) => o.id === id);
    const handlers = orderJobHandlers(() => k.orderJobs);
    const run = async (handler: "unpaid" | "stuck", at: Date) => {
      t = at.getTime();
      // Flock hands a one-off job over once: it is no longer scheduled while it runs.
      k.jobs.scheduled.delete(`${handler}:${id}`);
      try { await handlers[handler]({}, { kind: "job", key: `${handler}:${id}` }); } finally { await k.orderJobs.settled(); }
    };
    return Object.assign(k, { id, order, run, clock: (d: Date) => { t = d.getTime(); } });
  };
  const placed = async (opts: { holdBusy?: () => () => void } = {}) => {
    const k = await ordering(opts);
    await k.op("record_order", { order_id: k.id, placed: true });
    await k.orderJobs.settled();
    expect(k.order().status).toBe("placed");
    return k;
  };
  const busy = () => { const b = { held: 0, max: 0, hold: () => { b.held++; b.max = Math.max(b.max, b.held); return () => { b.held--; }; } }; return b; };

  it("her yes arms stuck:<order> an hour on; placing it cancels that and arms unpaid:<order> 24 hours on", async () => {
    const k = await ordering();
    expect([...k.jobs.scheduled]).toEqual([[`stuck:${k.id}`, { handler: "stuck", at: later(60).toISOString() }]]);
    await k.op("record_order", { order_id: k.id, placed: true });
    await k.orderJobs.settled();
    expect([...k.jobs.scheduled]).toEqual([[`unpaid:${k.id}`, { handler: "unpaid", at: later(24 * 60).toISOString() }]]);
    // An edit to an open cart sets no job.
    const before = k.jobs.calls.length;
    await k.op("set_cart_line", { item: "eggs", qty: 2 });
    await k.op("set_cart_line", { item: "eggs", qty: 3 });
    await k.orderJobs.settled();
    expect(k.jobs.calls.slice(before).filter((c) => c.startsWith("schedule"))).toEqual([]);
  });

  it("a write of an order outside the app's routes (the data API, an undo) is followed too, from the kit's change stream", async () => {
    const k = await placed();
    k.kit.sqlite.run(`UPDATE orders SET status = 'paid' WHERE id = '${k.id}'`);
    k.kit.ctx.events.emit({ table: "orders", op: "update", id: k.id, by: "owner", at: new Date().toISOString() });
    await k.orderJobs.settled();
    expect(k.jobs.scheduled.size).toBe(0);
  });

  it("a job change that did not go is tried again on the order's next change; the app is held busy while changes are sent", async () => {
    const b = busy();
    const k = await ordering({ holdBusy: b.hold });
    const schedule = k.jobs.schedule;
    k.jobs.schedule = async () => ({ ok: false, reason: "too many jobs" }) as any;
    await k.op("record_order", { order_id: k.id, placed: true });
    await k.orderJobs.settled();
    expect(k.jobs.scheduled.has(`unpaid:${k.id}`)).toBe(false);
    k.jobs.schedule = schedule;
    // The same state again (a total recorded): still followed, as the last change did not go.
    await k.op("record_order", { order_id: k.id, total: 120 });
    await k.orderJobs.settled();
    expect(k.jobs.scheduled.get(`unpaid:${k.id}`)).toEqual({ handler: "unpaid", at: later(24 * 60).toISOString() });
    expect(b.max).toBeGreaterThan(0);
    expect(b.held).toBe(0);
  });

  it("unpaid:<order> marks an order unpaid for 24 hours not paid and puts its lines back on the cart: no wake; the job is then gone", async () => {
    const k = await placed();
    const mine = k.rows("order_lines").map((l) => [l.item, l.qty]);
    await k.run("unpaid", later(24 * 60));
    expect(k.order().status).toBe("not_paid");
    // Nothing was bought, its lines are back on the open cart (owner, 14 Dec evening), and the family is told nothing.
    expect(k.rows("item_events").filter((e) => e.kind !== "out")).toEqual([]);
    const open = k.rows("orders").filter((o) => o.status === "open");
    expect(open).toHaveLength(1);
    expect(k.rows("order_lines").filter((l) => l.order_id === open[0].id).map((l) => [l.item, l.qty])).toEqual(mine);
    expect(k.wakes).toEqual([]);
    expect(k.jobs.scheduled.has(`unpaid:${k.id}`)).toBe(false);
    // Run again (Flock may deliver a job twice): nothing more.
    await k.run("unpaid", later(48 * 60));
    expect(k.order().status).toBe("not_paid");
    expect(k.rows("order_lines").filter((l) => l.order_id === open[0].id)).toHaveLength(mine.length);
    // Paid late: the purchase is recorded then, and its lines come off the cart again.
    await k.op("record_order", { order_id: k.id, paid: true });
    expect(k.rows("item_events").filter((e) => e.kind !== "out").map((e) => e.kind)).toEqual(["purchase"]);
    expect(k.rows("order_lines").filter((l) => l.order_id === open[0].id)).toEqual([]);
  });

  it("a run before its time closes nothing and arms the job again for its time", async () => {
    const k = await placed();
    await k.run("unpaid", later(24 * 60 - 5));
    expect(k.order().status).toBe("placed");
    expect(k.jobs.scheduled.get(`unpaid:${k.id}`)).toEqual({ handler: "unpaid", at: later(24 * 60).toISOString() });
  });

  it("a first order arms its job: the waiting order clock is started by the app and counts as on", async () => {
    const k = await app({ now: () => T0 });
    await k.orderJobs.switched(["weekly-plan"]);
    expect(k.orderClock).toEqual({ state: "waiting", starts: 0 });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const id = (await k.op("order_cart", { app: "zepto" })).order_id as string;
    await k.orderJobs.settled();
    expect(k.orderClock.state).toBe("on");
    expect(k.jobs.scheduled.get(`stuck:${id}`)).toEqual({ handler: "stuck", at: later(60).toISOString() });
  });

  it("an upgrade with orders keeps their jobs armed, whether initialize lists the order clock or it still waits", async () => {
    for (const listed of [true, false]) {
      const k = await app();
      k.kit.sqlite.run("INSERT INTO orders (id, app, status, placed_at, created_at, updated_at) VALUES ('p1', 'zepto', 'placed', '2026-11-20T10:00:00.000Z', '2026-11-20', '2026-11-20')");
      if (listed) k.orderClock.state = "on";
      await k.orderJobs.switched(listed ? ["order-clock", "weekly-plan"] : ["weekly-plan"]);
      expect(k.jobs.scheduled.get("unpaid:p1"), String(listed)).toEqual({ handler: "unpaid", at: "2026-11-21T10:00:00.000Z" });
    }
  });

  it("a restart with no initialize keeps the order clock on as Flock last said it: no start asked, the jobs still run", async () => {
    const k = await placed();
    k.orderClock.state = "on";
    await k.orderJobs.switched(["order-clock", "weekly-plan"]);
    const starts = k.orderClock.starts;
    const again = mountOrderJobs(k.kit.db, k.kit.emitChange, { jobs: () => k.jobs, now: () => later(24 * 60), log: () => {}, store: k.clockStore,
      start: async () => { k.orderClock.starts++; return { ok: true, data: { started: 0, already: 1 } }; } });
    await again.handlers.unpaid({ kind: "job", key: `unpaid:${k.id}` });
    expect(k.orderClock.starts).toBe(starts);
    expect(k.order().status).toBe("not_paid");
  });

  it("with nothing said yet (an upgrade, no initialize), a start that finds the clock already decided counts as on", async () => {
    const k = await placed();
    k.clockStore.set(null);
    k.orderClock.state = "on";
    const again = mountOrderJobs(k.kit.db, k.kit.emitChange, { jobs: () => k.jobs, now: () => later(24 * 60), log: () => {}, store: k.clockStore,
      start: async () => ({ ok: true, data: { started: 0, already: 1 } }) });
    await again.handlers.unpaid({ kind: "job", key: `unpaid:${k.id}` });
    expect(k.order().status).toBe("not_paid");
  });

  it("the owner's off (left out of initialize once started) still cancels", async () => {
    const k = await placed();
    k.orderClock.state = "off";
    await k.orderJobs.switched(["weekly-plan"]);
    expect(k.jobs.scheduled.size).toBe(0);
    await k.run("unpaid", later(24 * 60));
    expect(k.order().status).toBe("placed");
  });

  it("the owner turns the order clock off: its jobs are cancelled and do nothing; on again (initialize or a run) they are armed again", async () => {
    const k = await placed();
    await k.orderJobs.switched(["weekly-plan", "evening-reminder"]);
    expect(k.jobs.scheduled.size).toBe(0);
    // A job delivered anyway (sent before the cancel) rolls nothing back.
    await k.run("unpaid", later(24 * 60));
    expect(k.order().status).toBe("placed");
    // No list from Flock leaves the switch as it was.
    await k.orderJobs.switched(undefined);
    expect(k.jobs.scheduled.size).toBe(0);
    await k.orderJobs.switched(["order-clock"]);
    expect(k.jobs.scheduled.get(`unpaid:${k.id}`)).toEqual({ handler: "unpaid", at: later(24 * 60).toISOString() });
    await k.orderJobs.switched([]);
    expect(k.jobs.scheduled.size).toBe(0);
    await routines["order-clock"](k.ctx());
    expect(k.jobs.scheduled.get(`unpaid:${k.id}`)?.handler).toBe("unpaid");
    await k.run("unpaid", later(24 * 60));
    expect(k.order().status).toBe("not_paid");
  });

  it("an order the agent recorded not paid, or cancelled once placed, has its job cancelled", async () => {
    const k = await placed();
    await k.op("record_order", { order_id: k.id, paid: false });
    await k.orderJobs.settled();
    expect(k.order().status).toBe("not_paid");
    expect(k.jobs.scheduled.size).toBe(0);
    await k.run("unpaid", later(48 * 60));
    expect(k.order().status).toBe("not_paid");

    const c = await placed();
    await c.op("cancel_order", { order_id: c.id });
    await c.orderJobs.settled();
    expect(c.jobs.scheduled.size).toBe(0);
    await c.run("unpaid", later(48 * 60));
    expect(c.order().status).toBe("not_paid");
  });

  it("a paid order has its job cancelled and is left alone", async () => {
    const k = await placed();
    await k.op("record_order", { order_id: k.id, paid: true });
    await k.orderJobs.settled();
    expect(k.jobs.calls.slice(-2)).toEqual([`cancel unpaid:${k.id}`, `cancel stuck:${k.id}`]);
    expect(k.jobs.scheduled.size).toBe(0);
    await k.run("unpaid", later(48 * 60));
    expect(k.order().status).toBe("paid");
  });

  it("stuck:<order>: an order stuck ordering for an hour goes back to the open cart without a wake; its job is then gone", async () => {
    const k = await ordering();
    // Eggs added while rice was being ordered went on a new open cart.
    k.clock(later(10));
    await k.op("set_cart_line", { item: "eggs", qty: 2 });
    expect(k.rows("orders").map((o) => o.status).sort()).toEqual(["open", "ordering"]);
    await k.run("stuck", later(59));
    expect(k.order().status).toBe("ordering");
    expect(k.jobs.scheduled.get(`stuck:${k.id}`)).toEqual({ handler: "stuck", at: later(60).toISOString() });

    await k.run("stuck", later(60));
    expect(k.wakes).toEqual([]);
    // One open cart again, the one that was being ordered, with both lines and why it is back.
    expect(k.rows("orders").map((o) => [o.id, o.status])).toEqual([[k.id, "open"]]);
    expect(k.order()).toMatchObject({ note: "couldn't order yet", ordering_at: null });
    expect(k.rows("order_lines").map((l) => [l.item, l.qty, l.order_id])).toEqual([["rice", 1, k.id], ["eggs", 2, k.id]]);
    // Nothing was bought (only her hand adds: "it ran out"), and no job is left.
    expect(k.rows("item_events").filter((e) => e.kind !== "out")).toEqual([]);
    expect(k.jobs.scheduled.size).toBe(0);
  });

  it("at boot, and in the daily order clock, every placed or ordering order is armed again (one from before the jobs)", async () => {
    const k = await app();
    k.kit.sqlite.run("INSERT INTO orders (id, app, status, placed_at, created_at, updated_at) VALUES ('p1', 'zepto', 'placed', '2026-11-20T10:00:00.000Z', '2026-11-20', '2026-11-20')");
    k.kit.sqlite.run("INSERT INTO orders (id, app, status, ordering_at, created_at, updated_at) VALUES ('o1', 'blinkit', 'ordering', '2026-11-21T10:00:00.000Z', '2026-11-21', '2026-11-21')");
    k.kit.sqlite.run("INSERT INTO orders (id, app, status, created_at, updated_at) VALUES ('c1', 'zepto', 'paid', '2026-11-19', '2026-11-19')");
    k.kit.sqlite.run("INSERT INTO orders (id, app, status, unpaid_notice, placed_at, created_at, updated_at) VALUES ('n1', 'zepto', 'not_paid', 'pending', '2026-11-18T10:00:00.000Z', '2026-11-18', '2026-11-18')");
    const want = { "unpaid:p1": { handler: "unpaid", at: "2026-11-21T10:00:00.000Z" }, "stuck:o1": { handler: "stuck", at: "2026-11-21T11:00:00.000Z" } };
    await k.orderJobs.armAll();
    expect(Object.fromEntries(k.jobs.scheduled)).toEqual(want);
    // The daily run arms the same: an order already not paid has nothing left to do.
    await routines["order-clock"](k.ctx());
    expect(Object.keys(Object.fromEntries(k.jobs.scheduled)).sort()).toEqual(["stuck:o1", "unpaid:p1"]);
  });
});
