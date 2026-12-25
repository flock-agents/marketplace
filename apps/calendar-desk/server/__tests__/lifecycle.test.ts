import { describe, test, expect, beforeEach, setSystemTime } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
const DIR = mkdtempSync(join(tmpdir(), "calendar-desk-life-"));
process.env.APP_DATA_DIR = DIR;
const S = await import("../store");
const { calendarDeskHooks } = await import("../lifecycle");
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
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: platform(() => ok({ ok: true, events: [] })).ctx } as any);
    expect(J.subscriptions.get("events.saved")).toBe("eventsSaved");
    expect(J.jobs.get("read")).toMatchObject({ handler: "read" });
  });
  test("an unpaired app registers nothing", async () => {
    const p = platform(() => ok({ ok: true, events: [] }));
    (p.ctx as any).configured = false;
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx } as any);
    expect(J.subscriptions.size).toBe(0);
  });
});

describe("initialize — a first read that did not land is retried by its job", () => {
  test("a busy first read arms its retry job; the job's run reads it again and wakes nobody", async () => {
    for (const t of ["planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
    const t0 = new Date(2026, 9, 5, 10, 30);
    await calendarDeskHooks.initialize({ reason: "onboarding", accountIds: ["acct"], platform: platform(() => ({ ok: false, reason: "guard_busy" })).ctx, now: () => t0 } as any);
    expect(S.listInit()[0]!.finishedAt).toBeNull();
    expect(J.atOf("init-retry:acct")).toBe(t0.getTime() + 60_000);
    const p = platform(() => ok({ ok: true, events: [] }));
    setSystemTime(new Date(t0.getTime() + 3 * 60_000));
    await initRetryJob({ platform: p.ctx } as RoutineContext, { kind: "job", key: "init-retry:acct", handler: "initRetry", dueAt: "", payload: { accountId: "acct" } });
    expect(S.listInit()[0]).toMatchObject({ outcome: "done" });
    expect(p.intents).toEqual([]);
    setSystemTime();
  });
});

describe("initialize again (a start)", () => {
  test("a first read waiting for its retry job is left to it; one whose retry is due, or an account Flock names, is read", async () => {
    const t0 = new Date(2026, 9, 5, 10, 30);
    S.markInitStarted("acct"); S.markInitFinished("acct", "failed", "Could not read your calendar yet");
    let scrapes = 0;
    const p = platform(() => { scrapes++; return { ok: false, reason: "timeout" }; });
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date(t0.getTime() + 3 * 3600_000).toISOString(), payload: { accountId: "acct" } });
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx, now: () => t0 } as any);
    expect(scrapes).toBe(0);
    expect(J.atOf("init-retry:acct")).toBe(t0.getTime() + 3 * 3600_000);
    await calendarDeskHooks.initialize({ reason: "account-added", accountIds: ["acct"], platform: p.ctx, now: () => t0 } as any);
    expect(scrapes).toBe(1);
    await J.api.schedule("init-retry:acct", { handler: "initRetry", at: new Date(t0.getTime() - 60_000).toISOString(), payload: { accountId: "acct" } });
    await calendarDeskHooks.initialize({ reason: "onboarding", platform: p.ctx, now: () => t0 } as any);
    expect(scrapes).toBe(2);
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
