import { normaliseRating, unionPhotos } from "./intake";
import { sellerSite } from "./sdk-adapter";
import { RATING_TIERS, type CandidateInput, type CandidateRow, type Offer, type RecentReview, type RatingTier } from "./types";

const DROP = new Set(["hotel", "resort", "the", "by", "and", "homestay", "villa"]);
const SAME_PLACE_M = 150;

/** Stays: name lower-cased, accents and punctuation stripped, filler words dropped. Flights/trains: `<number>@<depart_at>`. */
export function dedupeKey(c: { kind: string; name?: string | null; trip?: { number: string; depart_at: string } | null }): string {
  if (c.kind !== "stay" && c.trip) return `${c.trip.number}@${c.trip.depart_at}`;
  const raw = (c.name ?? "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
  const key = raw.replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w && !DROP.has(w)).join(" ");
  if (key) return key;
  // Nothing Latin left (Devanagari, CJK) or only filler words: keep the whole name, minus punctuation, so distinct hotels stay apart.
  return raw.replace(/[\p{P}\p{S}]/gu, " ").split(/\s+/).filter(Boolean).join(" ");
}

export function haversineM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}

const has = (c: { lat?: number | null; lng?: number | null }): c is { lat: number; lng: number } => typeof c.lat === "number" && typeof c.lng === "number";

/** Same key; for stays that also carry coordinates on both sides, the two must be within 150 m (the same name 2 km apart is two places). */
function same(row: CandidateRow, key: string, inc: CandidateInput): boolean {
  if (row.kind !== inc.kind || row.key !== key) return false;
  if (inc.kind === "stay" && has(row) && has(inc)) return haversineM(row, inc) <= SAME_PLACE_M;
  return true;
}

function union<T>(a: T[], b: T[], id: (x: T) => string, join?: (x: T, y: T) => T): T[] {
  const out = a.map((x) => x);
  for (const y of b) {
    const i = out.findIndex((x) => id(x) === id(y));
    if (i < 0) out.push(y); else if (join) out[i] = join(out[i], y);
  }
  return out;
}

/** The better of two tiers (null when neither is one). */
const bestTier = (a: RatingTier | null | undefined, b: RatingTier | null | undefined): RatingTier | null =>
  [a, b].filter((t): t is RatingTier => !!t && RATING_TIERS.includes(t)).sort((x, y) => RATING_TIERS.indexOf(y) - RATING_TIERS.indexOf(x))[0] ?? null;

function fold(row: CandidateRow, inc: CandidateInput): CandidateRow {
  // One price per seller: "Booking.com" from a site job and Parallel's "booking" are the same seller (the newer price stays).
  const seller = sellerSite(inc.offer.site);
  const offers: Offer[] = [...row.offers.filter((o) => sellerSite(o.site) !== seller), inc.offer].sort((a, b) => a.price_total - b.price_total);
  const out: CandidateRow = {
    ...row,
    offers,
    photos: unionPhotos(row.photos, inc.photos),
    recent_reviews: union<RecentReview>(row.recent_reviews, inc.recent_reviews ?? [], (r) => r.text),
    lat: row.lat ?? inc.lat ?? null,
    lng: row.lng ?? inc.lng ?? null,
    // A newer answer's train availability replaces the old one (it is the latest check); the rest of the trip stays.
    trip: row.trip ? (inc.trip?.availability !== undefined ? { ...row.trip, availability: inc.trip.availability } : row.trip) : inc.trip ?? null,
    property_token: row.property_token ?? inc.property_token ?? null,
    rating_tier: bestTier(row.rating_tier, inc.rating_tier),
  };
  // Rating: the source with the most reviews wins (a tie keeps what we have). Stored out of 10 (normaliseRating's scale rule).
  const ten = normaliseRating(inc.rating, inc.rating_scale, inc.offer.site);
  if (ten !== undefined) {
    const incReviews = inc.reviews ?? 0;
    if (row.rating == null || incReviews > (row.reviews ?? 0)) {
      out.rating = ten;
      out.reviews = inc.reviews ?? null;
      out.rating_site = inc.offer.site;
    }
  }
  return out;
}

function fresh(inc: CandidateInput, key: string): CandidateRow {
  return fold({ kind: inc.kind, key, name: inc.name, lat: null, lng: null, rating: null, rating_site: null, reviews: null, offers: [], photos: [], recent_reviews: [], trip: null, property_token: null, rating_tier: null }, inc);
}

/** Pure: folds incoming candidates into existing ones. `insert` rows have no id (the kit assigns it) and no run_id (the caller sets it). */
export function mergeCandidates(existing: CandidateRow[], incoming: CandidateInput[]): { insert: CandidateRow[]; update: CandidateRow[] } {
  const rows = existing.map((r) => ({ row: r, isNew: false, touched: false }));
  for (const inc of incoming) {
    const key = dedupeKey(inc);
    const hit = rows.find((e) => same(e.row, key, inc));
    if (hit) { hit.row = fold(hit.row, inc); hit.touched = true; }
    else rows.push({ row: fresh(inc, key), isNew: true, touched: true });
  }
  return { insert: rows.filter((e) => e.isNew).map((e) => e.row), update: rows.filter((e) => !e.isNew && e.touched).map((e) => e.row) };
}
