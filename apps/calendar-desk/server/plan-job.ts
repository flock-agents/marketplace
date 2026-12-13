// Planning again when a run left work over: one one-off job "plan", armed after each planning run for the time the
// leftover can be picked up (an open plan's give-up time, an event's details wait, an hour after a refused wake), and at
// once when a report lands (the picks may have been cut at PLAN_EVENTS_MAX).
import type { PlatformContext } from "@flock/app-sdk";
import { runPlanning, type PlanningResult } from "./planner";
import { openPlan, nextDetailsWaitEnd, PLAN_GIVE_UP_MS } from "./planning-store";
import { readRoutineState } from "./routine-state";
import { appJobs, scheduleOnce, JOB_HANDLERS } from "./flock-jobs";

export const PLAN_JOB_KEY = "plan";
const REFUSED_WAKE_RETRY_MS = 3600_000;

/** When planning should run again after this result; null when nothing is left; "keep" when another run decides. */
export function followUpAt(r: PlanningResult, now: Date): number | null | "keep" {
  const t = now.getTime();
  const waitEnd = nextDetailsWaitEnd(now);
  const soonest = (...ts: Array<number | null>) => { const v = ts.filter((x): x is number => x != null); return v.length ? Math.min(...v) : null; };
  if (r.skipped === "core") return null;
  if (r.skipped === "usage" || r.skipped === "failed") return t + REFUSED_WAKE_RETRY_MS;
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
    const at = followUpAt(r, new Date());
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
