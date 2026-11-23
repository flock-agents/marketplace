import { describe, expect, test } from "bun:test";
import { buildPricePins, withPricePins, type StayOptions } from "../src/pages/map-model";

const row = (o: Record<string, unknown>) => ({ kind: "stay", name: "Tea Valley", lat: 10.08, lng: 77.06, offers: [{ price_total: 9000, url: "https://a.example/1" }], ...o });
const opts = (cards: any[], shortlisted: any[] = [], nights = 3): StayOptions => ({ stay: { cards, shortlisted }, trip: { nights } });

describe("buildPricePins", () => {
  test("none without a stay search", () => {
    expect(buildPricePins(null)).toEqual([]);
    expect(buildPricePins(opts([]))).toEqual([]);
  });
  test("cheapest offer, per night (total over nights when no per-night price)", () => {
    const pins = buildPricePins(opts([
      row({ key: "a", offers: [{ price_total: 12000, url: "https://x/1" }, { price_total: 9000, url: "https://y/1" }] }),
      row({ key: "b", offers: [{ price_total: 9000, price_per_night: 2800, url: "https://z/1" }] }),
    ]));
    expect(pins.map((p) => [p.id, p.price, p.url])).toEqual([["a", "₹3,000", "https://y/1"], ["b", "₹2,800", "https://z/1"]]);
  });
  test("skips options without a place or a price, and flights", () => {
    const pins = buildPricePins(opts([row({ key: "a", lat: null }), row({ key: "b", offers: [] }), row({ key: "c", kind: "flight" }), row({ key: "d" })]));
    expect(pins.map((p) => p.id)).toEqual(["d"]);
  });
  test("shortlisted first and marked, one pin per option", () => {
    const pins = buildPricePins(opts([row({ key: "a" }), row({ key: "b" })], [row({ key: "b" })]));
    expect(pins.map((p) => [p.id, p.shortlisted])).toEqual([["b", true], ["a", false]]);
  });
});

describe("withPricePins", () => {
  test("bounds cover the trip and the price pins", () => {
    const model = { pins: [], legs: [], bounds: [[10, 76], [10.5, 77]] as [[number, number], [number, number]] };
    expect(withPricePins(model, buildPricePins(opts([row({ key: "a", lat: 9.5, lng: 77.5 })])))).toEqual([[9.5, 76], [10.5, 77.5]]);
    expect(withPricePins({ pins: [], legs: [], bounds: null }, [])).toBeNull();
  });
});
