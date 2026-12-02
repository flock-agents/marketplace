#!/usr/bin/env bun
/**
 * Amazon.in — one order's page: every item, with its picture and quantity.
 *
 * Params: orderId (as view-order-history gives it, such as 408-1234567-1234567).
 * For an order whose list card shows only some of its items (view-order-history's itemsPartial), an
 * Amazon Fresh order say.
 *
 * Answer: { order: { orderId, date, dateText, total, status, statusLabel, items [{ asin, name, url, image, quantity }] } }.
 */
import { PARAMS, fail, main, open } from "./_amazon";
import { orderDetailsScript, orderDetailsUrl, isOrderId } from "./_orders";
import { todayIso } from "./_order_dates";

const orderId = String(PARAMS.orderId ?? "").trim().toUpperCase();

await main(async () => {
  if (!isOrderId(orderId)) fail("BAD_PARAM", "orderId is an Amazon order number, such as 408-1234567-1234567 (from view-order-history).");
  const session = await open(orderDetailsUrl(orderId), orderDetailsScript(todayIso()));
  const page = session.content;
  if (page?.captcha) fail("CAPTCHA_DETECTED", "Amazon.in is showing a CAPTCHA. Solve it in the dashboard browser session, then try again.");
  if (page?.signedOut) fail("SESSION_OUTDATED", "Amazon.in asked to sign in again. The owner signs in via the dashboard browser session.");
  const order = page?.order;
  if (!order || (!order.items?.length && !order.total)) fail("PAGE_CHANGED", "Could not read the order's page: Amazon.in may have changed it, or the order is not on this account.");
  return { order: { ...order, orderId: order.orderId || orderId } };
});
