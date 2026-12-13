// The app's job and event handlers (index.ts hands them to the SDK), and their registration with Flock.
import type { JobHandlers, PlatformContext, RoutineContext } from "@flock/app-sdk";
import { appJobs, JOB_HANDLERS } from "./flock-jobs";
import { armPrepJobs, prepJob } from "./scheduler";
import { armReadJob, readJob } from "./reads";
import { initRetryJob } from "./init-retry";
import { readRoutineState } from "./routine-state";
import { runPlanning } from "./planner";

/** Events were saved (Google's read put new or moved ones, or anyone changed one): the prep jobs follow the calendar, and
 *  planning runs when the owner has it on, through runPlanning's guards. Planning reads the app's own store, so the ids
 *  do not matter. */
export async function eventsSavedJob(ctx: RoutineContext): Promise<void> {
  await armPrepJobs(ctx.platform, new Date());
  if (!readRoutineState().planEnabled) return;
  try { await runPlanning(ctx.platform, new Date()); } catch (err: any) { console.warn(`[calendar-desk] planning: ${err?.message ?? err}`); }
}

export const calendarDeskJobs: JobHandlers = {
  [JOB_HANDLERS.prep]: prepJob,
  [JOB_HANDLERS.read]: readJob,
  [JOB_HANDLERS.initRetry]: initRetryJob,
  [JOB_HANDLERS.eventsSaved]: eventsSavedJob,
};

/** The daily sort: the next read and the day's prep jobs, armed again in case an event was missed. */
export async function armDailyJobs(platform: PlatformContext, now: Date): Promise<void> {
  await armReadJob(platform, now);
  await armPrepJobs(platform, now);
}

/** When paired: hear saved events, and arm the jobs. Registering again replaces, so every initialize does it. */
export async function registerJobs(platform: PlatformContext, now: Date): Promise<void> {
  const r = await appJobs(platform).on("events.saved", JOB_HANDLERS.eventsSaved);
  if (!r.ok) console.warn(`[calendar-desk] events.saved: ${r.reason}`);
  await armDailyJobs(platform, now);
}
