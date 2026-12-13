// Flock's side of the app's jobs: platform.jobs (one-off jobs and events.saved) and platform.routines.wake (the agent woken as
// one of the app's routines from a job). Each job key belongs to one routine, so a routine switched off takes its jobs with it.
import type { Database } from "bun:sqlite";
import { ROUTINE_NOT_STARTED_CODE, ROUTINE_OFF_CODE } from "@flock/app-sdk";
import type { Wake } from "./calendar";
import type { RoutineId } from "./starts";
import { noteRoutineOff } from "./switches";

type Res<T = unknown> = { ok: true; data: T } | { ok: false; reason?: string; code?: string };
export type JobSpec = { handler: string; at?: string; payload?: unknown };
/** platform.jobs as the app uses it. */
export interface JobsApi {
  schedule(key: string, job: JobSpec): Promise<Res<{ nextAt: string }>>;
  cancel(key: string): Promise<Res>;
  on(event: "events.saved", handler: string): Promise<Res>;
  list(): Promise<Res<{ jobs: { key: string }[] }>>;
}
export const jobsOf = (platform: unknown): JobsApi | null => (platform as { jobs?: JobsApi } | null | undefined)?.jobs ?? null;

// ---- The keys, each its routine's ------------------------------------------------------------------------------------------
export const NUDGE_PREFIX = "nudge:";
export const nudgeKey = (eventId: string): string => `${NUDGE_PREFIX}${eventId}`;
export const nudgeEventOf = (key: string): string | null => (key.startsWith(NUDGE_PREFIX) ? key.slice(NUDGE_PREFIX.length) : null);
export const NUDGE_RETRY_KEY = "nudge-retry";
export const NUDGE_ARM_RETRY_KEY = "nudge-arm-retry";
export const PLAN_NEXT_KEY = "plan-prep-next";
export const TRIP_OFFERS_KEY = "trip-offers";

const ROUTINE_KEYS: Record<RoutineId, (key: string) => boolean> = {
  "due-reminders": (key) => !!nudgeEventOf(key) || key === NUDGE_RETRY_KEY || key === NUDGE_ARM_RETRY_KEY,
  "plan-prep": (key) => key === PLAN_NEXT_KEY,
  "trip-offer": (key) => key === TRIP_OFFERS_KEY,
};

/** A job at `at`, its refusal (Flock's 500 limit, a bad time) logged. */
export async function scheduleJob(jobs: JobsApi, key: string, job: JobSpec): Promise<boolean> {
  const r = await jobs.schedule(key, job);
  if (!r.ok) console.warn(`[family-calendar] Flock refused the job ${key}: ${r.reason ?? "no answer"}`);
  return r.ok;
}

/** Every job of the routine cancelled: it is off. */
export async function cancelRoutineJobs(platform: unknown, id: RoutineId): Promise<void> {
  const jobs = jobsOf(platform);
  const listed = await jobs?.list();
  if (!jobs || !listed?.ok) return;
  for (const { key } of listed.data.jobs) if (ROUTINE_KEYS[id](key)) await jobs.cancel(key);
}

/** A wake of the agent as one of the app's routines from a job: Flock finds the routine by its manifest id, so the wake carries
 *  its prompt, the owner's own instructions and its chat. Refused as off (the owner turned it off or paused it): it is noted
 *  off and its jobs go. Refused as not started yet (app-kit's start check runs a moment after the first event): nothing changes,
 *  and the next save or the daily run picks the work up. */
export const routineWake = (ctx: { kit: { sqlite: Database }; platform?: unknown }, id: RoutineId): Wake => async (message, data) => {
  const routines = (ctx.platform as { routines?: { wake(routineId: string, message: string, data?: unknown): Promise<Res> } } | null | undefined)?.routines;
  if (!routines) return { ok: false, reason: "Flock gave the app no routines" };
  const r = await routines.wake(id, message, data);
  if (r.ok) return { ok: true };
  if (r.code === ROUTINE_OFF_CODE) {
    noteRoutineOff(ctx.kit.sqlite, id);
    await cancelRoutineJobs(ctx.platform, id);
  } else if (r.code === ROUTINE_NOT_STARTED_CODE) console.log(`[family-calendar] ${id} has not started yet, so it was not woken`);
  return { ok: false, reason: r.reason };
};
