// The two daily messages (owner, 18 Dec): at 9 am tomorrow's meals and tomorrow's cart (any time of day), at 7 pm only tonight's
// prep, and only on a day with prep to do (17:00 to 22:00); both at one time are one message. The 15:00 message is gone. An
// installed home is moved over by the 5.6.1.1 data upgrade (upgrades.ts twoDailyMessages) with Flock's own routine sync. Today
// is Monday 23 Nov 2026; tomorrow's lunch is rajma (soaked tonight). DAILY_PRINT=1 prints the messages.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { routines } from "./routines";
import { routineEnv } from "./routines/ctx";
import { emptyHousehold, emptySetup } from "./core/householdStore";
import { getHouse } from "./family";
import { runUpgrades } from "./upgrades";
import { MOVED_LINE, PREP_WINDOW_SAID } from "./reminderAsks";

const MON = "2026-11-23", TUE = "2026-11-24", WED = "2026-11-25";
const cron = (hhmm: string) => ({ type: "schedule", cron: `${Number(hhmm.slice(3))} ${Number(hhmm.slice(0, 2))} * * *` });
const at = (day: number, hhmm: string) => new Date(2026, 10, day, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3)));
const TIME_LINE = (t: string) => `I send this every day at ${t}. Want a different time? Just tell me the time.`;
const PREP = "Tonight: soak the rajma for tomorrow's lunch.";
const print = (label: string, messages: string[]) => { if (process.env.DAILY_PRINT) console.log(`\n=== ${label} ===\n${messages.join("\n---\n")}`); };

/** A known family (first plan answered) with tomorrow's meals planned, curd every day, refill reminders on, and Zepto
 *  connected unless `connected: false`. `setTimes` records every platform.routines.setDailyTime call. */
async function home(o: { connected?: boolean; now?: Date } = {}) {
  let t = (o.now ?? at(23, "09:00")).getTime();
  const calls: [string, string][] = [];
  const platform = {
    routines: { setDailyTime: async (id: string, time: string) => { calls.push([id, time]); return { ok: true }; } },
    household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Asha" }] } } }) },
  };
  const k = await boot({ now: () => new Date(t), platform });
  const h = emptyHousehold();
  k.planner.week.households.save({ household: { ...h, tree: [h.tree[0], { id: "asha", kind: "person", name: "Asha", parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] } as never] },
    setup: { ...emptySetup(), firstPlan: { from: MON, to: "2026-11-29" }, settledAt: "2026-11-22T09:00:00Z", doneAt: "2026-11-22T09:00:00Z" } }, "app");
  if (o.connected !== false) {
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_refill_reminders", { on: true });
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1 });
  }
  k.plan([{ date: TUE, slot: "Breakfast", dishes: [{ name: "Poha" }] }, { date: TUE, slot: "Lunch", dishes: [{ name: "Rajma" }, { name: "Steamed rice" }] },
    { date: TUE, slot: "Dinner", dishes: [{ name: "Methi thepla" }] }]);
  routineEnv.week = k.planner.week;
  routineEnv.cycle = { topUp: async () => ({ ok: true, filled: [] }) } as never;
  const wakes: { message: string; data: any }[] = [];
  const ctx = (hhmm: string) => ({ kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: cron(hhmm) }, platform,
    wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } });
  const runMorning = (hhmm = "09:00", day = 23) => { t = at(day, hhmm).getTime(); return routines["evening-reminder"](ctx(hhmm), at(day, hhmm)); };
  const runPrep = (hhmm = "19:00", day = 23) => { t = at(day, hhmm).getTime(); return routines["evening-prep"](ctx(hhmm), at(day, hhmm)); };
  const get = (which: "morning" | "prep", date = TUE): Promise<any> => k.op("get_reminder", { which, date });
  const house = () => getHouse(k.kit.db);
  return Object.assign(k, { calls, wakes, runMorning, runPrep, get, house, clock: (d: Date) => { t = d.getTime(); } });
}

describe("two daily messages, no 15:00 one", () => {
  it("the app has the morning message (the old evening reminder's id) and the prep message; no afternoon routine", () => {
    expect(Object.keys(routines).sort()).toEqual(["evening-prep", "evening-reminder", "order-clock", "weekly-plan"]);
  });

  it("the morning message with a grocery app: tomorrow's plan, then tomorrow's cart; no prep sentence while the times differ", async () => {
    const k = await home();
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    await k.runMorning();
    expect(k.wakes.map((w) => w.data.which)).toEqual(["morning"]);
    const r = await k.get("morning");
    print("morning, grocery app connected", r.messages);
    expect(r.messages).toEqual([
      "Tomorrow's meal plan:\nBreakfast: Poha\nLunch: Rajma, Steamed rice\nDinner: Methi thepla",
      "Tomorrow's cart on Zepto: curd. Remove any, or say order.",
    ]);
    expect(r.messages.join("\n")).not.toContain("Tonight:");
    expect(r.prep).toEqual([]);
    // The cart is built in the morning, for tomorrow.
    expect(k.rows("order_lines").map((l) => [l.item, l.for_date])).toEqual([["curd", TUE]]);
  });

  it("order without asking orders with the morning message", async () => {
    const k = await home();
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    const r = await k.get("morning");
    expect(r.ordered.map((o: any) => o.app)).toEqual(["zepto"]);
    expect(r.messages.at(-1)).toBe("I've ordered curd on Zepto.");
    // The prep message never orders.
    k.clock(at(23, "19:00"));
    expect((await k.get("prep")).ordered).toEqual([]);
  });

  it("the 7 pm message is only the prep sentence and the line under it", async () => {
    const k = await home();
    k.plan([{ date: TUE, slot: "Breakfast", dishes: [{ name: "Idli" }] }]);
    await k.runPrep();
    expect(k.wakes.map((w) => w.data.which)).toEqual(["prep"]);
    const r = await k.get("prep");
    print("7 pm prep", r.messages);
    expect(r.messages).toEqual(["Tonight: soak the rajma for tomorrow's lunch and set the idli batter to ferment for tomorrow's breakfast.\nIf you buy batter ready, tell me and I'll add it to the cart instead."]);
    // No cart work in the evening.
    expect(r).toMatchObject({ cart_items: [], tomorrow: [], added: [], ordered: [] });
    expect(k.rows("order_lines")).toEqual([]);
  });

  it("on a day with no prep nothing is sent at 7 pm: no wake, and get_reminder is empty", async () => {
    const k = await home();
    k.plan([{ date: TUE, slot: "Lunch", dishes: [{ name: "Bhindi sabzi" }, { name: "Phulka" }] }]);
    await k.runPrep();
    expect(k.wakes).toEqual([]);
    expect(await k.get("prep")).toMatchObject({ empty: true, messages: [] });
  });

  it("set to the same time, they are one message: plan, prep, then cart; the prep run says nothing; apart again, two again", async () => {
    const k = await home();
    k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
    expect(await k.op("set_reminder_time", { time: "20:00" })).toEqual({ ok: true, said: "Done. I'll send it at 8 pm from now on." });
    expect(await k.op("set_reminder_time", { time: "20:00", which: "prep" })).toEqual({ ok: true, said: "Done. I'll send it at 8 pm from now on." });
    await k.runPrep("20:00");
    await k.runMorning("20:00");
    expect(k.wakes.map((w) => w.data.which)).toEqual(["morning"]);
    const r = await k.get("morning");
    print("same time, one message", r.messages);
    expect(r.messages).toEqual([
      `Tomorrow's meal plan:\nBreakfast: Poha\nLunch: Rajma, Steamed rice\nDinner: Methi thepla\n\n${PREP}`,
      "Tomorrow's cart on Zepto: curd. Remove any, or say order.",
    ]);
    expect((await k.get("prep")).empty).toBe(true);
    // The morning message moved back: two messages again, nothing to undo.
    await k.op("set_reminder_time", { time: "09:00" });
    expect((await k.get("prep")).messages).toEqual([PREP]);
    expect((await k.get("morning")).messages.join("\n")).not.toContain("Tonight:");
  });
});

describe("moving them", () => {
  it("a bare time moves the morning message (any time of day); which: prep moves the prep message", async () => {
    const k = await home();
    expect((await k.op("set_reminder_time", { time: "06:30" })).ok).toBe(true);
    expect((await k.op("set_reminder_time", { time: "21:00", which: "prep" })).ok).toBe(true);
    expect((await k.op("set_reminder_time", { time: "13:00", which: "morning" })).ok).toBe(true);
    expect(k.calls).toEqual([["evening-reminder", "06:30"], ["evening-prep", "21:00"], ["evening-reminder", "13:00"]]);
    expect([k.house().morning_time, k.house().prep_time]).toEqual(["13:00", "21:00"]);
    expect((await k.op("set_reminder_time", { time: "13:00", which: "afternoon" })).status).toBe(400);
  });

  it("the prep message stays in the evening: 17:00 and 22:00 are fine, anything outside is refused in a plain sentence", async () => {
    const k = await home();
    for (const time of ["16:59", "22:01", "09:00", "00:00"]) {
      expect(await k.op("set_reminder_time", { time, which: "prep" }), time).toEqual({ ok: false, said: PREP_WINDOW_SAID });
    }
    expect(k.calls).toEqual([]);
    expect(PREP_WINDOW_SAID).toBe("I can send the prep reminder only in the evening, between 5 pm and 10 pm. Tell me a time in that range.");
    for (const time of ["17:00", "22:00"]) expect((await k.op("set_reminder_time", { time, which: "prep" })).ok, time).toBe(true);
    expect(k.calls).toEqual([["evening-prep", "17:00"], ["evening-prep", "22:00"]]);
  });

  it("the first morning message says its time once: 9 am, or the time it was moved to", async () => {
    const k = await home();
    await k.runMorning();
    const first = await k.get("morning");
    expect(first.messages.at(-1).endsWith(`\n\n${TIME_LINE("9 am")}`)).toBe(true);
    expect((await k.get("morning")).messages).toEqual(first.messages);
    k.clock(at(24, "09:00"));
    k.plan([{ date: WED, slot: "Lunch", dishes: [{ name: "Dal" }] }]);
    expect((await k.get("morning", WED)).messages.join("\n")).not.toContain("Want a different time");
    // Never on the prep message.
    expect((await k.get("prep", WED)).messages.join("\n")).not.toContain("Want a different time");
    const moved = await home();
    await moved.op("set_reminder_time", { time: "07:45" });
    expect((await moved.get("morning")).messages.at(-1)).toContain(TIME_LINE("7:45 am"));
  });
});

describe("an installed home moves over (data upgrade 5.6.1.1)", () => {
  /** A home from 5.6.1-beta.6: its 19:00 reminder last ran at `evening` (null: it never ran). */
  const old = async (evening: string | null, now = at(23, "08:00")) => {
    const k = await home({ now });
    k.kit.sqlite.run(`UPDATE house SET data_version = '5.6.1', evening_time = ${evening ? `'${evening}'` : "NULL"}, afternoon_time = ${evening ? "'15:00'" : "NULL"}, time_asked_at = '2026-11-20:evening'`);
    const logged = runUpgrades(k.kit.db, () => {}, now, () => {});
    // Merged into 5.7: the 5.7 steps follow it (5.7.12 waits behind the model steps), the move itself once.
    expect(logged[0]).toContain("the two daily messages");
    expect(logged.filter((l) => l.includes("the two daily messages"))).toHaveLength(1);
    return k;
  };
  const times = (k: Awaited<ReturnType<typeof home>>) => { const h = k.house(); return [h.morning_time, h.prep_time, h.prep_time_wanted, h.moved_note]; };

  it("a default home: the plan message goes to 9 am, the prep stays at 7 pm, and the first morning message says the change once", async () => {
    const k = await old("19:00");
    expect(times(k)).toEqual(["09:00", "19:00", null, "due"]);
    await k.runMorning("09:00");
    const first = await k.get("morning");
    print("first morning message after the upgrade", first.messages);
    expect(first.messages[0].startsWith(`${MOVED_LINE}\n\nTomorrow's meal plan:`)).toBe(true);
    expect(first.messages.join("\n").split(MOVED_LINE)).toHaveLength(2);
    // The agent's second call of the same message says the same; the next morning does not.
    expect((await k.get("morning")).messages).toEqual(first.messages);
    k.clock(at(24, "09:00"));
    k.plan([{ date: WED, slot: "Lunch", dishes: [{ name: "Dal" }] }]);
    expect((await k.get("morning", WED)).messages.join("\n")).not.toContain(MOVED_LINE);
    // Its prep goes alone at 7 pm, without the line.
    k.clock(at(23, "19:00"));
    expect((await k.get("prep")).messages).toEqual([PREP]);
    // No setDailyTime: Flock moves the 19:00 row to the new declared 9:00 itself.
    await k.runPrep("19:00");
    expect(k.calls).toEqual([]);
  });

  it("a home that had moved its reminder outside the evening keeps that time for the plan message; the prep goes at 7 pm", async () => {
    const k = await old("08:30");
    expect(times(k)).toEqual(["08:30", "19:00", null, "due"]);
    const r = await k.get("morning");
    expect(r.messages[0].startsWith(MOVED_LINE)).toBe(true);
    // Its time was asked about once already, on the old evening reminder: not again.
    expect(r.messages.join("\n")).not.toContain("Want a different time");
    // A chosen time in the afternoon is not "the morning": the line would be untrue, so it is not said.
    const noon = await old("13:00");
    expect(times(noon)).toEqual(["13:00", "19:00", null, null]);
  });

  it("a home that had moved its reminder inside the evening: both at that time, one message; the prep routine moves itself on its first run", async () => {
    const k = await old("20:00", at(23, "12:00"));
    expect(times(k)).toEqual(["20:00", "20:00", "20:00", null]);
    // Flock made the new prep row at 19:00: its first run asks Flock for 20:00 and says nothing now.
    await k.runPrep("19:00");
    expect(k.calls).toEqual([["evening-prep", "20:00"]]);
    expect(k.wakes).toEqual([]);
    expect(times(k)).toEqual(["20:00", "20:00", null, null]);
    // At 20:00 both run: the prep says nothing, the morning message carries the prep.
    await k.runPrep("20:00");
    await k.runMorning("20:00");
    expect(k.wakes.map((w) => w.data.which)).toEqual(["morning"]);
    const r = await k.get("morning");
    expect(r.messages[0]).toContain(`\n\n${PREP}`);
    expect(r.messages[0]).not.toContain(MOVED_LINE);
    expect(k.calls).toHaveLength(1);
  });

  it("a prep time Flock would not set is let go: the prep runs and says where it is, two messages", async () => {
    const k = await old("21:00", at(23, "12:00"));
    (k as any).calls.length = 0;
    const refuse = { routines: { setDailyTime: async () => ({ ok: false, status: 404 }) }, household: { get: async () => ({ ok: true, data: { household: { people: [{ name: "Asha" }] } } }) } };
    await routines["evening-prep"]({ kit: { db: k.kit.db, sqlite: k.kit.sqlite, emitChange: k.kit.emitChange }, routine: { trigger: cron("19:00") }, platform: refuse,
      wakeAgent: async (message: string, data?: unknown) => { k.wakes.push({ message, data }); return { ok: true }; } } as never, at(23, "19:00"));
    expect(times(k)).toEqual(["21:00", "19:00", null, null]);
    expect(k.wakes.map((w) => w.data.which)).toEqual(["prep"]);
  });

  it("a new home never sees the line", async () => {
    const k = await home();
    runUpgrades(k.kit.db, () => {}, at(23, "08:00"), () => {});
    // A new home keeps no times of its own (the upgrade leaves it alone): the messages go at the usual 9 am and 7 pm.
    expect(times(k)).toEqual([null, null, null, null]);
    const r = await k.get("morning");
    expect(r.messages.join("\n")).not.toContain(MOVED_LINE);
    expect(r.messages.at(-1)).toContain(TIME_LINE("9 am"));
    // A home that had installed but whose reminders never ran is new to them too.
    const quiet = await old(null);
    expect(times(quiet)).toEqual(["09:00", "19:00", null, null]);
  });
});
