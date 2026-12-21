// The morning message's two once-only lines: its time (asked once) and the grocery connect offer (once, for a home that never
// connected an app). Today is Monday 23 Nov 2026, 9:00; the plan has Tuesday's meals so the morning message is not empty.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { GROCERY_ASK } from "./core/grocery";
import { addDays, todayStr } from "./dates";
import { emptyHousehold, emptySetup } from "./core/householdStore";

const MON = "2026-11-23", TUE = "2026-11-24";
const TIME_LINE = (t: string) => `I send this every day at ${t}. Want a different time? Just tell me the time.`;
const CONNECT_LINE = "Want me to connect your grocery app? Then I can tell you every morning what is running low.";

const start = async (o: { connected?: boolean; plan?: boolean; platform?: unknown } = {}) => {
  let t = new Date(2026, 10, 23, 9).getTime();
  const k = await boot({ now: () => new Date(t), platform: o.platform });
  if (o.connected) await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
  if (o.plan !== false) k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "dal" }] }]);
  const day = (n: number) => { t = new Date(2026, 10, n, 9).getTime(); };
  const morning = () => k.op("get_reminder", { which: "morning", date: addDays(todayStr(new Date(t)), 1) });
  return Object.assign(k, { day, morning });
};
const last = (r: any): string => r.messages[r.messages.length - 1];

describe("the reminder time, asked once", () => {
  it("time asked once", async () => {
    const k = await start({ connected: true });
    const first = await k.morning();
    expect(last(first).endsWith(`\n\n${TIME_LINE("9 am")}`)).toBe(true);
    k.day(24);
    k.plan([{ date: "2026-11-25", slot: "Lunch", dishes: [{ name: "dal" }] }]);
    const second = await k.morning();
    expect(second.empty).toBe(false);
    expect(second.messages.join("\n")).not.toContain("Want a different time");
  });
  it("the same reminder built again (the agent's second call) says the same line", async () => {
    const k = await start({ connected: true });
    const a = await k.morning(), b = await k.morning();
    expect(b.messages).toEqual(a.messages);
  });
  it("names the time the morning routine really runs at, half hours as 7:30 am", async () => {
    const k = await start({ connected: true });
    k.kit.sqlite.run("UPDATE house SET morning_time = '07:30'");
    expect(last(await k.morning())).toContain(TIME_LINE("7:30 am"));
  });
  it("an empty reminder says nothing and does not use the ask up", async () => {
    const k = await start({ plan: false });
    const r = await k.morning();
    expect(r.empty).toBe(true);
    expect(r.messages.join("")).not.toContain("different time");
    expect(k.rows("house").every((h) => h.time_asked_at == null)).toBe(true);
  });
  it("looking at the message with no date does not say it or use it up", async () => {
    const k = await start({ connected: true });
    expect((await k.op("get_reminder", { which: "morning" })).messages.join("\n")).not.toContain("Want a different time");
    expect(last(await k.morning())).toContain(TIME_LINE("9 am"));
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
    expect(r).toEqual({ ok: true, said: "Done. I'll send it at 8 pm from now on." });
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

describe("the connect line for homes with no grocery app", () => {
  const setDone = (k: Awaited<ReturnType<typeof start>>) =>
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "2026-11-01T00:00:00.000Z" } }, "t");
  it("existing home asked to connect once", async () => {
    const k = await start();
    setDone(k);
    const first = await k.morning();
    expect(last(first).endsWith(CONNECT_LINE)).toBe(true);
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt).toBeTruthy();
    const again = await k.morning();   // the agent's second call of the same reminder
    expect(last(again).endsWith(CONNECT_LINE)).toBe(true);
    k.day(24);
    k.plan([{ date: "2026-11-25", slot: "Lunch", dishes: [{ name: "dal" }] }]);
    expect((await k.morning()).messages.join("\n")).not.toContain("connect your grocery app");
  });
  it("an existing home's first reminder carries both lines, time first, and a repeat says the same", async () => {
    const k = await start();
    setDone(k);
    const first = await k.morning();
    const lastMsg = last(first);
    expect(lastMsg.endsWith(`\n\n${TIME_LINE("9 am")}\n\n${CONNECT_LINE}`)).toBe(true);
    expect(first.messages.slice(0, -1).join("\n")).not.toContain("different time");
    expect((await k.morning()).messages).toEqual(first.messages);
  });
  it("not asked when connected", async () => {
    const k = await start({ connected: true });
    setDone(k);
    expect((await k.morning()).messages.join("\n")).not.toContain("connect your grocery app");
    expect(k.planner.week.households.load().setup.grocery?.reofferedAt ?? null).toBeNull();
  });
  it("not asked when the first-plan re-offer already went", async () => {
    const k = await start();
    k.planner.week.households.save({ household: emptyHousehold(), setup: { ...emptySetup(), doneAt: "x", grocery: { reofferedAt: "2026-11-20T00:00:00.000Z" } } }, "t");
    expect((await k.morning()).messages.join("\n")).not.toContain("connect your grocery app");
  });
  it("not asked while the first offer is still to come", async () => {
    const k = await start();
    k.planner.week.households.save({ household: emptyHousehold(), setup: emptySetup() }, "t");
    expect((await k.morning()).messages.join("\n")).not.toContain("connect your grocery app");
  });
  it("the line is the planner's own words, not the grocery question's", () => { expect(CONNECT_LINE).not.toBe(GROCERY_ASK); });
});
