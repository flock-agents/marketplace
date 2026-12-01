// What every entry point (add_candidates, add_details, the dedupe fold) does to a rating and to photos the agent posts.
// Pure: no kit, no zod, so it tests directly.
import { RATING_BARS } from "./filters";
import { sellerSite } from "./sdk-adapter";
import type { Photo, RecentReview } from "./types";

/**
 * A rating out of 10. The scale is the one given (5 or 10); else the site's own scale (its rating bar: Airbnb and
 * MakeMyTrip /5, Booking and Agoda /10); else a number of 5 or under is taken as /5. Undefined (the rating is dropped,
 * the option kept) for anything not a number, or below 0 or above 10 once on the /10 scale.
 */
export function normaliseRating(rating: unknown, scale: unknown, site: string | null | undefined): number | undefined {
  if (typeof rating !== "number" || !Number.isFinite(rating)) return undefined;
  const bar = site ? RATING_BARS[sellerSite(site)] : undefined;
  const s = scale === 5 || scale === 10 ? scale : bar ? bar.scale : rating <= 5 ? 5 : 10;
  const ten = s === 5 ? rating * 2 : rating;
  return ten < 0 || ten > 10 ? undefined : Math.round(ten * 100) / 100;
}

/** Only https links are kept as photos (a `javascript:`, `data:` or plain-http src never reaches the page or the model). */
export const isWebUrl = (u: unknown): u is string => {
  if (typeof u !== "string" || !u.trim()) return false;
  try { return new URL(u).protocol === "https:"; } catch { return false; }
};

/**
 * False for a photo address that will not load as written. Booking.com's photo server (bstatic.com/xdata/images/…) answers
 * only an address carrying the signature the page gave it (`k=`), and the signature is for that size: an address with the
 * size changed and the query dropped is refused (live 2026-11-30: 40 of 60 Wayanad photos were saved that way).
 */
export function loadsAsGiven(url: string): boolean {
  try {
    const u = new URL(url);
    const booking = /(^|\.)bstatic\.com$/i.test(u.hostname) && u.pathname.startsWith("/xdata/images/");
    return !booking || !!u.searchParams.get("k");
  } catch { return false; }
}

/** At most this many photos are kept per candidate. */
export const PHOTOS_MAX = 12;

/**
 * Photos as URLs: posted as links (`photos: string[]`) or the older `{ url, room }` objects (the room flag is
 * dropped), https only, each once, at most 12; anything not a list is none.
 */
export function cleanPhotos(raw: unknown): Photo[] {
  const out: Photo[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    const url = typeof p === "string" ? p : p && typeof p === "object" ? (p as any).url : undefined;
    if (!isWebUrl(url) || out.includes(url)) continue;
    if (out.length >= PHOTOS_MAX) break;
    out.push(url);
  }
  return out;
}

/** Two photo lists unioned by URL (the first's order first), cleaned and capped the same way. */
export const unionPhotos = (a: unknown, b: unknown): Photo[] => cleanPhotos([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]);

/** Recent reviews as posted (text, or `{ text, date }`), non-empty text only, each once; anything not a list is none. */
export function cleanReviews(raw: unknown): RecentReview[] {
  const out: RecentReview[] = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const text = typeof v === "string" ? v : v && typeof v === "object" && typeof (v as any).text === "string" ? (v as any).text : "";
    if (!text.trim() || out.some((r) => r.text === text)) continue;
    out.push(v && typeof v === "object" && typeof (v as any).date === "string" ? { text, date: (v as any).date } : { text });
  }
  return out;
}
