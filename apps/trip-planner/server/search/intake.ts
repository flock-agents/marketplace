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

/** Only web links are kept as photos (a `javascript:` or `data:` src never reaches the page). */
export const isWebUrl = (u: unknown): u is string => {
  if (typeof u !== "string" || !u.trim()) return false;
  try { const p = new URL(u).protocol; return p === "https:" || p === "http:"; } catch { return false; }
};

/** Photos as posted (a link, or `{ url, room }`), web links only, each once; anything not a list is none. */
export function cleanPhotos(raw: unknown): Photo[] {
  const out: Photo[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    const url = typeof p === "string" ? p : p && typeof p === "object" ? (p as any).url : undefined;
    if (!isWebUrl(url)) continue;
    const room = !!p && typeof p === "object" && (p as any).room === true;
    const i = out.findIndex((q) => q.url === url);
    if (i < 0) out.push(room ? { url, room } : { url }); else if (room) out[i] = { ...out[i], room: true };
  }
  return out;
}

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
