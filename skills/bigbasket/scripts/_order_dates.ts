/**
 * Order-history paging: the dates on an order card, and when to stop loading older orders. Written
 * once as page JavaScript (ORDER_DATES_JS), pasted into the order-history page scripts, and run in
 * the script itself through `orderDates()`, so the page and the script decide alike.
 *
 * The same file sits in bigbasket, zomato-blinkit and amazon (each package ships alone);
 * tests/grocery/order-history.test.ts keeps the three copies identical.
 */

/** Page JavaScript: `datesIn`, `parseOrderDate`, `historyStep`, `monthsBack`. No imports, no DOM. */
export const ORDER_DATES_JS = String.raw`
  /** Every date written in text, in order: [{ iso: "YYYY-MM-DD", at, text }]. today: "YYYY-MM-DD" (a date without a year is its latest one not after today). */
  function datesIn(text, today) {
    var t = String(text || "").replace(/\s+/g, " ");
    var ty = +today.slice(0, 4), tm = +today.slice(5, 7), td = +today.slice(8, 10);
    var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    var iso = function (y, m, d) {
      if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
      var dt = new Date(Date.UTC(y, m - 1, d));
      if (dt.getUTCMonth() !== m - 1) return null;
      return y + "-" + pad(m) + "-" + pad(d);
    };
    var year = function (y, m, d) {
      if (y) return y.length === 2 || y.charAt(0) === "'" ? 2000 + +y.replace("'", "") : +y;
      return m > tm || (m === tm && d > td) ? ty - 1 : ty;
    };
    var month = function (s) { return MONTHS[s.slice(0, 3).toLowerCase()]; };
    var MON = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
    var YEAR = "(?:,?\\s*(\\d{4}|'\\d{2})(?![\\d:]))?";
    var found = [];
    var add = function (at, len, v) { if (v) found.push({ iso: v, at: at, text: t.substr(at, len) }); };
    var m, re;
    re = /\b(\d{4})-(\d{2})-(\d{2})(?!\d)/g;
    while ((m = re.exec(t))) add(m.index, m[0].length, iso(+m[1], +m[2], +m[3]));
    re = new RegExp("\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:of\\s+)?" + MON + "\\b\\.?" + YEAR, "gi");
    while ((m = re.exec(t))) { var mo = month(m[2]), d = +m[1]; add(m.index, m[0].length, iso(year(m[3], mo, d), mo, d)); }
    re = new RegExp("\\b" + MON + "\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*:)" + YEAR, "gi");
    while ((m = re.exec(t))) { var mo2 = month(m[1]), d2 = +m[2]; add(m.index, m[0].length, iso(year(m[3], mo2, d2), mo2, d2)); }
    re = /\b(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})\b/g;
    while ((m = re.exec(t))) add(m.index, m[0].length, iso(+m[3], +m[2], +m[1]));
    re = /\b(today|yesterday)\b,?\s*(?:at\s*)?\d{1,2}[:.]\d{2}/gi;
    while ((m = re.exec(t))) {
      var back = m[1].toLowerCase() === "yesterday" ? 1 : 0;
      var dt = new Date(Date.UTC(ty, tm - 1, td - back));
      add(m.index, m[0].length, iso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()));
    }
    // A match inside an earlier one (the "29 Nov" of "Nov 29, 2026" read the other way) is dropped.
    found.sort(function (a, b) { return a.at - b.at || b.text.length - a.text.length; });
    var out = [], end = -1;
    for (var i = 0; i < found.length; i++) {
      if (found[i].at < end) continue;
      out.push(found[i]);
      end = found[i].at + found[i].text.length;
    }
    return out;
  }

  /** The first date written in text, as "YYYY-MM-DD", or null when there is none. */
  function parseOrderDate(text, today) {
    var all = datesIn(text, today);
    return all.length ? all[0].iso : null;
  }

  /** The day n months before today ("YYYY-MM-DD"), on the month's last day when it has no such day. */
  function monthsBack(today, n) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7) - n, d = +today.slice(8, 10);
    while (m < 1) { m += 12; y -= 1; }
    var last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return y + "-" + (m < 10 ? "0" : "") + m + "-" + ((d > last ? last : d) < 10 ? "0" : "") + (d > last ? last : d);
  }

  /**
   * After a read of the loaded orders: load more, or stop. s = { since, oldest (the oldest date read, or null), count
   * (orders read so far), prevCount (after the read before; -1 on the first), stale (reads in a row that added none),
   * iteration (1 on the first), maxIterations, cap }. → { stop, reason?: "since" | "cap" | "no-more" | "iterations", stale }.
   * "no-more": two loads in a row added no order (the list ended, or the page stopped loading).
   */
  function historyStep(s) {
    var stale = s.prevCount >= 0 && s.count <= s.prevCount ? (s.stale || 0) + 1 : 0;
    if (s.oldest && s.oldest < s.since) return { stop: true, reason: "since", stale: stale };
    if (s.count >= s.cap) return { stop: true, reason: "cap", stale: stale };
    if (stale >= 2) return { stop: true, reason: "no-more", stale: stale };
    if (s.iteration >= s.maxIterations) return { stop: true, reason: "iterations", stale: stale };
    return { stop: false, stale: stale };
  }
`;

export interface FoundDate { iso: string; at: number; text: string }
export interface StepState { since: string; oldest: string | null; count: number; prevCount: number; stale: number; iteration: number; maxIterations: number; cap: number }
export interface StepDecision { stop: boolean; reason?: "since" | "cap" | "no-more" | "iterations"; stale: number }
export interface OrderDates {
  datesIn(text: string, today: string): FoundDate[];
  parseOrderDate(text: string, today: string): string | null;
  monthsBack(today: string, n: number): string;
  historyStep(s: StepState): StepDecision;
}

/** The page functions, for the script itself and the tests. */
export function orderDates(): OrderDates {
  return new Function(`${ORDER_DATES_JS}; return { datesIn, parseOrderDate, monthsBack, historyStep };`)() as OrderDates;
}

/** Today in the owner's time zone (FLOCK_TIMEZONE, else the machine's), "YYYY-MM-DD". */
export function todayIso(now = new Date(), timeZone = process.env.FLOCK_TIMEZONE || undefined): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  }
}

/**
 * The `since` param: a valid "YYYY-MM-DD" not after today, else 3 months before today. → { since, defaulted }.
 * A since after today is today.
 */
export function sinceFrom(param: unknown, today: string): { since: string; defaulted: boolean } {
  const s = String(param ?? "").trim();
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  if (!ok) return { since: orderDates().monthsBack(today, 3), defaulted: true };
  return { since: s > today ? today : s, defaulted: false };
}

/** maxResults: an optional upper bound, 1..cap; cap when unset. */
export function maxFrom(param: unknown, cap = 150): number {
  const n = parseInt(String(param ?? ""), 10);
  if (isNaN(n)) return cap;
  return Math.min(cap, Math.max(1, n));
}

/** Orders inside the window (dated on or after since; an order whose date could not be read is kept), at most max, in the page's order. */
export function inWindow<T extends { date: string | null }>(orders: T[], since: string, max: number): T[] {
  return orders.filter((o) => !o.date || o.date >= since).slice(0, max);
}
