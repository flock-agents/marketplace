import { describe, it, expect } from "bun:test";
import { buildCard, chipText, statusLine } from "../src/pages/shortlist-model";
import type { CandidateRow } from "../server/search/types";

const row = (o: Partial<CandidateRow> = {}): CandidateRow => ({
  id: "c1", run_id: "r1", kind: "stay", key: "tea valley", name: "Tea Valley Resort", lat: null, lng: null,
  rating: 8.9, rating_site: "booking", reviews: 1240,
  offers: [{ site: "booking", price_total: 20400, price_per_night: 6800, url: "https://b/1" }],
  photos: ["https://img/lobby.jpg", "https://img/room.jpg"], recent_reviews: [], trip: null, property_token: null,
  state: "shown", why: "Rated 8.9 and 10 min from the tea museum.", labels: [], ...o,
});

describe("shortlist card", () => {
  it("price line per night and total", () => {
    const c = buildCard(row(), 3);
    expect(c.price).toBe("₹6,800/night · ₹20,400 total");
    expect(c.title).toBe("Tea Valley Resort");
    expect(c.rating).toBe("8.9 · 1,240 reviews");
    // Every photo, in order; older {url, room} rows read as links; plain http is dropped.
    expect(c.photos).toEqual(["https://img/lobby.jpg", "https://img/room.jpg"]);
    expect(buildCard(row({ photos: [{ url: "https://img/old.jpg", room: true }, "http://img/plain.jpg"] as any }), 3).photos).toEqual(["https://img/old.jpg"]);
    expect(c.url).toBe("https://b/1");
    expect(c.why).toBe("Rated 8.9 and 10 min from the tea museum.");
    // No per-night price from the site: the total over the nights.
    expect(buildCard(row({ offers: [{ site: "agoda", price_total: 21000, url: "https://a/1" }] }), 3).price).toBe("₹7,000/night · ₹21,000 total");
    // Large sums keep the Indian grouping.
    expect(buildCard(row({ offers: [{ site: "agoda", price_total: 120000, url: "https://a/1" }] }), 4).price).toBe("₹30,000/night · ₹1,20,000 total");
  });

  it("flights and trains are priced per person", () => {
    const f = row({ kind: "flight", name: "6E 2", rating: null, reviews: null, photos: [], offers: [{ site: "makemytrip", price_total: 23200, url: "https://m/1" }] });
    const c = buildCard(f, 4, undefined, 4);
    expect(c.price).toBe("₹5,800/person · ₹23,200 total");
    expect(c.rating).toBeUndefined();
    expect(c.photos).toEqual([]);
    expect(buildCard(f, 4).price).toBe("₹23,200 total");
  });

  it("points shown beside cash when present", () => {
    const c = buildCard(row({ offers: [{ site: "booking", price_total: 20400, price_per_night: 6800, url: "https://b/1", points_price: "42,000 points" }] }), 3);
    expect(c.price).toBe("₹6,800/night · ₹20,400 total");
    expect(c.points).toBe("42,000 points");
    expect(buildCard(row(), 3).points).toBeUndefined();
  });

  it("other sites listed after the cheapest", () => {
    const c = buildCard(row({ offers: [
      { site: "makemytrip", price_total: 22000, url: "https://m/1", cancellation: "Non-refundable" },
      { site: "agoda", price_total: 19800, url: "https://a/1", cancellation: "Free cancellation till 15 Dec" },
      { site: "booking", price_total: 20400, url: "https://b/1" },
    ] }), 3);
    expect(c.site).toBe("Agoda");
    expect(c.url).toBe("https://a/1");
    expect(c.other_sites).toEqual(["Booking", "MakeMyTrip"]);
    expect(c.cancellation).toBe("Free cancellation till 15 Dec");
    expect(c.price).toBe("₹6,600/night · ₹19,800 total");
  });

  it("labels become chips", () => {
    const c = buildCard(row({ labels: ["over_budget", "few_reviews", "photos_unchecked", "something_else"] }), 3);
    expect(c.labels).toEqual(["Over budget", "Few reviews", "Photos not checked"]);
    expect(chipText("over_budget")).toBe("Over budget");
  });

  it("an empty why and missing name are tolerated", () => {
    const c = buildCard(row({ why: null, name: null, reviews: null }), 3);
    expect(c.why).toBe("");
    expect(c.title).toBe("");
    expect(c.rating).toBe("8.9");
  });

  it("run status lines", () => {
    expect(statusLine({ status: "gathering", pending_sites: ["booking", "airbnb"], missed_sites: [], sites_total: 3 })).toBe("Searching Booking, Airbnb… (2 of 3 sites)");
    expect(statusLine({ status: "done", pending_sites: [], missed_sites: ["airbnb"], sites_total: 3 })).toBe("Couldn't search Airbnb");
    expect(statusLine({ status: "done", pending_sites: [], missed_sites: ["airbnb", "booking"], sites_total: 3 })).toBe("Couldn't search Airbnb and Booking");
    expect(statusLine({ status: "ranking", pending_sites: [], missed_sites: [], sites_total: 1 })).toBe("Picking the best options…");
    expect(statusLine({ status: "done", pending_sites: [], missed_sites: [], sites_total: 1 })).toBe("");
    expect(statusLine({ status: "failed", pending_sites: [], missed_sites: [], sites_total: 1 })).toBe("This search didn't finish. Search again.");
    expect(statusLine({ status: "looking", pending_sites: [], missed_sites: [], sites_total: 1, looking_at: 4 })).toBe("Looking closer at 4 options…");
    expect(statusLine({ status: "looking", pending_sites: [], missed_sites: ["airbnb"], sites_total: 1, looking_at: 1 })).toBe("Looking closer at 1 option… · Couldn't search Airbnb");
  });
});

describe("shortlist card distance", () => {
  it("shows the app's own distance only when the server measured one", () => {
    expect(buildCard(row({ distance_km: 0.6, distance_from: "Varkala Beach" }), 3).distance).toBe("0.6 km from Varkala Beach (straight line)");
    expect(buildCard(row(), 3).distance).toBeUndefined();
  });
});
