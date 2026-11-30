// The Compare stays page's ordering. A rating is on its site's own scale and each site's guests rate differently (Airbnb
// stays sit near 4.9 of 5, Booking.com's near 8.5 of 10), so ratings are compared within a site, never across sites.
import { describe, it, expect } from "bun:test";
import { byRating, topRated } from "./compare-model";

const o = (id: string, site: string, rating: number | null, rating_site: string | null = site) => ({ id, site, rating_site, rating });
const list = [o("b1", "booking", 8.6), o("a1", "airbnb", 9.86), o("b2", "booking", 9.0), o("a2", "airbnb", 9.96), o("m1", "makemytrip", null), o("b3", "booking", null)];

describe("byRating", () => {
  it("keeps each site's stays together, best first within the site, sites in the order they first appear", () => {
    expect(byRating(list).map((x) => x.id)).toEqual(["b2", "b1", "b3", "a2", "a1", "m1"]);
  });
  it("does not put a 4.9-of-5 Airbnb stay over a 9.0-of-10 Booking.com one because of its number", () => {
    const ids = byRating([o("b", "booking", 9.0), o("a", "airbnb", 9.9)]).map((x) => x.id);
    expect(ids).toEqual(["b", "a"]);
  });
  it("goes by the site the rating is from, not the site of the price shown", () => {
    expect(byRating([o("x", "airbnb", 8.0, "booking"), o("y", "booking", 9.0)]).map((x) => x.id)).toEqual(["y", "x"]);
  });
});

describe("topRated", () => {
  it("names the best of each site that has two or more rated stays", () => {
    expect(topRated(list)).toEqual({ b2: "booking", a2: "airbnb" });
  });
  it("none for a site with one rated stay", () => {
    expect(topRated([o("a", "airbnb", 9.9), o("b", "booking", 9.0)])).toEqual({});
  });
});
