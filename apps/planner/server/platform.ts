// What the app reads from Flock's platform beside the model: the household facts (people, help) Flock holds for this family.
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
type SdkResult = { ok: boolean; data?: unknown } | null | undefined;

/** The household facts, fresh from Flock; null on a platform that gives none or an error. */
export async function householdOf(platform: unknown): Promise<unknown> {
  const p = platform as { household?: { get?: () => Promise<SdkResult> } } | null | undefined;
  const get = p?.household?.get;
  if (typeof get !== "function") return null;
  try {
    const r = await get.call(p!.household);
    return r?.ok && isObject(r.data) ? (r.data as Record<string, unknown>).household ?? r.data : null;
  } catch { return null; }
}

type Answer = { ok: boolean; data?: unknown; reason?: string };
const failed = (e: unknown): Answer => ({ ok: false, reason: e instanceof Error ? e.message : String(e) });

/** The connector calls, fresh wakes and jobs a shop read makes (shopReads.ts), from Flock's platform. A fresh wake
 *  (`{ fresh: true }`, the routine wake's 4th argument) and platform.jobs need a Flock whose SDK takes them: the manifest's
 *  minFlockVersion holds the planner back from an older one. */
export function shopPlatform(platform: unknown) {
  const p = platform as {
    connectors?: { exec?: (req: { skillId: string; functionName: string; params?: Record<string, unknown>; accountHint?: string }) => Promise<Answer> };
    routines?: { wake?: (routineId: string, message: string, data?: unknown, opts?: { fresh?: boolean }) => Promise<Answer> };
    jobs?: { schedule(key: string, job: { handler: string; at: string }): Promise<Answer>; cancel(key: string): Promise<Answer>; on(event: string, handler: string): Promise<Answer> };
  } | null | undefined;
  const noJobs: Answer = { ok: false, reason: "this Flock gives the planner no jobs" };
  /** One platform.jobs call: its answer, else why it did not go; never throws. */
  const jobsCall = async (run: (jobs: NonNullable<NonNullable<typeof p>["jobs"]>) => Promise<Answer>): Promise<Answer> => {
    if (!p?.jobs) return noJobs;
    try { return await run(p.jobs); } catch (e) { return failed(e); }
  };
  return {
    async exec(skill: string, tool: string, args: Record<string, unknown>, opts?: { account?: string }) {
      const exec = p?.connectors?.exec;
      if (typeof exec !== "function") return { ok: false, reason: "this Flock gives the planner no connector calls" };
      try { return await exec.call(p!.connectors, { skillId: skill, functionName: tool, params: args, ...(opts?.account ? { accountHint: opts.account } : {}) }); }
      catch (e) { return failed(e); }
    },
    async wake(routine: string, message: string, data: Record<string, unknown>, opts: { fresh: true }) {
      const wake = p?.routines?.wake;
      if (typeof wake !== "function") return { ok: false, reason: "this Flock gives the planner no routine wakes" };
      try { return await wake.call(p!.routines, routine, message, data, opts); }
      catch (e) { return failed(e); }
    },
    jobs: {
      schedule: (key: string, job: { handler: string; at: string }) => jobsCall((j) => j.schedule(key, job)),
      cancel: (key: string) => jobsCall((j) => j.cancel(key)),
      on: (event: string, handler: string) => jobsCall((j) => j.on(event, handler)),
    },
  };
}
