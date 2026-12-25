// The app's job and event handlers (index.ts hands them to the SDK), and their registration with Flock.
import type { JobHandlers, JobWakeItem, PlatformContext, RoutineContext } from "@flock/app-sdk";
import { appJobs, JOB_HANDLERS } from "./flock-jobs";
import { armReadJob, readJob } from "./reads";
import { initRetryJob, forgetFirstRead } from "./init-retry";
import { moveAndFollowUp, moveJob } from "./move-job";

/** Events were saved: until the 3.0 move and the hand-over of this app's steps are done, both are tried again, so Flock has
 *  the steps before it first plans those events. Cheap once done. */
export async function eventsSavedJob(ctx: RoutineContext): Promise<void> {
  await moveAndFollowUp(ctx.platform, new Date());
}

/** The read job, and the move with it: a quiet calendar saves no events, and is read every day. */
async function readAndMoveJob(ctx: RoutineContext): Promise<void> {
  try { await readJob(ctx); } finally { await moveAndFollowUp(ctx.platform, new Date()); }
}

const CALENDAR_SKILL = "google-calendar";

/** A calendar account left Flock: its retry and its first-read record go. */
export async function accountRemovedJob(ctx: RoutineContext, item: JobWakeItem): Promise<void> {
  if (item.kind !== "event") return;
  const gone = item.payloads.filter((p) => p.skillId === CALENDAR_SKILL && typeof p.accountId === "string").map((p) => p.accountId as string);
  if (gone.length === 0) return;
  for (const accountId of gone) await forgetFirstRead(ctx.platform, accountId);
  await armReadJob(ctx.platform, new Date());
}

export const calendarDeskJobs: JobHandlers = {
  [JOB_HANDLERS.read]: readAndMoveJob,
  [JOB_HANDLERS.initRetry]: initRetryJob,
  [JOB_HANDLERS.move]: moveJob,
  [JOB_HANDLERS.eventsSaved]: eventsSavedJob,
  [JOB_HANDLERS.accountRemoved]: accountRemovedJob,
};

/** The jobs versions before 3.2 left with Flock (a meeting's prep, planning again): Flock prepares events now. */
async function dropOldJobs(platform: PlatformContext): Promise<void> {
  const listed = await appJobs(platform).list();
  if (!listed.ok) return;
  for (const { key } of listed.data.jobs) if (key === "plan" || key.startsWith("prep:")) await appJobs(platform).cancel(key);
}

/** When paired: hear saved events and removed accounts, and arm the read. Registering again replaces, so every
 *  initialize does it. */
export async function registerJobs(platform: PlatformContext, now: Date): Promise<void> {
  const jobs = appJobs(platform);
  await dropOldJobs(platform);
  for (const [event, handler] of [["events.saved", JOB_HANDLERS.eventsSaved], ["account.removed", JOB_HANDLERS.accountRemoved]] as const) {
    const r = await jobs.on(event, handler);
    if (!r.ok) console.warn(`[calendar-desk] ${event}: ${r.reason}`);
  }
  await armReadJob(platform, now);
}
