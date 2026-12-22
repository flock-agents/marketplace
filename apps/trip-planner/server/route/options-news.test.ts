// Batch live 35895 (d): "Options for 1 stay are on the trip now" went out when trains and flights had landed too. The options
// news carries, as facts, each open row's top picks with their price (seats per class for trains), held to what was asked (a).
import { describe, it, expect } from "bun:test";
import { optionsNews } from "./routes";
import type { RouteRow } from "./types";

const NOW = new Date("2026-12-20T12:00:00Z");
const row = (o: Partial<RouteRow> & { id: string; type: RouteRow["type"] }): RouteRow => ({ seq: 0, place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "options", chosen_id: null, booking_id: null, ...o });
const rows: RouteRow[] = [
  row({ id: "a", type: "start", place: "Bengaluru", depart_at: "2026-12-23" }), row({ id: "l1", type: "leg" }),
  row({ id: "s", type: "stop", place: "Varkala", nights: 4 }), row({ id: "l2", type: "leg" }), row({ id: "z", type: "end", place: "Bengaluru", arrive_at: "2026-12-27" }),
];
const fl = (name: string, dep: string, total: number, misses?: string[]) => ({ kind: "flight", name, stale: false, offers: [{ site: "air", price_total: total }], trip: { depart_at: `2026-12-23T${dep}` }, ...(misses && { misses }) });
const st = (name: string, total: number, misses?: string[]) => ({ kind: "stay", name, stale: false, offers: [{ site: "booking", price_total: total }], trip: null, ...(misses && { misses }) });
const tr = (name: string, dep: string, total: number) => ({ kind: "train", name, stale: false, offers: [{ site: "irctc", price_total: total }],
  trip: { number: "16348", depart_at: `2026-12-27T${dep}`, availability: [{ class: "3A", status: "AVAILABLE-42", kind: "available", count: 42, checked_at: "2026-12-20T10:00:00.000Z" }] } });
const ctx = { travellers: 3, spans: { s: { from: "2026-12-23", to: "2026-12-27", nights: 4 } }, now: NOW };

describe("the options news carries each row's top picks, with prices", () => {
  it("flights, stays and trains that landed, each row with its top three", () => {
    const options = {
      l1: [fl("IndiGo 6E 101", "06:00", 21000), fl("IndiGo 6E 202", "09:00", 24000), fl("Air India 505", "11:00", 22500), fl("Akasa 9", "13:00", 23000)],
      s: [st("Sea Breeze Beach Resort", 50000), st("Cliff Top Hotel", 56000)],
      l2: [tr("Express 16348", "15:49", 4500)],
    };
    // (The family asked for both flights and trains: nothing to settle about the mix.)
    expect(optionsNews(rows, options as any, { ...ctx, modes: ["flight", "train"] })).toEqual({ kind: "options", for_each_part: [
      { travel: "Bengaluru → Varkala", options_in_all: 4, options: [
        { name: "IndiGo 6E 101", leaves: "2026-12-23 06:00", price: "₹7,000 per person" },
        { name: "IndiGo 6E 202", leaves: "2026-12-23 09:00", price: "₹8,000 per person" },
        { name: "Air India 505", leaves: "2026-12-23 11:00", price: "₹7,500 per person" }] },
      { stay_in: "Varkala", check_in: "2026-12-23", check_out: "2026-12-27", options_in_all: 2, options: [
        { name: "Sea Breeze Beach Resort", price: "₹12,500 a night" }, { name: "Cliff Top Hotel", price: "₹14,000 a night" }] },
      { travel: "Varkala → Bengaluru", options_in_all: 1, options: [
        { name: "Express 16348", leaves: "2026-12-27 15:49", price: "₹1,500 per person", seats: "3A Available 42 (checked 2h ago)" }] },
    ] });
  });
  it("nothing fits: the nearest, each with how it misses", () => {
    const options = { l1: [fl("IndiGo 6E 101", "06:00", 26796, ["₹8,932 per person, over your ₹8,000"])], s: [st("Zaki Residency", 20252, ["₹5,063 a night, under your ₹10,000–15,000"])] };
    const parts = optionsNews(rows, options as any, ctx)!.for_each_part as any[];
    expect(parts.map((p) => p.options[0])).toEqual([
      { name: "IndiGo 6E 101", leaves: "2026-12-23 06:00", price: "₹8,932 per person", misses_what_they_asked: ["₹8,932 per person, over your ₹8,000"] },
      { name: "Zaki Residency", price: "₹5,063 a night", misses_what_they_asked: ["₹5,063 a night, under your ₹10,000–15,000"] },
    ]);
  });
  it("a long route: the first parts and a count of the rest, so the news stays small", () => {
    const long = Array.from({ length: 30 }, (_, i) => row({ id: `s${i}`, type: "stop", place: `Place ${i}`, nights: 1 }));
    const news = optionsNews(long, Object.fromEntries(long.map((r) => [r.id, [st("Hotel", 5000)]])) as any, { ...ctx, spans: {} })!;
    expect([(news.for_each_part as any[]).length, news.more_parts]).toEqual([12, 18]);
  });
  it("a price stays in its seller's currency; an offer that names none is in the one the search asked for", () => {
    const eur = (name: string, offers: object[]) => ({ ...st(name, 0), offers });
    const options = { s: [eur("Hotel Danube", [{ site: "a", price_total: 260, currency: "EUR" }, { site: "b", price_total: 232, currency: "EUR" }]), eur("Hotel Prague", [{ site: "a", price_total: 400 }])] };
    const [part] = optionsNews(rows, options as any, { ...ctx, currency: "USD" })!.for_each_part as any[];
    expect(part.options.map((o: any) => o.price)).toEqual(["EUR 58 a night", "USD 100 a night"]);
  });
  it("nothing landed: no news", () => {
    expect(optionsNews(rows, {}, ctx)).toBeNull();
  });
});

describe("(b) the legs mix trains and flights the family did not ask for: the news says so, for them to settle", () => {
  const TO_SETTLE = "the family never said they want both: flights both ways, or trains both ways";
  const mix = (options: any, modes: string[]) => optionsNews(rows, options, { ...ctx, modes })!.mixes_trains_and_flights;
  const trWl = (name: string) => ({ ...tr(name, "15:49", 4500), trip: { ...tr(name, "15:49", 4500).trip, depart_at: "2026-12-23T15:49", availability: [{ class: "3A", status: "WL 22", kind: "wl", count: 22, checked_at: "2026-12-20T10:00:00.000Z" }] } });
  it("trains down are waitlisted, flights back: both are named", () => {
    const options = { l1: [trWl("Express 16526")], l2: [{ ...fl("IndiGo 6E 102", "18:00", 21000), trip: { depart_at: "2026-12-27T18:00" } }] };
    expect(mix(options, [])).toEqual({ to_settle: TO_SETTLE, waitlisted_trains: ["Bengaluru → Varkala"] });
  });
  it("no waitlist: the mix alone; the brief naming both modes, or one way of travel only, has nothing to settle", () => {
    const options = { l1: [tr("Express 16526", "15:49", 4500)], l2: [{ ...fl("IndiGo 6E 102", "18:00", 21000), trip: { depart_at: "2026-12-27T18:00" } }] };
    expect(mix(options, ["flight"])).toEqual({ to_settle: TO_SETTLE });
    expect(mix(options, ["flight", "train"])).toBeUndefined();
    expect(mix({ l1: options.l1 }, [])).toBeUndefined();
  });
});
