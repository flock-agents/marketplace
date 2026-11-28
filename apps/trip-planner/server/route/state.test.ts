import { describe, it, expect } from "bun:test";
import type { RouteRow, RowStatus } from "./types";
import { nextStatus, blockedStay } from "./state";

const D = "2026-10-31|2";
let seq = 0;
const row = (o: Partial<RouteRow> & Pick<RouteRow, "id" | "type">): RouteRow => ({
  seq: seq++, place: null, nights: null, depart_at: null, arrive_at: null,
  mode: null, status: "todo", chosen_id: null, booking_id: null, ...o,
});
const at = (status: RowStatus) => row({ id: "x", type: "leg", status });
const ctx = { currentDates: D };

describe("row states", () => {
  it("todo → searching → options → book → booking → done", () => {
    let s = nextStatus(at("todo"), { kind: "find" }, ctx);
    expect(s).toBe("searching");
    s = nextStatus(at(s), { kind: "options_added", forDates: D }, ctx);
    expect(s).toBe("options");
    s = nextStatus(at(s), { kind: "choose", candidateId: "c1" }, ctx);
    expect(s).toBe("book");
    s = nextStatus(at(s), { kind: "book" }, ctx);
    expect(s).toBe("booking");
    s = nextStatus(at(s), { kind: "booked", bookingId: "b1" }, ctx);
    expect(s).toBe("done");
  });

  it("none_found (the agent searched and found nothing) takes a searching or unanswered row back to todo; others stay", () => {
    expect(nextStatus(at("searching"), { kind: "none_found", forDates: D }, ctx)).toBe("todo");
    expect(nextStatus(at("no_answer"), { kind: "none_found", forDates: D }, ctx)).toBe("todo");
    expect(nextStatus(at("searching"), { kind: "none_found", forDates: "2026-11-01|2" }, ctx)).toBe("searching");
    for (const s of ["todo", "options", "book", "booking", "done", "clash"] as RowStatus[]) expect(nextStatus(at(s), { kind: "none_found", forDates: D }, ctx)).toBe(s);
  });
  it("change from book or done returns to options", () => {
    expect(nextStatus(at("book"), { kind: "change" }, ctx)).toBe("options");
    expect(nextStatus(at("done"), { kind: "change" }, ctx)).toBe("options");
  });

  it("nights_changed on a stop whose stay is 'book' stays 'book' (price re-checked by the agent)", () => {
    expect(nextStatus(row({ id: "s", type: "stop", status: "book" }), { kind: "nights_changed" }, ctx)).toBe("book");
  });

  it("nights_changed on a stop whose stay is 'done' becomes 'clash'", () => {
    expect(nextStatus(row({ id: "s", type: "stop", status: "done" }), { kind: "nights_changed" }, ctx)).toBe("clash");
  });

  it("nights_changed on a stay being booked becomes 'clash' (what is being bought no longer fits)", () => {
    expect(nextStatus(row({ id: "s", type: "stop", status: "booking" }), { kind: "nights_changed" }, ctx)).toBe("clash");
  });

  it("dates_fit takes a booked stay out of clash; a clash with no booking stays", () => {
    expect(nextStatus(row({ id: "s", type: "stop", status: "clash", booking_id: "b1" }), { kind: "dates_fit" }, ctx)).toBe("done");
    expect(nextStatus(row({ id: "s", type: "stop", status: "clash" }), { kind: "dates_fit" }, ctx)).toBe("clash");
    expect(nextStatus(row({ id: "s", type: "stop", status: "done", booking_id: "b1" }), { kind: "dates_fit" }, ctx)).toBe("done");
  });

  it("options_added for other dates than currentDates leaves the row at 'todo'", () => {
    expect(nextStatus(at("todo"), { kind: "options_added", forDates: "2026-11-01|2" }, ctx)).toBe("todo");
  });

  it("timeout while searching or booking gives 'no_answer'", () => {
    expect(nextStatus(at("searching"), { kind: "timeout" }, ctx)).toBe("no_answer");
    expect(nextStatus(at("booking"), { kind: "timeout" }, ctx)).toBe("no_answer");
  });

  it("an event that does not apply returns the current status unchanged", () => {
    expect(nextStatus(at("done"), { kind: "find" }, ctx)).toBe("done");
    expect(nextStatus(at("todo"), { kind: "booked", bookingId: "b" }, ctx)).toBe("todo");
  });

  it("clash leaves when the row is recorded booked or the person changes it", () => {
    expect(nextStatus(at("clash"), { kind: "booked", bookingId: "b2" }, ctx)).toBe("done");
    expect(nextStatus(at("clash"), { kind: "change" }, ctx)).toBe("options");
    expect(nextStatus(at("clash"), { kind: "find" }, ctx)).toBe("clash");
  });

  it("a stay is blocked until both legs around its stop are chosen", () => {
    const rows = (a: RowStatus, b: RowStatus) => [
      row({ id: "st", type: "start" }),
      row({ id: "l1", type: "leg", status: a }),
      row({ id: "s1", type: "stop" }),
      row({ id: "l2", type: "leg", status: b }),
      row({ id: "en", type: "end" }),
    ];
    expect(blockedStay(rows("done", "book"), "s1")).toBe(false);
    expect(blockedStay(rows("booking", "done"), "s1")).toBe(false);
    expect(blockedStay(rows("book", "options"), "s1")).toBe(true);
    expect(blockedStay(rows("todo", "done"), "s1")).toBe(true);
  });
});
