// The app's job and event handlers (index.ts hands them to the SDK), and their registration with Flock.
import type { JobHandlers, JobWakeItem, PlatformContext, RoutineContext } from "@flock/app-sdk";
import { appJobs, JOB_HANDLERS } from "./flock-jobs";
import { armPrepJobs, prepJob } from "./scheduler";
import { armReadJob, readJob } from "./reads";
import { initRetryJob, forgetFirstRead } from "./init-retry";
import { moveJob } from "./move-job";
import { planAndFollowUp, planJob } from "./plan-job";

/** Events were saved (Google's read put new or moved ones, or anyone changed one): the prep jobs follow the calendar, and
 *  planning runs when the owner has it on, through runPlanning's guards. Planning reads the app's own store, so the ids
 *  do not matter. */
export async function eventsSavedJob(ctx: RoutineContext): Promise<void> {
  await armPrepJobs(ctx.platform, new Date());
  await planAndFollowUp(ctx.platform, new Date());
}

const CALENDAR_SKILL = "google-calendar";

/** A calendar account left Flock: its retry, its first-read record and its prep jobs go. */
export async function accountRemovedJob(ctx: RoutineContext, item: JobWakeItem): Promise<void> {
  if (item.kind !== "event") return;
  const gone = item.payloads.filter((p) => p.skillId === CALENDAR_SKILL && typeof p.accountId === "string").map((p) => p.accountId as string);
  if (gone.length === 0) return;
  for (const accountId of gone) await forgetFirstRead(ctx.platform, accountId);
  await armDailyJobs(ctx.platform, new Date());
}

export const calendarDeskJobs: JobHandlers = {
  [JOB_HANDLERS.prep]: prepJob,
  [JOB_HANDLERS.read]: readJob,
  [JOB_HANDLERS.initRetry]: initRetryJob,
  [JOB_HANDLERS.plan]: planJob,
  [JOB_HANDLERS.move]: moveJob,
  [JOB_HANDLERS.eventsSaved]: eventsSavedJob,
  [JOB_HANDLERS.accountRemoved]: accountRemovedJob,
};

/** The daily sort: the next read and the day's prep jobs, armed again in case an event was missed. */
export async function armDailyJobs(platform: PlatformContext, now: Date): Promise<void> {
  await armReadJob(platform, now);
  await armPrepJobs(platform, now);
}

/** When paired: hear saved events and removed accounts, and arm the jobs. Registering again replaces, so every
 *  initialize does it. */
export async function registerJobs(platform: PlatformContext, now: Date): Promise<void> {
  const jobs = appJobs(platform);
  for (const [event, handler] of [["events.saved", JOB_HANDLERS.eventsSaved], ["account.removed", JOB_HANDLERS.accountRemoved]] as const) {
    const r = await jobs.on(event, handler);
    if (!r.ok) console.warn(`[calendar-desk] ${event}: ${r.reason}`);
  }
  await armDailyJobs(platform, now);
}
