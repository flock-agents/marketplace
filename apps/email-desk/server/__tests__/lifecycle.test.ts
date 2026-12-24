// Lifecycle (Task 2.10): the first read, its progress rows, its owed work as one-off jobs and "Delete my mail data". Expectations from
// the brief, spec §3 (an owner losing mail history or re-harvesting from scratch is an anti-goal) and §5.4, and the built-in
// desk's wording (mailbox-progress.ts), written before the code:
//   - initialize reads then learns the voice, one mailbox after the other, reporting the built-in desk's own lines;
//   - a db that already holds a mailbox's history (a last harvest, extracted rows, or a cursor) is not read from scratch;
//   - a first read that did not land stays owed ("Still finishing your email"), and its job reads it again after the backoff;
//   - owed work is a job armed when it arises and cancelled when it goes away: apps never poll;
//   - deleting needs the confirm flag and the person, empties the app's own data, and never touches memory or TODOs.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { Hono } from "hono";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openStore, _setStoreForTesting } from "../store";
import {
  createEmailDeskHooks, isInitialized, historyOf, STALL_MS, RETRY_BACKOFF_MS, DONE_VISIBLE_MS, failedFirstReads,
  READING_LABEL, VOICE_LABEL, STILL_LABEL, SETUP_DONE_LABEL,
  INIT_RETRY_JOB, LOOKBACK_JOB, ACCOUNT_REMOVED_JOB, initRetryKey, lookbackJobKey,
} from "../lifecycle";
import { runFirstRead, FIRST_READ_WINDOW, bookingLookbackKey, recordLookbackTry, _setLogForTesting } from "../routines/memory-extraction";
import { BOOKING_LOOKBACK } from "../routines/gather";
import { bookingRereadKey, BOOKING_REREAD_FLAG } from "../routines/booking-reread";
import { existsSync, writeFileSync } from "fs";
import { removalRoutes, BUSY_REFUSAL } from "../removal";
import { _setViewerCheckForTesting, type ViewerCheck } from "../routes/viewer";
import { MAIL_DELETED_AT_KEY, busyReason, mailDeletedAt } from "../mail-data";
import { beginWork, workInProgress, trackedRoutine, _resetWorkForTesting } from "../activity";
import { recordHarvestRun } from "../platform-ops";
import { memoryCadence, _resetTickCadenceForTesting } from "../routines/harvest-schedule";
import { putFollowUp } from "../routines/follow-up-store";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import type { KeptMail } from "../routines/gather";

const A1 = "acct-1";
const A2 = "acct-2";
const EMAILS: Record<string, string> = { [A1]: "me@acme.com", [A2]: "me@home.example" };

let db: Database;
let clock: number;
let events: string[];
let reports: Array<{ accountId: string; report: any }>;
let mid: Record<string, unknown>;
let lookbacks: string[];
/** Flock's jobs as the fake platform holds them: key -> the job, and what was asked of it in order. */
let jobs: Map<string, { handler: string; at?: string; payload?: any }>;
let jobCalls: string[];
let subscriptions: Map<string, string>;

function fakeJobs() {
  return {
    schedule: async (key: string, job: { handler: string; at?: string; payload?: unknown }) => {
      jobs.set(key, job); jobCalls.push(`schedule ${key}`);
      return { ok: true, data: { nextAt: job.at } };
    },
    cancel: async (key: string) => { jobCalls.push(`cancel ${key}`); return { ok: true, data: { cancelled: jobs.delete(key) } }; },
    on: async (event: string, handler: string) => { subscriptions.set(event, handler); return { ok: true, data: undefined }; },
    off: async (event: string) => { subscriptions.delete(event); return { ok: true, data: undefined }; },
    list: async () => ({ ok: true, data: { jobs: [], subscriptions: [] } }),
  };
}

function platform(accounts: string[] = [A1, A2]): any {
  return {
    appId: "email-desk", pairedAgent: { id: "pa-1", name: "Butler" }, dataDir: "test", configured: true,
    connectors: { accounts: async () => ({ ok: true, data: { accounts: accounts.map((id) => ({ accountId: id, email: EMAILS[id] ?? null, label: null })) } }) },
    progress: { report: async (accountId: string, report: any) => { reports.push({ accountId, report }); return { ok: true, data: undefined }; } },
    jobs: fakeJobs(),
  };
}

/** Delivers the job `key` as Flock does when it comes due: once (a one-off is gone after), to its named handler. */
async function runJob(h: ReturnType<typeof hooks>["h"], p: any, key: string): Promise<void> {
  const job = jobs.get(key);
  if (!job) throw new Error(`no job ${key}`);
  jobs.delete(key);
  await h.jobs[job.handler]!({ platform: p } as any, { kind: "job", key, handler: job.handler, dueAt: job.at ?? "", payload: job.payload });
}

/** A job item for `accountId` delivered without its key having been armed here (a repeat delivery, or one armed earlier). */
const jobItem = (handler: string, accountId: string) => ({ kind: "job" as const, key: `${handler}:${accountId}`, handler, dueAt: "", payload: { accountId } });
const iso = (ms: number) => new Date(ms).toISOString();

function hooks(over: Parameters<typeof createEmailDeskHooks>[0] = {}, p = platform()) {
  const h = createEmailDeskHooks({
    platform: () => p, now: () => clock, sleep: async () => {}, log: () => {},
    firstRead: async (_p, a) => { events.push(`read ${a}`); return "read"; },
    voice: async (_p, a) => { events.push(`voice ${a}`); return { started: true }; },
    settle: async () => 0,
    lookback: async (_p, a) => { lookbacks.push(a); return "read"; },
    ...over,
  });
  return { h, p };
}

const seedExtracted = (account: string) =>
  db.run("INSERT INTO ingest_comprehension (source_id, account_id, event_id, consumer, state, reason, attempts, updated_at) VALUES ('gmail', ?, 'm1', 'memory', 'extracted', 'handed_over', 0, 1)", [account]);
const seedCursor = (account: string) =>
  db.run("INSERT INTO ingest_cursors (source_id, account_id, cursor, updated_at) VALUES ('gmail', ?, '1700000000000', 1)", [account]);

beforeEach(() => {
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-life-")));
  _setStoreForTesting(db);
  clock = Date.UTC(2026, 10, 23, 9, 0);
  events = [];
  reports = [];
  mid = {};
  lookbacks = [];
  jobs = new Map();
  jobCalls = [];
  subscriptions = new Map();
});
afterEach(() => {
  _setStoreForTesting(null);
  db.close();
});

describe("initialize", () => {
  test("initialize runs extract then voice per mailbox, reporting progress with today's wording", async () => {
    const { h, p } = hooks({
      firstRead: async (_p, a) => { events.push(`read ${a}`); mid[`read:${a}`] = await h.progress!(); return "read"; },
      voice: async (_p, a) => { events.push(`voice ${a}`); mid[`voice:${a}`] = await h.progress!(); return { started: true }; },
    });
    await h.initialize!({ reason: "onboarding", platform: p });
    // One mailbox after the other: its read, then its voice, then the next mailbox.
    expect(events).toEqual([`read ${A1}`, `voice ${A1}`, `read ${A2}`, `voice ${A2}`]);
    // The words of the built-in desk, in the built-in desk's order, per mailbox.
    for (const a of [A1, A2]) {
      const lines = reports.filter((r) => r.accountId === a).map((r) => r.report);
      expect(lines.map((l) => l.status)).toEqual(["in_progress", "in_progress", "in_progress", "done"].slice(0, lines.length));
      expect(lines.find((l) => l.phase === "reading")).toMatchObject({ status: "in_progress", activeLabel: "Reading your email and learning about you…" });
      expect(lines.find((l) => l.phase === "voice")).toMatchObject({ status: "in_progress", activeLabel: "Learning your email communication style…" });
      expect(lines[lines.length - 1]).toEqual({ status: "done", phase: "drafting", doneLabel: "Setup complete. Your assistant will prepare replies as mail arrives." });
    }
    // The rows the panel showed while it ran.
    const rowOf = (key: string, a: string) => (mid[key] as any[]).find((i) => i.id === a);
    expect(rowOf(`read:${A1}`, A1)).toEqual({ id: A1, title: EMAILS[A1], message: READING_LABEL, state: "running" });
    expect(rowOf(`voice:${A1}`, A1)).toEqual({ id: A1, title: EMAILS[A1], message: VOICE_LABEL, state: "running" });
    // Setup is done for both, and the row says so, then goes after its linger.
    expect(await h.progress!()).toEqual([
      { id: A1, title: EMAILS[A1], message: SETUP_DONE_LABEL, state: "done" },
      { id: A2, title: EMAILS[A2], message: SETUP_DONE_LABEL, state: "done" },
    ]);
    clock += DONE_VISIBLE_MS;
    expect(await h.progress!()).toEqual([]);
    expect(h.status!(A1)).toBe(true);
  });

  test("the panel counts the emails read so far while reading", async () => {
    const { h, p } = hooks({
      firstRead: async (_p, a) => { seedExtracted(a); db.run("INSERT INTO ingest_comprehension (source_id, account_id, event_id, consumer, state, attempts, updated_at) VALUES ('gmail', ?, 'm2', 'memory', 'extracted', 0, 1)", [a]); mid.read = await h.progress!(); return "read"; },
    }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect((mid.read as any[])[0]).toMatchObject({ message: "Read 2 emails so far", state: "running" });
  });

  test("a voice crawl that did not start leaves the voice row unfinished, so the catch-up tries again soon", async () => {
    const { h, p } = hooks({ voice: async () => ({ started: false, reason: "no_model" }) }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(db.query("SELECT finished_at, outcome FROM lifecycle_state WHERE account_id = ? AND stage = 'voice'").get(A1)).toEqual({ finished_at: null, outcome: null });
  });

  test("a crawl's own outcome on the voice row is kept, never overwritten with done", async () => {
    const { h, p } = hooks({
      voice: async (_p, a) => {
        db.run("UPDATE lifecycle_state SET finished_at = ?, outcome = 'failed' WHERE account_id = ? AND stage = 'voice'", [clock, a]);
        return { started: true };
      },
    }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(db.query("SELECT outcome FROM lifecycle_state WHERE account_id = ? AND stage = 'voice'").get(A1)).toEqual({ outcome: "failed" });
  });

  test("initialize for named accounts reads only those", async () => {
    const { h, p } = hooks();
    await h.initialize!({ reason: "account-added", accountIds: [A2], platform: p });
    expect(events).toEqual([`read ${A2}`, `voice ${A2}`]);
  });

  test("a mailbox another reader holds is read again, then goes on", async () => {
    let tries = 0;
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); return ++tries < 3 ? "busy" : "read"; } }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events.filter((e) => e.startsWith("read")).length).toBe(3);
    expect(isInitialized(db, A1, clock)).toBe(true);
  });

  test("a first read that did not land stays owed, says so, and a failing voice crawl does not stop setup", async () => {
    const { h, p } = hooks({
      firstRead: async () => "failed",
      voice: async () => { throw new Error("no model"); },
    }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(reports[reports.length - 1]!.report).toEqual({ status: "owed", phase: "reading", activeLabel: STILL_LABEL });
    expect(await h.progress!()).toEqual([{ id: A1, title: EMAILS[A1], message: STILL_LABEL, state: "running" }]);
    expect(isInitialized(db, A1, clock)).toBe(false);
    // The gate is released: the mailbox's sequence ended.
    expect(h.status!(A1)).toBe(true);
  });

  test("a throw in the first read leaves the mailbox owed, never a hanging row", async () => {
    const { h, p } = hooks({ firstRead: async () => { throw new Error("boom"); } }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(reports[reports.length - 1]!.report.status).toBe("owed");
    expect(h.status!(A1)).toBe(true);
  });

  test("a second initialize for a mailbox that is done reads nothing", async () => {
    const { h, p } = hooks({}, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    events.length = 0;
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual([]);
    expect(reports[reports.length - 1]!.report).toMatchObject({ status: "done" });
  });

  test("owner's db with an old cursor: initialize does not re-harvest from scratch", async () => {
    // The moved db: the built-in desk's journal, its extracted ledger and its cursor, and no lifecycle row (it kept that
    // elsewhere). Each of the three is enough alone; a fresh mailbox is read.
    seedExtracted(A1);
    seedCursor(A2);
    recordHarvestRun("acct-3", clock - 3_600_000);
    expect(historyOf(db, A1)).toBe("extracted");
    expect(historyOf(db, A2)).toBe("cursor");
    expect(historyOf(db, "acct-3")).toBe("last_harvest");
    expect(historyOf(db, "acct-4")).toBeNull();
    const all = [A1, A2, "acct-3", "acct-4"];
    const { h, p } = hooks({}, platform(all));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual(["read acct-4", "voice acct-4"]);
    // The others are done at once, and the db now says so: the next run continues incrementally.
    for (const a of [A1, A2, "acct-3"]) {
      expect(reports.filter((r) => r.accountId === a).map((r) => r.report)).toEqual([{ status: "done", phase: "drafting", doneLabel: SETUP_DONE_LABEL }]);
      expect(db.query("SELECT outcome FROM lifecycle_state WHERE account_id = ? AND stage = 'sequence'").get(a)).toEqual({ outcome: "done" });
    }
    // Nothing was written to the journal or its cursor by the check.
    expect(db.query("SELECT cursor FROM ingest_cursors WHERE account_id = ?").get(A2)).toEqual({ cursor: "1700000000000" });
  });

  test("a cursor row with no cursor value is not history", () => {
    db.run("INSERT INTO ingest_cursors (source_id, account_id, cursor, updated_at) VALUES ('gmail', ?, NULL, 1)", [A1]);
    expect(historyOf(db, A1)).toBeNull();
  });
});

describe("a mailbox waiting behind a long sequence", () => {
  test("is not taken for dead: read once, held by the gate until read, never queued twice", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const { h, p } = hooks({
      firstRead: async (_p, a) => { events.push(`read ${a}`); if (a === A1) { await held; } return "read"; },
    });
    const first = h.initialize!({ reason: "onboarding", platform: p });
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual([`read ${A1}`]);
    clock += STALL_MS + 60_000; // the first sequence outlives the stall bound
    expect(h.status!(A2)).toBe(false);
    // A retry or lookback job delivered for it meanwhile, and another initialize, queue nothing.
    await h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A2));
    await h.jobs[LOOKBACK_JOB]!({ platform: p } as any, jobItem(LOOKBACK_JOB, A2));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual([`read ${A1}`]);
    expect(h.status!(A2)).toBe(false);
    release();
    await first;
    expect(events.filter((e) => e === `read ${A2}`).length).toBe(1);
    expect(events.filter((e) => e === `voice ${A2}`).length).toBe(1);
    expect(h.status!(A2)).toBe(true);
  });
});

describe("status", () => {
  test("a mailbox with no row and no history is not initialized: no routine reads it before its first read", () => {
    const { h } = hooks();
    expect(h.status!(A1)).toBe(false);
    // History alone (a moved owner db) is initialized.
    seedCursor(A2);
    expect(h.status!(A2)).toBe(true);
  });

  test("held while a sequence is live, released when it ends or stalls", () => {
    const { h } = hooks();
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, last_progress_at, updated_at) VALUES (?, 'sequence', ?, ?, ?)", [A1, clock, clock, clock]);
    expect(h.status!(A1)).toBe(false);
    clock += STALL_MS;
    expect(h.status!(A1)).toBe(true);
  });
});

describe("owed work as one-off jobs (no tick, no timer)", () => {
  test("a first read that did not land arms its retry at the backoff; the job reads again, and once read the retry is cancelled", async () => {
    let tries = 0;
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); return ++tries === 1 ? "failed" : "read"; } }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(jobs.get(initRetryKey(A1))).toEqual({ handler: INIT_RETRY_JOB, at: iso(clock + RETRY_BACKOFF_MS[0]), payload: { accountId: A1 } });
    clock += RETRY_BACKOFF_MS[0];
    await runJob(h, p, initRetryKey(A1));
    expect(events).toEqual([`read ${A1}`, `voice ${A1}`, `read ${A1}`, `voice ${A1}`]);
    expect(isInitialized(db, A1, clock)).toBe(true);
    expect(jobs.has(initRetryKey(A1))).toBe(false);
    expect(jobCalls.at(-2)).toBe(`cancel ${initRetryKey(A1)}`);
  });

  test("a retry that fails again arms its own next try, backing off 15 min, 1 h, 4 h, then 6 h each time; a landed read resets it", async () => {
    let fail = true;
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); if (fail) throw new Error("boom"); return "read"; } }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    for (const wait of [15, 60, 240, 360, 360].map((m) => m * 60_000)) {
      expect(jobs.get(initRetryKey(A1))?.at).toBe(iso(clock + wait));
      clock += wait;
      await runJob(h, p, initRetryKey(A1));
    }
    expect(failedFirstReads(db, A1)).toBe(6);
    // A start inside the backoff reads nothing and keeps the backoff where it was.
    const reads = events.length;
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toHaveLength(reads);
    expect(jobs.get(initRetryKey(A1))?.at).toBe(iso(clock + 6 * 60 * 60_000));
    fail = false;
    clock += 6 * 60 * 60_000;
    await runJob(h, p, initRetryKey(A1));
    expect(failedFirstReads(db, A1)).toBe(0);
    expect(jobs.has(initRetryKey(A1))).toBe(false);
    // A later failure starts the backoff over.
    db.run("UPDATE lifecycle_state SET outcome = 'failed' WHERE account_id = ? AND stage = 'sequence'", [A1]);
    fail = true;
    await h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1));
    expect(jobs.get(initRetryKey(A1))?.at).toBe(iso(clock + RETRY_BACKOFF_MS[0]));
  });

  // Review: Flock starts the app again (initialize, no accounts named) whenever a routine is toggled or edited.
  test("initialize run again inside a failed read's backoff reads nothing; past it, or naming the mailbox, it reads", async () => {
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); return "failed"; } }, platform([A1, A2]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events.filter((e) => e.startsWith("read"))).toEqual([`read ${A1}`, `read ${A2}`]);
    events.length = 0;
    await h.initialize!({ reason: "onboarding", platform: p });
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual([]);
    expect(jobs.get(initRetryKey(A1))?.at).toBe(iso(clock + RETRY_BACKOFF_MS[0]));
    // The account added again (named): read now.
    await h.initialize!({ reason: "account-added", accountIds: [A2], platform: p });
    expect(events).toEqual([`read ${A2}`, `voice ${A2}`]);
    // Past the backoff a start reads it.
    events.length = 0;
    clock += RETRY_BACKOFF_MS[0];
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events.filter((e) => e.startsWith("read"))).toEqual([`read ${A1}`]);
  });

  // Review: initialize and an overdue retry job found the mailbox idle across an await and both read it.
  test("an overdue retry job delivered while initialize runs reads the mailbox once", async () => {
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); return "read"; } }, platform([A1]));
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at) VALUES (?, 'sequence', 1, 2, 'failed', 2, 2)", [A1]);
    await Promise.all([
      h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1)),
      h.initialize!({ reason: "onboarding", platform: p }),
      h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1)),
    ]);
    expect(events).toEqual([`read ${A1}`, `voice ${A1}`]);
  });

  test("a running booking lookback is work in progress: the delete waits for it", async () => {
    let release!: () => void;
    let during = null as string | null;
    const { h, p } = hooks({ lookback: (_p, a) => { lookbacks.push(a); during = busyReason(); return new Promise((r) => { release = () => r("read"); }); } }, platform([A1]));
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at) VALUES (?, 'sequence', 1, 2, 'done', 2, 2)", [A1]);
    await h.initialize!({ reason: "onboarding", platform: p });
    const run = runJob(h, p, lookbackJobKey(A1));
    await new Promise((r) => setTimeout(r, 10));
    expect(during).toBe(`booking lookback of ${A1}`);
    release();
    await run;
    expect(busyReason()).toBeNull();
  });

  test("the retry job does nothing for a mailbox already set up, no longer the person's, or being read now", async () => {
    const { h, p } = hooks({}, platform([A1]));
    // Set up meanwhile (a start's initialize read it).
    await h.initialize!({ reason: "onboarding", platform: p });
    events.length = 0;
    await h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1));
    // Removed from Gmail.
    await h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A2));
    expect(events).toEqual([]);
    // Delivered twice: safe, one read.
    db.run("UPDATE lifecycle_state SET outcome = 'failed' WHERE account_id = ? AND stage = 'sequence'", [A1]);
    await Promise.all([
      h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1)),
      h.jobs[INIT_RETRY_JOB]!({ platform: p } as any, jobItem(INIT_RETRY_JOB, A1)),
    ]);
    expect(events).toEqual([`read ${A1}`, `voice ${A1}`]);
  });

  test("a sequence whose process died is resumed by the next start's initialize; a mailbox with no row and no history is read", async () => {
    const { h, p } = hooks({}, platform([A1, A2]));
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, last_progress_at, updated_at) VALUES (?, 'sequence', ?, ?, ?)", [A1, clock - STALL_MS - 1, clock - STALL_MS - 1, clock]);
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual([`read ${A1}`, `voice ${A1}`, `read ${A2}`, `voice ${A2}`]);
    // Set up: nothing owed, no job left.
    expect([...jobs.keys()]).toEqual([lookbackJobKey(A1), lookbackJobKey(A2)]);
  });

  test("no heartbeat: no timer runs during a sequence, and each step stamps the sequence's sign of life", async () => {
    const seen: Record<string, number | null> = {};
    const lastOf = () => (db.query("SELECT last_progress_at FROM lifecycle_state WHERE account_id = ? AND stage = 'sequence'").get(A1) as { last_progress_at: number | null }).last_progress_at;
    const start = clock;
    const intervals: unknown[] = [];
    const real = globalThis.setInterval;
    globalThis.setInterval = ((...a: unknown[]) => { intervals.push(a); return (real as (...x: unknown[]) => unknown)(...a); }) as unknown as typeof real;
    try {
      const { h, p } = hooks({
        // A long first read: past the stall bound, still alive (claimed), the gate holds and the delete waits.
        firstRead: async () => { clock += STALL_MS + 60_000; seen.read = lastOf(); seen.gate = h.status!(A1) ? 1 : 0; seen.busy = busyReason() ? 1 : 0; return "read"; },
        voice: async () => { seen.voice = lastOf(); clock += 5 * 60_000; return { started: true }; },
      }, platform([A1]));
      await h.initialize!({ reason: "onboarding", platform: p });
      expect(intervals).toEqual([]);
      expect(seen).toEqual({ read: start, gate: 0, busy: 1, voice: start + STALL_MS + 60_000 });
      expect(lastOf()).toBe(clock);
      expect(busyReason()).toBeNull();
    } finally {
      globalThis.setInterval = real;
    }
  });

  test("a read's end takes down a replied follow-up TODO, only for a mailbox that has one", async () => {
    const settled: string[] = [];
    const { h, p } = hooks({ settle: async (_p, a, owner) => { settled.push(`${a}:${owner}`); return 0; } }, platform([A1, A2]));
    putFollowUp({ accountId: A2, threadId: "t1", ownerMsgKey: "k", status: "offered", checkedAt: clock - 1000 });
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(settled).toEqual([`${A2}:${EMAILS[A2]}`]);
  });

  test("initialize follows account.removed; a removed Gmail account's jobs are cancelled, other accounts' kept", async () => {
    const { h, p } = hooks({ firstRead: async () => "failed" }, platform([A1, A2]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(subscriptions.get("account.removed")).toBe(ACCOUNT_REMOVED_JOB);
    expect([...jobs.keys()].sort()).toEqual([initRetryKey(A1), initRetryKey(A2)]);
    const removed = { kind: "event" as const, event: "account.removed" as const, handler: ACCOUNT_REMOVED_JOB, overflow: false,
      payloads: [{ skillId: "gmail", accountId: A1 }, { skillId: "slack", accountId: A2 }] };
    await h.jobs[ACCOUNT_REMOVED_JOB]!({ platform: p } as any, removed);
    expect([...jobs.keys()]).toEqual([initRetryKey(A2)]);
    expect(jobCalls).toContain(`cancel ${lookbackJobKey(A1)}`);
  });
});

describe("the first read reuses the routine's run", () => {
  const mail = (n: number): KeptMail => ({
    accountId: A1, threadId: `t-${n}`, messageId: `m-${n}`, from: `Asha <asha${n}@acme.com>`, to: "me@acme.com",
    date: new Date(Date.UTC(2026, 10, 23, 9, n)).toISOString(), subject: `Subject ${n}`,
    body: `From: Asha <asha${n}@acme.com>\nAre you free? (${n})${THREAD_BODY_SEPARATOR}From: Asha <asha${n}@acme.com>\nReply please.`,
    mailboxKind: "work", draftEligible: true,
  });
  function ctx(extractOk = true) {
    const woke: string[] = [];
    const extracted: any[] = [];
    const c: any = {
      routine: { id: "app", appRoutineId: "app", handler: "app", agentId: "pa-1", name: "Email Desk", accounts: { gmail: A1 }, trigger: {}, values: {} },
      trigger: "manual",
      platform: {
        appId: "email-desk", dataDir: "test", pairedAgent: { id: "pa-1", name: "Butler" },
        connectors: { accounts: async () => ({ ok: true, data: { accounts: [{ accountId: A1, email: EMAILS[A1], label: null }] } }) },
        memory: { extract: async (items: any[]) => { extracted.push(...items); return extractOk ? { ok: true, data: { ok: true, processedItems: items.length, failedItems: 0, deferredItems: 0 } } : { ok: false, reason: "refused" }; } },
        tasks: { list: async () => ({ ok: true, data: { tasks: [] } }) },
      },
      connectors: { exec: async () => ({ ok: false, reason: "unused" }) },
      wakeAgent: async (m: string) => { woke.push(m); return { ok: true, data: {} }; },
      notify: async () => ({ ok: true, data: { delivered: 0 } }),
      state: { get: () => null, set: () => {} },
    };
    return { c, woke, extracted };
  }
  const gather = (kept: KeptMail[], over: object = {}) => async () => ({ kept, skipped: 0, deferred: 0, cursor: "1", ...over }) as any;
  beforeEach(() => _setLogForTesting(() => {}));
  afterEach(() => _setLogForTesting(null));

  test("mail goes into memory and is handed over, the day is not stamped (R27), nothing wakes the agent", async () => {
    const { c, woke, extracted } = ctx();
    const handed: string[][] = [];
    const out = await runFirstRead(c, A1, EMAILS[A1], { gather: gather([mail(1)]), handOver: (ids) => { handed.push([...ids]); } });
    expect(out).toBe("read");
    expect(extracted.length).toBe(1);
    expect(handed).toEqual([["m-1"]]);
    expect(woke).toEqual([]);
    // R27: the first read never closes the day (the morning run stays owed). "Already set up" rests on the sequence row
    // initialize writes, else on the extracted ledger rows and the cursor a real read leaves (historyOf).
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`last_harvest:${A1}`)).toBeNull();
    // The reply offer waits for the routine's run, which wakes for it.
    expect(db.query("SELECT COUNT(*) AS n FROM app_meta WHERE key LIKE 'draft-offer:%'").get()).toEqual({ n: 1 });
  });

  test("a held mailbox is busy and stamps nothing; a refused extraction fails and leaves the mail pending", async () => {
    const a = ctx();
    expect(await runFirstRead(a.c, A1, null, { gather: gather([], { busy: true, note: "mailbox busy" }) })).toBe("busy");
    expect(historyOf(db, A1)).toBeNull();
    const b = ctx(false);
    const handed: string[][] = [];
    expect(await runFirstRead(b.c, A1, null, { gather: gather([mail(1)]), handOver: (ids) => { handed.push([...ids]); } })).toBe("failed");
    expect(handed).toEqual([]);
    expect(historyOf(db, A1)).toBeNull();
    expect(await runFirstRead(a.c, A1, null, { gather: async () => { throw new Error("list failed"); } })).toBe("failed");
  });

  test("a first read whose mailbox was not read through (stopped) is failed, so its retry job reads again", async () => {
    const { c } = ctx();
    expect(await runFirstRead(c, A1, null, { gather: gather([], { stopped: "session_not_ready", note: "mailbox not read (session_not_ready)" }) })).toBe("failed");
  });

  test("a first read that handed mail over still reads as set up without a stamp (extracted rows, cursor)", () => {
    seedExtracted(A1);
    seedCursor(A1);
    expect(historyOf(db, A1)).toBe("extracted");
    expect(isInitialized(db, A1, clock)).toBe(true);
  });

  test("the window is the built-in desk's landing window", () => {
    expect(FIRST_READ_WINDOW).toEqual({ openDays: 14, horizonDays: 30, maxThreads: 10, lookback: { days: 180, maxThreads: 40 } });
    expect(FIRST_READ_WINDOW.lookback).toBe(BOOKING_LOOKBACK);
  });
});

describe("delete my mail data", () => {
  /** The proxy's stamp on a page request (Flock viewer-sig.ts); here "proxy-sig:<viewer>" stands for a real signature. */
  const stamp = (viewer: string, sig = `proxy-sig:${viewer}`) => ({ "x-flock-viewer-ts": "1766570000000", "x-flock-viewer-sig": sig });
  const PERSON = { "x-flock-user": "u1", "x-flock-role": "member", "content-type": "application/json", ...stamp("u1") };
  /** Flock's viewer check, as its route answers: the proxy's own signature, naming the copy's person ("u1"), else 403. */
  const flockCheck: ViewerCheck = async ({ viewer, sig }) =>
    sig === `proxy-sig:${viewer}` && viewer === "u1" ? { ok: true, data: { person: "u1" } } : { ok: false, status: 403, reason: "platform 403" };
  beforeEach(() => _setViewerCheckForTesting(flockCheck));
  afterEach(() => _setViewerCheckForTesting(null));
  let withdrawn: string[];
  let memoryCalls: number;
  function removalPlatform(): any {
    return {
      ...platform([A1]),
      tasks: { withdraw: async (ref: string) => { withdrawn.push(ref); return { ok: true, data: undefined }; }, publish: async () => ({ ok: true, data: {} }) },
      memory: { extract: async () => { memoryCalls++; return { ok: true, data: {} }; } },
    };
  }
  const app = () => new Hono().route("/", removalRoutes(() => removalPlatform()) as never);
  const post = (headers: Record<string, string>, body?: unknown) =>
    app().request("/api/mail-data/delete", { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const count = (t: string) => (db.query(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;

  beforeEach(() => { withdrawn = []; memoryCalls = 0; _resetWorkForTesting(); });

  function seedMail() {
    seedExtracted(A1);
    seedCursor(A1);
    db.run("INSERT INTO ingest_events (source_id, account_id, event_id, kind, ts, created_at) VALUES ('gmail', ?, 'm1', 'email', 1, 1)", [A1]);
    db.run("INSERT INTO reply_messages (account_id, thread_id, kind, from_addr, body, updated_at) VALUES (?, 't1', 'reply', 'a@b.c', 'hello', 1)", [A1]);
    db.run("INSERT INTO voice_profile (account_id, dimension, value, source, updated_at) VALUES (?, 'greeting', 'Hi', 'voice-crawl', 1)", [A1]);
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at) VALUES (?, 'sequence', 1, 2, 'done', 2, 2)", [A1]);
    recordHarvestRun(A1);
  }

  test("delete needs the confirm flag and removes only the app's own data", async () => {
    seedMail();
    // No confirm, a wrong confirm, no body: nothing goes.
    expect((await post(PERSON, {})).status).toBe(400);
    expect((await post(PERSON, { confirm: "true" })).status).toBe(400);
    expect((await post(PERSON)).status).toBe(400);
    expect(count("ingest_events")).toBe(1);
    // An agent, a shared viewer and nobody are refused even with the confirm.
    expect((await post({ ...PERSON, "x-flock-agent": "pa-1" }, { confirm: true })).status).toBe(403);
    expect((await post({ ...PERSON, "x-flock-role": "app_viewer" }, { confirm: true })).status).toBe(403);
    expect((await post({ "content-type": "application/json" }, { confirm: true })).status).toBe(403);
    // A bare header straight to the app's port, a half or forged stamp, another person truly signed: all refused.
    const bare = { "x-flock-user": "u1", "x-flock-role": "member", "content-type": "application/json" };
    for (const headers of [bare, { ...bare, "x-flock-viewer-sig": "proxy-sig:u1" }, { ...bare, ...stamp("u1", "forged") },
      { ...bare, "x-flock-user": "u2", ...stamp("u2") }]) {
      expect((await post(headers, { confirm: true })).status).toBe(403);
    }
    expect(count("ingest_events")).toBe(1);
    expect(count("ingest_events")).toBe(1);

    const res = await post(PERSON, { confirm: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).ok).toBe(true);
    for (const t of ["ingest_events", "ingest_comprehension", "ingest_cursors", "reply_messages", "voice_profile"]) expect(count(t)).toBe(0);
    // What stays: the sequence row (done) and the delete's watermark, nothing else of app_meta.
    expect(db.query("SELECT account_id, stage, outcome FROM lifecycle_state").all()).toEqual([{ account_id: A1, stage: "sequence", outcome: "done" }]);
    expect((db.query("SELECT key FROM app_meta").all() as any[]).map((r) => r.key)).toEqual([MAIL_DELETED_AT_KEY]);
    expect(mailDeletedAt()).toBeGreaterThan(0);
    // Deleted for good: SQLite's secure delete was on, and the file was vacuumed (no free pages keep old rows).
    expect((db.query("PRAGMA freelist_count").get() as any).freelist_count).toBe(0);
    // Idempotent.
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
  });

  test("delete then a start: no first read again, and the gate stays open", async () => {
    seedMail();
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
    const { h, p } = hooks({}, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toEqual([]);
    expect(h.status!(A1)).toBe(true);
    expect(isInitialized(db, A1, clock)).toBe(true);
  });

  test("a mailbox Flock knows with no sequence row also gets one, so it is not read from scratch", async () => {
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
    expect(db.query("SELECT outcome FROM lifecycle_state WHERE account_id = ? AND stage = 'sequence'").get(A1)).toEqual({ outcome: "done" });
  });

  test("open draft cards and offered follow-up TODOs are withdrawn; memory is never called", async () => {
    seedMail();
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at, id) VALUES (?, 't-open', 'gm-1', 'x', 1, 'd-open')", [A1]);
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at, sent_at, id) VALUES (?, 't-sent', 'gm-2', 'x', 1, 2, 'd-sent')", [A1]);
    putFollowUp({ accountId: A1, threadId: "t-off", ownerMsgKey: "k", status: "offered", checkedAt: 1, offeredAt: 1 });
    putFollowUp({ accountId: A1, threadId: "t-wait", ownerMsgKey: "k", status: "waiting", checkedAt: 1 });
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
    expect(withdrawn.sort()).toEqual(["draft:d-open", "follow-up:t-off"]);
    expect(memoryCalls).toBe(0);
    expect(count("draft_records")).toBe(0);
    expect(count("follow_up_state")).toBe(0);
  });

  test("refused while a first read runs or a routine runs, and nothing is deleted", async () => {
    seedMail();
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const { h, p } = hooks({ firstRead: async () => { await held; return "read"; } }, platform([A2]));
    const first = h.initialize!({ reason: "onboarding", platform: p });
    await new Promise((r) => setTimeout(r, 10));
    const live = await post(PERSON, { confirm: true });
    expect(live.status).toBe(409);
    expect(((await live.json()) as any).error).toBe(BUSY_REFUSAL);
    expect(count("ingest_events")).toBe(1);
    release();
    await first;

    const end = beginWork("memory-extraction");
    expect((await post(PERSON, { confirm: true })).status).toBe(409);
    expect(count("ingest_events")).toBe(1);
    end();
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
  });

  test("a sequence row left by a dead process does not block the delete", async () => {
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, last_progress_at, updated_at) VALUES (?, 'sequence', 1, 1, 1)", [A2]);
    expect((await post(PERSON, { confirm: true })).status).toBe(200);
  });

  test("the app's page says only new mail is read after a delete", async () => {
    const html = await Bun.file(join(import.meta.dir, "..", "..", "src", "pages", "EmailDeskPage.tsx")).text();
    expect(html).toContain("Only new mail from now on is read.");
    expect(html).not.toContain("New mail is read again after this.");
  });

  test("the routines are counted as work while they run", async () => {
    let seen: string[] = [];
    const wrapped = trackedRoutine("memory-extraction", async () => { seen = workInProgress(); });
    await wrapped({} as any);
    expect(seen).toEqual(["memory-extraction"]);
    expect(workInProgress()).toEqual([]);
  });
});

describe("tick: the platform's harvest cadence (R25)", () => {
  afterEach(() => { _resetTickCadenceForTesting(); });
  test("a tick's cadence is what Build memory's runs are owed on; the routine's hour stays its own", async () => {
    const { h, p } = hooks();
    const harvest = { tz: "Europe/London", window: { days: [1, 2, 3, 4, 5], start: 8, end: 18 }, everyHours: 2, morningHour: 5, extraHours: [7] };
    await h.tick!({ readRoutines: [], platform: p, harvest });
    expect(memoryCadence(6)).toEqual({ ...harvest, morningHour: 6 });
  });
  test("a tick from an older Flock (no cadence) keeps the last one", async () => {
    const { h, p } = hooks();
    const harvest = { tz: "Asia/Kolkata", window: { days: [0, 1, 2, 3, 4, 5, 6], start: 9, end: 19 }, everyHours: 1, morningHour: 5 };
    await h.tick!({ readRoutines: [], platform: p, harvest });
    await h.tick!({ readRoutines: [], platform: p });
    expect(memoryCadence(5).tz).toBe("Asia/Kolkata");
  });
});

// A mailbox whose first read finished before the booking lookback existed (the owner's live Gmail, 2026-11-29) gets it once,
// on its own job, without reconnecting: done is app_meta `booking-lookback:<account>`, which the lookback run writes.
describe("the booking lookback job, for a mailbox read before it", () => {
  const markDone = (a: string) => db.run("INSERT INTO app_meta (key, value, updated_at) VALUES (?, '1', 1)", [bookingLookbackKey(a)]);
  const done = (a: string) =>
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at) VALUES (?, 'sequence', ?, ?, 'done', ?, ?)",
      [a, clock - 1e7, clock - 1e7, clock - 1e7, clock]);

  // Live 2026-11-29: the lookback waited for the next hourly tick. Flock asks the app to initialize its accounts every time it
  // starts (an update included): the job is armed there, due now.
  test("a start arms it due now for an initialized mailbox; the job runs it once, then it is cancelled for good", async () => {
    const { h, p } = hooks({ lookback: async (_p, a) => { lookbacks.push(a); markDone(a); return "read"; } }, platform([A1]));
    done(A1);
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(jobs.get(lookbackJobKey(A1))).toEqual({ handler: LOOKBACK_JOB, at: iso(clock), payload: { accountId: A1 } });
    // No first read again, and setup still says done.
    expect(events).toEqual([]);
    expect(reports.at(-1)).toMatchObject({ accountId: A1, report: { status: "done" } });
    await runJob(h, p, lookbackJobKey(A1));
    expect(lookbacks).toEqual([A1]);
    expect(jobCalls.at(-1)).toBe(`cancel ${lookbackJobKey(A1)}`);
    // The next start: nothing armed.
    jobCalls.length = 0;
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(jobs.has(lookbackJobKey(A1))).toBe(false);
    expect(jobCalls.filter((c) => c.startsWith("schedule"))).toEqual([]);
    // Delivered again anyway: not owed, nothing read.
    await h.jobs[LOOKBACK_JOB]!({ platform: p } as any, jobItem(LOOKBACK_JOB, A1));
    expect(lookbacks).toEqual([A1]);
  });

  test("a mailbox known only from its history (a moved db) gets it too", async () => {
    const { h, p } = hooks({}, platform([A1]));
    seedCursor(A1);
    await h.initialize!({ reason: "onboarding", platform: p });
    await runJob(h, p, lookbackJobKey(A1));
    expect(lookbacks).toEqual([A1]);
  });

  // Review I2/N1: a search error is tried again after a growing backoff kept in the db, so a restart does not retry early, and
  // after the cap it stops.
  test("a search error arms the next try at the backoff, also across a restart, and stops after the cap", async () => {
    const errorTry = async (_p: unknown, a: string) => { lookbacks.push(a); recordLookbackTry(a, "error", clock); return "failed" as const; };
    let { h, p } = hooks({ lookback: errorTry }, platform([A1]));
    done(A1);
    await h.initialize!({ reason: "onboarding", platform: p });
    await runJob(h, p, lookbackJobKey(A1));
    expect(lookbacks).toEqual([A1]);
    expect(jobs.get(lookbackJobKey(A1))?.at).toBe(iso(clock + 15 * 60_000));
    // A restart (new hooks, same db) inside the backoff: armed at the backoff's end, not now; delivered early, no try.
    ({ h, p } = hooks({ lookback: errorTry }, platform([A1])));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(jobs.get(lookbackJobKey(A1))?.at).toBe(iso(clock + 15 * 60_000));
    await h.jobs[LOOKBACK_JOB]!({ platform: p } as any, jobItem(LOOKBACK_JOB, A1));
    expect(lookbacks).toHaveLength(1);
    for (const wait of [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000]) {
      expect(jobs.get(lookbackJobKey(A1))?.at).toBe(iso(clock + wait));
      clock += wait;
      await runJob(h, p, lookbackJobKey(A1));
    }
    expect(lookbacks).toHaveLength(5);
    // Given up after five errors: its job is cancelled, never armed again.
    expect(jobs.has(lookbackJobKey(A1))).toBe(false);
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(jobs.has(lookbackJobKey(A1))).toBe(false);
  });

  test("the job holds the run until the lookback ends; a second delivery while it runs starts none", async () => {
    let release!: () => void;
    let ended = false;
    const { h, p } = hooks({ lookback: (_p, a) => { lookbacks.push(a); return new Promise((r) => { release = () => { markDone(a); r("read"); }; }); } }, platform([A1]));
    done(A1);
    await h.initialize!({ reason: "onboarding", platform: p });
    const run = runJob(h, p, lookbackJobKey(A1)).then(() => { ended = true; });
    await new Promise((r) => setTimeout(r, 10));
    expect(lookbacks).toEqual([A1]);
    expect(ended).toBe(false);
    await h.jobs[LOOKBACK_JOB]!({ platform: p } as any, jobItem(LOOKBACK_JOB, A1));
    expect(lookbacks).toEqual([A1]);
    release();
    await run;
    expect(ended).toBe(true);
  });

  // Review R4-1: one booking search per mailbox, even with the lookback job delivered during a new mailbox's first read.
  test("one initialize (a new mailbox and an already-read one), with lookback jobs delivered during the first read: one search each", async () => {
    const searches: string[] = [];
    let p: any;
    const box = hooks({
      firstRead: async (_p, a) => {
        events.push(`read ${a}`);
        // The first read looks back itself.
        searches.push(a);
        markDone(a);
        await box.h.jobs[LOOKBACK_JOB]!({ platform: p } as any, jobItem(LOOKBACK_JOB, a));
        return "read";
      },
      lookback: async (_p, a) => { lookbacks.push(a); searches.push(a); markDone(a); return "read"; },
    }, platform([A1, A2]));
    p = box.p;
    done(A1);
    await box.h.initialize!({ reason: "onboarding", platform: p });
    await runJob(box.h, p, lookbackJobKey(A1));
    expect(events).toContain(`read ${A2}`);
    expect(lookbacks).toEqual([A1]);
    expect(searches.filter((a) => a === A1)).toHaveLength(1);
    expect(searches.filter((a) => a === A2)).toHaveLength(1);
    expect(jobs.size).toBe(0);
  });

  test("a mailbox not yet initialized gets the first read (which looks back itself), no lookback job", async () => {
    const { h, p } = hooks({ firstRead: async (_p, a) => { events.push(`read ${a}`); markDone(a); return "read"; } }, platform([A1]));
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(events).toContain(`read ${A1}`);
    expect(lookbacks).toEqual([]);
    expect(jobs.has(lookbackJobKey(A1))).toBe(false);
  });
});

// Task 20 (3a): the controller asks for the one-off booking re-read with a flag file in the app's data dir; Flock asks the app
// to initialize on every start. Personal mailboxes only; the flag goes once every personal mailbox has its re-read.
describe("initialize: the one-off booking re-read", () => {
  const HOME = "acct-home", WORK = "acct-work";
  const box = (accounts: Array<[string, string]>, dataDir: string): any => ({
    ...platform([]), dataDir,
    connectors: { accounts: async () => ({ ok: true, data: { accounts: accounts.map(([accountId, email]) => ({ accountId, email, label: null })) } }) },
  });
  const read = (a: string) =>
    db.run("INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at) VALUES (?, 'sequence', 1, 1, 'done', 1, 1)", [a]);
  const lookbackFound = (a: string) =>
    db.run("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, 1)", [`booking-lookback-threads:${a}`, JSON.stringify({ "t-1": 1 })]);
  const prepared = (a: string) => db.query("SELECT 1 FROM app_meta WHERE key = ?").get(bookingRereadKey(a)) !== null;

  test("the flag prepares each personal mailbox once and then goes; a work mailbox is left alone; no flag, nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "email-desk-reread-"));
    const p = box([[HOME, "family.home@gmail.com"], [WORK, "me@acme.com"]], dir);
    const { h } = hooks({}, p);
    read(HOME); read(WORK); lookbackFound(HOME); lookbackFound(WORK);
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(prepared(HOME)).toBe(false);

    writeFileSync(join(dir, BOOKING_REREAD_FLAG), "");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(prepared(HOME)).toBe(true);
    expect(prepared(WORK)).toBe(false);
    expect(existsSync(join(dir, BOOKING_REREAD_FLAG))).toBe(false);
    expect(events).toEqual([]);
  });

  test("a personal mailbox not yet read (or busy) keeps the flag; the next start prepares it and takes the flag", async () => {
    const dir = mkdtempSync(join(tmpdir(), "email-desk-reread-"));
    const p = box([[HOME, "family.home@gmail.com"], ["acct-new", "other.home@gmail.com"]], dir);
    read(HOME); lookbackFound(HOME); lookbackFound("acct-new");
    writeFileSync(join(dir, BOOKING_REREAD_FLAG), "");
    // acct-new is not read yet: initialize gives it its first read now, and the flag stays.
    const { h } = hooks({}, p);
    await h.initialize!({ reason: "onboarding", platform: p, accountIds: [HOME] } as any);
    expect(prepared(HOME)).toBe(true);
    expect(existsSync(join(dir, BOOKING_REREAD_FLAG))).toBe(true);
    read("acct-new");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(prepared("acct-new")).toBe(true);
    expect(existsSync(join(dir, BOOKING_REREAD_FLAG))).toBe(false);
  });

  test("a personal mailbox with nothing to re-read keeps the flag (not marked done)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "email-desk-reread-"));
    const p = box([[HOME, "family.home@gmail.com"]], dir);
    const lines: string[] = [];
    const { h } = hooks({ log: (l) => lines.push(l) }, p);
    read(HOME);
    writeFileSync(join(dir, BOOKING_REREAD_FLAG), "");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(prepared(HOME)).toBe(false);
    expect(existsSync(join(dir, BOOKING_REREAD_FLAG))).toBe(true);
    expect(lines.some((l) => l.includes("found nothing to re-read"))).toBe(true);
  });

  // Live 2026-11-29: a plain `booking-reread` flag was taken by the older copy during Flock's restart, before the update.
  test("the flag names its round: booking-reread-5 runs round 5 over a round-4 mark; an older round's flag does nothing", async () => {
    expect(BOOKING_REREAD_FLAG).toBe("booking-reread-5");
    const dir = mkdtempSync(join(tmpdir(), "email-desk-reread-"));
    const p = box([[HOME, "family.home@gmail.com"]], dir);
    const { h } = hooks({}, p);
    read(HOME); lookbackFound(HOME);
    db.run("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, 1)", [bookingRereadKey(HOME), JSON.stringify({ at: 1, threads: 20, round: 4 })]);
    writeFileSync(join(dir, "booking-reread"), "");
    writeFileSync(join(dir, "booking-reread-4"), "");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(JSON.parse((db.query("SELECT value FROM app_meta WHERE key = ?").get(bookingRereadKey(HOME)) as { value: string }).value).round).toBe(4);
    writeFileSync(join(dir, "booking-reread-5"), "");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(JSON.parse((db.query("SELECT value FROM app_meta WHERE key = ?").get(bookingRereadKey(HOME)) as { value: string }).value).round).toBe(5);
    expect(existsSync(join(dir, "booking-reread-5"))).toBe(false);
  });

  test("a db error preparing it is logged, never thrown out of initialize, and the flag stays", async () => {
    const dir = mkdtempSync(join(tmpdir(), "email-desk-reread-"));
    const p = box([[HOME, "family.home@gmail.com"]], dir);
    const lines: string[] = [];
    const { h } = hooks({ log: (l) => lines.push(l) }, p);
    read(HOME); lookbackFound(HOME);
    db.run("DROP TABLE extracted_messages");
    writeFileSync(join(dir, BOOKING_REREAD_FLAG), "");
    await h.initialize!({ reason: "onboarding", platform: p });
    expect(lines.some((l) => l.includes("booking re-read for acct-hom not prepared"))).toBe(true);
    expect(prepared(HOME)).toBe(false);
    expect(existsSync(join(dir, BOOKING_REREAD_FLAG))).toBe(true);
  });
});
