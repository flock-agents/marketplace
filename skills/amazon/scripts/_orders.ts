/**
 * Amazon.in — the orders list and one order's page, read in the page (no clicks), and which list page
 * to read next. Pure: no Flock imports, so tests load it as is.
 *
 * The list is https://www.amazon.in/your-orders/orders?timeFilter=<f>&startIndex=<0,10,20…>: 10 orders a
 * page, `months-3` (the last 3 months) or `year-YYYY`. A card's markup changes often, so each field has
 * more than one source: the card classes (`.order-card`, `.js-order-card`, `.a-box-group.order`), else
 * the outermost blocks holding exactly one order number; the order number from its text
 * (`408-1234567-1234567`); the date after "Order placed"; the total after "Total"; the items from their
 * product links (`/dp/<ASIN>`, `/gp/product/<ASIN>`), with the picture and the quantity badge next to
 * them. Not checked on the live site.
 */
import { ORDER_DATES_JS, orderDates } from "./_order_dates";

/** Page JavaScript shared by the list and the order page: the items under a root, and an order's fields. */
const ORDER_READ_JS = String.raw`
  ${ORDER_DATES_JS}
  var ORDER_ID = /\b([A-Z0-9]{3}-\d{7}-\d{7})\b/g;
  function amzText(el) { return ((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim(); }
  function amzAsin(href) { var m = String(href || "").match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/); return m ? m[1] : null; }
  function amzItems(root) {
    var items = [], byAsin = {};
    var links = Array.from(root.querySelectorAll('a[href*="/dp/"], a[href*="/gp/product/"], a[href*="/gp/aw/d/"]'));
    links.forEach(function (a) {
      var asin = amzAsin(a.getAttribute("href"));
      if (!asin) return;
      var box = a.closest(".yohtmlc-item, .item-box, .a-fixed-left-grid, .od-shipment-item, [class*='item-view'], [class*='ItemView']") || a.parentElement;
      var it = byAsin[asin];
      if (!it) { it = byAsin[asin] = { asin: asin, name: "", url: "https://www.amazon.in/dp/" + asin, image: null, quantity: null }; items.push(it); }
      var name = amzText(a);
      if (!name) { var alt = a.querySelector("img"); name = alt ? (alt.getAttribute("alt") || "").trim() : ""; }
      if (name && name.length > it.name.length && !/^(buy it again|view your item|write a product review|track package|return or replace items?)$/i.test(name)) it.name = name.substring(0, 200);
      var img = a.querySelector("img") || (box && box.querySelector("img"));
      if (!it.image && img) it.image = img.getAttribute("data-a-hires") || img.currentSrc || img.src || null;
      if (it.quantity == null && box) {
        var badge = box.querySelector(".product-image__qty, .item-view-qty, [class*='quantity']");
        var q = badge ? amzText(badge).match(/^\s*(\d{1,3})\s*$/) : null;
        if (!q) q = amzText(box).match(/\b(?:qty|quantity)\s*:?\s*(\d{1,3})\b/i);
        if (q) it.quantity = parseInt(q[1], 10);
      }
    });
    return items.filter(function (it) { return it.name || it.image; });
  }
  function amzOrder(card, today) {
    var text = amzText(card);
    var ids = text.match(ORDER_ID) || [];
    var link = card.querySelector('a[href*="orderID="]');
    var fromLink = link ? (link.getAttribute("href").match(/orderID=([A-Z0-9-]+)/) || [])[1] : null;
    var placed = text.match(/(?:order placed|ordered on|order date)\s*:?\s*(.{0,40})/i);
    var dates = datesIn(placed ? placed[1] : text, today);
    var total = text.match(/(?:order\s+)?(?:grand\s+)?total\s*:?\s*₹\s*([\d,]+(?:\.\d+)?)/i);
    var statusEl = card.querySelector(".delivery-box__primary-text, .yohtmlc-shipment-status-primaryText, .js-shipment-info-container .a-text-bold, .od-status-message");
    var label = amzText(statusEl) || ((text.match(/(delivered[^.₹]{0,30}|arriving[^.₹]{0,30}|out for delivery|cancell?ed|refund(?:ed| issued)?|return(?:ed| complete| started)?|not yet shipped|shipped|dispatched)/i) || [""])[0]).trim();
    var l = label.toLowerCase();
    var status = /cancel/.test(l) ? "cancelled" : /refund/.test(l) ? "refunded" : /return/.test(l) ? "returned" : /out for delivery/.test(l) ? "out_for_delivery"
      : /deliver/.test(l) ? "delivered" : /arriving|shipped|dispatched/.test(l) ? "shipped" : /not yet shipped/.test(l) ? "placed" : "unknown";
    var items = amzItems(card);
    var more = /\+\s*\d+\s*(?:more|items?)\b|\b\d+\s+more\s+items?\b/i.test(text);
    return {
      orderId: ids[0] || fromLink || "",
      date: dates.length ? dates[0].iso : null,
      dateText: dates.length ? dates[0].text.trim() : null,
      total: total ? parseFloat(total[1].replace(/,/g, "")) : null,
      status: status,
      statusLabel: label.substring(0, 80),
      items: items,
      itemsPartial: more || items.length === 0
    };
  }
`;

/** The orders list page's script: → { orders, hasNext, empty (the page says there are none), captcha, signedOut }. */
export function orderListScript(today: string): string {
  return String.raw`(() => {
  ${ORDER_READ_JS}
  const TODAY = ${JSON.stringify(today)};
  const captcha = !!document.querySelector('form[action*="validateCaptcha"]') || /robot check/i.test(document.title);
  const signedOut = /\/ap\/(signin|register)/.test(location.pathname);
  let cards = Array.from(document.querySelectorAll(".order-card, .js-order-card, .a-box-group.order"));
  cards = cards.filter((c) => !cards.some((o) => o !== c && o.contains(c)));
  if (!cards.length) {
    // The outermost blocks that hold exactly one order number.
    const one = Array.from(document.querySelectorAll("body *")).filter((el) => {
      if (/^(SCRIPT|STYLE|NOSCRIPT)$/.test(el.tagName)) return false;
      const ids = new Set((el.textContent || "").match(ORDER_ID) || []);
      return ids.size === 1;
    });
    cards = one.filter((c) => !one.some((o) => o !== c && o.contains(c)));
  }
  const orders = cards.map((c) => amzOrder(c, TODAY)).filter((o) => o.orderId || o.items.length);
  const next = document.querySelector(".a-pagination .a-last:not(.a-disabled) a, a[aria-label*='Next' i]");
  const empty = /\b0 orders placed|have(?: not|n't) placed any orders|no orders (?:found|placed)/i.test(document.body ? document.body.innerText || "" : "");
  return JSON.stringify({ orders, hasNext: !!next, empty, captcha, signedOut });
})()`;
}

/** One order's page (order-details): → { order, captcha, signedOut }. */
export function orderDetailsScript(today: string): string {
  return String.raw`(() => {
  ${ORDER_READ_JS}
  const TODAY = ${JSON.stringify(today)};
  const captcha = !!document.querySelector('form[action*="validateCaptcha"]') || /robot check/i.test(document.title);
  const signedOut = /\/ap\/(signin|register)/.test(location.pathname);
  const root = document.querySelector("#orderDetails, #f3-minerva-order-details, [data-component='orderDetails']") || document.body;
  const order = amzOrder(root, TODAY);
  order.itemsPartial = false;
  return JSON.stringify({ order, captcha, signedOut });
})()`;
}

export const ordersUrl = (filter: string, startIndex: number) =>
  `https://www.amazon.in/your-orders/orders?timeFilter=${encodeURIComponent(filter)}&startIndex=${startIndex}`;
export const orderDetailsUrl = (orderId: string) =>
  `https://www.amazon.in/gp/your-account/order-details?orderID=${encodeURIComponent(orderId)}`;
export const isOrderId = (s: unknown) => typeof s === "string" && /^[A-Z0-9]{3}-\d{7}-\d{7}$/.test(s);

/**
 * The list filters that hold every order from `since` to today, newest first: `months-3` when since is
 * inside the last 3 months, else each year from this one back to since's.
 */
export function timeFilters(since: string, today: string): string[] {
  if (since > orderDates().monthsBack(today, 3)) return ["months-3"];
  const out: string[] = [];
  for (let y = +today.slice(0, 4); y >= +since.slice(0, 4); y--) out.push(`year-${y}`);
  return out;
}

export interface PagingState { filters: string[]; filter: number; startIndex: number; pageOrders: number; hasNext: boolean; oldest: string | null; since: string; pages: number; maxPages: number; count: number; cap: number }
export type PagingStep = { stop: true; reason: "since" | "no-more" | "cap" | "pages" } | { stop: false; filter: number; startIndex: number };

/**
 * After a list page: the next page to read, or stop. "since": an order older than since was read;
 * "no-more": the last filter has no next page (every order since `since` was read); "cap" / "pages": a bound.
 */
export function afterPage(s: PagingState): PagingStep {
  if (s.oldest && s.oldest < s.since) return { stop: true, reason: "since" };
  if (s.count >= s.cap) return { stop: true, reason: "cap" };
  if (s.pages >= s.maxPages) return { stop: true, reason: "pages" };
  if (s.hasNext && s.pageOrders > 0) return { stop: false, filter: s.filter, startIndex: s.startIndex + 10 };
  if (s.filter + 1 < s.filters.length) return { stop: false, filter: s.filter + 1, startIndex: 0 };
  return { stop: true, reason: "no-more" };
}
