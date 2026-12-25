import type { AppLifecycleHooks, ProgressItem } from "@flock/app-sdk";
import { listInit, markInitStarted } from "./store";
import { syncAccount, lastFault, faultKind } from "./sync";
import { completeFirstRead, retriesAhead } from "./init-retry";
import { registerJobs } from "./jobs";

const pending = () => listInit().filter((r) => !r.finishedAt || r.outcome === "failed").map((r) => r.accountId);

export const calendarDeskHooks: AppLifecycleHooks = {
  async initialize(ctx) {
    for (const a of ctx.accountIds ?? []) { const rec = listInit().find((r) => r.accountId === a); if (!(rec?.finishedAt && rec.outcome === "done")) markInitStarted(a, "Reading your calendar"); }
    const clock = () => ((ctx as any).now as (() => Date) | undefined)?.() ?? new Date();
    // Accounts Flock names are read now. Otherwise (a start) a first read that did not
    // land is left to its retry job while that is still ahead, so neither its backoff nor the daily cap is overrun.
    const waiting = ctx.accountIds?.length ? new Set<string>() : await retriesAhead(ctx.platform, clock());
    const todo = pending().filter((a) => (ctx.accountIds?.length ? ctx.accountIds.includes(a) : !waiting.has(a)));
    for (const a of todo) {
      const r = await syncAccount(a, { platform: ctx.platform }, "init");
      await completeFirstRead(ctx.platform, a, r, clock);
    }
    if (ctx.platform.configured) {
      try { await registerJobs(ctx.platform, clock()); } catch (err: any) { console.warn(`[calendar-desk] jobs: ${err?.message ?? err}`); }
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
