import type { AppLifecycleHooks, ProgressItem } from "@flock/app-sdk";
import { listInit, markInitStarted } from "./store";
import { syncAccount, lastFault, faultKind } from "./sync";
import { storeRoutineState, storeEnabledRoutines, storeRoutineSettings, routineKey, EVENT_PLANNING } from "./routine-state";
import { planAndFollowUp } from "./plan-job";
import { moveAndFollowUp } from "./move-job";
import { completeFirstRead, planAfterFirstRead, retriesAhead } from "./init-retry";
import { armDailyJobs, registerJobs } from "./jobs";

const pending = () => listInit().filter((r) => !r.finishedAt || r.outcome === "failed").map((r) => r.accountId);

export const calendarDeskHooks: AppLifecycleHooks = {
  async initialize(ctx) {
    for (const a of ctx.accountIds ?? []) { const rec = listInit().find((r) => r.accountId === a); if (!(rec?.finishedAt && rec.outcome === "done")) markInitStarted(a, "Reading your calendar"); }
    const clock = () => ((ctx as any).now as (() => Date) | undefined)?.() ?? new Date();
    // Accounts Flock names are read now. Otherwise (a start, or a routine switched or edited) a first read that did not
    // land is left to its retry job while that is still ahead, so neither its backoff nor the daily cap is overrun.
    const waiting = ctx.accountIds?.length ? new Set<string>() : await retriesAhead(ctx.platform, clock());
    const todo = pending().filter((a) => (ctx.accountIds?.length ? ctx.accountIds.includes(a) : !waiting.has(a)));
    // The routines the owner has on, and their settings: the whole answer, at every Flock start, app update and new
    // account, and whenever the owner switches or edits one. registerJobs below re-arms the prep jobs with them.
    storeEnabledRoutines(ctx.enabledRoutines);
    storeRoutineSettings(ctx.routineSettings);
    let anyDone = false;
    for (const a of todo) {
      const r = await syncAccount(a, { platform: ctx.platform }, "init");
      if ((await completeFirstRead(ctx.platform, a, r, clock, { defer: true })) === "done") anyDone = true;
    }
    if (ctx.platform.configured) {
      try { await registerJobs(ctx.platform, clock()); } catch (err: any) { console.warn(`[calendar-desk] jobs: ${err?.message ?? err}`); }
    }
    // First read done: plan now instead of waiting for the next saved event or the daily run. Only when the owner has
    // planning on, through runPlanning so its guards (open plan, give-up, limits) still apply, and with a fresh clock:
    // the first read can take minutes.
    if (anyDone) await planAfterFirstRead(ctx.platform, clock);
  },
  // The daily run of a routine (or Run now): the routine is on, the day's jobs are armed again, and planning runs when named.
  async tick(ctx) {
    storeRoutineState(ctx.readRoutines);
    const clock = () => ((ctx as any).now as (() => Date) | undefined)?.() ?? new Date();
    const now = clock();
    // 3.0: moves this app's own rows and steps into Flock's event store until it is done (index.ts tries once at start too).
    await moveAndFollowUp(ctx.platform, now);
    try { await armDailyJobs(ctx.platform, now); } catch (err: any) { console.warn(`[calendar-desk] daily jobs: ${err?.message ?? err}`); }
    if (ctx.readRoutines.some((r) => routineKey(r) === EVENT_PLANNING)) {
      await planAndFollowUp(ctx.platform, clock());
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
