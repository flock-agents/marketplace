// Batch live 35895 (d): "Options for 1 stay are on the trip now" went out when trains and flights had landed too. The options
// message lists each open row's top picks with their price (seats per class for trains), held to what was asked (a).
import { describe, it, expect } from "bun:test";
import { optionsLine } from "./routes";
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

describe("the options message lists each row's top picks, with prices", () => {
  it("flights, stays and trains that landed, each row with its top three", () => {
    const options = {
      l1: [fl("IndiGo 6E 101", "06:00", 21000), fl("IndiGo 6E 202", "09:00", 24000), fl("Air India 505", "11:00", 22500), fl("Akasa 9", "13:00", 23000)],
      s: [st("Sea Breeze Beach Resort", 50000), st("Cliff Top Hotel", 56000)],
      l2: [tr("Express 16348", "15:49", 4500)],
    };
    // (The family asked for both flights and trains: nothing to ask about the mix.)
    expect(optionsLine(rows, options as any, { ...ctx, modes: ["flight", "train"] })).toBe("Options are on the trip now. "
      + "Bengaluru → Varkala, 23 Dec: IndiGo 6E 101 at 06:00, ₹7,000 per person; IndiGo 6E 202 at 09:00, ₹8,000 per person; Air India 505 at 11:00, ₹7,500 per person. "
      + "Stay in Varkala, 23–27 Dec: Sea Breeze Beach Resort, ₹12,500 a night; Cliff Top Hotel, ₹14,000 a night. "
      + "Varkala → Bengaluru, 27 Dec: Express 16348 at 15:49, ₹1,500 per person, 3A Available 42 (checked 2h ago).");
  });
  it("nothing fits: says so plainly, then the nearest, labelled with how they miss", () => {
    const options = { l1: [fl("IndiGo 6E 101", "06:00", 26796, ["₹8,932 per person, over your ₹8,000"])], s: [st("Zaki Residency", 20252, ["₹5,063 a night, under your ₹10,000–15,000"])] };
    expect(optionsLine(rows, options as any, ctx)).toBe("Options are on the trip now. "
      + "Bengaluru → Varkala, 23 Dec: nothing fits what you asked; nearest: IndiGo 6E 101 at 06:00, ₹8,932 per person, over your ₹8,000. "
      + "Stay in Varkala, 23–27 Dec: nothing fits what you asked; nearest: Zaki Residency, ₹5,063 a night, under your ₹10,000–15,000.");
  });
  it("nothing landed: no message", () => {
    expect(optionsLine(rows, {}, ctx)).toBe("");
  });
});

describe("(b) the legs mix trains and flights the family did not ask for: the message says so and asks", () => {
  const trWl = (name: string) => ({ ...tr(name, "15:49", 4500), trip: { ...tr(name, "15:49", 4500).trip, depart_at: "2026-12-23T15:49", availability: [{ class: "3A", status: "WL 22", kind: "wl", count: 22, checked_at: "2026-12-20T10:00:00.000Z" }] } });
  it("trains down are waitlisted, flights back: it asks", () => {
    const options = { l1: [trWl("Express 16526")], l2: [{ ...fl("IndiGo 6E 102", "18:00", 21000), trip: { depart_at: "2026-12-27T18:00" } }] };
    const line = optionsLine(rows, options as any, { ...ctx, modes: [] });
    expect(line.endsWith("Trains Bengaluru → Varkala are waitlisted, so I've shown flights too. Fly both ways, or go by train both ways?")).toBe(true);
  });
  it("no waitlist: says the legs mix them and asks; the brief naming both modes asks nothing", () => {
    const options = { l1: [tr("Express 16526", "15:49", 4500)], l2: [{ ...fl("IndiGo 6E 102", "18:00", 21000), trip: { depart_at: "2026-12-27T18:00" } }] };
    expect(optionsLine(rows, options as any, { ...ctx, modes: ["flight"] }).endsWith("The legs mix trains and flights. Fly both ways, or go by train both ways?")).toBe(true);
    expect(optionsLine(rows, options as any, { ...ctx, modes: ["flight", "train"] })).not.toContain("both ways");
    expect(optionsLine(rows, { l1: options.l1 } as any, { ...ctx, modes: [] })).not.toContain("both ways");
  });
});
