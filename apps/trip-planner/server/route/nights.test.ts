import { describe, it, expect } from "bun:test";
import type { RouteRow } from "./types";
import { stopDates, effectOf } from "./nights";

const START = "2026-10-28";
const END = "2026-11-10";
let seq = 0;
const r = (o: Partial<RouteRow> & Pick<RouteRow, "id" | "type">): RouteRow => ({
  seq: ++seq, place: null, nights: null, depart_at: null, arrive_at: null, mode: null,
  status: "todo", chosen_id: null, booking_id: null, ...o,
});
const europe = (legs: Record<string, Partial<RouteRow>> = {}): RouteRow[] => {
  seq = 0;
  return [
    r({ id: "start", type: "start", place: "Home", depart_at: START }),
    r({ id: "l0", type: "leg", mode: "fly", ...legs.l0 }),
    r({ id: "bud", type: "stop", place: "Budapest", nights: 3 }),
    r({ id: "l1", type: "leg", mode: "train", ...legs.l1 }),
    r({ id: "prg", type: "stop", place: "Prague", nights: 3 }),
    r({ id: "l2", type: "leg", mode: "train", ...legs.l2 }),
    r({ id: "ams", type: "stop", place: "Amsterdam", nights: 3 }),
    r({ id: "l3", type: "leg", mode: "train", ...legs.l3 }),
    r({ id: "par", type: "stop", place: "Paris", nights: 3 }),
    r({ id: "l4", type: "leg", mode: "fly", ...legs.l4 }),
    r({ id: "end", type: "end", place: "Home" }),
  ];
};

describe("stopDates", () => {
  it("with no leg chosen, stops follow their planned nights from the trip start", () => {
    const d = stopDates(europe(), START, END);
    expect(d.bud).toEqual({ from: "2026-10-28", to: "2026-10-31", nights: 3 });
    expect(d.prg).toEqual({ from: "2026-10-31", to: "2026-11-03", nights: 3 });
    expect(d.par).toEqual({ from: "2026-11-06", to: "2026-11-09", nights: 3 });
  });
  it("a chosen leg moves only the two stops it touches", () => {
    const d = stopDates(europe({ l1: { depart_at: "2026-11-01T09:00", arrive_at: "2026-11-01T13:00" } }), START, END);
    expect(d.bud).toEqual({ from: "2026-10-28", to: "2026-11-01", nights: 4 });
    expect(d.prg).toEqual({ from: "2026-11-01", to: "2026-11-03", nights: 2 });
    expect(d.ams).toEqual({ from: "2026-11-03", to: "2026-11-06", nights: 3 });
    expect(d.par.nights).toBe(3);
  });
  it("a one-stop trip gives one stop with all the nights", () => {
    seq = 0;
    const rows = [
      r({ id: "s", type: "start" }), r({ id: "l", type: "leg" }),
      r({ id: "only", type: "stop", place: "Lisbon", nights: 5 }),
      r({ id: "l2", type: "leg" }), r({ id: "e", type: "end" }),
    ];
    expect(stopDates(rows, "2026-10-28", "2026-11-02")).toEqual({ only: { from: "2026-10-28", to: "2026-11-02", nights: 5 } });
  });
});

describe("effectOf", () => {
  it("a leg arriving a day later takes a night off the stop after it only", () => {
    const e = effectOf(europe(), "l1", { depart_at: "2026-11-01T09:00", arrive_at: "2026-11-01T13:00" }, END);
    expect(e.before).toEqual({ stopId: "bud", delta: 1 });
    expect(e.after).toEqual({ stopId: "prg", delta: -1 });
    expect(e.emptiesStop).toBe(false);
    expect(e.pastEnd).toBe(false);
    expect(e.chip).toBe("Budapest +1 night, Prague 2");
  });
  it("an option keeping the planned dates says so", () => {
    const e = effectOf(europe(), "l1", { depart_at: "2026-10-31T09:00", arrive_at: "2026-10-31T13:00" }, END);
    expect(e.before).toBeUndefined();
    expect(e.after).toBeUndefined();
    expect(e.chip).toBe("Prague keeps 3 nights");
  });
  it("an option leaving the next stop with no night sets emptiesStop", () => {
    const e = effectOf(europe(), "l1", { depart_at: "2026-11-02T09:00", arrive_at: "2026-11-03T13:00" }, END);
    expect(e.after).toEqual({ stopId: "prg", delta: -3 });
    expect(e.emptiesStop).toBe(true);
    expect(e.chip).toBe("Budapest +2 nights, Prague 0 nights");
  });
  it("an option past the trip end sets pastEnd and never moves tripEnd", () => {
    const e = effectOf(europe(), "l4", { depart_at: "2026-11-12T09:00", arrive_at: "2026-11-12T12:00" }, END);
    expect(e.pastEnd).toBe(true);
    expect(e.chip).toBe("Past the trip end");
    expect(e.before).toEqual({ stopId: "par", delta: 3 });
    expect(END).toBe("2026-11-10");
  });
  it("the first leg touches only the stop after it", () => {
    const e = effectOf(europe(), "l0", { depart_at: "2026-10-28T06:00", arrive_at: "2026-10-29T08:00" }, END);
    expect(e.before).toBeUndefined();
    expect(e.after).toEqual({ stopId: "bud", delta: -1 });
    expect(e.chip).toBe("Budapest 2");
  });
});
