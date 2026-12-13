// The app's Google reads, on one one-off job ("read") re-armed after each run for the next read that is due: the
// scheduled reads at 06:00 and 13:00, and a light re-read in waking hours (07:00 to 20:59) once the last one is over 2 h
// old, within the daily cap. Each run also withdraws an older build's fact rows.
import type { PlatformContext, RoutineContext } from "@flock/app-sdk";
import { listInit } from "./store";
import { syncAccount, lastSyncAt, lastScrapeAt, scrapesToday, FRESH_MS, DAILY_SCRAPE_CAP } from "./sync";
import { withdrawFactEvents } from "./facts";
import { ymd } from "./events";
import { scheduleOnce, JOB_HANDLERS } from "./flock-jobs";

const MIN = 60_000;
const SCHEDULED_SCRAPE_HOURS = [6, 13];
const LIGHT_FROM_HOUR = 7;
const LIGHT_UNTIL_HOUR = 21;
/** After a run, the next light read is never sooner than this (a busy account is asked again no more often than the
 *  half-hourly check of old). */
const AFTER_RUN_GAP_MS = 30 * MIN;
export const READ_JOB_KEY = "read";
/** A refused schedule is asked for again this soon, once. */
const REFUSED_RETRY_MS = 15 * MIN;
const SCHEDULED_GUARD_MS = 50 * MIN;

/** Only a landed first read gets the scheduled and light reads; a busy or failed one belongs to its retry. */
const readyAccounts = () => listInit().filter((r) => r.finishedAt && r.outcome === "done").map((r) => r.accountId);

/** The reads due at `now`. The light read goes only when shouldScrape allows it (last scrape over 2 h old, cap not spent). */
export async function runReads(platform: PlatformContext, now: Date): Promise<void> {
  const hour = now.getHours();
  for (const accountId of readyAccounts()) {
    if (scheduledReadOwed(accountId, now)) {
      await syncAccount(accountId, { platform, now: () => now }, "scheduled");
    }
    if (hour >= LIGHT_FROM_HOUR && hour < LIGHT_UNTIL_HOUR) await syncAccount(accountId, { platform, now: () => now }, "light");
  }
  // Fact rows an older build made leave once their fact leaves the snapshot (a group took the event); none is made.
  try { await withdrawFactEvents(platform); } catch (err: any) { console.warn(`[calendar-desk] fact events: ${err?.message ?? err}`); }
}

/** In a scheduled hour, an account not read in the last 50 minutes is owed that hour's read (a start at 06:30 still gets it). */
const scheduledReadOwed = (accountId: string, now: Date) =>
  SCHEDULED_SCRAPE_HOURS.includes(now.getHours()) && (lastSyncAt(accountId) ?? 0) < now.getTime() - SCHEDULED_GUARD_MS;

function nextScheduledSlot(now: Date): number {
  for (let day = 0; day < 2; day++) {
    for (const h of SCHEDULED_SCRAPE_HOURS) {
      const t = new Date(now); t.setDate(t.getDate() + day); t.setHours(h, 0, 0, 0);
      if (t.getTime() > now.getTime()) return t.getTime();
    }
  }
  throw new Error("no scheduled read within two days");
}

function nextLightRead(accountId: string, now: Date, gapMs: number): number {
  const t = new Date(Math.max((lastScrapeAt(accountId) ?? 0) + FRESH_MS + MIN, now.getTime() + gapMs));
  if (t.getHours() >= LIGHT_UNTIL_HOUR || scrapesToday(accountId, ymd(t)) >= DAILY_SCRAPE_CAP) {
    t.setDate(t.getDate() + 1); t.setHours(LIGHT_FROM_HOUR, 0, 0, 0);
  } else if (t.getHours() < LIGHT_FROM_HOUR) t.setHours(LIGHT_FROM_HOUR, 0, 0, 0);
  return t.getTime();
}

/** When the next read is due: this hour's scheduled read still owed, the next scheduled hour, or an account's next light
 *  read, whichever is first; never sooner than `gapMs` from now for a read owed now. */
export function nextReadAt(now: Date, gapMs = 0): number {
  const owedNow = readyAccounts().some((a) => scheduledReadOwed(a, now)) ? [now.getTime() + gapMs] : [];
  return Math.min(nextScheduledSlot(now), ...owedNow, ...readyAccounts().map((a) => nextLightRead(a, now, gapMs)));
}

export async function armReadJob(platform: PlatformContext, now: Date, gapMs = 0): Promise<void> {
  if (await scheduleOnce(platform, READ_JOB_KEY, JOB_HANDLERS.read, nextReadAt(now, gapMs))) return;
  await scheduleOnce(platform, READ_JOB_KEY, JOB_HANDLERS.read, now.getTime() + REFUSED_RETRY_MS);
}

/** The read job's run: the reads due now, then the job again for the next one. */
export async function readJob(ctx: RoutineContext): Promise<void> {
  try { await runReads(ctx.platform, new Date()); } finally { await armReadJob(ctx.platform, new Date(), AFTER_RUN_GAP_MS); }
}
