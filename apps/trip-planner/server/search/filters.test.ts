import { describe, expect, test } from "bun:test";
import { applyFilters } from "./filters";

const brief: any = { adults: 2, children_ages: [5], stay_budget_per_night: 5000, flight_budget_per_person: 6000, must_haves: [] };
let n = 0;
const stay = (o: any = {}): any => ({
  kind: "stay", key: o.key ?? `k${++n}`, name: o.name ?? `Hotel ${n}`, lat: null, lng: null,
  rating: 9, rating_site: "booking.com", reviews: 100,
  offers: [{ site: "booking.com", price_total: 8000, url: "u", cancellation: "Non refundable" }],
  photos: [], recent_reviews: [], trip: null, property_token: null, labels: [], id: o.key, ...o,
});
const flight = (price: number, key: string): any => ({
  kind: "flight", key, name: key, lat: null, lng: null, rating: null, rating_site: null, reviews: null,
  offers: [{ site: "google", price_total: price, url: "u" }], photos: [], recent_reviews: [], trip: null, property_token: null, id: key,
});
const ids = (r: any[]) => r.map((c) => c.id ?? c.key);

describe("filters", () => {
  test("price filter runs before rating", () => {
    const cheap = stay({ key: "cheap", id: "cheap", rating: 7.5 });
    const pricey = stay({ key: "pricey", id: "pricey", rating: 9.2, offers: [{ site: "booking.com", price_total: 40000, url: "u" }] });
    const ok = stay({ key: "ok", id: "ok" });
    const r = applyFilters([cheap, pricey, ok], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["ok"]);
    expect(r.dropped).toContainEqual({ id: "pricey", reason: "over_budget" });
    expect(r.dropped).toContainEqual({ id: "cheap", reason: "rating" });
  });
  test("airbnb needs 4.7", () => {
    const a = stay({ id: "a", rating: 9.2, rating_site: "airbnb" });
    const b = stay({ id: "b", rating: 9.4, rating_site: "airbnb" });
    const r = applyFilters([a, b], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["b"]);
    expect(r.dropped).toEqual([{ id: "a", reason: "rating" }]);
  });
  test("makemytrip 4.1 passes", () => {
    const r = applyFilters([stay({ id: "m", rating: 8.2, rating_site: "makemytrip" })], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["m"]);
  });
  test("under 20 reviews drops when others pass", () => {
    const few = stay({ id: "few", reviews: 5 });
    const good = stay({ id: "good" });
    const r = applyFilters([few, good], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["good"]);
    expect(r.dropped).toEqual([{ id: "few", reason: "few_reviews" }]);
  });
  test("only over budget keeps three closest, labelled", () => {
    const mk = (i: number) => stay({ id: `o${i}`, key: `o${i}`, offers: [{ site: "booking.com", price_total: 2 * (5000 + i * 1000), url: "u" }] });
    const input = [mk(5), mk(1), mk(3), mk(2), mk(4)];
    const r = applyFilters(input, brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["o1", "o2", "o3"]);
    expect(r.passed.every((c) => (c.labels as string[]).includes("over_budget"))).toBe(true);
    expect(input[1].labels).toEqual([]);
    expect(r.dropped.map((d) => d.reason)).toEqual(["over_budget", "over_budget"]);
  });
  test("only few-review options keeps them, labelled", () => {
    const a = stay({ id: "a", reviews: 3 });
    const b = stay({ id: "b", rating: null, reviews: null });
    const c = stay({ id: "c", rating: 6, reviews: 500 });
    const r = applyFilters([a, b, c], brief, new Set(), 2);
    expect(ids(r.passed).sort()).toEqual(["a", "b"]);
    expect(r.passed.every((x) => (x.labels as string[]).includes("few_reviews"))).toBe(true);
    expect(r.dropped).toEqual([{ id: "c", reason: "rating" }]);
  });
  test("rejected stays never pass", () => {
    const r = applyFilters([stay({ id: "x", key: "kx" }), stay({ id: "y" })], brief, new Set(["kx"]), 2);
    expect(ids(r.passed)).toEqual(["y"]);
    expect(r.dropped).toEqual([{ id: "x", reason: "rejected" }]);
  });
  test("free cancellation must-have", () => {
    const b = { ...brief, must_haves: ["free_cancellation"] };
    const yes = stay({ id: "yes", offers: [{ site: "booking.com", price_total: 8000, url: "u", cancellation: "Free cancellation until 1 Dec" }] });
    const no = stay({ id: "no" });
    const r = applyFilters([yes, no], b, new Set(), 2);
    expect(ids(r.passed)).toEqual(["yes"]);
    expect(r.dropped).toEqual([{ id: "no", reason: "must_have" }]);
  });
  test("flights filter on budget per person only", () => {
    // 3 travellers: 18000 total = 6000 each passes; 18003 does not.
    const r = applyFilters([flight(18000, "f1"), flight(18003, "f2"), flight(5000, "f3")], brief, new Set(), 2);
    expect(ids(r.passed).sort()).toEqual(["f1", "f3"]);
    expect(r.dropped).toEqual([{ id: "f2", reason: "over_budget" }]);
  });
  const over = (i: number, extra: any = {}) => stay({ id: `o${i}`, key: `o${i}`, offers: [{ site: "booking.com", price_total: 2 * (5000 + i * 1000), url: "u" }], ...extra });
  test("stays and travel fall back separately", () => {
    const r = applyFilters([over(4), over(1), over(3), over(2), flight(5000, "f")], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["o1", "o2", "o3", "f"]);
    expect((r.passed[3].labels ?? []) as string[]).not.toContain("over_budget");
  });
  test("over budget and failing rating and must-haves still keeps three closest", () => {
    const b = { ...brief, must_haves: ["pool"] };
    const r = applyFilters([over(4, { rating: 5 }), over(1, { rating: 5 }), over(3, { reviews: 2 }), over(2, { rating: 5 })], b, new Set(), 2);
    expect(ids(r.passed)).toEqual(["o1", "o2", "o3"]);
    expect(r.passed.every((c) => (c.labels as string[]).includes("over_budget"))).toBe(true);
  });
  test("two over-budget stays are both kept", () => {
    const r = applyFilters([over(2), over(1)], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["o1", "o2"]);
    expect(r.dropped).toEqual([]);
  });
  test("unpriced rows are skipped when a priced over-budget row exists", () => {
    const np = stay({ id: "np", offers: [{ site: "booking.com", url: "u" }] });
    const r = applyFilters([np, over(1)], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["o1"]);
    expect(r.dropped).toEqual([{ id: "np", reason: "over_budget" }]);
  });
  test("must-have words match on word boundaries; one the data does not show is kept, labelled not listed (Task 9 fix C1)", () => {
    const b = { ...brief, must_haves: ["elder_friendly"] };
    const r = applyFilters([stay({ id: "bad", name: "Splifted Elderberry Inn" }), stay({ id: "good", name: "Hill Lift Lodge" })], b, new Set(), 2);
    expect(ids(r.passed)).toEqual(["bad", "good"]);
    const labels = (id: string) => (r.passed.find((c) => c.id === id)!.labels as string[]);
    expect(labels("bad")).toContain("not_listed:elder_friendly");
    expect(labels("good")).not.toContain("not_listed:elder_friendly");
  });
  test("a must-have the search data cannot show (no amenities) never drops a stay; free cancellation only when terms say otherwise", () => {
    const b = { ...brief, must_haves: ["pool", "free_cancellation"] };
    const noTerms = stay({ id: "nt", offers: [{ site: "booking.com", price_total: 8000, url: "u" }] });
    const r = applyFilters([noTerms], b, new Set(), 2);
    expect(ids(r.passed)).toEqual(["nt"]);
    expect(r.passed[0].labels).toEqual(expect.arrayContaining(["not_listed:pool", "not_listed:free_cancellation"]));
  });
  test("a tier-only rating must be great or excellent", () => {
    const tier = (id: string, rating_tier: string | null) => stay({ id, rating: null, reviews: null, rating_site: null, rating_tier });
    const r = applyFilters([tier("ex", "excellent"), tier("gr", "great"), tier("gd", "good"), tier("fa", "fair"), stay({ id: "num" })], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["ex", "gr", "num"]);
    expect(r.dropped).toEqual([{ id: "gd", reason: "rating" }, { id: "fa", reason: "rating" }]);
    expect(r.passed.every((c) => !(c.labels as string[]).includes("few_reviews"))).toBe(true);
  });
  test("a numeric rating is judged on its number even when a tier is set", () => {
    const r = applyFilters([stay({ id: "low", rating: 7, rating_tier: "excellent" }), stay({ id: "ok", rating_tier: "fair" })], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["ok"]);
    expect(r.dropped).toEqual([{ id: "low", reason: "rating" }]);
  });
  test("budget still comes before the tier", () => {
    const r = applyFilters([stay({ id: "dear", rating: null, reviews: null, rating_tier: "excellent", offers: [{ site: "booking", price_total: 40000, url: "u" }] }), stay({ id: "ok", rating: null, reviews: null, rating_tier: "great" })], brief, new Set(), 2);
    expect(ids(r.passed)).toEqual(["ok"]);
    expect(r.dropped).toEqual([{ id: "dear", reason: "over_budget" }]);
  });
});
