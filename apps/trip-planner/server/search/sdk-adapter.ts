// The search tool's answers mapped onto this app's candidates. The paired agent calls Flock's agent tool `search` with the
// queries this app builds (hotelsQuery / flightsQuery: exactly the body FWS POST /v1/search/:kind takes), reads the
// answer itself and sends the options with add_candidates. candidatesFrom maps a raw answer the same way (the evals and
// tests use it). Pure: no kit, no SDK import.
// Search is Parallel only. Hotel options carry a rating tier (not a number) and one offer per seller; the numbers come
// later, from the agent reading the finalists' seller pages (look-closer).
import { RATING_TIERS, type CandidateInput, type RatingTier } from "./types";
import { knownSite } from "./sites";

/** The search tool kinds this app asks for itself (places and web are the agent's own, for things to do). */
export type ToolKind = "hotels" | "flights";
export type HotelsQuery = { location: string; check_in_date: string; check_out_date: string; adults: number; children_ages: number[]; currency: "INR" };
export type FlightsQuery = { origins: string[]; destinations: string[]; departure_date: string; return_date?: string; adults: number; children: number; currency: "INR" };

/** The hotels search body for a stay: the place and the trip's dates. */
export const hotelsQuery = (q: { place: string; check_in: string; check_out: string; adults: number; children_ages: number[]; currency: "INR" }): HotelsQuery =>
  ({ location: q.place, check_in_date: q.check_in, check_out_date: q.check_out, adults: q.adults, children_ages: q.children_ages, currency: q.currency });

/** The flights search body for one direction (one way unless return_date is given). */
export const flightsQuery = (q: { from: string; to: string; date: string; return_date?: string; adults: number; children: number; currency: "INR" }): FlightsQuery =>
  ({ origins: [q.from], destinations: [q.to], departure_date: q.date, ...(q.return_date ? { return_date: q.return_date } : {}), adults: q.adults, children: q.children, currency: q.currency });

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
  // A site this app knows by any of its names ("HDFC SmartBuy" → "smartbuy").
  const site = knownSite(seller);
  if (site) return site.id;
  const s = seller.trim().toLowerCase();
  const compact = s.replace(/[^a-z0-9]/g, "");
  const known = KNOWN_SELLERS.find((k) => compact.includes(k));
  if (known) return known;
  return (s.split(/\s+/)[0] ?? "").replace(/\.(com|in|co|net|org)(\.[a-z]+)?$/, "").replace(/[^a-z0-9]/g, "") || "web";
}

/** The site a link points at, as sellerSite names it ("https://www.teavalley.example/x" → "teavalley"); "web" without a usable link. */
export function siteOfUrl(url: unknown): string {
  if (typeof url !== "string") return "web";
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    const site = knownSite(host);
    if (site) return site.id;
    const known = KNOWN_SELLERS.find((k) => host.includes(k));
    return known ?? (host.split(".")[0] || "web");
  } catch { return "web"; }
}

const keep = <T>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const isTier = (x: unknown): x is RatingTier => (RATING_TIERS as readonly unknown[]).includes(x);

/**
 * A Parallel HotelOption as stay candidates: one per seller offer, all with the same name, coordinates,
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

/** One leg of a Parallel FlightOption as a flight candidate: number and carrier from the leg's first segment. Null without the leg. */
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
 * A Parallel FlightOption as flight candidates. The price is the total for every traveller in the request (the whole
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


/**
 * A search tool answer's `data` (options under `options`) as candidates, read against the query that asked for it
 * (its place and dates give the Google fallback links and the nights). Anything that is not an option is skipped.
 */
export function candidatesFrom(kind: ToolKind, data: unknown, query: HotelsQuery | FlightsQuery): CandidateInput[] {
  const options: unknown[] = Array.isArray((data as any)?.options) ? (data as any).options : [];
  if (kind === "hotels") {
    const h = query as HotelsQuery;
    return options.flatMap((o) => hotelToCandidates(o, { place: h.location, check_in: h.check_in_date, check_out: h.check_out_date }));
  }
  const f = query as FlightsQuery;
  return options.flatMap((o) => flightToCandidates(o, { from: f.origins?.[0] ?? "", to: f.destinations?.[0] ?? "", date: f.departure_date }));
}
