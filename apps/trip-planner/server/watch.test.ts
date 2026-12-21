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
import { dueChecks, instantOf, recordStatus, soonDue, watchRoutine } from "./watch";
import { SOON_JOB, soonKey, soonWatch } from "./watch-soon";
import { ROUTINE_OFF_CODE } from "@flock/app-sdk";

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

  it("the routine's prompt takes what is new as facts, and leaves the telling to the agent (owner 2026-12-21)", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const routine = manifest.routines.find((r: any) => r.id === "trip-watch");
    expect(routine).toMatchObject({ handler: "trip-watch", executionMode: "app-relay", trigger: { type: "schedule", cron: "0 7 * * *" } });
    for (const t of ["checks below, bookings to look up", "call record_status once", "whether to tell them, what and how is yours to decide", "names, dates, times and prices stay exactly as given", "reply exactly NOTHING_NEW"])
      expect(routine.prompt, t).toContain(t);
    expect(manifest.chat).toEqual({ placement: "side" });   // the app posts nothing itself
    const texts = [routine.prompt, manifest.agentInterface.instructions, ...manifest.agentInterface.operations.map((o: any) => o.description), ...manifest.agentInterface.intents.map((i: any) => i.instructions), readFileSync(join(import.meta.dir, "agent-guide.md"), "utf8")];
    for (const t of texts) expect(t).not.toMatch(/word for word|say line|said line|one short line/i);
    expect(manifest.agentInterface.intents.map((i: any) => i.name)).not.toContain("tell-person");
  });
});

describe("the soon checks", () => {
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
    const due = soonDue(kit, NOW, Date.now());
    expect(due.map((c) => c.number)).toEqual(["6E 3", "6E 4"]);
    expect(due[0]).toMatchObject({ from: "BLR", to: "COK", depart_at: "2026-12-10T10:01", provider: "IndiGo", ref: "A3" });
  });
  it("soon check skips a flight checked in the last 2 hours", async () => {
    const { kit, post, stopOf } = await boot();
    await post(flight("6E 2", "A2", "2026-12-10T11:00"));
    await post(flight("6E 3", "A3", "2026-12-10T11:30"));
    const at = Date.parse("2026-12-10T02:30:00Z");   // real time of the run
    const checkedAt = (id: string, iso: string) => kit.db.insert(status_checks).values({ stop_id: id, checked_at: iso, status: "on_time", changed: false, updated_by: "a1" }).run();
    checkedAt(stopOf("6E 2").id, "2026-12-10T01:00:00.000Z");   // 1.5h ago
    checkedAt(stopOf("6E 3").id, "2026-12-10T00:00:00.000Z");   // 2.5h ago
    expect(soonDue(kit, NOW, at).map((c) => c.number)).toEqual(["6E 3"]);
  });
  it("a local time is read in the trip's time zone", () => {
    expect(instantOf("2026-12-10T09:00", "Asia/Kolkata")).toBe("2026-12-10T03:30:00.000Z");
    expect(instantOf("2026-07-01T09:00", "Europe/Paris")).toBe("2026-07-01T07:00:00.000Z");
    expect(instantOf("2026-12-01T09:00", "Europe/Paris")).toBe("2026-12-01T08:00:00.000Z");
  });
});

describe("the soon look: one job per flight, 3 hours before it leaves", () => {
  const fakeJobs = () => {
    const jobs = new Map<string, { handler: string; at?: string; payload?: unknown }>();
    return {
      jobs,
      api: {
        schedule: async (key: string, j: { handler: string; at?: string; payload?: unknown }) => { jobs.set(key, j); return { ok: true as const, data: { nextAt: j.at! } }; },
        cancel: async (key: string) => ({ ok: true as const, data: { cancelled: jobs.delete(key) } }),
        list: async () => ({ ok: true as const, data: { jobs: [...jobs].map(([key, j]) => ({ key, handler: j.handler, nextAt: j.at!, pending: false })), subscriptions: [] } }),
      },
    };
  };
  const memory = () => { let v: unknown = null; return { get: <T>() => v as T | null, set: (x: unknown) => { v = x; } }; };
  // The real clock at the trip's local `now` (the default zone, Asia/Kolkata).
  const setup = async (now = NOW, inCore?: () => Promise<boolean>) => {
    const t = await boot();
    const fake = fakeJobs();
    const soon = soonWatch({ kit: t.kit, jobs: fake.api, store: memory(), api: () => "/a/t/api", now: () => now, inCore,
      clock: () => Date.parse(instantOf(now, "Asia/Kolkata")) });
    const wakes: [string, string, any][] = [];
    const ctx = { platform: { routines: { wake: async (id: string, m: string, d: unknown) => { wakes.push([id, m, d]); return { ok: true }; } } } } as any;
    const keys = () => [...fake.jobs.keys()].sort();
    return { ...t, ...fake, soon, wakes, ctx, keys };
  };
  const settle = () => new Promise((r) => setTimeout(r, 20));

  it("arms the looks before trip-watch has ever run here (the switch is on until the owner turns it off)", async () => {
    const { post, soon, keys, stopOf } = await setup();
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await soon.rearm();
    expect(keys()).toEqual([soonKey(stopOf("6E 4").id)]);
  });

  it("the daily run arms each booked flight 3 hours before it leaves, in the trip's time zone", async () => {
    const { post, soon, jobs, keys, stopOf } = await setup();
    await post(flight("6E 1", "A1", "2026-12-10T09:30"));      // in 1.5h: too close to look
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await post(flight("6E 9", "A9", "2026-12-20T18:00"));
    await post(train("12677", "P1", "2026-12-10T13:00", "WL 12"));
    await post(flight("6E 6", "A6", "2026-12-10T13:00"));
    await post({ kind: "flight", provider: "IndiGo", ref: "A6", travellers: ["Shiva"], source: "chat", status: "cancelled" });
    await soon.watchRan();
    expect(keys()).toEqual([soonKey(stopOf("6E 4").id), soonKey(stopOf("6E 9").id)].sort());
    expect(jobs.get(soonKey(stopOf("6E 4").id))).toEqual({ handler: SOON_JOB, at: "2026-12-10T03:30:00.000Z", payload: { stop_id: stopOf("6E 4").id } });
    expect(jobs.get(soonKey(stopOf("6E 9").id))!.at).toBe("2026-12-20T09:30:00.000Z");
  });

  it("a moved flight's job moves, and a cancelled or removed one's is cancelled, on the change itself", async () => {
    const { hono, post, soon, jobs, keys, stopOf, bookings } = await setup();
    soon.followChanges();
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await post(flight("6E 5", "A5", "2026-12-11T12:00"));
    await soon.watchRan();
    const id4 = stopOf("6E 4").id;
    await post(flight("6E 4", "A4", "2026-12-10T14:00"));
    await settle();
    expect(stopOf("6E 4").id).toBe(id4);
    expect(jobs.get(soonKey(id4))!.at).toBe("2026-12-10T05:30:00.000Z");
    await post({ kind: "flight", provider: "IndiGo", ref: "A4", travellers: ["Shiva"], source: "chat", status: "cancelled" });
    await settle();
    expect(keys()).toEqual([soonKey(stopOf("6E 5").id)]);
    const b5 = bookings().find((b) => b.ref === "A5")!;
    await hono.request(`/api/bookings/${b5.id}`, { method: "DELETE" });
    await settle();
    expect(keys()).toEqual([]);
  });

  it("the owner turning trip-watch off cancels the looks; on again re-arms them", async () => {
    const { post, soon, keys, stopOf } = await setup();
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await soon.watchRan();
    await soon.switched([]);
    expect(keys()).toEqual([]);
    await soon.switched(undefined);   // the platform said nothing: the switch stays as it was
    expect(keys()).toEqual([]);
    await soon.switched(["trip-watch"]);
    expect(keys()).toEqual([soonKey(stopOf("6E 4").id)]);
  });

  it("the job looks its one flight up through the trip-watch routine", async () => {
    const { post, soon, ctx, wakes, stopOf, jobs } = await setup("2026-12-10T08:30");
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await post(flight("6E 5", "A5", "2026-12-10T12:30"));
    await soon.watchRan();
    const id4 = stopOf("6E 4").id;
    await soon.look(ctx, { kind: "job", key: soonKey(id4), handler: SOON_JOB, dueAt: jobs.get(soonKey(id4))!.at!, payload: { stop_id: id4 } });
    expect(wakes).toHaveLength(1);
    expect(wakes[0][0]).toBe("trip-watch");
    expect(wakes[0][1]).toBe("Bookings to check are below.");
    expect(wakes[0][2]).toMatchObject({ api: "/a/t/api", checks: [{ stop_id: id4, number: "6E 4", depart_at: "2026-12-10T12:00" }] });
    expect(wakes[0][2].checks).toHaveLength(1);
  });

  it("the job does nothing for a flight looked up lately, gone, or while the watch is off", async () => {
    const { kit, post, soon, ctx, wakes, stopOf } = await setup("2026-12-10T08:30");
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await soon.watchRan();
    const id4 = stopOf("6E 4").id;
    const item = { kind: "job" as const, key: soonKey(id4), handler: SOON_JOB, dueAt: "", payload: { stop_id: id4 } };
    await soon.look(ctx, { ...item, payload: { stop_id: "gone" } });
    expect(wakes).toHaveLength(0);
    await soon.switched([]);
    await soon.look(ctx, item);
    expect(wakes).toHaveLength(0);
    await soon.switched(["trip-watch"]);
    recordStatus(kit, { stop_id: id4, status: "on_time" }, "a1", "2026-12-10T09:00");
    await soon.look(ctx, item);
    expect(wakes).toHaveLength(0);
  });

  it("a flight looked up lately is not armed again: a change or the daily run after its look wakes nobody", async () => {
    const { kit, post, soon, jobs, keys, stopOf, api } = await setup("2026-12-10T09:30");
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));      // look at 09:00: passed, though it leaves in 2.5h
    recordStatus(kit, { stop_id: stopOf("6E 4").id, status: "on_time" }, "a1", "2026-12-10T09:05");   // its look ran
    await soon.watchRan();
    expect(keys()).toEqual([]);
    // Still armed for its time (due, not yet run): kept as it is, not moved.
    const key = soonKey(stopOf("6E 4").id);
    await api.schedule(key, { handler: SOON_JOB, at: "2026-12-10T03:30:00.000Z", payload: { stop_id: stopOf("6E 4").id } });
    await soon.rearm();
    expect(jobs.get(key)!.at).toBe("2026-12-10T03:30:00.000Z");
  });

  it("a flight added 2 to 3 hours before it leaves is looked up once, now; not one leaving within 2 hours", async () => {
    const { post, soon, jobs, keys, stopOf } = await setup("2026-12-10T09:30");
    await soon.watchRan();
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));      // look at 09:00: passed, never looked up
    await post(flight("6E 1", "A1", "2026-12-10T11:00"));      // leaves in 1.5h: too close
    await soon.rearm();
    expect(keys()).toEqual([soonKey(stopOf("6E 4").id)]);
    expect(jobs.get(soonKey(stopOf("6E 4").id))!.at).toBe("2026-12-10T03:30:00.000Z");
  });

  it("a late flight woken for is not armed again before the agent records its check", async () => {
    const { post, soon, jobs, keys, stopOf, ctx, wakes } = await setup("2026-12-10T09:30");
    await soon.watchRan();
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));      // look at 09:00: passed, never looked up
    await soon.rearm();
    const key = soonKey(stopOf("6E 4").id);
    const item = { kind: "job" as const, key, handler: SOON_JOB, dueAt: jobs.get(key)!.at!, payload: { stop_id: stopOf("6E 4").id } };
    jobs.delete(key);                                           // Flock ran the one-off job
    await soon.look(ctx, item);
    expect(wakes).toHaveLength(1);
    await soon.rearm();                                         // a change or the daily run, no check recorded yet
    expect(keys()).toEqual([]);
  });

  it("a flight moved after its job was armed is looked up once at its new look time, even one already passed", async () => {
    const { post, soon, jobs, stopOf } = await setup("2026-12-10T09:30");
    await post(flight("6E 4", "A4", "2026-12-10T15:00"));
    await soon.watchRan();
    const key = soonKey(stopOf("6E 4").id);
    expect(jobs.get(key)!.at).toBe("2026-12-10T06:30:00.000Z");
    await post(flight("6E 4", "A4", "2026-12-10T11:45"));     // look at 08:45: passed
    await soon.rearm();
    expect(jobs.get(key)!.at).toBe("2026-12-10T03:15:00.000Z");
  });

  it("Flock refusing the wake because trip-watch is off or paused turns the watch off and cancels the looks", async () => {
    const { post, soon, keys, stopOf } = await setup("2026-12-10T08:30");
    await post(flight("6E 4", "A4", "2026-12-10T12:00"));
    await post(flight("6E 5", "A5", "2026-12-11T12:00"));
    await soon.watchRan();
    expect(keys()).toHaveLength(2);
    const refused = { platform: { routines: { wake: async () => ({ ok: false, status: 404, code: ROUTINE_OFF_CODE, reason: "platform 404: off" }) } } } as any;
    const id4 = stopOf("6E 4").id;
    await soon.look(refused, { kind: "job", key: soonKey(id4), handler: SOON_JOB, dueAt: "", payload: { stop_id: id4 } });
    expect(keys()).toEqual([]);
    await soon.rearm();
    expect(keys()).toEqual([]);
    // Any other refusal is the run's failure (logged by the SDK), and the switch stays as it was.
    await soon.watchRan();
    const down = { platform: { routines: { wake: async () => ({ ok: false, status: 503, reason: "platform 503" }) } } } as any;
    await expect(soon.look(down, { kind: "job", key: soonKey(id4), handler: SOON_JOB, dueAt: "", payload: { stop_id: id4 } })).rejects.toThrow("could not wake the agent");
    expect(keys()).toHaveLength(2);
  });

  it("the manifest no longer declares trip-watch-soon; the app's own news has a routine of its own", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    expect(manifest.routines.map((r: any) => r.id)).toEqual(["trip-watch", "trip-news"]);
    expect(manifest.routines[1]).toMatchObject({ handler: "trip-news", executionMode: "app-relay", trigger: { type: "schedule", cron: "10 7 * * *" } });
    expect(manifest.routines[0].description + manifest.routines[0].prompt).not.toContain("news");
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
