// Planning again when a run left work over: one one-off job "plan", armed after each planning run for the time the
// leftover can be picked up (an open plan's give-up time, an event's details wait, a refused wake 1 h on, doubling to
// 6 h), and at once when a report lands with events still to plan (the picks may have been cut at PLAN_EVENTS_MAX).
import type { PlatformContext } from "@flock/app-sdk";
import { runPlanning, type PlanningResult } from "./planner";
import { openPlan, nextDetailsWaitEnd, PLAN_GIVE_UP_MS } from "./planning-store";
import { readRoutineState } from "./routine-state";
import { getCursor, setCursor } from "./store";
import { appJobs, scheduleOnce, JOB_HANDLERS } from "./flock-jobs";

export const PLAN_JOB_KEY = "plan";
const REFUSED_FIRST_WAIT_MS = 3600_000;
const REFUSED_MAX_WAIT_MS = 6 * 3600_000;
/** How many wakes in a row Flock refused: each waits twice as long (1 h, 2 h, 4 h, then 6 h). */
const REFUSED_TRIES = "plan_refused_tries";

/** When planning should run again after this result; null when nothing is left; "keep" when another run decides.
 *  `refusedBefore`: the refused wakes in a row before this one. */
export function followUpAt(r: PlanningResult, now: Date, refusedBefore = 0): number | null | "keep" {
  const t = now.getTime();
  const waitEnd = nextDetailsWaitEnd(now);
  const soonest = (...ts: Array<number | null>) => { const v = ts.filter((x): x is number => x != null); return v.length ? Math.min(...v) : null; };
  if (r.skipped === "core") return null;
  if (r.skipped === "usage" || r.skipped === "failed") return t + Math.min(REFUSED_FIRST_WAIT_MS * 2 ** refusedBefore, REFUSED_MAX_WAIT_MS);
  if (r.woke || r.skipped === "in-flight") {
    const open = openPlan();
    // A single-flight skip with no open plan: the run in progress arms its own follow-up.
    return open ? open.createdAt + PLAN_GIVE_UP_MS + 1 : "keep";
  }
  return soonest(waitEnd);
}

/** Plans (when the owner has planning on), then arms the "plan" job for whatever is left over. Never throws. */
export async function planAndFollowUp(platform: PlatformContext, now: Date): Promise<PlanningResult | null> {
  if (!readRoutineState().planEnabled) return null;
  try {
    const r = await runPlanning(platform, now);
    const refusedBefore = Number(getCursor(REFUSED_TRIES)) || 0;
    const refused = r.skipped === "usage" || r.skipped === "failed";
    if (refused) setCursor(REFUSED_TRIES, String(refusedBefore + 1));
    // Any other answer ends the run of refusals; a run skipped for one in progress leaves the count to that run.
    else if (r.skipped !== "in-flight") setCursor(REFUSED_TRIES, "");
    const at = followUpAt(r, new Date(), refusedBefore);
    if (at === null) await appJobs(platform).cancel(PLAN_JOB_KEY);
    else if (at !== "keep") await scheduleOnce(platform, PLAN_JOB_KEY, JOB_HANDLERS.plan, at);
    return r;
  } catch (err: any) {
    console.warn(`[calendar-desk] planning: ${err?.message ?? err}`);
    return null;
  }
}

/** A report landed: plan again now for anything it left (more picks than one run takes). */
export async function planSoon(platform: PlatformContext): Promise<void> {
  if (!readRoutineState().planEnabled) return;
  await scheduleOnce(platform, PLAN_JOB_KEY, JOB_HANDLERS.plan, Date.now());
}

/** The plan job's run. */
export async function planJob(ctx: { platform: PlatformContext }): Promise<void> {
  await planAndFollowUp(ctx.platform, new Date());
}
