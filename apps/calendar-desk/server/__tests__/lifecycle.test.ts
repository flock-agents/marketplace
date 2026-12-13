import { describe, test, expect, beforeEach, setSystemTime } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
const DIR = mkdtempSync(join(tmpdir(), "calendar-desk-life-"));
process.env.APP_DATA_DIR = DIR;
const S = await import("../store");
const { calendarDeskHooks } = await import("../lifecycle");
const { readRoutineState, storeRoutineState } = await import("../routine-state");
const { initRetryJob } = await import("../init-retry");

let J = fakeJobs();

function platform(scrape: () => any) {
  const published: any[] = [], intents: any[] = [];
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    progress: { report: async () => ok(undefined) }, tasks: { publish: async (t: any) => { published.push(t); return ok(undefined); }, withdraw: async () => ok(undefined) },
    connectors: { exec: async () => scrape() }, memory: { eventFacts: async () => ok({ facts: [{ id: 7, content: "Passport renewal appointment.", kind: "event", dateRole: "appointment", when: null, validFrom: null, validUntil: null, salience: 0.8, domain: null, sourceLink: null, entityIds: [], recordedAt: "2026-10-04T00:00:00.000Z", eventDate: "2026-10-20", eventTime: null, accountId: null }], snapshot: true }), factsSince: async () => ok({ facts: [], nextSince: "" }), extract: async () => ok(undefined), search: async () => ok({ facts: [] }) },
    agent: { intent: async (name: string, payload: any) => { intents.push({ name, payload }); return ok({ sessionId: "s", reused: false }); } },
  } as unknown as PlatformContext;
  (ctx as any).tasks.list = async () => ok({ tasks: [] });
  return { ctx, published, intents };
}
// Facts no longer become events, so planning is fed by an own event, as the PA's add_event makes it.
beforeEach(() => {
  J = fakeJobs();
  for (const t of ["events", "cursors", "init_state"]) S._db.exec(`DELETE FROM ${t}`);
  S.upsertFlockEvent({ title: "Passport renewal appointment", localDate: "2026-10-20", refs: ["test:7"] }, 1);
});

describe("initialize", () => {
  test("a busy first read stays unfinished and reads as reading; a working one is done", async () => {
    await calendarDeskHooks.initialize({ reason: "account-added", accountIds: ["acct"], platform: platform(() => ({ ok: false, reason: "guard_busy" })).ctx } as any);
    expect(S.listInit()[0]!.finishedAt).toBeNull();
    expect((calendarDeskHooks.progress!() as any[])[0]).toMatchObject({ state: "running", message: "Reading your calendar…" });
    expect(calendarDeskHooks.status!("acct")).toBe(false);
    await calendarDeskHooks.initialize({ reason: "account-added", accountIds: ["acct"], platform: platform(() => ok({ ok: true, events: [] })).ctx } as any);
    expect(S.listInit()[0]).toMatchObject({ outcome: "done" });
    expect(calendarDeskHooks.status!("acct")).toBe(true);
  });
  test("a non-busy refused first read is failed and does not blame the Google session", async () => {
    await calendarDeskHooks.initialize({ reason: "account-added", accountIds: ["acct"], platform: platform(() => ({ ok: false, reason: "timeout" })).ctx } as any);
    expect(S.listInit()[0]).toMatchObject({ outcome: "failed" });
    expect((calendarDeskHooks.progress!() as any[])[0]).toMatchObject({ state: "error", message: "Could not read your calendar yet" });
  });
});

describe("initialize — registers with Flock when paired", () => {
  test("hears events.saved and arms the read job", async () => {
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: platform(() => ok({ ok: true, events: [] })).ctx, enabledRoutines: [] } as any);
    expect(J.subscriptions.get("events.saved")).toBe("eventsSaved");
    expect(J.jobs.get("read")).toMatchObject({ handler: "read" });
  });
  test("an unpaired app registers nothing", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    (p.ctx as any).configured = false;
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx, enabledRoutines: [] } as any);
    expect(J.subscriptions.size).toBe(0);
  });
});

describe("initialize — a first read that did not land is retried by its job", () => {
  test("a busy first read arms its retry job; the job's run reads it again and plans once it lands", async () => {
    for (const t of ["planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
    const t0 = new Date(2026, 9, 5, 10, 30);
    await calendarDeskHooks.initialize({ reason: "onboarding", accountIds: ["acct"], platform: platform(() => ({ ok: false, reason: "guard_busy" })).ctx, now: () => t0, enabledRoutines: ["event-planning"] } as any);
    expect(S.listInit()[0]!.finishedAt).toBeNull();
    expect(J.atOf("init-retry:acct")).toBe(t0.getTime() + 60_000);
    const p = platform(() => ok({ ok: true, events: [] }));
    setSystemTime(new Date(t0.getTime() + 3 * 60_000));
    await initRetryJob({ platform: p.ctx } as RoutineContext, { kind: "job", key: "init-retry:acct", handler: "initRetry", dueAt: "", payload: { accountId: "acct" } });
    expect(S.listInit()[0]).toMatchObject({ outcome: "done" });
    expect(p.intents.filter((i) => i.name === "plan_events")).toHaveLength(1);
    setSystemTime();
  });
});

describe("initialize again (a start, or a routine switched or edited)", () => {
  test("a first read waiting for its retry job is left to it; one whose retry is due, or an account Flock names, is read", async () => {
    const t0 = new Date(2026, 9, 5, 10, 30);
    S.markInitStarted("acct"); S.markInitFinished("acct", "failed", "Could not read your calendar yet");
    let scrapes = 0;
    const p = platform(() => { scrapes++; return { ok: false, reason: "timeout" }; });
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date(t0.getTime() + 3 * 3600_000).toISOString(), payload: { accountId: "acct" } });
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx, now: () => t0, enabledRoutines: [] } as any);
    expect(scrapes).toBe(0);
    expect(J.atOf("init-retry:acct")).toBe(t0.getTime() + 3 * 3600_000);
    await calendarDeskHooks.initialize({ reason: "account-added", accountIds: ["acct"], platform: p.ctx, now: () => t0, enabledRoutines: [] } as any);
    expect(scrapes).toBe(1);
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date(t0.getTime() - 60_000).toISOString(), payload: { accountId: "acct" } });
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx, now: () => t0, enabledRoutines: [] } as any);
    expect(scrapes).toBe(2);
  });
});

describe("tick — the daily run", () => {
  test("stores the routine's settings, arms the read job, and reads nothing itself", async () => {
    S.markInitStarted("acct"); S.markInitFinished("acct", "done");
    let scrapes = 0;
    const p = platform(() => { scrapes++; return ok({ ok: true, events: [] }); });
    const now = new Date(2026, 9, 5, 6, 5);
    await calendarDeskHooks.tick!({ readRoutines: [{ id: "u", appId: "calendar-desk", appRoutineId: "meeting-prep", trigger: { filter: { windowMinutes: 20 } } }], platform: p.ctx, now: () => now } as any);
    expect(scrapes).toBe(0);
    expect(J.jobs.get("read")).toMatchObject({ handler: "read" });
    expect(readRoutineState()).toMatchObject({ prepEnabled: true, prepCfg: { windowMinutes: 20 } });
    expect(p.published.length).toBe(0);
  });
});

describe("tick — routine identity on the real wire (C2)", () => {
  test("routines arrive as {id: <instance uuid>, appRoutineId: <manifest id>}; the prep routine is recognized as enabled", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    await calendarDeskHooks.tick!({ readRoutines: [
      { id: "0e9d8c7b-6a5f-4e3d-2c1b-a09f8e7d6c5b", appId: "calendar-desk", appRoutineId: "meeting-prep", trigger: { type: "schedule", filter: { windowMinutes: 45 } } },
    ], platform: p.ctx, now: () => { const d = new Date(); d.setHours(9, 7, 0, 0); return d; } } as any);
    const st = readRoutineState();
    expect(st.prepEnabled).toBe(true);
    expect(st.prepCfg.windowMinutes).toBe(45);
    expect(p.published.length).toBe(0);
  });
});

describe("progress", () => {
  test("progress names the session fault; a healthy account reads as watching", () => {
    S.markInitStarted("acct"); S.markInitFinished("acct", "done");
    expect((calendarDeskHooks.progress!() as { state: string; message: string }[])[0]).toMatchObject({ state: "done", message: "Watching your calendar" });
    S.setCursor("fault:acct", "login wall");
    expect((calendarDeskHooks.progress!() as { state: string; message: string }[])[0]).toMatchObject({ state: "error", message: expect.stringMatching(/Google session/) });
  });
});

describe("tick — event planning", () => {
  test("the tick plans only when it names the event-planning routine", async () => {
    for (const t of ["planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
    const p = platform(() => ok({ ok: true, events: [] }));
    const now = () => new Date(2026, 9, 5, 10, 30);
    await calendarDeskHooks.tick!({ readRoutines: [{ id: "u1", appId: "calendar-desk", appRoutineId: "meeting-prep", trigger: {} }], platform: p.ctx, now } as any);
    expect(p.intents).toEqual([]);
    await calendarDeskHooks.tick!({ readRoutines: [{ id: "u2", appId: "calendar-desk", appRoutineId: "event-planning", trigger: {} }], platform: p.ctx, now } as any);
    expect(p.intents.map((i: any) => i.name)).toEqual(["plan_events"]);
    expect(p.intents[0].payload.events.map((e: any) => e.event)).toEqual([expect.stringMatching(/^calendar-desk:flock:/)]);
    expect(readRoutineState().planEnabled).toBe(true);
  });
});

describe("initialize — plans right after the first read", () => {
  const NOW = () => new Date(2026, 9, 5, 10, 30);
  const wipe = () => { for (const t of ["planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`); S.setCursor("routines", "{}"); };
  const planCalls = (p: { intents: any[] }) => p.intents.filter((i) => i.name === "plan_events");
  const init = (p: any, extra: Record<string, unknown> = {}) => calendarDeskHooks.initialize({ reason: "onboarding", accountIds: ["acct"], platform: p.ctx, now: NOW, ...extra } as any);
  beforeEach(wipe);

  test("a first read that finishes done plans at once", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    await init(p, { enabledRoutines: ["event-planning"] });
    expect(planCalls(p)).toHaveLength(1);
  });
  test("planning off: no plan", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    await init(p, { enabledRoutines: ["meeting-prep"] });
    expect(planCalls(p)).toHaveLength(0);
  });
  test("a failed read: no plan", async () => {
    const p = platform(() => ({ ok: false, reason: "guard_busy" }));
    await init(p, { enabledRoutines: ["event-planning"] });
    expect(planCalls(p)).toHaveLength(0);
  });
  test("no list from Flock: what the last daily run said decides", async () => {
    const a = platform(() => ok({ ok: true, events: [] }));
    await init(a);
    expect(planCalls(a)).toHaveLength(0);
    S._db.exec("DELETE FROM init_state");
    storeRoutineState([{ id: "x", appRoutineId: "event-planning", trigger: {} }]);
    const b = platform(() => ok({ ok: true, events: [] }));
    await init(b);
    expect(planCalls(b)).toHaveLength(1);
  });
  test("an account already done is not a first read", async () => {
    S.markInitStarted("acct"); S.markInitFinished("acct", "done");
    const p = platform(() => ok({ ok: true, events: [] }));
    await init(p, { enabledRoutines: ["event-planning"] });
    expect(planCalls(p)).toHaveLength(0);
  });
  test("guards hold: a young open plan blocks a second wake", async () => {
    const P = await import("../planning-store");
    P.createPlan([{ ref: "r", accountId: "acct", eventKey: "k", date: "2026-10-06", startAt: null }], NOW().getTime() - 30 * 60_000);
    const p = platform(() => ok({ ok: true, events: [] }));
    await init(p, { enabledRoutines: ["event-planning"] });
    expect(planCalls(p)).toHaveLength(0);
  });
  test("planning takes the time it starts, not the time the read started", async () => {
    let t = new Date(2026, 9, 5, 10, 30).getTime();
    const tick = () => new Date(t);
    const p = platform(() => { t += 90_000; return ok({ ok: true, events: [] }); });
    await init(p, { now: tick, enabledRoutines: ["event-planning"] });
    const calls = planCalls(p);
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.nowLocal).toBe("10:31");
    const P = await import("../planning-store");
    expect(P.openPlan()?.createdAt).toBe(t);
  });
  test("a planning throw does not fail initialize", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    (p.ctx as any).agent.intent = async () => { throw new Error("boom"); };
    await init(p, { enabledRoutines: ["event-planning"] });
    expect(S.listInit()[0]).toMatchObject({ outcome: "done" });
  });
});

describe("tick — the 3.0 move into Flock's event store", () => {
  test("a tick on a Flock with an event store moves the own rows in once; without one it moves nothing", async () => {
    S._db.exec("DELETE FROM store_pushed");
    const puts: any[] = [];
    const p = platform(() => ok({ ok: true, events: [] }));
    (p.ctx as any).events = { put: async (item: any) => { puts.push(item); return ok({ id: "evx_1", created: true, merged: false }); }, cancel: async () => ok({ id: null, result: "not_found" }) };
    const now = new Date(2026, 9, 5, 22, 0);
    await calendarDeskHooks.tick!({ reason: "scheduled", readRoutines: [], platform: p.ctx, now: () => now } as any);
    expect(puts.map((x) => x.title)).toEqual(["Passport renewal appointment"]);
    await calendarDeskHooks.tick!({ reason: "scheduled", readRoutines: [], platform: p.ctx, now: () => now } as any);
    expect(puts.length).toBe(1);
    S._db.exec("DELETE FROM store_pushed"); S._db.exec("DELETE FROM cursors");
    const old = platform(() => ok({ ok: true, events: [] }));
    await calendarDeskHooks.tick!({ reason: "scheduled", readRoutines: [], platform: old.ctx, now: () => now } as any);
    expect(S.getCursor("store_moved")).toBeNull();
  });
});
