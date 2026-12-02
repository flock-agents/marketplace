#!/usr/bin/env bun
/**
 * Blinkit — view order history, back to a start date.
 * Params: since? ("YYYY-MM-DD", default 3 months back), maxResults? (an upper bound, at most 150).
 * → { orders (newest first, each { orderId, status, statusLabel, date, dateText, total, itemCount, itemSummary, itemImages }),
 *     since, reachedSince, oldestDate, stopReason, loaded, totalOrders }
 */
import { requireBrowserSession } from "../../_shared/_grocery_helpers";
import { BLINKIT as config } from "./_blinkit";
import { readOrderHistory, HISTORY_CAP } from "./_order_history";
import { todayIso, sinceFrom, maxFrom } from "./_order_dates";

const PARAMS = JSON.parse(process.env.SKILL_PARAMS || "{}");

requireBrowserSession();

const today = todayIso();
const { since } = sinceFrom(PARAMS.since, today);
const max = maxFrom(PARAMS.maxResults, HISTORY_CAP);

const result = await readOrderHistory(
  {
    config,
    ordersUrl: `${config.baseUrl}/orders`,
    cardHint: '[data-testid="order-card"], [class*="OrderCard"], [class*="order-card"], [class*="OrderHistory"] > div',
    itemName: '[class*="item-name"], [class*="ItemName"], [class*="ProductName"], [class*="product-name"]',
    orderId: '[class*="order-id"], [class*="OrderId"], [class*="orderId"]',
  },
  { since, today, max },
);

console.log(JSON.stringify(result));
