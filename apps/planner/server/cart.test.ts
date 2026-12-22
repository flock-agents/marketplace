// Carts: one open cart per app, filled by the agent, the reminder and her taps, every line for a day; ordered only on her yes;
// recorded placed, paid or not paid, and bought only once paid; and the app's real cart kept in step through a debounced
// sync-cart ask (Zepto and Instamart only). Today is pinned: Saturday 21 Nov 2026, noon; a test moves the clock with `at`.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { items as itemsTable } from "./db/schema";
import { eq } from "drizzle-orm";
import { setLine } from "./cart";

const TODAY = "2026-11-21", TOMORROW = "2026-11-22";
const start = async (opts: { askAgent?: (intent: string, payload: object) => Promise<unknown> } = {}) => {
  let t = new Date(2026, 10, 21, 12).getTime();
  const k = await boot({ now: () => new Date(t), askAgent: opts.askAgent });
  await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto", "blinkit"] });
  // The products she buys on Zepto, as the agent remembered them.
  await k.op("remember_product", { item: "curd", app: "zepto", product_id: "z-curd", name_on_app: "Mother Dairy curd", pack: "400 g", price: 50 });
  await k.op("remember_product", { item: "bread", app: "zepto", product_id: "z-bread", name_on_app: "Harvest Gold bread", pack: "400 g", price: 45 });
  /** Move the clock on by minutes. */
  const at = (minutes: number) => { t += minutes * 60_000; };
  return Object.assign(k, { at });
};
type K = Awaited<ReturnType<typeof start>>;

const carts = async (k: K, app?: string) => (await k.owner("GET", `/api/carts${app ? `?app=${app}` : ""}`)).body.carts as any[];
const cartOf = async (k: K, app: string) => (await carts(k)).find((c) => c.app === app && c.status === "open");
const lineId = async (k: K, app: string, item: string) => (await cartOf(k, app)).lines.find((l: any) => l.item === item).id as string;
const item = (k: K, name: string) => k.rows("items").find((i) => i.item === name);
const order = (k: K, id: string) => k.rows("orders").find((o) => o.id === id);
/** The item's events but the "it ran out" a hand add writes (those are tested on their own). */
const evs = (k: K) => k.rows("item_events").filter((e) => e.kind !== "out");
/** Curd and bread on the Zepto cart, as the agent puts them (an agent's own edit never asks). */
const fill = async (k: K) => {
  await k.op("set_cart_line", { item: "curd", qty: 1 });
  await k.op("set_cart_line", { item: "bread", qty: 1 });
  return (await cartOf(k, "zepto")).order_id as string;
};
/** Fill, order and record the Zepto cart as placed. */
const placed = async (k: K, extra: object = {}) => {
  const id = await fill(k);
  await k.owner("POST", "/api/carts/zepto/order", {});
  expect(await k.op("record_order", { order_id: id, placed: true, ...extra })).toMatchObject({ order: { status: "placed" } });
  return id;
};

describe("one open cart per app", () => {
  it("each app has one open cart; an item's line goes to the app she buys it on, else the main app", async () => {
    const k = await start();
    // Ghee is bought on Blinkit (connected), salt on BigBasket (not connected).
    await k.op("import_order_history", { app: "blinkit", orders: [{ date: "2026-11-10", items: [{ item: "ghee", product: "Amul Ghee", pack: "1 l" }] }] });
    await k.op("import_order_history", { app: "bigbasket", orders: [{ date: "2026-11-10", items: [{ item: "salt", pack: "1 kg" }] }] });
    for (const it of ["curd", "bread", "ghee", "salt", "eggs"]) {
      const r = await k.op("set_cart_line", { item: it, qty: 1 });
      expect(r.error, it).toBeUndefined();
    }
    const open = k.rows("orders").filter((o) => o.status === "open");
    expect(open.map((o) => o.app).sort()).toEqual(["zepto", "zomato-blinkit"]);
    const zepto = await cartOf(k, "zepto"), blinkit = await cartOf(k, "zomato-blinkit");
    expect(zepto.lines.map((l: any) => l.item)).toEqual(["curd", "bread", "salt", "eggs"]);
    expect(blinkit.lines.map((l: any) => l.item)).toEqual(["ghee"]);
    // A remembered product fills the line; the cart's name and sync are shown.
    expect(zepto.lines[0]).toMatchObject({ product_id: "z-curd", name_on_app: "Mother Dairy curd", pack: "400 g", price: 50, qty: 1, source: "added" });
    expect(zepto).toMatchObject({ app_name: "Zepto", status: "open", sync_state: "pending", building_at_order: false });
    // The same item again changes its line; get_cart takes an app by name.
    await k.op("set_cart_line", { item: "Curd", qty: 3 });
    expect((await cartOf(k, "zepto")).lines.filter((l: any) => l.item === "curd").map((l: any) => l.qty)).toEqual([3]);
    expect((await k.op("get_cart", { app: "Blinkit" })).carts.map((c: any) => c.app)).toEqual(["zomato-blinkit"]);
    // qty 0 takes a line off, whatever put it there; one not on the cart is nothing. No line is ever kept at 0.
    await k.op("set_cart_line", { item: "eggs", qty: 0 });
    await k.op("set_cart_line", { item: "onion", qty: 0, source: "low" });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty])).toEqual([["curd", 3], ["bread", 1], ["salt", 1]]);
    // Every line she adds is for tomorrow.
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.for_date)).toEqual([TOMORROW, TOMORROW, TOMORROW]);
    // An app named on the line wins, and Amazon has a cart that is built when she orders.
    await k.op("set_cart_line", { item: "rice", qty: 1, app: "amazon" });
    expect(await cartOf(k, "amazon")).toMatchObject({ app_name: "Amazon Fresh", sync_state: "building_at_order", building_at_order: true });
    expect(k.rows("orders").filter((o) => o.status === "open")).toHaveLength(3);
    expect((await k.op("set_cart_line", { item: "rice", qty: 1, app: "dmart" })).code).toBe("APP_REFUSED");
  });

  it("a line for a subscribed item is refused", async () => {
    const k = await start();
    await k.op("set_subscription", { item: "milk", source: "Country Delight", active: true });
    const r = await k.op("set_cart_line", { item: "Milk", qty: 2 });
    expect(r.code).toBe("SUBSCRIPTION");
    expect(r.error).toContain("Country Delight");
    expect(k.rows("order_lines")).toEqual([]);
  });
});

describe("ordering", () => {
  it("order_cart applies the page's picks, moves the cart to ordering and says what it will order", async () => {
    const k = await start();
    const id = await fill(k);
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    const picks = [{ line_id: await lineId(k, "zepto", "curd"), qty: 1 }, { line_id: await lineId(k, "zepto", "bread"), qty: 1 }];
    const r = (await k.owner("POST", "/api/carts/zepto/order", { picks })).body;
    // What is being ordered: each line's name and quantity, exact, and about what it costs. No sentence to send.
    expect(r).toMatchObject({ order_id: id, app: "zepto", app_name: "Zepto", total_estimate: 95 });
    expect(r.lines.map((l: any) => [l.item, l.name_on_app, l.qty, l.price_estimate])).toEqual([["curd", "Mother Dairy curd", 1, 50], ["bread", "Harvest Gold bread", 1, 45]]);
    expect("message" in r).toBe(false);
    // Eggs, not picked, are taken off.
    expect(k.rows("order_lines").map((l) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1]]);
    expect(order(k, id)).toMatchObject({ status: "ordering" });
    expect(order(k, id).ordering_at).toBeTruthy();
    expect((await carts(k)).map((c) => [c.app, c.status])).toEqual([["zepto", "ordering"]]);
    // The agent asking again gets the same order; an app with nothing on its cart is refused.
    expect(await k.op("order_cart", { app: "Zepto" })).toMatchObject({ order_id: id, app: "zepto" });
    expect((await k.owner("POST", "/api/carts/blinkit/order", {})).status).toBe(409);
  });

  // Review Focus 5.
  it("a line added while a cart is ordering goes to a new open cart of that app", async () => {
    const k = await start();
    const id = await fill(k);
    await k.owner("POST", "/api/carts/zepto/order", {});
    // The agent from a conversation, and the reminder (setLine), while Zepto's cart is being ordered.
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    setLine(k.kit.db, { item: "milk", qty: 1, source: "everyday", for_date: "2026-11-22" }, "app");
    const fresh = await cartOf(k, "zepto");
    expect(fresh.order_id).not.toBe(id);
    expect(fresh.lines.map((l: any) => l.item)).toEqual(["eggs", "milk"]);
    expect(k.rows("order_lines").filter((l) => l.order_id === id).map((l) => l.item)).toEqual(["curd", "bread"]);
    // "Remove the bread" from the agent mid-checkout takes it off the order being placed.
    await k.op("set_cart_line", { item: "bread", qty: 0 });
    expect(k.rows("order_lines").filter((l) => l.order_id === id).map((l) => l.item)).toEqual(["curd"]);
    // Paying for it records curd only; the new open cart is untouched.
    await k.op("record_order", { order_id: id, placed: true });
    expect(evs(k)).toEqual([]);
    await k.op("record_order", { order_id: id, paid: true });
    expect(evs(k).map((e) => item(k, "curd").id === e.item_id)).toEqual([true]);
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["eggs", "milk"]);
  });

  it("placed buys nothing yet; paid makes each line a purchase on its delivery day, and the items' cycles restart", async () => {
    const k = await start();
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-01", items: [{ item: "curd", product: "Mother Dairy curd", product_id: "z-curd", pack: "400 g", price: 50 }] }] });
    const id = await fill(k);
    await k.owner("POST", "/api/carts/zepto/order", {});
    const r = await k.op("record_order", { order_id: id, placed: true, total: 97 });
    expect(r.order).toMatchObject({ order_id: id, status: "placed", total: 97 });
    expect(order(k, id).placed_at).toBeTruthy();
    expect(evs(k).filter((e) => e.order_id === id)).toEqual([]);
    expect(item(k, "curd").last_bought).toBe("2026-11-01");
    expect(item(k, "bread").last_bought).toBeNull();
    // Paid: each line is bought, dated by the day it is delivered (tomorrow).
    expect((await k.op("record_order", { order_id: id, paid: true })).order).toMatchObject({ status: "paid" });
    const bought = evs(k).filter((e) => e.order_id === id);
    expect(bought.map((e) => [e.kind, e.date, e.app, e.product, e.product_id, e.amount, e.count, e.price])).toEqual([
      ["purchase", TOMORROW, "zepto", "Mother Dairy curd", "z-curd", 400, 1, 50], ["purchase", TOMORROW, "zepto", "Harvest Gold bread", "z-bread", 400, 1, 45]]);
    expect(item(k, "curd")).toMatchObject({ last_bought: TOMORROW });
    expect(item(k, "bread")).toMatchObject({ last_bought: TOMORROW, unit: "g" });
    // Recorded placed or paid again: nothing doubles.
    await k.op("record_order", { order_id: id, placed: true });
    await k.op("record_order", { order_id: id, paid: true });
    expect(evs(k).filter((e) => e.order_id === id)).toHaveLength(2);
    // An open cart is not placed: it is ordered first.
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    expect((await k.op("record_order", { order_id: (await cartOf(k, "zepto")).order_id, placed: true })).status).toBe(409);
    expect((await k.op("record_order", { order_id: "nope", placed: true })).status).toBe(404);
    expect((await k.op("record_order", { order_id: id })).code).toBe("APP_REFUSED");
  });

  // Review Focus 1.
  it("an order placed and then read from the shop's history is marked paid, and is one purchase per line", async () => {
    const k = await start();
    const history = { app: "zepto", orders: [{ date: TODAY, order_ref: "Z9", items: [
      { item: "curd", product: "Mother Dairy curd", product_id: "z-curd", pack: "400 g" }, { item: "bread", product: "Harvest Gold bread", product_id: "z-bread", pack: "400 g" }] }] };
    // With its ref when placed: nothing bought until the history shows it.
    const id = await placed(k, { app_order_ref: "Z9" });
    expect(evs(k)).toEqual([]);
    expect(await k.op("import_order_history", history)).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(order(k, id)).toMatchObject({ status: "paid", app_order_ref: "Z9" });
    expect(evs(k).map((e) => [e.order_ref, e.order_id, e.date])).toEqual([["Z9", id, TOMORROW], ["Z9", id, TOMORROW]]);
    // Read again: nothing more.
    expect(await k.op("import_order_history", history)).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(evs(k)).toHaveLength(2);

    // Ref-less when placed, the ref told by a later record_order: kept on the order, and the history finds it by the ref.
    const k2 = await start();
    const id2 = await placed(k2);
    await k2.op("record_order", { order_id: id2, app_order_ref: "Z9" });
    expect(order(k2, id2).app_order_ref).toBe("Z9");
    expect(await k2.op("import_order_history", history)).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(evs(k2).map((e) => e.order_ref)).toEqual(["Z9", "Z9"]);
    expect(order(k2, id2).status).toBe("paid");

    // Ref-less when placed and never told: the history order of that day with its items is it, and teaches the ref.
    const k3 = await start();
    const id3 = await placed(k3);
    expect(await k3.op("import_order_history", history)).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(order(k3, id3)).toMatchObject({ status: "paid", app_order_ref: "Z9" });
    expect(evs(k3).map((e) => e.order_ref)).toEqual(["Z9", "Z9"]);
  });

  // Review Focus 4.
  it("not paid: nothing bought, its lines back on the open cart; paid late, the purchases are recorded and they come off again", async () => {
    const k = await start();
    const id = await placed(k);
    // Something she put on the new cart herself meanwhile.
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    const r = await k.op("record_order", { order_id: id, paid: false });
    expect(r.order).toMatchObject({ status: "not_paid" });
    expect(r.taken_off).toBeUndefined();
    expect(evs(k)).toEqual([]);
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty, l.source])).toEqual([["eggs", 1, "added"], ["curd", 1, "added"], ["bread", 1, "added"]]);
    // Not paid twice changes nothing.
    await k.op("record_order", { order_id: id, paid: false });
    expect((await cartOf(k, "zepto")).lines).toHaveLength(3);
    // Paid after all, the next morning: bought then, each on its delivery day; her cart is as it was.
    k.at(20 * 60);
    expect((await k.op("record_order", { order_id: id, paid: true })).order).toMatchObject({ status: "paid" });
    expect(order(k, id).paid_at).toBeTruthy();
    expect(evs(k).map((e) => [e.kind, e.date, e.order_id])).toEqual([["purchase", TOMORROW, id], ["purchase", TOMORROW, id]]);
    expect(item(k, "curd").last_bought).toBe(TOMORROW);
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["eggs"]);
    // A paid order cannot become not paid.
    expect((await k.op("record_order", { order_id: id, paid: false })).status).toBe(409);
  });

  it("an order recorded not paid that shows in the shop's history was paid: marked so, and bought once", async () => {
    const k = await start();
    const id = await placed(k, { app_order_ref: "Z1" });
    await k.op("record_order", { order_id: id, paid: false });
    const history = { app: "zepto", orders: [{ date: TODAY, order_ref: "Z1", items: [
      { item: "curd", product: "Mother Dairy curd", pack: "400 g" }, { item: "bread", product: "Harvest Gold bread", pack: "400 g" }] }] };
    expect(await k.op("import_order_history", history)).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(order(k, id).status).toBe("paid");
    expect(evs(k).map((e) => [e.order_ref, e.order_id])).toEqual([["Z1", id], ["Z1", id]]);
    expect(item(k, "curd").last_bought).toBe(TOMORROW);
    // The agent then records it paid too: nothing more.
    await k.op("record_order", { order_id: id, paid: true });
    expect(evs(k)).toHaveLength(2);
  });

  // Final review I1 (b): an order recorded without its ref, then the app's history names the product another way.
  it("an app order recorded without a ref and its history copy under another product name are one purchase", async () => {
    const k = await start();
    await placed(k);   // the history marks it paid
    const r = await k.op("import_order_history", { app: "zepto", orders: [{ date: TODAY, order_ref: "Z5", items: [
      { item: "curd", product: "Curd 400g" }, { item: "bread", product: "Bread" }] }] });
    expect(r).toMatchObject({ recorded: 0, duplicates: 2 });
    expect(evs(k).map((e) => e.order_ref)).toEqual(["Z5", "Z5"]);
    // Another order the same day, with its own ref, is another purchase.
    expect(await k.op("import_order_history", { app: "zepto", orders: [{ date: TODAY, order_ref: "Z6", items: [{ item: "curd", product: "Curd 400g" }] }] }))
      .toMatchObject({ recorded: 1, duplicates: 0 });
    // A history copy on another date is not this order.
    expect(await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-20", order_ref: "Z4", items: [{ item: "bread", product: "Bread" }] }] }))
      .toMatchObject({ recorded: 1 });
  });

  it("cancel_order on an ordering cart puts it back to open; on a placed one it is not paid", async () => {
    const k = await start();
    const id = await fill(k);
    await k.owner("POST", "/api/carts/zepto/order", {});
    // A line added meanwhile went to a new open cart: cancelling brings both together again, as one open cart.
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty])).toEqual([["eggs", 1]]);
    expect(await k.op("cancel_order", { order_id: id })).toMatchObject({ order: { order_id: id, status: "open" } });
    expect(k.rows("orders").map((o) => [o.app, o.status])).toEqual([["zepto", "open"]]);
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1], ["eggs", 1]]);
    expect(order(k, id).ordering_at).toBeNull();
    // An open cart cannot be cancelled.
    expect((await k.op("cancel_order", { order_id: id })).status).toBe(409);
    // A placed one: not paid; nothing was bought, and its lines go back on the open cart, without a word.
    await k.owner("POST", "/api/carts/zepto/order", {});
    await k.op("record_order", { order_id: id, placed: true });
    expect((await k.op("cancel_order", { order_id: id })).order).toMatchObject({ status: "not_paid" });
    expect(evs(k)).toEqual([]);
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty])).toEqual([["curd", 1], ["bread", 1], ["eggs", 1]]);
    expect(k.rows("order_lines").filter((l) => l.rolled_from === id)).toHaveLength(3);
    // The Orders tab lists it.
    const orders = (await k.owner("GET", `/api/orders?from=${TODAY}`)).body.orders;
    expect(orders.map((o: any) => [o.order_id, o.status, o.app_name])).toEqual([[id, "not_paid", "Zepto"]]);
    expect((await k.owner("GET", "/api/orders?from=2026-11-22")).body.orders).toEqual([]);
  });
});

describe("the app's real cart, kept in step", () => {
  it("sync_cart stores the app's prices, total and free-delivery gap, and marks lines it does not have", async () => {
    const k = await start();
    const id = await fill(k);
    const r = await k.op("sync_cart", { order_id: id, lines: [{ product_id: "z-curd", qty: 1, price: 52 }, { product_id: "z-bread", qty: 1, in_stock: false }],
      total: 97, delivery_gap: 102, outside_lines: [{ name: "Lay's Magic Masala", qty: 1 }] });
    expect(r.error).toBeUndefined();
    const c = await cartOf(k, "zepto");
    expect(c).toMatchObject({ total: 97, delivery_gap: 102, sync_state: "in_step", outside_lines: [{ name: "Lay's Magic Masala", qty: 1 }] });
    expect(c.synced_at).toBeTruthy();
    expect(c.lines.map((l: any) => [l.item, l.price, l.for_note])).toEqual([["curd", 52, null], ["bread", 45, "not on Zepto today"]]);
    // Back in stock the next time: the note goes.
    await k.op("sync_cart", { order_id: id, lines: [{ product_id: "z-bread", qty: 1 }] });
    expect((await cartOf(k, "zepto")).lines[1].for_note).toBeNull();
    expect((await k.op("sync_cart", { order_id: "nope", lines: [] })).status).toBe(404);
    expect((await k.op("sync_cart", { order_id: id, lines: [{ qty: 1 }] })).code).toBe("APP_REFUSED");
  });

  it("the Cart page's refresh asks the agent once per stale cart, and not again while that ask is in flight; only Zepto and Instamart", async () => {
    const k = await start({ askAgent: async () => ({ ok: true, data: { sessionId: "s1", reused: false } }) });
    const id = await fill(k);
    await k.op("set_cart_line", { item: "ghee", qty: 1, app: "blinkit" });
    await k.op("set_cart_line", { item: "rice", qty: 1, app: "amazon" });
    // Blinkit and Amazon carts are built when she orders: never copied before.
    expect(await cartOf(k, "zomato-blinkit")).toMatchObject({ sync_state: "building_at_order", building_at_order: true });
    k.at(1);
    expect(k.asked).toEqual([]);
    expect((await k.owner("POST", "/api/carts/refresh", {})).body).toEqual({ asked: ["zepto"] });
    expect(k.asked.map((a) => a.intent)).toEqual(["sync-cart"]);
    expect(k.asked[0].payload).toEqual({ order_id: id, app: "zepto", lines: [
      { item: "curd", product_id: "z-curd", name_on_app: "Mother Dairy curd", qty: 1 }, { item: "bread", product_id: "z-bread", name_on_app: "Harvest Gold bread", qty: 1 }] });
    // The page opened again while that ask is in flight: nothing.
    expect((await k.owner("POST", "/api/carts/refresh", {})).body).toEqual({ asked: [] });
    expect(k.asked).toHaveLength(1);
    // The session it started is kept, and the next ask goes to it. An ask unanswered past the cooldown counts as lost.
    expect(k.rows("house")[0].sync_session_id).toBe("s1");
    k.at(31);
    expect((await k.owner("POST", "/api/carts/refresh", {})).body.asked).toEqual(["zepto"]);
    expect(k.asked.map((a: any) => [a.payload.app, a.payload.reuseSessionId])).toEqual([["zepto", undefined], ["zepto", "s1"]]);
  });

  it("a cart of an app the family has not signed in to is kept, and never copied: no ask on an edit or when the page opens", async () => {
    const k = await start({ askAgent: async () => ({ ok: true, data: { sessionId: "s1" } }) });
    // The main app chosen, nothing signed in to yet.
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [], disconnected: ["zepto", "zomato-blinkit"] });
    await fill(k);
    expect(await cartOf(k, "zepto")).toMatchObject({ connected: false, status: "open" });
    await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: await lineId(k, "zepto", "curd"), qty: 2 }] });
    k.settle();
    expect((await k.owner("POST", "/api/carts/refresh", {})).body).toEqual({ asked: [] });
    expect(k.asked).toEqual([]);
    // Signed in: the next time the page opens the cart is copied.
    await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] });
    expect((await cartOf(k, "zepto")).connected).toBe(true);
    expect((await k.owner("POST", "/api/carts/refresh", {})).body).toEqual({ asked: ["zepto"] });
  });

  it("five page edits to one app's cart are one ask, after the last edit; a Blinkit cart's edits never ask", async () => {
    const k = await start();
    await fill(k);
    await k.op("set_cart_line", { item: "ghee", qty: 1, app: "blinkit" });
    // The agent's own edits never ask.
    expect(k.pending()).toBe(false);
    const curd = await lineId(k, "zepto", "curd"), bread = await lineId(k, "zepto", "bread");
    for (const qty of [1, 2, 3, 2, 1]) {
      const r = await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty }] });
      expect(r.status).toBe(200);
    }
    expect(k.asked).toHaveLength(0);           // still waiting
    expect((await cartOf(k, "zepto")).sync_state).toBe("pending");
    k.settle("sync:zepto");
    expect(k.asked).toHaveLength(1);
    expect((k.asked[0].payload as any).lines.find((l: any) => l.item === "curd").qty).toBe(1);
    // Bread was not in the picks: it is taken off, so the app's cart holds only curd.
    expect((k.asked[0].payload as any).lines.map((l: any) => l.item)).toEqual(["curd"]);
    expect(k.rows("order_lines").find((l) => l.id === bread)).toBeUndefined();
    const ghee = await lineId(k, "zomato-blinkit", "ghee");
    await k.owner("POST", "/api/carts/blinkit/picks", { picks: [{ line_id: ghee, qty: 2 }] });
    k.settle();
    expect(k.asked.map((a: any) => a.payload.app)).toEqual(["zepto"]);
    expect((await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: -1 }] })).status).toBe(400);
  });

  it("an edit while an ask is in flight waits for its sync_cart, then asks once more", async () => {
    const k = await start();
    const id = await fill(k);
    const curd = await lineId(k, "zepto", "curd");
    await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: 2 }] });
    k.settle("sync:zepto");
    expect(k.asked).toHaveLength(1);
    k.at(1);
    await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: 3 }] });
    k.settle("sync:zepto");
    expect(k.asked).toHaveLength(1);            // the first ask is still in flight
    expect((await cartOf(k, "zepto")).sync_state).toBe("pending");
    // Its answer is for the cart as it was: still pending, and one more ask goes out with the newest lines.
    k.at(1);
    await k.op("sync_cart", { order_id: id, lines: [{ product_id: "z-curd", qty: 2 }], total: 100 });
    expect((await cartOf(k, "zepto")).sync_state).toBe("pending");
    expect(k.pending("sync:zepto")).toBe(true);
    k.settle("sync:zepto");
    expect(k.asked).toHaveLength(2);
    expect((k.asked[1].payload as any).lines.find((l: any) => l.item === "curd").qty).toBe(3);
    // Its answer finds the cart unchanged: in step, and nothing more is asked.
    k.at(1);
    await k.op("sync_cart", { order_id: id, lines: [{ product_id: "z-curd", qty: 3 }], total: 150 });
    expect((await cartOf(k, "zepto")).sync_state).toBe("in_step");
    expect(k.pending()).toBe(false);
  });

  it("ordering drops a waiting ask; Amazon's cart edits never ask", async () => {
    const k = await start();
    await fill(k);
    const curd = await lineId(k, "zepto", "curd");
    await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: 2 }] });
    expect(k.pending("sync:zepto")).toBe(true);
    await k.owner("POST", "/api/carts/zepto/order", { picks: [{ line_id: curd, qty: 2 }] });
    expect(k.pending("sync:zepto")).toBe(false);
    k.settle();
    expect(k.asked).toEqual([]);
    expect(k.rows("order_lines").find((l) => l.id === curd).qty).toBe(2);
    // Amazon: the cart is built when she orders.
    await k.op("set_cart_line", { item: "rice", qty: 1, app: "amazon" });
    const rice = await lineId(k, "amazon", "rice");
    expect((await k.owner("POST", "/api/carts/amazon/picks", { picks: [{ line_id: rice, qty: 2 }] })).status).toBe(200);
    k.settle();
    expect(k.asked).toEqual([]);
    expect(await cartOf(k, "amazon")).toMatchObject({ sync_state: "building_at_order" });
    expect((await k.owner("POST", "/api/carts/refresh", {})).body).toEqual({ asked: [] });
  });

  it("picks on a cart that is no longer open are refused (409)", async () => {
    const k = await start();
    const id = await fill(k);
    const curd = await lineId(k, "zepto", "curd");
    await k.owner("POST", "/api/carts/zepto/order", {});
    expect((await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: 3 }] })).status).toBe(409);
    expect(k.rows("order_lines").find((l) => l.id === curd).qty).toBe(1);
    expect(order(k, id).status).toBe("ordering");
    expect((await k.owner("POST", "/api/carts/blinkit/picks", { picks: [] })).status).toBe(409);
    expect(k.pending()).toBe(false);
  });
});

describe("review fixes, round 1", () => {
  // Review Focus 1, the other way: two real orders are never one purchase.
  it("two paid orders of one product the same day are two purchases; one not paid records nothing", async () => {
    const k = await start();
    const a = await placed(k);
    await k.op("record_order", { order_id: a, paid: true });
    await k.op("set_cart_line", { item: "curd", qty: 1 });
    const b = (await cartOf(k, "zepto")).order_id;
    await k.owner("POST", "/api/carts/zepto/order", {});
    await k.op("record_order", { order_id: b, placed: true });
    const curd = () => evs(k).filter((e) => e.item_id === item(k, "curd").id).map((e) => [e.order_id, e.date]);
    expect(curd()).toEqual([[a, TOMORROW]]);
    await k.op("record_order", { order_id: b, paid: false });
    expect(curd()).toEqual([[a, TOMORROW]]);
    // A ref-less history copy of that day's curd is the paid one, never a second.
    expect(await k.op("import_order_history", { app: "zepto", orders: [{ date: TODAY, items: [{ item: "curd", product: "Mother Dairy curd", product_id: "z-curd", pack: "400 g" }] }] }))
      .toMatchObject({ recorded: 0, duplicates: 1 });
    expect(order(k, b).status).toBe("not_paid");
  });

  // Review Focus 5: the agent only takes off or lowers a line of the cart being ordered.
  it("the agent cannot raise a line on the cart being ordered: more goes to the open cart; less is taken off the order", async () => {
    const k = await start();
    const id = await fill(k);
    await k.op("set_cart_line", { item: "curd", qty: 2 });
    await k.owner("POST", "/api/carts/zepto/order", {});
    const curdOn = (orderId: string) => k.rows("order_lines").find((l) => l.order_id === orderId && l.item === "curd")?.qty;
    await k.op("set_cart_line", { item: "curd", qty: 3 });
    const open = (await cartOf(k, "zepto")).order_id;
    expect(open).not.toBe(id);
    expect([curdOn(id), curdOn(open)]).toEqual([2, 3]);
    await k.op("set_cart_line", { item: "curd", qty: 1 });
    expect([curdOn(id), curdOn(open)]).toEqual([1, 3]);
  });

  // Controller ruling T5-R4: a line the page never showed is never zeroed by her taps or ordered by her Order.
  it("picks and Order with seen leave a line added since the page loaded alone; Order moves it to a new open cart", async () => {
    const k = await start();
    const id = await fill(k);
    const curd = await lineId(k, "zepto", "curd"), bread = await lineId(k, "zepto", "bread");
    const seen = [curd, bread];
    // The reminder adds eggs after the page loaded.
    await k.op("set_cart_line", { item: "eggs", qty: 1 });
    const eggs = await lineId(k, "zepto", "eggs");
    await k.owner("POST", "/api/carts/zepto/picks", { picks: [{ line_id: curd, qty: 2 }], seen });
    expect(k.rows("order_lines").map((l) => [l.item, l.qty])).toEqual([["curd", 2], ["eggs", 1]]);
    expect((await k.owner("POST", "/api/carts/zepto/picks", { picks: [], seen: "all" })).status).toBe(400);
    // Order with only unseen lines picked-up is empty for her.
    expect((await k.owner("POST", "/api/carts/zepto/order", { picks: [], seen })).status).toBe(409);
    const r = (await k.owner("POST", "/api/carts/zepto/order", { picks: [{ line_id: curd, qty: 2 }], seen })).body;
    expect(r.lines.map((l: any) => [l.item, l.qty])).toEqual([["curd", 2]]);
    expect(k.rows("order_lines").filter((l) => l.order_id === id).map((l) => [l.item, l.qty])).toEqual([["curd", 2]]);
    const fresh = await cartOf(k, "zepto");
    expect(fresh.order_id).not.toBe(id);
    expect(fresh.lines.map((l: any) => [l.id, l.qty])).toEqual([[eggs, 1]]);
    // Without seen (the agent's order_cart) every line not picked is taken off.
    await k.op("set_cart_line", { item: "salt", qty: 1 });
    expect(await k.op("record_order", { order_id: id, placed: true })).toMatchObject({ order: { status: "placed" } });
    await k.owner("POST", "/api/carts/zepto/order", { picks: [{ line_id: eggs, qty: 1 }] });
    expect(k.rows("order_lines").filter((l) => l.order_id === fresh.order_id).map((l) => [l.item, l.qty])).toEqual([["eggs", 1]]);
  });
});

describe("dated lines", () => {
  it("a line she adds is for tomorrow; one given a day keeps it; a line needs a day", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "curd", qty: 1 });
    await k.op("set_cart_line", { item: "bread", qty: 1, for_date: "2026-11-24" });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.for_date])).toEqual([["curd", TOMORROW], ["bread", "2026-11-24"]]);
    // Changing its qty keeps its day.
    await k.op("set_cart_line", { item: "bread", qty: 2 });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => [l.item, l.qty, l.for_date])).toEqual([["curd", 1, TOMORROW], ["bread", 2, "2026-11-24"]]);
    // The app's own door refuses a new line with no day.
    expect(() => setLine(k.kit.db, { item: "eggs", qty: 1, source: "low" }, "app")).toThrow("for_date");
  });

  it("a line is kept until it is ordered; a meal's need goes once its meal is over, without a word", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "curd", qty: 1 });                              // for 22 Nov
    setLine(k.kit.db, { item: "dosa batter", qty: 1, source: "meal", for_note: "for Sunday's breakfast", for_date: TOMORROW, meal_date: "2026-11-23" }, "app");
    k.at(23 * 60);                                                                      // 22 Nov, 11 am
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["curd", "dosa batter"]);
    k.at(14 * 60);                                                                      // 23 Nov, 1 am: the batter's meal is today
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["curd", "dosa batter"]);
    k.at(24 * 60);                                                                      // 24 Nov: its meal is over
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["curd"]);
    // Gone, not taken off: nothing is learned from it.
    expect(evs(k)).toEqual([]);
    // Days later the curd is still ordered, and bought on the day it is paid.
    k.at(3 * 24 * 60);                                                                  // 27 Nov
    const id = (await cartOf(k, "zepto")).order_id;
    expect((await k.owner("POST", "/api/carts/zepto/order", {})).status).toBe(200);
    await k.op("record_order", { order_id: id, placed: true });
    await k.op("record_order", { order_id: id, paid: true });
    expect(evs(k).map((e) => [e.kind, e.date])).toEqual([["purchase", "2026-11-27"]]);
  });

  it("adding by hand is 'it ran out': due today, and the next purchase restocks whatever its size; taking it off undoes it", async () => {
    const k = await start();
    // Milk, a litre every two days, bought three times: due on 25 Nov.
    await k.op("import_order_history", { app: "zepto", orders: ["2026-11-15", "2026-11-17", "2026-11-19"].map((date) => ({ date, items: [{ item: "milk", product: "Amul milk", pack: "1 l" }] })) });
    expect(item(k, "milk").run_out).toBe("2026-11-21");
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-21", items: [{ item: "milk", product: "Amul milk", pack: "1 l" }] }] });
    expect(item(k, "milk").run_out).toBe("2026-11-23");
    // "Add milk": it ran out today.
    await k.op("set_cart_line", { item: "milk", qty: 1 });
    expect(k.rows("item_events").filter((e) => e.kind === "out").map((e) => e.date)).toEqual([TODAY]);
    expect(item(k, "milk").run_out).toBe(TODAY);
    // Taken off again: as if never added.
    await k.op("set_cart_line", { item: "milk", qty: 0 });
    expect(k.rows("item_events").filter((e) => e.kind === "out")).toEqual([]);
    expect(item(k, "milk").run_out).toBe("2026-11-23");
    // Added again and bought as half a litre: a restock all the same (no top-up), from its delivery day.
    await k.op("set_cart_line", { item: "milk", qty: 1, pack: "500 ml" });
    const id = (await cartOf(k, "zepto")).order_id;
    await k.owner("POST", "/api/carts/zepto/order", {});
    await k.op("record_order", { order_id: id, placed: true });
    await k.op("record_order", { order_id: id, paid: true });
    expect(item(k, "milk").last_bought).toBe(TOMORROW);
    expect(item(k, "milk").usual_amount).toBe(1000);
  });

  it("an item bought another way comes off the cart: in the shop's history, or bought outside", async () => {
    const k = await start();
    await k.op("set_cart_line", { item: "onions", qty: 1 });
    await k.op("set_cart_line", { item: "bread", qty: 1 });
    // An older order of onions in the history says nothing about today's line.
    await k.op("import_order_history", { app: "zepto", orders: [{ date: "2026-11-10", items: [{ item: "onions", product: "Onion 1 kg", pack: "1 kg" }] }] });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["onions", "bread"]);
    await k.op("import_order_history", { app: "zepto", orders: [{ date: TODAY, items: [{ item: "onions", product: "Onion 1 kg", pack: "1 kg" }] }] });
    expect((await cartOf(k, "zepto")).lines.map((l: any) => l.item)).toEqual(["bread"]);
    await k.op("record_bought_outside", { item: "bread" });
    expect((await cartOf(k, "zepto")).lines).toEqual([]);
  });

  it("taking off a line the app put there is 'we still have it': the item waits one more cycle; one she added is undone", async () => {
    const k = await start();
    // Milk every day, half a litre: the app puts it on for tomorrow.
    await k.op("set_item", { item: "milk", usual_amount: 500, unit: "ml", every_days: 1 });
    setLine(k.kit.db, { item: "milk", qty: 1, source: "low", for_date: TOMORROW }, "app");
    await k.op("set_cart_line", { item: "curd", qty: 1 });
    await k.op("set_cart_line", { item: "milk", qty: 0 });
    await k.op("set_cart_line", { item: "curd", qty: 0 });
    expect(k.rows("order_lines")).toEqual([]);
    expect(evs(k).map((e) => [e.item_id === item(k, "milk").id, e.kind, e.date])).toEqual([[true, "removed", TOMORROW]]);
    expect(item(k, "milk").run_out).toBe("2026-11-23");
    // The item page lists it.
    const page = (await k.owner("GET", `/api/items/${item(k, "milk").id}`)).body;
    expect(page.events.map((e: any) => e.what)).toContain("Taken off the cart: still had it");
  });
});
