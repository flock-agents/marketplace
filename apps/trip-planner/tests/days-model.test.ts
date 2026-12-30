import { describe, it, expect } from "bun:test";
import { daysItems, cityTabs, slotWindow, bookAside, clashOf, type ApiLine , ideaActions, stopDays, choiceLabel } from "../src/pages/days-model";
import type { ViewRow } from "../src/pages/route-model";

const r = (o: Partial<ViewRow> & { id: string; type: ViewRow["type"] }): ViewRow => ({
  seq: 0, place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o,
});

describe("daysItems", () => {
  const lines: ApiLine[] = [
    { type: "day", id: "s1:day:0", title: "Wed, 28 Oct", caption: "arrive" },
    { type: "point", id: "s1:arrive:1", time: "15:20", text: "Arrive in Budapest", icon: "arrive" },
    { type: "move", id: "s1:move:2", text: "Walk · 12 min" },
    { type: "activity", id: "a1", time: "10:00", end: "12:00", title: "Parliament tour", kind: "Sight", state: "set", booked: "2 tickets · €45" },
    { type: "activity", id: "a2", time: "14:00", end: "15:30", title: "Baths", state: "suggested" },
    { type: "slot", id: "s1:slot:3", time: "16:00", text: "Free until 19:00" },
  ];
  it("keeps the day headings, in order, with their captions", () => {
    const items = daysItems(lines);
    expect(items.map((i) => i.type)).toEqual(["day", "point", "move", "activity", "activity", "slot"]);
    expect(items[0]).toMatchObject({ type: "day", title: "Wed, 28 Oct", caption: "arrive" });
  });
  it("shows a booked activity's tag as the server wrote it", () => {
    expect(daysItems(lines)[3]).toMatchObject({ id: "a1", state: "set", booked: "2 tickets · €45" });
  });
  it("draws a suggested activity as suggested, and an activity with no state as set", () => {
    const items = daysItems([...lines, { type: "activity", id: "a3", time: "17:00", title: "Cafe" } as ApiLine]);
    expect(items[4]).toMatchObject({ id: "a2", state: "suggested" });
    expect(items[6]).toMatchObject({ id: "a3", state: "set" });
  });
  it("drops an empty booked tag", () => {
    expect(daysItems([{ type: "activity", id: "a", time: "10:00", title: "x", booked: "  " }])[0]).not.toHaveProperty("booked");
  });
});

describe("cityTabs", () => {
  it("shows one tab per stop, in route order", () => {
    const rows = [r({ id: "a", type: "start" }), r({ id: "s1", type: "stop", place: "Budapest" }), r({ id: "l", type: "leg" }), r({ id: "s2", type: "stop", place: "Prague" }), r({ id: "z", type: "end" })];
    expect(cityTabs(rows)).toEqual([{ id: "s1", label: "Budapest" }, { id: "s2", label: "Prague" }]);
  });
  it("shows one city tab for a one-stop trip", () => {
    const rows = [r({ id: "a", type: "start" }), r({ id: "s1", type: "stop", place: "Varkala" }), r({ id: "z", type: "end" })];
    expect(cityTabs(rows)).toEqual([{ id: "s1", label: "Varkala" }]);
  });
  it("names a stop with no place", () => {
    expect(cityTabs([r({ id: "s1", type: "stop" })])).toEqual([{ id: "s1", label: "Stop 1" }]);
  });
});

describe("slotWindow", () => {
  const lines: ApiLine[] = [
    { type: "day", id: "d0", title: "Wed, 28 Oct", caption: "arrive" },
    { type: "slot", id: "x0", time: "16:00", text: "Free until 19:00" },
    { type: "day", id: "d1", title: "Thu, 29 Oct" },
    { type: "slot", id: "x1", time: "09:00", text: "Free day" },
    { type: "slot", id: "x2", time: "20:00", text: "Free evening" },
  ];
  it("gives the day (counted from the stop's first night) and the free window", () => {
    expect(slotWindow(lines, "x0", "2026-10-28")).toEqual({ day: "2026-10-28", start: "16:00", end: "19:00" });
    expect(slotWindow(lines, "x1", "2026-10-28")).toEqual({ day: "2026-10-29", start: "09:00", end: "22:00" });
    expect(slotWindow(lines, "x2", "2026-10-28")).toEqual({ day: "2026-10-29", start: "20:00", end: "22:00" });
  });
  it("is null for a line that is not a slot", () => {
    expect(slotWindow(lines, "d1", "2026-10-28")).toBeNull();
  });
});

describe("bookAside", () => {
  const act = (o: Record<string, unknown>) => ({ type: "activity", id: "a", time: "10:00", title: "Canal tour", ...o }) as ApiLine;
  const offers = [{ seller: "Klook", price: "€38" }];
  it("offers the Book card for an unbooked activity with sellers", () => {
    expect(bookAside(act({ state: "suggested", offers }))).toEqual({ state: "book", picks: offers });
  });
  it("shows no card without offers, for a booked activity, or for a line that is not an activity", () => {
    expect(bookAside(act({ state: "suggested" }))).toBeNull();
    expect(bookAside(act({ state: "suggested", offers: [] }))).toBeNull();
    expect(bookAside(act({ booked: "2 tickets · €45", offers }))).toBeNull();
    expect(bookAside({ type: "slot", id: "s", time: "10:00", text: "Free" })).toBeNull();
  });
  it("says booking in progress while the agent books, without a card", () => {
    expect(bookAside(act({ offers, booking: "booking" }))).toEqual({ state: "booking" });
  });
  it("offers to book again, with the sellers, when there was no answer", () => {
    expect(bookAside(act({ offers, booking: "no_answer" }))).toEqual({ state: "no_answer", picks: offers });
  });
});

describe("clashOf", () => {
  it("gives the say of a booked activity's clash, else null", () => {
    expect(clashOf({ type: "activity", id: "a", time: "10:00", title: "x", booked: "2 tickets", clash: true, clash_say: "x is booked Tue 3 Nov 10:00" } as ApiLine)).toBe("x is booked Tue 3 Nov 10:00");
    expect(clashOf({ type: "activity", id: "a", time: "10:00", title: "x" } as ApiLine)).toBeNull();
    expect(clashOf({ type: "activity", id: "a", time: "10:00", title: "x", clash: true } as ApiLine)).toBe("This no longer fits the rest of the trip.");
  });
});

import { activityActions } from "../src/pages/days-model";

describe("a suggestion's buttons (finding 11)", () => {
  it("a suggested activity can be kept, swapped or removed", () => {
    expect(activityActions({ type: "activity", id: "a", time: "10:00", title: "Castle", state: "suggested" })).toEqual(["keep", "swap", "remove"]);
  });
  it("a kept or booked one has none of them", () => {
    expect(activityActions({ type: "activity", id: "a", time: "10:00", title: "Castle", state: "set" })).toEqual([]);
    expect(activityActions({ type: "slot", id: "s", time: "10:00", text: "Free day" })).toEqual([]);
  });
});

describe("ideas not placed yet", () => {
  it("a suggestion offers Add to a day, Keep, Remove and Ideas (no Swap); a kept one Add to a day and Remove", () => {
    expect(ideaActions({ id: "a", name: "Kappil Beach", state: "suggested" })).toEqual(["add", "keep", "remove", "ideas"]);
    expect(ideaActions({ id: "a", name: "Kappil Beach", state: "kept" })).toEqual(["add", "remove"]);
  });
  it("the days to pick from are the stop's days, labelled like the timeline", () => {
    expect(stopDays("2026-12-26", "2026-12-28")).toEqual([
      { day: "2026-12-26", label: "Sat 26 Dec" }, { day: "2026-12-27", label: "Sun 27 Dec" }, { day: "2026-12-28", label: "Mon 28 Dec" },
    ]);
  });
  it("a taken slot's choices read as day and time, naming what one would replace", () => {
    const lines = [{ type: "activity" as const, id: "x1", time: "10:00", title: "Sunset Point" }];
    expect(choiceLabel({ day: "2026-12-27", start: "10:00", end: "11:30" }, "2026-12-26", lines)).toBe("Sun 27 Dec · 10:00–11:30");
    expect(choiceLabel({ start: "10:00", end: "11:30", replaces: "x1" }, "2026-12-26", lines)).toBe("Sat 26 Dec · 10:00–11:30, instead of Sunset Point");
  });
});

describe("slotWindow with the server's until", () => {
  it("uses the slot's own until when it has one", () => {
    const lines: ApiLine[] = [
      { type: "day", id: "d0", title: "Wed 4 Nov" },
      { type: "slot", id: "x", time: "16:00", text: "Free afternoon", until: "18:00" } as ApiLine,
    ];
    expect(slotWindow(lines, "x", "2026-11-04")).toEqual({ day: "2026-11-04", start: "16:00", end: "18:00" });
  });
});

import { cityTitleCard, dayCards, dayGroups } from "../src/pages/days-model";

describe("Places & days cards (the approved look)", () => {
  const act = (o: Record<string, unknown>) => ({ type: "activity", id: "a", time: "09:00", end: "10:00", title: "Fisherman's Bastion", ...o }) as ApiLine;
  it('a booked activity shows "2 tickets · €24" where the status sits', () => {
    const [c] = dayCards([act({ state: "set", booked: "2 tickets · €24", caption: "Seven towers over the Danube.", image: "https://img.example/b.jpg" })]);
    expect(c).toMatchObject({ kind: "activity", time: "09:00 → 10:00", title: "Fisherman's Bastion", subtitle: "09:00 → 10:00", description: "Seven towers over the Danube.", booked: "2 tickets · €24", actions: [] });
    expect(c.image).toBe(`./api/photo?u=${encodeURIComponent("https://img.example/b.jpg")}`);
  });
  it("a suggestion is dashed with Keep, Remove, Ideas", () => {
    const [c] = dayCards([act({ id: "b2", time: "10:05", end: "11:35", title: "Buda Castle", state: "suggested" })]);
    expect(c).toMatchObject({ kind: "suggestion", time: "10:05 → 11:35", title: "Buda Castle", actions: ["Keep", "Remove", "Ideas"] });
    expect(c.booked).toBeUndefined();
  });
  it('free time reads "Free afternoon" with "11:55 → 17:00" and Add something, Ideas', () => {
    const [c] = dayCards([{ type: "slot", id: "f2", time: "11:55", text: "Free afternoon", until: "17:00" }]);
    expect(c).toMatchObject({ kind: "free", time: "11:55 → 17:00", title: "Free afternoon", subtitle: "11:55 → 17:00", actions: ["Add something", "Ideas"] });
    expect(c.image).toBeUndefined();
  });
  it('travel between cards stays a plain line (kind "travel")', () => {
    const cards = dayCards([act({ state: "set" }), { type: "move", id: "m", text: "Walk · 5 min" }, { type: "point", id: "p", time: "12:35", text: "Arrive in Budapest" }]);
    expect(cards[1]).toEqual({ kind: "travel", id: "m", time: "", title: "Walk · 5 min", actions: [] });
    expect(cards[2]).toEqual({ kind: "travel", id: "p", time: "12:35", title: "Arrive in Budapest", actions: [] });
  });
  it('city title card subtitle "3 nights · 2 – 5 June"', () => {
    expect(cityTitleCard({ place: "Budapest", from: "2026-06-02", to: "2026-06-05", photo: "https://img.example/bud.jpg" })).toEqual({
      image: `./api/photo?u=${encodeURIComponent("https://img.example/bud.jpg")}`, title: "Budapest", subtitle: "3 nights · 2 – 5 June", description: "" });
    expect(cityTitleCard({ place: "Paris", from: "2026-06-30", to: "2026-07-01" }).subtitle).toBe("1 night · 30 June – 1 July");
    expect(cityTitleCard({ place: null, from: "2026-06-02", to: "2026-06-05" })).toMatchObject({ image: null, title: "This stop" });
  });
  it("a slot with no until runs to the end of the day; the days split at their headings", () => {
    expect(dayCards([{ type: "slot", id: "x", time: "09:00", text: "Free day" }])[0].time).toBe("09:00 → 22:00");
    const g = dayGroups([{ type: "day", id: "d0", title: "Wed 2 Jun", caption: "arrive" }, { type: "point", id: "p", time: "12:35", text: "Arrive" }, { type: "day", id: "d1", title: "Thu 3 Jun" }, act({})]);
    expect(g.map((d) => [d.id, d.title, d.lines.map((l) => l.id)])).toEqual([["d0", "Wed 2 Jun", ["p"]], ["d1", "Thu 3 Jun", ["a"]]]);
  });
});

import { freeIcon } from "../src/pages/days-model";
describe("free time has its own look (task 16 fix 4)", () => {
  it("an icon by time of day: morning coffee, afternoon sun, evening moon", () => {
    expect(freeIcon("08:10")).toBe("coffee");
    expect(freeIcon("11:59")).toBe("coffee");
    expect(freeIcon("12:00")).toBe("sun");
    expect(freeIcon("13:25 → 22:00")).toBe("sun");
    expect(freeIcon("18:00")).toBe("moon");
    expect(freeIcon("")).toBe("sun");
  });
  it("a free card carries it", () => {
    const c = dayCards([{ type: "slot", id: "s", time: "19:30", text: "Free evening" }])[0];
    expect(c).toMatchObject({ kind: "free", icon: "moon" });
  });
});

describe("task 18: a thing to do's ticket price is in the person's currency", () => {
  it("a bare number gets the rupee sign; a price with its own sign stays", () => {
    const l = { type: "activity" as const, id: "a", time: "10:00", title: "Zoo", offers: [{ seller: "GetYourGuide", price: "2400" }, { seller: "Klook", price: "€36" }] };
    expect(bookAside(l, "INR")).toEqual({ state: "book", picks: [{ seller: "GetYourGuide", price: "₹2,400" }, { seller: "Klook", price: "€36" }] });
  });
});

import { dayOfLine, dropTarget, timeEditor } from "../src/pages/days-model";
describe("task 19: moving a card to another time", () => {
  const lines: ApiLine[] = [
    { type: "day", id: "d0", title: "Wed 28 Oct", caption: "arrive" },
    { type: "point", id: "p0", time: "14:20", text: "Arrive in Amsterdam", icon: "arrive" },
    { type: "slot", id: "s0", time: "15:20", text: "Free from 15:20" },
    { type: "day", id: "d1", title: "Thu 29 Oct" },
    { type: "activity", id: "nemo", time: "12:00", end: "14:00", title: "NEMO", state: "set" },
    { type: "move", id: "m1", text: "Walk · 12 min" },
    { type: "activity", id: "vp", time: "17:00", end: "18:00", title: "Vondelpark", state: "suggested" },
    { type: "slot", id: "s1", time: "18:00", text: "Free evening" },
    { type: "day", id: "d2", title: "Fri 30 Oct" },
    { type: "activity", id: "rijks", time: "10:00", end: "12:00", title: "Rijksmuseum", state: "set" },
  ];
  it("a line's day is the stop's first day plus the day headings before it", () => {
    expect(dayOfLine(lines, "nemo", "2026-10-28")).toBe("2026-10-29");
    expect(dayOfLine(lines, "rijks", "2026-10-28")).toBe("2026-10-30");
    expect(dayOfLine(lines, "nope", "2026-10-28")).toBeNull();
  });
  it("drop targets: onto a free time starts at its start; after or before a card names the card (task 21: the server times it)", () => {
    expect(dropTarget(lines, "2026-10-28", { onto: "s1" })).toEqual({ day: "2026-10-29", start: "18:00" });
    expect(dropTarget(lines, "2026-10-28", { onto: "s0" })).toEqual({ day: "2026-10-28", start: "15:20" });
    expect(dropTarget(lines, "2026-10-28", { after: "nemo" })).toEqual({ day: "2026-10-29", after: "nemo" });
    expect(dropTarget(lines, "2026-10-28", { before: "rijks" })).toEqual({ day: "2026-10-30", before: "rijks" });
    expect(dropTarget(lines, "2026-10-28", { onto: "nemo" })).toBeNull();
  });
  it("the editor opens on the card's own day and times, with the stop's days to pick from", () => {
    const e = timeEditor(lines, "vp", "2026-10-28", "2026-10-31")!;
    expect(e).toMatchObject({ day: "2026-10-29", start: "17:00", end: "18:00" });
    expect(e.days.map((d) => d.day)).toEqual(["2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31"]);
    expect(timeEditor(lines, "s1", "2026-10-28", "2026-10-31")).toBeNull();
  });
  it("a moved ticket's note shows on its card", () => {
    const c = dayCards([{ type: "activity", id: "t", time: "15:00", end: "16:00", title: "Parliament", state: "set", booked: "2 tickets", ticket_note: "Your ticket is for Thu 29 Oct 10:00." } as ApiLine])[0];
    expect(c).toMatchObject({ ticketNote: "Your ticket is for Thu 29 Oct 10:00." });
  });
});

import { moveByDrop, followEnd } from "../src/pages/days-model";
describe("task 21: a drop moves the card (drop → op → read again)", () => {
  const lines: ApiLine[] = [
    { type: "day", id: "d1", title: "Thu 29 Oct" },
    { type: "activity", id: "nemo", time: "12:00", end: "14:00", title: "NEMO", state: "set" },
    { type: "slot", id: "s1", time: "18:00", text: "Free evening" },
  ];
  const stub = (answer: "ok" | "refuse" | "warn") => {
    const calls: { path: string; body: unknown }[] = [];
    let reads = 0;
    const post = async (path: string, body: unknown) => {
      calls.push({ path, body });
      if (answer === "refuse") throw Object.assign(new Error("409"), { body: { ok: false, say: "Clashes with NEMO 12:00–14:00." } });
      return answer === "warn" ? { ok: true, warning: "Your ticket is for Thu 29 Oct 10:00." } : { ok: true };
    };
    return { calls, post, refetch: async () => { reads++; }, reads: () => reads };
  };
  it("onto a free time: posts its day and start, then reads the days again", async () => {
    const s = stub("ok");
    expect(await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { onto: "s1" }, post: s.post, refetch: s.refetch })).toEqual({ ok: true });
    expect(s.calls).toEqual([{ path: "activities/vp/at", body: { day: "2026-10-29", start: "18:00" } }]);
    expect(s.reads()).toBe(1);
  });
  it("after or before a card: the server works out the time from the card", async () => {
    const s = stub("ok");
    await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { after: "nemo" }, post: s.post, refetch: s.refetch });
    await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { before: "nemo" }, post: s.post, refetch: s.refetch });
    expect(s.calls.map((c) => c.body)).toEqual([{ day: "2026-10-29", after: "nemo" }, { day: "2026-10-29", before: "nemo" }]);
  });
  it("a refusal comes back with the sentence for the card, and nothing is read", async () => {
    const s = stub("refuse");
    expect(await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { onto: "s1" }, post: s.post, refetch: s.refetch })).toEqual({ ok: false, say: "Clashes with NEMO 12:00–14:00." });
    expect(s.reads()).toBe(0);
  });
  it("a ticket warning is passed on; a drop on itself or nowhere does nothing", async () => {
    const s = stub("warn");
    expect(await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { onto: "s1" }, post: s.post, refetch: s.refetch })).toEqual({ ok: true, warning: "Your ticket is for Thu 29 Oct 10:00." });
    expect(await moveByDrop({ lines, from: "2026-10-29", dragged: "nemo", at: { after: "nemo" }, post: s.post, refetch: s.refetch })).toBeNull();
    expect(await moveByDrop({ lines, from: "2026-10-29", dragged: "vp", at: { onto: "nemo" }, post: s.post, refetch: s.refetch })).toBeNull();
    expect(s.calls).toHaveLength(1);
  });
});

describe("task 21 (M5): the editor's end follows its start", () => {
  it("keeps the length while the end is untouched; a touched end stays", () => {
    expect(followEnd({ start: "10:00", end: "11:30" }, "12:15", false)).toBe("13:45");
    expect(followEnd({ start: "10:00", end: "11:30" }, "12:15", true)).toBe("11:30");
    // The move keeps the length, past midnight too: the editor shows the end it will have.
    expect(followEnd({ start: "22:00", end: "23:30" }, "23:00", false)).toBe("00:30");
    expect(followEnd({ start: "20:00", end: "01:00" }, "18:00", false)).toBe("23:00");
    expect(followEnd({ start: "20:00", end: "01:00" }, "21:15", false)).toBe("02:15");
  });
});
