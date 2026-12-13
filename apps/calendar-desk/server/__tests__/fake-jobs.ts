// A fake platform.jobs: records what the app schedules, cancels and subscribes to.
import { ok } from "@flock/app-sdk";

export interface FakeJob { handler: string; at?: string; everyMs?: number; payload?: unknown }

export function fakeJobs() {
  const jobs = new Map<string, FakeJob>();
  const subscriptions = new Map<string, string>();
  const scheduled: Array<{ key: string } & FakeJob> = [];
  const cancelled: string[] = [];
  const api = {
    schedule: async (key: string, job: FakeJob) => { jobs.set(key, job); scheduled.push({ key, ...job }); return ok({ nextAt: job.at ?? "" }); },
    cancel: async (key: string) => { cancelled.push(key); return ok({ cancelled: jobs.delete(key) }); },
    on: async (event: string, handler: string) => { subscriptions.set(event, handler); return ok(undefined); },
    off: async (event: string) => { subscriptions.delete(event); return ok(undefined); },
    list: async () => ok({
      jobs: [...jobs].map(([key, j]) => ({ key, handler: j.handler, nextAt: j.at ?? "", pending: false })),
      subscriptions: [...subscriptions].map(([event, handler]) => ({ event, handler })),
    }),
  };
  /** The time a job is armed for, in ms (undefined when not armed). */
  const atOf = (key: string) => { const at = jobs.get(key)?.at; return at ? Date.parse(at) : undefined; };
  return { api, jobs, subscriptions, scheduled, cancelled, atOf };
}
