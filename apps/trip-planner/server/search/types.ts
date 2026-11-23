/** One price for a candidate from one site. */
export type Offer = { site: string; price_total: number; price_per_night?: number; points_price?: string; url: string; cancellation?: string; member_price?: boolean };

export type Photo = { url: string; room?: boolean };
export type RecentReview = { text: string; date?: string };
export type Trip = { number: string; carrier: string; from: string; to: string; depart_at: string; arrive_at: string; stops: number; duration_min: number; baggage_kg?: number; class?: string };

/** What a site (or the API) hands us for one option. */
export type CandidateInput = {
  kind: "stay" | "flight" | "train";
  name: string;
  lat?: number; lng?: number;
  rating?: number;
  /** Scale of `rating`. Absent means 10, the scale the table stores. */
  rating_scale?: 5 | 10;
  reviews?: number;
  offer: Offer;
  photos?: Photo[];
  recent_reviews?: RecentReview[];
  trip?: Trip;
  property_token?: string;
};

export type ApiResult<T> = { ok: true; items: T } | { ok: false; code: "unavailable" | "quota" | "bad_request" | "error"; message: string };

export type SearchApi = {
  hotels(q: { place: string; check_in: string; check_out: string; adults: number; children_ages: number[]; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>;
  hotel(q: { property_token: string; check_in: string; check_out: string; adults: number; children_ages?: number[] }): Promise<ApiResult<{ photos: Photo[]; recent_reviews: RecentReview[]; lat?: number; lng?: number }>>;
  flights(q: { from: string; to: string; date: string; return_date?: string; adults: number; children: number; currency: "INR" }): Promise<ApiResult<CandidateInput[]>>;
  web(q: { query: string; max: number }): Promise<ApiResult<{ title: string; url: string; text: string }[]>>;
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
  offers: Offer[];
  photos: Photo[];
  recent_reviews: RecentReview[];
  trip: Trip | null;
  property_token: string | null;
  state?: string;
  [extra: string]: unknown;
};
