// The morning message's two once-only questions: its time (asked once) and the grocery connect offer (once, for a home that never
// connected an app). Today is Monday 23 Nov 2026, 9:00; the plan has Tuesday's meals so the morning message is not empty.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { addDays, todayStr } from "./dates";
import { CONNECT_QUESTION, timeQuestion } from "./reminderAsks";
import { emptyHousehold, emptySetup } from "./core/householdStore";

const MON = "2026-11-23", TUE = "2026-11-24";

const start = async (o: { connected?: boolean; plan?: boolean; platform?: unknown } = {}) => {
  let t = new Date(2026, 10, 23, 9).getTime();
  const k = await boot({ now: () => new Date(t), platform: o.platform });
  if (o.connected) await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
  if (o.plan !== false) k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "dal" }] }]);
  const day = (n: number) => { t = new Date(2026, 10, n, 9).getTime(); };
  const morning = () => k.op("get_reminder", { which: "morning", date: addDays(todayStr(new Date(t)), 1) });
  return Object.assign(k, { day, morning });
};
const questions = (r: any): any[] => r.facts.open_questions ?? [];
const asked = (r: any): string[] => questions(r).map((q) => q.id);

describe("the reminder time, asked once", () => {
  it("in the message until it was asked, then never", async () => {
    const k = await start({ connected: true });
    const first = await k.morning();
    expect(questions(first)).toEqual([timeQuestion("09:00")]);
    expect(questions(first)[0].why).toContain("9 am");
    expect(questions(first)[0].then).toContain("set_reminder_time");
    k.day(24);
    k.plan([{ date: "2026-11-25", slot: "Lunch", dishes: [{ name: "dal" }] }]);
    expect(asked(await k.morning())).toEqual(["message_time"]);
    await k.op("question_asked", { id: "message_time" });
    const second = await k.morning();
    expect(second.empty).toBe(false);
    expect(asked(second)).toEqual([]);
  });
  it("asks what time, never something a yes could answer", () => {
    expect(timeQuestion("09:00").find_out).toMatch(/^what time/);
    expect(timeQuestion("09:00").then).toContain("a yes or an ok answers nothing here");
  });
  it("the same reminder built again (the agent's second call) has the same question", async () => {
    const k = await start({ connected: true });
    const a = await k.morning(), b = await k.morning();
    expect(b.facts).toEqual(a.facts);
  });
  it("names the time the morning routine really runs at, half hours as 7:30 am", async () => {
    const k = await start({ connected: true });
    k.kit.sqlite.run("UPDATE house SET morning_time = '07:30'");
    expect(questions(await k.morning())[0].why).toContain("7:30 am");
  });
  it("an empty reminder says nothing and does not use the ask up", async () => {
    const k = await start({ plan: false });
    const r = await k.morning();
    expect(r.empty).toBe(true);
    expect(r.facts).toEqual({});
    expect(k.rows("house").every((h) => h.time_asked_at == null)).toBe(true);
  });
  it("looking at the message with no date does not say it or use it up", async () => {
    const k = await start({ connected: true });
    expect(asked(await k.op("get_reminder", { which: "morning" }))).toEqual([]);
    expect(asked(await k.morning())).toEqual(["message_time"]);
  });
  it("a dry run keeps nothing", async () => {
    const k = await start({ connected: true });
    const { buildReminder } = await import("./reminder");
    buildReminder(k.kit.db, k.planner.week, "morning", new Date(2026, 10, 23, 9), { dryRun: true, date: TUE });
    expect(k.rows("house").every((h) => h.time_asked_at == null)).toBe(true);
  });
});

describe("set_reminder_time", () => {
  it("set_reminder_time calls setDailyTime", async () => {
    const calls: unknown[][] = [];
    const platform = { routines: { setDailyTime: async (...a: unknown[]) => { calls.push(a); return { ok: true }; } } };
    const k = await start({ connected: true, platform });
    const r = await k.op("set_reminder_time", { time: "20:00" });
    expect(calls).toEqual([["evening-reminder", "20:00"]]);
    expect(r).toEqual({ ok: true, which: "morning", time: "20:00" });
    expect(k.rows("house")[0].morning_time).toBe("20:00");
  });
  it("an older Flock (404) or no routines at all answers ok:false", async () => {
    const old = await start({ connected: true, platform: { routines: { setDailyTime: async () => ({ ok: false, status: 404 }) } } });
    expect((await old.op("set_reminder_time", { time: "20:00" })).ok).toBe(false);
    const none = await start({ connected: true, platform: {} });
    expect((await none.op("set_reminder_time", { time: "20:00" })).ok).toBe(false);
  });
  it("a time that is not HH:MM is refused", async () => {
    const k = await start({ connected: true, platform: { routines: { setDailyTime: async () => ({ ok: true }) } } });
    expect((await k.op("set_reminder_time", { time: "8pm" })).status).toBe(400);
  });
});

describe("the connect question for homes with no grocery app", () => {
  const setDone = (k: Awaited<ReturnType<typeof start>>) =>
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "2026-11-01T00:00:00.000Z" } }, "t");
  it("existing home asked to connect, until it was asked", async () => {
    const k = await start();
    setDone(k);
    expect(questions(await k.morning())).toEqual([CONNECT_QUESTION]);
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt).toBeFalsy();
    k.day(24);
    k.plan([{ date: "2026-11-25", slot: "Lunch", dishes: [{ name: "dal" }] }]);
    expect(questions(await k.morning())).toEqual([CONNECT_QUESTION]);
    await k.op("question_asked", { id: "connect_app" });
    expect(asked(await k.morning())).not.toContain("connect_app");
  });
  it("one question a message, the most useful first: to connect, then, once that was asked, the time", async () => {
    const k = await start();
    setDone(k);
    const first = await k.morning();
    expect(asked(first)).toEqual(["connect_app"]);
    expect((await k.morning()).facts).toEqual(first.facts);
    await k.op("question_asked", { id: "connect_app" });
    expect(asked(await k.morning())).toEqual(["message_time"]);
  });
  it("not asked when connected", async () => {
    const k = await start({ connected: true });
    setDone(k);
    expect(asked(await k.morning())).not.toContain("connect_app");
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt ?? null).toBeNull();
  });
  it("not asked when the first-plan re-offer already went", async () => {
    const k = await start();
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "x", grocery: { reofferedAt: "2026-11-20T00:00:00.000Z" } } }, "t");
    expect(asked(await k.morning())).not.toContain("connect_app");
  });
  it("not asked while the first offer is still to come", async () => {
    const k = await start();
    k.planner.week.households.save({ household: emptyHousehold(), setup: emptySetup() }, "t");
    expect(asked(await k.morning())).not.toContain("connect_app");
  });
});
