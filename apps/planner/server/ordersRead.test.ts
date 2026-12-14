// The reminder's order history (live 9 Dec: the run went straight to get_reminder, nothing was read; live 11 Dec: a reminder
// built while a read was still coming in asked about "banana, 44 days ago"). The planner reads the shops itself now
// (shopReads.ts): get_reminder starts a read of each saved shop not read in 12 hours, never asks the agent to read, and leaves
// out its bought-a-while-ago asks while a read runs (reminder.test.ts).
import { describe, it, expect, beforeEach } from "bun:test";
import { boot } from "./testkit";
import { _resetOrdersReadForTesting, isReadable, ORDERS_FRESH_MS } from "./ordersRead";
import { REMINDER_PROMPT } from "./routines/reminders";
import type { ShopPlatform } from "./shopReads";

let t = new Date(2026, 11, 9, 19).getTime();
/** A connection whose list is always empty: each list call is one read. */
const lists: string[] = [];
const shop: ShopPlatform = {
  async exec(_s, tool) { lists.push(tool); return { ok: true, data: { structuredContent: { orders: [] } } }; },
  async wake() { return { ok: false, reason: "no wakes here" }; },
};
const RECIPE = { listTool: "list_orders", pageArg: "page", ordersAt: "orders", idField: "id", dateFrom: { field: "date", as: "iso" } };
const start = async (ordersFirst = true) => {
  const k = await boot({ now: () => new Date(t), ordersFirst, shop });
  await k.op("shop_connected", { app: "examplemart", name: "Example Mart", skill: "mcp-examplemart-1", routine: "r1", how: { kind: "connector", recipe: RECIPE } });
  await k.reads.idle();
  return k;
};

beforeEach(() => { _resetOrdersReadForTesting(); lists.length = 0; t = new Date(2026, 11, 9, 19).getTime(); });

describe("get_reminder and the shops' orders", () => {
  it("never asks the agent to read: a shop read within 12 hours is left; after that, get_reminder starts its read", async () => {
    const k = await start();
    expect(lists).toHaveLength(1);
    const first = await k.op("get_reminder", { which: "evening" });
    expect(first.read_orders_first).toBeUndefined();
    expect(first.messages).toBeDefined();
    await k.reads.idle();
    expect(lists).toHaveLength(1);
    t += ORDERS_FRESH_MS + 60_000;
    expect((await k.op("get_reminder", { which: "evening" })).read_orders_first).toBeUndefined();
    await k.reads.idle();
    expect(lists).toHaveLength(2);
  });

  it("off unless the app turns it on; the prompt never tells the agent to read orders", async () => {
    const k = await start(false);
    t += ORDERS_FRESH_MS + 60_000;
    await k.op("get_reminder", { which: "evening" });
    await k.reads.idle();
    expect(lists).toHaveLength(1);
    expect(REMINDER_PROMPT("evening")).not.toContain("read_orders_first");
    expect(REMINDER_PROMPT("evening")).not.toContain("import_order_history");
  });
});

describe("which apps' order history is read", () => {
  it("any app the planner does not know is readable; Amazon is not; the four known ones are", () => {
    expect(isReadable("examplegreens")).toBe(true);
    expect(isReadable("amazon")).toBe(false);
    for (const a of ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket"]) expect(isReadable(a), a).toBe(true);
  });
});
