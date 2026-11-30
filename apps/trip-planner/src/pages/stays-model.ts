// The Stays page's filters and sorting, and the Route page's one line about a stop's stays. Pure: the page draws what these say.
import { formatMoney } from "./route-model";
import { byRating, ratingSite, type Rated } from "./compare-model";

/** What the filters read of one stay (a slice of the /api/compare option). */
export interface StayLike extends Rated {
  site_label: string; price_per_night: number | null; currency: string | null;
  cancellation: string | null; highlights: string[];
}

/** A band of nightly prices: min is in, max is out; null = open on that side. */
export interface PriceBand { min: number | null; max: number | null }
export interface LabelledBand extends PriceBand { id: string; label: string }
export interface Facet { label: string; count: number }
export type RatingChoice = "any" | "top";
export type StaySort = "rank" | "price" | "rating";
export interface StayFilters {
  price: PriceBand | null;
  /** Site labels picked; none = every site. */
  sites: string[];
  /** Must-haves picked: a stay needs all of them. */
  must: string[];
  rating: RatingChoice;
}
export const NO_FILTERS: StayFilters = { price: null, sites: [], must: [], rating: "any" };
export const filtersOn = (f: StayFilters): boolean => f.price != null || f.sites.length > 0 || f.must.length > 0 || f.rating !== "any";

const inBand = (p: number | null, b: PriceBand): boolean => p != null && (b.min == null || p >= b.min) && (b.max == null || p < b.max);

/** Up to three bands of the stays' own nightly prices, cut at round numbers; only bands a stay is in, and none when that
 *  leaves fewer than two (nothing to choose between). */
export function priceBands(options: readonly StayLike[], currency: string): LabelledBand[] {
  const priced = options.filter((o) => o.price_per_night != null);
  if (priced.length < 2) return [];
  const prices = priced.map((o) => o.price_per_night!);
  const min = Math.min(...prices), max = Math.max(...prices);
  if (min === max) return [];
  // The smallest round step (1, 2 or 5 times a power of ten, at least a tenth of the top price) whose three bands reach the top price.
  let step = 0;
  for (let pow = 1; !step && pow <= 1e12; pow *= 10) {
    for (const m of [1, 2, 5]) {
      const s = m * pow;
      if (s >= max / 10 && (Math.floor(min / s) + 3) * s > max) { step = s; break; }
    }
  }
  if (!step) return [];
  const c1 = (Math.floor(min / step) + 1) * step, c2 = c1 + step;
  const cur = priced.find((o) => o.currency)?.currency || currency;
  const m = (n: number) => formatMoney(n, cur);
  const bands: LabelledBand[] = [
    { id: "low", label: `Under ${m(c1)}`, min: null, max: c1 },
    { id: "mid", label: `${m(c1)}–${m(c2)}`, min: c1, max: c2 },
    { id: "high", label: `Over ${m(c2)}`, min: c2, max: null },
  ].filter((b) => prices.some((p) => inBand(p, b)));
  return bands.length > 1 ? bands : [];
}

/** The sites the stays are on, with how many each, in the order they first appear. */
export function siteFacet(options: readonly StayLike[]): Facet[] {
  const out: Facet[] = [];
  for (const o of options) {
    const had = out.find((f) => f.label === o.site_label);
    if (had) had.count++; else out.push({ label: o.site_label, count: 1 });
  }
  return out;
}

/** The must-haves the page offers, each with the words a listing uses for it. */
const MUST: { label: string; test: RegExp }[] = [
  { label: "Pool", test: /\bpool\b/i },
  { label: "Breakfast", test: /\bbreakfast\b/i },
  { label: "Parking", test: /\bparking\b/i },
  { label: "Air conditioning", test: /\bair[- ]?condition|\ba\/?c\b/i },
  { label: "Wifi", test: /\bwi-?fi\b/i },
  { label: "Family-friendly", test: /\bkids?\b|\bchild|\bfamil/i },
];
const FREE_CANCEL = "Free cancellation";

/** What one stay offers, in the page's words; a stay whose listing has not been read has none. */
export function mustHaves(o: Pick<StayLike, "highlights" | "cancellation">): string[] {
  const out = MUST.filter((m) => o.highlights.some((h) => m.test.test(h))).map((m) => m.label);
  if (o.cancellation && /\bfree\b/i.test(o.cancellation)) out.push(FREE_CANCEL);
  return out;
}

/** The must-haves at least one stay has, with how many stays have each. */
export function mustHaveFacet(options: readonly StayLike[]): Facet[] {
  const had = options.map(mustHaves);
  return [...MUST.map((m) => m.label), FREE_CANCEL]
    .map((label) => ({ label, count: had.filter((h) => h.includes(label)).length }))
    .filter((f) => f.count > 0);
}

/** The stays at or above their own site's median rating. Sites rate on scales that do not compare, so "well rated" is
 *  always within a site; a site's only rated stay counts. */
export function topHalfOfSite(options: readonly Rated[]): Set<string> {
  const bySite = new Map<string, number[]>();
  for (const o of options) if (o.rating != null) bySite.set(ratingSite(o), [...(bySite.get(ratingSite(o)) ?? []), o.rating]);
  const median = new Map<string, number>();
  for (const [site, list] of bySite) {
    const s = [...list].sort((a, b) => a - b), mid = s.length >> 1;
    median.set(site, s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2);
  }
  return new Set(options.filter((o) => o.rating != null && o.rating >= median.get(ratingSite(o))!).map((o) => o.id));
}

/** The stays the filters leave, in the order given. "Top half" is of the list given (one stop's stays). */
export function filterStays<T extends StayLike>(options: readonly T[], f: StayFilters): T[] {
  const top = f.rating === "top" ? topHalfOfSite(options) : null;
  return options.filter((o) => {
    if (f.price && !inBand(o.price_per_night, f.price)) return false;
    if (f.sites.length && !f.sites.includes(o.site_label)) return false;
    if (f.must.length) { const has = mustHaves(o); if (!f.must.every((m) => has.includes(m))) return false; }
    return !top || top.has(o.id);
  });
}

export function sortStays<T extends StayLike>(options: readonly T[], sort: StaySort): T[] {
  if (sort === "price") return [...options].sort((a, b) => (a.price_per_night ?? Infinity) - (b.price_per_night ?? Infinity));
  if (sort === "rating") return byRating(options);   // within a site (compare-model.ts)
  return [...options];
}

/** The Route page's line for a stop's stays: "8 stays · from ₹4,305 a night". */
export function staySummary(options: readonly { price_per_night: number | null }[], currency: string): string {
  const n = options.length, count = `${n} stay${n === 1 ? "" : "s"}`;
  const prices = options.map((o) => o.price_per_night).filter((p): p is number => p != null);
  if (!prices.length) return count;
  return `${count} · ${n > 1 ? "from " : ""}${formatMoney(Math.min(...prices), currency)} a night`;
}

/** What the stop switcher reads of one stop of the /api/compare feed. */
export interface StopLike { row_id: string; place: string | null; nights: number | null; options: readonly { chosen: boolean }[] }
export interface StopTab { row_id: string; place: string; nights: string; count: number; chosen: boolean; label: string }

/** One tab per stop that has stays, in route order: "Wayanad · 3 nights · 8", and whether its stay is chosen. */
export function stopTabs(stops: readonly StopLike[]): StopTab[] {
  return stops.filter((s) => s.options.length).map((s) => {
    const place = s.place ?? "Stay", nights = s.nights == null ? "" : `${s.nights} night${s.nights === 1 ? "" : "s"}`;
    return { row_id: s.row_id, place, nights, count: s.options.length, chosen: s.options.some((o) => o.chosen), label: [place, nights, String(s.options.length)].filter(Boolean).join(" · ") };
  });
}

/** The stop the page opens on: the first with stays and none chosen yet, else the first with stays. */
export function defaultStop(stops: readonly StopLike[]): string | null {
  const tabs = stopTabs(stops);
  return (tabs.find((t) => !t.chosen) ?? tabs[0])?.row_id ?? null;
}

/** The stop to show: the one the address names when it has stays, else the default. */
export function pickStop(stops: readonly StopLike[], asked: string | null): string | null {
  return asked && stopTabs(stops).some((t) => t.row_id === asked) ? asked : defaultStop(stops);
}

/** The stop in the address, "#/stays/<row_id>"; null for "#/stays" alone or another page. */
export function stopFromHash(hash: string): string | null {
  const m = /^#\/stays\/([^/?]+)/.exec(hash);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}
export const staysHash = (rowId?: string | null): string => (rowId ? `#/stays/${encodeURIComponent(rowId)}` : "#/stays");

/** The page of a hash path that may carry a sub-path ("stays/<row_id>" is the stays page); an unknown one is the fallback. */
export function pageOfHash(path: string, pages: readonly string[], fallback: string): string {
  const id = path.split("/")[0];
  return pages.includes(id) ? id : fallback;
}
