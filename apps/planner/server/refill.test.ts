// Refill reminders (owner, 17 Dec): off until the family says yes. When a read of a shop's orders ends with something to show,
// the planner's own question is due, and goes once per home with the next morning message; with nothing to show, or a read that
// stopped, nothing is said. With them off,
// nothing due by its cycle goes on tomorrow's cart or shows as Due, and "Order without asking" orders nothing; the plan's own
// needs go on either way. When a read ends, the main app becomes the one ordered from most.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { afterRead, mostOrderedApp, refillAsk } from "./refill";
import { shoppingApps } from "./family";
import { buildReminder } from "./reminder";
import { order_lines, orders } from "./db/schema";

const NOW = new Date(2026, 10, 23, 19);
type K = Awaited<ReturnType<typeof boot>>;

/** A home with Zepto connected, milk bought every 2 days (a cycle the read shows), nothing said about refills yet. */
async function home(now: () => Date = () => NOW) {
  const k = await boot({ now });
  await k.op("set_shopping_apps", { main: "zepto", connected: ["zepto", "zomato-blinkit"] });
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  await k.op("import_order_history", { app: "zepto", orders: ["2026-11-15", "2026-11-17", "2026-11-19", "2026-11-21"].map((date, n) => ({ date, order_ref: `Z${n}`, items: [{ item: "milk", pack: "1 l" }] })) });
  return k;
}
const hook = (k: K) => afterRead({ db: k.kit.db, households: k.planner.week.households, learn: (key, v) => { k.kit.settings.learn(key, v); } });
const grocery = (k: K) => k.planner.week.households.load().setup.grocery;
const TUE = "2026-11-24", WED = "2026-11-25";
const asked = (r: any): any => (r.facts.open_questions ?? []).find((q: any) => q.id === "refill_reminders");
/** The question, with what the home buys regularly in its why. */
const QUESTION = expect.objectContaining({ id: "refill_reminders", why: expect.stringMatching(/regularly: milk \(.+\)\./) });

describe("the refill question when a read ends", () => {
  it("something to show: due, and the next morning message carries it, once per home", async () => {
    let now = new Date(2026, 10, 23, 9);
    const k = await home(() => now);
    hook(k)({ state: "done" });
    expect(grocery(k)).toMatchObject({ refillAskDue: true });
    expect(grocery(k)?.refillAskedAt).toBeUndefined();
    // Checking whether there is anything to say keeps nothing: the question is still due.
    const dry = buildReminder(k.kit.db, k.planner.week, "morning", now, { dryRun: true, date: TUE });
    expect([dry.empty, asked(dry)]).toEqual([false, QUESTION]);
    expect(grocery(k)?.refillAskDue).toBe(true);
    // The evening message never carries it; the morning one does, and says it again when the same message is built again.
    expect((await k.op("get_reminder", { which: "prep", date: TUE })).facts).toEqual({});
    const first = await k.op("get_reminder", { which: "morning", date: TUE });
    expect(asked(first)).toEqual(QUESTION);
    expect((await k.op("get_reminder", { which: "morning", date: TUE })).facts).toEqual(first.facts);
    // Another read, another morning: not asked again.
    hook(k)({ state: "done" });
    now = new Date(2026, 10, 24, 9);
    expect(asked(await k.op("get_reminder", { which: "morning", date: WED }))).toBeUndefined();
    const q = refillAsk(["milk (1 l every 2 days)", "eggs (30 pc once a week)"]);
    expect(q.why).toContain("milk (1 l every 2 days); eggs (30 pc once a week)");
    expect(q.then).toContain("set_refill_reminders { on: true }");
  });

  it("only the scheduled message asks: a plain read (no date), in the evening too, neither shows the question nor uses it up", async () => {
    let now = new Date(2026, 10, 23, 19);
    const k = await home(() => now);
    hook(k)({ state: "done" });
    const looked = await k.op("get_reminder", { which: "morning" });
    expect(asked(looked)).toBeUndefined();
    expect(grocery(k)).toMatchObject({ refillAskDue: true });
    expect(grocery(k)?.refillAskedAt).toBeUndefined();
    now = new Date(2026, 10, 24, 9);
    expect(asked(await k.op("get_reminder", { which: "morning", date: WED }))).toEqual(QUESTION);
    // Asked this morning: looking at the same day's message in the evening does not ask it again.
    now = new Date(2026, 10, 24, 20);
    expect(asked(await k.op("get_reminder", { which: "morning" }))).toBeUndefined();
  });

  it("a run cut short after the message was built loses nothing: run again with its date, past midnight too, it still asks", async () => {
    let now = new Date(2026, 10, 23, 23, 50);
    const k = await home(() => now);
    hook(k)({ state: "done" });
    expect(asked(await k.op("get_reminder", { which: "morning", date: TUE }))).toEqual(QUESTION);
    now = new Date(2026, 10, 24, 0, 10);
    expect(asked(await k.op("get_reminder", { which: "morning", date: TUE }))).toEqual(QUESTION);
    // A build that fails before it is done keeps nothing: the question is still due.
    const other = await home(() => now);
    hook(other)({ state: "done" });
    other.planner.week.households.save = new Proxy(other.planner.week.households.save, { apply: (save, self, args) => { Reflect.apply(save, self, args); throw new Error("cut short"); } });
    expect(() => buildReminder(other.kit.db, other.planner.week, "morning", now, { dryRun: false, date: WED })).toThrow("cut short");
    expect(grocery(other)).toMatchObject({ refillAskDue: true });
    expect(grocery(other)?.refillAskedAt).toBeUndefined();
  });

  it("the daily message turned off: never asked, however many orders are read; turned on again, the next morning message asks once", async () => {
    let now = new Date(2026, 10, 23, 9);
    const k = await home(() => now);
    for (const day of [23, 24, 25]) {
      now = new Date(2026, 10, day, 20);
      hook(k)({ state: "done" });
      for (const which of ["morning", "prep"]) expect(asked(await k.op("get_reminder", { which }))).toBeUndefined();
    }
    now = new Date(2026, 10, 26, 9);
    expect(asked(await k.op("get_reminder", { which: "morning", date: "2026-11-27" }))).toEqual(QUESTION);
    now = new Date(2026, 10, 27, 9);
    expect(asked(await k.op("get_reminder", { which: "morning", date: "2026-11-28" }))).toBeUndefined();
  });

  it("a read that stopped, or nothing to show, makes nothing due; an answer before it went drops it", async () => {
    const k = await home();
    hook(k)({ state: "stopped" });
    expect(grocery(k)?.refillAskDue).toBeUndefined();
    const empty = await boot({ now: () => NOW });
    await empty.op("set_shopping_apps", { main: "zepto", connected: ["zepto"] });
    hook(empty)({ state: "done" });
    expect(grocery(empty)?.refillAskDue).toBeUndefined();
    hook(k)({ state: "done" });
    await k.op("set_refill_reminders", { on: false });
    expect(asked(await k.op("get_reminder", { which: "morning", date: TUE }))).toBeUndefined();
  });

  it("set_refill_reminders keeps their answer, and the question never goes after it", async () => {
    const k = await home();
    expect(await k.op("set_refill_reminders", { on: true })).toEqual({ ok: true, on: true });
    expect(k.planner.week.households.load().setup.grocery?.refill).toBe(true);
    expect(await k.op("set_refill_reminders", { on: false })).toEqual({ ok: true, on: false });
    expect(k.planner.week.households.load().setup.grocery?.refill).toBe(false);
    expect(JSON.stringify(await k.op("set_refill_reminders", { on: "yes" }).catch((e: unknown) => e))).toContain("on must be true");
    hook(k)({ state: "done" });
    expect(grocery(k)?.refillAskDue).toBeUndefined();
  });

  it("the main app becomes the one ordered from most once a read ends", async () => {
    const k = await home();
    await k.op("import_order_history", { app: "zomato-blinkit", orders: ["2026-11-10", "2026-11-12", "2026-11-14", "2026-11-16", "2026-11-18"].map((date, n) => ({ date, order_ref: `B${n}`, items: [{ item: "eggs", pack: "6 pc" }] })) });
    expect(mostOrderedApp(k.kit.db)).toBe("zomato-blinkit");
    hook(k)({ state: "done" });
    expect(shoppingApps(k.kit.db).main).toBe("zomato-blinkit");
  });
});

describe("refill reminders off until their yes", () => {
  it("off: nothing due by its cycle goes on tomorrow's cart or shows as Due; on: it does", async () => {
    const k = await home();
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1 });
    const pantryDue = async () => (await k.owner("GET", "/api/pantry")).body;
    const off = await k.op("get_reminder", { which: "morning" });
    expect(off.facts.cart).toBeUndefined();
    expect(k.rows("order_lines").filter((l) => l.source === "low")).toHaveLength(0);
    const offPantry = await pantryDue();
    expect(JSON.stringify(offPantry)).not.toContain('"status":"Due"');
    await k.op("set_refill_reminders", { on: true });
    const on = await k.op("get_reminder", { which: "morning" });
    expect(on.facts.cart[0].items.map((i: any) => i.item)).toContain("curd");
    expect(JSON.stringify(await pantryDue())).toContain('"status":"Due"');
  });

  it("off: Order without asking still orders the plan's lines, and leaves out only what is due by its cycle", async () => {
    const k = await home();
    expect((await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true })).status).toBe(200);
    const cart = k.kit.db.insert(orders).values({ app: "zepto", status: "open" }).returning().get();
    k.kit.db.insert(order_lines).values([
      // A line they put on themselves (a meal's own need left on the cart is dropped once no meal needs it: reminder.ts); only
      // "low" lines are left out, so plan and added lines go the same way.
      { order_id: cart.id, item: "rajma", qty: 1, source: "added", for_date: "2026-11-24" },
      { order_id: cart.id, item: "curd", qty: 1, source: "low", for_date: "2026-11-24" }]).run();
    const r = await k.op("get_reminder", { which: "morning" });
    expect(r.facts.ordered).toHaveLength(1);
    const ordering = k.rows("orders").filter((o) => o.status === "ordering");
    expect(ordering).toHaveLength(1);
    expect(k.rows("order_lines").filter((l) => l.order_id === ordering[0].id).map((l) => [l.item, l.source])).toEqual([["rajma", "added"]]);
  });
});

