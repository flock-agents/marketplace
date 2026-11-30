// Live run 5 on 35871: every booking got Butler's guess ["Shiva","Ankita","Agastya"]; the Hyderabad flight's ticket named four
// (Gowri, the owner's mother, too). The passengers now travel with the item: Email Desk sends `travellers`, the calendar keeps
// them on the event, trip_offer_events shows them, and get_booking_travellers answers them for a booking reference.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";

const NOW = () => new Date(2026, 10, 29, 10, 0);
const EMAIL = { source: "email:email-desk", label: "Email" };
const TRIP = { source: "trip:hyderabad-weekend-trip", label: "Hyderabad weekend trip" };
const FOUR = ["Shiva Shankar", "Ankita Mishra", "Gowri Shankar", "Agastya"];
const flight = { ref: "gmail-thread:abc#2026-12-04", match: ["CY7L7M", "6E-6404"], kind: "event", title: "Flight to Hyderabad, IndiGo 6E 6404", date: "2026-12-04",
  start_time: "13:35", end_time: "15:00", notes: "IndiGo 6E 6404 Bengaluru to Hyderabad.", travellers: FOUR, changed_at: "2026-11-28T11:59:00.000Z" };

describe("passengers travel with the event", () => {
  it("an email item's travellers are kept on its event", async () => {
    const k = await boot({ now: NOW });
    const r = await k.op("import_events", { ...EMAIL, items: [flight] }) as any;
    expect(r.error).toBeUndefined();
    expect(JSON.parse(k.rows("events")[0].travellers)).toEqual(FOUR);
  });
  it("travellers must be a list of names", async () => {
    const k = await boot({ now: NOW });
    const r = await k.op("import_events", { ...EMAIL, items: [{ ...flight, travellers: "Shiva" }] }) as any;
    expect(JSON.stringify(r)).toContain("travellers must be a list of names");
  });
  it("a trip push never replaces the email's travellers", async () => {
    const k = await boot({ now: NOW });
    await k.op("import_events", { ...EMAIL, items: [flight] });
    await k.op("import_events", { ...TRIP, items: [{ ref: "trip:h:booking:b1:0", match: ["CY7L7M"], kind: "event", title: "Flight to Hyderabad", date: "2026-12-04",
      start_time: "13:35", travellers: ["Shiva", "Ankita", "Agastya"], changed_at: "2026-11-30T09:00:00.000Z" }] });
    expect(JSON.parse(k.rows("events")[0].travellers)).toEqual(FOUR);
  });
  it("get_booking_travellers answers the event's passengers for a booking reference, any case or spacing", async () => {
    const k = await boot({ now: NOW });
    await k.op("import_events", { ...EMAIL, items: [flight] });
    expect(await k.op("get_booking_travellers", { refs: ["cy7l7m"] })).toMatchObject({ travellers: FOUR, title: "Flight to Hyderabad, IndiGo 6E 6404" });
    expect(await k.op("get_booking_travellers", { refs: ["NOPE"] })).toEqual({ travellers: [] });
  });
});
