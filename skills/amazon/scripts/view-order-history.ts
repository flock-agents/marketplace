#!/usr/bin/env bun
/**
 * Amazon.in — every order back to a start date, newest first, with its items.
 *
 * Params: since? ("YYYY-MM-DD", default 3 months back); maxResults? (an upper bound, at most 250).
 *
 * Reads the orders list (timeFilter months-3 when since is inside the last 3 months, else year-YYYY from
 * this year back to since's), 10 orders a page (startIndex 0, 10, 20…), until an order older than since
 * shows, the last filter has no next page, or 25 pages / maxResults orders. Every order is returned (no
 * grocery filter: the caller drops one-time buys).
 *
 * Answer: { orders, since, reachedSince, oldestDate, stopReason, pages, totalOrders }; each order
 * { orderId, date ("YYYY-MM-DD"), dateText, total, status, statusLabel, items [{ asin, name, url, image,
 * quantity }], itemsPartial }. itemsPartial: the card shows only some items (order-details reads them all).
 */
import { PARAMS, fail, main, open, readPage, type Session } from "./_amazon";
import { orderListScript, ordersUrl, timeFilters, afterPage } from "./_orders";
import { todayIso, sinceFrom, maxFrom, inWindow } from "./_order_dates";

const MAX_PAGES = 25;
const CAP = 250;

const today = todayIso();
const { since } = sinceFrom(PARAMS.since, today);
const max = maxFrom(PARAMS.maxResults, CAP);
const script = orderListScript(today);

await main(async () => {
  const filters = timeFilters(since, today);
  let filter = 0;
  let startIndex = 0;
  let session: Session | null = null;
  const orders: any[] = [];
  const seen = new Set<string>();
  let oldest: string | null = null;
  let pages = 0;
  let reason = "no-more";
  for (;;) {
    const url = ordersUrl(filters[filter], startIndex);
    let page: any;
    if (!session) { session = await open(url, script); page = session.content; }
    else page = await readPage(session, url, script);
    pages += 1;
    if (page?.captcha) fail("CAPTCHA_DETECTED", "Amazon.in is showing a CAPTCHA. Solve it in the dashboard browser session, then try again.");
    if (page?.signedOut) fail("SESSION_OUTDATED", "Amazon.in asked to sign in again. The owner signs in via the dashboard browser session.");
    if (!page || !Array.isArray(page.orders) || (pages === 1 && page.orders.length === 0 && !page.empty)) {
      fail("PAGE_CHANGED", "Could not read Amazon.in's orders page: it may have changed. Read it with your browser tool instead.");
    }
    for (const o of page.orders) {
      const key = o.orderId || `${o.date}|${o.total}|${o.items.map((i: any) => i.asin).join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      orders.push(o);
      if (o.date && (!oldest || o.date < oldest)) oldest = o.date;
    }
    const step = afterPage({ filters, filter, startIndex, pageOrders: page.orders.length, hasNext: !!page.hasNext, oldest, since, pages, maxPages: MAX_PAGES, count: orders.length, cap: max });
    if (step.stop) { reason = step.reason; break; }
    filter = step.filter;
    startIndex = step.startIndex;
  }
  const inside = inWindow(orders, since, max);
  return {
    orders: inside,
    since,
    // The filters cover since, so a list read to its end holds every order since then.
    reachedSince: reason === "since" || reason === "no-more",
    oldestDate: oldest,
    stopReason: reason,
    pages,
    totalOrders: inside.length,
  };
});
