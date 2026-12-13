// The owner's switches, events.saved planning, and no clock of the app's own.
import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-jobs-"));
const S = await import("../store");
const { readRoutineState, storeRoutineState, storeEnabledRoutines } = await import("../routine-state");
const { eventsSavedJob, calendarDeskJobs } = await import("../jobs");
const { ymd } = await import("../events");

const HOUR = 3600_000;
let J = fakeJobs();
function platform() {
  const intents: any[] = [];
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined), list: async () => ok({ tasks: [] }) },
    agent: { intent: async (name: string, payload: any) => { intents.push({ name, payload }); return ok({ sessionId: "s", reused: false }); } },
    memory: { factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) },
  } as unknown as PlatformContext;
  return { ctx, intents };
}

beforeEach(() => {
  J = fakeJobs();
  for (const t of ["events", "cursors", "planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
});

describe("the owner's switches", () => {
  test("initialize's list is the whole answer: listed on, unlisted off", () => {
    storeRoutineState([{ id: "u", appRoutineId: "meeting-prep", trigger: { filter: { windowMinutes: 45 } } }]);
    storeEnabledRoutines(["event-planning"]);
    expect(readRoutineState()).toMatchObject({ prepEnabled: false, planEnabled: true, prepCfg: { windowMinutes: 45 } });
    storeEnabledRoutines(undefined);
    expect(readRoutineState()).toMatchObject({ prepEnabled: false, planEnabled: true });
  });
  test("a daily run naming a routine turns it on until initialize says otherwise", () => {
    storeEnabledRoutines([]);
    storeRoutineState([{ id: "u", appRoutineId: "meeting-prep", trigger: {} }]);
    expect(readRoutineState().prepEnabled).toBe(true);
    storeEnabledRoutines(["event-planning"]);
    expect(readRoutineState().prepEnabled).toBe(false);
  });
});

describe("events.saved", () => {
  test("plans through runPlanning when the owner has planning on, and not when off", async () => {
    S.upsertFlockEvent({ title: "Passport renewal appointment", localDate: ymd(new Date(Date.now() + 5 * 24 * HOUR)), refs: ["test:7"] }, 1);
    storeEnabledRoutines([]);
    const off = platform();
    await eventsSavedJob({ platform: off.ctx } as RoutineContext);
    expect(off.intents).toEqual([]);
    storeEnabledRoutines(["event-planning"]);
    const on = platform();
    await eventsSavedJob({ platform: on.ctx } as RoutineContext);
    expect(on.intents.map((i) => i.name)).toEqual(["plan_events"]);
    await eventsSavedJob({ platform: on.ctx } as RoutineContext);
    expect(on.intents).toHaveLength(1);   // runPlanning's guard: a young open plan blocks a second wake
  });
  test("every handler the app registers has a job handler", () => {
    expect(Object.keys(calendarDeskJobs).sort()).toEqual(["accountRemoved", "eventsSaved", "initRetry", "move", "plan", "prep", "read"]);
  });
});

describe("no clock of the app's own", () => {
  test("the server starts no interval and no minute loop", () => {
    const dir = join(import.meta.dir, "..");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      expect(src).not.toMatch(/setInterval|startMinuteLoop/);
    }
  });
});

const { planAndFollowUp, PLAN_JOB_KEY } = await import("../plan-job");
const { accountRemovedJob } = await import("../jobs");
const { moveAndFollowUp, MOVE_JOB_KEY } = await import("../move-job");
const { ops } = await import("../ops");
const P = await import("../planning-store");
const soon = () => ymd(new Date(Date.now() + 5 * 24 * HOUR));

describe("the plan job: planning picks up what a run left", () => {
  beforeEach(() => storeEnabledRoutines(["event-planning"]));
  test("after a wake, at the open plan's give-up time; a skip while it is open, the same", async () => {
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    const now = new Date();
    expect(await planAndFollowUp(p.ctx, now)).toMatchObject({ woke: true });
    const due = P.openPlan()!.createdAt + P.PLAN_GIVE_UP_MS + 1;
    expect(J.atOf(PLAN_JOB_KEY)).toBe(due);
    J.jobs.clear();
    expect(await planAndFollowUp(p.ctx, now)).toMatchObject({ skipped: "in-flight" });
    expect(J.atOf(PLAN_JOB_KEY)).toBe(due);
  });
  test("a report that lands plans again at once", async () => {
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    await planAndFollowUp(p.ctx, new Date());
    J.jobs.clear();
    S.upsertFlockEvent({ title: "School play", localDate: soon(), refs: [] }, 1);   // came in after the plan started
    const before = Date.now();
    const r: any = await ops.plan_events_done!({ planId: P.openPlan()!.planId, events: [{ event: "e1", type: "appointment", steps: [] }] }, { platform: p.ctx, agentId: "pa" } as any);
    expect(r.done).toBe(true);
    expect(J.atOf(PLAN_JOB_KEY)).toBeGreaterThanOrEqual(before);
    expect(J.atOf(PLAN_JOB_KEY)).toBeLessThanOrEqual(Date.now());
  });
  test("a report that leaves nothing to plan arms nothing", async () => {
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    await planAndFollowUp(p.ctx, new Date());
    J.jobs.clear();
    const r: any = await ops.plan_events_done!({ planId: P.openPlan()!.planId, events: [{ event: "e1", type: "appointment", steps: [] }] }, { platform: p.ctx, agentId: "pa" } as any);
    expect(r.done).toBe(true);
    expect(J.jobs.has(PLAN_JOB_KEY)).toBe(false);
  });
  test("refused wakes wait 1 h, 2 h, 4 h, then 6 h at most; a wake that goes resets it", async () => {
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    const real = (p.ctx as any).agent.intent;
    (p.ctx as any).agent.intent = async () => ({ ok: false, reason: "USAGE_PAUSED" });
    const waits: number[] = [];
    for (let i = 0; i < 5; i++) {
      expect(await planAndFollowUp(p.ctx, new Date())).toMatchObject({ skipped: "usage" });
      waits.push(Math.round((J.atOf(PLAN_JOB_KEY)! - Date.now()) / HOUR));
    }
    expect(waits).toEqual([1, 2, 4, 6, 6]);
    (p.ctx as any).agent.intent = real;
    expect(await planAndFollowUp(p.ctx, new Date())).toMatchObject({ woke: true });
    P.abandonPlan(P.openPlan()!.planId, Date.now(), { countTry: false });
    (p.ctx as any).agent.intent = async () => ({ ok: false, reason: "USAGE_PAUSED" });
    await planAndFollowUp(p.ctx, new Date());
    expect(Math.round((J.atOf(PLAN_JOB_KEY)! - Date.now()) / HOUR)).toBe(1);
  });
  test("a run with nothing to plan ends a run of refusals: the next refusal waits 1 h again", async () => {
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    (p.ctx as any).agent.intent = async () => ({ ok: false, reason: "USAGE_PAUSED" });
    await planAndFollowUp(p.ctx, new Date());
    await planAndFollowUp(p.ctx, new Date());
    S._db.exec("DELETE FROM events");
    expect(await planAndFollowUp(p.ctx, new Date())).toMatchObject({ skipped: "nothing" });
    S.upsertFlockEvent({ title: "Vet", localDate: soon(), refs: [] }, 1);
    expect(await planAndFollowUp(p.ctx, new Date())).toMatchObject({ skipped: "usage" });
    expect(Math.round((J.atOf(PLAN_JOB_KEY)! - Date.now()) / HOUR)).toBe(1);
  });
  test("an event held back for its details: planning again when its wait ends; nothing left: the job goes", async () => {
    S.upsertEvents("acct", [{ eventKey: "g1", calendar: "primary", title: "Offsite", startAt: Date.now() + 5 * 24 * HOUR, endAt: null, allDay: false, localDate: soon(), attendeesText: null, location: null, rawTimeText: null }], 1);
    const p = platform();
    const now = new Date();
    expect(await planAndFollowUp(p.ctx, now)).toMatchObject({ skipped: "nothing" });
    const since = Number(S.getCursor("details_wait:acct:g1"));
    expect(J.atOf(PLAN_JOB_KEY)).toBe(since + P.DETAILS_PENDING_WAIT_MS + 1);
    S._db.exec("DELETE FROM events"); S._db.exec("DELETE FROM cursors WHERE key LIKE 'details_wait:%'");
    await planAndFollowUp(p.ctx, now);
    expect(J.jobs.has(PLAN_JOB_KEY)).toBe(false);
  });
  test("planning off: no run, no job", async () => {
    storeEnabledRoutines([]);
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const p = platform();
    expect(await planAndFollowUp(p.ctx, new Date())).toBeNull();
    expect(p.intents).toEqual([]);
    expect(J.jobs.has(PLAN_JOB_KEY)).toBe(false);
  });
});

describe("account.removed", () => {
  test("a calendar account's retry, first-read record and prep jobs go; another skill's account is left alone", async () => {
    storeEnabledRoutines(["meeting-prep"]);
    S._db.exec("DELETE FROM init_state");
    S.markInitStarted("acct"); S.markInitStarted("acct2");
    const start = Date.now() + 3 * HOUR;
    S.upsertEvents("acct", [{ eventKey: "m1", calendar: "primary", title: "Sync", startAt: start, endAt: start + HOUR, allDay: false, localDate: ymd(new Date(start)), attendeesText: null, location: null, rawTimeText: null }], 1);
    const p = platform();
    const { armPrepJobs, prepJobKey } = await import("../scheduler");
    await armPrepJobs(p.ctx, new Date());
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date().toISOString() });
    const removed = (skillId: string) => accountRemovedJob({ platform: p.ctx } as RoutineContext, { kind: "event", event: "account.removed", handler: "accountRemoved", payloads: [{ skillId, accountId: "acct" }], overflow: false });
    await removed("gmail");
    expect(S.listInit().map((r) => r.accountId).sort()).toEqual(["acct", "acct2"]);
    await removed("google-calendar");
    expect(S.listInit().map((r) => r.accountId)).toEqual(["acct2"]);
    expect(J.jobs.has("init-retry:acct")).toBe(false);
    expect(J.jobs.has(prepJobKey("acct", "m1"))).toBe(false);
    S._db.exec("DELETE FROM init_state");
  });
});

describe("the move into Flock's event store", () => {
  function storePlatform(put: () => unknown) {
    const p = platform();
    (p.ctx as any).events = { put: async () => put(), cancel: async () => ok({ id: null, result: "not_found" }), prepInCore: async () => false, adoptSteps: async () => ok({ adopted: 0 }) };
    return p;
  }
  test("an unfinished move arms the move job on a doubling wait; a finished one arms nothing more", async () => {
    S._db.exec("DELETE FROM store_pushed");
    S.upsertFlockEvent({ title: "Dentist", localDate: soon(), refs: [] }, 1);
    const t0 = new Date();
    await moveAndFollowUp(storePlatform(() => ({ ok: false, code: "unavailable" })).ctx, t0);
    expect(J.atOf(MOVE_JOB_KEY)).toBe(t0.getTime() + 10 * 60_000);
    const t1 = new Date(t0.getTime() + 11 * 60_000);
    await moveAndFollowUp(storePlatform(() => ({ ok: false, code: "unavailable" })).ctx, t1);
    expect(J.atOf(MOVE_JOB_KEY)).toBe(t1.getTime() + 20 * 60_000);
    J.jobs.clear();
    const t2 = new Date(t1.getTime() + 21 * 60_000);
    await moveAndFollowUp(storePlatform(() => ok({ id: "evx_1", created: true, merged: false })).ctx, t2);
    expect(S.getCursor("store_moved")).toBe("done");
    expect(J.jobs.has(MOVE_JOB_KEY)).toBe(false);
  });
});
