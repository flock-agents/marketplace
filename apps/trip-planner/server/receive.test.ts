// booking_changed (Task 11, receive contract): an Email Desk push reaches the trip, in code, no model call. An item whose ref
// or match is one of this trip's bookings is ours: a cancellation opens its row and finds again; a change moves the booking
// and finds again for the rows whose dates moved. A new item is taken only when it fits the route (dates and places); anything
// else is ignored with no side effects. At most one plain group line per push.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { mountBriefRoutes } from "./search/routes";
import { setupRoutes } from "./setup/routes";
import { receiveRoutes } from "./receive";
import { agentOps } from "./agentOps";
import { finderOf } from "./route/find";
import type { News } from "./news";
import type { RouteRow } from "./route/types";

const hotels = (b: any) => ({ options: [{ name: `Sea View ${b.location}`, rating_tier: "great", offers: [{ seller: "Booking.com", total_price: 9000, url: "https://booking.example/sea" }] }] });

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-receive-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const sent: { name: string; payload: Record<string, any> }[] = [];
  const searches: { kind: string; body: any }[] = [];
  const intent = async (name: string, payload: Record<string, unknown>) => { sent.push({ name, payload: payload as any }); return { ok: true }; };
  mountRoutes(hono, kit);
  routeRoutes(hono, kit, { intent, search: async (kind, body) => { searches.push({ kind, body }); return { ok: true, data: kind === "hotels" ? hotels(body) : { options: [] } }; } });
  mountBriefRoutes(hono, kit);
  setupRoutes(hono, kit);
  const news: News[][] = [];
  receiveRoutes(hono, kit, { tell: async (...n) => { news.push(n); } });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: null, pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const butler = { ...ctx, agentId: "butler" };
  const route = async () => (await (await hono.request("/api/route")).json()) as { rows: RouteRow[]; options: Record<string, any[]> };
  const settled = () => finderOf(kit)!.settled();
  const push = async (items: unknown[]) => (await ops.booking_changed({ source: "email:desk1", label: "Ankita's email", person: "u1", items }, ctx)) as { taken: string[]; ignored: string[] };
  const told = () => news.flat();
  return { hono, kit, ops, ctx, butler, route, settled, push, sent, searches, told };
};

/** Christmas in Varkala: Bengaluru → Varkala (night train out 25 Dec, stay 26–29) → Bengaluru (train back 29 Dec). */
const varkala = async (opts: { trainBack?: boolean } = {}) => {
  const t = await boot();
  await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2, children_ages: [6] } } as any, t.butler);
  await t.ops.set_brief({ travel_modes: ["train"] }, t.butler);
  await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4523011111", travellers: ["Shiva", "Ankita"], source: "email",
    legs: [{ number: "16526", from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00", arrive_at: "2026-12-26T06:00" }], changed_at: "2026-11-20T09:00:00+05:30" }, t.butler);
  if (opts.trainBack) await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "8123456789", travellers: ["Shiva", "Ankita"], source: "email",
    legs: [{ number: "16348", from: "Varkala", to: "Bengaluru", depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30T05:00" }] }, t.butler);
  await t.settled();
  const rows = (await t.route()).rows;
  return { ...t, legOut: rows.find((r) => r.type === "leg")!, stay: rows.find((r) => r.type === "stop")!, legBack: rows.filter((r) => r.type === "leg")[1] };
};

const cancelOut = { ref: "<m1@irctc>#2026-12-25", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-25", start_time: "22:00", cancelled: true, changed_at: "2026-11-28T10:00:00+05:30" };

describe("booking_changed: a booking of this trip", () => {
  it("a cancellation by PNR: the booking off its row, the row open again, find runs for it, one piece of news", async () => {
    const t = await varkala();
    expect(t.legOut.status).toBe("done");
    const r = await t.push([cancelOut]);
    await t.settled();
    expect(r).toEqual({ taken: [cancelOut.ref], ignored: [] });
    const leg = (await t.route()).rows.find((x) => x.id === t.legOut.id)!;
    expect(leg.booking_id).toBeNull();
    expect(leg.status).toBe("searching");
    expect(t.sent.filter((s) => s.name === "find-options").map((s) => s.payload.row_id)).toEqual([t.legOut.id]);
    const lines = t.told();
    expect(lines).toEqual([{ kind: "booking", what: "cancelled", booking: "train on 25 Dec (16526 Bengaluru → Varkala)", last_day: "2026-12-26", being_found_for_the_trip: "ways to get to Varkala" }]);
  });

  it("the same cancellation again is a no-op", async () => {
    const t = await varkala();
    await t.push([cancelOut]);
    await t.settled();
    const before = t.sent.length;
    const r = await t.push([cancelOut]);
    await t.settled();
    expect(r.taken).toEqual([cancelOut.ref]);
    expect(t.sent.length).toBe(before);
  });

  it("a moved time under the same ref: the booking moves, the dates follow it, only the rows whose dates moved find again; one line", async () => {
    const t = await varkala({ trainBack: true });
    // The stay has options for its dates (26–29 Dec).
    await t.ops.find({ row_id: t.stay.id }, t.butler);
    await t.settled();
    t.searches.length = 0;
    const moved = { ref: "<m1@irctc>#2026-12-25", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-26", start_time: "22:00", end_date: "2026-12-27", end_time: "06:00", changed_at: "2026-11-28T10:00:00+05:30" };
    const r = await t.push([moved]);
    await t.settled();
    expect(r.taken).toEqual([moved.ref]);
    const { rows } = await t.route();
    const leg = rows.find((x) => x.id === t.legOut.id)!;
    expect(leg).toMatchObject({ status: "done", depart_at: "2026-12-26T22:00", arrive_at: "2026-12-27T06:00" });
    // Only the stay moved (it now starts the 27th): found again; the booked train back is kept and not searched.
    expect(t.searches.map((s) => [s.kind, s.body.check_in_date])).toEqual([["hotels", "2026-12-27"]]);
    expect(rows.find((x) => x.id === t.legBack.id)!.status).toBe("done");
    expect(t.told()).toMatchObject([{ kind: "booking", what: "moved", booking: "train on 25 Dec (16526 Bengaluru → Varkala)", was: { leaves: "2026-12-25 22:00" }, now: { leaves: "2026-12-26 22:00" } }]);
    // The same change again: nothing.
    const n = t.sent.length;
    await t.push([moved]);
    await t.settled();
    expect(t.sent.length).toBe(n);
    expect(t.searches).toHaveLength(1);
  });

  it("an older changed_at than the booking's is not applied", async () => {
    const t = await varkala();
    const old = { ref: "x#2026-12-25", match: ["4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-24", start_time: "22:00", changed_at: "2026-11-01T10:00:00+05:30" };
    const r = await t.push([old]);
    expect(r.taken).toEqual(["x#2026-12-25"]);
    expect((await t.route()).rows.find((x) => x.id === t.legOut.id)!.depart_at).toBe("2026-12-25T22:00");
    expect(t.told()).toEqual([]);
  });
});

describe("booking_changed: a new booking", () => {
  it("a new train to the trip's stop on its dates is taken and fills the leg", async () => {
    const t = await varkala();
    const item = { ref: "<m2@irctc>#2026-12-29", match: ["<m2@irctc>", "8123456789"], kind: "event", title: "Train to Bengaluru", location: "Varkala",
      notes: "Train 16348 from Varkala to Bengaluru, PNR 8123456789", date: "2026-12-29", start_time: "15:49", end_date: "2026-12-30", end_time: "05:00" };
    const r = await t.push([item]);
    await t.settled();
    expect(r).toEqual({ taken: [item.ref], ignored: [] });
    const leg = (await t.route()).rows.find((x) => x.id === t.legBack.id)!;
    expect(leg.status).toBe("done");
    expect(leg.booking_id).toBeTruthy();
    const b = t.kit.sqlite.query("SELECT kind, ref, source FROM bookings WHERE id = ?").get(leg.booking_id) as any;
    expect(b).toEqual({ kind: "train", ref: "8123456789", source: "email" });
    expect(t.told()).toMatchObject([{ kind: "booking", what: "added", booking: "train on 29 Dec (Varkala → Bengaluru)" }]);
    // The same item again: still ours, nothing new.
    const n = t.sent.length;
    expect((await t.push([item])).taken).toEqual([item.ref]);
    expect(t.sent.length).toBe(n);
  });

  it("an event elsewhere, on other dates, a school play or a deadline is ignored, with no side effects", async () => {
    const t = await varkala();
    const before = JSON.stringify((await t.route()).rows);
    const items = [
      { ref: "a#2026-12-27", match: ["<a@x>"], kind: "event", title: "Flight to Mumbai", location: "Mumbai", date: "2026-12-27", start_time: "08:00" },
      { ref: "b#2027-02-10", match: ["<b@x>"], kind: "event", title: "Train to Varkala", location: "Bengaluru", date: "2027-02-10", start_time: "22:00" },
      { ref: "c#2026-12-27", match: ["<c@x>"], kind: "event", title: "Annual Day", location: "School", date: "2026-12-27" },
      { ref: "d#2026-12-27", match: ["<d@x>"], kind: "deadline", title: "Varkala hotel balance due", date: "2026-12-27" },
    ];
    const r = await t.push(items);
    await t.settled();
    expect(r).toEqual({ taken: [], ignored: items.map((i) => i.ref) });
    expect(JSON.stringify((await t.route()).rows)).toBe(before);
    expect(t.sent).toEqual([]);
    expect(t.kit.sqlite.query("SELECT count(*) AS n FROM bookings").get()).toEqual({ n: 1 });
  });
});

const stayBooking = (over: Record<string, unknown> = {}) => ({ kind: "stay", provider: "PADDLE CULT", ref: "PCV9K2", travellers: ["Shiva"], source: "email",
  stay: { name: "PADDLE CULT", address: "Beach Road, Varkala", check_in: "2026-12-26", check_out: "2026-12-29" }, changed_at: "2026-11-20T09:00:00+05:30", ...over });

describe("fix round 1: an item on the booking's other day (C1)", () => {
  it("a booked stay's check-out-day item from the same mail changes nothing and says nothing", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    await t.settled();
    const before = JSON.stringify((await t.route()).rows);
    const item = { ref: "<m5@paddle>#2026-12-29", match: ["<m5@paddle>", "PCV9K2"], kind: "event", title: "Check-out", location: "Varkala", date: "2026-12-29", start_time: "11:00", changed_at: "2026-11-28T10:00:00+05:30" };
    const r = await t.push([item]);
    await t.settled();
    expect(r.taken).toEqual([item.ref]);
    expect(JSON.stringify((await t.route()).rows)).toBe(before);
    expect(t.kit.sqlite.query("SELECT day, end_day FROM stops WHERE kind = 'stay'").get()).toEqual({ day: "2026-12-26", end_day: "2026-12-29" });
    expect(t.told()).toEqual([]);
  });
  it("a night train's arrival-day item never moves the train; it sets the arrival only when the booking lacks one", async () => {
    const t = await varkala();
    const arrival = { ref: "<m1@irctc>#2026-12-26", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train arrives", date: "2026-12-26", start_time: "06:00", changed_at: "2026-11-28T10:00:00+05:30" };
    await t.push([arrival]);
    await t.settled();
    expect(t.kit.sqlite.query("SELECT day, time, end_day, end_time FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-25", time: "22:00", end_day: "2026-12-26", end_time: "06:00" });
    expect(t.told()).toEqual([]);
    // A train booked with no arrival: the arrival-day item sets it.
    const u = await boot();
    await u.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2 } } as any, u.butler);
    await u.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "4523011111", travellers: ["Shiva"], source: "email", legs: [{ number: "16526", from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00" }] }, u.butler);
    await u.push([{ ...arrival, start_time: "06:10" }]);
    await u.settled();
    expect(u.kit.sqlite.query("SELECT day, time, end_day, end_time FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-25", time: "22:00", end_day: "2026-12-26", end_time: "06:10" });
    expect(u.told()).toEqual([]);
  });
});

describe("fix round 1: stays (I1, I2)", () => {
  it("I1: a new stay is taken from its check-in-day item (no end_date); a later item of the same booking sets check-out, the plan follows", async () => {
    const t = await varkala({ trainBack: true });
    const checkIn = { ref: "<m6@paddle>#2026-12-26", match: ["<m6@paddle>", "PCV9K2"], kind: "event", title: "PADDLE CULT stay", location: "Varkala",
      notes: "Your stay at PADDLE CULT, Varkala is confirmed. Check-in 26 Dec.", date: "2026-12-26", start_time: "14:00", changed_at: "2026-11-28T10:00:00+05:30" };
    const r = await t.push([checkIn]);
    await t.settled();
    expect(r.taken).toEqual([checkIn.ref]);
    const stay = (await t.route()).rows.find((x) => x.id === t.stay.id)!;
    expect(stay.status).toBe("done");
    expect(t.told()).toEqual([{ kind: "booking", what: "added", booking: "stay at PADDLE CULT (26 Dec–29 Dec)", now: { check_in: "2026-12-26", check_out: "2026-12-29" }, last_day: "2026-12-29" }]);
    // The check-out item of the same mail sets check-out (here, the plan's own 29 Dec): nothing moves, nothing said.
    const checkOut = { ...checkIn, ref: "<m6@paddle>#2026-12-29", date: "2026-12-29", start_time: "11:00", notes: "Check-out 29 Dec." };
    expect((await t.push([checkOut])).taken).toEqual([checkOut.ref]);
    await t.settled();
    expect(t.kit.sqlite.query("SELECT day, end_day FROM stops WHERE kind = 'stay'").get()).toEqual({ day: "2026-12-26", end_day: "2026-12-29" });
    expect((await t.route()).rows.find((x) => x.id === t.stay.id)!.status).toBe("done");
    expect(t.told()).toHaveLength(1);
  });

  it("I2: a booked stay's later check-out moves the plan's nights with it, no clash; the leg after finds again; the line names the new dates", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    // The leg home has options for 29 Dec (a find answered).
    await t.ops.find({ row_id: t.legBack.id }, t.butler);
    await t.ops.add_candidates({ row_id: t.legBack.id, for_dates: "2026-12-29", items: [{ kind: "train", name: "Kanyakumari Express", offer: { url: "https://irctc.example/k", price_total: 2000, site: "irctc" },
      trip: { number: "16525", carrier: "IR", from: "VAK", to: "SBC", depart_at: "2026-12-29T12:00", arrive_at: "2026-12-30T06:00", stops: 9, duration_min: 1080 } }] }, t.butler);
    await t.settled();
    t.sent.length = 0;
    const later = { ref: "<m7@paddle>#2026-12-29", match: ["<m7@paddle>", "PCV9K2"], kind: "event", title: "PADDLE CULT check-out", location: "Varkala", date: "2026-12-30", start_time: "11:00", changed_at: "2026-11-28T10:00:00+05:30" };
    expect((await t.push([later])).taken).toEqual([later.ref]);
    await t.settled();
    const { rows } = await t.route();
    const stay = rows.find((x) => x.id === t.stay.id)!;
    expect(stay.status).toBe("done");
    // The plan counts the night train's night to the stop (25 Dec): 25 → 30 Dec is 5 nights.
    expect(stay.nights).toBe(5);
    expect(t.sent.filter((s) => s.name === "find-options").map((s) => s.payload.date)).toEqual(["2026-12-30"]);
    expect(t.told()).toEqual([{ kind: "booking", what: "moved", booking: "stay at PADDLE CULT (26 Dec–29 Dec)", was: { check_in: "2026-12-26", check_out: "2026-12-29" }, now: { check_in: "2026-12-26", check_out: "2026-12-30" }, last_day: "2026-12-30" }]);
  });
});

describe("a booking a mail moved off the route", () => {
  it("is news like any other move, and says it no longer fits the route", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    await t.settled();
    const moved = { ref: "<m7@paddle>#2026-12-26", match: ["<m7@paddle>", "PCV9K2"], kind: "event", title: "PADDLE CULT check-in", location: "Varkala", date: "2027-01-05", changed_at: "2026-11-28T10:00:00+05:30" };
    expect((await t.push([moved])).taken).toEqual([moved.ref]);
    await t.settled();
    expect((await t.route()).rows.find((x) => x.id === t.stay.id)!.status).toBe("clash");
    expect(t.told()).toEqual([{ kind: "booking", what: "moved", booking: "stay at PADDLE CULT (26 Dec–29 Dec)", was: { check_in: "2026-12-26", check_out: "2026-12-29" }, now: { check_in: "2027-01-05", check_out: "2027-01-08" }, last_day: "2027-01-08", no_longer_fits_the_route: true }]);
  });
});

describe("fix round 1: changes that apply to nothing, round trips, the cancel line, journeys (I3, I4, I5)", () => {
  it("I3: an item of ours on no day of the booking is ignored, with nothing changed", async () => {
    const t = await varkala();
    const item = { ref: "<m8@irctc>#2026-12-27", match: ["<m8@irctc>", "4523011111"], kind: "event", title: "Train", date: "2026-12-27", start_time: "09:00", changed_at: "2026-11-28T10:00:00+05:30" };
    expect(await t.push([item])).toEqual({ taken: [], ignored: [item.ref] });
    expect(t.kit.sqlite.query("SELECT day, time FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-25", time: "22:00" });
    expect(t.told()).toEqual([]);
  });
  it("I3: a round-trip PNR's moved return leg under a new ref is found by its PNR and moved", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-25" }, stops: [{ place: "Varkala", nights: 4 }], end: { place: "Bengaluru", date: "2026-12-30" }, travellers: { adults: 2 } } as any, t.butler);
    await t.ops.add_booking({ kind: "train", provider: "IRCTC", ref: "7777777777", travellers: ["Shiva"], source: "email", changed_at: "2026-11-20T09:00:00+05:30", legs: [
      { number: "16526", from: "Bengaluru", to: "Varkala", depart_at: "2026-12-25T22:00", arrive_at: "2026-12-26T06:00" },
      { number: "16525", from: "Varkala", to: "Bengaluru", depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30T05:00" }] }, t.butler);
    await t.settled();
    const out = { ref: "<m9@irctc>#2026-12-25", match: ["<m9@irctc>", "7777777777"], kind: "event", title: "Train to Varkala", date: "2026-12-25", start_time: "22:00", changed_at: "2026-11-28T10:00:00+05:30" };
    const back = { ref: "<n9@irctc>#2026-12-30", match: ["<n9@irctc>", "7777777777"], kind: "event", title: "Train to Bengaluru", date: "2026-12-30", start_time: "15:49", changed_at: "2026-11-28T10:00:00+05:30" };
    const r = await t.push([out, back]);
    await t.settled();
    expect(r).toEqual({ taken: [out.ref, back.ref], ignored: [] });
    expect(t.kit.sqlite.query("SELECT day, time FROM stops WHERE kind = 'train' ORDER BY day").all()).toEqual([{ day: "2026-12-25", time: "22:00" }, { day: "2026-12-30", time: "15:49" }]);
    // Cancelled later: its news matters until the way back has passed, not only the way out (news.ts).
    await t.push([{ ref: "<c9@irctc>", match: ["7777777777"], kind: "event", title: "Cancelled", date: "2026-12-25", cancelled: true }]);
    const back_arrives = (t.kit.sqlite.query("SELECT MAX(end_day) AS d FROM stops WHERE kind = 'train'").get() as any).d;
    expect(t.told().at(-1)).toMatchObject({ kind: "booking", what: "cancelled", last_day: back_arrives });
    expect(back_arrives > "2026-12-30").toBe(true);
  });
  it("I4: a stay's cancel says other places to stay are being found; a booking on no row only says it is cancelled", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    await t.settled();
    await t.push([{ ref: "<m5@paddle>#2026-12-26", match: ["PCV9K2"], kind: "event", title: "Stay", date: "2026-12-26", cancelled: true }]);
    await t.settled();
    expect(t.told()).toEqual([{ kind: "booking", what: "cancelled", booking: "stay at PADDLE CULT (26 Dec–29 Dec)", last_day: "2026-12-29", being_found_for_the_trip: "places to stay in Varkala" }]);
    // A booking on Bookings only (it fits no row): no find, so no promise.
    const u = await varkala();
    await u.ops.add_booking({ kind: "flight", provider: "IndiGo", ref: "MUM111", travellers: ["Shiva"], source: "email", legs: [{ number: "6E 5001", from: "BLR", to: "BOM", depart_at: "2026-12-27T08:00", arrive_at: "2026-12-27T09:40" }] }, u.butler);
    await u.settled();
    await u.push([{ ref: "<x@6e>#2026-12-27", match: ["MUM111"], kind: "event", title: "Flight", date: "2026-12-27", cancelled: true }]);
    await u.settled();
    expect(u.told()).toEqual([{ kind: "booking", what: "cancelled", booking: "flight on 27 Dec (6E 5001 BLR → BOM)", last_day: "2026-12-27" }]);
  });
  it("I5: a new journey to the trip's place that day from another origin is ignored; the leg's origin is never rewritten", async () => {
    const t = await varkala();
    const item = { ref: "<c@irctc>#2026-12-29", match: ["<c@irctc>", "9123456789"], kind: "event", title: "Train to Bengaluru", location: "Chennai",
      notes: "Train 12657 from Chennai to Bengaluru, PNR 9123456789", date: "2026-12-29", start_time: "22:40" };
    expect(await t.push([item])).toEqual({ taken: [], ignored: [item.ref] });
    expect(t.kit.sqlite.query("SELECT count(*) AS n FROM bookings").get()).toEqual({ n: 1 });
    expect(t.sent).toEqual([]);
  });
});

describe("fix round 2: every item of a push is placed against the booking as the push found it (N1, N3, ~N refs)", () => {
  it("a night train postponed a day: its departure and arrival items move it exactly once, with one line", async () => {
    const t = await varkala();
    const later = "2026-11-28T10:00:00+05:30";
    const dep = { ref: "<m1@irctc>#2026-12-25", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-26", start_time: "22:00", changed_at: later };
    const arr = { ref: "<m1@irctc>#2026-12-26", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train arrives", date: "2026-12-27", start_time: "06:00", changed_at: later };
    expect((await t.push([dep, arr])).taken).toEqual([dep.ref, arr.ref]);
    await t.settled();
    expect(t.kit.sqlite.query("SELECT day, time, end_day, end_time FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-26", time: "22:00", end_day: "2026-12-27", end_time: "06:00" });
    expect(t.told()).toMatchObject([{ kind: "booking", what: "moved", booking: "train on 25 Dec (16526 Bengaluru → Varkala)", was: { leaves: "2026-12-25 22:00" }, now: { leaves: "2026-12-26 22:00" } }]);
  });
  it("a one-night stay moved a day: its check-in and check-out items move it exactly once, with one line", async () => {
    const t = await boot();
    await t.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-26" }, stops: [{ place: "Varkala", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-27" }, travellers: { adults: 2 } } as any, t.butler);
    await t.ops.add_booking(stayBooking({ stay: { name: "PADDLE CULT", address: "Beach Road, Varkala", check_in: "2026-12-26", check_out: "2026-12-27" } }), t.butler);
    await t.settled();
    const later = "2026-11-28T10:00:00+05:30";
    const inn = { ref: "<p@paddle>#2026-12-26", match: ["<p@paddle>", "PCV9K2"], kind: "event", title: "PADDLE CULT check-in", date: "2026-12-27", start_time: "14:00", changed_at: later };
    const out = { ref: "<p@paddle>#2026-12-27", match: ["<p@paddle>", "PCV9K2"], kind: "event", title: "PADDLE CULT check-out", date: "2026-12-28", start_time: "11:00", changed_at: later };
    await t.push([inn, out]);
    await t.settled();
    expect(t.kit.sqlite.query("SELECT day, end_day FROM stops WHERE kind = 'stay'").get()).toEqual({ day: "2026-12-27", end_day: "2026-12-28" });
    expect((await t.route()).rows.find((r) => r.type === "stop")!.status).toBe("done");
    expect(t.told()).toMatchObject([{ kind: "booking", what: "moved", booking: "stay at PADDLE CULT (26 Dec–27 Dec)", now: { check_in: "2026-12-27", check_out: "2026-12-28" } }]);
  });
  it("a correction under Email Desk's suffixed ref (#date~2) moves the booking", async () => {
    const t = await varkala();
    const item = { ref: "<m1@irctc>#2026-12-25~2", match: ["<m1@irctc>", "4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-26", start_time: "22:00", changed_at: "2026-11-28T10:00:00+05:30" };
    expect((await t.push([item])).taken).toEqual([item.ref]);
    expect(t.kit.sqlite.query("SELECT day FROM stops WHERE kind = 'train'").get()).toEqual({ day: "2026-12-26" });
  });
  it("N3: a change for a booking already cancelled is ignored", async () => {
    const t = await varkala();
    await t.push([cancelOut]);
    await t.settled();
    const item = { ref: "<m1@irctc>#2026-12-25", match: ["4523011111"], kind: "event", title: "Train to Varkala", date: "2026-12-26", start_time: "22:00", changed_at: "2026-11-29T10:00:00+05:30" };
    expect(await t.push([item])).toEqual({ taken: [], ignored: [item.ref] });
  });
});

describe("fix round 3 (sims): a new train's times land on its leg; a cancelled leg never pulls a booked stay's dates", () => {
  it("A: a new train taken with its departure and arrival: the leg takes both times and the stop after follows", async () => {
    const t = await varkala();
    const item = { ref: "<s7@irctc>#2026-12-29", match: ["<s7@irctc>", "8123456789"], kind: "event", title: "Train to Bengaluru", location: "Varkala",
      notes: "Train 16348 from Varkala to Bengaluru", date: "2026-12-29", start_time: "15:49", end_date: "2026-12-30", end_time: "05:00" };
    expect((await t.push([item])).taken).toEqual([item.ref]);
    const leg = (await t.route()).rows.find((x) => x.id === t.legBack.id)!;
    expect(leg).toMatchObject({ status: "done", depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30T05:00" });
  });
  it("A: a new train taken with its departure only (Email Desk sends no arrival): the leg takes the departure", async () => {
    const t = await varkala();
    const item = { ref: "<s8@irctc>#2026-12-29", match: ["<s8@irctc>", "8123456789"], kind: "event", title: "Train to Bengaluru", location: "Varkala",
      notes: "Train 16348 from Varkala to Bengaluru", date: "2026-12-29", start_time: "15:49" };
    expect((await t.push([item])).taken).toEqual([item.ref]);
    const leg = (await t.route()).rows.find((x) => x.id === t.legBack.id)!;
    expect(leg).toMatchObject({ status: "done", depart_at: "2026-12-29T15:49" });
    // Its arrival-day item fills the arrival, and the leg takes it.
    await t.push([{ ...item, ref: "<s8@irctc>#2026-12-30", date: "2026-12-30", start_time: "05:00" }]);
    await t.settled();
    expect((await t.route()).rows.find((x) => x.id === t.legBack.id)!).toMatchObject({ depart_at: "2026-12-29T15:49", arrive_at: "2026-12-30T05:00" });
  });
  it("B: the train out cancelled: the booked stay keeps its dates, no clash; the opened leg keeps its day; a new train then fills it, still clean", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    await t.settled();
    expect((await t.route()).rows.find((x) => x.id === t.stay.id)!.status).toBe("done");
    await t.push([cancelOut]);
    await t.settled();
    let r = await t.route();
    expect(r.rows.find((x) => x.id === t.stay.id)!.status).toBe("done");
    expect((r as any).stops[t.stay.id]).toMatchObject({ from: "2026-12-26", to: "2026-12-29" });
    const opened = t.sent.find((s) => s.name === "find-options")!;
    expect(opened.payload).toMatchObject({ row_id: t.legOut.id, date: "2026-12-25" });
    // A new train fills the leg (its answer to the find, or a new booking from mail): still clean.
    const item = { ref: "<s9@irctc>#2026-12-25", match: ["<s9@irctc>", "5555555555"], kind: "event", title: "Train to Varkala", location: "Bengaluru",
      notes: "Train 16315 from Bengaluru to Varkala", date: "2026-12-25", start_time: "21:30", end_date: "2026-12-26", end_time: "07:00" };
    t.kit.sqlite.prepare("UPDATE route_rows SET status = 'todo' WHERE id = ?").run(t.legOut.id);
    expect((await t.push([item])).taken).toEqual([item.ref]);
    await t.settled();
    r = await t.route();
    expect(r.rows.find((x) => x.id === t.legOut.id)!).toMatchObject({ status: "done", depart_at: "2026-12-25T21:30", arrive_at: "2026-12-26T07:00" });
    expect(r.rows.find((x) => x.id === t.stay.id)!.status).toBe("done");
  });
});

describe("fix round 4 (sims): a new train replaces the cancelled one's times on its leg", () => {
  it("cancel the train out (stay beside booked) → a new departure-only train → its arrival-day item: the leg shows the new times; the stay is clean", async () => {
    const t = await varkala();
    await t.ops.add_booking(stayBooking(), t.butler);
    await t.settled();
    await t.push([cancelOut]);
    await t.settled();
    t.kit.sqlite.prepare("UPDATE route_rows SET status = 'todo', deadline_at = NULL WHERE id = ?").run(t.legOut.id);
    const dep = { ref: "<r4@irctc>#2026-12-25", match: ["<r4@irctc>", "6666666666"], kind: "event", title: "Train to Varkala", location: "Bengaluru",
      notes: "Train 16315 from Bengaluru to Varkala", date: "2026-12-25", start_time: "21:30" };
    expect((await t.push([dep])).taken).toEqual([dep.ref]);
    await t.settled();
    expect((await t.route()).rows.find((x) => x.id === t.legOut.id)!).toMatchObject({ status: "done", depart_at: "2026-12-25T21:30" });
    await t.push([{ ...dep, ref: "<r4@irctc>#2026-12-26", date: "2026-12-26", start_time: "07:00" }]);
    await t.settled();
    const r = await t.route();
    expect(r.rows.find((x) => x.id === t.legOut.id)!).toMatchObject({ status: "done", depart_at: "2026-12-25T21:30", arrive_at: "2026-12-26T07:00" });
    expect(r.rows.find((x) => x.id === t.stay.id)!.status).toBe("done");
  });
});

describe("booking_changed: two trips in one group", () => {
  it("a Hyderabad cancellation is taken by Hyderabad only", async () => {
    const v = await varkala();
    const h = await boot();
    await h.ops.set_route({ start: { place: "Bengaluru", date: "2026-12-04" }, stops: [{ place: "Hyderabad", nights: 1 }], end: { place: "Bengaluru", date: "2026-12-06" }, travellers: { adults: 3, children_ages: [6] } } as any, h.butler);
    await h.ops.add_booking({ kind: "flight", provider: "IndiGo", ref: "HYD111", travellers: ["Shiva"], source: "email",
      legs: [{ number: "6E 6012", from: "BLR", to: "HYD", depart_at: "2026-12-04T09:00", arrive_at: "2026-12-04T10:20" }] }, h.butler);
    await h.settled();
    const item = { ref: "<h@6e>#2026-12-04", match: ["<h@6e>", "HYD111", "6E 6012"], kind: "event", title: "Flight to Hyderabad", date: "2026-12-04", start_time: "09:00", cancelled: true };
    expect(await v.push([item])).toEqual({ taken: [], ignored: [item.ref] });
    expect(await h.push([item])).toEqual({ taken: [item.ref], ignored: [] });
    await h.settled(); await v.settled();
    expect(v.told()).toEqual([]);
    expect(h.told()).toHaveLength(1);
    expect((h.kit.sqlite.query("SELECT status FROM bookings WHERE ref = 'HYD111'").get() as any).status).toBe("cancelled");
  });
});

describe("the manifest takes Flock's receive call", () => {
  it("declares receives { op: booking_changed, kinds: [event] }, and the op is declared and answered", async () => {
    const { readFileSync } = await import("fs");
    const app = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    expect(app.receives).toEqual({ op: "booking_changed", kinds: ["event"] });
    expect(app.agentInterface.operations.map((o: { name: string }) => o.name)).toContain("booking_changed");
    const { OPERATION_NAMES } = await import("./agentOps");
    expect(OPERATION_NAMES).toContain("booking_changed");
  });
});
