/** One price for a candidate from one site. */
/** `api` marks a price the search API found (one of Parallel's sellers), so it is never taken for a site job's answer. */
export type Offer = { site: string; price_total: number; price_per_night?: number; points_price?: string; url: string; cancellation?: string; member_price?: boolean; api?: boolean };

/** Parallel's word for a stay's rating, in place of a number. */
export type RatingTier = "fair" | "good" | "great" | "excellent";
export const RATING_TIERS: readonly RatingTier[] = ["fair", "good", "great", "excellent"];

/** A photo link (https). Older rows may still hold `{ url, room }` objects: read them through intake.ts cleanPhotos. */
export type Photo = string;
export type RecentReview = { text: string; date?: string };
export type Trip = { number: string; carrier: string; from: string; to: string; depart_at: string; arrive_at: string; stops: number; duration_min: number; baggage_kg?: number; class?: string };

/** What a site (or the API) hands us for one option. */
export type CandidateInput = {
  kind: "stay" | "flight" | "train";
  name: string;
  lat?: number; lng?: number;
  rating?: number;
  /** Scale of `rating`. Absent: the site's own scale, else 5 or under is /5 (intake.ts normaliseRating). Stored out of 10. */
  rating_scale?: 5 | 10;
  reviews?: number;
  /** The search API's tier, when it gives no number. */
  rating_tier?: RatingTier;
  property_type?: "hotel" | "vacation_rental";
  offer: Offer;
  photos?: Photo[];
  recent_reviews?: RecentReview[];
  trip?: Trip;
  property_token?: string;
};

export type ApiResult<T> = { ok: true; items: T } | { ok: false; code: "unavailable" | "quota" | "bad_request" | "error"; message: string };

export type SearchApi = {
  hotels(q: { place: string; check_in: string; check_out: string; adults: number; children_ages: number[]; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>;
  flights(q: { from: string; to: string; date: string; return_date?: string; adults: number; children: number; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>;
  /** `queries` (1 to 3 short keyword searches) are sent as Parallel's search_queries; `query` stays the fallback. */
  web(q: { query: string; max: number; queries?: string[] }): Promise<ApiResult<{ title: string; url: string; text: string }[]>>;
  places(q: { query: string; near?: string; max?: number }): Promise<ApiResult<{ name: string; lat?: number; lng?: number; address?: string }[]>>;
};

/**
 * A `candidates` table row with the JSON columns PARSED (callers parse on read and
 * stringify on write). `id` and `run_id` are optional: mergeCandidates leaves them off
 * new rows, the caller sets run_id and the kit assigns id on insert (kitColumns' $defaultFn).
 * `rating` is out of 10; `rating_site` is the site it was kept from.
 */
export type CandidateRow = {
  id?: string;
  run_id?: string | null;
  kind: "stay" | "flight" | "train";
  key: string;
  name: string | null;
  lat: number | null;
  lng: number | null;
  rating: number | null;
  rating_site: string | null;
  reviews: number | null;
  /** The best tier any source gave (null when none did). Optional so older fixtures need not carry it. */
  rating_tier?: RatingTier | null;
  offers: Offer[];
  photos: Photo[];
  recent_reviews: RecentReview[];
  trip: Trip | null;
  property_token: string | null;
  state?: string;
  [extra: string]: unknown;
};
