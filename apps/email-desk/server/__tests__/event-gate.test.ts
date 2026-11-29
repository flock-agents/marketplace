// Email Desk's copy of Flock's event gate (lib/event-gate.ts, kept identical to flock wiki/event-gate.ts). Owner, 2026-11-29:
// booked travel (content that shows the booking: isBookedTravel) has a 0.3 salience floor; every other fact keeps 0.6.
import { describe, test, expect } from "bun:test";
import { qualifiesAsEvent, isBookedTravel } from "../lib/event-gate";

const TODAY = "2026-10-05";
const IST = "Asia/Kolkata";
const f = (o: Record<string, unknown> = {}) => ({ when: { date: "2026-10-06" }, dateRole: "travel", salience: 0.9, kind: "event", ...o }) as any;
const BOOKED = "Asha's train booking PNR 1234567890, train 01234 from City A to City B, departing 22:00.";
const STAY = "Asha has a hotel reservation at Seaside Cottages, checking in at 1:00 PM and checking out at 11:00 AM.";
const OK = { ok: true as const, date: "2026-10-06", time: null };

describe("booked travel has a 0.3 floor", () => {
  test("a booked journey or stay passes at 0.4 and 0.3; under 0.3 or unrated it does not", () => {
    for (const content of [BOOKED, STAY]) {
      expect(qualifiesAsEvent(f({ content, salience: 0.4 }), TODAY, IST)).toEqual(OK);
      expect(qualifiesAsEvent(f({ content, salience: 0.3 }), TODAY, IST)).toEqual(OK);
      expect(qualifiesAsEvent(f({ content, salience: 0.29 }), TODAY, IST)).toEqual({ ok: false, reason: "low-salience" });
      expect(qualifiesAsEvent(f({ content, salience: null }), TODAY, IST)).toEqual({ ok: false, reason: "unrated" });
    }
  });
  test("travel lines that are not the booking keep the 0.6 floor", () => {
    for (const content of [
      "Asha must carry the VRM / an original ID proof for the 25 Dec journey.",
      "Web check-in for the 25 Dec train opens on 24 Dec.",
      "Reach the station 30 minutes before departure on 25 Dec.",
      "Travel insurance covers the family from 25-29 Dec.",
    ]) {
      expect(isBookedTravel(content)).toBe(false);
      expect(qualifiesAsEvent(f({ content, salience: 0.4 }), TODAY, IST)).toEqual({ ok: false, reason: "low-salience" });
    }
  });
  test("every other rule still applies; other roles keep the 0.6 floor", () => {
    expect(qualifiesAsEvent(f({ content: BOOKED, salience: 0.4, when: { date: "2026-10-01" } }), TODAY, IST)).toEqual({ ok: false, reason: "past" });
    expect(qualifiesAsEvent(f({ content: BOOKED, salience: 0.4, when: { date: "2027-02-01" } }), TODAY, IST)).toEqual({ ok: false, reason: "beyond-horizon" });
    expect(qualifiesAsEvent(f({ content: BOOKED, salience: 0.4, kind: "state" }), TODAY, IST)).toEqual({ ok: false, reason: "state" });
    for (const dateRole of ["appointment", "occasion", "renewal"]) {
      expect(qualifiesAsEvent(f({ dateRole, content: BOOKED, salience: 0.4 }), TODAY, IST)).toEqual({ ok: false, reason: "low-salience" });
    }
  });
});
