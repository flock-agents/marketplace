// The reminder at 15:00 (tonight's dinner, the plan only) and 19:00 (tomorrow's meals and tomorrow's cart, said once): what is
// due by its cycle and what the meals need put on tomorrow's cart, and the messages the agent sends. Today is Monday 23 Nov
// 2026; the family has a final week, curd and bread bought every day (their stated cycles), and atta and toor dal bought twice
// (not enough to be put on by themselves). The simple cart: docs/2026-12-14-simple-cart-spec.md.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { buildReminder } from "./reminder";
import { PLAN_QUESTION } from "./messages";

const MON = "2026-11-23", TUE = "2026-11-24";

const PLAN = `Tomorrow's meal plan:
Breakfast: poha
Lunch: rajma chawal, bhindi
Tonight: soak the rajma for tomorrow's lunch (rajma chawal).

${PLAN_QUESTION}`;
const EVENING_SAMPLE = [PLAN, "Tomorrow's cart on Zepto: curd, bread, about ₹95. ₹35 short of free delivery on Zepto. Remove any, or say order."];
const AFTERNOON_SAMPLE = [`Tonight's dinner: methi thepla, curd

${PLAN_QUESTION}`];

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
  const reminder = (which: "afternoon" | "evening") => k.op("get_reminder", { which });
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
  it("the evening reminder: tomorrow's meals, then tomorrow's cart with what is due, said once, as two messages", async () => {
    const k = await start();
    await gap(k, 35);
    const r = await k.reminder("evening");
    expect(r.messages).toEqual(EVENING_SAMPLE);
    for (const old of ["text", "app_text", "block", "ask_ingredients", "asks"]) expect(old in r, old).toBe(false);
    expect(r).toMatchObject({ which: "evening", date: TUE, cart_items: ["curd", "bread"], empty: false, ordered: [],
      added: [{ app: "zepto", item: "curd" }, { app: "zepto", item: "bread" }], tomorrow: [{ app: "zepto", items: ["curd", "bread"], total: 95 }],
      delivery_gap: { app: "Zepto", rupees: 35 } });
    expect(r.meals.map((m: any) => m.slot)).toEqual(["Breakfast", "Lunch"]);
    // Due by their stated cycles, for tomorrow, as many packs as the remembered product needs. Atta and toor dal, bought only
    // twice, are not put on; nothing waits on the cart at 0.
    const lines = linesOn(k, openCarts(k)[0].id);
    expect(lines.map((l) => [l.item, l.qty, l.source, l.for_date, l.for_note])).toEqual([["curd", 1, "low", TUE, null], ["bread", 1, "low", TUE, null]]);
    expect(lines[0]).toMatchObject({ product_id: "z-curd", price: 50 });
    // The cart changed, so the agent copies it to Zepto.
    expect(r.carts).toEqual([expect.objectContaining({ order_id: openCarts(k)[0].id, app: "zepto", sync: true })]);
    // Asked again (the agent's second call): the same, nothing added twice.
    const again = await k.reminder("evening");
    expect(again.added).toEqual([]);
    expect(again.messages).toEqual(EVENING_SAMPLE);
  });

  it("the afternoon reminder is tonight's dinner only: nothing about shopping, nothing put on the cart", async () => {
    const k = await start();
    k.clock(23, 15);
    const r = await k.reminder("afternoon");
    expect(r.messages).toEqual(AFTERNOON_SAMPLE);
    expect(r).toMatchObject({ which: "afternoon", date: MON, added: [], cart_items: [], tomorrow: [] });
    expect(r.meals.map((m: any) => [m.date, m.slot])).toEqual([[MON, "Dinner"]]);
    expect(k.rows("order_lines")).toEqual([]);
    // Something already on the cart is not said at 15:00 either.
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    expect((await k.reminder("afternoon")).messages).toEqual(AFTERNOON_SAMPLE);
    // A dinner ordered in: nothing to say at 15:00.
    k.plan([{ date: MON, slot: "Dinner", ordered_in: true }]);
    expect(await k.reminder("afternoon")).toMatchObject({ empty: true, messages: [] });
  });

  // The pasta replay (a live family, 7 to 13 Dec): one line said 26 times. Now it is said once, and kept on the cart unsaid.
  it("a line added at 12:40 is said once, at 7 pm that day; kept on the cart, never said again on its own", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    k.clock(7, 12, 40, 11);
    await k.op("set_cart_line", { item: "pasta", qty: 1 });
    expect(k.rows("order_lines").map((l) => [l.item, l.for_date])).toEqual([["pasta", "2026-12-08"]]);
    const said: string[] = [];
    for (let day = 7; day <= 13; day++) {
      k.clock(day, 15, 0, 11);
      const afternoon = await k.reminder("afternoon");
      expect(afternoon.messages.join(" "), `${day} Dec 3 pm`).not.toMatch(/cart|pasta/);
      k.clock(day, 19, 0, 11);
      said.push(...(await k.reminder("evening")).messages.filter((m: string) => m.includes("pasta")));
    }
    expect(said).toEqual(["Tomorrow's cart on Zepto: pasta. Remove any, or say order."]);
    expect(k.rows("order_lines").map((l) => l.item)).toEqual(["pasta"]);
    // Something new on the cart later: the pasta is named after it, as still there from before.
    await k.op("set_cart_line", { item: "onions", qty: 1 });
    expect((await k.reminder("evening")).messages.at(-1)).toMatch(/^Tomorrow's cart on Zepto: onions\. Still on it from before: pasta\./);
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
      for (const a of (await k.reminder("evening")).added) added.push([day, a.item]);
    }
    // Banana runs out 28 Nov: due from the 27th to 1 Dec; put on the evening of the 26th, once: not ordered, its line is kept,
    // so it is not put on again. Berries never.
    expect(added).toEqual([[26, "banana"]]);
    expect(k.rows("order_lines").map((l) => l.item)).toEqual(["banana"]);
    k.clock(1, 19, 0, 11);
    expect((await k.reminder("evening")).added).toEqual([]);   // still on the cart, and 2 Dec is past the window
  });

  it("copy flags: only a Zepto or Instamart cart with changes not copied is marked to copy; Blinkit, BigBasket and Amazon never", async () => {
    const k = await start({ regulars: false, history: false, plan: false, connected: ["zepto", "swiggy-instamart", "blinkit", "bigbasket", "amazon"] });
    for (const app of ["zepto", "swiggy-instamart", "blinkit", "bigbasket", "amazon"]) await k.op("set_cart_line", { item: `rice-${app}`, qty: 1, app });
    const r = await k.reminder("evening");
    expect(Object.fromEntries(r.carts.map((c: any) => [c.app, c.sync]))).toEqual({
      zepto: true, "swiggy-instamart": true, "zomato-blinkit": false, bigbasket: false, amazon: false });
    // Copied: Zepto is in step, so it is not marked again; Instamart still is.
    await k.op("sync_cart", { order_id: r.carts.find((c: any) => c.app === "zepto").order_id, lines: [] });
    const again = await k.reminder("evening");
    expect(Object.fromEntries(again.carts.map((c: any) => [c.app, c.sync]))).toEqual({
      zepto: false, "swiggy-instamart": true, "zomato-blinkit": false, bigbasket: false, amazon: false });
  });

  it("the message wording: about what it costs on Zepto, no price on a shop priced at checkout or for a line with no price", async () => {
    const k = await start({ regulars: false, history: false, plan: false, connected: ["zepto", "blinkit"] });
    await k.op("remember_product", { item: "ghee", app: "blinkit", product_id: "b-ghee", name_on_app: "Amul Ghee", pack: "1 l", price: 600 });
    await k.op("set_cart_line", { item: "curd", qty: 2 });
    await k.op("set_cart_line", { item: "ghee", qty: 1, app: "blinkit" });
    expect((await k.reminder("evening")).messages).toEqual(["Tomorrow's cart on Zepto: curd, about ₹100. Tomorrow's cart on Blinkit: ghee. Remove any, or say order."]);
    await k.op("set_cart_line", { item: "coriander", qty: 1 });
    expect((await k.reminder("evening")).messages).toEqual(["Tomorrow's cart on Zepto: curd, coriander. Tomorrow's cart on Blinkit: ghee. Remove any, or say order."]);
  });

  it("what a planned meal needs goes on tomorrow's cart, with what it is for, though it was never bought", async () => {
    const k = await start({ regulars: false, history: false });
    // Paneer follows the plan and was never bought: Wednesday's dinner needs it.
    await k.op("set_item", { item: "paneer", follows_plan: true });
    k.plan([{ date: "2026-11-25", slot: "Dinner", dishes: [{ name: "palak paneer", ingredients: [{ item: "paneer", amount: 200, unit: "g" }] }] }]);
    const r = await k.reminder("evening");
    expect(r.added).toEqual([{ app: "zepto", item: "paneer" }]);
    expect(k.rows("order_lines").map((l) => [l.item, l.qty, l.source, l.for_date, l.for_note])).toEqual([["paneer", 1, "meal", TUE, "for Wednesday's dinner"]]);
    expect(r.messages[1]).toBe("Tomorrow's cart on Zepto: paneer. Remove any, or say order.");
    // "We still have paneer": taken off, it is not put on again for that meal.
    await k.op("set_cart_line", { item: "paneer", qty: 0 });
    expect(k.rows("item_events").map((e) => [e.kind, e.date])).toEqual([["removed", TUE]]);
    k.clock(24, 19);
    expect((await k.reminder("evening")).added).toEqual([]);
  });

  it("taking off a line the reminder put on is 'we still have it': recorded, and the next evenings wait one more cycle", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // Eggs: bought every 5 days, three times; runs out 24 Nov.
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-09", "2026-11-14", "2026-11-19"].map((date) => ({ date, items: [{ item: "eggs", pack: "12 pc" }] })) });
    expect((await k.reminder("evening")).added.map((a: any) => a.item)).toEqual(["eggs"]);
    await k.op("set_cart_line", { item: "eggs", qty: 0 });
    expect(item(k, "eggs").run_out).toBe("2026-11-29");
    for (const day of [24, 25, 26]) { k.clock(day, 19); expect((await k.reminder("evening")).added, `${day} Nov`).toEqual([]); }
    k.clock(27, 19);
    expect((await k.reminder("evening")).added.map((a: any) => a.item)).toEqual(["eggs"]);
  });

  // Review Focus 5: a reminder filling the cart of an app whose cart is being ordered.
  it("lines go on a new open cart while the app's cart is being ordered", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const ordering = openCarts(k)[0].id;
    expect((await k.op("order_cart", { app: "zepto" })).order_id).toBe(ordering);
    const r = await k.reminder("evening");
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
    const again = await k.reminder("evening");
    expect(again.added).toEqual([]);
    expect(openCarts(k).flatMap((o) => linesOn(k, o.id))).toEqual([]);
  });

  it("a Saturday with Sunday off has no plan message, only the shopping one", async () => {
    const k = await start();
    k.clock(28, 19);
    const r = await k.reminder("evening");
    expect(r.meals).toEqual([]);
    expect(r.messages).toEqual(["Tomorrow's cart on Zepto: curd, bread, about ₹95. Remove any, or say order."]);
  });

  it("order without asking: tomorrow's cart goes to ordering, and the text says so", async () => {
    const k = await start();
    expect((await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true })).status).toBe(200);
    const r = await k.reminder("evening");
    const cart = k.rows("orders");
    expect(cart.map((o) => [o.app, o.status])).toEqual([["zepto", "ordering"]]);
    expect(linesOn(k, cart[0].id).map((l) => [l.item, l.qty, l.source])).toEqual([["curd", 1, "low"], ["bread", 1, "low"]]);
    expect(r.ordered).toEqual([{ order_id: cart[0].id, app: "zepto", app_name: "Zepto",
      message: "Ordering this now: Mother Dairy curd, Harvest Gold bread, ~₹95 on Zepto" }]);
    expect(r.messages).toEqual([PLAN, "I've ordered curd and bread on Zepto, about ₹95."]);
  });

  it("an app the family has not signed in to: its cart is filled but not marked to copy, and never ordered without asking", async () => {
    const k = await start();
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [], disconnected: ["zepto"] });
    const r = await k.reminder("evening");
    expect(r.carts).toEqual([expect.objectContaining({ app: "zepto", status: "open", sync: false })]);
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const again = await k.reminder("evening");
    expect(again.ordered).toEqual([]);
    expect(k.rows("orders").map((o) => [o.app, o.status])).toEqual([["zepto", "open"]]);
  });

  it("an item goes on by its cycle from the purchases, with nothing confirmed", async () => {
    const k = await start();
    // Milk: two 500 ml packs every day, last bought on Sunday: it runs out today, so tomorrow's is put on. Nobody stated a cycle.
    await k.op("remember_product", { item: "milk", app: "zepto", product_id: "z-milk", name_on_app: "Amul Taaza", pack: "500 ml" });
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-19", "2026-11-20", "2026-11-21", "2026-11-22"].map((date) => ({ date, items: [{ item: "milk", pack: "500 ml", count: 2 }] })) });
    expect(item(k, "milk")).toMatchObject({ confident: 1, lasts_days: 1, usual_amount: 1000, run_out: MON, stated_days: null });
    const r = await k.reminder("evening");
    expect(r.added.map((a: any) => a.item)).toEqual(["curd", "bread", "milk"]);
    expect(k.rows("order_lines").find((l) => l.item === "milk")).toMatchObject({ qty: 2, source: "low", for_date: TUE });
  });

  it("one snoozed or left alone is not put on; one no longer bought drops out", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // Lassi was bought every day in early October and never since: far past its window.
    await k.op("import_order_history", { app: "zepto", orders: ["2026-10-01", "2026-10-02", "2026-10-03"].map((date) => ({ date, items: [{ item: "lassi", pack: "200 ml" }] })) });
    await k.op("set_item", { item: "curd", usual_amount: 400, unit: "g", every_days: 1, snooze_days: 3 });
    await k.op("set_item", { item: "bread", every_days: 1, dont_ask: true });
    expect((await k.reminder("evening")).empty).toBe(true);
    expect(k.rows("order_lines")).toEqual([]);
    // The curd's snooze runs to Thursday, so Friday's is put on that evening.
    k.clock(25, 19);
    expect((await k.reminder("evening")).added).toEqual([]);
    k.clock(26, 19);
    expect((await k.reminder("evening")).added.map((a: any) => a.item)).toEqual(["curd"]);
  });

  it("a cycle the family stated puts an item on once it was bought, until the purchases show their own", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    // "A tray of 30 eggs once a week", with one purchase, 8 days ago: runs out 22 Nov, due for tomorrow.
    await k.op("set_item", { item: "eggs", usual_amount: 30, unit: "pc", every_days: 7 });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 7, usual_amount: 30, run_out: null, confident: 1 });
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-15", items: [{ item: "eggs", pack: "30 pc" }] }] });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 7, run_out: "2026-11-22", confident: 1 });
    expect((await k.reminder("evening")).added.map((a: any) => a.item)).toEqual(["eggs"]);
    // Two more purchases ten days apart: the estimate goes by them now, and the stated cycle stays on the item.
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-05", items: [{ item: "eggs", pack: "30 pc" }] }] });
    expect(item(k, "eggs")).toMatchObject({ lasts_days: 10, stated_days: 7, run_out: "2026-11-25" });
  });

  it("order without asking keeps one order at a time per app: a cart already being ordered leaves the open one open", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const first = (await k.op("order_cart", { app: "zepto" })).order_id;
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const r = await k.reminder("evening");
    expect(k.rows("orders").filter((o) => o.status === "ordering").map((o) => o.id)).toEqual([first]);
    expect(r.ordered).toEqual([]);
    const open = openCarts(k);
    expect(open).toHaveLength(1);
    expect(linesOn(k, open[0].id).map((l) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1]]);
    expect(r.carts.map((c: any) => [c.order_id, c.status])).toEqual([[first, "ordering"], [open[0].id, "open"]]);
    expect(r.messages[1]).toBe("Tomorrow's cart on Zepto: curd, bread, about ₹95. Remove any, or say order.");
    // order_cart still answers the order being placed, through the same function.
    expect(await k.op("order_cart", { app: "zepto" })).toMatchObject({ order_id: first, already: true });
  });

  it("a retry of the reminder that ordered without asking lists the same orders to check out", async () => {
    const k = await start();
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const r = await k.reminder("evening");
    expect(r.ordered).toHaveLength(1);
    expect(r.carts.map((c: any) => [c.order_id, c.status])).toEqual([[r.ordered[0].order_id, "ordering"]]);
    const again = await k.reminder("evening");
    expect(again.ordered).toEqual(r.ordered);
    expect(again.messages).toEqual(r.messages);
    expect(k.rows("orders").map((o) => o.status)).toEqual(["ordering"]);
    // Another reminder does not claim it.
    k.clock(24, 15);
    expect((await k.reminder("afternoon")).ordered).toEqual([]);
  });

  it("dry run changes nothing", async () => {
    const k = await start();
    const tables = ["orders", "order_lines", "items", "item_events"];
    const snap = () => JSON.stringify(tables.map((t) => k.rows(t)));
    const before = snap();
    const dry = buildReminder(k.kit.db as any, k.planner.week, "evening", new Date(at(23, 19)), { dryRun: true });
    expect(snap()).toBe(before);
    expect(dry).toMatchObject({ empty: false, added: [{ item: "curd" }, { item: "bread" }] });
    // The same reminder for real says the same.
    const real = await k.reminder("evening");
    expect(real.messages).toEqual(dry.messages);
    expect(snap()).not.toBe(before);
  });

  it("a dry run with order without asking on changes nothing", async () => {
    const k = await start();
    await k.owner("PATCH", "/api/_app/settings", { order_without_asking: true });
    const snap = () => JSON.stringify(["orders", "order_lines", "items", "item_events"].map((t) => k.rows(t)));
    const before = snap();
    const dry = buildReminder(k.kit.db as any, k.planner.week, "evening", new Date(at(23, 19)), { dryRun: true });
    expect(dry.ordered).toHaveLength(1);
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
    const dry = buildReminder(k.kit.db as any, k.planner.week, "evening", new Date(at(23, 19)), { dryRun: true });
    expect(dry.added.map((a) => a.item)).toEqual(["curd", "bread", "paneer"]);
    expect(snap()).toBe(before);
    const real = await k.reminder("evening");
    expect(real.added.map((a: any) => a.item)).toEqual(["curd", "bread", "paneer"]);
    expect(k.rows("order_lines").find((l) => l.item === "paneer")).toMatchObject({ source: "meal", for_note: "for Wednesday's dinner" });
    expect(item(k, "paneer").run_out).toBe("2026-11-25");
  });

  it("notes are never reminders: no meal, dish or plate note in a reminder (owner, v5-6); the night-before line comes from the dish's prep only (owner, 11 Dec)", async () => {
    const k = await start({ lunch: [{ name: "Rajma", ingredients: [{ item: "rajma", amount: 250, unit: "g" }] }] });
    k.kit.sqlite.run(`UPDATE slot_days SET note = 'soak the rajma tonight', plates = '[{"who":"evani","dishes":["Rajma"],"note":"less spicy"}]' WHERE slot = 'Lunch'`);
    k.kit.sqlite.run(`UPDATE slot_dishes SET note = 'soak overnight'`);
    for (const which of ["evening", "afternoon"] as const) {
      const r = await k.reminder(which);
      expect(r.messages.join("\n\n")).not.toMatch(/soak the rajma tonight|soak overnight|less spicy/i);
      // The prep lines are code's own, from the dish (core/prep.ts), never a note's words.
      expect(r.prep).toEqual(which === "evening" ? ["Tonight: soak the rajma for tomorrow's lunch."] : []);
    }
    // The evening before, the catalog's word for Rajma (soak overnight) is one line; the 15:00 one (tonight) has none.
    expect((await k.reminder("evening")).messages[0]).toContain("Lunch: Rajma\nTonight: soak the rajma for tomorrow's lunch.\n");
    expect((await k.reminder("afternoon")).messages.join("\n")).not.toMatch(/soak/i);
  });

  it("nothing to say is empty", async () => {
    const k = await start({ regulars: false, history: false, plan: false });
    const r = await k.reminder("evening");
    expect(r).toMatchObject({ empty: true, messages: [], meals: [], added: [], cart_items: [], tomorrow: [], ordered: [] });
    // A cart with something on it for tomorrow is something to say.
    await k.op("set_cart_line", { item: "rice", qty: 1 });
    const cart = await k.reminder("evening");
    expect(cart).toMatchObject({ empty: false, messages: ["Tomorrow's cart on Zepto: rice. Remove any, or say order."] });
    // An unknown reminder is refused.
    expect((await k.op("get_reminder", { which: "night" })).code).toBe("APP_REFUSED");
  });
});

describe("the reminder waits for a shop read", () => {
  it("while a read runs, nothing goes on by its cycle; after it, it does", async () => {
    const k = await boot({ now: () => new Date(2026, 11, 11, 19, 2) });
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    await k.op("set_item", { item: "milk", usual_amount: 1, unit: "l", every_days: 1 });
    k.kit.sqlite.query("INSERT INTO shop_reads (id, created_at, updated_at, app, account, state) VALUES ('r1', '2026-12-11', '2026-12-11', 'zepto', '', 'reading')").run();
    expect((await k.op("get_reminder", { which: "evening" })).added).toEqual([]);
    k.kit.sqlite.query("UPDATE shop_reads SET state = 'done' WHERE id = 'r1'").run();
    expect((await k.op("get_reminder", { which: "evening" })).added.map((a: any) => a.item)).toEqual(["milk"]);
  });
});
