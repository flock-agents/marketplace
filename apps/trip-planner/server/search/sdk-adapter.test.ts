import { describe, it, expect } from "bun:test";
import { adaptSearch } from "./sdk-adapter";
import { platformSearchApi } from "./search-api";
import { mergeCandidates } from "./dedupe";
import { rankFlights } from "./rank";
import type { CandidateRow } from "./types";
import recordedHotels from "./fixtures/parallel-hotels.json";
import recordedFlights from "./fixtures/parallel-flights.json";

// A Parallel hotel option: a tier, not a numeric rating; one offer per seller.
const HOTEL = {
  name: "Tea Valley Resort", property_type: "hotel", rating_tier: "excellent", hotel_class: 4, price_per_night: 5000, total_price: 20000, currency: "INR",
  lat: 10.08, lng: 77.06, images: ["https://img/1.jpg", "https://img/2.jpg", "http://img/plain.jpg"], url: "https://teavalley.example/book", url_kind: "property_website", amenities: [], free_cancellation: false,
  address: "Chithirapuram, Munnar", offers: [], something_new: { ignored: true },
};
// Lane F's final FlightOption on a one-way search: only `outbound`; number and carrier from its first segment.
const FLIGHT = {
  url: "https://www.goindigo.in/book?x=1", price: 14200, currency: "INR",
  outbound: {
    from: "BLR", to: "COK", depart_at: "2026-12-20T06:00", arrive_at: "2026-12-20T09:30", duration_min: 210, stops: 1,
    segments: [
      { airline: "IndiGo", flight_number: "6E 123", from: "BLR", to: "MAA", depart_at: "2026-12-20T06:00", arrive_at: "2026-12-20T07:00", duration_min: 60, overnight: false },
      { airline: "IndiGo", flight_number: "6E 456", from: "MAA", to: "COK", depart_at: "2026-12-20T08:00", arrive_at: "2026-12-20T09:30", duration_min: 90, overnight: false },
    ],
    layovers: [{ airport: "MAA", duration_min: 60, overnight: false }],
  },
};

const fakePlatform = (search: Record<string, (req: any) => Promise<any>>) => {
  const seen: Record<string, any> = {};
  const wrapped: Record<string, (req: any) => Promise<any>> = {};
  for (const [k, f] of Object.entries(search)) wrapped[k] = async (req) => { seen[k] = req; return f(req); };
  return { platform: { search: wrapped }, seen };
};

describe("sdk adapter", () => {
  it("adapter maps lane F results and codes", async () => {
    const { platform, seen } = fakePlatform({
      hotels: async () => ({ ok: true, data: { options: [
        HOTEL,
        { ...HOTEL, name: "No Link Lodge", url: undefined, url_kind: undefined, total_price: undefined, price_per_night: 3000, images: [], rating_tier: "nonsense", property_type: "vacation_rental" },
        { ...HOTEL, name: "No Price Inn", total_price: undefined, price_per_night: undefined },
      ] } }),
      places: async () => ({ ok: true, data: { options: [{ name: "Mattupetty Dam", lat: 10.1, lng: 77.12, address: "Munnar", rating: "great", distance_km: 9 }, { name: "Nowhere" }, { bad: 1 }] } }),
      flights: async () => ({ ok: true, data: { options: [FLIGHT, { ...FLIGHT, price: undefined }] } }),
      web: async () => ({ ok: false, code: "daily_budget", message: "spent" }),
    });
    const api = platformSearchApi(platform);
    expect("hotel" in api).toBe(false);

    const hotels = await api.hotels({ place: "Munnar", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6], currency: "INR" });
    expect(seen.hotels).toEqual({ location: "Munnar", check_in_date: "2026-12-20", check_out_date: "2026-12-24", adults: 2, children_ages: [6], currency: "INR" });
    expect(hotels.ok).toBe(true);
    if (!hotels.ok) return;
    expect(hotels.items.length).toBe(2); // no price at all: skipped
    // No offers: one candidate from the option itself, filed under its link's site.
    expect(hotels.items[0]).toEqual({
      kind: "stay", name: "Tea Valley Resort", lat: 10.08, lng: 77.06, rating_tier: "excellent", property_type: "hotel",
      offer: { site: "teavalley", price_total: 20000, price_per_night: 5000, url: "https://teavalley.example/book", api: true },
      photos: ["https://img/1.jpg", "https://img/2.jpg"], // https only
    });
    // No total: nights × per-night. No link: a Google Hotels search for the name and place, filed as "web". An unknown tier is left out.
    expect(hotels.items[1]).toMatchObject({ property_type: "vacation_rental" });
    expect(hotels.items[1].rating_tier).toBeUndefined();
    expect(hotels.items[1].offer).toEqual({ site: "web", price_total: 12000, price_per_night: 3000,
      url: "https://www.google.com/travel/search?q=No%20Link%20Lodge%20Munnar", api: true });

    const places = await api.places({ query: "Mattupetty Dam", near: "Munnar" });
    expect(seen.places).toEqual({ query: "Mattupetty Dam", location: "Munnar" });
    expect(places).toEqual({ ok: true, items: [{ name: "Mattupetty Dam", lat: 10.1, lng: 77.12, address: "Munnar" }, { name: "Nowhere" }] });

    const flights = await api.flights({ from: "BLR", to: "COK", date: "2026-12-20", adults: 2, children: 1, currency: "INR" });
    // One way per call (no return_date), so every option has only its outbound leg.
    expect(seen.flights).toEqual({ origins: ["BLR"], destinations: ["COK"], departure_date: "2026-12-20", adults: 2, children: 1, currency: "INR" });
    expect(flights).toEqual({ ok: true, items: [{
      kind: "flight", name: "IndiGo 6E 123",
      trip: { number: "6E 123", carrier: "IndiGo", from: "BLR", to: "COK", depart_at: "2026-12-20T06:00", arrive_at: "2026-12-20T09:30", stops: 1, duration_min: 210 },
      offer: { site: "goindigo", price_total: 14200, url: "https://www.goindigo.in/book?x=1", api: true },
    }] });

    expect(await api.web({ query: "munnar", max: 5 })).toEqual({ ok: false, code: "quota", message: "spent" });
    expect(seen.web).toEqual({ query: "munnar", num: 5 });

    // Every lane F code lands on one of ours.
    const code = async (c: string) => { const r = await adaptSearch({ web: async () => ({ ok: false, code: c, message: "m" }) }).web({ query: "x", max: 1 }); return r.ok ? "ok" : r.code; };
    expect(await Promise.all(["not_declared", "not_linked", "unavailable", "upstream_unavailable"].map(code))).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"]);
    expect(await Promise.all(["daily_budget", "out_of_credits", "rate_limited"].map(code))).toEqual(["quota", "quota", "quota"]);
    expect(await code("bad_request")).toBe("bad_request");
    expect(await code("something_new")).toBe("error");
    // A thrown call is an error, a missing method is unavailable.
    expect(await adaptSearch({ hotels: async () => { throw new Error("boom"); } }).hotels({ place: "x", check_in: "2026-12-20", check_out: "2026-12-21", adults: 1, children_ages: [], currency: "INR" }))
      .toEqual({ ok: false, code: "error", message: "boom" });
    expect((await adaptSearch({}).flights({ from: "a", to: "b", date: "2026-12-20", adults: 1, children: 0, currency: "INR" })).ok).toBe(false);
  });

  it("a Flock without search answers unavailable for every method", async () => {
    const api = platformSearchApi({});
    const want = { ok: false, code: "unavailable", message: "search is not available on this Flock" };
    expect(await api.hotels({ place: "x", check_in: "2026-12-20", check_out: "2026-12-21", adults: 1, children_ages: [], currency: "INR" })).toEqual(want as any);
    expect(await api.places({ query: "x" })).toEqual(want as any);
    expect(await api.flights({ from: "a", to: "b", date: "2026-12-20", adults: 1, children: 0, currency: "INR" })).toEqual(want as any);
    expect(await api.web({ query: "x", max: 1 })).toEqual(want as any);
  });

  it("one Parallel option with three sellers is one candidate with three prices, cheapest first", async () => {
    const option = {
      ...HOTEL, url: undefined, free_cancellation: undefined,
      offers: [
        { seller: "Booking.com", url: "https://www.booking.com/hotel/tea", total_price: 21000, price_per_night: 5250, currency: "INR", free_cancellation: true },
        { seller: "MakeMyTrip", url: "https://www.makemytrip.com/hotels/tea", total_price: 19800, currency: "INR" },
        { seller: "Agoda", url: "https://www.agoda.com/tea", price_per_night: 5100, currency: "INR" },
        { seller: "Nobody", total_price: 100 },
      ],
    };
    const api = adaptSearch({ hotels: async () => ({ ok: true, data: { options: [option] } }) });
    const r = await api.hotels({ place: "Munnar", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [], currency: "INR" });
    if (!r.ok) throw new Error(r.message);
    expect(r.items.map((c) => c.offer.site)).toEqual(["booking", "makemytrip", "agoda"]); // an offer without a link is skipped
    expect(r.items.every((c) => c.name === "Tea Valley Resort" && c.rating_tier === "excellent" && c.lat === 10.08 && c.photos?.length === 2)).toBe(true);
    expect(r.items[0].offer.cancellation).toBe("Free cancellation");
    const { insert } = mergeCandidates([], r.items);
    expect(insert).toHaveLength(1);
    expect(insert[0].offers.map((o) => [o.site, o.price_total])).toEqual([["makemytrip", 19800], ["agoda", 20400], ["booking", 21000]]);
    expect(insert[0].rating_tier).toBe("excellent");
    expect(insert[0].rating).toBeNull();
  });

  it("sellers are named the way the rating bars know them", async () => {
    const { sellerSite } = await import("./sdk-adapter");
    expect(["Booking.com", "MakeMyTrip", "Make My Trip", "Airbnb", "Agoda", "Goibibo", "Trip.com Group", "Expedia"].map(sellerSite))
      .toEqual(["booking", "makemytrip", "makemytrip", "airbnb", "agoda", "goibibo", "trip", "expedia"]);
  });

  it("a round-trip answer gives the outbound and the inbound leg, each at half the price", async () => {
    const inbound = { from: "COK", to: "BLR", depart_at: "2026-12-24T21:30", arrive_at: "2026-12-24T22:40", duration_min: 70, stops: 0,
      segments: [{ airline: "IndiGo", flight_number: "6E 472", from: "COK", to: "BLR", depart_at: "2026-12-24T21:30", arrive_at: "2026-12-24T22:40", duration_min: 70, overnight: false }], layovers: [] };
    const api = adaptSearch({ flights: async () => ({ ok: true, data: { options: [{ ...FLIGHT, inbound }] } }) });
    const r = await api.flights({ from: "BLR", to: "COK", date: "2026-12-20", adults: 2, children: 1, currency: "INR" });
    if (!r.ok) throw new Error(r.message);
    expect(r.items.map((c) => [c.trip?.number, c.trip?.from, c.trip?.to, c.offer.price_total])).toEqual([["6E 123", "BLR", "COK", 7100], ["6E 472", "COK", "BLR", 7100]]);
    expect(r.items.every((c) => c.trip?.baggage_kg === undefined)).toBe(true);
  });
});

// Real answers recorded from Parallel through Flock (2026-11-24; redacted-safe): Munnar 12 → 14 Dec 2026, two adults and a child of 8.
const RECORDED_STAY = { place: "Munnar", check_in: "2026-12-12", check_out: "2026-12-14", adults: 2, children_ages: [8], currency: "INR" as const };

describe("recorded Parallel answers", () => {
  it("hotels: tiers mapped, one candidate per property, coordinates and photo links kept", async () => {
    const options = (recordedHotels as any).data.options as any[];
    const r = await adaptSearch({ hotels: async () => recordedHotels as any }).hotels(RECORDED_STAY);
    if (!r.ok) throw new Error(r.message);
    // 34 seller offers (Booking.com 30, Airbnb 4) and 6 options with none, each priced: 40 candidates.
    expect(r.items).toHaveLength(40);
    const count = (xs: (string | undefined)[]) => xs.reduce<Record<string, number>>((m, x) => ({ ...m, [x ?? "none"]: (m[x ?? "none"] ?? 0) + 1 }), {});
    expect(count(r.items.map((c) => c.rating_tier))).toEqual({ excellent: 14, great: 14, good: 9, fair: 1, none: 2 });
    expect(count(r.items.map((c) => c.offer.site))).toEqual({ booking: 31, airbnb: 4, agoda: 2, ktdc: 1, vrbo: 1, cloudsvalleymunnar: 1 });
    expect(r.items.every((c) => typeof c.lat === "number" && typeof c.lng === "number")).toBe(true);
    // Parallel's images are kept as links (most hotels have one; ten have five): the photo check sees them with the agent's.
    expect(r.items.flatMap((c) => c.photos ?? []).every((p) => typeof p === "string" && p.startsWith("https://"))).toBe(true);
    expect(r.items.reduce((n, c) => n + (c.photos?.length ?? 0), 0)).toBe(options.reduce((n, o) => n + (o.offers.length || 1) * o.images.length, 0));

    const { insert } = mergeCandidates([], r.items);
    // "S & B Dreams House" is listed twice (Agoda, Booking.com) 1 m apart: one property, two prices.
    expect(insert).toHaveLength(39);
    expect(new Set(insert.map((c) => c.key)).size).toBe(39);
    const sb = insert.find((c) => c.name === "S & B Dreams House")!;
    expect(sb.offers.map((o) => o.site).sort()).toEqual(["agoda", "booking"]);
    expect(insert.every((c) => c.offers.length >= 1 && typeof c.lat === "number" && c.rating === null)).toBe(true);
    // Under three photos (most of them) means the look-closer job is wanted for photos as well as numbers.
    expect(insert.filter((c) => c.photos.length < 3).length).toBe(29);
    // Every option with coordinates keeps them through the fold.
    const grand = insert.find((c) => c.name === "Grand Plaza Munnar")!;
    expect([grand.lat, grand.lng]).toEqual([options[0].lat, options[0].lng]);
  });

  it("flights: every round-trip option is two candidates at half the price; per person is that half over the travellers", async () => {
    const options = (recordedFlights as any).data.options as any[];
    const r = await adaptSearch({ flights: async () => recordedFlights as any }).flights({ from: "BLR", to: "COK", date: "2026-12-12", adults: 2, children: 1, currency: "INR" });
    if (!r.ok) throw new Error(r.message);
    expect(r.items).toHaveLength(options.length * 2);
    options.forEach((o, i) => {
      const [out, back] = [r.items[2 * i], r.items[2 * i + 1]];
      expect(out.trip?.number).toBe(o.outbound.segments[0].flight_number);
      expect(back.trip?.number).toBe(o.inbound.segments[0].flight_number);
      expect([out.trip?.from, out.trip?.to, back.trip?.from, back.trip?.to]).toEqual(["BLR", "COK", "COK", "BLR"]);
      expect(out.offer.price_total).toBe(o.price / 2);
      expect(back.offer.price_total).toBe(o.price / 2);
    });
    // Three travellers: the first option's ₹44,904 round trip is ₹22,452 a direction, ₹7,484 each.
    const rows = r.items.slice(0, 1).map((c, i): CandidateRow => ({ id: `f${i}`, kind: "flight", key: `k${i}`, name: c.name, lat: null, lng: null, rating: null, rating_site: null, reviews: null,
      offers: [c.offer], photos: [], recent_reviews: [], trip: c.trip ?? null, property_token: null, state: "finalist" }));
    const ranked = rankFlights(rows, { adults: 2, children_ages: [8], start_date: "2026-12-12", end_date: "2026-12-14" } as any);
    expect(ranked[0].scores).toEqual({ per_person: 7484 });
    expect(ranked[0].why).toContain("₹7,484/person");
  });
});
