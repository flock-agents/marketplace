// Refill reminders (owner, 17 Dec): off until the family says yes. When a read of a shop's orders ends with something to show,
// the planner's own question goes once per home; with nothing to show, or a read that stopped, nothing is said. With them off,
// nothing due by its cycle goes on tomorrow's cart or shows as Due, and "Order without asking" orders nothing; the plan's own
// needs go on either way. When a read ends, the main app becomes the one ordered from most.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { afterRead, mostOrderedApp, REFILL_OFF_SAID, REFILL_ON_SAID, REFILL_PROMPT, refillAsk } from "./refill";
import { shoppingApps } from "./family";
import { order_lines, orders } from "./db/schema";

const NOW = new Date(2026, 10, 23, 19);
type K = Awaited<ReturnType<typeof boot>>;

/** A home with Zepto connected, milk bought every 2 days (a cycle the read shows), nothing said about refills yet. */
async function home() {
  const k = await boot({ now: () => NOW });
  await k.op("set_shopping_apps", { main: "zepto", connected: ["zepto", "zomato-blinkit"] });
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  await k.op("import_order_history", { app: "zepto", orders: ["2026-11-15", "2026-11-17", "2026-11-19", "2026-11-21"].map((date, n) => ({ date, order_ref: `Z${n}`, items: [{ item: "milk", pack: "1 l" }] })) });
  return k;
}
const wakes: { routine: string; message: string; data: any }[] = [];
const hook = (k: K, ok = true) => afterRead({ db: k.kit.db, households: k.planner.week.households, household: async () => ({ people: [{ name: "Asha" }] }), learn: (key, v) => { k.kit.settings.learn(key, v); },
  wake: async (routine, message, data) => { wakes.push({ routine, message, data }); return ok ? { ok: true } : { ok: false, reason: "busy" }; } });

describe("the refill question when a read ends", () => {
  it("something to show: the planner's words, once per home (a second shop's read asks nothing)", async () => {
    const k = await home();
    wakes.length = 0;
    await hook(k)({ routine: "evening-reminder", state: "done" });
    expect(wakes).toHaveLength(1);
    expect(wakes[0]!.routine).toBe("evening-reminder");
    expect(wakes[0]!.message).toBe(REFILL_PROMPT);
    expect(wakes[0]!.data.message).toMatch(/^This is what your home buys regularly: milk \(.+\)\. Do you want me to remind you when things might be running out\?$/);
    expect(wakes[0]!.data.send_to).toEqual(["Asha"]);
    expect(refillAsk(["milk (1 l every 2 days)", "eggs (30 pc once a week)"])).toBe("This is what your home buys regularly: milk (1 l every 2 days) and eggs (30 pc once a week). Do you want me to remind you when things might be running out?");
    await hook(k)({ routine: "evening-reminder", state: "done" });
    expect(wakes).toHaveLength(1);
  });

  it("a read that stopped, or nothing to show, says nothing; a wake that did not go is asked again after the next read", async () => {
    const k = await home();
    wakes.length = 0;
    await hook(k)({ routine: "evening-reminder", state: "stopped" });
    expect(wakes).toHaveLength(0);
    const empty = await boot({ now: () => NOW });
    await empty.op("set_shopping_apps", { main: "zepto", connected: ["zepto"] });
    await hook(empty)({ routine: "evening-reminder", state: "done" });
    expect(wakes).toHaveLength(0);
    await hook(k, false)({ routine: "evening-reminder", state: "done" });
    expect(k.planner.week.households.load().setup.grocery?.refillAskedAt ?? null).toBeNull();
    await hook(k)({ routine: "evening-reminder", state: "done" });
    expect(wakes).toHaveLength(2);
  });

  it("set_refill_reminders keeps their answer, says it in code's words, and the question never goes after it", async () => {
    const k = await home();
    expect(await k.op("set_refill_reminders", { on: true })).toMatchObject({ ok: true, on: true, said: REFILL_ON_SAID });
    expect(k.planner.week.households.load().setup.grocery?.refill).toBe(true);
    expect((await k.op("set_refill_reminders", { on: false })).said).toBe(REFILL_OFF_SAID);
    expect(k.planner.week.households.load().setup.grocery?.refill).toBe(false);
    expect(JSON.stringify(await k.op("set_refill_reminders", { on: "yes" }).catch((e: unknown) => e))).toContain("on must be true");
    wakes.length = 0;
    await hook(k)({ routine: "evening-reminder", state: "done" });
    expect(wakes).toHaveLength(0);
  });

  it("the main app becomes the one ordered from most once a read ends", async () => {
    const k = await home();
    await k.op("import_order_history", { app: "zomato-blinkit", orders: ["2026-11-10", "2026-11-12", "2026-11-14", "2026-11-16", "2026-11-18"].map((date, n) => ({ date, order_ref: `B${n}`, items: [{ item: "eggs", pack: "6 pc" }] })) });
    expect(mostOrderedApp(k.kit.db)).toBe("zomato-blinkit");
    await hook(k)({ routine: "evening-reminder", state: "done" });
    expect(shoppingApps(k.kit.db).main).toBe("zomato-blinkit");
  });
});

describe("refill reminders off until their yes", () => {
  it("off: nothing due by its cycle goes on tomorrow's cart or shows as Due; on: it does", async () => {
    const k = await home();
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1 });
    const pantryDue = async () => (await k.owner("GET", "/api/pantry")).body;
    const off = await k.op("get_reminder", { which: "morning" });
    expect(off.cart_items ?? []).toEqual([]);
    expect(k.rows("order_lines").filter((l) => l.source === "low")).toHaveLength(0);
    const offPantry = await pantryDue();
    expect(JSON.stringify(offPantry)).not.toContain('"status":"Due"');
    await k.op("set_refill_reminders", { on: true });
    const on = await k.op("get_reminder", { which: "morning" });
    expect(on.cart_items).toContain("curd");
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
    expect(r.ordered).toHaveLength(1);
    const ordering = k.rows("orders").filter((o) => o.status === "ordering");
    expect(ordering).toHaveLength(1);
    expect(k.rows("order_lines").filter((l) => l.order_id === ordering[0].id).map((l) => [l.item, l.source])).toEqual([["rajma", "added"]]);
  });
});

