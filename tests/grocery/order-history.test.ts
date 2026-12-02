// Order history back to a start date (bigbasket, zomato-blinkit view-order-history; amazon view-order-history).
// The date reading and the stop rule are page JavaScript shared by all three (`_order_dates.ts`), tested here
// offline; the grocery page loop runs on stand-in pages that load older orders on scroll or on a "Show more"
// button, when a Flock checkout is given (FLOCK_APP_DIR, see _flock.ts). Not checked on the live sites.
//
// Run: bun test tests/grocery/order-history.test.ts (FLOCK_APP_DIR=<flock>/flock-app for the page tests).
import { describe, expect, it, beforeAll, afterAll, setDefaultTimeout } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { canBrowse, hasShared, playwrightPath, sayWhySkipped } from "./_flock";
import { orderDates, sinceFrom, maxFrom, inWindow, todayIso } from "../../skills/bigbasket/scripts/_order_dates";

const skills = join(import.meta.dir, "../../skills");
const TODAY = "2026-12-03";
const { parseOrderDate, datesIn, historyStep, monthsBack } = orderDates();

describe("the shared files", () => {
  it("are the same in every skill", () => {
    const dates = ["bigbasket", "zomato-blinkit", "amazon"].map((s) => readFileSync(join(skills, s, "scripts/_order_dates.ts"), "utf8"));
    expect(dates[1]).toBe(dates[0]);
    expect(dates[2]).toBe(dates[0]);
    const history = ["bigbasket", "zomato-blinkit"].map((s) => readFileSync(join(skills, s, "scripts/_order_history.ts"), "utf8"));
    expect(history[1]).toBe(history[0]);
  });
});

describe("an order card's date", () => {
  const cases: [string, string | null][] = [
    ["29 Nov 2026, 7:41 pm", "2026-11-29"],
    ["Delivered on 29 Nov", "2026-11-29"],
    ["Placed on 29th November, 2026", "2026-11-29"],
    ["Nov 29, 2026", "2026-11-29"],
    ["Order placed 29 November 2026 Total ₹1,234.00", "2026-11-29"],
    ["₹450 • 29 Nov, 12:41 pm", "2026-11-29"], // the hour is not a year
    ["Sept 3, 2025", "2025-09-03"],
    ["29/11/2026", "2026-11-29"], // day first, as in India
    ["2026-11-29T10:00:00Z", "2026-11-29"],
    ["Today, 7:41 pm", "2026-12-03"],
    ["Yesterday at 9:05 am", "2026-12-02"],
    ["3 Jan '26", "2026-01-03"],
    ["Delivered on 5 Dec", "2025-12-05"], // no year and after today: last year's
    ["Delivered on 3 Dec", "2026-12-03"],
    ["31 Feb 2026", null],
    ["Order #4081234 12:30 pm", null],
    ["Delivery today in 8 minutes", null], // "today" without a time is not a date
    ["", null],
  ];
  for (const [text, want] of cases) it(`"${text}" → ${want}`, () => expect(parseOrderDate(text, TODAY)).toBe(want));

  it("reads a January date without a year as last year's in early January", () => {
    expect(parseOrderDate("Delivered on 29 Dec", "2027-01-02")).toBe("2026-12-29");
  });

  it("finds every date in a card once, in order", () => {
    const found = datesIn("Ordered on 28 Nov 2026 · Delivered on Nov 29, 2026", TODAY).map((d) => d.iso);
    expect(found).toEqual(["2026-11-28", "2026-11-29"]);
  });
});

describe("the start date", () => {
  it("defaults to 3 months back", () => {
    expect(sinceFrom(undefined, TODAY)).toEqual({ since: "2026-09-03", defaulted: true });
    expect(sinceFrom("", TODAY).since).toBe("2026-09-03");
    expect(sinceFrom("2026-13-01", TODAY).defaulted).toBe(true);
    expect(sinceFrom("29 Nov", TODAY).defaulted).toBe(true);
  });
  it("takes a valid date, and today for one after today", () => {
    expect(sinceFrom("2026-06-01", TODAY)).toEqual({ since: "2026-06-01", defaulted: false });
    expect(sinceFrom("2027-01-01", TODAY).since).toBe(TODAY);
  });
  it("keeps 3 months back inside short months", () => {
    expect(monthsBack("2026-05-31", 3)).toBe("2026-02-28");
    expect(monthsBack("2026-02-15", 3)).toBe("2025-11-15");
  });
  it("is today's date in a time zone", () => {
    expect(todayIso(new Date("2026-12-02T20:00:00Z"), "Asia/Kolkata")).toBe("2026-12-03");
    expect(todayIso(new Date("2026-12-02T20:00:00Z"), "UTC")).toBe("2026-12-02");
  });
  it("bounds maxResults at 150", () => {
    expect(maxFrom(undefined)).toBe(150);
    expect(maxFrom("400")).toBe(150);
    expect(maxFrom("0")).toBe(1);
    expect(maxFrom(20)).toBe(20);
  });
});

describe("loading older orders", () => {
  const base = { since: "2026-09-03", oldest: "2026-11-01", count: 10, prevCount: -1, stale: 0, iteration: 1, maxIterations: 40, cap: 150 };

  it("goes on while every order read is inside the window", () => {
    expect(historyStep(base)).toEqual({ stop: false, stale: 0 });
    expect(historyStep({ ...base, oldest: null, count: 0 })).toEqual({ stop: false, stale: 0 });
  });
  it("stops once an order older than the start date is read", () => {
    expect(historyStep({ ...base, oldest: "2026-09-02" })).toMatchObject({ stop: true, reason: "since" });
    expect(historyStep({ ...base, oldest: "2026-09-03" }).stop).toBe(false);
  });
  it("stops when two loads in a row add nothing", () => {
    const once = historyStep({ ...base, count: 10, prevCount: 10, stale: 0, iteration: 2 });
    expect(once).toEqual({ stop: false, stale: 1 });
    expect(historyStep({ ...base, count: 10, prevCount: 10, stale: once.stale, iteration: 3 })).toMatchObject({ stop: true, reason: "no-more" });
    expect(historyStep({ ...base, count: 20, prevCount: 10, stale: 1, iteration: 3 })).toEqual({ stop: false, stale: 0 });
  });
  it("stops at the cap and at the last load", () => {
    expect(historyStep({ ...base, count: 150 })).toMatchObject({ stop: true, reason: "cap" });
    expect(historyStep({ ...base, iteration: 40 })).toMatchObject({ stop: true, reason: "iterations" });
  });
  it("an unread date never stops it", () => {
    expect(historyStep({ ...base, oldest: null, count: 20, prevCount: 10 }).stop).toBe(false);
  });
});

describe("the window", () => {
  it("keeps orders from the start date on, and orders whose date was not read, up to max", () => {
    const orders = [{ date: "2026-11-30" }, { date: null }, { date: "2026-09-03" }, { date: "2026-09-02" }];
    expect(inWindow(orders, "2026-09-03", 150)).toEqual([{ date: "2026-11-30" }, { date: null }, { date: "2026-09-03" }]);
    expect(inWindow(orders, "2026-09-03", 2).length).toBe(2);
  });
});

// ── The page loop on stand-in order pages ───────────────────────────────────

type History = typeof import("../../skills/bigbasket/scripts/_order_history");
const history = (hasShared ? await import("../../skills/bigbasket/scripts/_order_history") : {}) as History;
if (!canBrowse) sayWhySkipped();

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Order i: placed 2 days before order i-1, from 1 Dec 2026. */
const placed = (i: number) => new Date(Date.UTC(2026, 11, 1 - 2 * i));
const iso = (d: Date) => d.toISOString().slice(0, 10);
const card = (i: number) => {
  const d = placed(i);
  return `<div class="OrderCard__Box"><div class="head"><span>Order ID: BB10${1000 + i}</span><span>Ordered on ${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}, 7:41 pm</span></div>`
    + `<div class="lines"><img alt="Amul Butter ${i}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><img alt="Onion ${i}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=="></div>`
    + `<div class="foot"><span>₹ ${400 + i}</span><span>Delivered on ${d.getUTCDate()} ${MON[d.getUTCMonth()]}</span></div></div>`;
};
/** An orders page of `total` orders, `per` at a time: older ones load on scroll near the bottom, or on its "Show more" button. */
const ordersPage = (total: number, per: number, how: "scroll" | "button") => `<!doctype html><html><head><style>.OrderCard__Box{height:220px;border:1px solid #ccc}</style></head><body>
<header><a href="/">Home</a><span>Offers till 31 Dec</span></header>
<main><div id="list"></div>${how === "button" ? '<button id="more">Show more</button>' : ""}</main>
<script>
  const all = ${JSON.stringify(Array.from({ length: total }, (_, i) => card(i)))};
  let shown = 0;
  const page = () => { const w = document.createElement("div"); w.className = "page"; w.innerHTML = all.slice(shown, shown + ${per}).join(""); shown += ${per}; document.getElementById("list").appendChild(w); if (shown >= all.length) document.getElementById("more")?.remove(); };
  page();
  ${how === "scroll"
    ? 'addEventListener("scroll", () => { if (shown < all.length && innerHeight + scrollY > document.body.scrollHeight - 400) setTimeout(page, 100); });'
    : 'document.getElementById("more").addEventListener("click", (e) => { if (e.isTrusted) setTimeout(page, 100); });'}
</script></body></html>`;

describe.skipIf(!canBrowse)("the page loop on stand-in order pages", () => {
  setDefaultTimeout(60_000);
  let browser: any;
  beforeAll(async () => {
    const { chromium } = await import(playwrightPath);
    browser = await chromium.launch({ channel: "chrome", headless: true }).catch(() => chromium.launch({ headless: true }));
  });
  afterAll(async () => { await browser?.close(); });

  const shop = { config: { name: "Test", baseUrl: "https://shop.test", loginPattern: /login/ }, ordersUrl: "https://shop.test/orders", cardHint: "", itemName: "", orderId: "" };

  /** Runs the loop as readOrderHistory does, the waits capped. → the finish answer. */
  async function loop(html: string, since: string, max = 150, maxIterations = 40): Promise<any> {
    const tab = await browser.newPage();
    try {
      await tab.route("**/*", (r: any) => r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }));
      await tab.goto(shop.ordersUrl);
      const opts = { since, today: TODAY, max, maxIterations, waitMs: 2000 };
      await tab.evaluate(history.historyStartScript(shop as any, opts));
      for (let i = 0; i < maxIterations; i++) {
        if (!JSON.parse(await tab.evaluate(history.historyPendingScript)).pending) break;
        for (const act of history.historyLoadSteps(1) as any[]) {
          if (act.action === "evaluate") await tab.evaluate(act.script);
          else if (act.action === "click") { if (await tab.$(act.selector)) await tab.click(act.selector); }
          else if (act.action === "scroll") await tab.mouse.wheel(0, act.deltaY);
          else if (act.action === "wait") await tab.waitForTimeout(250);
        }
      }
      return JSON.parse(await tab.evaluate(history.historyFinishScript));
    } finally { await tab.close(); }
  }

  it("scrolls back until an order older than the start date shows", async () => {
    const since = "2026-10-01"; // orders 0..30 are on or after it (1 Dec back to 1 Oct)
    const out = await loop(ordersPage(60, 10, "scroll"), since);
    expect(out.reason).toBe("since");
    expect(out.oldest < since).toBe(true);
    const inside = out.orders.filter((o: any) => o.date >= since);
    expect(inside.length).toBe(31);
    expect(out.orders[0]).toMatchObject({ orderId: "BB101000", date: "2026-12-01", total: 400, status: "delivered", itemSummary: ["Amul Butter 0", "Onion 0"] });
    expect(out.orders.map((o: any) => o.date)).toEqual([...out.orders.map((o: any) => o.date)].sort().reverse());
  });

  it("presses the Show more button with a real click", async () => {
    const out = await loop(ordersPage(35, 10, "button"), "2026-10-01");
    expect(out.reason).toBe("since");
    expect(out.orders.length).toBeGreaterThanOrEqual(32);
  });

  it("stops when the list ends before the start date", async () => {
    const out = await loop(ordersPage(12, 10, "scroll"), "2025-01-01");
    expect(out.reason).toBe("no-more");
    expect(out.orders.length).toBe(12);
    expect(out.oldest).toBe(iso(placed(11)));
  });

  it("stops at maxResults", async () => {
    const out = await loop(ordersPage(60, 10, "scroll"), "2025-01-01", 20);
    expect(out.reason).toBe("cap");
    expect(out.orders.length).toBe(20);
  });
});
