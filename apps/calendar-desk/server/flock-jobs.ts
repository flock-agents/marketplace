// The app's own work at a time, registered with Flock (platform.jobs) instead of a timer of its own. Handler names here
// are the keys of index.ts's `jobs`.
import type { PlatformContext } from "@flock/app-sdk";

export const JOB_HANDLERS = { prep: "prep", read: "read", initRetry: "initRetry", eventsSaved: "eventsSaved" } as const;

export type AppJobs = NonNullable<PlatformContext["jobs"]>;
/** platform.jobs: every Flock this version runs on has it (minFlockVersion). */
export function appJobs(platform: PlatformContext): AppJobs {
  if (!platform.jobs) throw new Error("this Flock has no app jobs");
  return platform.jobs;
}

/** A one-off job at `at`. A refusal is logged: the daily sort arms it again. */
export async function scheduleOnce(platform: PlatformContext, key: string, handler: string, at: number, payload?: unknown): Promise<void> {
  const r = await appJobs(platform).schedule(key, { handler, at: new Date(at).toISOString(), ...(payload !== undefined ? { payload } : {}) });
  if (!r.ok) console.warn(`[calendar-desk] job ${key}: ${r.reason}`);
}
