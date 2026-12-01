// The Stays page's filters, sorting and the Route page's one-line summary (stays-model.ts).
import { describe, it, expect } from "bun:test";
import { stopTabs, defaultStop, pickStop, stopFromHash, staysHash, pageOfHash, priceBands, siteFacet, mustHaveFacet, mustHaves, topHalfOfSite, filterStays, sortStays, staySummary, NO_FILTERS, filtersOn, type StayLike } from "./stays-model";

const stay = (id: string, over: Partial<StayLike> = {}): StayLike => ({
  id, site: "booking", site_label: "Booking.com", rating_site: null, rating: null, price_per_night: null, currency: "INR",
  cancellation: null, highlights: [], ...over,
});
const ids = (list: { id: string }[]) => list.map((o) => o.id);

describe("priceBands", () => {
  it("cuts the stays' own nightly prices into up to three bands at round numbers", () => {
    const list = [stay("a", { price_per_night: 4305 }), stay("b", { price_per_night: 6314 }), stay("c", { price_per_night: 11658 })];
    expect(priceBands(list, "INR").map((b) => b.label)).toEqual(["Under ₹5,000", "₹5,000–₹10,000", "Over ₹10,000"]);
    expect(priceBands(list, "INR").map((b) => [b.min, b.max])).toEqual([[null, 5000], [5000, 10000], [10000, null]]);
  });
  it("leaves out a band no stay is in", () => {
    const list = [stay("a", { price_per_night: 4305 }), stay("b", { price_per_night: 11658 })];
    expect(priceBands(list, "INR").map((b) => b.label)).toEqual(["Under ₹5,000", "Over ₹10,000"]);
  });
  it("gives none when every stay is in one band, or fewer than two are priced", () => {
    expect(priceBands([stay("a", { price_per_night: 6000 }), stay("b", { price_per_night: 6000 })], "INR")).toEqual([]);
    expect(priceBands([stay("a", { price_per_night: 6000 }), stay("b")], "INR")).toEqual([]);
    expect(priceBands([], "INR")).toEqual([]);
  });
  it("uses the stays' currency for the labels, and round cuts at any size of price", () => {
    const list = [stay("a", { price_per_night: 82, currency: "EUR" }), stay("b", { price_per_night: 140, currency: "EUR" }), stay("c", { price_per_night: 260, currency: "EUR" })];
    expect(priceBands(list, "INR").map((b) => b.label)).toEqual(["Under €100", "€100–€200", "Over €200"]);
  });
  it("puts every priced stay in exactly one band", () => {
    const list = [1200, 1999, 2000, 3500, 5000, 9100].map((p, i) => stay(String(i), { price_per_night: p }));
    const bands = priceBands(list, "INR");
    for (const o of list) expect(bands.filter((b) => filterStays([o], { ...NO_FILTERS, price: b }).length).length).toBe(1);
  });
});

describe("siteFacet", () => {
  it("counts the stays of each site, by its label, in the order the sites first appear", () => {
    const list = [stay("a"), stay("b", { site: "airbnb", site_label: "Airbnb" }), stay("c")];
    expect(siteFacet(list)).toEqual([{ label: "Booking.com", count: 2 }, { label: "Airbnb", count: 1 }]);
  });
});

describe("mustHaves", () => {
  it("names what a stay offers in the page's own words", () => {
    expect(mustHaves(stay("a", { highlights: ["Outdoor swimming pool", "Breakfast included", "Free parking", "Air conditioning", "Free WiFi", "Kid-friendly"] })))
      .toEqual(["Pool", "Breakfast", "Parking", "Air conditioning", "Wifi", "Family-friendly"]);
    expect(mustHaves(stay("a", { highlights: ["Infinity pool", "AC rooms", "Family rooms", "Wi-Fi"] }))).toEqual(["Pool", "Air conditioning", "Wifi", "Family-friendly"]);
  });
  it("adds free cancellation when the cancellation line says free", () => {
    expect(mustHaves(stay("a", { cancellation: "FREE cancellation until 20 Jan" }))).toEqual(["Free cancellation"]);
    expect(mustHaves(stay("a", { cancellation: "Non-refundable" }))).toEqual([]);
    expect(mustHaves(stay("a", { cancellation: "Freedom rate" }))).toEqual([]);
  });
  it("has none for a stay whose listing has not been read", () => {
    expect(mustHaves(stay("a"))).toEqual([]);
  });
});

describe("mustHaveFacet", () => {
  it("lists only what at least one stay has, with how many", () => {
    const list = [stay("a", { highlights: ["Infinity pool", "Breakfast included"] }), stay("b", { highlights: ["Outdoor swimming pool", "Pool bar"], cancellation: "Free cancellation" }), stay("c")];
    expect(mustHaveFacet(list)).toEqual([{ label: "Pool", count: 2 }, { label: "Breakfast", count: 1 }, { label: "Free cancellation", count: 1 }]);
  });
});

describe("topHalfOfSite", () => {
  it("takes the stays at or above their own site's median rating", () => {
    const air = { site: "airbnb", site_label: "Airbnb" };
    const list = [stay("b1", { rating: 9.0 }), stay("b2", { rating: 8.4 }), stay("b3", { rating: 7.9 }), stay("a1", { ...air, rating: 9.9 }), stay("a2", { ...air, rating: 9.6 }), stay("u")];
    expect([...topHalfOfSite(list)].sort()).toEqual(["a1", "b1", "b2"]);
  });
  it("counts a site's only rated stay, and reads the site from the rating's own site", () => {
    const list = [stay("a", { rating: 6.1 }), stay("b", { rating: 9.8, rating_site: "airbnb" }), stay("c", { rating: 9.6, rating_site: "airbnb" })];
    expect([...topHalfOfSite(list)].sort()).toEqual(["a", "b"]);
  });
  it("uses the mean of the two middle ratings for an even count", () => {
    const list = [stay("a", { rating: 9 }), stay("b", { rating: 8 }), stay("c", { rating: 7 }), stay("d", { rating: 6 })];
    expect([...topHalfOfSite(list)].sort()).toEqual(["a", "b"]);
  });
});

describe("filterStays", () => {
  const list = [
    stay("a", { price_per_night: 4305, highlights: ["Pool", "Breakfast included"], rating: 9.0 }),
    stay("b", { price_per_night: 6314, highlights: ["Pool"], rating: 8.0, cancellation: "Free cancellation" }),
    stay("c", { price_per_night: 11658, site: "airbnb", site_label: "Airbnb", rating: 9.8 }),
    stay("d", { site: "airbnb", site_label: "Airbnb" }),
  ];
  it("keeps everything with no filter", () => {
    expect(ids(filterStays(list, NO_FILTERS))).toEqual(["a", "b", "c", "d"]);
    expect(filtersOn(NO_FILTERS)).toBe(false);
  });
  it("applies a price band (lower bound in, upper bound out), dropping stays with no price", () => {
    expect(ids(filterStays(list, { ...NO_FILTERS, price: { min: null, max: 5000 } }))).toEqual(["a"]);
    expect(ids(filterStays(list, { ...NO_FILTERS, price: { min: 5000, max: 10000 } }))).toEqual(["b"]);
    expect(ids(filterStays(list, { ...NO_FILTERS, price: { min: 10000, max: null } }))).toEqual(["c"]);
    expect(filtersOn({ ...NO_FILTERS, price: { min: 10000, max: null } })).toBe(true);
  });
  it("applies the sites picked (several), none picked meaning all", () => {
    expect(ids(filterStays(list, { ...NO_FILTERS, sites: ["Airbnb"] }))).toEqual(["c", "d"]);
    expect(ids(filterStays(list, { ...NO_FILTERS, sites: ["Airbnb", "Booking.com"] }))).toEqual(["a", "b", "c", "d"]);
  });
  it("needs every must-have picked", () => {
    expect(ids(filterStays(list, { ...NO_FILTERS, must: ["Pool"] }))).toEqual(["a", "b"]);
    expect(ids(filterStays(list, { ...NO_FILTERS, must: ["Pool", "Breakfast"] }))).toEqual(["a"]);
    expect(ids(filterStays(list, { ...NO_FILTERS, must: ["Pool", "Free cancellation"] }))).toEqual(["b"]);
  });
  it("applies the top half of its site", () => {
    expect(ids(filterStays(list, { ...NO_FILTERS, rating: "top" }))).toEqual(["a", "c"]);
  });
  it("applies the filters together", () => {
    expect(ids(filterStays(list, { price: { min: null, max: 5000 }, sites: ["Booking.com"], must: ["Pool"], rating: "top" }))).toEqual(["a"]);
    expect(filterStays(list, { ...NO_FILTERS, sites: ["Airbnb"], must: ["Pool"] })).toEqual([]);
  });
});

describe("sortStays", () => {
  const list = [stay("a", { price_per_night: 9000, rating: 8.0 }), stay("b"), stay("c", { price_per_night: 4000, rating: 9.0 })];
  it("keeps the given order for best fit", () => { expect(ids(sortStays(list, "rank"))).toEqual(["a", "b", "c"]); });
  it("orders by price a night, the unpriced last", () => { expect(ids(sortStays(list, "price"))).toEqual(["c", "a", "b"]); });
  it("orders by rating within a site", () => { expect(ids(sortStays(list, "rating"))).toEqual(["c", "a", "b"]); });
  it("does not change the list it was given", () => { sortStays(list, "price"); expect(ids(list)).toEqual(["a", "b", "c"]); });
});

describe("staySummary", () => {
  it("says how many stays and the lowest price a night", () => {
    const list = [8200, 4305, null, 6000, null, 9000, 12000, 5100].map((p) => ({ price_per_night: p }));
    expect(staySummary(list, "INR")).toBe("8 stays · from ₹4,305 a night");
  });
  it("gives one stay its own price", () => { expect(staySummary([{ price_per_night: 6314 }], "INR")).toBe("1 stay · ₹6,314 a night"); });
  it("says only the count when none is priced", () => {
    expect(staySummary(Array.from({ length: 8 }, () => ({ price_per_night: null })), "INR")).toBe("8 stays");
    expect(staySummary([{ price_per_night: null }], "INR")).toBe("1 stay");
  });
});

describe("stopTabs", () => {
  const opt = (chosen = false) => ({ chosen });
  const stops = [
    { row_id: "r1", place: "Wayanad", nights: 3, options: Array.from({ length: 8 }, () => opt()) },
    { row_id: "r2", place: "Coorg", nights: 2, options: [] },
    { row_id: "r3", place: "Mysuru", nights: 1, options: [opt(), opt(true)] },
    { row_id: "r4", place: null, nights: null, options: [opt()] },
  ];
  it("gives one tab per stop that has stays, in route order: place, nights, how many, and whether one is chosen", () => {
    expect(stopTabs(stops)).toEqual([
      { row_id: "r1", place: "Wayanad", nights: "3 nights", count: 8, chosen: false, label: "Wayanad · 3 nights · 8" },
      { row_id: "r3", place: "Mysuru", nights: "1 night", count: 2, chosen: true, label: "Mysuru · 1 night · 2" },
      { row_id: "r4", place: "Stay", nights: "", count: 1, chosen: false, label: "Stay · 1" },
    ]);
  });
  it("opens the first stop with stays and none chosen, else the first with stays", () => {
    expect(defaultStop(stops)).toBe("r1");
    expect(defaultStop([stops[2], stops[1], stops[0]])).toBe("r1");
    expect(defaultStop([stops[1], stops[2]])).toBe("r3");
    expect(defaultStop([stops[1]])).toBeNull();
  });
  it("opens the stop the address names when it has stays, else the default", () => {
    expect(pickStop(stops, "r3")).toBe("r3");
    expect(pickStop(stops, "r2")).toBe("r1");
    expect(pickStop(stops, "gone")).toBe("r1");
    expect(pickStop(stops, null)).toBe("r1");
  });
});

describe("the stop in the address", () => {
  it("reads #/stays/<row_id>", () => {
    expect(stopFromHash("#/stays/r3")).toBe("r3");
    expect(stopFromHash("#/stays/a%20b")).toBe("a b");
    expect(stopFromHash("#/stays/r3?x=1")).toBe("r3");
    expect(stopFromHash("#/stays")).toBeNull();
    expect(stopFromHash("#/stays/")).toBeNull();
    expect(stopFromHash("#/days/r3")).toBeNull();
    expect(stopFromHash("")).toBeNull();
  });
  it("writes it back", () => { expect(staysHash("a b")).toBe("#/stays/a%20b"); expect(staysHash()).toBe("#/stays"); });
  it("names the page of a hash with a sub-path", () => {
    expect(pageOfHash("stays/r3", ["route", "stays"], "route")).toBe("stays");
    expect(pageOfHash("stays", ["route", "stays"], "route")).toBe("stays");
    expect(pageOfHash("nope/x", ["route", "stays"], "route")).toBe("route");
  });
});
