/**
 * view-order-history, as both grocery shops run it: the orders page loads older orders as it is scrolled
 * (or on a "Show more" / "Load more" button), so the page is read, scrolled and read again until an order
 * older than `since` shows, nothing new loads, or a bound is hit.
 *
 * Page scripts only read and mark: Flock's real wheel scrolls the page and its real click presses a
 * marked "… more" button (_realInput.ts). The cards are found by their shape, not only by class names:
 * the deepest repeated blocks that each hold a date and a ₹ amount or a picture (findOrderCards), with
 * the shop's class hint as a fallback. Not checked on the live sites yet.
 *
 * The same file sits in bigbasket and zomato-blinkit (each package ships alone).
 */
import {
  PRESS_KIT_JS,
  errorJson,
  persistentCreate,
  persistentInteract,
  persistentClose,
  type GroceryServiceConfig,
  type PageAction,
} from "../../_shared/_grocery_helpers";
import { clickTarget } from "../../_shared/_realInput";
import { ORDER_DATES_JS, inWindow } from "./_order_dates";

export interface HistoryShop {
  config: GroceryServiceConfig;
  ordersUrl: string;
  /** The shop's order-card classes: used only when no card is found by its shape. */
  cardHint: string;
  /** An item's name inside a card. */
  itemName: string;
  /** The order id inside a card. */
  orderId: string;
}

export interface HistoryOptions { since: string; today: string; max: number; maxIterations?: number; waitMs?: number }

export interface HistoryOrder {
  orderId: string;
  status: string;
  statusLabel: string;
  /** The order's date, "YYYY-MM-DD", or null when the card's date could not be read. */
  date: string | null;
  /** The date as the card writes it. */
  dateText: string | null;
  total: number | null;
  itemCount: number;
  itemSummary: string[];
  itemImages: string[];
}

const KEY = "order-history";
const MARK = "order-history-more";
/** Loads per browser request (each a read, a press on a "… more" button if there is one, a scroll and a wait). */
const PER_REQUEST = 5;
/** Orders read at most, whatever maxResults says. */
export const HISTORY_CAP = 150;

/** Page JavaScript: finding the order cards and reading one. Needs ORDER_DATES_JS. */
export const ORDER_CARDS_JS = String.raw`
  function flockText(el) { return ((el && (el.innerText || el.textContent)) || "").replace(/\s+/g, " ").trim(); }
  function flockLooksLikeOrder(el) { return /₹|\brs\.?\s*\d/i.test(el.textContent || "") || !!el.querySelector("img"); }

  /** The order cards on the page, top to bottom. */
  function findOrderCards(today, hint) {
    var anchors = [];
    var all = document.body ? document.body.querySelectorAll("*") : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (/^(SCRIPT|STYLE|NOSCRIPT|SVG|TEMPLATE)$/i.test(el.tagName)) continue;
      var tc = el.textContent || "";
      if (tc.length > 80 || !/\d/.test(tc) || !datesIn(tc, today).length) continue;
      anchors.push(el);
    }
    // The innermost elements holding a date: a date split over two spans still counts once.
    anchors = anchors.filter(function (a) { return !anchors.some(function (b) { return b !== a && a.contains(b); }); });
    if (!anchors.length) return hinted(hint);
    var count = new Map();
    anchors.forEach(function (a) { for (var e = a; e && e !== document.documentElement; e = e.parentElement) count.set(e, (count.get(e) || 0) + 1); });
    var sig = function (el) { return el.tagName + "|" + Array.from(el.classList).sort().join("."); };
    var dated = function (el) { return Array.from(el.children).filter(function (k) { return count.get(k); }); };
    var alike = function (el) {
      var kids = dated(el);
      while (kids.length === 1) { el = kids[0]; kids = dated(el); }
      if (kids.length < 2) return null;
      var groups = {};
      kids.forEach(function (k) { (groups[sig(k)] = groups[sig(k)] || []).push(k); });
      var best = Object.keys(groups).map(function (g) { return groups[g]; }).sort(function (a, b) { return b.length - a.length; })[0];
      return best.length >= 2 && best.every(flockLooksLikeOrder) ? best : null;
    };
    var collect = function (el) {
      var units = alike(el);
      if (units) return units.reduce(function (out, u) { return out.concat(alike(u) ? collect(u) : [u]); }, []);
      return dated(el).reduce(function (out, k) { return out.concat(collect(k)); }, []);
    };
    var cards = collect(document.body);
    if (!cards.length) {
      // One order (nothing repeats): from its date up to the first block holding an amount or a picture.
      for (var j = 0; j < anchors.length && !cards.length; j++) {
        var c = anchors[j];
        while (c.parentElement && c !== document.body && !flockLooksLikeOrder(c)) c = c.parentElement;
        if (c !== document.body && /₹|\brs\.?\s*\d/i.test(c.textContent || "")) cards = [c];
      }
    }
    if (!cards.length) return hinted(hint);
    return cards;
  }

  function hinted(hint) {
    if (!hint) return [];
    var found = Array.from(document.querySelectorAll(hint));
    return found.filter(function (el) { return !found.some(function (o) { return o !== el && o.contains(el); }); });
  }

  /** One card's order. sel: { itemName, orderId }. */
  function readOrderCard(el, today, sel) {
    var text = flockText(el);
    var dates = datesIn(text, today);
    var idEl = sel.orderId ? el.querySelector(sel.orderId) : null;
    var orderId = flockText(idEl).replace(/^.*?(?:order\s*(?:id|no\.?|number|#)?\s*[:#]?\s*)/i, "").replace(/[^\w-]/g, "").substring(0, 50);
    if (!orderId) {
      // An id is capitals, digits and dashes ending in a digit: "BB1234Ordered on" is BB1234.
      var m = text.match(/[Oo][Rr][Dd][Ee][Rr]\s*(?:[Ii][Dd]|[Nn][Oo]\.?|[Nn]umber|#)?\s*[:#]?\s*([A-Z0-9-]*\d)/);
      if (m && m[1].length >= 5) orderId = m[1];
    }
    if (!orderId) {
      var links = [el.closest("a")].concat(Array.from(el.querySelectorAll("a"))).filter(Boolean);
      for (var i = 0; i < links.length && !orderId; i++) {
        var h = (links[i].getAttribute("href") || "").match(/orders?\/(?:details?\/)?(?=[A-Za-z-]*\d)([A-Za-z0-9-]{5,})/);
        if (h) orderId = h[1];
      }
    }
    var lower = text.toLowerCase();
    var status = "unknown";
    if (lower.includes("cancel")) status = "cancelled";
    else if (lower.includes("refund")) status = "refunded";
    else if (lower.includes("out for deliver")) status = "out_for_delivery";
    else if (lower.includes("deliver")) status = "delivered";
    else if (lower.includes("pack") || lower.includes("prepar")) status = "being_packed";
    else if (lower.includes("confirm")) status = "confirmed";
    else if (lower.includes("placed") || lower.includes("received")) status = "placed";
    var label = (text.match(/(delivered|cancelled|canceled|refunded|out for delivery|being packed|packed|confirmed|order placed|placed)[^₹|•]{0,40}/i) || [""])[0].trim();
    var amounts = (text.match(/₹\s*[\d,]+(?:\.\d+)?/g) || []).map(function (s) { return parseFloat(s.replace(/[₹,\s]/g, "")); }).filter(function (n) { return !isNaN(n); });
    var names = [];
    var push = function (n) { n = (n || "").replace(/\s+/g, " ").trim().substring(0, 100); if (n.length > 1 && names.indexOf(n) < 0) names.push(n); };
    if (sel.itemName) el.querySelectorAll(sel.itemName).forEach(function (x) { push(flockText(x)); });
    var fromNames = names.length > 0;
    var images = [];
    el.querySelectorAll("img").forEach(function (img) {
      var alt = (img.getAttribute("alt") || "").trim();
      var src = img.currentSrc || img.src || "";
      if (/logo|icon|avatar|banner/i.test(alt + " " + src)) return;
      if (!fromNames && alt) push(alt);
      if (src && images.indexOf(src) < 0 && images.length < 20) images.push(src);
    });
    var countM = text.match(/(\d+)\s*items?\b/i);
    return {
      orderId: orderId || "",
      status: status,
      statusLabel: label.substring(0, 60),
      date: dates.length ? dates[0].iso : null,
      dateText: dates.length ? dates[0].text.trim() : null,
      total: amounts.length ? Math.max.apply(null, amounts) : null,
      itemCount: countM ? parseInt(countM[1], 10) : names.length,
      itemSummary: names.slice(0, 30),
      itemImages: images
    };
  }
`;

/** The first script: waits for a date on the page, sets up the loop's state and runs its first read. */
export function historyStartScript(shop: HistoryShop, o: Required<HistoryOptions>): string {
  const sel = JSON.stringify({ itemName: shop.itemName, orderId: shop.orderId });
  return String.raw`(async () => {
  ${PRESS_KIT_JS}
  ${ORDER_DATES_JS}
  ${ORDER_CARDS_JS}
  const TODAY = ${JSON.stringify(o.today)};
  const SINCE = ${JSON.stringify(o.since)};
  const HINT = ${JSON.stringify(shop.cardHint)};
  const SEL = ${sel};
  const CAP = ${o.max};
  const MAX_IT = ${o.maxIterations};
  const MARK = ${JSON.stringify(MARK)};
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => !!el && el.getClientRects().length > 0;
  for (const end = Date.now() + ${o.waitMs}; findOrderCards(TODAY, HINT).length === 0 && Date.now() < end; ) await sleep(400);
  const s = flockState(${JSON.stringify(KEY)}, true);
  s.orders = []; s.keys = {}; s.prevCount = -1; s.stale = 0; s.iteration = 0; s.oldest = null; s.reason = null;
  s.step = async () => {
    s.iteration += 1;
    flockMark(MARK, null);
    for (const card of findOrderCards(TODAY, HINT)) {
      const o = readOrderCard(card, TODAY, SEL);
      if (!o.orderId && !o.date && o.itemSummary.length === 0) continue;
      const key = o.orderId || [o.date, o.dateText, o.total, o.itemSummary.join(",")].join("|");
      if (s.keys[key]) continue;
      s.keys[key] = true;
      s.orders.push(o);
    }
    const dates = s.orders.map((o) => o.date).filter(Boolean).sort();
    s.oldest = dates[0] || null;
    const d = historyStep({ since: SINCE, oldest: s.oldest, count: s.orders.length, prevCount: s.prevCount, stale: s.stale, iteration: s.iteration, maxIterations: MAX_IT, cap: CAP });
    s.prevCount = s.orders.length;
    s.stale = d.stale;
    if (d.stop) { s.done = true; s.reason = d.reason; return; }
    const more = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(visible)
      .find((el) => { const t = flockText(el); return t.length < 40 && /^(show|load|view|see)\s+more\b/i.test(t); });
    if (more) flockMark(MARK, more);
  };
  await s.step();
})()`;
}

/** `count` more loads: a press on the marked "… more" button (skipped when none), a real wheel scroll, a wait, the next read. */
export function historyLoadSteps(count: number): PageAction[] {
  const next = String.raw`(async () => { const s = (window[Symbol.for("flock.state")] || {})[${JSON.stringify(KEY)}]; if (s && !s.done && s.step) await s.step(); })()`;
  return Array.from({ length: count }, () => [
    clickTarget(MARK, true),
    { action: "scroll", deltaY: 2400 },
    { action: "wait", delay: 1500 },
    { action: "evaluate", script: next },
  ]).flat();
}

export const historyPendingScript = String.raw`(() => { const s = (window[Symbol.for("flock.state")] || {})[${JSON.stringify(KEY)}]; return JSON.stringify({ pending: !!(s && !s.done && s.step), ready: !!s }); })()`;
export const historyFinishScript = String.raw`(() => { const s = (window[Symbol.for("flock.state")] || {})[${JSON.stringify(KEY)}] || {}; return JSON.stringify({ orders: s.orders || [], reason: s.reason || (s.done ? null : "unfinished"), oldest: s.oldest || null, iterations: s.iteration || 0 }); })()`;

const parse = (c: unknown): any => { try { return JSON.parse(String(c ?? "")); } catch { return null; } };

export interface HistoryResult {
  orders: HistoryOrder[];
  since: string;
  reachedSince: boolean;
  oldestDate: string | null;
  stopReason: string | null;
  loaded: number;
  totalOrders: number;
}

/** Reads the shop's order history back to `since`, newest first. */
export async function readOrderHistory(shop: HistoryShop, opts: HistoryOptions): Promise<HistoryResult> {
  const o: Required<HistoryOptions> = { maxIterations: 40, waitMs: 10000, ...opts };
  const created = await persistentCreate(shop.config, shop.ordersUrl, [{ action: "evaluate", script: historyStartScript(shop, o) }]);
  const id: string = created?.persistentSessionId || "";
  if (!id) errorJson("CRAWL_ERROR", `Flock's browser opened no session for ${shop.config.name}.`);
  let finish: any = null;
  let failure: string | null = null;
  try {
    let pending = parse((await persistentInteract(shop.config, id, [{ action: "evaluate", script: historyPendingScript }]))?.content)?.pending;
    for (let loads = 1; pending && loads < o.maxIterations; loads += PER_REQUEST) {
      const n = Math.min(PER_REQUEST, o.maxIterations - loads);
      const r = await persistentInteract(shop.config, id, [...historyLoadSteps(n), { action: "evaluate", script: historyPendingScript }]);
      pending = parse(r?.content)?.pending;
    }
    finish = parse((await persistentInteract(shop.config, id, [{ action: "evaluate", script: historyFinishScript }]))?.content);
  } catch (e: any) {
    failure = String(e?.message ?? e);
  } finally {
    await persistentClose(shop.config, id);
  }
  if (failure) errorJson("CRAWL_ERROR", `Could not read ${shop.config.name}'s order history: ${failure}`);
  if (!finish || !Array.isArray(finish.orders)) errorJson("PAGE_CHANGED", "Could not read order history. The service may have updated its layout.");
  const all: HistoryOrder[] = finish.orders.map((x: HistoryOrder, i: number) => ({ ...x, orderId: x.orderId || `unknown-${i}` }));
  const oldest: string | null = finish.oldest ?? null;
  const orders = inWindow(all, o.since, o.max);
  return {
    orders,
    since: o.since,
    reachedSince: !!oldest && oldest < o.since,
    oldestDate: oldest,
    stopReason: finish.reason ?? null,
    loaded: all.length,
    totalOrders: orders.length,
  };
}
