// Amazon skill: view-order-history and order-details. Which list pages to read (offline), and the in-page
// readers on stand-in pages shaped like Amazon.in's orders list (needs a Flock checkout's playwright-core:
// FLOCK_APP_DIR=<flock>/flock-app). The stand-ins follow Amazon.in's known classes; not checked on the live site.
//
// Run: bun test tests/amazon/order-history.test.ts
import { describe, expect, it, beforeAll, afterAll } from "bun:test";
import { existsSync } from "fs";
import { join } from "path";
import { timeFilters, afterPage, orderListScript, orderDetailsScript, ordersUrl, isOrderId, type PagingState } from "../../skills/amazon/scripts/_orders";

const TODAY = "2026-12-03";

describe("the list filters", () => {
  it("are the last 3 months when since is inside them", () => {
    expect(timeFilters("2026-10-15", TODAY)).toEqual(["months-3"]);
  });
  it("are each year back to since's otherwise", () => {
    expect(timeFilters("2026-09-03", TODAY)).toEqual(["year-2026"]);
    expect(timeFilters("2025-06-01", TODAY)).toEqual(["year-2026", "year-2025"]);
    expect(timeFilters("2026-09-15", "2027-01-02")).toEqual(["year-2027", "year-2026"]);
  });
  it("page by startIndex", () => {
    expect(ordersUrl("year-2026", 20)).toBe("https://www.amazon.in/your-orders/orders?timeFilter=year-2026&startIndex=20");
    expect(isOrderId("408-1234567-1234567")).toBe(true);
    expect(isOrderId("408-1234567")).toBe(false);
  });
});

describe("the next list page", () => {
  const base: PagingState = { filters: ["year-2026", "year-2025"], filter: 0, startIndex: 0, pageOrders: 10, hasNext: true, oldest: "2026-10-01", since: "2025-06-01", pages: 1, maxPages: 25, count: 10, cap: 250 };
  it("is the next 10 of the same filter while it has a next page", () => {
    expect(afterPage(base)).toEqual({ stop: false, filter: 0, startIndex: 10 });
  });
  it("is the next filter when this one ends", () => {
    expect(afterPage({ ...base, hasNext: false })).toEqual({ stop: false, filter: 1, startIndex: 0 });
    expect(afterPage({ ...base, pageOrders: 0 })).toEqual({ stop: false, filter: 1, startIndex: 0 });
  });
  it("is none once an order older than since is read, or the last filter ends", () => {
    expect(afterPage({ ...base, oldest: "2025-05-31" })).toEqual({ stop: true, reason: "since" });
    expect(afterPage({ ...base, filter: 1, hasNext: false })).toEqual({ stop: true, reason: "no-more" });
  });
  it("is none at a bound", () => {
    expect(afterPage({ ...base, pages: 25 })).toEqual({ stop: true, reason: "pages" });
    expect(afterPage({ ...base, count: 250 })).toEqual({ stop: true, reason: "cap" });
  });
});

const appDir = process.env.FLOCK_APP_DIR;
const playwrightPath = appDir ? join(appDir, "node_modules", "playwright-core") : "";
const canBrowse = !!appDir && existsSync(playwrightPath);

const IMG = "https://m.media-amazon.com/images/I/41abc._SS142_.jpg";
const card = (id: string, placed: string, total: string, status: string, items: { asin: string; name: string; qty?: number }[], extra = "") => `
<div class="order-card js-order-card">
  <div class="order-header"><ul>
    <li class="order-header__header-list-item"><span class="a-text-caps">Order placed</span><span class="a-size-base a-color-secondary aok-break-word">${placed}</span></li>
    <li class="order-header__header-list-item"><span class="a-text-caps">Total</span><span class="a-size-base a-color-secondary">₹${total}</span></li>
    <li class="order-header__header-list-item"><span>Ship to</span><span>Asha</span></li>
  </ul><div class="yohtmlc-order-id"><span>Order #</span> <span dir="ltr">${id}</span></div>
  <a href="/gp/your-account/order-details?orderID=${id}">View order details</a></div>
  <div class="delivery-box"><span class="delivery-box__primary-text">${status}</span>
  ${items.map((it) => `<div class="item-box"><div class="product-image"><a href="/dp/${it.asin}?ref=ppx_yo2ov_dt_b_fed_asin_title"><img alt="${it.name}" src="${IMG}"></a>${it.qty ? `<span class="product-image__qty">${it.qty}</span>` : ""}</div>
    <div class="yohtmlc-product-title"><a class="a-link-normal" href="/dp/${it.asin}?ref=x">${it.name}</a></div><a href="/dp/${it.asin}">Buy it again</a></div>`).join("")}
  ${extra}</div>
</div>`;
const listPage = (cards: string[], next: boolean) => `<!doctype html><html><head><title>Your Orders</title></head><body>
<div id="nav"><a href="/dp/B000000000">Deal of the day</a></div>
<div class="your-orders-content-container">${cards.join("")}</div>
<ul class="a-pagination"><li class="a-normal"><a href="?startIndex=0">1</a></li><li class="a-last${next ? "" : " a-disabled"}">${next ? '<a href="?startIndex=10">Next</a>' : "Next"}</li></ul>
</body></html>`;

describe.skipIf(!canBrowse)("the in-page readers on stand-in Amazon.in pages", () => {
  let browser: any;
  beforeAll(async () => {
    const { chromium } = await import(playwrightPath);
    browser = await chromium.launch({ channel: "chrome", headless: true }).catch(() => chromium.launch({ headless: true }));
  });
  afterAll(async () => { await browser?.close(); });

  async function read(html: string, script: string): Promise<any> {
    const tab = await browser.newPage();
    try {
      await tab.route("**/*", (r: any) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
      await tab.goto("https://www.amazon.in/your-orders/orders?timeFilter=year-2026&startIndex=0");
      return JSON.parse(await tab.evaluate(script));
    } finally { await tab.close(); }
  }

  it("reads every order on a list page: number, date, total, status and items with pictures and quantities", async () => {
    const html = listPage([
      card("408-1111111-1111111", "29 November 2026", "1,234.00", "Delivered 30 November", [
        { asin: "B0AAAAAAA1", name: "Tata Sampann Toor Dal 1kg", qty: 2 },
        { asin: "B0AAAAAAA2", name: "Fortune Sunflower Oil 1L" },
      ]),
      card("171-2222222-2222222", "3 October 2026", "499.00", "Cancelled", [{ asin: "B0AAAAAAA3", name: "USB-C cable" }], "<span>+ 4 more items</span>"),
    ], true);
    const out = await read(html, orderListScript(TODAY));
    expect(out.hasNext).toBe(true);
    expect(out.captcha).toBe(false);
    expect(out.orders.length).toBe(2);
    expect(out.orders[0]).toMatchObject({ orderId: "408-1111111-1111111", date: "2026-11-29", total: 1234, status: "delivered", itemsPartial: false });
    expect(out.orders[0].items).toEqual([
      { asin: "B0AAAAAAA1", name: "Tata Sampann Toor Dal 1kg", url: "https://www.amazon.in/dp/B0AAAAAAA1", image: IMG, quantity: 2 },
      { asin: "B0AAAAAAA2", name: "Fortune Sunflower Oil 1L", url: "https://www.amazon.in/dp/B0AAAAAAA2", image: IMG, quantity: null },
    ]);
    expect(out.orders[1]).toMatchObject({ orderId: "171-2222222-2222222", date: "2026-10-03", total: 499, status: "cancelled", itemsPartial: true });
  });

  it("knows the last page and an empty list", async () => {
    const last = await read(listPage([card("408-3333333-3333333", "1 June 2026", "99.00", "Delivered 2 June", [{ asin: "B0AAAAAAA4", name: "Salt" }])], false), orderListScript(TODAY));
    expect(last.hasNext).toBe(false);
    const empty = await read(listPage(['<div class="a-row">0 orders placed in 2026</div>'], false), orderListScript(TODAY));
    expect(empty).toMatchObject({ orders: [], empty: true });
  });

  it("finds orders by their number when the card classes are gone", async () => {
    const bare = listPage([
      card("408-4444444-4444444", "20 November 2026", "250.00", "Delivered", [{ asin: "B0AAAAAAA5", name: "Atta 5kg" }]),
      card("408-5555555-5555555", "18 November 2026", "80.00", "Delivered", [{ asin: "B0AAAAAAA6", name: "Curd" }]),
    ], false).replace(/order-card js-order-card/g, "x-box");
    const out = await read(bare, orderListScript(TODAY));
    expect(out.orders.map((o: any) => [o.orderId, o.date, o.items.map((i: any) => i.asin)])).toEqual([
      ["408-4444444-4444444", "2026-11-20", ["B0AAAAAAA5"]],
      ["408-5555555-5555555", "2026-11-18", ["B0AAAAAAA6"]],
    ]);
  });

  it("reads an order's own page in full", async () => {
    const html = `<!doctype html><html><body><div id="orderDetails"><h1>Order Details</h1>
      <div>Ordered on 29 November 2026 <span>Order# 408-1111111-1111111</span></div>
      <div>Grand Total: ₹1,234.00</div>
      ${card("408-1111111-1111111", "29 November 2026", "1,234.00", "Delivered 30 November", [
        { asin: "B0AAAAAAA1", name: "Toor Dal", qty: 2 }, { asin: "B0AAAAAAA2", name: "Oil" }, { asin: "B0AAAAAAA7", name: "Ghee 1L", qty: 3 },
      ])}</div></body></html>`;
    const out = await read(html, orderDetailsScript(TODAY));
    expect(out.order).toMatchObject({ orderId: "408-1111111-1111111", date: "2026-11-29", total: 1234, itemsPartial: false });
    expect(out.order.items.map((i: any) => [i.asin, i.quantity])).toEqual([["B0AAAAAAA1", 2], ["B0AAAAAAA2", null], ["B0AAAAAAA7", 3]]);
  });
});
