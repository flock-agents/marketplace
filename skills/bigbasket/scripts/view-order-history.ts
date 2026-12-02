#!/usr/bin/env bun
/**
 * View order history on BigBasket, back to a start date.
 * Params: since? ("YYYY-MM-DD", default 3 months back), maxResults? (an upper bound, at most 150).
 * → { orders (newest first, each { orderId, status, statusLabel, date, dateText, placedAt, total, itemCount, itemSummary, itemImages }),
 *     since, reachedSince, oldestDate, stopReason, loaded, totalOrders }
 */
import { getParam, requireBrowserSession } from "../../_shared/_grocery_helpers";
import { CONFIG as config } from "./_bigbasket";
import { readOrderHistory, HISTORY_CAP } from "./_order_history";
import { todayIso, sinceFrom, maxFrom } from "./_order_dates";

requireBrowserSession();

const today = todayIso();
const { since } = sinceFrom(getParam("since"), today);
const max = maxFrom(getParam("maxResults"), HISTORY_CAP);

const result = await readOrderHistory(
  {
    config,
    ordersUrl: `${config.baseUrl}/order/list`,
    cardHint: '[class*="order-card"], [class*="OrderCard"], [class*="order-item"], [class*="OrderItem"], [class*="order-row"], [class*="OrderRow"]',
    itemName: '[class*="item-name"], [class*="ItemName"], [class*="product-name"], [class*="ProductName"]',
    orderId: '[class*="order-id"], [class*="OrderId"], [class*="orderId"], [class*="order-number"]',
  },
  { since, today, max },
);

// placedAt: the date as the card writes it, the field's meaning before 1.4.5.
console.log(JSON.stringify({ ...result, orders: result.orders.map((o) => ({ ...o, placedAt: o.dateText })) }));
