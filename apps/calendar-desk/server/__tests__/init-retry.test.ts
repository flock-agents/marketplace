import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { fakeJobs } from "./fake-jobs";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-init-retry-"));
const S = await import("../store");
const { retryFirstRead, initRetryJob, initRetryJobKey, completeFirstRead, retriesAhead } = await import("../init-retry");
const { storeEnabledRoutines } = await import("../routine-state");

const T0 = new Date(2026, 9, 5, 9, 0);
const at = (min: number, sec = 0) => new Date(T0.getTime() + min * 60_000 + sec * 1000);
const STANDUP = { eventId: "su", title: "Standup", time: "11am", date: "Mon, 5 Oct" };
const MIN = 60_000;

let J = fakeJobs();
function platform(scrape: () => any) {
  const intents: any[] = [];
  let scrapes = 0;
  const ctx = { configured: true, pairedAgent: { id: "pa", name: "PA" }, jobs: J.api,
    progress: { report: async () => ok(undefined) }, tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined), list: async () => ok({ tasks: [] }) },
    connectors: { exec: async (req: any) => { if (req.functionName === "listEvents") scrapes++; return req.functionName === "getEvent" ? ok({ ok: true, exists: true }) : scrape(); } },
    memory: { factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) },
    agent: { intent: async (name: string, payload: any) => { intents.push({ name, payload }); return ok({ sessionId: "s", reused: false }); } },
  } as unknown as PlatformContext;
  return { ctx, intents, scrapes: () => scrapes };
}
const busy = () => platform(() => ({ ok: false, reason: "guard_busy" }));
const fails = () => platform(() => ({ ok: false, reason: "timeout" }));
const works = () => platform(() => ok({ ok: true, events: [STANDUP] }));
const retry = (p: ReturnType<typeof platform>, t: Date) => retryFirstRead(p.ctx, "acct", { clock: () => t });
const retryAt = () => J.atOf(initRetryJobKey("acct"));

beforeEach(() => {
  J = fakeJobs();
  for (const t of ["events", "cursors", "init_state", "planned", "plans", "plan_steps"]) S._db.exec(`DELETE FROM ${t}`);
  S.markInitStarted("acct", "Reading your calendar");
});

describe("first-read retry: a one-off job at the backoff time", () => {
  test("a busy read arms init-retry:<account> 1 minute on, then 2, carrying the account", async () => {
    expect(await retry(busy(), at(0))).toBe("waiting");
    expect(S.listInit()[0]!.finishedAt).toBeNull();
    expect(J.jobs.get("init-retry:acct")).toMatchObject({ handler: "initRetry", payload: { accountId: "acct" } });
    expect(retryAt()).toBe(at(1).getTime());
    await retry(busy(), at(1, 1));
    expect(retryAt()).toBe(at(3, 1).getTime());
  });
  test("a failed read waits 5 minutes, then 10; the failed ladder tops out at 6 hours, the busy one at 10 minutes", async () => {
    expect(await retry(fails(), at(0))).toBe("failed");
    expect(S.listInit()[0]).toMatchObject({ outcome: "failed" });
    expect(retryAt()).toBe(at(5).getTime());
    await retry(fails(), at(5));
    expect(retryAt()).toBe(at(15).getTime());
    for (let day = 1; day <= 8; day++) await retry(fails(), at(day * 24 * 60));   // a day each: the daily cap never bites
    expect(retryAt()! - at(8 * 24 * 60).getTime()).toBe(6 * 60 * MIN);
    S.markInitStarted("acct", "Reading your calendar");
    for (let i = 0; i < 6; i++) await retry(busy(), at(9 * 24 * 60));
    expect(retryAt()! - at(9 * 24 * 60).getTime()).toBe(10 * MIN);
  });
  test("a spent daily scrape cap is no failure: the retry waits for the next day without climbing the ladder", async () => {
    S.setCursor("scrapes:acct:2026-10-05", "8");
    const p = fails();
    expect(await retry(p, at(0))).toBe("waiting");
    expect(p.scrapes()).toBe(0);
    expect(S.listInit()[0]!.finishedAt).toBeNull();
    expect(retryAt()).toBe(new Date(2026, 9, 6, 0, 5).getTime());
    expect(S.getCursor("init_retry:acct") ?? "").toBe("");
  });
  test("a retry ahead, or due but still pending behind Flock's wake spacing, holds the account's read; a past one does not", async () => {
    const p = busy();
    await retry(p, at(0));
    expect([...await retriesAhead(p.ctx, at(0))]).toEqual(["acct"]);
    expect([...await retriesAhead(p.ctx, at(5))]).toEqual([]);
    J.deliver(initRetryJobKey("acct"));
    expect([...await retriesAhead(p.ctx, at(5))]).toEqual(["acct"]);
  });
  test("the retry job survives the end of the run that re-armed it", async () => {
    await retry(busy(), at(0));
    const item = J.deliver("init-retry:acct");
    await initRetryJob({ platform: busy().ctx } as RoutineContext, item);
    J.endRun(item);
    expect(retryAt()).toBeGreaterThan(Date.parse(item.dueAt));
  });
  test("busy and failure keep their own ladders: a failure after busy refusals waits 5 minutes, a busy after failures waits 1", async () => {
    await retry(busy(), at(0)); await retry(busy(), at(1)); await retry(busy(), at(3));
    await retry(fails(), at(7));
    expect(retryAt()).toBe(at(12).getTime());
    await retry(fails(), at(12));
    await retry(busy(), at(22));
    expect(retryAt()).toBe(at(23).getTime());
  });
  test("the job's run reads the account again; once it lands the job is cancelled and the read job armed", async () => {
    await retry(busy(), at(0));
    const p = works();
    await initRetryJob({ platform: p.ctx } as RoutineContext, { kind: "job", key: "init-retry:acct", handler: "initRetry", dueAt: at(1).toISOString(), payload: { accountId: "acct" } });
    expect(p.scrapes()).toBe(1);
    expect(S.listInit()[0]).toMatchObject({ outcome: "done" });
    expect(J.cancelled).toContain("init-retry:acct");
    expect(J.jobs.has("init-retry:acct")).toBe(false);
    expect(J.jobs.get("read")).toMatchObject({ handler: "read" });
    expect(S.getCursor("init_retry:acct") ?? "").toBe("");
  });
  test("a row done meanwhile is not read again, and a done row is never demoted", async () => {
    S.markInitStarted("acct2", "Reading your calendar");
    S.markInitFinished("acct2", "done", "Calendar is set up");
    const p = works();
    expect(await retryFirstRead(p.ctx, "acct2")).toBe("skipped");
    expect(p.scrapes()).toBe(0);
    expect(await completeFirstRead(p.ctx, "acct2", { ok: false, events: 0, fault: "timeout" }, () => at(1))).toBe("done");
    expect(await completeFirstRead(p.ctx, "acct2", { ok: false, events: 0, fault: "guard_busy", busy: true }, () => at(1))).toBe("done");
    expect(S.listInit().find((r) => r.accountId === "acct2")).toMatchObject({ outcome: "done" });
  });
});

describe("first-read retry: planning", () => {
  test("a retried first success plans with the time planning starts when planning is on", async () => {
    storeEnabledRoutines(["event-planning"]);
    let t = at(10).getTime();
    const p = platform(() => { t += 90_000; return ok({ ok: true, events: [STANDUP] }); });
    expect(await retryFirstRead(p.ctx, "acct", { clock: () => new Date(t) })).toBe("done");
    const calls = p.intents.filter((i) => i.name === "plan_events");
    expect(calls).toHaveLength(1);
    expect(calls[0].payload.nowLocal).toBe("09:11");
    const P = await import("../planning-store");
    expect(P.openPlan()?.createdAt).toBe(t);
  });
  test("planning off: the retry succeeds and no plan is made", async () => {
    storeEnabledRoutines(["meeting-prep"]);
    const p = works();
    expect(await retry(p, at(0))).toBe("done");
    expect(p.intents).toHaveLength(0);
  });
});
