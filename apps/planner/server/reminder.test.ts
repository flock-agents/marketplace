// The morning message (tomorrow's meals and tomorrow's cart, said once; the 15:00 message is gone, owner 18 Dec): what is
// due by its cycle and what the meals need put on tomorrow's cart, and the facts the agent gets. Today is Monday 23 Nov
// 2026; the family has a final week, curd and bread bought every day (their stated cycles), and atta and toor dal bought twice
// (not enough to be put on by themselves). The simple cart: docs/2026-12-14-simple-cart-spec.md.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { buildReminder } from "./reminder";

const MON = "2026-11-23", TUE = "2026-11-24";

// The prep is the evening message's (prepReminder.test.ts): the morning plan has none while the two times differ.
const MEALS = [{ date: TUE, day: "Tuesday", meal: "Breakfast", dishes: "poha" }, { date: TUE, day: "Tuesday", meal: "Lunch", dishes: "rajma chawal, bhindi" }];
const CURD = { item: "curd", name_on_app: "Mother Dairy curd", qty: 1, price_estimate: 50 }, BREAD = { item: "bread", name_on_app: "Harvest Gold bread", qty: 1, price_estimate: 45 };
const ZEPTO = { app: "Zepto", for_date: TUE, day: "Tuesday" };
const CART = [{ ...ZEPTO, items: [CURD, BREAD], total_estimate: 95 }];

const at = (day: number, hour: number, minute = 0, month = 10) => new Date(2026, month, day, hour, minute).getTime();

type Dish = { name: string; ingredients?: { item: string; amount?: number; unit?: string }[] };
const tuesdayLunch: Dish[] = [
  { name: "rajma chawal", ingredients: [{ item: "rajma", amount: 250, unit: "g" }, { item: "rice", amount: 300, unit: "g" }] },
  { name: "bhindi", ingredients: [{ item: "bhindi", amount: 500, unit: "g" }, { item: "oil", amount: 30, unit: "ml" }] }];

/** The family. `lunch` is Tuesday's lunch; `regulars: false` leaves out the everyday items; `history: false` the purchases. */
const start = async (o: { lunch?: Dish[]; regulars?: boolean; history?: boolean; plan?: boolean; connected?: string[] } = {}) => {
  let t = at(23, 19);
  const k = await boot({ now: () => new Date(t) });
  await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: o.connected ?? ["zepto"] });
  await k.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
  // The once-only "different time?" line (reminderTime.test.ts) has been asked already: these tests read the reminder itself.
  k.kit.sqlite.run("UPDATE house SET time_asked_at = 'earlier'");
  await k.op("remember_product", { item: "curd", app: "zepto", product_id: "z-curd", name_on_app: "Mother Dairy curd", pack: "400 g", price: 50 });
  await k.op("remember_product", { item: "bread", app: "zepto", product_id: "z-bread", name_on_app: "Harvest Gold bread", pack: "400 g", price: 45 });
  if (o.regulars !== false) {
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1 });
    await k.op("set_item", { item: "bread", usual_amount: 1, unit: "pc", every_days: 1 });
  }
  if (o.history !== false) {
    // Atta: twice, 24 days apart (runs out 16 Nov). Toor dal: twice, 20 days apart (runs out 17 Nov). Two purchases each.
    await k.op("import_order_history", { app: "zepto", orders: [
      { date: "2026-09-29", order_ref: "A1", items: [{ item: "atta", product: "Aashirvaad", pack: "10 kg" }] },
      { date: "2026-10-08", order_ref: "A2", items: [{ item: "toor dal", pack: "1 kg" }] },
      { date: "2026-10-23", order_ref: "A3", items: [{ item: "atta", product: "Aashirvaad", pack: "10 kg" }] },
      { date: "2026-10-28", order_ref: "A4", items: [{ item: "toor dal", pack: "1 kg" }] }] });
  }
  if (o.plan !== false) {
    k.plan([
      { date: MON, slot: "Lunch", dishes: [{ name: "dal", ingredients: [{ item: "toor dal", amount: 150, unit: "g" }] }] },
      { date: MON, slot: "Dinner", dishes: [
        { name: "methi thepla", ingredients: [{ item: "methi", amount: 1, unit: "pc" }, { item: "atta", amount: 300, unit: "g" }] },
        { name: "curd", ingredients: [{ item: "curd", amount: 400, unit: "g" }] }] },
      { date: TUE, slot: "Breakfast", dishes: [{ name: "poha", ingredients: [{ item: "poha", amount: 200, unit: "g" }] }] },
      { date: TUE, slot: "Lunch", dishes: o.lunch ?? tuesdayLunch }]);
  }
  /** Set the clock to a day and an hour (November 2026 unless a month is given, 11 for December). */
  const clock = (day: number, hour: number, minute = 0, month = 10) => { t = at(day, hour, minute, month); };
  const reminder = (which: "morning" | "prep") => k.op("get_reminder", { which });
  return Object.assign(k, { clock, reminder });
};
type K = Awaited<ReturnType<typeof start>>;

const item = (k: K, name: string) => k.rows("items").find((i) => i.item === name);
const openCarts = (k: K) => k.rows("orders").filter((o) => o.status === "open");
const linesOn = (k: K, orderId: string) => k.rows("order_lines").filter((l) => l.order_id === orderId);
/** Zepto's open cart, as the app last copied it: ₹35 short of free delivery. */
const gap = async (k: K, rupees: number) => {
  await k.op("set_cart_line", { item: "salt", qty: 1 });
  await k.op("set_cart_line", { item: "salt", qty: 0 });
  const id = openCarts(k)[0].id;
  expect((await k.op("sync_cart", { order_id: id, lines: [], delivery_gap: rupees })).cart.delivery_gap).toBe(rupees);
};

describe("the reminder", () => {
  it("the morning message: tomorrow's meals and tomorrow's cart with what is due, as facts", async () => {
    const k = await start();
    await gap(k, 35);
    const r = await k.reminder("morning");
    expect(r.facts).toEqual({ meals: MEALS, cart: [{ ...CART[0], free_delivery_short: 35 }] });
    expect(r).toMatchObject({ which: "morning", date: TUE, empty: false, added: [{ app: "zepto", item: "curd" }, { app: "zepto", item: "bread" }] });
    // Due by their stated cycles, for tomorrow, as many packs as the remembered product needs. Atta and toor dal, bought only
    // twice, are not put on; nothing waits on the cart at 0.
    const lines = linesOn(k, openCarts(k)[0].id);
    expect(lines.map((l) => [l.item, l.qty, l.source, l.for_date, l.for_note])).toEqual([["curd", 1, "low", TUE, null], ["bread", 1, "low", TUE, null]]);
    expect(lines[0]).toMatchObject({ product_id: "z-curd", price: 50 });
    // The cart changed, so the agent copies it to Zepto.
    expect(r.carts).toEqual([expect.objectContaining({ order_id: openCarts(k)[0].id, app: "zepto", sync: true })]);
    // Asked again (the agent's second call): the same, nothing added twice.
    const again = await k.reminder("morning");
    expect(again.added).toEqual([]);
    expect(again.facts).toEqual(r.facts);
  });

  // The pasta replay (a live family, 7 to 13 Dec): one line said 26 times. Now it is said once, and kept on the cart unsaid.
  it("a line added before the morning message is said once, in it; kept on the cart, never said again on its own", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    k.clock(7, 8, 40, 11);
    await k.op("set_cart_line", { item: "pasta", qty: 1 });
    expect(k.rows("order_lines").map((l) => [l.item, l.for_date])).toEqual([["pasta", "2026-12-08"]]);
    const said: unknown[] = [];
    for (let day = 7; day <= 13; day++) {
      k.clock(day, 9, 0, 11);
      said.push(...((await k.reminder("morning")).facts.cart ?? []));
    }
    const pasta = { item: "pasta", qty: 1, price_estimate: null };
    expect(said).toEqual([{ app: "Zepto", for_date: "2026-12-08", day: "Tuesday", items: [pasta], total_estimate: null }]);
    expect(k.rows("order_lines").map((l) => l.item)).toEqual(["pasta"]);
    // Something new on the cart later: the pasta is named after it, as still there from before.
    await k.op("set_cart_line", { item: "onions", qty: 1 });
    expect((await k.reminder("morning")).facts.cart).toEqual([{ app: "Zepto", for_date: "2026-12-14", day: "Monday", items: [{ item: "onions", qty: 1, price_estimate: null }], from_before: [pasta], total_estimate: null }]);
  });

  // The berries replay (a live family): asked every day for ever. Two paid purchases are not enough to put it on by itself.
  it("an item bought twice is never put on; bought three times it is, in its window only", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-13", "2026-11-18"].map((date) => ({ date, items: [{ item: "mixed berries", pack: "200 g" }] })) });
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-13", "2026-11-18", "2026-11-23"].map((date) => ({ date, items: [{ item: "banana", pack: "6 pc" }] })) });
    expect(item(k, "mixed berries")).toMatchObject({ confident: 0, run_out: MON });
    expect(item(k, "banana")).toMatchObject({ confident: 1, run_out: "2026-11-28" });
    const added: [number, string][] = [];
    for (let day = 23; day <= 30; day++) {
      k.clock(day, 19);
      for (const a of (await k.reminder("morning")).added) added.push([day, a.item]);
    }
    // Banana runs out 28 Nov: due from the 27th to 1 Dec; put on the evening of the 26th, once: not ordered, its line is kept,
    // so it is not put on again. Berries never.
    expect(added).toEqual([[26, "banana"]]);
    expect(k.rows("order_lines").map((l) => l.item)).toEqual(["banana"]);
    k.clock(1, 19, 0, 11);
    expect((await k.reminder("morning")).added).toEqual([]);   // still on the cart, and 2 Dec is past the window
  });

  it("copy flags: only a Zepto or Instamart cart with changes not copied is marked to copy; Blinkit, BigBasket and Amazon never", async () => {
    const k = await start({ regulars: false, history: false, plan: false, connected: ["zepto", "swiggy-instamart", "blinkit", "bigbasket", "amazon"] });
    for (const app of ["zepto", "swiggy-instamart", "blinkit", "bigbasket", "amazon"]) await k.op("set_cart_line", { item: `rice-${app}`, qty: 1, app });
    const r = await k.reminder("morning");
    expect(Object.fromEntries(r.carts.map((c: any) => [c.app, c.sync]))).toEqual({
      zepto: true, "swiggy-instamart": true, "zomato-blinkit": false, bigbasket: false, amazon: false });
    // Copied: Zepto is in step, so it is not marked again; Instamart still is.
    await k.op("sync_cart", { order_id: r.carts.find((c: any) => c.app === "zepto").order_id, lines: [] });
    const again = await k.reminder("morning");
    expect(Object.fromEntries(again.carts.map((c: any) => [c.app, c.sync]))).toEqual({
      zepto: false, "swiggy-instamart": true, "zomato-blinkit": false, bigbasket: false, amazon: false });
  });

  it("the cart's cost is an estimate, rounded: none on a shop priced at checkout, no total with a line that has no price", async () => {
    const k = await start({ regulars: false, history: false, plan: false, connected: ["zepto", "blinkit"] });
    await k.op("remember_product", { item: "ghee", app: "blinkit", product_id: "b-ghee", name_on_app: "Amul Ghee", pack: "1 l", price: 600 });
    await k.op("remember_product", { item: "curd", app: "zepto", product_id: "z-curd", name_on_app: "Mother Dairy curd", pack: "400 g", price: 49.6 });
    await k.op("set_cart_line", { item: "curd", qty: 2 });
    await k.op("set_cart_line", { item: "ghee", qty: 1, app: "blinkit" });
    expect((await k.reminder("morning")).facts.cart).toEqual([
      { ...ZEPTO, items: [{ ...CURD, qty: 2 }], total_estimate: 99 }, { ...ZEPTO, app: "Blinkit", items: [{ item: "ghee", name_on_app: "Amul Ghee", qty: 1, price_estimate: null }], total_estimate: null }]);
    await k.op("set_cart_line", { item: "coriander", qty: 1 });
    expect((await k.reminder("morning")).facts.cart[0]).toEqual({ ...ZEPTO, items: [{ ...CURD, qty: 2 }, { item: "coriander", qty: 1, price_estimate: null }], total_estimate: null });
  });

  it("a yes orders the whole open cart, so a line for a later day is in the facts too, with its day and in the cost", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    await k.op("set_cart_line", { item: "curd", qty: 1 });
    await k.op("set_cart_line", { item: "bread", qty: 1, for_date: "2026-11-28" });
    expect((await k.reminder("morning")).facts.cart).toEqual([{ ...ZEPTO, items: [CURD], for_later: [{ ...BREAD, for_date: "2026-11-28" }], total_estimate: 95 }]);
    const ordered = await k.op("order_cart", { app: "zepto" });
    expect(ordered.lines.map((l: any) => l.item)).toEqual(["curd", "bread"]);
    expect(ordered.total_estimate).toBe(95);
  });

  it("what a planned meal needs goes on tomorrow's cart, with what it is for, though it was never bought", async () => {
    const k = await start({ regulars: false, history: false });
    // Paneer follows the plan and was never bought: Wednesday's dinner needs it.
    await k.op("set_item", { item: "paneer", follows_plan: true });
    k.plan([{ date: "2026-11-25", slot: "Dinner", dishes: [{ name: "palak paneer", ingredients: [{ item: "paneer", amount: 200, unit: "g" }] }] }]);
    const r = await k.reminder("morning");
    expect(r.added).toEqual([{ app: "zepto", item: "paneer" }]);
    expect(k.rows("order_lines").map((l) => [l.item, l.qty, l.source, l.for_date, l.for_note])).toEqual([["paneer", 1, "meal", TUE, "for Wednesday's dinner"]]);
    expect(r.facts.cart).toEqual([{ ...ZEPTO, items: [{ item: "paneer", qty: 1, price_estimate: null, for_meal: { date: "2026-11-25", day: "Wednesday", meal: "Dinner" } }], total_estimate: null }]);
    // "We still have paneer": taken off, it is not put on again for that meal.
    await k.op("set_cart_line", { item: "paneer", qty: 0 });
    expect(k.rows("item_events").map((e) => [e.kind, e.date])).toEqual([["removed", TUE]]);
    k.clock(24, 19);
    expect((await k.reminder("morning")).added).toEqual([]);
  });

  it("taking off a line the reminder put on is 'we still have it': recorded, and the next evenings wait one more cycle", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // Eggs: bought every 5 days, three times; runs out 24 Nov.
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-09", "2026-11-14", "2026-11-19"].map((date) => ({ date, items: [{ item: "eggs", pack: "12 pc" }] })) });
    expect((await k.reminder("morning")).added.map((a: any) => a.item)).toEqual(["eggs"]);
    await k.op("set_cart_line", { item: "eggs", qty: 0 });
    expect(item(k, "eggs").run_out).toBe("2026-11-29");
    for (const day of [24, 25, 26]) { k.clock(day, 19); expect((await k.reminder("morning")).added, `${day} Nov`).toEqual([]); }
    k.clock(27, 19);
    expect((await k.reminder("morning")).added.map((a: any) => a.item)).toEqual(["eggs"]);
  });

  // Review Focus 5: a reminder filling the cart of an app whose cart is being ordered.
  it("lines go on a new open cart while the app's cart is being ordered", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const ordering = openCarts(k)[0].id;
    expect((await k.op("order_cart", { app: "zepto" })).order_id).toBe(ordering);
    const r = await k.reminder("morning");
    // The cart being ordered is as she said yes to it.
    expect(linesOn(k, ordering).map((l) => [l.item, l.qty])).toEqual([["rice", 1]]);
    expect(k.rows("orders").find((o) => o.id === ordering).status).toBe("ordering");
    // Everything the reminder put on went to a new open Zepto cart.
    const open = openCarts(k);
    expect(open.map((o) => o.app)).toEqual(["zepto"]);
    expect(open[0].id).not.toBe(ordering);
    expect(linesOn(k, open[0].id).map((l) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1]]);
    expect(r.added.map((a: any) => a.item)).toEqual(["curd", "bread"]);
    expect(r.carts.map((c: any) => [c.order_id, c.sync])).toEqual([[ordering, false], [open[0].id, true]]);
    // She orders that one too; the same reminder again puts nothing on twice: tomorrow's curd and bread are being ordered.
    await k.op("record_order", { order_id: ordering, placed: true });
    await k.op("order_cart", { app: "zepto" });
    const again = await k.reminder("morning");
    expect(again.added).toEqual([]);
    expect(openCarts(k).flatMap((o) => linesOn(k, o.id))).toEqual([]);
  });

  it("a Saturday with Sunday off has no meals, only the cart", async () => {
    const k = await start();
    k.clock(28, 19);
    const r = await k.reminder("morning");
    expect(r.facts).toEqual({ cart: [{ ...CART[0], for_date: "2026-11-29", day: "Sunday" }] });
  });

  it("order without asking: tomorrow's cart goes to ordering, and the facts say so", async () => {
    const k = await start();
    expect((await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true })).status).toBe(200);
    const r = await k.reminder("morning");
    const cart = k.rows("orders");
    expect(cart.map((o) => [o.app, o.status])).toEqual([["zepto", "ordering"]]);
    expect(linesOn(k, cart[0].id).map((l) => [l.item, l.qty, l.source])).toEqual([["curd", 1, "low"], ["bread", 1, "low"]]);
    expect(r.facts).toEqual({ meals: MEALS, ordered: [{ order_id: cart[0].id, app: "Zepto", items: [CURD, BREAD], total_estimate: 95 }] });
  });

  it("an app the family has not signed in to: its cart is filled but not marked to copy, and never ordered without asking", async () => {
    const k = await start();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [], disconnected: ["zepto"] });
    const r = await k.reminder("morning");
    expect(r.carts).toEqual([expect.objectContaining({ app: "zepto", status: "open", sync: false })]);
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const again = await k.reminder("morning");
    expect(again.facts.ordered).toBeUndefined();
    expect(k.rows("orders").map((o) => [o.app, o.status])).toEqual([["zepto", "open"]]);
  });

  it("an item goes on by its cycle from the purchases, with nothing confirmed", async () => {
    const k = await start();
    // Milk: two 500 ml packs every day, last bought on Sunday: it runs out today, so tomorrow's is put on. Nobody stated a cycle.
    await k.op("remember_product", { item: "milk", app: "zepto", product_id: "z-milk", name_on_app: "Amul Taaza", pack: "500 ml" });
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"].map((date) => ({ date, items: [{ item: "milk", pack: "500 ml", count: 2 }] })) });
    expect(item(k, "milk")).toMatchObject({ confident: 1, lasts_days: 1, usual_amount: 1000, run_out: MON, stated_days: null });
    const r = await k.reminder("morning");
    expect(r.added.map((a: any) => a.item)).toEqual(["curd", "bread", "milk"]);
    expect(k.rows("order_lines").find((l) => l.item === "milk")).toMatchObject({ qty: 2, source: "low", for_date: TUE });
  });

  it("one snoozed or left alone is not put on; one no longer bought drops out", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // Lassi was bought every day in early October and never since: far past its window.
    await k.op("import_order_history", { app: "zepto", orders: ["2026-10-01", "2026-10-02", "2026-10-03"].map((date) => ({ date, items: [{ item: "lassi", pack: "200 ml" }] })) });
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1, snooze_days: 3 });
    await k.op("set_item", { item: "bread", every_days: 1, dont_ask: true });
    expect((await k.reminder("morning")).empty).toBe(true);
    expect(k.rows("order_lines")).toEqual([]);
    // The curd's snooze runs to Thursday, so Friday's is put on that evening.
    k.clock(25, 19);
    expect((await k.reminder("morning")).added).toEqual([]);
    k.clock(26, 19);
    expect((await k.reminder("morning")).added.map((a: any) => a.item)).toEqual(["curd"]);
  });

  it("a cycle the family stated puts an item on once it was bought, until the purchases show their own", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // "A tray of 30 eggs once a week", with one purchase, 8 days ago: runs out 22 Nov, due for tomorrow.
    await k.op("set_item", { item: "eggs", usual_amount: 30, unit: "pc", every_days: 7 });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 7, usual_amount: 30, run_out: null, confident: 1 });
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-15", items: [{ item: "eggs", pack: "30 pc" }] }] });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 7, run_out: "2026-11-22", confident: 1 });
    expect((await k.reminder("morning")).added.map((a: any) => a.item)).toEqual(["eggs"]);
    // Two more purchases ten days apart: the estimate goes by them now, and the stated cycle stays on the item.
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-05", items: [{ item: "eggs", pack: "30 pc" }] }] });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 10, stated_days: 7, run_out: "2026-11-25" });
  });

  it("order without asking keeps one order at a time per app: a cart already being ordered leaves the open one open", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const first = (await k.op("order_cart", { app: "zepto" })).order_id;
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const r = await k.reminder("morning");
    expect(k.rows("orders").filter((o) => o.status === "ordering").map((o) => o.id)).toEqual([first]);
    expect(r.facts.ordered).toBeUndefined();
    const open = openCarts(k);
    expect(open).toHaveLength(1);
    expect(linesOn(k, open[0].id).map((l) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1]]);
    expect(r.carts.map((c: any) => [c.order_id, c.status])).toEqual([[first, "ordering"], [open[0].id, "open"]]);
    expect(r.facts.cart).toEqual(CART);
    // order_cart still answers the order being placed, through the same function.
    expect(await k.op("order_cart", { app: "zepto" })).toMatchObject({ order_id: first, already: true });
  });

  it("a retry of the reminder that ordered without asking lists the same orders to check out", async () => {
    const k = await start();
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const r = await k.reminder("morning");
    expect(r.facts.ordered).toHaveLength(1);
    expect(r.carts.map((c: any) => [c.order_id, c.status])).toEqual([[r.facts.ordered[0].order_id, "ordering"]]);
    const again = await k.reminder("morning");
    expect(again.facts).toEqual(r.facts);
    expect(k.rows("orders").map((o) => o.status)).toEqual(["ordering"]);
    // The prep message does not claim it.
    k.clock(23, 19);
    expect((await k.reminder("prep")).facts.ordered).toBeUndefined();
  });

  it("dry run changes nothing", async () => {
    const k = await start();
    const tables = ["orders", "order_lines", "items", "item_events"];
    const snap = () => JSON.stringify(tables.map((t) => k.rows(t)));
    const before = snap();
    const dry = buildReminder(k.kit.db as any, k.planner.week, "morning", new Date(at(23, 19)), { dryRun: true });
    expect(snap()).toBe(before);
    expect(dry).toMatchObject({ empty: false, added: [{ item: "curd" }, { item: "bread" }] });
    // The same reminder for real says the same.
    const real = await k.reminder("morning");
    expect(real.facts).toEqual(dry.facts);
    expect(snap()).not.toBe(before);
  });

  it("a dry run with order without asking on changes nothing", async () => {
    const k = await start();
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const snap = () => JSON.stringify(["orders", "order_lines", "items", "item_events"].map((t) => k.rows(t)));
    const before = snap();
    const dry = buildReminder(k.kit.db as any, k.planner.week, "morning", new Date(at(23, 19)), { dryRun: true });
    expect(dry.facts.ordered).toHaveLength(1);
    expect(snap()).toBe(before);
    expect(k.rows("orders").filter((o) => o.status === "ordering")).toEqual([]);
  });

  // Final review I3: a final plan moves a follows-plan item's run-out, though nothing else recomputed it.
  it("a follows-plan item's run-out moves with a final plan when a reminder is built; a dry run puts on the same and keeps nothing", async () => {
    const k = await start();
    // Paneer: 500 g every 10 days, last 20 Nov (runs out 30 Nov).
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-10", "2026-11-20"].map((date) => ({ date, items: [{ item: "paneer", pack: "500 g" }] })) });
    await k.op("set_item", { item: "paneer", follows_plan: true });
    expect(item(k, "paneer").run_out).toBe("2026-11-30");
    // Wednesday's dinner uses all of it: it runs out on 25 Nov, so that dinner needs more.
    k.plan([{ date: "2026-11-25", slot: "Dinner", dishes: [{ name: "palak paneer", ingredients: [{ item: "paneer", amount: 500, unit: "g" }] }] }]);
    const snap = () => JSON.stringify(["orders", "order_lines", "items", "item_events"].map((t) => k.rows(t)));
    const before = snap();
    const dry = buildReminder(k.kit.db as any, k.planner.week, "morning", new Date(at(23, 19)), { dryRun: true });
    expect(dry.added.map((a) => a.item)).toEqual(["curd", "bread", "paneer"]);
    expect(snap()).toBe(before);
    const real = await k.reminder("morning");
    expect(real.added.map((a: any) => a.item)).toEqual(["curd", "bread", "paneer"]);
    expect(k.rows("order_lines").find((l) => l.item === "paneer")).toMatchObject({ source: "meal", for_note: "for Wednesday's dinner" });
    expect(item(k, "paneer").run_out).toBe("2026-11-25");
  });

  it("a note on how to cook a meal or a dish is never a reminder (owner, v5-6), a plate's own note is a fact for the agent; the night-before line comes from the dish's prep only (owner, 11 Dec)", async () => {
    const k = await start({ lunch: [{ name: "Rajma", ingredients: [{ item: "rajma", amount: 250, unit: "g" }] }] });
    k.kit.sqlite.run(`UPDATE slot_days SET note = 'soak the rajma tonight', plates = '[{"who":"evani","dishes":["Rajma"],"note":"less spicy"}]' WHERE slot = 'Lunch'`);
    k.kit.sqlite.run(`UPDATE slot_dishes SET note = 'soak overnight'`);
    for (const which of ["morning", "prep"] as const) {
      const r = await k.reminder(which);
      expect(JSON.stringify(r.facts)).not.toMatch(/soak the rajma tonight|soak overnight/i);
      if (which === "morning") expect(r.facts.meals?.find((m) => m.meal === "Lunch")?.notes).toEqual(["less spicy for evani"]);
      // The prep is code's own, from the dish (core/prep.ts), never a note's words.
      expect(r.facts.prep).toEqual(which === "prep" ? [{ task: "soak the rajma", dish: "Rajma", date: TUE, day: "Tuesday", meal: "Lunch", evening: MON }] : undefined);
    }
  });

  it("nothing to say is empty", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    const r = await k.reminder("morning");
    expect(r).toMatchObject({ empty: true, facts: {}, added: [] });
    expect(r.facts).toEqual({});
    // A cart with something on it for tomorrow is something to say.
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const cart = await k.reminder("morning");
    expect(cart).toMatchObject({ empty: false, facts: { cart: [{ app: "Zepto", items: [{ item: "rice", qty: 1 }] }] } });
    // An unknown reminder is refused.
    expect((await k.op("get_reminder", { which: "night" })).code).toBe("APP_REFUSED");
  });
});

describe("the reminder waits for a shop read", () => {
  it("while a read runs, nothing goes on by its cycle; after it, it does", async () => {
    const k = await boot({ now: () => new Date(2026, 11, 11, 19, 2) });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_refill_reminders", { on: true }); // refill reminders on (refill.ts): they said yes
    await k.op("set_item", { item: "milk", usual_amount: 1, unit: "l", every_days: 1 });
    k.kit.sqlite.query("INSERT INTO shop_reads (id, created_at, updated_at, app, account, state) VALUES ('r1', '2026-12-11', '2026-12-11', 'zepto', '', 'reading')").run();
    expect((await k.op("get_reminder", { which: "morning" })).added).toEqual([]);
    k.kit.sqlite.query("UPDATE shop_reads SET state = 'done' WHERE id = 'r1'").run();
    expect((await k.op("get_reminder", { which: "morning" })).added.map((a: any) => a.item)).toEqual(["milk"]);
  });
});
