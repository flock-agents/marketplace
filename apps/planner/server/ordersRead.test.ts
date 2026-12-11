// The 19:00 reminder reads order history first (live 9 Dec: the run went straight to get_reminder, nothing was read): the
// first get_reminder of a run answers read_orders_first for a connected app not read lately; once read, or on a second call
// (a connector that cannot read), the reminder comes.
import { describe, it, expect, beforeEach } from "bun:test";
import { boot } from "./testkit";
import { _resetOrdersReadForTesting, isReadable, ORDERS_FRESH_MS } from "./ordersRead";
import { REMINDER_PROMPT } from "./routines/reminders";

let t = new Date(2026, 11, 9, 19).getTime();
const start = async (ordersFirst = true) => {
  const k = await boot({ now: () => new Date(t), ordersFirst });
  await k.op("set_shopping_apps", { main: "zepto", fallback: "swiggy-instamart", connected: ["zepto", "swiggy-instamart", "amazon"] });
  return k;
};
const ORDER = { date: "2026-12-01", order_ref: "Z1", items: [{ item: "atta", group: "monthly", product: "Aashirvaad Atta 5 kg" }] };

beforeEach(() => { _resetOrdersReadForTesting(); t = new Date(2026, 11, 9, 19).getTime(); });

describe("get_reminder asks for order history first", () => {
  it("first call: the readable connected apps not read (never Amazon); after reading them, the reminder", async () => {
    const k = await start();
    const first = await k.op("get_reminder", { which: "evening" });
    expect(first.read_orders_first).toEqual(["zepto", "swiggy-instamart"]);
    expect(first.next).toContain("import_order_history");
    await k.op("import_order_history", { app: "zepto", orders: [ORDER] });
    await k.op("import_order_history", { app: "swiggy-instamart", orders: [] });
    const again = await k.op("get_reminder", { which: "evening" });
    expect(again.read_orders_first).toBeUndefined();
    expect(again.messages).toBeDefined();
  });

  it("asked once a run: a second call without reading gets the reminder (a connector that cannot read)", async () => {
    const k = await start();
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toBeDefined();
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toBeUndefined();
  });

  it("orders read within 12 hours count; the next day's run asks again", async () => {
    const k = await start();
    await k.op("import_order_history", { app: "zepto", orders: [ORDER] });
    await k.op("import_order_history", { app: "swiggy-instamart", orders: [] });
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toBeUndefined();
    t += ORDERS_FRESH_MS + 60_000;
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toEqual(["zepto", "swiggy-instamart"]);
  });

  it("off unless the app turns it on; the prompt says what to do with it", async () => {
    const k = await start(false);
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toBeUndefined();
    expect(REMINDER_PROMPT("evening")).toContain("If it answers `read_orders_first`, do step 1 for those apps now, then call it again.");
  });
});

describe("which apps' order history is read", () => {
  it("any app the planner does not know is readable; Amazon is not; the four known ones are", () => {
    expect(isReadable("examplegreens")).toBe(true);
    expect(isReadable("amazon")).toBe(false);
    for (const a of ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket"]) expect(isReadable(a), a).toBe(true);
  });
});
