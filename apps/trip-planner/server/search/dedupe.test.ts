import { describe, it, expect } from "bun:test";
import { dedupeKey, mergeCandidates } from "./dedupe";
import type { CandidateInput } from "./types";

const stay = (name: string, site: string, price: number, extra: Partial<CandidateInput> = {}): CandidateInput => ({
  kind: "stay", name, offer: { site, price_total: price, url: `https://${site}/x` }, ...extra,
});
const flight = (number: string, depart_at: string, site: string, price: number): CandidateInput => ({
  kind: "flight", name: number, offer: { site, price_total: price, url: `https://${site}/f` },
  trip: { number, carrier: "6E", from: "BLR", to: "COK", depart_at, arrive_at: "2026-12-20T09:00", stops: 0, duration_min: 70 },
});

describe("dedupe", () => {
  it("builds keys", () => {
    expect(dedupeKey(stay("The Grand Café & Resort", "a", 1))).toBe("grand cafe");
    expect(dedupeKey(flight("6E 123", "2026-12-20T08:00", "a", 1))).toBe("6E 123@2026-12-20T08:00");
  });

  it("merges one hotel across sites keeping both prices", () => {
    const { insert, update } = mergeCandidates([], [stay("Taj Vivanta", "Booking", 21000), stay("Taj Vivanta", "MakeMyTrip", 19800)]);
    expect(update).toEqual([]);
    expect(insert).toHaveLength(1);
    expect(insert[0].offers.map((o) => o.site)).toEqual(["MakeMyTrip", "Booking"]);
  });

  it("names differing only by Hotel/Resort merge", () => {
    const { insert } = mergeCandidates([], [stay("Hotel Sea Breeze Resort", "A", 100), stay("Sea Breeze", "B", 90)]);
    expect(insert).toHaveLength(1);
  });

  it("same name 2 km apart stays two", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "A", 100, { lat: 12.0, lng: 77.0 }),
      stay("Sea Breeze", "B", 90, { lat: 12.018, lng: 77.0 }),
    ]);
    expect(insert).toHaveLength(2);
  });

  it("same name within 150 m merges", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "A", 100, { lat: 12.0, lng: 77.0 }),
      stay("Sea Breeze", "B", 90, { lat: 12.0009, lng: 77.0 }),
    ]);
    expect(insert).toHaveLength(1);
  });

  it("flights merge by number and departure", () => {
    const { insert } = mergeCandidates([], [
      flight("6E 123", "2026-12-20T08:00", "A", 5000), flight("6E 123", "2026-12-20T08:00", "B", 4800), flight("6E 123", "2026-12-21T08:00", "A", 5200),
    ]);
    expect(insert).toHaveLength(2);
    expect(insert[0].offers.map((o) => o.price_total)).toEqual([4800, 5000]);
  });

  it("same site again replaces its offer, and existing rows come back as updates", () => {
    const first = mergeCandidates([], [stay("Sea Breeze", "A", 100), stay("Sea Breeze", "B", 120)]);
    const existing = first.insert.map((r, i) => ({ ...r, id: `id${i}` }));
    const { insert, update } = mergeCandidates(existing, [stay("Sea Breeze", "A", 150), stay("Other", "A", 10)]);
    expect(insert).toHaveLength(1);
    expect(update).toHaveLength(1);
    expect(update[0].id).toBe("id0");
    expect(update[0].offers.map((o) => [o.site, o.price_total])).toEqual([["B", 120], ["A", 150]]);
    expect(existing[0].offers[0].price_total).toBe(100); // input not mutated
  });

  it("rating comes from the source with more reviews, converted to out of 10", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "Google", 100, { rating: 4.5, rating_scale: 5, reviews: 900 }),
      stay("Sea Breeze", "Booking", 100, { rating: 8.1, rating_scale: 10, reviews: 120 }),
    ]);
    expect(insert[0].rating).toBe(9);
    expect(insert[0].reviews).toBe(900);
    expect(insert[0].rating_site).toBe("Google");
  });

  it("unions photos by url and reviews by text", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "A", 1, { photos: [{ url: "u1" }, { url: "u2" }], recent_reviews: [{ text: "nice" }] }),
      stay("Sea Breeze", "B", 2, { photos: [{ url: "u2", room: true }, { url: "u3" }], recent_reviews: [{ text: "nice" }, { text: "loud" }], property_token: "tok" }),
    ]);
    expect(insert[0].photos.map((p) => p.url)).toEqual(["u1", "u2", "u3"]);
    expect(insert[0].photos[1].room).toBe(true);
    expect(insert[0].recent_reviews.map((r) => r.text)).toEqual(["nice", "loud"]);
    expect(insert[0].property_token).toBe("tok");
  });

  it("keeps names with no Latin letters apart", () => {
    expect(mergeCandidates([], [stay("होटल गंगा", "A", 1), stay("होटल यमुना", "B", 2)]).insert).toHaveLength(2);
    expect(mergeCandidates([], [stay("The Hotel", "A", 1), stay("The Resort", "B", 2)]).insert).toHaveLength(2);
    expect(mergeCandidates([], [stay("होटल गंगा", "A", 1), stay("होटल गंगा", "B", 2)]).insert).toHaveLength(1);
  });

  it("a later source with more reviews replaces the rating; a tie keeps the existing one", () => {
    const later = mergeCandidates([], [
      stay("Sea Breeze", "Booking", 100, { rating: 8.1, reviews: 120 }),
      stay("Sea Breeze", "Google", 100, { rating: 4.5, rating_scale: 5, reviews: 900 }),
    ]).insert[0];
    expect([later.rating, later.rating_site, later.reviews]).toEqual([9, "Google", 900]);
    const tie = mergeCandidates([], [
      stay("Sea Breeze", "Booking", 100, { rating: 8.1, reviews: 120 }),
      stay("Sea Breeze", "Agoda", 100, { rating: 7, reviews: 120 }),
    ]).insert[0];
    expect([tie.rating, tie.rating_site]).toEqual([8.1, "Booking"]);
  });

  it("one price per seller: a site job's Booking.com replaces Parallel's booking", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "booking", 21000, { offer: { site: "booking", price_total: 21000, url: "https://p/b", api: true } }),
      stay("Sea Breeze", "Booking.com", 19500),
    ]);
    expect(insert[0].offers).toEqual([{ site: "Booking.com", price_total: 19500, url: "https://Booking.com/x" }]);
  });

  it("a rating without a scale is read on the site's scale", () => {
    const { insert } = mergeCandidates([], [stay("Hill Cottage", "airbnb", 100, { rating: 4.92, reviews: 60 }), stay("Lake View", "booking", 100, { rating: 4.8, reviews: 60 }), stay("Odd", "booking", 100, { rating: 85, reviews: 60 })]);
    expect(insert.map((r) => r.rating)).toEqual([9.84, 4.8, null]);
  });

  it("keeps the best rating tier seen", () => {
    const { insert } = mergeCandidates([], [
      stay("Sea Breeze", "agoda", 100, { rating_tier: "good" }),
      stay("Sea Breeze", "booking", 90, { rating_tier: "excellent" }),
      stay("Sea Breeze", "makemytrip", 95, { rating_tier: "great" }),
    ]);
    expect(insert[0].rating_tier).toBe("excellent");
    expect(mergeCandidates([], [stay("Plain", "a", 1)]).insert[0].rating_tier).toBeNull();
  });
});
