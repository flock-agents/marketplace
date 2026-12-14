// Apps never poll: the daily routine reads Slack once a day, and everything the old hourly tick did "anyway" (resume a
// pass that stopped on its budget, retry a first read, catch up a missed day) now happens through Flock jobs.

import { describe, test, expect, beforeEach, afterAll } from "bun:test";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { ok, type JobWakeItem, type PlatformContext } from "@flock/app-sdk";

process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "slack-desk-jobs-"));

const {
  _db, getInit, listInit, knownAccounts, harvestRanToday, markHarvestRan, markInitStarted, markInitFinished, markPartialSpend,
  setWorkspace, getMeta, setMeta,
} =
  await import("../store");
const { slackDeskHooks, slackDeskJobs, HARVEST_RESUME, RESUME_AFTER_MS, RETRY_CAP_MS, ROUTINE_ID } = await import("../lifecycle");
const { harvestDayKey, READS_PER_PASS } = await import("../harvest");

const ACCT = "jobs-acct";
const NOW = Math.floor(Date.now() / 1000);
const ago = (s: number): string => `${NOW - s}.000100`;

type Scheduled = { key: string; handler: string; at?: string; payload?: unknown };

/** A platform with fake `jobs` and `routines` that record what the app asked Flock for. */
function platform(history: unknown[] = [], opts: { refuse?: boolean; gate?: Promise<void> } = {}) {
  const scheduled: Scheduled[] = [];
  const cancelled: string[] = [];
  const subscribed: Array<{ event: string; handler: string }> = [];
  const dailyTimes: Array<[string, string]> = [];
  const calls: string[] = [];
  const extracted: unknown[] = [];
  const ctx = {
    appId: "slack-desk", pairedAgent: { id: "a", name: "A" }, dataDir: ".", configured: true,
    progress: { report: async () => ok(undefined as void) },
    tasks: { publish: async () => ok(undefined as void), withdraw: async () => ok(undefined as void) },
    connectors: {
      exec: async (req: any) => {
        await opts.gate;
        if (opts.refuse) return { ok: false, reason: "guard_busy" };
        if (req.functionName === "checkTokenHealth") return ok({ healthy: true, userId: "U-ME", user: "me", url: "https://acme.slack.com/" });
        if (req.functionName === "getUserInfo") return ok({ user: { id: req.params.user, real_name: "Someone" } });
        calls.push(req.functionName);
        if (req.functionName === "conversations_history") return ok(history);
        return ok([]);
      },
    },
    memory: { extract: async (items: unknown[]) => { extracted.push(...items); return ok(undefined as unknown); } },
    routines: {
      setDailyTime: async (id: string, time: string) => { dailyTimes.push([id, time]); return ok({ changed: 1 }); },
    },
    jobs: {
      schedule: async (key: string, job: Omit<Scheduled, "key">) => { scheduled.push({ key, ...job }); return ok({ nextAt: job.at ?? "" }); },
      cancel: async (key: string) => { cancelled.push(key); return ok({ cancelled: true }); },
      on: async (event: string, handler: string) => { subscribed.push({ event, handler }); return ok(undefined as void); },
      off: async () => ok(undefined as void),
      list: async () => ok({ jobs: [], subscriptions: [] }),
    },
  } as unknown as PlatformContext;
  return { ctx, scheduled, cancelled, subscribed, dailyTimes, calls, extracted };
}

/** Twelve separate conversations by the owner, far apart so each is its own block. */
const twelve = () => Array.from({ length: 12 }, (_, i) => ({ ts: ago(80_000 - i * 5_000), user: "U-ME", text: `conversation ${i}` }));

const tickWith = (p: ReturnType<typeof platform>, filter: Record<string, unknown>) =>
  slackDeskHooks.tick!({
    readRoutines: [{ id: "r1", appId: "slack-desk", appRoutineId: ROUTINE_ID, trigger: { type: "schedule", cron: "17 5 * * *", filter } }],
    platform: p.ctx,
  } as any);

const jobItem = (payload: unknown): JobWakeItem => ({ kind: "job", key: HARVEST_RESUME, handler: "harvestResume", dueAt: new Date().toISOString(), payload });
const runResume = (p: ReturnType<typeof platform>, payload: unknown) =>
  slackDeskJobs.harvestResume!({ platform: p.ctx } as any, jobItem(payload));

const today = (hour = 5) => harvestDayKey(new Date(), hour);

/** Move every failed first read's next try into the past, as if its back-off had run out. */
function makeRetryDue(): void {
  const all = getMeta<Record<string, { tries: number; at: number }>>("firstReadRetry") ?? {};
  for (const r of Object.values(all)) r.at = Date.now() - 1;
  setMeta("firstReadRetry", all);
}

function seedDone(accountId = ACCT): void {
  markInitStarted(accountId, "Connecting to Slack");
  markInitFinished(accountId, "done", "Slack is set up");
}

beforeEach(() => {
  for (const t of ["messages", "cursors", "init_state", "harvest_days", "workspace", "user_names", "threads",
                   "ledger", "channel_engagement", "app_meta"]) {
    _db.exec(`DELETE FROM ${t}`);
  }
});
// The store is shared with the other test files: leave no routine settings behind.
afterAll(() => { _db.exec("DELETE FROM app_meta"); });

describe("the daily routine", () => {
  test("its run reads the day, and nothing is left to resume", async () => {
    seedDone();
    const p = platform([{ ts: ago(600), user: "U8", text: "ship it friday" }]);
    await tickWith(p, { channels: ["C1"] });
    expect(p.calls).toContain("conversations_history");
    expect(harvestRanToday(ACCT, today())).toBe(true);
    expect(p.scheduled).toEqual([]);
    expect(p.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("its time follows the owner's harvest hour", async () => {
    seedDone();
    const p = platform();
    await tickWith(p, { channels: ["C1"], harvestHour: 8 });
    expect(p.dailyTimes).toEqual([[ROUTINE_ID, "08:17"]]);
    const q = platform();
    await tickWith(q, { channels: ["C1"] });
    expect(q.dailyTimes).toEqual([[ROUTINE_ID, "05:17"]]);
  });

  test("an unchanged harvest hour leaves the routine's time alone", async () => {
    seedDone();
    const first = platform();
    await tickWith(first, { channels: ["C1"] });
    expect(first.dailyTimes).toEqual([]);
    const again = platform();
    await tickWith(again, { channels: ["C1"], harvestHour: 5 });
    expect(again.dailyTimes).toEqual([]);
  });

  test("a quiet day that read nothing new is not resumed: no asking Slack every hour", async () => {
    seedDone();
    const p = platform([]);
    await tickWith(p, { channels: ["C1"] });
    expect(harvestRanToday(ACCT, today())).toBe(false);
    expect(p.scheduled).toEqual([]);
    expect(p.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("a run for another routine of the app is not a harvest", async () => {
    seedDone();
    const p = platform([{ ts: ago(600), user: "U8", text: "hello" }]);
    await slackDeskHooks.tick!({
      readRoutines: [{ id: "r2", appId: "slack-desk", appRoutineId: "morning-digest", trigger: { type: "schedule" } }],
      platform: p.ctx,
    } as any);
    expect(p.calls).toEqual([]);
  });
});

describe("harvest-resume: a pass that stops on its budget", () => {
  test("arms the resume an hour on, for today; the job finishes the day and is cancelled", async () => {
    seedDone();
    const p = platform(twelve());
    const before = Date.now();
    await tickWith(p, { channels: ["C1"], maxBlocks: 8, enforceTriage: false });
    expect(p.extracted.length).toBe(8);
    expect(harvestRanToday(ACCT, today())).toBe(false);

    expect(p.scheduled.length).toBe(1);
    const job = p.scheduled[0]!;
    expect(job.key).toBe(HARVEST_RESUME);
    expect(job.handler).toBe("harvestResume");
    expect(job.payload).toEqual({ day: today() });
    const at = Date.parse(job.at!);
    expect(at).toBeGreaterThanOrEqual(before + RESUME_AFTER_MS);
    expect(at).toBeLessThanOrEqual(Date.now() + RESUME_AFTER_MS);

    const q = platform(twelve());
    await runResume(q, job.payload);
    expect(q.extracted.length).toBe(4);
    expect(harvestRanToday(ACCT, today())).toBe(true);
    expect(q.scheduled).toEqual([]);
    expect(q.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("a resume still short of budget arms the next one", async () => {
    seedDone();
    const p = platform(twelve());
    await tickWith(p, { channels: ["C1"], maxBlocks: 4, enforceTriage: false });
    const q = platform(twelve());
    await runResume(q, p.scheduled[0]!.payload);
    expect(q.extracted.length).toBe(4);
    expect(q.scheduled.map((s) => s.key)).toEqual([HARVEST_RESUME]);
  });

  test("a job armed for an earlier day never starts a new day: that is the routine's own run", async () => {
    seedDone();
    const p = platform([{ ts: ago(600), user: "U8", text: "hello" }]);
    await runResume(p, { day: "2020-01-01" });
    expect(p.calls).toEqual([]);
    expect(p.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("with the routine switched off the job does nothing and is not re-armed", async () => {
    seedDone();
    markPartialSpend(ACCT, today(), 3, "block-budget");
    const off = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [], platform: off.ctx } as any);
    expect(off.scheduled).toEqual([]);

    const p = platform([{ ts: ago(600), user: "U8", text: "hello" }]);
    await runResume(p, { day: today() });
    expect(p.calls).toEqual([]);
    expect(p.scheduled).toEqual([]);
    expect(p.cancelled).toEqual([HARVEST_RESUME]);
  });
});

describe("work the hourly tick used to pick up, now on harvest-resume", () => {
  test("a first read that stopped on its read budget is retried an hour later, then the job is cancelled", async () => {
    markPartialSpend(ACCT, today(), READS_PER_PASS, "reads-exhausted");
    const p = platform([{ ts: ago(600), user: "U8", text: "sounds good" }]);
    const before = Date.now();
    await slackDeskHooks.initialize!({ reason: "account-added", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: p.ctx } as any);
    expect(getInit(ACCT)!.outcome).toBe("owed");
    expect(p.scheduled.length).toBe(1);
    expect(Date.parse(p.scheduled[0]!.at!)).toBeGreaterThanOrEqual(before + RESUME_AFTER_MS);

    _db.exec("DELETE FROM harvest_days");   // a fresh budget
    const q = platform([{ ts: ago(600), user: "U8", text: "sounds good" }]);
    await runResume(q, p.scheduled[0]!.payload);
    expect(getInit(ACCT)!.outcome).toBe("done");
    expect(q.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("a failed first read is retried by the job even with the routine off", async () => {
    const p = platform([], { refuse: true });
    await slackDeskHooks.initialize!({ reason: "account-added", accountIds: [ACCT], enabledRoutines: [], platform: p.ctx } as any);
    expect(getInit(ACCT)!.outcome).toBe("failed");
    expect(p.scheduled.map((s) => s.key)).toEqual([HARVEST_RESUME]);

    makeRetryDue();
    const q = platform([{ ts: ago(600), user: "U8", text: "sounds good" }]);
    await runResume(q, p.scheduled[0]!.payload);
    expect(getInit(ACCT)!.outcome).toBe("done");
  });

  test("failed first reads back off 1 h, 2 h, 4 h ... capped at 24 h, and a success resets it", async () => {
    const p = platform([], { refuse: true });
    const before = Date.now();
    await slackDeskHooks.initialize!({ reason: "account-added", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: p.ctx } as any);
    const gaps = [Date.parse(p.scheduled[0]!.at!) - before];
    for (let i = 0; i < 6; i++) {
      makeRetryDue();
      const q = platform([], { refuse: true });
      const t = Date.now();
      await runResume(q, { day: today() });
      gaps.push(Date.parse(q.scheduled[0]!.at!) - t);
    }
    const hours = gaps.map((g) => Math.round(g / RESUME_AFTER_MS));
    expect(hours).toEqual([1, 2, 4, 8, 16, 24, 24]);
    expect(RETRY_CAP_MS).toBe(24 * RESUME_AFTER_MS);

    makeRetryDue();
    const ok1 = platform([{ ts: ago(600), user: "U8", text: "sounds good" }]);
    await runResume(ok1, { day: today() });
    expect(getInit(ACCT)!.outcome).toBe("done");
    expect(getMeta<Record<string, unknown>>("firstReadRetry")).toEqual({});
  });

  test("a failed first read is not tried before its back-off is up", async () => {
    const p = platform([], { refuse: true });
    await slackDeskHooks.initialize!({ reason: "account-added", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: p.ctx } as any);
    const early = platform([{ ts: ago(600), user: "U8", text: "sounds good" }]);
    await runResume(early, { day: today() });
    expect(early.calls).toEqual([]);
    expect(getInit(ACCT)!.outcome).toBe("failed");
  });

  test("a day missed while the Flock was off is read straight after boot", async () => {
    seedDone();
    setMeta("routineConfig", { channels: ["C1"] });
    const p = platform();
    const before = Date.now();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: p.ctx } as any);
    expect(p.scheduled.length).toBe(1);
    const at = Date.parse(p.scheduled[0]!.at!);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThan(before + RESUME_AFTER_MS);
    expect(p.scheduled[0]!.payload).toEqual({ day: today() });
  });

  test("…but not when the owner has the routine off, nor when the day already ran", async () => {
    seedDone();
    setMeta("routineConfig", { channels: ["C1"] });
    const off = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [], platform: off.ctx } as any);
    expect(off.scheduled).toEqual([]);

    markHarvestRan(ACCT, today(), 2);
    const on = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: on.ctx } as any);
    expect(on.scheduled).toEqual([]);
    expect(on.cancelled).toEqual([HARVEST_RESUME]);
  });
});

describe("routine settings from initialize", () => {
  const settings = (values: Record<string, unknown>, enabled = true) =>
    [{ id: "r1", appRoutineId: ROUTINE_ID, enabled, cron: "17 5 * * *", values }];

  test("are stored at once: a new harvest hour moves the time, and the boot catch-up may read the day", async () => {
    seedDone();
    const p = platform();
    await slackDeskHooks.initialize!({
      reason: "onboarding", accountIds: [ACCT], routineSettings: settings({ channels: ["C1"], harvestHour: 7 }), platform: p.ctx,
    } as any);
    expect(getMeta("routineConfig")).toEqual({ channels: ["C1"], harvestHour: 7 });
    expect(p.dailyTimes).toEqual([[ROUTINE_ID, "07:17"]]);
    expect(p.scheduled.map((s) => s.payload)).toEqual([{ day: today(7) }]);

    const same = platform();
    await slackDeskHooks.initialize!({
      reason: "onboarding", accountIds: [ACCT], routineSettings: settings({ channels: ["C1"], harvestHour: 7 }), platform: same.ctx,
    } as any);
    expect(same.dailyTimes).toEqual([]);
  });

  test("a routine switched off there stops the daily work", async () => {
    seedDone();
    const p = platform();
    await slackDeskHooks.initialize!({
      reason: "onboarding", accountIds: [ACCT], routineSettings: settings({ channels: ["C1"] }, false), platform: p.ctx,
    } as any);
    expect(getMeta("routineOn")).toBe(false);
    expect(p.scheduled).toEqual([]);
  });
});

describe("the first boot after the upgrade (no routine settings stored yet)", () => {
  test("neither the boot catch-up nor the job runs a day's pass on default settings", async () => {
    seedDone();
    const boot = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: boot.ctx } as any);
    expect(boot.scheduled).toEqual([]);
    expect(boot.cancelled).toEqual([HARVEST_RESUME]);

    const job = platform([{ ts: ago(600), user: "U8", text: "hello" }]);
    await runResume(job, { day: today() });
    expect(job.calls).toEqual([]);
  });
});

describe("what a resume leaves alone", () => {
  test("a day whose reads are spent is not re-armed; a refusal with reads left still is", async () => {
    seedDone();
    setMeta("routineConfig", { channels: ["C1"] });
    markPartialSpend(ACCT, today(), READS_PER_PASS, "reads-exhausted");
    const spent = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: spent.ctx } as any);
    expect(spent.scheduled).toEqual([]);
    expect(spent.cancelled).toEqual([HARVEST_RESUME]);

    _db.exec("DELETE FROM harvest_days");
    markPartialSpend(ACCT, today(), 3, "reads-exhausted");
    const busy = platform();
    const before = Date.now();
    await slackDeskHooks.initialize!({ reason: "onboarding", accountIds: [ACCT], enabledRoutines: [ROUTINE_ID], platform: busy.ctx } as any);
    expect(busy.scheduled.length).toBe(1);
    expect(Date.parse(busy.scheduled[0]!.at!)).toBeGreaterThanOrEqual(before + RESUME_AFTER_MS);
  });

  test("a quiet day is not re-read when the job runs for another workspace", async () => {
    setMeta("routineConfig", { channels: ["C1"] });
    seedDone("quiet-acct");
    markPartialSpend("quiet-acct", today(), 2, null);
    seedDone();
    markPartialSpend(ACCT, today(), 2, "block-budget");
    const p = platform([]);
    await runResume(p, { day: today() });
    expect(p.calls.filter((c) => c === "conversations_history")).toEqual(["conversations_history"]);
  });
});

describe("account.removed", () => {
  test("initialize listens for it", async () => {
    const p = platform();
    await slackDeskHooks.initialize!({ reason: "onboarding", platform: p.ctx } as any);
    expect(p.subscribed).toEqual([{ event: "account.removed", handler: "accountRemoved" }]);
  });

  test("a removed Slack workspace is forgotten and its owed work dropped; other skills are not ours", async () => {
    markInitStarted(ACCT, "Connecting to Slack");
    markInitFinished(ACCT, "owed", "Reading more of your Slack in the next pass");
    setWorkspace(ACCT, { userId: "U1", userName: "me", team: "Acme", teamId: "T1", url: null });
    seedDone("other-acct");
    markHarvestRan("other-acct", today(), 1);
    const p = platform();
    await slackDeskJobs.accountRemoved!({ platform: p.ctx } as any, {
      kind: "event", event: "account.removed", handler: "accountRemoved", overflow: false,
      payloads: [{ skillId: "slack", accountId: ACCT }, { skillId: "gmail", accountId: "other-acct" }],
    });
    expect(listInit().map((r) => r.accountId)).toEqual(["other-acct"]);
    expect(p.cancelled).toEqual([HARVEST_RESUME]);
  });

  test("removed while its pass runs: forgotten when the pass ends, so nothing is written back", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const p = platform([], { refuse: true, gate });
    const init = slackDeskHooks.initialize!({ reason: "account-added", accountIds: [ACCT], platform: p.ctx } as any);
    await new Promise((r) => setImmediate(r));
    await slackDeskJobs.accountRemoved!({ platform: p.ctx } as any, {
      kind: "event", event: "account.removed", handler: "accountRemoved", overflow: false,
      payloads: [{ skillId: "slack", accountId: ACCT }],
    });
    expect(getInit(ACCT)).not.toBeNull();
    release();
    await init;
    expect(getInit(ACCT)).toBeNull();
    expect(knownAccounts()).toEqual([]);
    expect(getMeta<Record<string, unknown>>("firstReadRetry")).toEqual({});
  });
});
