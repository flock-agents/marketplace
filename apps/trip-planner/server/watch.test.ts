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
import { dueChecks, recordStatus, soonRoutine, watchRoutine } from "./watch";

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

describe("dueChecks", () => {
  it("due picks flights within 72h only", async () => {
    const { post, stops, bookings } = await boot();
    await post(flight("6E 1", "A1", "2026-12-10T07:59"));      // already left
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));      // in 1h
    await post(flight("6E 3", "A3", "2026-12-13T08:00"));      // exactly 72h
    await post(flight("6E 4", "A4", "2026-12-13T08:01"));      // just past 72h
    const due = dueChecks(stops(), bookings(), NOW);
    expect(due.map((d) => d.number).sort()).toEqual(["6E 2", "6E 3"]);
    expect(due.find((d) => d.number === "6E 2")).toMatchObject({ from: "BLR", to: "COK", depart_at: "2026-12-10T09:00", provider: "IndiGo", ref: "A2" });
  });
  it("due picks waitlisted and RAC trains only", async () => {
    const { post, stops, bookings } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    await post(train("12678", "P2", "2026-12-21T06:15", "RAC 4"));
    await post(train("12679", "P3", "2026-12-22T06:15", "CNF B2 34"));
    await post(train("12680", "P4", "2026-12-09T06:15", "WL 3"));   // already left
    const due = dueChecks(stops(), bookings(), NOW);
    expect(due.map((d) => d.number).sort()).toEqual(["12677", "12678"]);
    expect(due.find((d) => d.number === "12677")).toMatchObject({ seat_status: "WL 12", provider: "IRCTC", ref: "P1" });
  });
  it("cancelled bookings are never checked", async () => {
    const { post, stops, bookings, kit } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));
    await post({ kind: "flight", provider: "IndiGo", ref: "A2", travellers: ["Shiva"], source: "chat", status: "cancelled" });
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    kit.sqlite.exec(`UPDATE stops SET status='cancelled' WHERE number='12677'`);
    await post(flight("6E 5", "A5", "2026-12-11T09:00"));
    kit.sqlite.exec(`UPDATE bookings SET status='cancelled' WHERE ref='A5'`);
    expect(dueChecks(stops(), bookings(), NOW)).toEqual([]);
  });
});

describe("the trip-watch routine", () => {
  const spy = () => { const calls: [string, any][] = []; return { calls, ctx: { wakeAgent: async (m: string, d?: unknown) => { calls.push([m, d]); return { ok: true }; } } as any }; };
  it("nothing due wakes nobody", async () => {
    const { kit, post } = await boot();
    await post(flight("6E 4", "A4", "2026-12-20T08:01"));
    const { calls, ctx } = spy();
    await watchRoutine(kit, () => "/a/t/api", () => NOW)(ctx);
    expect(calls).toHaveLength(0);
  });
  it("due wakes once with all checks", async () => {
    const { kit, post } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    const { calls, ctx } = spy();
    await watchRoutine(kit, () => "/a/t/api", () => NOW)(ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("Bookings to check are below.");
    expect(calls[0][1].api).toBe("/a/t/api");
    expect(calls[0][1].checks.map((c: any) => c.number).sort()).toEqual(["12677", "6E 2"]);
  });

  it("the manifest routine carries the brief's exact prompt", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const routine = manifest.routines.find((r: any) => r.id === "trip-watch");
    expect(routine).toMatchObject({ handler: "trip-watch", executionMode: "app-relay", trigger: { type: "schedule", cron: "0 7 * * *" } });
    expect(routine.prompt).toBe("The trip watch found bookings to check (checks below). For each one, look up its current status on the airline's site or IRCTC (flight number and date, or PNR) and call record_status once with what you found; use status unknown if you cannot tell. If a reply has a say line, send it to the person word for word. Send nothing else.");
  });
});

describe("the trip-watch-soon routine", () => {
  const spy = () => { const calls: [string, any][] = []; return { calls, ctx: { wakeAgent: async (m: string, d?: unknown) => { calls.push([m, d]); return { ok: true }; } } as any }; };
  it("soon check picks flights 2 to 4 hours out", async () => {
    const { kit, post } = await boot();
    await post(flight("6E 1", "A1", "2026-12-10T09:00"));      // in 1h
    await post(flight("6E 2", "A2", "2026-12-10T10:00"));      // exactly 2h: not yet
    await post(flight("6E 3", "A3", "2026-12-10T10:01"));      // just past 2h
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));      // exactly 4h
    await post(flight("6E 5", "A5", "2026-12-10T12:01"));      // just past 4h
    await post(train("12677", "P1", "2026-12-10T11:00", "WL 12"));   // trains are the daily check's
    await post(flight("6E 6", "A6", "2026-12-10T11:00"));
    await post({ kind: "flight", provider: "IndiGo", ref: "A6", travellers: ["Shiva"], source: "chat", status: "cancelled" });
    const { calls, ctx } = spy();
    await soonRoutine(kit, () => "/a/t/api", () => NOW)(ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe("Bookings to check are below.");
    expect(calls[0][1].api).toBe("/a/t/api");
    expect(calls[0][1].checks.map((c: any) => c.number)).toEqual(["6E 3", "6E 4"]);
    expect(calls[0][1].checks[0]).toMatchObject({ from: "BLR", to: "COK", depart_at: "2026-12-10T10:01", provider: "IndiGo", ref: "A3" });
  });
  it("soon check skips a flight checked in the last 2 hours", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T11:00"));
    await post(flight("6E 3", "A3", "2026-12-10T11:30"));
    const at = Date.parse("2026-12-10T02:30:00Z");   // real time of the run
    const checkedAt = (id: string, iso: string) => kit.db.insert(status_checks).values({ stop_id: id, checked_at: iso, status: "on_time", changed: false, updated_by: "a1" }).run();
    checkedAt(stopOf("6E 2").id, "2026-12-10T01:00:00.000Z");   // 1.5h ago
    checkedAt(stopOf("6E 3").id, "2026-12-10T00:00:00.000Z");   // 2.5h ago
    const { calls, ctx } = spy();
    await soonRoutine(kit, () => "/a/t/api", () => NOW, () => at)(ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0][1].checks.map((c: any) => c.number)).toEqual(["6E 3"]);
  });
  it("soon check with nothing due wakes nobody", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 1", "A1", "2026-12-10T09:00"));
    await post(flight("6E 2", "A2", "2026-12-10T11:00"));
    recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "on_time" }, "a1", NOW);   // just checked
    const { calls, ctx } = spy();
    await soonRoutine(kit, () => "/a/t/api", () => NOW)(ctx);
    expect(calls).toHaveLength(0);
  });
  it("gate change is announced on the soon check", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T11:00"));
    const { calls, ctx } = spy();
    await soonRoutine(kit, () => "/a/t/api", () => NOW)(ctx);
    const [check] = calls[0][1].checks;
    const r = recordStatus(kit, { stop_id: check.stop_id, status: "on_time", depart_at: "2026-12-10T11:00", gate: "5" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 leaves from gate 5." });
    expect(stopOf("6E 2").id).toBe(check.stop_id);
  });
  it("the manifest carries the soon routine with the watch's prompt", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const watch = manifest.routines.find((r: any) => r.id === "trip-watch");
    const soon = manifest.routines.find((r: any) => r.id === "trip-watch-soon");
    expect(soon).toMatchObject({ handler: "trip-watch-soon", executionMode: "app-relay", trigger: { type: "schedule", cron: "5 * * * *" },
      description: "Every hour, checks any flight leaving in about 3 hours; wakes the agent only then." });
    expect(soon.prompt).toBe(watch.prompt);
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
  it("delay updates the stop and says it", async () => {
    const { kit, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T10:15", arrive_at: "2026-12-10T11:45" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK now leaves 10:15 (was 09:00)." });
    expect(stopOf("6E 2")).toMatchObject({ day: "2026-12-10", time: "10:15", end_time: "11:45", status: "changed" });
    expect(checks()[0].changed).toBe(true);
  });
  it("a delay into the next day names the day", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T21:00"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "rescheduled", depart_at: "2026-12-11T06:00" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK now leaves 11 Dec 06:00 (was 10 Dec 21:00)." });
    expect(stopOf("6E 2")).toMatchObject({ day: "2026-12-11", time: "06:00" });
  });
  it("cancel says it and marks the stop", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00"));
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "cancelled" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK on 10 Dec is cancelled." });
    expect(stopOf("6E 2").status).toBe("cancelled");
  });
  it("waitlist to confirmed says it", async () => {
    const { kit, post, stopOf } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    const r = recordStatus(kit, { stop_id: stopOf("12677").id, status: "on_time", seat_status: "CNF B2 34" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "Train 12677 on 20 Dec: now CNF B2 34 (was WL 12)." });
    expect(stopOf("12677").seat_status).toBe("CNF B2 34");
  });
  it("late arrival mentions check-in", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T09:00", "2026-12-10T10:30"));
    await post({ kind: "stay", provider: "Booking.com", ref: "S1", travellers: ["Shiva"], source: "chat", stay: { name: "Tea Valley Resort", address: "Munnar", check_in: "2026-12-10", check_out: "2026-12-12", check_in_time: "12:00" } });
    const r = recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T12:00", arrive_at: "2026-12-10T13:30" }, "a1", NOW);
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK now leaves 12:00 (was 09:00). Check-in at Tea Valley Resort is 12:00; tell them you'll be late?" });
  });
  it("a departure change without an arrival moves the arrival by as much", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T22:00", "2026-12-10T23:30"));
    recordStatus(kit, { stop_id: stopOf("6E 2").id, status: "delayed", depart_at: "2026-12-10T23:15" }, "a1", NOW);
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
    expect(r).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK now leaves 12:00 (was 09:00)." });
  });
  it("a gate beside a time change is said on a later check", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T12:00"));
    const id = stopOf("6E 2").id;
    const first = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "7" }, "a1", "2026-12-10T08:00");
    expect(first).toEqual({ ok: true, changed: true, say: "6E 2 BLR→COK now leaves 12:30 (was 12:00)." });
    const next = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "7" }, "a1", "2026-12-10T09:00");
    expect(next).toEqual({ ok: true, changed: true, say: "6E 2 leaves from gate 7." });
    const again = recordStatus(kit, { stop_id: id, status: "delayed", depart_at: "2026-12-10T12:30", gate: "7" }, "a1", "2026-12-10T10:00");
    expect(again).toEqual({ ok: true, changed: false });
  });
  it("gate alone only near departure", async () => {
    const { kit, post, stopOf, checks } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T15:00"));
    const id = stopOf("6E 2").id;
    const far = recordStatus(kit, { stop_id: id, status: "on_time", gate: "12" }, "a1", "2026-12-10T08:00");   // 7h before
    expect(far).toEqual({ ok: true, changed: false });
    const near = recordStatus(kit, { stop_id: id, status: "on_time", gate: "14" }, "a1", "2026-12-10T10:00");  // 5h before
    expect(near).toEqual({ ok: true, changed: true, say: "6E 2 leaves from gate 14." });
    const again = recordStatus(kit, { stop_id: id, status: "on_time", gate: "14" }, "a1", "2026-12-10T11:00");
    expect(again).toEqual({ ok: true, changed: false });
    expect(checks()).toHaveLength(3);
  });
  it("several changes in one call: one line, the most important", async () => {
    const { kit, post, stopOf } = await boot();
    await post(train("12677", "P1", "2026-12-20T06:15", "WL 12"));
    const r = recordStatus(kit, { stop_id: stopOf("12677").id, status: "delayed", depart_at: "2026-12-20T07:00", seat_status: "CNF B2 34" }, "a1", NOW) as any;
    expect(r.say).toBe("12677 SBC→ERS now leaves 07:00 (was 06:15).");
    // Only what was said is saved: the seat change is still news, so the next check says it.
    expect(stopOf("12677")).toMatchObject({ time: "07:00", seat_status: "WL 12" });
    const next = recordStatus(kit, { stop_id: stopOf("12677").id, status: "delayed", depart_at: "2026-12-20T07:00", seat_status: "CNF B2 34" }, "a1", NOW) as any;
    expect(next).toEqual({ ok: true, changed: true, say: "Train 12677 on 20 Dec: now CNF B2 34 (was WL 12)." });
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
