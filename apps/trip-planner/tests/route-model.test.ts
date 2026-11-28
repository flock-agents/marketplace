import { describe, it, expect } from "bun:test";
import { routeItems, statusWord, firstOpen, nightsBar, sellerPicks, type ViewRow } from "../src/pages/route-model";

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

describe("statusWord", () => {
  it("maps each status to the words fixed by the owner", () => {
    expect(statusWord(r({ id: "l", type: "leg", status: "todo" }))).toEqual({ status: "todo", text: "to choose" });
    expect(statusWord(r({ id: "s", type: "stop", status: "todo" }))).toEqual({ status: "todo", text: "stay to choose" });
    expect(statusWord(r({ id: "l", type: "leg", status: "searching" })).status).toBe("todo");
    expect(statusWord(r({ id: "l", type: "leg", status: "options" })).status).toBe("todo");
    expect(statusWord(r({ id: "l", type: "leg", status: "book" }))).toEqual({ status: "book", text: "to book" });
    expect(statusWord(r({ id: "l", type: "leg", status: "booking" }))).toEqual({ status: "book", text: "to book" });
    expect(statusWord(r({ id: "l", type: "leg", status: "done" })).status).toBe("done");
    expect(statusWord(r({ id: "s", type: "stop", status: "later" }))).toEqual({ status: "later", text: "stay after the leg" });
    expect(statusWord(r({ id: "l", type: "leg", status: "clash" }))).toEqual({ status: "todo", text: "clash" });
    expect(statusWord(r({ id: "l", type: "leg", status: "no_answer" }))).toEqual({ status: "todo", text: "no answer yet" });
  });
});

describe("firstOpen", () => {
  it("is the first leg still to choose", () => expect(firstOpen(rows)).toBe("l2"));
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
  it("a chosen leg shows how it travels and its times (local, so no duration); an open one its two places", () => {
    expect(items[1]).toMatchObject({ mode: "fly", title: "Fly · 03:55 → 15:20", status: "done" });
    expect(items[3]).toMatchObject({ title: "Budapest → Prague", status: "todo", statusText: "to choose" });
  });
  it("a stop shows its nights and dates", () => {
    expect(items[2]).toMatchObject({ n: 1, title: "Budapest", caption: "3 nights · 28 – 31 Oct", status: "done" });
    expect(items[4]).toMatchObject({ n: 2, status: "later", statusText: "stay after the leg" });
  });
});

describe("nightsBar", () => {
  it("one segment per stop, drafted while a leg beside it is unchosen", () => {
    expect(nightsBar(rows, stops)).toEqual([{ id: "s1", city: "Budapest", n: 3, draft: true }, { id: "s2", city: "Prague", n: 3, draft: true }]);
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
  it("a stay: booked nights against the trip's nights now", () => {
    expect(clashLine(r({ id: "s1", type: "stop", nights: 4 }), stops)).toBe("Booked for 4 nights, the trip now has 3.");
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
