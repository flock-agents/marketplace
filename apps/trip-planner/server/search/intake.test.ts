import { describe, it, expect } from "bun:test";
import { normaliseRating, cleanPhotos, cleanReviews, unionPhotos } from "./intake";
import { barTen } from "./filters";

describe("one rating rule for every entry point", () => {
  it("an explicit scale wins", () => {
    expect(normaliseRating(4.5, 5, "booking")).toBe(9);
    expect(normaliseRating(8.1, 10, "airbnb")).toBe(8.1);
  });
  it("no scale: the site's own scale", () => {
    // Airbnb is out of 5: 4.92 is 9.84/10, over Airbnb's 4.7/5 bar (9.4).
    expect(normaliseRating(4.92, undefined, "Airbnb")).toBe(9.84);
    expect(normaliseRating(4.92, undefined, "Airbnb")! >= barTen("airbnb")).toBe(true);
    expect(normaliseRating(4.2, undefined, "MakeMyTrip")).toBe(8.4);
    // Booking is out of 10: 4.8 stays 4.8 (not doubled to 9.6), under Booking's bar of 8.
    expect(normaliseRating(4.8, undefined, "Booking.com")).toBe(4.8);
    expect(normaliseRating(4.8, undefined, "booking")! < barTen("booking")).toBe(true);
  });
  it("no scale and an unknown site: 5 or under is out of 5", () => {
    expect(normaliseRating(4.5, undefined, "teavalley")).toBe(9);
    expect(normaliseRating(8.7, undefined, "teavalley")).toBe(8.7);
    expect(normaliseRating(4.5, undefined, null)).toBe(9);
  });
  it("anything off the scale is dropped", () => {
    expect(normaliseRating(85, undefined, "booking")).toBeUndefined();
    expect(normaliseRating(85, undefined, "teavalley")).toBeUndefined();
    expect(normaliseRating(6, 5, "x")).toBeUndefined();
    expect(normaliseRating(-1, 10, "booking")).toBeUndefined();
    expect(normaliseRating("9", 10, "booking")).toBeUndefined();
    expect(normaliseRating(Number.NaN, 10, "booking")).toBeUndefined();
  });
});

describe("photos and reviews on intake", () => {
  it("keeps https links only, as links, once each, at most twelve", () => {
    // Links or the older {url, room} objects; plain http, javascript:, data: and relative links are dropped.
    expect(cleanPhotos(["https://a/1.jpg", { url: "https://a/2.jpg", room: true }, { url: "http://a/3.jpg" }, "javascript:alert(1)", { url: "data:image/png;base64,xx" }, "/rel.jpg", 7, { url: "https://a/1.jpg", room: true }]))
      .toEqual(["https://a/1.jpg", "https://a/2.jpg"]);
    const many = Array.from({ length: 20 }, (_, i) => `https://a/${i}.jpg`);
    expect(cleanPhotos(many)).toEqual(many.slice(0, 12));
    expect(unionPhotos(["https://a/1.jpg", "https://a/2.jpg"], ["https://a/2.jpg", { url: "https://a/3.jpg" }])).toEqual(["https://a/1.jpg", "https://a/2.jpg", "https://a/3.jpg"]);
    expect(unionPhotos(many.slice(0, 10), many.slice(5))).toEqual(many.slice(0, 12));
    expect(cleanPhotos("https://a/1.jpg")).toEqual([]);
    expect(cleanPhotos({ url: "https://a/1.jpg" })).toEqual([]);
  });
  it("reviews: text only, once each; not a list is none", () => {
    expect(cleanReviews(["Lovely", { text: "Clean", date: "2026-11-01" }, { text: " " }, "Lovely", 3])).toEqual([{ text: "Lovely" }, { text: "Clean", date: "2026-11-01" }]);
    expect(cleanReviews("Lovely")).toEqual([]);
  });
});
