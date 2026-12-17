import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { agentOps, OPERATION_NAMES } from "./agentOps";
import { dMon, weekdayDMon } from "./format";
import { seed } from "./db/seed";

const boot = async (opts: { seeded?: boolean } = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-bookings-")), apiUrl: null, token: null, agent: null } },
    { schema, ...(opts.seeded ? { seed } : {}), settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  const post = async (body: unknown, headers: Record<string, string> = {}) => { const r = await hono.request("/api/bookings/import", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json() as any }; };
  const stops = async () => (await (await hono.request("/api/_data/stops?limit=100")).json() as any).rows as any[];
  return { hono, kit, post, stops };
};

const flight = (over: Record<string, unknown> = {}) => ({
  kind: "flight", provider: "IndiGo", ref: "ABC123", travellers: ["Shiva", "Ankita"], source: "chat",
  legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T07:05", arrive_at: "2026-12-12T08:30" }], ...over,
});

describe("add_booking", () => {
  it("adds a flight with its stop", async () => {
    const { post, stops } = await boot();
    const r = await post(flight());
    expect(r.status).toBe(200);
    expect(r.json.said).toBe("Added 6E 461 BLR→COK, 12 Dec 07:05 (PNR ABC123) for Shiva, Ankita.");
    const rows = await stops();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "flight", day: "2026-12-12", time: "07:05", end_day: "2026-12-12", end_time: "08:30", title: "6E 461 BLR → COK", place: "BLR", to_place: "COK", coord: "none", status: "planned", booking_id: r.json.booking_id });
  });
  it("adds a stay as one stop over its nights", async () => {
    const { post, stops } = await boot();
    const r = await post({ kind: "stay", provider: "Booking.com", ref: "s99", travellers: ["Shiva"], source: "email",
      stay: { name: "Tea Valley Resort", address: "Top Station Road, Munnar", check_in: "2026-12-18", check_out: "2026-12-21", check_in_time: "14:00" } });
    expect(r.json.said).toBe("Added Tea Valley Resort, 18 Dec–21 Dec (ref S99).");
    const rows = await stops();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "stay", day: "2026-12-18", end_day: "2026-12-21", time: "14:00", title: "Tea Valley Resort", place: "Top Station Road, Munnar" });
  });
  it("same ref twice updates, never duplicates", async () => {
    const { post, stops, hono } = await boot();
    const first = await post(flight());
    const same = await post(flight());
    expect(same.json.said.startsWith("Updated")).toBe(true);
    expect((await stops())[0].status).toBe("planned");
    const second = await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T09:20", arrive_at: "2026-12-12T10:45" }] }));
    expect(second.json.booking_id).toBe(first.json.booking_id);
    expect(second.json.said).toBe("Updated 6E 461 BLR→COK, 12 Dec 09:20 (PNR ABC123) for Shiva, Ankita.");
    const rows = await stops();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "changed", time: "09:20" });
    expect((await hono.request("/api/_data/bookings")).status).toBe(404);
  });
  it("ref matching ignores case and provider case", async () => {
    const { post, stops } = await boot();
    const a = await post(flight());
    const b = await post(flight({ provider: "indigo", ref: "abc123" }));
    expect(b.json.booking_id).toBe(a.json.booking_id);
    expect(await stops()).toHaveLength(1);
  });
  it("cancel marks stops", async () => {
    const { post, stops } = await boot();
    await post(flight());
    const r = await post(flight({ status: "cancelled", legs: undefined }));
    expect(r.json.said).toBe("Marked IndiGo ABC123 cancelled.");
    const rows = await stops();
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("cancelled");
  });
  it("re-sharing a cancelled booking keeps it cancelled", async () => {
    const { post, stops, kit } = await boot();
    await post(flight());
    await post(flight({ status: "cancelled", legs: undefined }));
    const r = await post(flight({ provider: "indigo", ref: "abc123", legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T09:20" }] }));
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, said: "IndiGo ABC123 was cancelled; nothing changed." });
    const rows = await stops();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "cancelled", time: "07:05" });
    const changed = await post(flight({ status: "changed" }));
    expect(changed.json.said).toBe("IndiGo ABC123 was cancelled; nothing changed.");
    expect(kit.sqlite.query("SELECT status FROM bookings").all()).toEqual([{ status: "cancelled" }]);
    // A different reference is a new booking.
    const other = await post(flight({ ref: "XYZ789" }));
    expect(other.json.said).toStartWith("Added ");
    expect((await stops()).map((s) => s.status).sort()).toEqual(["cancelled", "planned"]);
  });
  it("refuses a flight with no legs", async () => {
    const { post, stops } = await boot();
    const r = await post(flight({ legs: undefined }));
    expect(r.status).toBe(400);
    expect(r.json.ok).toBe(false);
    expect(r.json.say).toContain("departure");
    expect(await stops()).toHaveLength(0);
  });
  it("names the leg whose departure time is missing", async () => {
    const { post } = await boot();
    const r = await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "tomorrow" }] }));
    expect(r.json.say).toBe("I need the departure time for 6E 461 as YYYY-MM-DDTHH:MM.");
  });
  it("sets destination from the first stay", async () => {
    const { post, kit } = await boot();
    await post({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "chat", stay: { name: "Tea Valley", address: "Top Station Road, Munnar", check_in: "2026-12-18", check_out: "2026-12-20" } });
    expect(kit.settings.get("destination")).toBe("Munnar");
    await post(flight({ ref: "ZZZ999" }));
    expect(kit.settings.get("destination")).toBe("Munnar");
  });
  it("bookings are not writable through _data", async () => {
    const { hono } = await boot();
    const r = await hono.request("/api/_data/bookings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: "x", ref: "y", key: "x:Y" }) });
    expect(r.status).toBe(404);
  });
  it("the add_booking operation goes through the route; guide returns the guide", async () => {
    const { hono, stops } = await boot();
    const ops = agentOps(() => hono);
    expect(OPERATION_NAMES.sort()).toEqual(["activity_booked", "add_booking", "add_candidates", "add_details", "add_stay_details", "apply_setup", "booking_changed", "change_route", "changes_since", "compare_stays", "find", "get_route", "guide", "options", "record_status", "row_booked", "row_dates", "search", "set_brief", "set_route", "set_trip_name", "setup_confirm", "setup_skip", "status", "suggest_activities"]);
    const r = await ops.add_booking(flight() as any, { agentId: "a1" } as any) as any;
    expect(r.said).toStartWith("Added 6E 461");
    expect(await stops()).toHaveLength(1);
    expect(((await ops.guide({}, {} as any)) as any).guide).toContain("add_booking");
  });
  it("legs of an other booking become transit stops", async () => {
    const { post, stops } = await boot();
    const r = await post(flight({ kind: "other", provider: "Cab Co", ref: "C1", legs: [{ from: "COK", to: "Munnar", depart_at: "2026-12-18T08:30" }] }));
    expect(r.status).toBe(200);
    expect((await stops())[0].kind).toBe("transit");
  });
  it("refuses dates and times that do not exist", async () => {
    const { post, stops } = await boot();
    const r = await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-13-45T25:99" }] }));
    expect(r.status).toBe(400);
    expect(r.json.say).toBe("I need the departure time for 6E 461 as YYYY-MM-DDTHH:MM.");
    const s = await post({ kind: "stay", provider: "H", ref: "R", travellers: ["A"], source: "chat", stay: { name: "H", check_in: "2026-02-30", check_out: "2026-03-02" } });
    expect(s.json.say).toBe("I need the check-in date as YYYY-MM-DD.");
    expect(await stops()).toHaveLength(0);
  });
  it("cancelling a booking it does not have is refused", async () => {
    const { post } = await boot();
    const r = await post(flight({ status: "cancelled", legs: undefined }));
    expect(r.status).toBe(400);
    expect(r.json.say).toBe("I have no booking IndiGo ABC123 to cancel.");
  });
  it("an unchanged place keeps its pin through an update", async () => {
    const { post, stops, kit } = await boot();
    await post(flight());
    const row = (await stops())[0];
    kit.sqlite.exec(`UPDATE stops SET lat=12.95, lng=77.66, coord='exact' WHERE id='${row.id}'`);
    await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T09:20" }] }));
    const after = (await stops())[0];
    expect(after).toMatchObject({ lat: 12.95, lng: 77.66, coord: "exact", time: "09:20", status: "changed" });
  });
  it("a refusal through the operation is an error carrying the say line", async () => {
    const { hono } = await boot();
    const ops = agentOps(() => hono);
    const r = await ops.add_booking(flight({ legs: undefined }) as any, { agentId: "a1" } as any) as any;
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toContain("departure");
    expect(r.error).not.toBe("refused");
  });
  it("re-sharing keeps the stop ids, and a note set on a stop survives", async () => {
    const { post, stops, hono } = await boot();
    await post(flight());
    const before = (await stops())[0];
    const patched = await hono.request(`/api/_data/stops/${before.id}`, { method: "PATCH", headers: { "Content-Type": "application/json", "x-flock-user": "owner", "x-flock-app-level": "data" }, body: JSON.stringify({ note: "Window seat asked" }) });
    expect(patched.status).toBe(200);
    await post(flight());
    const after = await stops();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, note: "Window seat asked", status: "planned", title: "6E 461 BLR → COK" });
  });
  it("a changed time keeps the stop id and marks it changed", async () => {
    const { post, stops } = await boot();
    await post(flight());
    const before = (await stops())[0];
    await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T09:20", arrive_at: "2026-12-12T10:45" }] }));
    const after = await stops();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: before.id, time: "09:20", end_time: "10:45", status: "changed" });
  });
  it("a title the person edited is kept while the route is the same", async () => {
    const { post, stops, hono } = await boot();
    await post(flight());
    const id = (await stops())[0].id;
    await hono.request(`/api/_data/stops/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", "x-flock-user": "owner", "x-flock-app-level": "data" }, body: JSON.stringify({ title: "Morning flight to Kochi" }) });
    await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T09:20" }] }));
    expect((await stops())[0]).toMatchObject({ id, title: "Morning flight to Kochi" });
    await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "TRV", depart_at: "2026-12-12T09:20" }] }));
    expect((await stops())[0]).toMatchObject({ id, title: "6E 461 BLR → TRV", to_place: "TRV" });
  });
  it("the same flight number on a new route keeps its stop but loses its pin; an added leg is inserted and a dropped one removed", async () => {
    const { post, stops, kit } = await boot();
    await post(flight({ legs: [
      { number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T07:05" },
      { number: "6E 462", from: "COK", to: "BLR", depart_at: "2026-12-22T18:00" },
    ] }));
    const [a, b] = (await stops()).sort((x, y) => x.day.localeCompare(y.day));
    kit.sqlite.exec(`UPDATE stops SET lat=1, lng=2, to_lat=3, to_lng=4, coord='exact'`);
    kit.db.insert(schema.status_checks).values({ stop_id: b.id, booking_id: b.booking_id, status: "on_time" }).run();
    await post(flight({ legs: [
      { number: "6E 461", from: "BLR", to: "TRV", depart_at: "2026-12-12T07:05" },
      { number: "6E 999", from: "TRV", to: "BLR", depart_at: "2026-12-23T18:00" },
      { number: "6E 100", from: "BLR", to: "DEL", depart_at: "2026-12-24T18:00" },
    ] }));
    const after = (await stops()).sort((x, y) => x.day.localeCompare(y.day));
    expect(after).toHaveLength(3);
    expect(after[0]).toMatchObject({ id: a.id, to_place: "TRV", coord: "exact" });   // the start pin stays; only the new destination is asked
    expect(after.map((s) => s.number)).toEqual(["6E 461", "6E 999", "6E 100"]);
    expect(after.some((s) => s.id === b.id)).toBe(false);
    expect(after[0]).toMatchObject({ lat: 1, lng: 2, to_lat: null, to_lng: null });
    expect(kit.sqlite.query("SELECT count(*) AS n FROM status_checks").get()).toEqual({ n: 0 });
  });
  it("a stay update keeps its stop and its pin when the place is the same", async () => {
    const { post, stops, kit } = await boot();
    const stay = (check_out: string) => ({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "email",
      stay: { name: "Tea Valley Resort", address: "Top Station Road, Munnar", check_in: "2026-12-18", check_out } });
    await post(stay("2026-12-21"));
    const id = (await stops())[0].id;
    kit.sqlite.exec(`UPDATE stops SET lat=1, lng=2, coord='exact'`);
    await post(stay("2026-12-22"));
    expect(await stops()).toHaveLength(1);
    expect((await stops())[0]).toMatchObject({ id, end_day: "2026-12-22", status: "changed", lat: 1, lng: 2, coord: "exact" });
  });
  it("refuses a check-out on or before the check-in", async () => {
    const { post, stops } = await boot();
    for (const check_out of ["2026-12-18", "2026-12-17"]) {
      const r = await post({ kind: "stay", provider: "H", ref: "R", travellers: ["A"], source: "chat", stay: { name: "Tea Valley", check_in: "2026-12-18", check_out } });
      expect(r.status).toBe(400);
      expect(r.json.say).toBe("The check-out date must be after the check-in date.");
    }
    expect(await stops()).toHaveLength(0);
  });
  it("refuses an arrival before the departure", async () => {
    const { post, stops } = await boot();
    const r = await post(flight({ kind: "train", provider: "IRCTC", legs: [{ number: "12677", from: "SBC", to: "ERS", depart_at: "2026-12-12T07:05", arrive_at: "2026-12-12T06:00" }] }));
    expect(r.status).toBe(400);
    expect(r.json.say).toBe("The arrival for 12677 is before its departure: I need the right arrival time.");
    const f = await post(flight({ legs: [{ number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T07:05", arrive_at: "2026-12-10T08:30" }] }));
    expect(f.json.say).toBe("The arrival for 6E 461 is before its departure: I need the right arrival time.");
    expect(await stops()).toHaveLength(0);
  });
  it("a flight may land at an earlier local time than it left (crossing time zones)", async () => {
    const { post } = await boot();
    const r = await post(flight({ provider: "ANA", ref: "NH1", legs: [{ number: "NH 6", from: "HND", to: "LAX", depart_at: "2026-12-12T17:00", arrive_at: "2026-12-12T10:30" }] }));
    expect(r.status).toBe(200);
  });
  it("the first real booking clears the sample trip; the itinerary flags samples until then", async () => {
    const { post, hono } = await boot({ seeded: true });
    const itinerary = async () => ((await (await hono.request("/api/itinerary")).json()) as any).days.flatMap((d: any) => d.stops) as any[];
    const before = await itinerary();
    expect(before.length).toBeGreaterThanOrEqual(6);
    expect(before.every((s) => s._sample === true)).toBe(true);
    const r = await post(flight(), { "x-flock-agent": "a1" });
    expect(r.status).toBe(200);
    const after = await itinerary();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ title: "6E 461 BLR → COK" });
    expect(after[0]._sample).toBeUndefined();
  });
  it("formats dates as D Mon", () => { expect(dMon("2026-12-02")).toBe("2 Dec"); });
  it("formats a day header as Weekday D Mon, with no time zone drift", () => {
    expect(weekdayDMon("2026-12-12")).toBe("Saturday 12 Dec");
    expect(weekdayDMon("2026-12-02")).toBe("Wednesday 2 Dec");
    expect(weekdayDMon("2027-01-01")).toBe("Friday 1 Jan");
  });
});

describe("bookings page routes", () => {
  const stay = { kind: "stay", provider: "Booking.com", ref: "S99", travellers: ["Shiva"], source: "email",
    stay: { name: "Tea Valley Resort", address: "Top Station Road, Munnar", check_in: "2026-12-18", check_out: "2026-12-21" } };
  it("lists bookings with their stops", async () => {
    const { hono, post } = await boot();
    const f = await post(flight({ legs: [
      { number: "6E 461", from: "BLR", to: "COK", depart_at: "2026-12-12T07:05", arrive_at: "2026-12-12T08:30" },
      { number: "6E 462", from: "COK", to: "BLR", depart_at: "2026-12-22T18:00", arrive_at: "2026-12-22T19:10" },
    ] }));
    const s = await post(stay);
    const r = await hono.request("/api/bookings");
    expect(r.status).toBe(200);
    const list = (await r.json() as any).bookings as any[];
    expect(list.map((b) => b.id)).toEqual([f.json.booking_id, s.json.booking_id]);
    expect(list[0]).toMatchObject({ provider: "IndiGo", ref: "ABC123", status: "booked", kind: "flight", travellers: ["Shiva", "Ankita"] });
    expect(list[0].stops.map((x: any) => x.title)).toEqual(["6E 461 BLR → COK", "6E 462 COK → BLR"]);
    expect(list[1].stops).toHaveLength(1);
    expect(list[1].stops[0]).toMatchObject({ kind: "stay", title: "Tea Valley Resort" });
  });
  it("remove deletes booking and stops", async () => {
    const { hono, kit, post, stops } = await boot();
    const f = await post(flight());
    const s = await post(stay);
    const flightStop = (await stops()).find((x) => x.booking_id === f.json.booking_id)!;
    kit.db.insert(schema.status_checks).values({ stop_id: flightStop.id, booking_id: f.json.booking_id, status: "on_time" }).run();
    const seen: any[] = [];
    const emit = kit.emitChange.bind(kit);
    (kit as any).emitChange = (...a: any[]) => { seen.push(a); return (emit as any)(...a); };
    const r = await hono.request(`/api/bookings/${f.json.booking_id}`, { method: "DELETE" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).ok).toBe(true);
    const left = await stops();
    expect(left).toHaveLength(1);
    expect(left[0].booking_id).toBe(s.json.booking_id);
    const list = ((await (await hono.request("/api/bookings")).json()) as any).bookings as any[];
    expect(list.map((b) => b.id)).toEqual([s.json.booking_id]);
    expect(kit.sqlite.query("SELECT count(*) AS n FROM status_checks").get()).toEqual({ n: 0 });
    expect(seen.some((a) => a[0] === "stops" && a[1] === flightStop.id && a[2] === "delete")).toBe(true);
    const again = await hono.request(`/api/bookings/${f.json.booking_id}`, { method: "DELETE" });
    expect(again.status).toBe(404);
    expect(((await again.json()) as any)).toEqual({ ok: false, say: "I have no such booking to remove." });
  });
});
