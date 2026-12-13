// Email Desk's lifecycle hooks: the first read of a person's mailbox, its progress rows, and its owed work as one-off jobs.
//
// Ported from Flock's built-in desk (email-desk/lifecycle.ts, initialize.ts, lifecycle-state.ts, first-sweep.ts,
// mailbox-progress.ts). What was the platform's stays Flock's (the wizard hold, the routine registry, the sweeps, post-init
// "Run now" of routines: Flock hands routine runs to the app); what is the app's own is here.
//
// INITIALIZE, per mailbox, one mailbox at a time across calls (the stages are careful to work one mailbox at a time: three
// browser pages on one host is what took a live host down):
//   1. READ: the memory-extraction run for the mailbox (routines/memory-extraction.ts runFirstRead, not a copy of it), over the
//      first read's window, no wake. A mailbox another reader holds is retried a few times; a read that fails stays owed.
//   2. VOICE: learn the person's writing voice from their sent mail (voice/crawl.ts), waiting for it to end.
//   3. DONE: the person's setup row says so. A first read that did not land says "Still finishing your email" and its
//      init-retry job reads again once its backoff has passed.
//
// ALREADY INITIALIZED, exactly what the db says (a moved owner db must not be read from scratch). With a `sequence` row in
// lifecycle_state, the row governs: finished with outcome 'done' is initialized; anything else is not. With no row, the db's
// history decides, and ANY of these makes the mailbox initialized (a row is then written, so the answer is the row's):
//   - app_meta `last_harvest:<account>` (a clean memory run finished: this app's own, or the built-in desk's date copied in);
//   - an ingest_comprehension row in state 'extracted' for the memory consumer on this account (journal rows already read);
//   - an ingest_cursors(gmail, <account>) cursor (the journal has been read for this mailbox before).
// An initialized mailbox is not read again from scratch: the routine continues from the cursor and the ledger.
import type { AppLifecycleHooks, InitializeContext, JobHandlers, JobWakeItem, PlatformContext, ProgressItem, TickContext } from "@flock/app-sdk";
import type { Database } from "bun:sqlite";
import { getStore } from "./store";
import { GMAIL_SOURCE, MEMORY_CONSUMER } from "./journal";
import { lastHarvestKey } from "./platform-ops";
import { bookingLookbackDueAt, bookingLookbackOwed, runBookingLookback, runFirstRead } from "./routines/memory-extraction";
import { bookingRereadDone, clearRereadFlag, prepareBookingReread, rereadFlagSet } from "./routines/booking-reread";
import { isPersonalMailbox } from "./lib/personal-mail-rules";
import { runVoiceCrawl, whenVoiceSettles } from "./voice/crawl";
import { routineCtxFor } from "./routine-ctx";
import { noteTickCadence } from "./routines/harvest-schedule";
import { settleRepliedFollowUps } from "./routines/follow-up";
import { listFollowUps } from "./routines/follow-up-store";
import { describeMailboxProgress, type MailboxInitStatus } from "./lib/mailbox-progress";
import { beginWork } from "./activity";

export const SETUP_DONE_LABEL = "Setup complete. Your assistant will prepare replies as mail arrives.";
export const READING_LABEL = "Reading your email and learning about you…";
export const VOICE_LABEL = "Learning your email communication style…";
export const STILL_LABEL = "Still finishing your email…";

const GMAIL = "gmail";
/** A sequence row no process works, with no sign of life for this long, died with its process: the gate releases it (the
 *  next start's initialize resumes it). */
export const STALL_MS = 20 * 60_000;
/** A first read that did not land is read again after these waits, growing with the failures in a row: 15 minutes, 1 hour,
 *  4 hours, then 6 hours each time. A read that lands resets it. */
export const RETRY_BACKOFF_MS = [15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 6 * 60 * 60_000] as const;
/** A finished row stays on the setup panel this long. */
export const DONE_VISIBLE_MS = 30_000;
const BUSY_RETRY_MS = 15_000;
const BUSY_ATTEMPTS = 8;

// ---- the sequence rows (lifecycle_state) ---------------------------------------------------------------------------------

interface StageRow { started_at: number | null; finished_at: number | null; outcome: string | null; last_progress_at: number | null }

function row(db: Database, accountId: string, stage: string): StageRow | null {
  return db.query("SELECT started_at, finished_at, outcome, last_progress_at FROM lifecycle_state WHERE account_id = ? AND stage = ?")
    .get(accountId, stage) as StageRow | null;
}

function writeStage(db: Database, accountId: string, stage: string, patch: Partial<StageRow>, now: number): void {
  const cur = row(db, accountId, stage);
  const next = { started_at: null, finished_at: null, outcome: null, last_progress_at: null, ...cur, ...patch };
  db.run(
    `INSERT INTO lifecycle_state (account_id, stage, started_at, finished_at, outcome, last_progress_at, updated_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(account_id, stage) DO UPDATE SET started_at = excluded.started_at, finished_at = excluded.finished_at,
       outcome = excluded.outcome, last_progress_at = excluded.last_progress_at, updated_at = excluded.updated_at`,
    [accountId, stage, next.started_at, next.finished_at, next.outcome, next.last_progress_at, now],
  );
}

const failsKey = (accountId: string) => `first-read-fails:${accountId}`;

/** First reads in a row that did not land (app_meta), 0 once one lands. */
export function failedFirstReads(db: Database, accountId: string): number {
  const r = db.query("SELECT value FROM app_meta WHERE key = ?").get(failsKey(accountId)) as { value: string } | null;
  return Number(r?.value) || 0;
}

/** The wait before the next first read, after `fails` in a row. */
export const retryWaitMs = (fails: number): number => RETRY_BACKOFF_MS[Math.min(Math.max(fails, 1), RETRY_BACKOFF_MS.length) - 1]!;

/** A sequence's end: its row, and the failures in a row its retry backs off on (reset by a read that landed). */
function finishSequence(db: Database, accountId: string, landed: boolean, now: number): void {
  writeStage(db, accountId, "sequence", { finished_at: now, outcome: landed ? "done" : "failed", last_progress_at: now }, now);
  if (landed) db.run("DELETE FROM app_meta WHERE key = ?", [failsKey(accountId)]);
  else db.run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [failsKey(accountId), String(failedFirstReads(db, accountId) + 1), now],
  );
}

/** When a failed first read is owed again (its end plus its backoff), or null when the sequence did not fail. */
function retryDueAt(db: Database, accountId: string): number | null {
  const seq = row(db, accountId, "sequence");
  if (!seq || seq.finished_at === null || seq.outcome !== "failed") return null;
  return seq.finished_at + retryWaitMs(failedFirstReads(db, accountId));
}

/** One step of a sequence: its stage row, and the sequence's sign of life, stamped at each real step (never on a timer). */
function step(db: Database, accountId: string, stage: string, patch: Partial<StageRow>, now: number): void {
  writeStage(db, accountId, stage, { ...patch, last_progress_at: now }, now);
  writeStage(db, accountId, "sequence", { last_progress_at: now }, now);
}

/** What the db's history says about a mailbox with no sequence row (see the header). Returns what it found, or null. */
export function historyOf(db: Database, accountId: string): "last_harvest" | "extracted" | "cursor" | null {
  if (db.query("SELECT 1 FROM app_meta WHERE key = ?").get(lastHarvestKey(accountId))) return "last_harvest";
  if (db.query("SELECT 1 FROM ingest_comprehension WHERE source_id = ? AND account_id = ? AND consumer = ? AND state = 'extracted' LIMIT 1")
    .get(GMAIL_SOURCE, accountId, MEMORY_CONSUMER)) return "extracted";
  const cur = db.query("SELECT cursor FROM ingest_cursors WHERE source_id = ? AND account_id = ?").get(GMAIL_SOURCE, accountId) as { cursor: string | null } | null;
  if (cur && cur.cursor) return "cursor";
  return null;
}

/** Is this mailbox's first read done (or never owed)? A history-only answer writes the sequence row. */
export function isInitialized(db: Database, accountId: string, now: number): boolean {
  const seq = row(db, accountId, "sequence");
  if (seq) return seq.finished_at !== null && seq.outcome === "done";
  if (!historyOf(db, accountId)) return false;
  writeStage(db, accountId, "sequence", { started_at: now, finished_at: now, outcome: "done", last_progress_at: now }, now);
  return true;
}

// ---- owed work: one-off jobs ---------------------------------------------------------------------------------------------
// Apps never poll: what an hourly tick used to find owed is a job Flock wakes the app for, armed when its reason arises and
// cancelled when the reason goes away (armOwedWork: after every sequence and lookback, and for each mailbox at initialize):
//   - `init-retry:<account>`, at a failed first read's end plus its backoff (RETRY_BACKOFF_MS): the sequence runs again;
//   - `booking-lookback:<account>`, for a set-up mailbox whose booking lookback is not done, when its backoff allows.
// A sequence that died with its process is resumed by initialize, which Flock calls each time the app starts. A job that finds
// its mailbox worked on does nothing: the work under way arms the next job when it ends. A removed Gmail account's jobs go
// with it (`account.removed`).

export const INIT_RETRY_JOB = "init-retry";
export const LOOKBACK_JOB = "booking-lookback";
export const ACCOUNT_REMOVED_JOB = "account-removed";
export const initRetryKey = (accountId: string) => `${INIT_RETRY_JOB}:${accountId}`;
export const lookbackJobKey = (accountId: string) => `${LOOKBACK_JOB}:${accountId}`;

// ---- the hooks -----------------------------------------------------------------------------------------------------------

export interface LifecycleDeps {
  /** The platform context, for the hooks that are not handed one (progress, status). */
  platform?: () => PlatformContext;
  firstRead?: (platform: PlatformContext, accountId: string, email: string | null) => Promise<"read" | "busy" | "failed">;
  /** The booking lookback for a mailbox initialized before it existed (memory-extraction.ts runBookingLookback). */
  lookback?: (platform: PlatformContext, accountId: string, email: string | null) => Promise<"read" | "busy" | "failed">;
  voice?: (platform: PlatformContext, accountId: string) => Promise<{ started: boolean; reason?: string }>;
  settle?: (platform: PlatformContext, accountId: string, owner: string) => Promise<unknown>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
}

/** The lifecycle hooks, and the handlers of the jobs they arm (createFlockApp `jobs`). */
export type EmailDeskLifecycle = AppLifecycleHooks & { jobs: JobHandlers };

type Mailbox = { accountId: string; email: string | null };

async function mailboxesOf(platform: PlatformContext): Promise<Mailbox[]> {
  try {
    const r = await platform.connectors.accounts?.(GMAIL);
    if (r?.ok) return (r.data?.accounts ?? []).map((a) => ({ accountId: a.accountId, email: a.email ?? null }));
  } catch { /* none known */ }
  return [];
}

/** The mailbox a job item names (its payload's accountId), or "". */
const accountOf = (item: JobWakeItem): string =>
  item.kind === "job" ? String((item.payload as { accountId?: unknown } | undefined)?.accountId ?? "") : "";

export function createEmailDeskHooks(deps: LifecycleDeps = {}): EmailDeskLifecycle {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = deps.log ?? ((l: string) => console.log(l));
  const firstRead = deps.firstRead ?? ((platform, accountId, email) => runFirstRead(routineCtxFor(platform, accountId), accountId, email));
  const lookback = deps.lookback ?? ((platform, accountId, email) => runBookingLookback(routineCtxFor(platform, accountId), accountId, email));
  const voice = deps.voice ?? ((platform, accountId) => runVoiceCrawl(platform, accountId, { interactive: true }));
  const settle = deps.settle ?? ((platform, accountId, owner) => settleRepliedFollowUps(routineCtxFor(platform, accountId), accountId, owner));

  /** Mailboxes this process has claimed for a sequence, waiting their turn or running, each with the end of its work in
   *  progress (activity.ts: "Delete my mail data" waits for it). A sequence row without a claim died with an earlier process.
   *  A claimed mailbox is alive however long a step takes: neither the gate nor a job may take it for dead, nor queue it twice. */
  const claims = new Map<string, () => void>();
  const busy = (accountId: string) => claims.has(accountId);
  /** One sequence at a time, across calls. */
  let queue: Promise<void> = Promise.resolve();
  /** Mailboxes whose booking lookback is queued or running (its tries and backoff are in the db: bookingLookbackOwed). */
  const lookingBack = new Set<string>();

  function claim(accountId: string): void {
    if (!claims.has(accountId)) claims.set(accountId, beginWork(`first read of ${accountId}`));
  }

  function release(accountId: string): void {
    claims.get(accountId)?.();
    claims.delete(accountId);
  }

  /** Schedules the job `key` at `at` (a past time is now), or cancels it when `at` is null. Logged, never thrown. */
  async function arm(platform: PlatformContext, key: string, handler: string, at: number | null, accountId: string): Promise<void> {
    try {
      const r = at === null
        ? await platform.jobs?.cancel(key)
        : await platform.jobs?.schedule(key, { handler, at: new Date(Math.max(at, now())).toISOString(), payload: { accountId } });
      if (r && !r.ok) log(`[email-desk] job ${key}: ${at === null ? "cancel" : "schedule"} refused (${r.reason})`);
    } catch (e: any) {
      log(`[email-desk] job ${key}: ${at === null ? "cancel" : "schedule"} threw (${e?.message ?? e})`);
    }
  }

  /** The mailbox's owed work as jobs (see "owed work" above), from what its rows say now. */
  async function armOwedWork(platform: PlatformContext, accountId: string): Promise<void> {
    let retryAt: number | null = null;
    let lookbackAt: number | null = null;
    try {
      const db = getStore();
      retryAt = retryDueAt(db, accountId);
      if (isInitialized(db, accountId, now())) lookbackAt = bookingLookbackDueAt(accountId);
    } catch (e: any) {
      log(`[email-desk] owed work of ${accountId.slice(0, 8)} unreadable (${e?.message ?? e})`);
      return;
    }
    await arm(platform, initRetryKey(accountId), INIT_RETRY_JOB, retryAt, accountId);
    await arm(platform, lookbackJobKey(accountId), LOOKBACK_JOB, lookbackAt, accountId);
  }

  /** A read journaled new mail: a follow-up TODO whose thread got a reply comes down now (journal only). Never throws. */
  async function settleFollowUps(platform: PlatformContext, mailbox: Mailbox): Promise<void> {
    if (!mailbox.email) return;
    try {
      if (listFollowUps(mailbox.accountId, ["offered"]).length > 0) await settle(platform, mailbox.accountId, mailbox.email);
    } catch (e: any) {
      log(`[email-desk] follow-up settle for ${mailbox.accountId.slice(0, 8)} failed (${e?.message ?? e})`);
    }
  }

  /** The mailbox's booking lookback, queued behind any sequence; resolves once it ran and its job is armed again. */
  function runLookback(platform: PlatformContext, mailbox: Mailbox): Promise<void> {
    const { accountId } = mailbox;
    lookingBack.add(accountId);
    // Work in progress from here ("Delete my mail data" waits for it): it writes the journal and the store.
    const end = beginWork(`booking lookback of ${accountId}`);
    const run = queue.then(async () => {
      try {
        // Asked again when its turn comes: a run queued ahead of it may have done it meanwhile.
        const r = bookingLookbackOwed(accountId, now())
          ? await lookback(platform, accountId, mailbox.email).catch(() => "failed" as const)
          : "not owed now";
        log(`[email-desk] booking lookback for ${accountId.slice(0, 8)} = ${r}`);
      } finally {
        lookingBack.delete(accountId);
        end();
      }
      await armOwedWork(platform, accountId);
      await settleFollowUps(platform, mailbox);
    });
    queue = run.catch(() => undefined);
    return run;
  }

  const report = (platform: PlatformContext, accountId: string, r: Parameters<PlatformContext["progress"]["report"]>[1]) =>
    Promise.resolve(platform.progress.report(accountId, r)).catch(() => undefined);

  async function withBusyRetries<T extends string>(attempt: () => Promise<T>, busy: (v: T) => boolean): Promise<T> {
    let v = await attempt();
    for (let i = 1; i < BUSY_ATTEMPTS && busy(v); i++) {
      await sleep(BUSY_RETRY_MS);
      v = await attempt();
    }
    return v;
  }

  async function voiceStage(platform: PlatformContext, accountId: string): Promise<void> {
    try {
      let begun = await voice(platform, accountId);
      for (let i = 1; i < BUSY_ATTEMPTS && !begun.started && (begun as { reason?: string }).reason === "busy"; i++) {
        await sleep(BUSY_RETRY_MS);
        begun = await voice(platform, accountId);
      }
      // A crawl already running (the routine started it) is waited for, to its cap.
      if (!begun.started && (begun as { reason?: string }).reason === "running") await whenVoiceSettles(accountId);
    } catch (e: any) {
      log(`[email-desk] initialize: voice for ${accountId.slice(0, 8)} failed (${e?.message ?? e})`);
    }
  }

  /** The sequence for one mailbox: read, voice, done. Writes its rows at each step (the sequence's sign of life), then arms
   *  its owed work; never throws. */
  async function sequence(platform: PlatformContext, mailbox: Mailbox): Promise<void> {
    const db = getStore();
    const { accountId } = mailbox;
    const t0 = now();
    const prior = row(db, accountId, "sequence");
    writeStage(db, accountId, "sequence", { started_at: prior?.started_at ?? t0, finished_at: null, outcome: null, last_progress_at: t0 }, t0);
    writeStage(db, accountId, "extract", { started_at: t0, finished_at: null, outcome: null, last_progress_at: t0 }, t0);
    writeStage(db, accountId, "voice", { started_at: null, finished_at: null, outcome: null, last_progress_at: null }, t0);
    try {
      await report(platform, accountId, { status: "in_progress", phase: "reading", activeLabel: READING_LABEL });
      const read = await withBusyRetries(() => firstRead(platform, accountId, mailbox.email).catch(() => "failed" as const), (v) => v === "busy");
      log(`[email-desk] initialize: first read for ${accountId.slice(0, 8)} = ${read}`);
      step(db, accountId, "extract", { finished_at: now(), outcome: read === "read" ? "done" : "failed" }, now());

      await report(platform, accountId, { status: "in_progress", phase: "voice", activeLabel: VOICE_LABEL });
      // The crawl records its own end on the voice row (voice/crawl.ts recordFinish: done, empty, capped, failed). Nothing is
      // stamped here: a crawl that did not start leaves the row unfinished, so the routine's catch-up tries it again soon.
      step(db, accountId, "voice", { started_at: now() }, now());
      await voiceStage(platform, accountId);

      // Persist before reporting: the gate asks `status`, which answers from these rows.
      finishSequence(db, accountId, read === "read", now());
      if (read === "read") await report(platform, accountId, { status: "done", phase: "drafting", doneLabel: SETUP_DONE_LABEL });
      else await report(platform, accountId, { status: "owed", phase: "reading", activeLabel: STILL_LABEL });
    } catch (e: any) {
      // Left owed: its init-retry job reads again after the backoff.
      log(`[email-desk] initialize: ${accountId.slice(0, 8)} stopped (${e?.message ?? e})`);
      finishSequence(db, accountId, false, now());
      await report(platform, accountId, { status: "owed", phase: "reading", activeLabel: STILL_LABEL });
    } finally {
      release(accountId);
    }
    await armOwedWork(platform, accountId);
    await settleFollowUps(platform, mailbox);
  }

  /** Queue a mailbox's sequence behind any running (claimed from here); resolves when it has run. */
  function enqueue(platform: PlatformContext, mailbox: Mailbox): Promise<void> {
    claim(mailbox.accountId);
    const run = queue.then(() => sequence(platform, mailbox));
    queue = run.catch(() => undefined);
    return run;
  }

  /** The mailbox a job is for, while it is still one of the person's. */
  async function jobMailbox(platform: PlatformContext, item: JobWakeItem): Promise<Mailbox | null> {
    const accountId = accountOf(item);
    if (!accountId) return null;
    return (await mailboxesOf(platform)).find((m) => m.accountId === accountId) ?? null;
  }

  /** Nothing works the mailbox now: the work under way arms the next job when it ends. Asked after the mailbox lookup, with
   *  nothing awaited before the work is claimed (enqueue claims a sequence, runLookback a lookback, and initialize claims a
   *  mailbox where it finds it owed), so a job delivered twice, or during initialize, runs the work once. */
  const idle = (accountId: string) => !busy(accountId) && !lookingBack.has(accountId);

  const jobs: JobHandlers = {
    // A first read that did not land, read again once its backoff passed.
    [INIT_RETRY_JOB]: async (ctx, item) => {
      const mailbox = await jobMailbox(ctx.platform, item);
      if (!mailbox || !idle(mailbox.accountId) || isInitialized(getStore(), mailbox.accountId, now())) return;
      await enqueue(ctx.platform, mailbox);
    },
    // The booking lookback of a mailbox read before it existed (or whose search failed), once its backoff passed.
    [LOOKBACK_JOB]: async (ctx, item) => {
      const mailbox = await jobMailbox(ctx.platform, item);
      if (!mailbox || !idle(mailbox.accountId) || !isInitialized(getStore(), mailbox.accountId, now())) return;
      await runLookback(ctx.platform, mailbox);
    },
    // A Gmail account the person removed: its jobs go with it. Past Flock's overflow the ids are lost; a job left behind finds
    // no mailbox and does nothing.
    [ACCOUNT_REMOVED_JOB]: async (ctx, item) => {
      if (item.kind !== "event") return;
      if (item.overflow) log("[email-desk] account.removed overflowed: jobs of removed mailboxes end on their own");
      for (const p of item.payloads) {
        const accountId = typeof p.accountId === "string" ? p.accountId : "";
        if (p.skillId !== GMAIL || !accountId) continue;
        await arm(ctx.platform, initRetryKey(accountId), INIT_RETRY_JOB, null, accountId);
        await arm(ctx.platform, lookbackJobKey(accountId), LOOKBACK_JOB, null, accountId);
      }
    },
  };

  return {
    jobs,

    async initialize(ctx: InitializeContext) {
      const db = getStore();
      try {
        const r = await ctx.platform.jobs?.on("account.removed", ACCOUNT_REMOVED_JOB);
        if (r && !r.ok) log(`[email-desk] initialize: account.removed not followed (${r.reason})`);
      } catch (e: any) {
        log(`[email-desk] initialize: account.removed not followed (${e?.message ?? e})`);
      }
      const all = await mailboxesOf(ctx.platform);
      const wanted = ctx.accountIds?.length
        ? ctx.accountIds.map((id) => all.find((m) => m.accountId === id) ?? { accountId: id, email: null })
        : all;
      const owed: Mailbox[] = [];
      // The one-off booking re-read the controller asked for with the flag file (routines/booking-reread.ts).
      const reread = rereadFlagSet(ctx.platform.dataDir);
      for (const m of wanted) {
        if (busy(m.accountId)) continue;
        // A start (no accounts named; Flock also starts it again when a routine changes) leaves a failed first read to its
        // init-retry job while the backoff is ahead, so restarts never read a failing mailbox faster than the backoff.
        const retryAt = ctx.accountIds?.length ? null : retryDueAt(db, m.accountId);
        if (retryAt !== null && retryAt > now()) {
          await armOwedWork(ctx.platform, m.accountId);
          continue;
        }
        if (isInitialized(db, m.accountId, now())) {
          // Already read (a moved db, or a finished sequence): not read again from scratch. The row says done.
          await report(ctx.platform, m.accountId, { status: "done", phase: "drafting", doneLabel: SETUP_DONE_LABEL });
          if (reread && isPersonalMailbox(m.email)) {
            try {
              const threads = prepareBookingReread(db, m.accountId, now());
              log(`[email-desk] initialize: booking re-read for ${m.accountId.slice(0, 8)} ${!threads ? "was done before"
                : threads.length === 0 ? "found nothing to re-read; the flag stays for the next start"
                : `= ${threads.length} thread(s), read by the next Build memory run`}`);
            } catch (e: any) {
              log(`[email-desk] initialize: booking re-read for ${m.accountId.slice(0, 8)} not prepared (${e?.message ?? e}); the flag stays for the next start`);
            }
          }
          // LIVE 2026-11-29 (35871): a mailbox read before the booking lookback existed gets it at the app's start (Flock
          // initializes each time the app starts, an update included): its job is armed here, due now when owed now.
          if (!lookingBack.has(m.accountId)) await armOwedWork(ctx.platform, m.accountId);
          continue;
        }
        // Claimed here, with nothing awaited since `busy` was asked: a job for it delivered meanwhile finds it claimed.
        claim(m.accountId);
        owed.push(m);
      }
      // The flag goes once every personal mailbox has its re-read; one busy, not yet read, or failing keeps it.
      if (reread) {
        try {
          const still = all.filter((m) => isPersonalMailbox(m.email) && !bookingRereadDone(db, m.accountId));
          if (still.length === 0) clearRereadFlag(ctx.platform.dataDir);
          else log(`[email-desk] initialize: booking re-read still owed for ${still.length} mailbox(es); the flag stays for the next start`);
        } catch (e: any) {
          log(`[email-desk] initialize: booking re-read check failed (${e?.message ?? e}); the flag stays`);
        }
      }
      // Every owed mailbox's row up front, so the gate and the panel see all of them while one is worked.
      for (const m of owed) {
        const t = now();
        writeStage(db, m.accountId, "sequence", { started_at: t, finished_at: null, outcome: null, last_progress_at: t }, t);
        await report(ctx.platform, m.accountId, { status: "in_progress", phase: "reading", activeLabel: READING_LABEL });
      }
      await Promise.all(owed.map((m) => enqueue(ctx.platform, m)));
    },

    // Initialized when its sequence ended, or when nothing is working it. A mailbox with NO row is initialized only when the
    // db holds its history (historyOf): otherwise a routine let through before initialize claims it would stamp last_harvest
    // and the first read would be skipped (initialize claims such a mailbox). FAILS OPEN for a sequence no process works that
    // has shown no sign of life for STALL_MS (its process died), and on an error.
    status(accountId: string) {
      try {
        const db = getStore();
        const seq = row(db, accountId, "sequence");
        if (!seq) return historyOf(db, accountId) !== null;
        if (seq.finished_at !== null) return true;
        if (busy(accountId)) return false; // waiting its turn or working: alive, however long a step or the mailbox ahead takes
        const last = seq.last_progress_at ?? seq.started_at;
        if (last === null) return true;
        return now() - last >= STALL_MS;
      } catch {
        return true;
      }
    },

    // The setup row of each mailbox being worked or just finished, in the built-in desk's words (lib/mailbox-progress.ts).
    async progress(): Promise<ProgressItem[]> {
      const db = getStore();
      const rows = db.query("SELECT account_id, stage, started_at, finished_at, outcome, last_progress_at FROM lifecycle_state WHERE stage IN ('sequence','extract','voice')")
        .all() as Array<StageRow & { account_id: string; stage: string }>;
      const emails = new Map<string, string | null>();
      try { for (const m of await mailboxesOf(deps.platform?.() as PlatformContext)) emails.set(m.accountId, m.email); } catch { /* titled by account id */ }
      const items: ProgressItem[] = [];
      for (const seq of rows.filter((r) => r.stage === "sequence")) {
        const stage = (name: string) => rows.find((r) => r.account_id === seq.account_id && r.stage === name);
        const t = now();
        let init: MailboxInitStatus;
        if (seq.finished_at === null) {
          const voiceNow = stage("extract")?.finished_at != null;
          init = { status: "in_progress", phase: voiceNow ? "voice" : "reading", activeLabel: voiceNow ? VOICE_LABEL : READING_LABEL, updatedAt: seq.last_progress_at ?? undefined };
        } else if (seq.outcome === "done") {
          // A finished row lingers briefly, then the panel has nothing to say about it.
          if (t - seq.finished_at >= DONE_VISIBLE_MS) continue;
          init = { status: "done", doneLabel: SETUP_DONE_LABEL, updatedAt: seq.finished_at };
        } else {
          init = { status: "owed", phase: "reading", activeLabel: STILL_LABEL, updatedAt: seq.finished_at };
        }
        // What was read, counted from the journal's ledger (the emails this mailbox's memory run has taken so far).
        const n = (db.query("SELECT COUNT(*) AS n FROM ingest_comprehension WHERE source_id = ? AND account_id = ? AND consumer = ? AND state = 'extracted'")
          .get(GMAIL_SOURCE, seq.account_id, MEMORY_CONSUMER) as { n: number }).n;
        const facts = { running: init.status !== "done", extracted: n, extractedTotal: n, failed: 0, claimed: n, tasks: 0, lastRunAt: seq.last_progress_at };
        const view = describeMailboxProgress(facts, init);
        items.push({ id: seq.account_id, title: emails.get(seq.account_id) || seq.account_id, message: view.detail, state: view.state });
      }
      return items;
    },

    // A tick reaches the app when a Gmail read found new mail or a routine is due: it only keeps the platform's harvest
    // cadence (window, interval, shoulder runs), which Build memory's runs are owed on (R25). Owed work is the jobs' (above).
    async tick(ctx: TickContext) {
      noteTickCadence(ctx.harvest);
    },
  };
}
