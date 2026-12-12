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

/** The connector calls and fresh wakes a shop read makes (shopReads.ts), from Flock's platform. A fresh wake (`{ fresh: true }`,
 *  the routine wake's 4th argument) needs a Flock whose SDK takes it: the manifest's minFlockVersion holds the planner back
 *  from an older one, whose wake would go to the routine's own session instead. */
export function shopPlatform(platform: unknown) {
  const p = platform as {
    connectors?: { exec?: (req: { skillId: string; functionName: string; params?: Record<string, unknown>; accountHint?: string }) => Promise<{ ok: boolean; data?: unknown; reason?: string }> };
    routines?: { wake?: (routineId: string, message: string, data?: unknown, opts?: { fresh?: boolean }) => Promise<{ ok: boolean; data?: unknown; reason?: string }>;
      job?: (sessionId: string) => Promise<{ ok: boolean; data?: unknown; reason?: string }> };
  } | null | undefined;
  return {
    async exec(skill: string, tool: string, args: Record<string, unknown>, opts?: { account?: string }) {
      const exec = p?.connectors?.exec;
      if (typeof exec !== "function") return { ok: false, reason: "this Flock gives the planner no connector calls" };
      try { return await exec.call(p!.connectors, { skillId: skill, functionName: tool, params: args, ...(opts?.account ? { accountHint: opts.account } : {}) }); }
      catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
    },
    async wake(routine: string, message: string, data: Record<string, unknown>, opts: { fresh: true }) {
      const wake = p?.routines?.wake;
      if (typeof wake !== "function") return { ok: false, reason: "this Flock gives the planner no routine wakes" };
      try { return await wake.call(p!.routines, routine, message, data, opts); }
      catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
    },
    /** How a fresh job is going (Flock's routines.job); "unknown" on an older Flock (no call, or its 404) or any failure. */
    async job(sessionId: string): Promise<{ state: "queued" | "running" | "ended" | "failed" | "unknown" }> {
      const job = p?.routines?.job;
      if (typeof job !== "function") return { state: "unknown" };
      try {
        const r = await job.call(p!.routines, sessionId);
        const state = r?.ok && isObject(r.data) ? r.data.state : null;
        return { state: state === "queued" || state === "running" || state === "ended" || state === "failed" ? state : "unknown" };
      } catch { return { state: "unknown" }; }
    },
  };
}
