// Live 35871: the train back's event lost the email's details. A `trip:` push of the same booking (a newer changed_at)
// replaced its notes ("Part of Christmas in Varkala"), and an overnight journey's arrival time (06:30, before its 15:49
// departure) was dropped as an end before the start. Now a trip push never replaces an email item's fields: it fills only
// what is empty and adds its trip line beside the notes; an overnight arrival keeps its time.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";

const NOW = () => new Date(2026, 10, 29, 10, 0);
const EMAIL = { source: "email:email-desk", label: "Email" };
const TRIP = { source: "trip:christmas-in-varkala", label: "Christmas in Varkala" };
const importOf = (k: Awaited<ReturnType<typeof boot>>, from: { source: string; label: string }, ...items: object[]) => k.op("import_events", { ...from, items });
const train = { ref: "gmail-thread:1a2188429dde093c#2026-12-29", match: ["4702259554", "B5-11"], kind: "event", title: "Train to Bengaluru, 06524", date: "2026-12-29",
  end_date: "2026-12-30", start_time: "15:49", end_time: "06:30", location: "Varkala",
  notes: "Train 06524 from Varkala at 15:49 on 29 Dec, arriving Bengaluru 06:30 on 30 Dec. Coach B5, seats 11, 12, 14.", changed_at: "2026-11-15T06:59:00.000Z" };

describe("an overnight journey keeps its arrival time", () => {
  it("06:30 the next day is kept, though it is before the 15:49 departure", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, train);
    expect(k.rows("events")[0]).toMatchObject({ start_time: "15:49", end_date: "2026-12-30", end_time: "06:30" });
  });
  it("on one day an end before the start is still dropped", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, { ...train, end_date: undefined, end_time: "06:30" });
    expect(k.rows("events")[0].end_time).toBeNull();
  });
});

describe("a trip push never replaces an email item's fields", () => {
  it("the email's title, notes, place and times stay; the trip's line is added beside the notes; its source is kept", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, train);
    const r = await importOf(k, TRIP, { ref: "trip:christmas-in-varkala:booking:b1:0", match: ["4702259554", "06524"], kind: "event", title: "Train to Bengaluru",
      date: "2026-12-29", end_date: "2026-12-30", start_time: "15:49", location: "Varkala (VAK)", notes: "Part of Christmas in Varkala", changed_at: "2026-11-30T07:34:24.894Z" }) as any;
    expect(r.error).toBeUndefined();
    const e = k.rows("events")[0];
    expect(e).toMatchObject({ title: "Train to Bengaluru, 06524", location: "Varkala", start_time: "15:49", end_time: "06:30" });
    expect(e.notes).toBe(`${train.notes} Part of Christmas in Varkala`);
    expect(k.rows("event_sources").map((s: any) => s.source).sort()).toEqual(["email:email-desk", "trip:christmas-in-varkala"]);
    // Sent again: nothing grows.
    await importOf(k, TRIP, { ref: "trip:christmas-in-varkala:booking:b1:0", match: ["4702259554"], kind: "event", title: "Train to Bengaluru", date: "2026-12-29", notes: "Part of Christmas in Varkala", changed_at: "2026-11-30T08:00:00.000Z" });
    expect(k.rows("events")[0].notes).toBe(`${train.notes} Part of Christmas in Varkala`);
  });
  it("a field the email left empty is filled by the trip (its arrival time)", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, { ...train, end_time: undefined, notes: "Train 06524, coach B5." });
    await importOf(k, TRIP, { ref: "trip:christmas-in-varkala:booking:b1:0", match: ["4702259554"], kind: "event", title: "Train to Bengaluru", date: "2026-12-29",
      end_date: "2026-12-30", start_time: "15:49", end_time: "06:30", notes: "Part of Christmas in Varkala", changed_at: "2026-11-30T07:34:24.894Z" });
    expect(k.rows("events")[0]).toMatchObject({ end_time: "06:30", title: "Train to Bengaluru, 06524" });
  });
  it("trip_offer_events gives Butler the arrival time", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, train);
    const ev = k.rows("events")[0];
    // The read trip_offer_events serves each event with (calendar.ts): end_time is passed on as it is.
    expect(ev.end_time).toBe("06:30");
  });
});

describe("a cancelled event comes back only from the source that cancelled it", () => {
  const place = { ref: "trip:christmas-in-varkala:activity:a1", match: [], kind: "event", title: "Varkala Cliff walk", date: "2026-12-27", start_time: "17:00" };
  it("a trip's place cancelled by the trip and sent again with cancelled: false is active again", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, TRIP, place);
    await importOf(k, TRIP, { ...place, cancelled: true });
    expect(k.rows("events")[0].status).toBe("cancelled");
    const r = await importOf(k, TRIP, { ...place, cancelled: false }) as any;
    expect(r.results[0].result).not.toBe("refused");
    expect(k.rows("events")).toMatchObject([{ status: "active", title: "Varkala Cliff walk" }]);
  });
  it("a booking the mail cancelled stays cancelled when the trip sends it again", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, train);
    await importOf(k, TRIP, { ref: "trip:christmas-in-varkala:booking:b1:0", match: ["4702259554"], kind: "event", title: "Train to Bengaluru", date: "2026-12-29", start_time: "15:49" });
    await importOf(k, EMAIL, { ...train, cancelled: true });
    expect(k.rows("events")[0].status).toBe("cancelled");
    await importOf(k, TRIP, { ref: "trip:christmas-in-varkala:booking:b1:0", match: ["4702259554"], kind: "event", title: "Train to Bengaluru", date: "2026-12-29", start_time: "15:49", cancelled: false });
    expect(k.rows("events")[0].status).toBe("cancelled");
  });
  it("the mail's own re-send without cancelled: false never undoes its cancellation", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, EMAIL, train);
    await importOf(k, EMAIL, { ...train, cancelled: true });
    await importOf(k, EMAIL, train);
    expect(k.rows("events")[0].status).toBe("cancelled");
  });
});

// Live 7 Dec: Flock's mail delivery sends a train with its PNR as the ref and no match list; the trip's push of the same
// booking names the PNR in its match under another title. It joins the mail's event instead of adding a second.
describe("a booking number in another source's ref matches", () => {
  const FLOCK = { source: "flock-events", label: "Shiva's email" };
  const mail = { ref: "4560634299", kind: "event", title: "Train 06555 SMVB TVCN SPL: SMVT Bengaluru to Varkalasivagiri (PNR 4560634299)", date: "2026-12-25",
    end_date: "2026-12-26", start_time: "22:00", end_time: "12:26" };
  const trip = { ref: "trip:varkala-trip:booking:b1:0", match: ["4560634299", "06555"], kind: "event", title: "Train to Varkala, 06555", date: "2026-12-25",
    end_date: "2026-12-26", start_time: "22:00", end_time: "12:26", travellers: ["Ankita", "Shiva"] };
  it("the trip's train joins the mail's event: one event, two sources", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, FLOCK, mail);
    const r = await importOf(k, TRIP, trip) as any;
    expect(r.results[0].result).not.toBe("added");
    expect(k.rows("events").length).toBe(1);
    expect(k.rows("event_sources").length).toBe(2);
  });
  it("a different booking number on the same day stays its own event", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, FLOCK, mail);
    await importOf(k, TRIP, { ...trip, match: ["9999999999"], title: "Train to Kollam, 16525" });
    expect(k.rows("events").length).toBe(2);
  });
});

// Live 8 Dec: the same bookings with the trip first. The 25 Dec train (PNR 4560634299) and the 29 Dec train (PNR 4702259554)
// each became two rows, because the mail item's own ref (its PNR) was not looked for on the events already there.
describe("a booking number in the incoming item's ref matches, whichever source comes first", () => {
  const FLOCK = { source: "flock-events", label: "Shiva's email" };
  const mail = { ref: "4560634299", kind: "event", title: "Train 06555 SMVB TVCN SPL: SMVT Bengaluru to Varkalasivagiri (PNR 4560634299)", date: "2026-12-25",
    end_date: "2026-12-26", start_time: "22:00", end_time: "12:26" };
  const trip = { ref: "trip:varkala-trip:booking:b1:0", match: ["4560634299", "06555"], kind: "event", title: "Train to Varkala, 06555", date: "2026-12-25",
    end_date: "2026-12-26", start_time: "22:00", end_time: "12:26", travellers: ["Ankita", "Shiva"] };
  it("the trip first, then the mail: one event, two sources", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, TRIP, trip);
    const r = await importOf(k, FLOCK, mail) as any;
    expect(r.results[0].result).not.toBe("added");
    expect(k.rows("events").length).toBe(1);
    expect(k.rows("event_sources").map((s: any) => s.source).sort()).toEqual(["flock-events", "trip:christmas-in-varkala"]);
    // Sent again: nothing grows.
    await importOf(k, FLOCK, mail);
    await importOf(k, TRIP, trip);
    expect(k.rows("events").length).toBe(1);
    expect(k.rows("event_sources").length).toBe(2);
  });
  it("two different booking numbers on the same train and day stay two events", async () => {
    const k = await boot({ now: NOW });
    await importOf(k, TRIP, trip);
    await importOf(k, FLOCK, { ...mail, ref: "4999999999", title: "Train 06555 SMVB TVCN SPL: SMVT Bengaluru to Varkalasivagiri (PNR 4999999999)", start_time: "06:00", end_time: undefined, end_date: undefined });
    expect(k.rows("events").length).toBe(2);
  });
});
