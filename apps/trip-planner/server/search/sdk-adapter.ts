// Lane F's platform.search answers `{ ok: true, data } | { ok: false, code, message }` in its own shapes (its final
// HotelsRequest/FlightsRequest/PlacesRequest/WebRequest names); this maps them onto the search lane's SearchApi (types.ts). Pure: no kit, no SDK import, so it tests with a fake platform.
// Search is Parallel only: hotels, flights, places and web. Hotel options carry a rating tier (not a number) and one
// offer per seller; the numbers come later, from the agent reading the finalists' seller pages (look-closer).
import { RATING_TIERS, type ApiResult, type CandidateInput, type RatingTier, type SearchApi } from "./types";

type LaneFResult = { ok: true; data: any } | { ok: false; code: string; message: string };
type LaneFSearch = Partial<Record<"hotels" | "flights" | "places" | "web", (req: any) => Promise<LaneFResult>>>;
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

const KNOWN_SELLERS = ["booking", "makemytrip", "goibibo", "airbnb", "agoda", "expedia", "cleartrip", "yatra"];

/** A seller's name as the rating bars and site jobs know it: "Booking.com" → "booking", "Make My Trip" → "makemytrip"; else its first word. */
export function sellerSite(seller: string): string {
  const s = seller.trim().toLowerCase();
  const compact = s.replace(/[^a-z0-9]/g, "");
  const known = KNOWN_SELLERS.find((k) => compact.includes(k));
  if (known) return known;
  return (s.split(/\s+/)[0] ?? "").replace(/\.(com|in|co|net|org)(\.[a-z]+)?$/, "").replace(/[^a-z0-9]/g, "") || "web";
}

/** The site a link points at, as sellerSite names it ("https://www.teavalley.example/x" → "teavalley"); "web" without a usable link. */
function siteOfUrl(url: unknown): string {
  if (typeof url !== "string") return "web";
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const known = KNOWN_SELLERS.find((k) => host.includes(k));
    return known ?? (host.split(".")[0] || "web");
  } catch { return "web"; }
}

const keep = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const isTier = (x: unknown): x is RatingTier => (RATING_TIERS as readonly unknown[]).includes(x);

/**
 * A lane F (Parallel) HotelOption as stay candidates: one per seller offer, all with the same name, coordinates,
 * photos and tier, so mergeCandidates folds them into one candidate carrying every seller's price. An option with
 * no usable offers is one candidate from the option itself. An offer (or option) without any price, or an offer
 * without a link, is skipped; an offer without a seller is filed under its link's site; the option's own link falls
 * back to a Google Hotels search.
 */
export function hotelToCandidates(o: any, q: { place: string; check_in: string; check_out: string }): CandidateInput[] {
  if (!o || typeof o.name !== "string" || !o.name) return [];
  const nights = nightsBetween(q.check_in, q.check_out);
  const base: Omit<CandidateInput, "offer"> = { kind: "stay", name: o.name };
  if (typeof o.lat === "number" && typeof o.lng === "number") { base.lat = o.lat; base.lng = o.lng; }
  if (isTier(o.rating_tier)) base.rating_tier = o.rating_tier;
  if (o.property_type === "hotel" || o.property_type === "vacation_rental") base.property_type = o.property_type;
  // Parallel's images, as links (https only, at most 12): the photo check looks at them with the agent's own.
  const photos: string[] = [...new Set<string>((Array.isArray(o.images) ? o.images : []).filter((u: unknown): u is string => typeof u === "string" && u.startsWith("https://")))].slice(0, 12);
  if (photos.length) base.photos = photos;
  const priced = (x: any) => {
    const perNight = num(x?.price_per_night);
    const total = num(x?.total_price) ?? num(x?.price_total) ?? (perNight !== undefined ? perNight * nights : undefined);
    return total === undefined ? null : { price_total: total, ...(perNight !== undefined ? { price_per_night: perNight } : {}) };
  };
  const offers = Array.isArray(o.offers) ? o.offers : [];
  const out: CandidateInput[] = [];
  for (const f of offers) {
    const p = priced(f);
    if (!p || typeof f?.url !== "string" || !f.url) continue;
    const free = f.free_cancellation ?? o.free_cancellation;
    const site = typeof f.seller === "string" && f.seller.trim() ? sellerSite(f.seller) : siteOfUrl(f.url);
    out.push({ ...base, offer: { site, ...p, url: f.url, ...(free === true ? { cancellation: "Free cancellation" } : {}), api: true } });
  }
  if (out.length) return out;
  const p = priced(o);
  if (!p) return [];
  const hasUrl = typeof o.url === "string" && o.url;
  return [{ ...base, offer: {
    site: hasUrl ? siteOfUrl(o.url) : "web", ...p, url: hasUrl ? o.url : googleHotelsUrl(o.name, q.place),
    ...(o.free_cancellation === true ? { cancellation: "Free cancellation" } : {}), api: true,
  } }];
}

/** One leg of a lane F FlightOption as a flight candidate: number and carrier from the leg's first segment. Null without the leg. */
function legToCandidate(leg: any, price: number, site: string, url: string): CandidateInput | null {
  if (!leg || typeof leg !== "object") return null;
  const segs = Array.isArray(leg.segments) ? leg.segments : [];
  const first = segs[0] ?? {};
  const number = String(first.flight_number ?? "");
  const carrier = String(first.airline ?? "");
  const duration = num(leg.duration_min) ?? segs.reduce((t: number, x: any) => t + (num(x?.duration_min) ?? 0), 0);
  // Baggage is not in Parallel's answer: baggage_kg stays unknown.
  return {
    kind: "flight",
    name: [carrier, number].filter(Boolean).join(" ") || `${leg.from}→${leg.to}`,
    trip: { number, carrier, from: leg.from, to: leg.to, depart_at: leg.depart_at, arrive_at: leg.arrive_at, stops: num(leg.stops) ?? Math.max(0, segs.length - 1), duration_min: duration },
    offer: { site, price_total: price, url, api: true },
  };
}

/**
 * A lane F FlightOption as flight candidates. The price is the total for every traveller in the request (the whole
 * party's ticket). Searches are one way per direction, so an option normally has only `outbound`: one candidate at
 * the full price. An option that also carries `inbound` (Parallel answered with a round trip) gives two candidates,
 * the outbound leg and the inbound leg, each priced at HALF the round-trip total: an approximation, since the real
 * one-way fares need not split evenly. None without a price or an outbound leg.
 */
export function flightToCandidates(o: any, q: { from: string; to: string; date: string }): CandidateInput[] {
  if (!o?.outbound || typeof o.price !== "number" || !Number.isFinite(o.price)) return [];
  const hasUrl = typeof o.url === "string" && !!o.url;
  const site = hasUrl ? siteOfUrl(o.url) : "google";
  const url = hasUrl ? o.url : googleFlightsUrl(q.from, q.to, q.date);
  const round = !!o.inbound && typeof o.inbound === "object";
  const price = round ? o.price / 2 : o.price;
  return keep([legToCandidate(o.outbound, price, site, url), round ? legToCandidate(o.inbound, price, site, url) : null]);
}


/** The search lane's SearchApi over lane F's platform.search. */
export function adaptSearch(search: LaneFSearch): SearchApi {
  return {
    hotels: (q) => call(search, "hotels",
      { location: q.place, check_in_date: q.check_in, check_out_date: q.check_out, adults: q.adults, children_ages: q.children_ages, currency: q.currency },
      (d) => (Array.isArray(d?.options) ? d.options : []).flatMap((o: any) => hotelToCandidates(o, q))),
    flights: (q) => call(search, "flights",
      { origins: [q.from], destinations: [q.to], departure_date: q.date, ...(q.return_date ? { return_date: q.return_date } : {}), adults: q.adults, children: q.children, currency: q.currency },
      (d) => (Array.isArray(d?.options) ? d.options : []).flatMap((o: any) => flightToCandidates(o, q))),
    web: (q) => call(search, "web", { query: q.query, num: Math.min(10, q.max), ...(q.queries?.length ? { search_queries: q.queries.slice(0, 3) } : {}) },
      (d) => (d?.results ?? []).map((r: any) => ({ title: r.title, url: r.url, text: r.snippet ?? "" }))),
    places: (q) => call(search, "places", { query: q.query, ...(q.near ? { location: q.near } : {}), ...(q.max ? { max_results: Math.min(20, q.max) } : {}) },
      (d) => {
        const list = Array.isArray(d?.options) ? d.options : Array.isArray(d?.places) ? d.places : Array.isArray(d?.results) ? d.results : [];
        return list.filter((p: any) => p && typeof p.name === "string" && p.name).map((p: any) => ({
          name: p.name,
          ...(typeof p.lat === "number" && typeof p.lng === "number" ? { lat: p.lat, lng: p.lng } : {}),
          ...(typeof p.address === "string" ? { address: p.address } : {}),
        }));
      }),
  };
}
