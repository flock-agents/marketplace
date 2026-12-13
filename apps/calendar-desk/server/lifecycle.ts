import type { AppLifecycleHooks, ProgressItem } from "@flock/app-sdk";
import { listInit, markInitStarted } from "./store";
import { syncAccount, lastFault, faultKind } from "./sync";
import { storeRoutineState, storeEnabledRoutines, routineKey, EVENT_PLANNING } from "./routine-state";
import { runPlanning } from "./planner";
import { moveToStore } from "./central";
import { completeFirstRead, planAfterFirstRead } from "./init-retry";
import { armDailyJobs, registerJobs } from "./jobs";

const pending = () => listInit().filter((r) => !r.finishedAt || r.outcome === "failed").map((r) => r.accountId);

export const calendarDeskHooks: AppLifecycleHooks = {
  async initialize(ctx) {
    for (const a of ctx.accountIds ?? []) { const rec = listInit().find((r) => r.accountId === a); if (!(rec?.finishedAt && rec.outcome === "done")) markInitStarted(a, "Reading your calendar"); }
    const todo = (ctx.accountIds?.length ? pending().filter((a) => ctx.accountIds!.includes(a)) : pending());
    const clock = () => ((ctx as any).now as (() => Date) | undefined)?.() ?? new Date();
    // The routines the owner has on: the whole answer, at every Flock start, app update and new account.
    const ids = ctx.enabledRoutines;
    storeEnabledRoutines(ids);
    let anyDone = false;
    for (const a of todo) {
      const r = await syncAccount(a, { platform: ctx.platform }, "init");
      if ((await completeFirstRead(ctx.platform, a, r, clock, ids, { defer: true })) === "done") anyDone = true;
    }
    if (ctx.platform.configured) {
      try { await registerJobs(ctx.platform, clock()); } catch (err: any) { console.warn(`[calendar-desk] jobs: ${err?.message ?? err}`); }
    }
    // First read done: plan now instead of waiting for the next saved event or the daily run. Only when the owner has
    // planning on, through runPlanning so its guards (open plan, give-up, limits) still apply, and with a fresh clock:
    // the first read can take minutes.
    if (anyDone) await planAfterFirstRead(ctx.platform, clock, ids);
  },
  // The daily run of a routine (or Run now): the routine is on, the day's jobs are armed again, and planning runs when named.
  async tick(ctx) {
    storeRoutineState(ctx.readRoutines);
    const clock = () => ((ctx as any).now as (() => Date) | undefined)?.() ?? new Date();
    const now = clock();
    // 3.0: moves this app's own rows and steps into Flock's event store until it is done (index.ts tries once at start too).
    try { await moveToStore(ctx.platform, now); } catch (err: any) { console.warn(`[calendar-desk] event store move: ${err?.message ?? err}`); }
    try { await armDailyJobs(ctx.platform, now); } catch (err: any) { console.warn(`[calendar-desk] daily jobs: ${err?.message ?? err}`); }
    if (ctx.readRoutines.some((r) => routineKey(r) === EVENT_PLANNING)) {
      try { await runPlanning(ctx.platform, clock()); } catch (err: any) { console.warn(`[calendar-desk] planning: ${err?.message ?? err}`); }
    }
  },
  status(accountId) { const rec = listInit().find((r) => r.accountId === accountId); return !rec || !!rec.finishedAt; },
  progress(): ProgressItem[] {
    return listInit().map((rec) => {
      if (!rec.finishedAt) return { id: rec.accountId, title: "Calendar", message: "Reading your calendar…", state: "running" as const };
      const fault = lastFault(rec.accountId);
      // Only a sign-in or session fault asks the owner to look at Google; anything else is retried on its own.
      if (fault && faultKind(fault) === "session") return { id: rec.accountId, title: "Calendar", message: "Google session needs attention", state: "error" as const };
      if (rec.outcome === "failed") return { id: rec.accountId, title: "Calendar", message: rec.note ?? "Could not read your calendar yet", state: "error" as const };
      return { id: rec.accountId, title: "Calendar", message: "Watching your calendar", state: "done" as const };
    });
  },
};
