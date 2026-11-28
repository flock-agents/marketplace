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
    expect(statusWord(r({ id: "l", type: "leg", status: "todo" }), "x")).toEqual({ status: "later", text: "later" });
    expect(statusWord(r({ id: "l", type: "leg", status: "options" }))).toEqual({ status: "later", text: "later" });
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
    expect(its[3]).toMatchObject({ title: "Budapest → Prague · 31 Oct", status: "later", statusText: "later" });
    expect(its[5]).toMatchObject({ status: "later", statusText: "later" });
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
    expect(sellerPicks(o)).toEqual([{ seller: "ryanair", price: "₹11,600" }, { seller: "kiwi", price: "₹12,400" }]);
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
