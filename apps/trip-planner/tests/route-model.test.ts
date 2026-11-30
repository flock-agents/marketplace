import { describe, it, expect } from "bun:test";
import { routeItems, statusWord, firstOpen, legDate, noneFoundAsk, nightsBar, sellerPicks, type ViewRow } from "../src/pages/route-model";

const r = (o: Partial<ViewRow> & { id: string; type: ViewRow["type"] }): ViewRow => ({
  seq: 0, place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o,
});
const stops = { s1: { from: "2026-10-28", to: "2026-10-31", nights: 3 }, s2: { from: "2026-10-31", to: "2026-11-03", nights: 3 } };
const rows: ViewRow[] = [
  r({ id: "a", type: "start", place: "Bengaluru" }),
  r({ id: "l1", type: "leg", status: "done", mode: "fly", depart_at: "2026-10-28T03:55", arrive_at: "2026-10-28T15:20" }),
  r({ id: "s1", type: "stop", place: "Budapest", nights: 3, status: "done" }),
  r({ id: "l2", type: "leg", status: "todo" }),
  r({ id: "s2", type: "stop", place: "Prague", nights: 3, status: "later" }),
  r({ id: "z", type: "end", place: "Bengaluru" }),
];

describe("statusWord (owner 2026-11-28: one amber row, the next decision)", () => {
  it("the next decision reads amber to choose; any other row still to choose reads grey", () => {
    expect(statusWord(r({ id: "l", type: "leg", status: "todo" }), "l")).toEqual({ status: "todo", text: "to choose" });
    expect(statusWord(r({ id: "l", type: "leg", status: "options" }), "l")).toEqual({ status: "todo", text: "to choose" });
    // Task 18: any other row still to choose reads "to choose" in grey, never "later" (nothing is blocked).
    expect(statusWord(r({ id: "l", type: "leg", status: "todo" }), "x")).toEqual({ status: "later", text: "to choose" });
    expect(statusWord(r({ id: "l", type: "leg", status: "options" }))).toEqual({ status: "later", text: "to choose" });
    expect(statusWord(r({ id: "s", type: "stop", status: "todo" }), "s")).toEqual({ status: "todo", text: "stay to choose" });
    expect(statusWord(r({ id: "s", type: "stop", status: "todo" }), "l")).toEqual({ status: "later", text: "stay to choose" });
  });
  it("a stay waiting on its legs shows no status", () => {
    expect(statusWord(r({ id: "s", type: "stop", status: "later" }))).toEqual({ status: "later", text: "" });
  });
  it("rows waiting on the agent say so in grey; to book is blue, done a tick, a clash its own amber", () => {
    expect(statusWord(r({ id: "l", type: "leg", status: "searching" }), "l")).toEqual({ status: "later", text: "searching" });
    expect(statusWord(r({ id: "l", type: "leg", status: "no_answer" }), "l")).toEqual({ status: "later", text: "no answer yet" });
    expect(statusWord(r({ id: "l", type: "leg", status: "book" }))).toEqual({ status: "book", text: "to book" });
    expect(statusWord(r({ id: "l", type: "leg", status: "booking" }))).toEqual({ status: "book", text: "to book" });
    expect(statusWord(r({ id: "l", type: "leg", status: "done" }))).toEqual({ status: "done" });
    expect(statusWord(r({ id: "l", type: "leg", status: "clash" }))).toEqual({ status: "todo", text: "clash" });
  });
});

describe("firstOpen", () => {
  it("is the first leg still to choose", () => expect(firstOpen(rows)).toBe("l2"));
  it("counts a leg with options not yet chosen", () => expect(firstOpen(rows.map((x) => (x.id === "l2" ? { ...x, status: "options" as const } : x)))).toBe("l2"));
  it("skips a leg waiting on the agent", () => {
    const more = [...rows.slice(0, 5), r({ id: "l3", type: "leg", status: "todo" }), rows[5]];
    expect(firstOpen(more.map((x) => (x.id === "l2" ? { ...x, status: "no_answer" as const } : x)))).toBe("l3");
    expect(firstOpen(more.map((x) => (x.id === "l2" ? { ...x, status: "searching" as const } : x)))).toBe("l3");
  });
  it("falls back to the first stay still to choose", () => {
    const done = rows.map((x) => (x.id === "l2" ? { ...x, status: "done" as const } : x.id === "s2" ? { ...x, status: "todo" as const } : x));
    expect(firstOpen(done)).toBe("s2");
  });
  it("is null when nothing is to choose", () => expect(firstOpen(rows.filter((x) => x.type !== "leg" || x.status === "done"))).toBeNull());
});

describe("routeItems", () => {
  const items = routeItems(rows, stops);
  it("ends, legs and numbered stops in order", () => {
    expect(items.map((i) => i.type)).toEqual(["end", "leg", "stop", "leg", "stop", "end"]);
    expect(items[0]).toMatchObject({ title: "Bengaluru", caption: "28 Oct" });
    expect(items[5]).toMatchObject({ caption: "3 Nov" });
  });
  it("a chosen leg shows how it travels and its times (local, so no duration); an open one its two places and its date", () => {
    expect(items[1]).toMatchObject({ mode: "fly", title: "Fly · 03:55 → 15:20", status: "done" });
    expect(items[3]).toMatchObject({ title: "Budapest → Prague · 31 Oct", status: "todo", statusText: "to choose" });
    expect(items[3]).not.toHaveProperty("mode");
  });
  it("a stop shows its nights and dates; one waiting on its legs no status", () => {
    expect(items[2]).toMatchObject({ n: 1, title: "Budapest", caption: "3 nights · 28 – 31 Oct", status: "done" });
    expect(items[4]).toMatchObject({ n: 2, status: "later", statusText: "" });
  });
  it("exactly one row reads amber to choose, the one the page opens", () => {
    // The Europe sample: every leg still to choose, every stay waiting on its legs.
    const all: ViewRow[] = [
      r({ id: "a", type: "start", place: "Bangalore" }),
      r({ id: "l1", type: "leg" }), r({ id: "s1", type: "stop", place: "Budapest", nights: 3, status: "later" }),
      r({ id: "l2", type: "leg" }), r({ id: "s2", type: "stop", place: "Prague", nights: 3, status: "later" }),
      r({ id: "l3", type: "leg", mode: "train" }), r({ id: "z", type: "end", place: "Bangalore" }),
    ];
    const its = routeItems(all, stops);
    const amber = its.filter((i) => i.type !== "end" && i.status === "todo");
    expect(amber.map((i) => i.id)).toEqual([firstOpen(all)!]);
    expect(its[1]).toMatchObject({ title: "Bangalore → Budapest · 28 Oct", status: "todo", statusText: "to choose" });
    expect(its[3]).toMatchObject({ title: "Budapest → Prague · 31 Oct", status: "later", statusText: "to choose" });
    expect(its[5]).toMatchObject({ status: "later", statusText: "to choose" });
    expect(its[5]).not.toHaveProperty("mode"); // a mode is drawn only once the leg is chosen
    expect(its[2]).toMatchObject({ status: "later", statusText: "" });
  });
});

describe("legDate", () => {
  it("is the day the stop before ends, or the trip's first day for the first leg", () => {
    expect(legDate(rows, 1, stops)).toBe("2026-10-28");
    expect(legDate(rows, 3, stops)).toBe("2026-10-31");
  });
});

describe("nightsBar", () => {
  it("one solid segment per planned city", () => {
    expect(nightsBar(rows, stops)).toEqual([{ id: "s1", city: "Budapest", n: 3, draft: false }, { id: "s2", city: "Prague", n: 3, draft: false }]);
  });
  it("a stop with no nights planned yet is a draft", () => {
    const draft = [...rows.slice(0, 5), r({ id: "s3", type: "stop", place: "Vienna" }), rows[5]];
    expect(nightsBar(draft, stops)[2]).toEqual({ id: "s3", city: "Vienna", n: 0, draft: true });
  });
});

describe("sellerPicks", () => {
  it("cheapest first, with the price words", () => {
    const o = { offers: [{ site: "kiwi", price_total: 12400 }, { site: "ryanair", price_total: 11600 }] };
    // Ruling after fix round 1: no currency anywhere is the person's currency (₹), never a bare number.
    expect(sellerPicks(o)).toEqual([{ seller: "ryanair", price: "₹11,600" }, { seller: "kiwi", price: "₹12,400" }]);
  });
  it("task 18: an offer's, the option's or the option name's currency gives its own symbol", () => {
    expect(sellerPicks({ name: "Eurostar ER9328 · €95", offers: [{ site: "eurostar", price_total: 95 }] })).toEqual([{ seller: "eurostar", price: "€95" }]);
    expect(sellerPicks({ offers: [{ site: "kiwi", price_total: 58, currency: "EUR" }] })).toEqual([{ seller: "kiwi", price: "€58" }]);
    expect(sellerPicks({ currency: "EUR", offers: [{ site: "kiwi", price_total: 1200 }] })).toEqual([{ seller: "kiwi", price: "€1,200" }]);
    expect(sellerPicks({ offers: [{ site: "irctc", price_total: 4200, currency: "INR" }] })).toEqual([{ seller: "irctc", price: "₹4,200" }]);
    expect(sellerPicks({ offers: [{ site: "x", price_total: 900, currency: "CZK" }] })).toEqual([{ seller: "x", price: "900 CZK" }]);
  });
});

import { splitOptions, confirmLines, clashLine, clashChipCount } from "../src/pages/route-model";

describe("stale options", () => {
  it("splits options for the old dates from the current ones", () => {
    const { fresh, stale } = splitOptions([{ id: "a", stale: false }, { id: "b", stale: true }]);
    expect(fresh.map((o) => o.id)).toEqual(["a"]);
    expect(stale.map((o) => o.id)).toEqual(["b"]);
  });
});

describe("confirmLines", () => {
  it("uses a clash's own words and words each other kind itself", () => {
    expect(confirmLines([{ kind: "clash", say: "Canal House is booked from Sun 3 Nov" }, { kind: "empties_stop", stopId: "s2" }, { kind: "past_end" }], rows))
      .toEqual(["Canal House is booked from Sun 3 Nov", "Prague would have no night", "This goes past the trip end"]);
  });
});

describe("clashLine", () => {
  it("a stay: booked nights against the trip's nights now (planned nights are not what was booked)", () => {
    expect(clashLine(r({ id: "s1", type: "stop", nights: 4, held_dates: "2026-10-28|2026-11-01" }), stops)).toBe("Booked for 4 nights, the trip now has 3.");
    expect(clashLine(r({ id: "s1", type: "stop", nights: 4 }), stops)).toBe("This no longer fits the rest of the trip.");
  });
  it("a leg never reads null nights", () => {
    expect(clashLine(r({ id: "l1", type: "leg" }), stops)).not.toMatch(/null|nights/);
  });
});

describe("clashChipCount", () => {
  it("counts only the clash chips", () => expect(clashChipCount({ chip_kinds: ["nights", "clash", "warning"] })).toBe(1));
});

import { confirmLead } from "../src/pages/route-model";
describe("clash_say and confirm lead-in", () => {
  it("a leg's clash row shows the server's say", () => {
    expect(clashLine(r({ id: "l1", type: "leg", clash_say: "Eurostar is booked Wed 6 Nov 11:15" }), stops)).toBe("Eurostar is booked Wed 6 Nov 11:15");
  });
  it("leads with 'This clashes with:' only when something clashes", () => {
    expect(confirmLead([{ kind: "clash", say: "x" }, { kind: "past_end" }], "choose")).toBe("This clashes with:");
    expect(confirmLead([{ kind: "past_end" }], "choose")).toBe("Before you choose:");
    expect(confirmLead([{ kind: "empties_stop", stopId: "s2" }], "change")).toBe("Before you change:");
  });
});

// Final review fixes: the copy and the clash line.
import { findAsk, noAnswerAsk, noSellersAsk, bookButtonText } from "../src/pages/route-model";

describe("clashLine against what was booked (finding 6)", () => {
  it("uses the booked nights, not the planned ones", () => {
    // Planned 3, booked for 4 (its legs gave it 4), now 3.
    expect(clashLine(r({ id: "s1", type: "stop", nights: 3, held_dates: "2026-10-28|2026-11-01" }), stops)).toBe("Booked for 4 nights, the trip now has 3.");
  });
  it("names the dates when the nights are the same but the dates moved", () => {
    expect(clashLine(r({ id: "s1", type: "stop", nights: 3, held_dates: "2026-10-29|2026-11-01" }), stops)).toBe("Booked for 29 Oct – 1 Nov, the trip now has 28 – 31 Oct.");
  });
  it("with no record of the booked dates, the server's own words", () => {
    expect(clashLine(r({ id: "s1", type: "stop", nights: 3, clash_say: "Hotel Gellert is booked until Sat 31 Oct" }), stops)).toBe("Hotel Gellert is booked until Sat 31 Oct");
  });
});

describe("a leg row's title (ruling: Mode · duration)", () => {
  const legRows = [rows[0], r({ id: "l1", type: "leg", status: "book", mode: "fly", chosen_id: "o1", depart_at: "2026-10-28T03:55", arrive_at: "2026-10-28T05:05" }), rows[2], rows[3], rows[4], rows[5]];
  it("is Fly · 1h 10m when the chosen option has a duration", () => {
    const items = routeItems(legRows, stops, { l1: [{ id: "o1", kind: "flight", name: "6E 1", offers: [], trip: { duration_min: 70 }, for_dates: null, stale: false }] });
    expect(items[1]).toMatchObject({ title: "Fly · 1h 10m" });
  });
  it("is the local times when it has none", () => {
    expect(routeItems(legRows, stops, {})[1]).toMatchObject({ title: "Fly · 03:55 → 05:05" });
  });
  it("whole hours and minutes alone read short", () => {
    const at = (m: number) => routeItems(legRows, stops, { l1: [{ id: "o1", kind: "flight", name: "x", offers: [], trip: { duration_min: m }, for_dates: null, stale: false }] })[1].title;
    expect(at(120)).toBe("Fly · 2h");
    expect(at(45)).toBe("Fly · 45m");
  });
});

describe("retry copy (minors 12 and 13)", () => {
  it("a find with no answer asks with the row's own button, never Find again", () => {
    expect(noAnswerAsk(findAsk({ isLeg: true, date: "2026-10-31", people: 2 }))).toEqual({ text: "No answer yet.", button: "Find options" });
    expect(noAnswerAsk(findAsk({ isLeg: false, stay: { from: "2026-10-28", to: "2026-10-31" } }))).toEqual({ text: "No answer yet.", button: "Find stays" });
  });
  it("the empty row keeps the owner's words", () => {
    expect(findAsk({ isLeg: true, date: "2026-10-31", people: 2 })).toEqual({ text: "No options yet for 31 Oct, 2 people.", button: "Find options" });
  });
  it("the book button is always Book on {seller} · {price}", () => {
    expect(bookButtonText({ seller: "regiojet", price: "₹4,200" })).toBe("Book on regiojet · ₹4,200");
  });
});

describe("a chosen option with no sellers", () => {
  it("says so and offers the row's own find button", () => {
    expect(noSellersAsk(findAsk({ isLeg: true, date: "2026-10-31" }))).toEqual({ text: "No sellers yet.", button: "Find options" });
    expect(noSellersAsk(findAsk({ isLeg: false }))).toEqual({ text: "No sellers yet.", button: "Find stays" });
  });
});

describe("a find that found nothing (owner copy)", () => {
  it("says what the agent said, with the row's own find button", () => {
    expect(noneFoundAsk("No direct trains on 28 Oct", { button: "Find options" })).toEqual({ text: "No options found: No direct trains on 28 Oct.", button: "Find options" });
    expect(noneFoundAsk("Sold out.", { button: "Find stays" })).toEqual({ text: "No options found: Sold out.", button: "Find stays" });
    expect(noneFoundAsk("", { button: "Find options" })).toEqual({ text: "No options found.", button: "Find options" });
  });
});

// ---- Task 2 (2026-11-29): the route as the approved timeline of cards ----
import { timelineItems, firstOpenId, tripSubtitle, tripTitle, type ViewOption as VO } from "../src/pages/route-model";

describe("timelineItems (Main.dc.html: Route · desktop List)", () => {
  const sp = { bud: { from: "2026-06-02", to: "2026-06-05", nights: 3 }, prg: { from: "2026-06-05", to: "2026-06-08", nights: 3 } };
  const o = (x: Partial<VO> & { id: string }): VO => ({ kind: "train", name: null, offers: [], trip: null, for_dates: null, stale: false, ...x });
  const rj = o({ id: "c1", name: "RegioJet 1041", offers: [{ site: "regiojet.com", price_total: 58, currency: "EUR" }, { site: "omio", price_total: 61, currency: "EUR" }],
    trip: { depart_at: "2026-06-05T07:40", arrive_at: "2026-06-05T14:20", duration_min: 400, stops: 0 }, chips: ["Prague keeps 3 nights"], chip_kinds: ["nights"] });
  const nj = o({ id: "c2", name: "ÖBB Nightjet 476", offers: [{ site: "oebb.at", price_total: 72, currency: "EUR" }],
    trip: { depart_at: "2026-06-04T22:10", arrive_at: "2026-06-05T06:30", duration_min: 500, stops: 0 }, chips: ["Budapest loses a night", "Clashes with the Danube cruise on Friday at 20:05"], chip_kinds: ["nights", "clash"] });
  const hotel = o({ id: "h1", kind: "stay", name: "Hotel Moments", area: "Andrássy út", rating: 8.9, photo: "https://x.test/h.jpg", offers: [{ site: "booking.com", price_total: 420, currency: "EUR" }] });
  const base: ViewRow[] = [
    r({ id: "a", type: "start", place: "Bangalore" }),
    r({ id: "l1", type: "leg", status: "done", mode: "fly", depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35", chosen_id: "f1" }),
    r({ id: "bud", type: "stop", place: "Budapest", nights: 3, status: "options", photo: "https://x.test/bud.jpg" }),
    r({ id: "l2", type: "leg", status: "options" }),
    r({ id: "prg", type: "stop", place: "Prague", nights: 3, status: "later" }),
    r({ id: "z", type: "end", place: "Bangalore" }),
  ];
  const opts = { l1: [o({ id: "f1", kind: "flight", name: "Lufthansa LH 763", trip: { depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35", duration_min: 835, stops: 1 }, offers: [{ site: "lufthansa.com", price_total: 768, currency: "EUR" }] })], l2: [rj, nj], bud: [hotel] };
  const items = timelineItems(base, sp, opts);
  const at = (id: string) => items.find((i) => i.id === id)!;

  it("a booked leg and stay read as the booking's own details, not the chosen option", () => {
    const booked = base.map((x) => x.id === "l1" ? { ...x, booked: { provider: "Air India", ref: "AB1", number: "AI 155", from: "2026-06-02T09:00", to: "2026-06-02T15:00" } }
      : x.id === "bud" ? { ...x, status: "done" as const, booking_id: "b2", booked: { provider: "Booking.com", ref: "HX", name: "Hotel Josef", from: "2026-06-02", to: "2026-06-05" } } : x);
    const t = timelineItems(booked, sp, opts);
    const leg = t.find((i) => i.id === "l1")!;
    expect(leg.card.subtitle).toBe("Air India AI 155 · 09:00 → 15:00");
    expect(leg.left.time).toBe("09:00");
    // The chosen option (Lufthansa LH 763, 13h 55m, €768) differs from the ticket: nothing of it shows.
    expect(leg.card.title).toBe("Bangalore to Budapest");
    expect(leg.card.description).toBe("");
    expect(JSON.stringify(leg.card)).not.toMatch(/Lufthansa|768|13h/);
    expect(t.find((i) => i.id === "bud")!.card.subtitle).toBe("3 nights · 2 – 5 Jun · Hotel Josef");
  });
  it('a leg with no option reads "No way chosen yet" and status "to choose"', () => {
    const t = timelineItems(base.map((x) => (x.id === "l2" ? { ...x, status: "todo" as const } : x)), sp, {});
    expect(t.find((i) => i.id === "l2")!.card).toMatchObject({ title: "Budapest to Prague", subtitle: "No way chosen yet", status: "to choose" });
  });
  it('a city card reads "3 nights · 2 – 5 Jun"', () => {
    expect(at("bud")).toMatchObject({ kind: "city", card: { title: "Budapest", subtitle: "3 nights · 2 – 5 Jun", image: "./api/photo?u=https%3A%2F%2Fx.test%2Fbud.jpg" } });
    expect(at("bud").left.date).toBe("Tue 2 Jun");
  });
  it('a booked leg shows its time in the left column and status "booked"', () => {
    expect(at("l1").left).toEqual({ date: "Tue 2 Jun", time: "02:10" });
    expect(at("l1").card.status).toBe("booked");
    expect(at("l1").card.subtitle).toBe("Lufthansa LH 763 · 02:10 → 12:35");
  });
  it('leg option: title "RegioJet 1041", price "€58" at the right, "07:40 → 14:20 · 6h 40m · direct", notes as the description', () => {
    // Task 18: the title is the times; operator and number its own column; "Prague keeps 3 nights" is no longer said.
    expect(at("l2").options![0]).toEqual({ id: "c1", title: "07:40 → 14:20", price: "€58", subtitle: "RegioJet 1041", description: "", clash: false, action: "Choose", mode: "train",
      image: null, leg: { operator: "RegioJet", number: "1041", depart: { time: "07:40", code: "" }, arrive: { time: "14:20", code: "", plusDays: 0 }, duration: "6h 40m", via: "Direct" } });
  });
  it("an option that clashes has clash true and its line says the clash", () => {
    const n = at("l2").options![1];
    expect(n.clash).toBe(true);
    expect(n.description).toContain("Clashes with the Danube cruise on Friday at 20:05");
  });
  it('stay option: "Hotel Moments" / "Andrássy út · 8.9", price "€420" at the right', () => {
    expect(at("bud").options![0]).toMatchObject({ title: "Hotel Moments", price: "€420", subtitle: "Andrássy út · 8.9", action: "Choose", image: "./api/photo?u=https%3A%2F%2Fx.test%2Fh.jpg" });
  });
  it('a chosen leg\'s options are its sellers with action "Book"', () => {
    const t = timelineItems(base.map((x) => (x.id === "l2" ? { ...x, status: "book" as const, chosen_id: "c1", mode: "train" as const, depart_at: "2026-06-05T07:40", arrive_at: "2026-06-05T14:20" } : x)), sp, opts);
    const l2 = t.find((i) => i.id === "l2")!;
    expect(l2.card.status).toBe("to book");
    // Task 19: a seller card is the chosen option's flight-list row (times, operator, price), the seller beside the price.
    expect(l2.options!.map((x) => [x.title, x.price, x.seller, x.action])).toEqual([["07:40 → 14:20", "€58", "regiojet.com", "Book"], ["07:40 → 14:20", "€61", "omio", "Book"]]);
    expect(l2.options![0].leg).toMatchObject({ operator: "RegioJet", number: "1041", duration: "6h 40m", via: "Direct" });
    expect(l2.options!.map((x) => x.title).join(" ")).not.toContain("·");
  });
  it("firstOpenId is the first row needing a decision", () => {
    expect(firstOpenId(items)).toBe("l2");
    expect(firstOpenId(timelineItems(base.map((x) => (x.status === "options" ? { ...x, status: "done" as const } : x)), sp, opts))).toBe(null);
  });
  it('no card text contains an uppercase eyebrow like "TRAIN ·"', () => {
    for (const it of items) for (const t of [it.card.title, it.card.subtitle, ...(it.options ?? []).flatMap((x) => [x.title, x.subtitle])]) expect(t).not.toMatch(/\b[A-Z]{3,} ·/);
  });
  it("start and home are plain lines with the trip's first and last day", () => {
    expect(at("a")).toMatchObject({ kind: "start", left: { date: "Tue 2 Jun" }, card: { title: "Bangalore" } });
    expect(at("z")).toMatchObject({ kind: "home", left: { date: "Mon 8 Jun" } });
  });
});

describe("tripSubtitle", () => {
  it('reads "2 – 13 June · 2 adults · 11 nights"', () => {
    const rs: ViewRow[] = [r({ id: "s1", type: "stop", place: "A" }), r({ id: "s2", type: "stop", place: "B" })];
    expect(tripSubtitle(rs, { s1: { from: "2026-06-02", to: "2026-06-05", nights: 3 }, s2: { from: "2026-06-05", to: "2026-06-13", nights: 8 } }, 2)).toBe("2 – 13 June · 2 adults · 11 nights");
    expect(tripSubtitle(rs, { s1: { from: "2026-10-28", to: "2026-10-31", nights: 3 }, s2: { from: "2026-10-31", to: "2026-11-03", nights: 3 } })).toBe("28 October – 3 November · 6 nights");
  });
  it('shows a child apart with their age: "2 adults, 1 child (6)", never "3 adults"', () => {
    const rs: ViewRow[] = [r({ id: "s1", type: "stop", place: "Varkala" })];
    const sp = { s1: { from: "2026-12-25", to: "2026-12-30", nights: 5 } };
    expect(tripSubtitle(rs, sp, { adults: 2, children_ages: [6] })).toBe("25 – 30 December · 2 adults, 1 child (6) · 5 nights");
    expect(tripSubtitle(rs, sp, { adults: 3, children_ages: [6, 9] })).toBe("25 – 30 December · 3 adults, 2 children (6, 9) · 5 nights");
    expect(tripSubtitle(rs, sp, { adults: 1, children_ages: [] })).toBe("25 – 30 December · 1 adult · 5 nights");
    expect(tripSubtitle([], {}, { adults: 2, children_ages: [6] })).toBe("2 adults, 1 child (6)");
  });
  it("a trip longer than its stays says both: the trip's nights, then the stays'", () => {
    const rs: ViewRow[] = [r({ id: "a", type: "start", place: "Home" }), r({ id: "l1", type: "leg", status: "booked", depart_at: "2026-06-01T22:00", arrive_at: "2026-06-02T08:00" }),
      r({ id: "s1", type: "stop", place: "A" }), r({ id: "s2", type: "stop", place: "B" }), r({ id: "l3", type: "leg", status: "booked", depart_at: "2026-06-13T21:00", arrive_at: "2026-06-14T07:00" }), r({ id: "z", type: "end", place: "Home" })];
    expect(tripSubtitle(rs, { s1: { from: "2026-06-02", to: "2026-06-05", nights: 3 }, s2: { from: "2026-06-05", to: "2026-06-13", nights: 8 } }, 2)).toBe("1 – 14 June · 2 adults · 13 nights (3 in A, 8 in B)");
  });
});

describe("fix round 1", () => {
  const sp = { s: { from: "2026-06-02", to: "2026-06-05", nights: 3 } };
  const rs = (status: ViewRow["status"]): ViewRow[] => [
    r({ id: "a", type: "start", place: "Bangalore" }),
    r({ id: "l", type: "leg", status, chosen_id: "f", mode: "fly", depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35" }),
    r({ id: "s", type: "stop", place: "Budapest", nights: 3, status: "later" }),
  ];
  const opts = { l: [{ id: "f", kind: "flight", name: "LH 763", offers: [{ site: "lufthansa.com", price_total: 768, currency: "EUR" }], trip: null, for_dates: null, stale: false }] };
  it("a chosen leg with no answer to its Book still offers its sellers with Book", () => {
    const l = timelineItems(rs("no_answer"), sp, opts).find((i) => i.id === "l")!;
    expect(l.options!.map((x) => [x.price, x.action, x.seller])).toEqual([["€768", "Book", "lufthansa.com"]]);
    expect(l.card.description).toBe("No answer yet.");
  });
  it("the trip title is the destination, else the cities", () => {
    // Task 24 wording: the destination, else the natural fallback; never the list of places.
    expect(tripTitle(rs("book"), "Europe")).toBe("Europe trip");
    expect(tripTitle([...rs("book"), r({ id: "p", type: "stop", place: "Prague" }), r({ id: "q", type: "stop", place: "Paris" })], "")).toBe("Budapest & 2 more trip");
    expect(tripTitle(rs("book"), "Europe", "Eurotrip in summer")).toBe("Eurotrip in summer");
  });
});

import { searchingLine, backBy, splitOptionName, modeGroups, type OptionCard } from "../src/pages/route-model";

describe("a row being searched reads as working (task 16 fix 1)", () => {
  const sp = { ams: { from: "2026-06-08", to: "2026-06-11", nights: 3 }, par: { from: "2026-06-11", to: "2026-06-13", nights: 2 } };
  const due = "2026-06-01T09:02:00.000Z";
  const rows: ViewRow[] = [
    r({ id: "a", type: "start", place: "Home" }),
    r({ id: "l0", type: "leg", status: "done", mode: "fly", depart_at: "2026-06-08T08:00", arrive_at: "2026-06-08T10:00" }),
    r({ id: "ams", type: "stop", place: "Amsterdam", nights: 3, status: "later" }),
    r({ id: "l1", type: "leg", status: "searching", deadline_at: due }),
    r({ id: "par", type: "stop", place: "Paris", nights: 2, status: "searching", deadline_at: due }),
    r({ id: "z", type: "end", place: "Home" }),
  ];
  const items = timelineItems(rows, sp, {}, 2);
  const leg = items.find((i) => i.id === "l1")!, stay = items.find((i) => i.id === "par")!;
  it("back by is the deadline in the viewer's clock, HH:MM", () => {
    const d = new Date(due);
    expect(backBy(due)).toBe(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`);
    expect(backBy(null)).toBe("");
    expect(backBy("not a date")).toBe("");
  });
  it('a leg: status "searching", busy, and says what is looked for and when it is due', () => {
    expect(leg.card.status).toBe("searching");
    expect(leg.card.busy).toBe(true);
    expect(leg.card.description).toBe(`Looking for trains and flights for 11 Jun, 2 people · back by ${backBy(due)}`);
    expect(leg.card.description).not.toMatch(/Searching in progress/);
  });
  it('a stay: the same, with its nights', () => {
    expect(stay.card.status).toBe("searching");
    expect(stay.card.busy).toBe(true);
    expect(stay.card.description).toBe(`Looking for stays for 11 – 13 Jun, 2 people · back by ${backBy(due)}`);
  });
  it("without people or a deadline the line still reads", () => {
    expect(searchingLine({ isLeg: true, date: "2026-06-11" })).toBe("Looking for trains and flights for 11 Jun");
    // The leg's own way of travel when it has one (M5); else what find-options searches.
    expect(searchingLine({ isLeg: true, date: "2026-06-11", mode: "bus" })).toBe("Looking for buses for 11 Jun");
    expect(searchingLine({ isLeg: false, people: 1, deadline: null })).toBe("Looking for stays for these nights, 1 person");
  });
  it("a row not searching is not busy", () => {
    expect(items.find((i) => i.id === "l0")!.card.busy).toBeUndefined();
  });
});

describe("an option's long agent title is split (task 16 fix 3)", () => {
  // What the card shows elsewhere (fix round 1, I2): a piece of the title goes only when it is exactly this.
  const ams = { from: "Amsterdam", to: "Paris", depart: "2026-06-11T06:10", arrive: "2026-06-11T09:35", stops: 0 };
  it("drops the stations, times and price the card shows, and a known operator alias; a longer aside becomes the note", () => {
    expect(splitOptionName("Eurostar (Thalys) ER9310 Amsterdam Centraal→Paris Nord 06:10 (fare estimated, not yet on sale for this date) · 24,000", { ...ams, price: 24000 }))
      .toEqual({ title: "Eurostar ER9310", note: "Fare estimated, not yet on sale for this date." });
    expect(splitOptionName("Air France AF1341 AMS→CDG nonstop 10:50 · 33,989", { ...ams, fromCode: "AMS", toCode: "CDG", depart: "2026-06-11T10:50", price: 33989 })).toEqual({ title: "Air France AF1341", note: "" });
    expect(splitOptionName("Air France AF1341 AMS→CDG nonstop 10:50 · 33,989", { ...ams, depart: "2026-06-11T10:50", price: 33989 })).toEqual({ title: "Air France AF1341 AMS→CDG", note: "" });
    expect(splitOptionName("Eurostar (Thalys) ER9328/9428 Amsterdam Centraal→Paris Nord 13:10 · €95", { ...ams, depart: "2026-06-11T13:10", price: 95, currency: "EUR" })).toEqual({ title: "Eurostar ER9328/9428", note: "" });
    expect(splitOptionName("RegioJet 1041", ams)).toEqual({ title: "RegioJet 1041", note: "" });
    expect(splitOptionName("IndiGo 6E 6125")).toEqual({ title: "IndiGo 6E 6125", note: "" });
    expect(splitOptionName("FlixBus Amsterdam Sloterdijk → Paris Bercy 22:15 · 39", { ...ams, depart: "2026-06-11T22:15", price: 39 })).toEqual({ title: "FlixBus", note: "" });
    expect(splitOptionName("Night bus via Brussels 22:15 · €39", { depart: "2026-06-11T22:15", price: 39, currency: "EUR" })).toEqual({ title: "Night bus via Brussels", note: "" });
  });
  it("never drops information (reviewer's cases): connections, every aside, numbers that are dates or stops, words after the number", () => {
    expect(splitOptionName("KLM KL1223 + Air France AF1341 via CDG 06:00 · €210", { depart: "2026-06-11T06:00", price: 210, currency: "EUR" }))
      .toEqual({ title: "KLM KL1223 + Air France AF1341 via CDG", note: "" });
    expect(splitOptionName("Intercity IC 9235 + TGV 9876 Amsterdam→Paris 08:00", { ...ams, depart: "2026-06-11T08:00" }))
      .toEqual({ title: "Intercity IC 9235 + TGV 9876", note: "" });
    expect(splitOptionName("Eurostar ER9310 (estimated) · 24,000", { price: 24000 })).toEqual({ title: "Eurostar ER9310", note: "Estimated." });
    expect(splitOptionName("Air France 11 Jun AMS→CDG", { ...ams, fromCode: "AMS", toCode: "CDG", depart: "2026-06-11T10:50" })).toEqual({ title: "Air France", note: "" });
    expect(splitOptionName("Air France 12 Jun AMS→CDG", { ...ams, fromCode: "AMS", toCode: "CDG", depart: "2026-06-11T10:50" })).toEqual({ title: "Air France 12 Jun", note: "" });
    expect(splitOptionName("Flight 2 stops via Dubai · ₹33,000", { stops: 2, price: 33000, currency: "INR" })).toEqual({ title: "Flight via Dubai", note: "" });
    expect(splitOptionName("Flight 2 stops via Dubai · ₹33,000", { stops: 1, price: 33000, currency: "INR" })).toEqual({ title: "Flight 2 stops via Dubai", note: "" });
    expect(splitOptionName("Nightjet NJ 40421 sleeper (couchette 6-berth)")).toEqual({ title: "Nightjet NJ 40421 sleeper", note: "Couchette 6-berth." });
  });
  it("a piece that is not exactly what the card shows stays", () => {
    // Price and time differ from the card's: kept. Stations of other cities: kept.
    expect(splitOptionName("Air France AF1341 AMS→CDG 10:50 · 30,000", { ...ams, fromCode: "AMS", toCode: "CDG", depart: "2026-06-11T11:05", price: 33989 })).toEqual({ title: "Air France AF1341 10:50 · 30,000", note: "" });
    expect(splitOptionName("FlixBus Brussels Nord → Lille 22:15", { ...ams, depart: "2026-06-11T22:15" })).toEqual({ title: "FlixBus Brussels Nord → Lille", note: "" });
  });
  it("fix round 2 (N1): a code pair goes only when both codes came from the agent and match exactly", () => {
    expect(splitOptionName("Air India AI 101 PNQ→DEL 06:10", { from: "Mumbai", to: "Delhi", depart: "2026-06-11T06:10" })).toEqual({ title: "Air India AI 101 PNQ→DEL", note: "" });
    expect(splitOptionName("KLM KL1223 AMS→CDG", { from: "Amsterdam", to: "Nice", depart: "2026-06-11T06:10" })).toEqual({ title: "KLM KL1223 AMS→CDG", note: "" });
    expect(splitOptionName("Train ICE→TGV 06:10", { ...ams })).toEqual({ title: "Train ICE→TGV", note: "" });
    expect(splitOptionName("KLM KL1223 AMS→CDG", { fromCode: "AMS", toCode: "NCE" })).toEqual({ title: "KLM KL1223 AMS→CDG", note: "" });
    expect(splitOptionName("KLM KL1223 AMS→CDG", { fromCode: "AMS", toCode: "CDG" })).toEqual({ title: "KLM KL1223", note: "" });
  });
  it("falls back to the raw title when nothing would be left", () => {
    expect(splitOptionName("Amsterdam→Paris 06:10", ams)).toEqual({ title: "Amsterdam→Paris 06:10", note: "" });
    expect(splitOptionName(null)).toEqual({ title: "Option", note: "" });
    expect(splitOptionName("  ")).toEqual({ title: "Option", note: "" });
  });
  it("the option card keeps its note (task 18: no nights line; no currency anywhere, the person's ₹)", () => {
    const opt: VO = { id: "e", kind: "train", name: "Eurostar (Thalys) ER9310 Amsterdam Centraal→Paris Nord 06:10 (fare estimated, not yet on sale for this date) · 24,000",
      offers: [{ site: "eurostar", price_total: 24000 }], trip: { depart_at: "2026-06-11T06:10", arrive_at: "2026-06-11T09:35", duration_min: 205, stops: 0 }, for_dates: "2026-06-11", stale: false, chips: ["Paris keeps 2 nights"], chip_kinds: ["nights"] };
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Amsterdam" }), r({ id: "l", type: "leg", status: "options" }), r({ id: "p", type: "stop", place: "Paris", nights: 2, status: "later" })];
    const c = timelineItems(rows, { p: { from: "2026-06-11", to: "2026-06-13", nights: 2 } }, { l: [opt] }).find((i) => i.id === "l")!.options![0];
    expect(c).toMatchObject({ title: "06:10 → 09:35", price: "₹24,000", subtitle: "Eurostar ER9310", description: "Fare estimated, not yet on sale for this date.",
      leg: { operator: "Eurostar", number: "ER9310", duration: "3h 25m", via: "Direct" } });
  });
  it("stops read as 1 stop / 2 stops", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "A" }), r({ id: "l", type: "leg", status: "options" }), r({ id: "p", type: "stop", place: "P", nights: 1, status: "later" })];
    const mk = (stops: number): VO => ({ id: `x${stops}`, kind: "flight", name: "KL 1", offers: [], trip: { depart_at: "2026-06-11T06:10", arrive_at: "2026-06-11T09:10", stops }, for_dates: null, stale: false });
    const cs = timelineItems(rows, {}, { l: [mk(1), mk(2)] }).find((i) => i.id === "l")!.options!;
    expect(cs.map((c) => c.leg!.via)).toEqual(["1 stop", "2 stops"]);
  });
});

describe("options grouped by way of travel (task 16 fix 3)", () => {
  const card = (id: string, mode?: OptionCard["mode"]): OptionCard => ({ id, title: id, subtitle: "", description: "", clash: false, action: "Choose", ...(mode && { mode }) });
  it("one group per mode present, in the order the options came (best first), each with its count", () => {
    const g = modeGroups([card("t1", "train"), card("f1", "fly"), card("t2", "train"), card("b1", "bus"), card("t3", "train"), card("f2", "fly"), card("t4", "train")]);
    expect(g.map((x) => [x.mode, x.label, x.items.map((i) => i.id)])).toEqual([
      ["train", "Trains 4", ["t1", "t2", "t3", "t4"]], ["fly", "Flights 2", ["f1", "f2"]], ["bus", "Buses 1", ["b1"]],
    ]);
  });
  it("one mode is one group (the page shows no tabs); an option with no mode is Other", () => {
    expect(modeGroups([card("t1", "train"), card("t2", "train")])).toHaveLength(1);
    expect(modeGroups([card("x")]).map((x) => x.label)).toEqual(["Other 1"]);
    expect(modeGroups([])).toEqual([]);
  });
});

describe("the Route header names the trip, not its first stop (task 16 fix 6)", () => {
  const four = ["Budapest", "Prague", "Amsterdam", "Paris"].map((p, i) => r({ id: `s${i}`, type: "stop", place: p }));
  it("a destination that is only one of several stops gives way to the stops joined", () => {
    expect(tripTitle(four, "Budapest")).toBe("Budapest & 3 more trip");
    expect(tripTitle(four, " paris ")).toBe("Budapest & 3 more trip");
  });
  it("a trip name of its own is kept; one stop is its own name", () => {
    expect(tripTitle(four, "Europe summer")).toBe("Europe summer trip");
    expect(tripTitle([four[0]], "Budapest")).toBe("Budapest trip");
    expect(tripTitle(four, null)).toBe("Budapest & 3 more trip");
  });
});

import { modeOfKind, FIND_KINDS } from "../src/pages/route-model";
import appJson from "../flock.app.json";
describe("ways of travel in one place (fix round 1, M5/M6)", () => {
  it("kind to mode", () => {
    expect(["flight", "train", "bus", "ferry", "stay", "x"].map(modeOfKind)).toEqual(["fly", "train", "bus", "ferry", undefined, undefined]);
  });
  it("the searching line names what find-options is told to search", () => {
    const find = (appJson as any).agentInterface.intents.find((i: any) => i.name === "find-options").instructions as string;
    const kinds = /kind: ([a-z|]+)/.exec(find)![1].split("|").sort();
    expect([...FIND_KINDS].sort()).toEqual(kinds);
  });
});

import { formatMoney, priceText, legLayout } from "../src/pages/route-model";
import { operatorOf } from "../server/route/operator";

describe("task 18: prices in the person's currency", () => {
  it("INR with the rupee sign and Indian grouping; others their own symbol or code", () => {
    expect(formatMoney(17099, "INR")).toBe("₹17,099");
    expect(formatMoney(117099, "INR")).toBe("₹1,17,099");
    expect(formatMoney(58, "EUR")).toBe("€58");
    expect(formatMoney(1200.4, "GBP")).toBe("£1,200");
    expect(formatMoney(900, "CZK")).toBe("900 CZK");
    expect(formatMoney(900, "czk")).toBe("900 CZK");
  });
  it("a price the agent wrote as text: a bare number is in the person's currency; one with its own sign or code stays as written", () => {
    expect(priceText("2400", "INR")).toBe("₹2,400");
    expect(priceText("2,400", "INR")).toBe("₹2,400");
    expect(priceText("€36", "INR")).toBe("€36");
    expect(priceText("₹2,650", "INR")).toBe("₹2,650");
    expect(priceText("Free", "INR")).toBe("Free");
  });
  it("a leg's chosen price on its card is in its currency (\"13h 55m · ₹76,834\"); an option in euros keeps its €", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Bangalore" }), r({ id: "l", type: "leg", status: "book", chosen_id: "f", mode: "fly", depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35" }), r({ id: "s", type: "stop", place: "Budapest", nights: 3 })];
    const f: VO = { id: "f", kind: "flight", name: "Lufthansa via Munich", offers: [{ site: "lufthansa.com", price_total: 76834, currency: "INR" }], trip: { depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35", duration_min: 835, stops: 1 }, for_dates: null, stale: false };
    expect(timelineItems(rows, {}, { l: [f] }, 2, "INR").find((i) => i.id === "l")!.card.description).toBe("13h 55m · ₹76,834");
    const eur = { ...f, offers: [{ site: "lufthansa.com", price_total: 768, currency: "EUR" }] };
    expect(timelineItems(rows, {}, { l: [eur] }, 2, "INR").find((i) => i.id === "l")!.card.description).toBe("13h 55m · €768");
  });
  it("a stay option's price is at the right, in its currency", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "A" }), r({ id: "s", type: "stop", place: "Paris", nights: 2, status: "options" }), r({ id: "z", type: "end", place: "A" })];
    const h: VO = { id: "h", kind: "stay", name: "Hotel Lutetia", offers: [{ site: "booking.com", price_total: 117099, currency: "INR" }], trip: null, for_dates: null, stale: false };
    expect(timelineItems(rows, {}, { s: [h] }).find((i) => i.id === "s")!.options![0]).toMatchObject({ title: "Hotel Lutetia", price: "₹1,17,099" });
  });
});

describe("task 18: a leg option reads like a flight list", () => {
  const trip = (o: Partial<NonNullable<VO["trip"]>> = {}) => ({ depart_at: "2026-06-11T22:55", arrive_at: "2026-06-12T01:45", duration_min: 170, stops: 0, from: "DEL", to: "BLR", number: "QP 1812", carrier: "Akasa Air", ...o });
  const opt = (o: Partial<VO> = {}): VO => ({ id: "x", kind: "flight", name: "Akasa Air QP 1812", offers: [{ site: "akasaair.com", price_total: 9681 }], trip: trip(), for_dates: null, stale: false, ...o });
  it("operator and number at the left, departure over its code, duration over the stops, arrival (+1 next day) over its code", () => {
    expect(legLayout(opt())).toEqual({ operator: "Akasa Air", number: "QP 1812", depart: { time: "22:55", code: "DEL" }, arrive: { time: "01:45", code: "BLR", plusDays: 1 }, duration: "2h 50m", via: "Direct" });
  });
  it("stops say where when the agent's name says it: \"1 stop via Belgrade\"; the rest of the name is kept for the description", () => {
    const l = legLayout(opt({ name: "Air Serbia JU 211 via Belgrade", trip: trip({ stops: 1, carrier: "Air Serbia", number: "JU 211" }) }));
    expect(l.via).toBe("1 stop via Belgrade");
  });
  it("the card: title = the times, no nights line, real notes and the name's extra words kept, the logo as its image", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Delhi" }), r({ id: "l", type: "leg", status: "options" }), r({ id: "b", type: "stop", place: "Bangalore", nights: 2 })];
    const o = opt({ name: "KLM KL1223 + Air France AF1341 (fare estimated)", logo: "https://pics.avs.io/200/200/KL.png",
      trip: trip({ carrier: "KLM", number: "KL1223", stops: 1 }), chips: ["Bangalore keeps 2 nights", "Clashes with dinner at 20:00"], chip_kinds: ["nights", "clash"] });
    const c = timelineItems(rows, {}, { l: [o] }).find((i) => i.id === "l")!.options![0];
    expect(c.title).toBe("22:55 → 01:45");
    expect(c.description).toBe("+ Air France AF1341. Fare estimated. Clashes with dinner at 20:00.");
    expect(c.description).not.toMatch(/keeps \d+ nights?/);
    expect(c.image).toBe(`./api/photo?u=${encodeURIComponent("https://pics.avs.io/200/200/KL.png")}`);
    expect(c.clash).toBe(true);
  });
  it("with no carrier or codes from the agent: read off the name; codes blank", () => {
    expect(legLayout(opt({ name: "Eurostar (Thalys) ER9310 Amsterdam Centraal→Paris Nord 06:10", kind: "train", trip: { depart_at: "2026-06-11T06:10", arrive_at: "2026-06-11T09:35", duration_min: 205, stops: 0 } })))
      .toMatchObject({ operator: "Eurostar", number: "ER9310", depart: { time: "06:10", code: "" }, arrive: { time: "09:35", code: "", plusDays: 0 } });
  });
  it("operatorOf: the agent's carrier and number first, else read off the name", () => {
    expect(operatorOf("KLM KL 1409", null)).toEqual({ operator: "KLM", number: "KL 1409", sure: true });
    expect(operatorOf("RegioJet 1041", null)).toEqual({ operator: "RegioJet", number: "1041", sure: true });
    expect(operatorOf("Night bus", null)).toEqual({ operator: "", number: "", sure: false });
    expect(operatorOf("x", { carrier: "Air India", number: "AI 101" })).toEqual({ operator: "Air India", number: "AI 101", sure: true });
    // Fix round 1 (M1): a time or a date is never a service number.
    expect(operatorOf("Night bus 22:15", null)).toEqual({ operator: "", number: "", sure: false });
    expect(operatorOf("Night bus via Brussels 22:15", null)).toEqual({ operator: "", number: "", sure: false });
    expect(operatorOf("FlixBus 11/06 N712", null)).toEqual({ operator: "FlixBus", number: "N712", sure: true });
  });
});

describe("task 18: \"later\" no longer reads as blocked", () => {
  const rows: ViewRow[] = [
    r({ id: "a", type: "start", place: "Home" }),
    r({ id: "l1", type: "leg", status: "todo" }), r({ id: "s1", type: "stop", place: "Budapest", nights: 3, status: "todo" }),
    r({ id: "l2", type: "leg", status: "options" }), r({ id: "s2", type: "stop", place: "Prague", nights: 3, status: "todo" }),
    r({ id: "z", type: "end", place: "Home" }),
  ];
  const items = timelineItems(rows, {}, {});
  const card = (id: string) => items.find((i) => i.id === id)!.card;
  it("the next decision is amber \"to choose\"; every other open row \"to choose\" / \"stay to choose\" in grey", () => {
    expect(card("l1")).toMatchObject({ status: "to choose" });
    expect(card("l1").tone).toBeUndefined();
    expect(card("l2")).toMatchObject({ status: "to choose", tone: "muted" });
    expect(card("s1")).toMatchObject({ status: "stay to choose", tone: "muted" });
    expect(card("s2")).toMatchObject({ status: "stay to choose", tone: "muted" });
    expect(items.map((i) => i.card.status)).not.toContain("later");
  });
  it("the page opens on the amber one only", () => {
    expect(firstOpenId(items)).toBe("l1");
  });
  it("a stay alone open is the next decision", () => {
    const only = timelineItems([rows[0], r({ id: "l1", type: "leg", status: "done", mode: "fly", depart_at: "2026-06-02T02:10", arrive_at: "2026-06-02T12:35" }), rows[2], rows[5]], {}, {});
    expect(only.find((i) => i.id === "s1")!.card).toMatchObject({ status: "stay to choose" });
    expect(only.find((i) => i.id === "s1")!.card.tone).toBeUndefined();
    expect(firstOpenId(only)).toBe("s1");
  });
});

import { personCurrency } from "../src/pages/route-model";
describe("task 18: the person's currency setting", () => {
  it("INR unless a three-letter code is set", () => {
    expect(personCurrency(undefined)).toBe("INR");
    expect(personCurrency({ currency: "" })).toBe("INR");
    expect(personCurrency({ currency: "eur" })).toBe("EUR");
    expect(personCurrency({ currency: "rupees" })).toBe("INR");
  });
});

describe("task 18 fix round 1 (I1): the currency an option's own name shows", () => {
  const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Amsterdam" }), r({ id: "l", type: "leg", status: "options" }), r({ id: "p", type: "stop", place: "Paris", nights: 2 })];
  const card = (o: Partial<VO>) => timelineItems(rows, {}, { l: [{ id: "e", kind: "train", name: null, offers: [], trip: { depart_at: "2026-06-11T13:10", arrive_at: "2026-06-11T16:35", duration_min: 205, stops: 0 }, for_dates: null, stale: false, ...o } as VO] }, 2, "INR").find((i) => i.id === "l")!.options![0];
  it("the reviewer's Eurostar: no offer currency, the name ends \"· €95\": shows €95, the matching piece goes from the name", () => {
    const c = card({ name: "Eurostar ER9328 Amsterdam Centraal→Paris Nord 13:10 · €95", offers: [{ site: "eurostar", price_total: 95 }] });
    expect(c.price).toBe("€95");
    expect(c.description).toBe("");
  });
  it("\"95 EUR\" and \"₹24,000\" are read the same way", () => {
    expect(card({ name: "Eurostar ER9328 · 95 EUR", offers: [{ site: "eurostar", price_total: 95 }] }).price).toBe("€95");
    expect(card({ name: "Vande Bharat 22439 · ₹24,000", offers: [{ site: "irctc", price_total: 24000 }] }).price).toBe("₹24,000");
  });
  it("a name's price in another currency than the one shown stays in the description", () => {
    const c = card({ name: "Eurostar ER9328 · €95", offers: [{ site: "eurostar", price_total: 95, currency: "INR" }] });
    expect(c.price).toBe("₹95");
    expect(c.description).toContain("€95");
  });
  it("ruling: an old option with no currency anywhere shows the person's currency; a currency word anywhere in its text wins", () => {
    expect(card({ name: "Eurostar ER9328", offers: [{ site: "eurostar", price_total: 17099 }] }).price).toBe("₹17,099");
    expect(card({ name: "Eurostar ER9328, fare in euros", offers: [{ site: "eurostar", price_total: 95 }] }).price).toBe("€95");
    // Task 21 (N1): a currency inside a bracketed note is not the fare's.
    expect(card({ name: "Eurostar ER9328 (fare in euros)", offers: [{ site: "eurostar", price_total: 95 }] }).price).toBe("₹95");
    expect(card({ name: "KLM KL1401 AMS→CDG", offers: [{ site: "klm", price_total: 17099 }] }).price).toBe("₹17,099");
  });
  it("a bare number in the name goes when the shown price is in the person's currency (the agent prices in it)", () => {
    const c = card({ name: "Eurostar ER9328 · 24,000", offers: [{ site: "eurostar", price_total: 24000, currency: "INR" }] });
    expect(c.price).toBe("₹24,000");
    expect(c.description).toBe("");
  });
});

describe("task 18 fix round 1 (M3): a thing to do's ticket text", () => {
  it("only a bare number gets the person's currency; a number with any currency word stays as written", () => {
    expect(priceText("500", "INR")).toBe("₹500");
    expect(priceText("36 euros", "INR")).toBe("36 euros");
    expect(priceText("EUR 36", "INR")).toBe("EUR 36");
    expect(priceText("Rs 500", "INR")).toBe("Rs 500");
    expect(priceText("36 EUR", "INR")).toBe("36 EUR");
  });
});

describe("task 19: a stay's seller card", () => {
  it("is the stay's name with its seller and price apart, not \"booking.com · €420\"", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "A" }), r({ id: "s", type: "stop", place: "Paris", nights: 2, status: "book", chosen_id: "h" }), r({ id: "z", type: "end", place: "A" })];
    const h: VO = { id: "h", kind: "stay", name: "Hotel Lutetia", area: "Saint-Germain", offers: [{ site: "booking.com", price_total: 420, currency: "EUR" }], trip: null, for_dates: null, stale: false };
    expect(timelineItems(rows, {}, { s: [h] }).find((i) => i.id === "s")!.options![0]).toMatchObject({ title: "Hotel Lutetia", subtitle: "booking.com", price: "€420", seller: "booking.com", action: "Book" });
  });
});

describe("task 19: a chosen leg's card names the option short", () => {
  it("\"KLM KL1401 · 06:55 → 08:10\", not the agent's whole line", () => {
    const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Amsterdam" }), r({ id: "l", type: "leg", status: "book", chosen_id: "k", mode: "fly", depart_at: "2026-06-11T06:55", arrive_at: "2026-06-11T08:10" }), r({ id: "p", type: "stop", place: "Paris", nights: 2 })];
    const k: VO = { id: "k", kind: "flight", name: "KLM KL1401 AMS→CDG 06:55", offers: [{ site: "klm.com", price_total: 26251, currency: "INR" }], trip: { depart_at: "2026-06-11T06:55", arrive_at: "2026-06-11T08:10", number: "KL1401", carrier: "KLM" }, for_dates: null, stale: false };
    expect(timelineItems(rows, {}, { l: [k] }).find((i) => i.id === "l")!.card.subtitle).toBe("KLM KL1401 · 06:55 → 08:10");
  });
});

import { operatorShort } from "../src/pages/route-model";
describe("task 21 (review N1): only real currencies are read off a name", () => {
  const rows: ViewRow[] = [r({ id: "a", type: "start", place: "Amsterdam" }), r({ id: "l", type: "leg", status: "options" }), r({ id: "p", type: "stop", place: "Paris", nights: 2 })];
  const price = (name: string, total = 17099) => timelineItems(rows, {}, { l: [{ id: "x", kind: "flight", name, offers: [{ site: "s", price_total: total }], trip: null, for_dates: null, stale: false } as VO] }, 2, "INR").find((i) => i.id === "l")!.options![0].price;
  it("the reviewer's four: an operator or station code, or a $ inside a note, is not the price's currency", () => {
    expect(price("AMS → CDG · KLM 1401")).toBe("₹17,099");
    expect(price("Eurostar · ICE 123")).toBe("₹17,099");
    expect(price("Flixbus 22:15 · 39 AMS")).toBe("₹17,099");
    expect(price("Lufthansa via Munich (bag $30)")).toBe("₹17,099");
  });
  it("a trailing price counts only when it is the shown amount; a real code or sign outside a note still counts", () => {
    expect(price("Eurostar ER9328 · €95", 95)).toBe("€95");
    expect(price("Eurostar ER9328 · €95", 17099)).toBe("₹17,099");
    expect(price("Eurostar ER9328 · 95 EUR", 95)).toBe("€95");
    expect(price("Eurostar fare in CHF", 95)).toBe("CHF95".replace("CHF95", "95 CHF"));
  });
});

describe("task 21: a long operator name never breaks inside a word", () => {
  it("several operators show the first and how many more; one shows whole", () => {
    expect(operatorShort("MÁV/ČD/ÖBB")).toEqual({ text: "MÁV +2", full: "MÁV/ČD/ÖBB" });
    expect(operatorShort("KLM + Air France")).toEqual({ text: "KLM +1", full: "KLM + Air France" });
    expect(operatorShort("RegioJet")).toEqual({ text: "RegioJet", full: "RegioJet" });
    expect(operatorShort("Deutsche Bahn")).toEqual({ text: "Deutsche Bahn", full: "Deutsche Bahn" });
  });
});

describe("task 24 fix round 1 (M4): the page's own fallback reads like the server's", () => {
  it("with the trip's first day it says the month", () => {
    const four = ["Budapest", "Prague", "Amsterdam", "Paris"].map((p, i) => r({ id: `s${i}`, type: "stop", place: p }));
    expect(tripTitle(four, null, null, "2026-06-02")).toBe("Budapest & 3 more in June");
    expect(tripTitle([four[0]], null, null, "2026-12-26")).toBe("Budapest in December");
  });
});

describe("a train option's card (owner, live 35895)", () => {
  const rowsT: ViewRow[] = [
    r({ id: "a", type: "start", place: "Bengaluru" }), r({ id: "l", type: "leg", status: "options" }),
    r({ id: "s", type: "stop", place: "Varkala", nights: 4, status: "todo" }), r({ id: "l2", type: "leg", status: "todo" }), r({ id: "z", type: "end", place: "Bengaluru" }),
  ];
  const train = (over: Record<string, unknown> = {}) => ({ id: "c1", kind: "train", name: "Kanyakumari Express (16526)", offers: [{ site: "irctc", price_total: 4000 }], for_dates: null, stale: false,
    trip: { number: "16526", carrier: "Indian Railways", from: "SBC", to: "Varkala (VAK)", depart_at: "2026-12-25T20:10", arrive_at: "2026-12-26T10:37", stops: 33, duration_min: 867 },
    availability_line: "SL: WL 74 · 3A: WL 58 · 2A: WL 41 · checked just now",
    seats: [{ class: "3A", label: "3A · WL 58", tone: "wl", fare: "₹4,485" }, { class: "2A", label: "2A · WL 41", tone: "wl", fare: "₹6,400" }, { class: "SL", label: "SL · WL 74", tone: "wl", fare: "₹1,695" },
      { class: "1A", label: "1A · Avl 2", tone: "ok" }, { class: "CC", label: "CC · Regret", tone: "closed" }],
    seats_tag: "Waitlisted", seats_age: "checked just now", ...over }) as any;
  const card = async (o: any) => {
    const { timelineItems: items } = await import("../src/pages/route-model");
    return (items(rowsT, { s: { from: "2026-12-26", to: "2026-12-29", nights: 3 } }, { l: [o] } as any).find((x: any) => x.id === "l") as any).options[0];
  };
  it("its name and number, not the railway: \"Kanyakumari Express\", \"16526 · SBC → VAK\"; overnight, never 33 stops", async () => {
    const c = await card(train());
    expect(c.leg.operator).toBe("Kanyakumari Express");
    expect(c.leg.number).toBe("16526 · SBC → VAK");
    expect(c.leg.via).toBe("Overnight");
    expect(c.description).toBe("");
  });
  it("one chip per class, at most three, the rest as +2 more, with the check's age", async () => {
    const c = await card(train());
    expect(c.seats).toEqual([{ class: "3A", label: "3A · WL 58", tone: "wl", fare: "₹4,485" }, { class: "2A", label: "2A · WL 41", tone: "wl", fare: "₹6,400" }, { class: "SL", label: "SL · WL 74", tone: "wl", fare: "₹1,695" }]);
    expect(c.seatsMore).toBe(2);
    expect(c.seatsAge).toBe("checked just now");
  });
  it("no seats in the family's classes: the Waitlisted tag, and Choose reads Choose (waitlist); with seats, plain Choose", async () => {
    const c = await card(train());
    expect(c.tag).toBe("Waitlisted");
    expect(c.action).toBe("Choose (waitlist)");
    const d = await card(train({ seats: [{ class: "3A", label: "3A · Avl 42", tone: "ok" }], seats_tag: undefined }));
    expect(d.tag).toBeUndefined();
    expect(d.action).toBe("Choose");
  });
  it("a day train shows no halts count; a name with its number in front reads without it", async () => {
    const c = await card(train({ name: "16127 Ms Guruvayur Exp", trip: { number: "16127", carrier: "Indian Railways", from: "Varkala (VAK)", to: "Alleppey (ALLP)", depart_at: "2026-12-28T08:07", arrive_at: "2026-12-28T09:57", stops: 0, duration_min: 110 } }));
    expect(c.leg.operator).toBe("Ms Guruvayur Exp");
    expect(c.leg.number).toBe("16127 · VAK → ALLP");
    expect(c.leg.via).toBe("");
  });
});

describe("a leg by road (0.10.3: two stops one airport serves, live Bali run)", () => {
  const row = (o: Partial<ViewRow>): ViewRow => ({ id: "x", seq: 0, type: "leg", place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o } as ViewRow);
  const rows = [row({ id: "a", type: "start", place: "Bengaluru" }), row({ id: "l1" }), row({ id: "u", type: "stop", place: "Ubud", nights: 3 }),
    row({ id: "l2", mode: "drive" }), row({ id: "s", type: "stop", place: "Seminyak", nights: 4 })];
  it("reads as by road with nothing to choose, and is never the next thing to do", () => {
    const leg = timelineItems(rows, {}).find((i) => i.id === "l2")!;
    expect(leg.card).toMatchObject({ title: "Ubud to Seminyak", subtitle: "By road: nothing to book", status: "by road", tone: "muted" });
    expect(firstOpen(rows.filter((r) => r.id !== "l1"))).toBe("u");
  });
});
