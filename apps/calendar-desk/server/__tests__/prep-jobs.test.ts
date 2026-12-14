// Meeting prep as one-off jobs: armed at start minus the window by the daily run and by events.saved, cancelled or moved
// with the meeting, and a job's run preps the meeting once.
import { describe, test, expect, beforeEach, setSystemTime, afterEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-prep-jobs-"));
const S = await import("../store");
const { armPrepJobs, prepJob, prepJobKey } = await import("../scheduler");
const { eventsSavedJob } = await import("../jobs");
const { calendarDeskHooks } = await import("../lifecycle");
const { storeEnabledRoutines, storeRoutineState } = await import("../routine-state");
const C = await import("../central");
const { ymd } = await import("../events");

const MIN = 60_000;
const NOW = new Date(2026, 9, 5, 9, 0);
const at = (h: number, m: number, day = 5) => new Date(2026, 9, day, h, m).getTime();
let J = fakeJobs();
function platform(opts: { intentFails?: boolean; prepInCore?: boolean } = {}) {
  const intents: any[] = [];
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined), list: async () => ok({ tasks: [] }) },
    agent: { intent: async (name: string, payload: any) => { intents.push({ name, payload }); return opts.intentFails ? { ok: false, reason: "limit" } : ok({ sessionId: `s-${intents.length}`, reused: false }); } },
    connectors: { exec: async () => ok({ ok: true, events: [] }) },
    memory: { factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) },
    ...(opts.prepInCore ? { events: { put: async () => ok({ id: "x" }), cancel: async () => ok({ id: null, result: "not_found" }), prepInCore: async () => true } } : {}),
  } as unknown as PlatformContext;
  return { ctx, intents };
}
const meeting = (key: string, startAt: number, over: Record<string, unknown> = {}) => S.upsertEvents("acct", [{ eventKey: key, calendar: "primary", title: `Meeting ${key}`, startAt, endAt: startAt + 30 * MIN, allDay: false, localDate: ymd(new Date(startAt)), attendeesText: null, location: null, rawTimeText: null, ...over }], NOW.getTime());
const keyOf = (eventKey: string) => prepJobKey("acct", eventKey);
const run = (ctx: PlatformContext) => prepJob({ platform: ctx } as RoutineContext);
const saved = (ctx: PlatformContext) => eventsSavedJob({ platform: ctx } as RoutineContext);

beforeEach(() => {
  J = fakeJobs();
  C._resetForTesting();
  for (const t of ["events", "event_notes", "preps", "cursors", "skipped_series", "init_state", "planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
  setSystemTime(NOW);
  storeEnabledRoutines(["meeting-prep"]);
  S.markInitStarted("acct"); S.markInitFinished("acct", "done");
  S.setCursor("last_sync:acct", String(NOW.getTime()));   // fresh: no pre-prep read
});
afterEach(() => setSystemTime());

describe("arming prep jobs", () => {
  test("the daily run arms a job per meeting today and tomorrow at its start minus the window", async () => {
    meeting("a", at(15, 0)); meeting("b", at(10, 0, 6));
    const p = platform();
    await calendarDeskHooks.tick!({ readRoutines: [{ id: "u", appRoutineId: "meeting-prep", trigger: { filter: { windowMinutes: 20 } } }], platform: p.ctx, now: () => NOW } as any);
    expect(J.jobs.get(keyOf("a"))).toMatchObject({ handler: "prep" });
    expect(J.atOf(keyOf("a"))).toBe(at(14, 40));
    expect(J.atOf(keyOf("b"))).toBe(at(9, 40, 6));
    expect(keyOf("a")).toMatch(/^prep:[0-9a-f]{20}$/);
  });
  test("events.saved arms a new meeting, moves a moved one, and cancels one gone or prepped", async () => {
    meeting("a", at(15, 0)); meeting("b", at(16, 0)); meeting("c", at(17, 0));
    const p = platform();
    await saved(p.ctx);
    expect(J.atOf(keyOf("a"))).toBe(at(14, 30));
    meeting("a", at(18, 0));                                    // moved
    S.markEventsMissing("acct", ["b"], NOW.getTime(), true);    // gone
    S.recordPrep("acct", "c", "s");                             // prepped
    meeting("d", at(12, 0));                                    // new
    await saved(p.ctx);
    expect(J.atOf(keyOf("a"))).toBe(at(17, 30));
    expect(J.jobs.has(keyOf("b"))).toBe(false);
    expect(J.jobs.has(keyOf("c"))).toBe(false);
    expect(J.atOf(keyOf("d"))).toBe(at(11, 30));
    expect(J.cancelled).toEqual(expect.arrayContaining([keyOf("b"), keyOf("c")]));
  });
  test("an unchanged meeting is not scheduled again", async () => {
    meeting("a", at(15, 0));
    const p = platform();
    await saved(p.ctx); await saved(p.ctx);
    expect(J.scheduled.filter((j) => j.key === keyOf("a"))).toHaveLength(1);
  });
  test("all-day events get a job at 08:00 only when the owner wants them; a started meeting gets none", async () => {
    S.upsertEvents("acct", [{ eventKey: "ad", calendar: "primary", title: "Offsite", startAt: null, endAt: null, allDay: true, localDate: "2026-10-05", attendeesText: null, location: null, rawTimeText: null }], 1);
    meeting("past", at(8, 30));
    const p = platform();
    await saved(p.ctx);
    expect(J.jobs.has(keyOf("ad"))).toBe(false);
    expect(J.jobs.has(keyOf("past"))).toBe(false);
    storeRoutineState([{ id: "u", appRoutineId: "meeting-prep", trigger: { filter: { skipAllDay: false } } }]);
    await saved(p.ctx);
    expect(J.atOf(keyOf("ad"))).toBe(at(8, 0));
  });
  test("meeting prep off, or prep run by Flock itself: no prep jobs, and armed ones are cancelled", async () => {
    meeting("a", at(15, 0));
    await saved(platform().ctx);
    expect(J.jobs.has(keyOf("a"))).toBe(true);
    storeEnabledRoutines(["event-planning"]);
    await armPrepJobs(platform().ctx, NOW);
    expect(J.jobs.has(keyOf("a"))).toBe(false);
    storeEnabledRoutines(["meeting-prep"]);
    await armPrepJobs(platform({ prepInCore: true }).ctx, NOW);
    expect(J.jobs.has(keyOf("a"))).toBe(false);
  });
});

describe("a prep job's run", () => {
  test("preps the meeting once at its time; a second run does not prep it again", async () => {
    meeting("a", at(15, 0));
    const p = platform();
    setSystemTime(new Date(at(14, 30)));
    await run(p.ctx);
    await run(p.ctx);
    expect(p.intents.map((i) => [i.name, i.payload.eventKey])).toEqual([["meeting_prep", "a"]]);
  });
  test("does nothing while meeting prep is off", async () => {
    meeting("a", at(15, 0));
    storeEnabledRoutines([]);
    const p = platform();
    setSystemTime(new Date(at(14, 30)));
    await run(p.ctx);
    expect(p.intents).toEqual([]);
  });
  test("a prep Flock refused is tried again 5 minutes later while the meeting is still ahead", async () => {
    meeting("a", at(15, 0));
    const p = platform({ intentFails: true });
    setSystemTime(new Date(at(14, 30)));
    await run(p.ctx);
    expect(J.atOf(keyOf("a"))).toBe(at(14, 35));
    setSystemTime(new Date(at(14, 57)));
    J.jobs.clear();
    await run(p.ctx);
    expect(J.jobs.has(keyOf("a"))).toBe(false);
  });
});

describe("initialize with the owner's new settings", () => {
  test("a new prep window re-times the prep jobs; switching meeting prep off cancels them", async () => {
    meeting("a", at(15, 0));
    const setting = (enabled: boolean, windowMinutes: number) => [{ id: "u", appRoutineId: "meeting-prep", enabled, values: { windowMinutes, skipAllDay: true } }];
    const init = (enabled: boolean, windowMinutes: number) => calendarDeskHooks.initialize({ reason: "onboarding", platform: platform().ctx, now: () => NOW,
      enabledRoutines: enabled ? ["meeting-prep"] : [], routineSettings: setting(enabled, windowMinutes) } as any);
    await init(true, 30);
    expect(J.atOf(keyOf("a"))).toBe(at(14, 30));
    await init(true, 10);
    expect(J.atOf(keyOf("a"))).toBe(at(14, 50));
    await init(false, 10);
    expect(J.jobs.has(keyOf("a"))).toBe(false);
  });
});

describe("a prep refresh moves the next light read on", () => {
  test("the pre-prep read counts as the last read, so the read job is re-armed after it", async () => {
    meeting("a", at(15, 0), { googleEventId: "ga" });
    S.setCursor("last_sync:acct", String(at(10, 0)));
    const p = platform();
    setSystemTime(new Date(at(14, 30)));
    await run(p.ctx);
    expect(J.atOf("read")).toBe(at(16, 31));
  });
});
