import { describe, it, expect } from "bun:test";
import { adaptSearch } from "./sdk-adapter";
import { platformSearchApi } from "./search-api";

const HOTEL = {
  property_token: "tok-1", name: "Tea Valley Resort", kind: "hotel", price_per_night: 5000, price_total: 20000, currency: "INR",
  rating: 4.4, reviews: 812, lat: 10.08, lng: 77.06, images: ["https://img/1.jpg", "https://img/2.jpg"], link: "https://teavalley.example/book", amenities: [],
};
const FLIGHT = {
  airlines: ["IndiGo"], stops: 1, total_duration_min: 210, price: 14200, currency: "INR",
  legs: [
    { number: "6E 123", airline: "IndiGo", from: "BLR", to: "MAA", depart_at: "2026-12-20T06:00", arrive_at: "2026-12-20T07:00", duration_min: 60 },
    { number: "6E 456", airline: "IndiGo", from: "MAA", to: "COK", depart_at: "2026-12-20T08:00", arrive_at: "2026-12-20T09:30", duration_min: 90 },
  ],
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
        { ...HOTEL, property_token: "tok-2", name: "No Link Lodge", link: undefined, price_total: undefined, price_per_night: 3000, images: [] },
        { ...HOTEL, property_token: "tok-3", name: "No Price Inn", price_total: undefined, price_per_night: undefined },
      ] } }),
      hotel: async () => ({ ok: true, data: { ...HOTEL, images: ["https://img/3.jpg"], prices_by_site: [], review_topics: [], nearby: [] } }),
      flights: async () => ({ ok: true, data: { options: [FLIGHT, { ...FLIGHT, price: undefined }] } }),
      web: async () => ({ ok: false, code: "daily_budget", message: "spent" }),
    });
    const api = platformSearchApi(platform);

    const hotels = await api.hotels({ place: "Munnar", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6], currency: "INR" });
    expect(seen.hotels).toEqual({ q: "Munnar", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6], currency: "INR" });
    expect(hotels.ok).toBe(true);
    if (!hotels.ok) return;
    expect(hotels.items.length).toBe(2); // no price at all: skipped
    expect(hotels.items[0]).toEqual({
      kind: "stay", name: "Tea Valley Resort", lat: 10.08, lng: 77.06, rating: 4.4, rating_scale: 5, reviews: 812, property_token: "tok-1",
      offer: { site: "google", price_total: 20000, price_per_night: 5000, url: "https://teavalley.example/book" },
      photos: [{ url: "https://img/1.jpg" }, { url: "https://img/2.jpg" }],
    });
    // No total: nights × per-night. No link: a Google Hotels search for the name and place.
    expect(hotels.items[1].offer).toEqual({ site: "google", price_total: 12000, price_per_night: 3000,
      url: "https://www.google.com/travel/search?q=No%20Link%20Lodge%20Munnar" });

    const details = await api.hotel({ property_token: "tok-1", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6] });
    expect(seen.hotel).toEqual({ property_token: "tok-1", check_in: "2026-12-20", check_out: "2026-12-24", adults: 2, children_ages: [6], currency: "INR" });
    expect(details).toEqual({ ok: true, items: { photos: [{ url: "https://img/3.jpg" }], recent_reviews: [], lat: 10.08, lng: 77.06 } });

    const flights = await api.flights({ from: "BLR", to: "COK", date: "2026-12-20", adults: 2, children: 1, currency: "INR" });
    expect(seen.flights).toEqual({ from: "BLR", to: "COK", date: "2026-12-20", adults: 2, children: 1, currency: "INR" });
    expect(flights).toEqual({ ok: true, items: [{
      kind: "flight", name: "IndiGo 6E 123",
      trip: { number: "6E 123", carrier: "IndiGo", from: "BLR", to: "COK", depart_at: "2026-12-20T06:00", arrive_at: "2026-12-20T09:30", stops: 1, duration_min: 210 },
      offer: { site: "google", price_total: 14200, url: "https://www.google.com/travel/flights?q=Flights%20from%20BLR%20to%20COK%20on%202026-12-20" },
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
    expect(await api.hotel({ property_token: "t", check_in: "2026-12-20", check_out: "2026-12-21", adults: 1 })).toEqual(want as any);
    expect(await api.flights({ from: "a", to: "b", date: "2026-12-20", adults: 1, children: 0, currency: "INR" })).toEqual(want as any);
    expect(await api.web({ query: "x", max: 1 })).toEqual(want as any);
  });
});
