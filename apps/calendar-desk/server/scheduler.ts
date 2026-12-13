// Meeting prep: a one-off job per meeting at its start minus the prep window (an all-day event, when the owner wants
// those, at 08:00), armed by the daily sort and whenever events are saved. The job's run preps what is due then.
import { createHash } from "node:crypto";
import type { PlatformContext, RoutineContext } from "@flock/app-sdk";
import { listEvents, listInit, getEventNote, getPrep, recordPrep, isSkippedSeries } from "./store";
import { syncAccount, shouldScrape } from "./sync";
import { ymd } from "./events";
import { prepInCore } from "./central";
import { readRoutineState, type PrepConfig } from "./routine-state";
import { appJobs, scheduleOnce, JOB_HANDLERS } from "./flock-jobs";
import { armReadJob } from "./reads";

const MIN = 60_000;
const ALL_DAY_PREP_HOUR = 8;
/** A prep Flock refused is asked again this much later, while the meeting is still ahead. */
const PREP_RETRY_MS = 5 * MIN;
const PREP_PREFIX = "prep:";

/** A short, safe job key per meeting (Google keys can be long). */
export const prepJobKey = (accountId: string, eventKey: string) =>
  PREP_PREFIX + createHash("sha1").update(`${accountId}\0${eventKey}`).digest("hex").slice(0, 20);

const atHour = (localDate: string, hour: number) => { const [y, m, d] = localDate.split("-").map(Number); return new Date(y!, m! - 1, d!, hour).getTime(); };

/** When each of today's and tomorrow's Google meetings is prepped, by job key: start minus the window, on the meeting's
 *  own day. A meeting already prepped, already started, of a series the agent skipped, or of an account no longer in
 *  Flock needs no job. */
export function prepTimes(cfg: PrepConfig, now: Date): Map<string, number> {
  const tomorrow = new Date(now); tomorrow.setDate(tomorrow.getDate() + 1);
  const accounts = new Set(listInit().map((r) => r.accountId));
  const out = new Map<string, number>();
  for (const e of listEvents({ fromDate: ymd(now), toDate: ymd(tomorrow), source: "google" })) {
    if (!accounts.has(e.accountId) || getPrep(e.accountId, e.eventKey)) continue;
    const at = e.allDay ? (cfg.skipAllDay ? null : atHour(e.localDate, ALL_DAY_PREP_HOUR))
      : e.startAt != null && e.startAt > now.getTime() ? e.startAt - cfg.windowMinutes * MIN : null;
    if (at == null || ymd(new Date(at)) !== e.localDate || isSkippedSeries(e)) continue;
    out.set(prepJobKey(e.accountId, e.eventKey), at);
  }
  return out;
}

/** The prep jobs match the calendar: one per meeting still to prep, at its time; none for one gone, moved off the day or
 *  prepped, and none at all while the owner has meeting prep off or Flock preps itself. */
export async function armPrepJobs(platform: PlatformContext, now: Date): Promise<void> {
  const jobs = appJobs(platform);
  const listed = await jobs.list();
  if (!listed.ok) { console.warn(`[calendar-desk] prep jobs: ${listed.reason}`); return; }
  const st = readRoutineState();
  const want = st.prepEnabled && !(await prepInCore(platform, now.getTime())) ? prepTimes(st.prepCfg, now) : new Map<string, number>();
  const have = new Map(listed.data.jobs.filter((j) => j.key.startsWith(PREP_PREFIX)).map((j) => [j.key, j.nextAt]));
  for (const key of have.keys()) if (!want.has(key)) await jobs.cancel(key);
  for (const [key, at] of want) if (have.get(key) !== new Date(at).toISOString()) await scheduleOnce(platform, key, JOB_HANDLERS.prep, at);
}

/** A prep job's run: preps every meeting due now (several jobs can come in one run). A meeting whose prep Flock refused
 *  is tried again shortly while it is still ahead. */
export async function prepJob(ctx: RoutineContext): Promise<void> {
  const st = readRoutineState();
  if (!st.prepEnabled) return;
  const now = new Date();
  const out = await runPrepWindow(ctx.platform, st.prepCfg, now, { facts: factsAroundDate(ctx.platform) });
  const retryAt = now.getTime() + PREP_RETRY_MS;
  for (const e of out.failed) if (e.startAt != null && e.startAt > retryAt) await scheduleOnce(ctx.platform, prepJobKey(e.accountId, e.eventKey), JOB_HANDLERS.prep, retryAt);
  // The refresh counts as the last read: the light read moves on instead of waking the app for nothing.
  if (out.refreshed > 0) await armReadJob(ctx.platform, new Date());
}

export async function runPrepWindow(platform: PlatformContext, cfg: PrepConfig, now: Date, deps: { sync?: typeof syncAccount; facts?: (around: string) => Promise<unknown[]> } = {}) {
  const out = { prepped: 0, refreshed: 0, failed: [] as Array<{ accountId: string; eventKey: string; startAt: number | null }> };
  if (!platform.configured) return out;
  // 3.0: once Flock runs prep itself (meeting-prep is a core check), this routine stands down.
  if (await prepInCore(platform, now.getTime())) return out;
  const today = ymd(now);
  const windowEnd = now.getTime() + cfg.windowMinutes * 60_000;
  // Fact events are planned by the morning sort, not meeting-prepped (Part B call 6).
  const candidates = listEvents({ fromDate: today, toDate: today, source: "google" }).filter((e) =>
    !e.allDay && e.startAt != null && e.startAt > now.getTime() && e.startAt <= windowEnd && !getPrep(e.accountId, e.eventKey)
    // Guests never decide prep (2026-10-19): a solo entry can be an interview or a task to ready. A series the agent
    // skipped stays skipped only while its occurrences are unchanged; any change sends it back to the agent.
    && !isSkippedSeries(e));
  const allDay = cfg.skipAllDay ? [] : listEvents({ fromDate: today, toDate: today, source: "google" }).filter((e) => e.allDay && !getPrep(e.accountId, e.eventKey) && now.getHours() >= 8);
  const pick = [...candidates, ...allDay];
  if (pick.length === 0) return out;
  // One refresh so a cancelled meeting is not prepped (lease permitting); stale data otherwise.
  // It re-reads the picked meetings' details (guests or location may have changed since the last read).
  for (const acct of new Set(pick.map((e) => e.accountId))) {
    if (!shouldScrape(acct, now, "pre-prep")) continue;
    const forceDetailIds = pick.filter((e) => e.accountId === acct && e.googleEventId).map((e) => e.googleEventId!);
    await (deps.sync ?? syncAccount)(acct, { platform, now: () => now }, "pre-prep", { forceDetailIds });
    out.refreshed++;
  }
  for (const e0 of pick) {
    const e = listEvents({ fromDate: today, toDate: today, accountId: e0.accountId, source: "google" }).find((x) => x.eventKey === e0.eventKey);
    if (!e) continue;                                             // vanished in the refresh
    const note = getEventNote(e.accountId, e.eventKey)?.note ?? "";
    const factsAround = deps.facts ? (await deps.facts(e.localDate)).slice(0, 10) : [];
    const guestLines = (e.guests ?? []).map((g) => `${g.name ? `${g.name} <${g.email}>` : g.email}${g.rsvp ? ` (${g.rsvp})` : ""}`).join("\n");
    const res = await platform.agent.intent<{ sessionId: string }>("meeting_prep", {
      eventKey: e.eventKey, title: e.title, startAt: new Date(e.startAt ?? now).toISOString(), endAt: e.endAt ? new Date(e.endAt).toISOString() : "",
      attendees: guestLines || (e.attendeesText ?? ""), guests: guestLines, guestSummary: e.guestSummary ?? "",
      description: e.description ?? "", meetLink: e.meetLink ?? "", location: e.location ?? "", note, factsAround, budget: { toolCalls: 3, words: 300 },
    });
    if (res.ok) { recordPrep(e.accountId, e.eventKey, res.data.sessionId); out.prepped++; }
    else { out.failed.push({ accountId: e.accountId, eventKey: e.eventKey, startAt: e.startAt }); console.warn(`[calendar-desk] meeting_prep ${e.eventKey} failed: ${res.reason}`); }
  }
  return out;
}

/** Facts whose `when.date` is within ±1 day of the meeting — read through the same reader, window-filtered here.
 *  The reader pages OLDEST first, so one 500-row page would drop the recent facts: page through the
 *  window (inclusive cursor — dedupe by id), then order newest first for the caller's top-N. */
export function factsAroundDate(platform: PlatformContext) {
  type Fact = { id: number; content: string; when: { date: string } | null; dateRole: string | null; recordedAt: string };
  return async (localDate: string): Promise<unknown[]> => {
    const byId = new Map<number, Fact>();
    let since = new Date(Date.now() - 60 * 86_400_000).toISOString();
    for (let page = 0; page < 20; page++) {
      const res = await platform.memory.factsSince<{ facts: Fact[]; nextSince: string }>({ sinceIso: since, limit: 500, datedOnly: true });
      if (!res.ok) break;
      for (const f of res.data.facts) byId.set(f.id, f);
      if (res.data.facts.length < 500 || res.data.nextSince === since) break;
      since = res.data.nextSince;
    }
    const d = new Date(localDate).getTime();
    return [...byId.values()].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
      .filter((f) => f.when && Math.abs(new Date(f.when.date).getTime() - d) <= 86_400_000).map((f) => ({ content: f.content, role: f.dateRole }));
  };
}
