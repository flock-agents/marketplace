// A first calendar read that did not land is read again, on a backoff, until it does: a one-off job
// `init-retry:<account>` at the backoff time. A busy refusal (another read holds the account) is transient: it keeps the
// account "reading" and comes back within minutes, at no cost against the daily scrape cap. Any other failure is retried
// more slowly and counts against the cap, so a broken session costs a few scrapes a day.
import type { PlatformContext, RoutineContext, JobWakeItem } from "@flock/app-sdk";
import { listInit, markInitStarted, markInitFinished, forgetInit, getCursor, setCursor } from "./store";
import { syncAccount, type SyncResult } from "./sync";
import { planAndFollowUp } from "./plan-job";
import { appJobs, scheduleOnce, JOB_HANDLERS } from "./flock-jobs";
import { armReadJob } from "./reads";

const MIN = 60_000;
const BUSY_BACKOFF = { firstMs: 1 * MIN, capMs: 10 * MIN };
const FAIL_BACKOFF = { firstMs: 5 * MIN, capMs: 6 * 60 * MIN };
/** Just after midnight: the daily scrape cap counts per local day. */
const nextDayStart = (now: Date) => { const t = new Date(now); t.setDate(t.getDate() + 1); t.setHours(0, 5, 0, 0); return t.getTime(); };

/** Where the account stands on its ladder (how many retries of which kind). */
const ladderKey = (a: string) => `init_retry:${a}`;
export const initRetryJobKey = (a: string) => `init-retry:${a}`;
type Ladder = { n: number; kind: "busy" | "failed" };
function readLadder(a: string): Ladder | null {
  try {
    const v = JSON.parse(getCursor(ladderKey(a)) || "null");
    return v && typeof v === "object" ? { n: Number(v.n) || 0, kind: v.kind === "busy" ? "busy" : "failed" } : null;
  } catch { return null; }
}
/** Busy and failed reads climb their own ladders: a change of kind starts the new one from the bottom. */
async function scheduleRetry(platform: PlatformContext, a: string, busy: boolean, now: Date): Promise<void> {
  const kind = busy ? "busy" : "failed";
  const prev = readLadder(a);
  const n = prev && prev.kind === kind ? prev.n : 0;
  const b = busy ? BUSY_BACKOFF : FAIL_BACKOFF;
  setCursor(ladderKey(a), JSON.stringify({ n: n + 1, kind }));
  await scheduleOnce(platform, initRetryJobKey(a), JOB_HANDLERS.initRetry, now.getTime() + Math.min(b.firstMs * 2 ** n, b.capMs), { accountId: a });
}

/** Plans right after a first read (when planning is on), through runPlanning's guards, with the time planning starts. Never throws. */
export async function planAfterFirstRead(platform: PlatformContext, clock: () => Date): Promise<void> {
  await planAndFollowUp(platform, clock());
}

/** Records how a first read went. `defer` leaves planning to the caller (one plan after a loop over several accounts). */
export async function completeFirstRead(platform: PlatformContext, accountId: string, r: SyncResult, clock: () => Date, opts: { defer?: boolean } = {}): Promise<"done" | "waiting" | "failed"> {
  const rec = listInit().find((x) => x.accountId === accountId);
  // Another read of this account is already running (the in-flight guard): that read records the outcome.
  const done = !!(rec?.finishedAt && rec.outcome === "done");
  if (r.skipped === "busy") return done ? "done" : "waiting";
  // Already done (another path finished it meanwhile): a later miss never demotes it.
  if (done && !r.ok) return "done";
  // Today's scrape cap is spent: nothing was tried, so no step on the ladder; read again early on the next day.
  if (r.skipped === "cap") {
    await scheduleOnce(platform, initRetryJobKey(accountId), JOB_HANDLERS.initRetry, nextDayStart(clock()), { accountId });
    return rec?.outcome === "failed" ? "failed" : "waiting";
  }
  if (r.ok) {
    markInitFinished(accountId, "done", "Calendar is set up");
    setCursor(ladderKey(accountId), "");
    await appJobs(platform).cancel(initRetryJobKey(accountId));
    await armReadJob(platform, clock());
    if (!opts.defer) await planAfterFirstRead(platform, clock);
    return "done";
  }
  if (r.busy) {
    if (!rec || rec.finishedAt) markInitStarted(accountId, "Reading your calendar");
    await scheduleRetry(platform, accountId, true, clock());
    return "waiting";
  }
  markInitFinished(accountId, "failed", "Could not read your calendar yet");
  await scheduleRetry(platform, accountId, false, clock());
  return "failed";
}

/** The accounts whose retry job is still ahead: their first read waits for it (its backoff, or the next day's cap). One already
 *  due but still pending (behind Flock's wake spacing) counts too: it runs soon, and reading now would read the account twice. */
export async function retriesAhead(platform: PlatformContext, now: Date): Promise<Set<string>> {
  const listed = await appJobs(platform).list();
  if (!listed.ok) return new Set();
  const prefix = initRetryJobKey("");
  return new Set(listed.data.jobs.filter((j) => j.key.startsWith(prefix) && (j.pending || Date.parse(j.nextAt) > now.getTime())).map((j) => j.key.slice(prefix.length)));
}

/** Reads an account's first read again, unless it has landed meanwhile. Plans when it lands. */
export async function retryFirstRead(platform: PlatformContext, accountId: string, deps: { sync?: typeof syncAccount; clock?: () => Date } = {}): Promise<"done" | "waiting" | "failed" | "skipped"> {
  const clock = deps.clock ?? (() => new Date());
  const rec = listInit().find((x) => x.accountId === accountId);
  if (!platform.configured || !rec || (rec.finishedAt && rec.outcome === "done")) return "skipped";
  const r = await (deps.sync ?? syncAccount)(accountId, { platform, now: clock }, "init");
  return completeFirstRead(platform, accountId, r, clock);
}

/** An account removed from Flock: its retry and its first-read record go. */
export async function forgetFirstRead(platform: PlatformContext, accountId: string): Promise<void> {
  await appJobs(platform).cancel(initRetryJobKey(accountId));
  setCursor(ladderKey(accountId), "");
  forgetInit(accountId);
}

/** The init-retry job's run. */
export async function initRetryJob(ctx: RoutineContext, item: JobWakeItem): Promise<void> {
  const accountId = item.kind === "job" ? (item.payload as { accountId?: unknown } | undefined)?.accountId : undefined;
  if (typeof accountId === "string") await retryFirstRead(ctx.platform, accountId);
}
