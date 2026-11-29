// Email Desk's copy of Flock's event gate (lib/event-gate.ts, kept identical to flock wiki/event-gate.ts). Owner, 2026-11-29:
// booked travel (content that shows the booking: isBookedTravel) has a 0.3 salience floor; every other fact keeps 0.6.
import { describe, test, expect } from "bun:test";
import { qualifiesAsEvent, isBookedTravel, isTravelCancellation, cancellationText, isTravelAdvice, saysBookingChanged } from "../lib/event-gate";

const TODAY = "2026-10-05";
const IST = "Asia/Kolkata";
const f = (o: Record<string, unknown> = {}) => ({ when: { date: "2026-10-06" }, dateRole: "travel", salience: 0.9, kind: "event", ...o }) as any;
const BOOKED = "Asha's train booking PNR 1234567890, train 01234 from City A to City B, departing 22:00.";
const STAY = "Asha has a hotel reservation at Seaside Cottages, checking in at 1:00 PM and checking out at 11:00 AM.";
const OK = { ok: true as const, date: "2026-10-06", time: null };

const REAL = {
  // Live shapes (35871, 2026-11-29), anonymized.
  returnTrain: "Asha has a confirmed train booking (PNR 1234567890, train 01234 CITYB CITYA SPL) from City B to City A on 29 Dec 2026, departing 15:49, arriving 30 Dec at 08:30. Total fare includes GST, convenience fee, and travel insurance for 3 passengers.",
  flight: "Asha has a confirmed flight booking from City A to City C on Fri, 04 Dec 2026 at 13:35, flight IndiGo 6E-6404, for 4 passengers.",
  cancelled: "Asha's train PNR 1234567899 on 03 Dec at 22:40 has been cancelled.",
  checkInCloses: "Check-in and bag drop closes at 12:35 on 04 Dec for flight 6E 6404.",
  arrives: "Train arrives at City B on 26 Dec 2026 at 12:02, completing the trip journey.",
};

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
      expect(qualifiesAsEvent(f({ content, salience: 0.4 }), TODAY, IST).ok).toBe(false);
    }
  });
  test("real shapes: a booking that itemises insurance, and a flight named with its airline, are bookings", () => {
    expect(isBookedTravel(REAL.returnTrain)).toBe(true);
    expect(isBookedTravel(REAL.flight)).toBe(true);
    expect(qualifiesAsEvent(f({ content: REAL.returnTrain, salience: 0.4 }), TODAY, IST)).toEqual({ ok: true, date: "2026-10-06", time: null });
    expect(qualifiesAsEvent(f({ content: REAL.flight, salience: 0.4 }), TODAY, IST)).toEqual({ ok: true, date: "2026-10-06", time: null });
  });
  test("real shapes: a cancellation, a check-in-closes line and an arrival-only line are not", () => {
    for (const content of [REAL.cancelled, REAL.checkInCloses, REAL.arrives]) {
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

describe("isTravelCancellation (identical to Flock's)", () => {
  test("negated cancellations are not cancellations", () => {
    for (const c of ["The 25 Dec train was not cancelled despite the strike.", "The train has not been cancelled.", "The flight is not cancelled.", "The train hasn't been cancelled.", "The bus was never cancelled."])
      expect(isTravelCancellation(c)).toBe(false);
  });
  test("a charges clause does not hide a cancellation in its own clause; a non-travel cancellation never counts", () => {
    expect(isTravelCancellation("Cancellation charges of Rs 240 apply; the ticket was cancelled successfully.")).toBe(true);
    expect(isTravelCancellation("Cancellation charges of Rs 240 apply.")).toBe(false);
    expect(isTravelCancellation("Your Amazon order 40312 was cancelled.")).toBe(false);
    expect(isTravelCancellation("Asha had their train ticket (PNR No. 1234567890) from City A, cancelled as of 28 Nov 2026.")).toBe(true);
  });
  test("cancellationText stops where a rebooking starts", () => {
    expect(cancellationText("Asha's ticket PNR 2222222222 was cancelled and rebooked as PNR 1111111111 to Varkala.")).not.toContain("1111111111");
    expect(cancellationText("Asha's ticket PNR 2222222222 was cancelled and rebooked as PNR 1111111111 to Varkala.")).toContain("2222222222");
  });
});

describe("live round 4 shapes (identical in both gates)", () => {
  const f = (o: Record<string, unknown>) => ({ when: { date: "2026-12-25" }, dateRole: "travel", salience: 0.8, kind: "event", ...o }) as any;
  test("'had a train ticket cancelled with PNR Number …' is a cancellation", () => {
    expect(isTravelCancellation("Asha had a train ticket cancelled with PNR Number 2222222222, with a refund of Rs. 3841.08 to be collected from an agent.")).toBe(true);
    expect(isTravelCancellation("Asha had a train ticket, which she cancelled? No: the policy allows it if cancelled before 23 Dec.")).toBe(false);
  });
  test("an insurance line about the journey is never an event, at any salience", () => {
    const c = "Rail travel insurance for the family covers them from boarding the train to arrival at the destination station on 2026-12-25.";
    expect(qualifiesAsEvent(f({ content: c, salience: 0.8 }), "2026-11-29", "Asia/Kolkata")).toEqual({ ok: false, reason: "travel-advice" });
    expect(isBookedTravel("Asha has travel insurance for the train PNR 2222222222 departing 25 Dec 2026 at 22:00.")).toBe(false);
    // A booking whose fare line itemises the insurance is still the booking.
    expect(isBookedTravel("Asha has a confirmed train booking (PNR 2222222222, train 06524) on 29 Dec 2026, departing 15:49. Total fare includes travel insurance for 3 passengers.")).toBe(true);
    expect(qualifiesAsEvent(f({ content: "Asha's flight to Pune is on 25 Dec 2026", salience: 0.8 }), "2026-11-29", "Asia/Kolkata")).toEqual({ ok: true, date: "2026-12-25", time: null });
  });
});

describe("review task 26 shapes (identical in both gates)", () => {
  test("a partial cancellation or a modification is not a cancellation", () => {
    for (const c of ["Your ticket against PNR No. 2222222222 has been partially cancelled as per your request.",
      "Your hotel reservation (Booking ID 44907768926723363433) was modified: the earlier dates were cancelled and the stay is now 27-30 Dec.",
      "One of the tickets on PNR 2222222222 was cancelled."])
      expect(isTravelCancellation(c)).toBe(false);
    expect(saysBookingChanged("Your booking was modified.")).toBe(true);
    expect(saysBookingChanged("Your ticket against PNR 2222222222 has been cancelled.")).toBe(false);
  });
  test("an id-bearing booking whose fare includes travel insurance is not travel advice", () => {
    const c = "Asha has booked a train ticket (PNR 7777777777, Transaction ID 100006981826598) from City A to City B on train 17603 on 05-Dec-2026 for a total fare of Rs. 3,096.75 including travel insurance for 3 passengers.";
    expect(isTravelAdvice(c)).toBe(false);
    expect(isTravelAdvice("Train ticket confirmation: Coach B2; Train 17603 KCG YNK EXP; travel insurance included for all 3 passengers.")).toBe(false);
    expect(isTravelAdvice("Rail travel insurance for the family covers them from boarding the train to arrival on 2026-12-25.")).toBe(true);
    expect(isTravelAdvice("Asha has travel insurance under policy 44484389380226112026 for train journey PNR 7777777777 on 2026-11-27.")).toBe(true);
  });
});
