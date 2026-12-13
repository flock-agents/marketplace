// A fake platform.jobs modelled on core's: the same key replaces a job and drops its pending (due, undelivered)
// occurrence; a run that ends forgets the one-offs it carried unless they were scheduled again for another time.
import { ok } from "@flock/app-sdk";

export interface FakeJob { handler: string; at?: string; everyMs?: number; payload?: unknown }

export function fakeJobs() {
  const jobs = new Map<string, FakeJob>();
  const pending = new Set<string>();
  const subscriptions = new Map<string, string>();
  const scheduled: Array<{ key: string } & FakeJob> = [];
  const cancelled: string[] = [];
  const api = {
    schedule: async (key: string, job: FakeJob) => { jobs.set(key, job); pending.delete(key); scheduled.push({ key, ...job }); return ok({ nextAt: job.at ?? "" }); },
    cancel: async (key: string) => { cancelled.push(key); pending.delete(key); return ok({ cancelled: jobs.delete(key) }); },
    on: async (event: string, handler: string) => { subscriptions.set(event, handler); return ok(undefined); },
    off: async (event: string) => { subscriptions.delete(event); return ok(undefined); },
    list: async () => ok({
      jobs: [...jobs].map(([key, j]) => ({ key, handler: j.handler, nextAt: j.at ?? "", pending: pending.has(key) })),
      subscriptions: [...subscriptions].map(([event, handler]) => ({ event, handler })),
    }),
  };
  /** The time a job is armed for, in ms (undefined when not armed). */
  const atOf = (key: string) => { const at = jobs.get(key)?.at; return at ? Date.parse(at) : undefined; };
  /** Core comes to a due job: it is pending, and handed to the run as this item. */
  const deliver = (key: string) => {
    const j = jobs.get(key)!;
    pending.add(key);
    return { kind: "job" as const, key, handler: j.handler, dueAt: j.at ?? "", ...(j.payload !== undefined ? { payload: j.payload } : {}) };
  };
  /** The run that carried `item` ended: its one-off goes unless it was scheduled again for another time. */
  const endRun = (item: { key: string; dueAt: string }) => {
    pending.delete(item.key);
    const j = jobs.get(item.key);
    if (j && !j.everyMs && j.at === item.dueAt) jobs.delete(item.key);
  };
  return { api, jobs, pending, subscriptions, scheduled, cancelled, atOf, deliver, endRun };
}
