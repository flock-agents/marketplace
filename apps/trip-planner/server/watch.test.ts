import { describe, it, expect } from "bun:test";
import { mkdtempSync, readFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS, stops as stopsTable, bookings as bookingsTable, status_checks } from "./db/schema";
import { mountRoutes } from "./routes";
import { agentOps } from "./agentOps";
import { recordStatus } from "./watch";
import { dropOldLooks } from "./old-looks";

const boot = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-watch-")), apiUrl: null, token: null, agent: null } },
    { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  mountRoutes(hono, kit);
  const post = async (body: unknown) => (await (await hono.request("/api/bookings/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as any;
  const stops = () => kit.db.select().from(stopsTable).all();
  const bookings = () => kit.db.select().from(bookingsTable).all();
  const stopOf = (number: string) => stops().find((s) => s.number === number)!;
  const checks = () => kit.db.select().from(status_checks).all();
  return { hono, kit, post, stops, bookings, stopOf, checks };
};

const flight = (number: string, ref: string, depart_at: string, arrive_at?: string) => ({
  kind: "flight", provider: "IndiGo", ref, travellers: ["Shiva"], source: "chat",
  legs: [{ number, from: "BLR", to: "COK", depart_at, ...(arrive_at ? { arrive_at } : {}) }],
});
const train = (number: string, ref: string, depart_at: string, seat_status: string) => ({
  kind: "train", provider: "IRCTC", ref, travellers: ["Shiva"], source: "pnr",
  legs: [{ number, from: "SBC", to: "ERS", depart_at, seat_status }],
});
const NOW = "2026-12-10T08:00";

describe("no watch of its own: Flock looks bookings up", () => {
  it("the manifest drops trip-watch and keeps the trip's news", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    expect(manifest.routines.map((r: any) => r.id)).toEqual(["trip-news"]);
    expect(manifest.routines[0]).toMatchObject({ handler: "trip-news", executionMode: "app-relay", trigger: { type: "schedule", cron: "10 7 * * *" } });
  });
  it("the first start cancels the flight looks an older version armed, and nothing else", async () => {
    const keys = new Set(["soon:s1", "soon:s2", "search-deadline"]);
    await dropOldLooks({ list: async () => ({ ok: true, data: { jobs: [...keys].map((key) => ({ key })) } }), cancel: async (key) => keys.delete(key) });
    expect([...keys]).toEqual(["search-deadline"]);
    await dropOldLooks(undefined);
  });
});

describe("record_status", () => {
  it("same status is not a change", async () => {
    const { kit, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "on_time", depart_at: "2026-12-10T09:00" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: false });
    expect(checks()).toHaveLength(1);
    expect(checks()[0]).toMatchObject({ status: "on_time", changed: false, stop_id: stopOf("6E 2").id });
  });
  it("delay updates the stop and answers what changed, as facts", async () => {
    const { kit, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T10:15", arrive_at: "2026-12-10T11:45" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "time", leaves: "2026-12-10 10:15", was: "2026-12-10 09:00", arrives: "2026-12-10 11:45" }] });
    expect(stopOf("6E 2")).toMatchObject({ day: "2026-12-10", time: "10:15", end_time: "11:45", status: "changed" });
    expect(checks()[0].changed).toBe(true);
  });
  it("a delay into the next day names the day", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T21:00"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "rescheduled", depart_at: "2026-12-11T06:00" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "time", leaves: "2026-12-11 06:00", was: "2026-12-10 21:00" }] });
    expect(stopOf("6E 2")).toMatchObject({ day: "2026-12-11", time: "06:00" });
  });
  it("cancel answers it and marks the stop", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "cancelled" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "cancelled" }] });
    expect(stopOf("6E 2").status).toBe("cancelled");
  });
  it("waitlist to confirmed answers both seats", async () => {
    const { kit, post, stopOf } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    const r = recordStatus(kit, { stop_id: stopOf("12677").id, status: "on_time", seat_status: "CNF B2 34" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "12677", from: "SBC", to: "ERS", date: "2026-12-20" }, changes: [{ what: "seat", now: "CNF B2 34", was: "WL 12" }] });
    expect(stopOf("12677").seat_status).toBe("CNF B2 34");
  });
  it("late arrival mentions check-in", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    await post({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "chat", stay: { name: "Tea Valley Resort", address: "Munnar", check_in: "2026-12-10", check_out: "2026-12-12", check_in_time: "12:00" } });
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T12:00", arrive_at: "2026-12-10T13:30" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "time", leaves: "2026-12-10 12:00", was: "2026-12-10 09:00", arrives: "2026-12-10 13:30", late_for_check_in: { stay: "Tea Valley Resort", check_in: "12:00" } }] });
  });
  it("late for check-in by the delay alone says it is worked out", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    await post({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "chat", stay: { name: "Tea Valley Resort", address: "Munnar", check_in: "2026-12-10", check_out: "2026-12-12", check_in_time: "12:00" } });
    const r: any = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T12:00" }, "a1", NOW);
    expect(r.changes).toEqual([{ what: "time", leaves: "2026-12-10 12:00", was: "2026-12-10 09:00", late_for_check_in: { stay: "Tea Valley Resort", check_in: "12:00", if_the_flight_takes_as_long: true } }]);
  });
  it("a departure change without an arrival moves the arrival by as much", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T22:00", "2026-12-10T23:30"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T23:15" }, "a1", NOW);
    expect(r).toMatchObject({ changes: [{ what: "time", leaves: "2026-12-10 23:15", was: "2026-12-10 22:00" }] });
    expect(JSON.stringify(r)).not.toContain("arrives");   // the new arrival is the app's estimate, never handed over as reported
    expect(stopOf("6E 2")).toMatchObject({ day: "2026-12-10", time: "23:15", end_day: "2026-12-11", end_time: "00:45" });
  });
  it("a seat status written another way is not a change", async () => {
    const { kit, post, stopOf } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "CNF B2 34"));
    const r = recordStatus(kit, { stop_id: stopOf("12677").id, status: "on_time", seat_status: "cnf/b2-34" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: false });
    expect(stopOf("12677").seat_status).toBe("CNF B2 34");
  });
  it("an arrival already after check-in is no late-arrival alarm", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    await post({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "chat", stay: { name: "Tea Valley Resort", address: "Munnar", check_in: "2026-12-10", check_out: "2026-12-12", check_in_time: "10:00" } });
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T12:00" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "time", leaves: "2026-12-10 12:00", was: "2026-12-10 09:00" }] });
  });
  it("a gate beside a time change comes with it, once", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T12:00"));
    const id = stopOf("6E 2").id;
    const first = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "7" }, "a1", "2026-12-10T08:00");
    expect(first).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "time", leaves: "2026-12-10 12:30", was: "2026-12-10 12:00" }, { what: "gate", gate: "7" }] });
    const next = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "7" }, "a1", "2026-12-10T09:00");
    expect(next).toEqual({ ok: true, changed: false });
    const moved = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "9" }, "a1", "2026-12-10T10:00");
    expect(moved).toMatchObject({ changed: true, changes: [{ what: "gate", gate: "9" }] });
  });
  it("gate alone only near departure", async () => {
    const { kit, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T15:00"));
    const id = stopOf("6E 2").id;
    const far = recordStatus(kit, { stop_id: id, status: "on_time", gate: "12" }, "a1", "2026-12-10T08:00");   // 7h before
    expect(far).toEqual({ ok: true, changed: false });
    const near = recordStatus(kit, { stop_id: id, status: "on_time", gate: "14" }, "a1", "2026-12-10T10:00");  // 5h before
    expect(near).toEqual({ ok: true, changed: true, about: { journey: "6E 2", from: "BLR", to: "COK", date: "2026-12-10" }, changes: [{ what: "gate", gate: "14" }] });
    const again = recordStatus(kit, { stop_id: id, status: "on_time", gate: "14" }, "a1", "2026-12-10T11:00");
    expect(again).toEqual({ ok: true, changed: false });
    expect(checks()).toHaveLength(3);
  });
  it("several changes in one call: all of them, all saved, once", async () => {
    const { kit, post, stopOf } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    const r = recordStatus(kit, { stop_id: stopOf("12677").id, status: "delayed", depart_at: "2026-12-20T07:00", seat_status: "CNF B2 34" }, "a1", NOW) as any;
    expect(r).toMatchObject({ ok: true, changed: true, about: { journey: "12677" }, changes: [{ what: "time", leaves: "2026-12-20 07:00", was: "2026-12-20 06:15" }, { what: "seat", now: "CNF B2 34", was: "WL 12" }] });
    expect(stopOf("12677")).toMatchObject({ time: "07:00", seat_status: "CNF B2 34" });
    const again = recordStatus(kit, { stop_id: stopOf("12677").id, status: "delayed", depart_at: "2026-12-20T07:00", seat_status: "CNF B2 34" }, "a1", NOW) as any;
    expect(again).toEqual({ ok: true, changed: false });
  });
  it("a booking whose every stop is cancelled is cancelled", async () => {
    const { kit, post, stops, bookings } = await boot();
    await post({ kind: "flight", provider: "IndiGo", ref: "R2", travellers: ["Shiva"], source: "chat", legs: [
      { number: "6E 2", from: "BLR", to: "COK", depart_at: "2026-12-10T09:00" },
      { number: "6E 3", from: "COK", to: "BLR", depart_at: "2026-12-12T09:00" },
    ] });
    const [a, b] = stops();
    recordStatus(kit, { stop_id: a.id, status: "cancelled" }, "a1", NOW);
    expect(bookings()[0].status).toBe("booked");
    recordStatus(kit, { stop_id: b.id, status: "cancelled" }, "a1", NOW);
    expect(bookings()[0].status).toBe("cancelled");
  });
  it("watch cancellation sticks after a re-share", async () => {
    const { kit, post, stopOf, bookings } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));
    recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "cancelled" }, "a1", NOW);
    const r = await post(flight("6E 2", "A2", "2026-12-10T11:00"));
    expect(r).toMatchObject({ ok: true, said: "IndiGo A2 was cancelled; nothing changed." });
    expect(stopOf("6E 2")).toMatchObject({ status: "cancelled", time: "09:00" });
    expect(bookings()[0].status).toBe("cancelled");
  });
  it("re-sharing keeps a cancelled leg cancelled", async () => {
    const { kit, post, stopOf, bookings } = await boot();
    const legs = (first: string) => ({ kind: "flight", provider: "IndiGo", ref: "R3", travellers: ["Shiva"], source: "chat", legs: [
      { number: "6E 2", from: "BLR", to: "COK", depart_at: first },
      { number: "6E 3", from: "COK", to: "BLR", depart_at: "2026-12-12T09:00" },
    ] });
    await post(legs("2026-12-10T09:00"));
    recordStatus(kit, { stop_id: stopOf("6E 3").id, status: "cancelled" }, "a1", NOW);
    const r = await post(legs("2026-12-10T10:00"));
    expect(r.ok).toBe(true);
    expect(stopOf("6E 2")).toMatchObject({ time: "10:00", status: "changed" });
    expect(stopOf("6E 3")).toMatchObject({ time: "09:00", status: "cancelled" });
    expect(bookings()[0].status).toBe("changed");
  });
  it("an unknown stop is refused through the route and the operation", async () => {
    const { hono, checks } = await boot();
    const r = await hono.request("/api/status", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ stop_id: "nope", status: "on_time" }) });
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).ok).toBe(false);
    const op = await agentOps(() => hono).record_status({ stop_id: "nope", status: "on_time" } as any, { agentId: "a1" } as any) as any;
    expect(op.code).toBe("APP_REFUSED");
    expect(op.error).toBe("That check is no longer on this trip; skip it.");
    expect(op.error).not.toContain("nope");
    expect(checks()).toHaveLength(0);
  });
  it("a refusal is for the agent, never the person: the operation and the guide say so", async () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const op = manifest.agentInterface.operations.find((o: any) => o.name === "record_status");
    const rule = "A refusal is for you: fix the call or skip that check; never send it to the person.";
    expect(op.description).toContain(rule);
    expect(readFileSync(join(import.meta.dir, "agent-guide.md"), "utf8")).toContain(rule);
  });
  it("record_status through the operation records the check", async () => {
    const { hono, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2099-12-10T09:00"));
    const op = await agentOps(() => hono).record_status({ stop_id: stopOf("6E 2").id, status: "unknown" } as any, { agentId: "a1" } as any) as any;
    expect(op).toEqual({ ok: true, changed: false });
    expect(checks()).toHaveLength(1);
  });
});
