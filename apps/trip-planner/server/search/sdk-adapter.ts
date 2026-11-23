// Lane F's platform.search answers `{ ok: true, data } | { ok: false, code, message }` in its own shapes; this maps
// them onto the search lane's SearchApi (types.ts). Pure: no kit, no SDK import, so it tests with a fake platform.
import type { ApiResult, CandidateInput, SearchApi } from "./types";

type LaneFResult = { ok: true; data: any } | { ok: false; code: string; message: string };
type LaneFSearch = Partial<Record<"hotels" | "hotel" | "flights" | "web", (req: any) => Promise<LaneFResult>>>;
type Fail = Extract<ApiResult<unknown>, { ok: false }>;

const UNAVAILABLE = new Set(["not_declared", "not_linked", "unavailable", "upstream_unavailable"]);
const QUOTA = new Set(["daily_budget", "out_of_credits", "rate_limited"]);

export function mapCode(code: string): Fail["code"] {
  if (UNAVAILABLE.has(code)) return "unavailable";
  if (QUOTA.has(code)) return "quota";
  if (code === "bad_request") return "bad_request";
  return "error";
}

/** Calls one lane F method and maps its answer; a missing method is `unavailable`, a throw is `error`. */
async function call<T>(search: LaneFSearch, method: keyof LaneFSearch, req: unknown, map: (data: any) => T): Promise<ApiResult<T>> {
  const f = search[method];
  if (typeof f !== "function") return { ok: false, code: "unavailable", message: `search.${method} is not available on this Flock` };
  try {
    const r = await f.call(search, req);
    if (!r || typeof r !== "object") return { ok: false, code: "error", message: `search.${method} gave no answer` };
    if (r.ok === true) return { ok: true, items: map(r.data) };
    return { ok: false, code: mapCode(String(r.code)), message: String(r.message ?? r.code) };
  } catch (e) {
    return { ok: false, code: "error", message: e instanceof Error ? e.message : String(e) };
  }
}

const nightsBetween = (a: string, b: string) => Math.max(1, Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));

/**
 * offer.url is never empty: an API option without its own link points at a Google search for it instead
 * (Google Hotels for the name and place; Google Flights for the route and date), which the person can open.
 */
export const googleHotelsUrl = (name: string, place: string) => `https://www.google.com/travel/search?q=${encodeURIComponent(`${name} ${place}`.trim())}`;
export const googleFlightsUrl = (from: string, to: string, date: string) => `https://www.google.com/travel/flights?q=${encodeURIComponent(`Flights from ${from} to ${to} on ${date}`)}`;

/** A lane F HotelOption as a stay candidate (null when it has no price at all). Ratings arrive out of 5. */
export function hotelToCandidate(o: any, q: { place: string; check_in: string; check_out: string }): CandidateInput | null {
  if (!o || typeof o.name !== "string" || !o.name) return null;
  const perNight = typeof o.price_per_night === "number" ? o.price_per_night : undefined;
  const total = typeof o.price_total === "number" ? o.price_total : perNight !== undefined ? perNight * nightsBetween(q.check_in, q.check_out) : undefined;
  if (total === undefined) return null;
  const c: CandidateInput = {
    kind: "stay",
    name: o.name,
    offer: { site: "google", price_total: total, ...(perNight !== undefined ? { price_per_night: perNight } : {}), url: o.link || googleHotelsUrl(o.name, q.place) },
  };
  if (typeof o.lat === "number" && typeof o.lng === "number") { c.lat = o.lat; c.lng = o.lng; }
  if (typeof o.rating === "number") { c.rating = o.rating; c.rating_scale = 5; }
  if (typeof o.reviews === "number") c.reviews = o.reviews;
  if (o.property_token) c.property_token = o.property_token;
  // Which photo shows a room is unknown from the API: `room` is left unset.
  const photos = (Array.isArray(o.images) ? o.images : []).filter((u: unknown) => typeof u === "string" && u).map((url: string) => ({ url }));
  if (photos.length) c.photos = photos;
  return c;
}

/** A lane F FlightOption as a flight candidate: route from the first and last legs, number and carrier from the first. Null without a price or legs. */
export function flightToCandidate(o: any, q: { from: string; to: string; date: string }): CandidateInput | null {
  const legs = Array.isArray(o?.legs) ? o.legs : [];
  if (!legs.length || typeof o.price !== "number") return null;
  const first = legs[0], last = legs[legs.length - 1];
  return {
    kind: "flight",
    name: `${first.airline} ${first.number}`,
    trip: { number: first.number, carrier: first.airline, from: first.from, to: last.to, depart_at: first.depart_at, arrive_at: last.arrive_at, stops: o.stops ?? legs.length - 1, duration_min: o.total_duration_min },
    // Lane F's price is the fare for the travellers in the request (adults + children), i.e. the whole ticket.
    offer: { site: "google", price_total: o.price, url: googleFlightsUrl(q.from, q.to, q.date) },
  };
}

const keep = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null);

/** The search lane's SearchApi over lane F's platform.search. */
export function adaptSearch(search: LaneFSearch): SearchApi {
  return {
    hotels: (q) => call(search, "hotels",
      { q: q.place, check_in: q.check_in, check_out: q.check_out, adults: q.adults, children_ages: q.children_ages, currency: q.currency },
      (d) => keep((d?.options ?? []).map((o: any) => hotelToCandidate(o, q)))),
    hotel: (q) => call(search, "hotel",
      { property_token: q.property_token, check_in: q.check_in, check_out: q.check_out, adults: q.adults, ...(q.children_ages ? { children_ages: q.children_ages } : {}), currency: "INR" },
      (d) => ({
        photos: (d?.images ?? []).map((url: string) => ({ url })),
        recent_reviews: [],  // lane F gives review topics, not review texts
        ...(typeof d?.lat === "number" ? { lat: d.lat } : {}),
        ...(typeof d?.lng === "number" ? { lng: d.lng } : {}),
      })),
    flights: (q) => call(search, "flights",
      { from: q.from, to: q.to, date: q.date, ...(q.return_date ? { return_date: q.return_date } : {}), adults: q.adults, children: q.children, currency: q.currency },
      (d) => keep((d?.options ?? []).map((o: any) => flightToCandidate(o, q)))),
    web: (q) => call(search, "web", { query: q.query, num: Math.min(10, q.max) },
      (d) => (d?.results ?? []).map((r: any) => ({ title: r.title, url: r.url, text: r.snippet ?? "" }))),
  };
}
