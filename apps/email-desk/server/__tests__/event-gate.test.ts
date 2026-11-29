// Email Desk's copy of Flock's event gate (lib/event-gate.ts, kept identical to flock wiki/event-gate.ts). Owner, 2026-11-29:
// a booked journey or stay (dateRole travel) has no salience floor; every other rule still applies.
import { describe, test, expect } from "bun:test";
import { qualifiesAsEvent } from "../lib/event-gate";

const TODAY = "2026-10-05";
const IST = "Asia/Kolkata";
const f = (o: Record<string, unknown> = {}) => ({ when: { date: "2026-10-06" }, dateRole: "travel", salience: 0.9, kind: "event", ...o }) as any;

describe("booked travel has no salience floor", () => {
  test("a travel fact passes at any salience, rated or not", () => {
    for (const salience of [0.4, 0, null]) expect(qualifiesAsEvent(f({ salience }), TODAY, IST)).toEqual({ ok: true, date: "2026-10-06", time: null });
  });
  test("every other rule still applies to travel: past, beyond 90 days, a state", () => {
    expect(qualifiesAsEvent(f({ salience: 0.4, when: { date: "2026-10-01" } }), TODAY, IST)).toEqual({ ok: false, reason: "past" });
    expect(qualifiesAsEvent(f({ salience: 0.4, when: { date: "2027-02-01" } }), TODAY, IST)).toEqual({ ok: false, reason: "beyond-horizon" });
    expect(qualifiesAsEvent(f({ salience: 0.4, kind: "state" }), TODAY, IST)).toEqual({ ok: false, reason: "state" });
  });
  test("other roles keep the floor, and unrated stays out", () => {
    for (const dateRole of ["appointment", "occasion", "renewal"]) {
      expect(qualifiesAsEvent(f({ dateRole, salience: 0.4 }), TODAY, IST)).toEqual({ ok: false, reason: "low-salience" });
      expect(qualifiesAsEvent(f({ dateRole, salience: null }), TODAY, IST)).toEqual({ ok: false, reason: "unrated" });
    }
    expect(qualifiesAsEvent(f({ dateRole: "appointment", salience: 0.6 }), TODAY, IST)).toEqual({ ok: true, date: "2026-10-06", time: null });
  });
});
