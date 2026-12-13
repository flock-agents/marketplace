// The app's three routines. Each is the owner's switch; Flock runs it once a day as a catch-up, and the app's own jobs with
// Flock (jobs.ts) do the work as things happen, only while the routine is on (switches.ts).
// - `due-reminders`: what has come due (an event's own nudge, `reminder_minutes` before its start, every week for a weekly
//   event; a deadline's notice a week before) is handed to the agent to send. The app decides what is due and what each line
//   says; the agent only delivers it. Each event's next nudge is a one-off job `nudge:<event id>` at its time, armed here for
//   the day ahead at the daily run and again whenever the event is saved. Nothing due: no wake, so no model call.
// - `plan-prep`: imported events that are new or have moved are handed to the agent with the manifest's planning prompt;
//   its answer comes back through plan_done (calendar.ts). Run for the saved events when they are saved. Nothing to plan: no wake.
// - `trip-offer`: travel plan_done typed that no trip covers (calendar.ts markTripOffers) is offered once: the app posts each
//   offer's line to the family and the agent stores their answer with trip_offer_answer. Run right after plan_done.
//
// Family Calendar 4.0: once Flock preps this group itself (contract E, platform.events.prepInCore), all three return at once,
// so nothing is prepared twice. Until then they run as before, over the store's events when Flock has the store.
import { realEvents } from "./samples";
import { addDays, deadlineNoticeAt, DEADLINE_NOTICE_DAYS, eventRemindersDue, isoDate, pad, shortDate, starts, weekday } from "../src/pages/dates";
import { eventLine, getMeta, markTripOfferAsked, planPrep, PLAN_WAIT_MS, setMeta, tripOffersDue, type Cal, type KitLike, type TasksPlatform, type TravelSnap, type Wake } from "./calendar";
import type { EventRow } from "./samples";
import { listRows, prepInCore, storeOf, type StoreRow } from "./store";
import { ensureMigrated } from "./store-migrate";
import { planNow, prepRows, storeEventsToPlan, storePlanPrep, storeTravel } from "./store-prep";
import type { RoutineId } from "./starts";
import { noteRoutineRan, routineOn } from "./switches";
import { jobsOf, NUDGE_ARM_RETRY_KEY, nudgeEventOf, nudgeKey, PLAN_NEXT_KEY, scheduleJob, TRIP_OFFERS_KEY, type JobsApi } from "./flock-jobs";

/** What a run uses: the kit's database, Flock, and a wake of the agent as the routine (its own run's, or routineWake). */
export type RoutineCtx = {
  kit: KitLike;
  platform?: TasksPlatform;
  wakeAgent: Wake;
};
export type Due = { who: string | null; text: string; at: string };

/** A send looks back no further than this: a first one, or one after the app was stopped for a day, does not send a backlog. */
export const LOOK_BACK_MIN = 60;
/** Where the last send stopped (fc_meta), shared by the nudge jobs and the daily run so a reminder goes once. */
export const REMINDED_KEY = "reminders_until";

export const DUE_PROMPT = "These Family Calendar reminders are due now. Tell each person the reminders that are theirs: `who` names the family member (several names, comma-separated, for one event they share: still one message), and an empty `who` is for everyone in the family. Send each `text` as it is, one short message per person, and nothing else. Do not ask anything and do not wait for a reply.";

/** A local moment, `YYYY-MM-DDTHH:MM`. */
const local = (d: Date): string => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Everything due after `from` and up to `to` (local moments), soonest first. A cancelled event says nothing. */
export function dueBetween(db: KitLike["db"], from: string, to: string): Due[] {
  return dueOf(realEvents(db), from, to);
}
/** The same, for these events (4.0: the store's). */
export function dueOf(rows: EventRow[], from: string, to: string): Due[] {
  const today = to.slice(0, 10), out: Due[] = [];
  for (const e of rows) {
    if (e.status === "cancelled") continue;
    for (const r of eventRemindersDue(e, from, to)) out.push({ who: e.who, text: eventLine(e, r.date, today), at: r.at });
    // A deadline, a week before its day.
    if (e.kind === "deadline")
      for (const date of starts(e, addDays(from.slice(0, 10), DEADLINE_NOTICE_DAYS), addDays(to.slice(0, 10), DEADLINE_NOTICE_DAYS))) {
        const at = deadlineNoticeAt(date);
        if (at > from && at <= to) out.push({ who: e.who, text: eventLine({ ...e, start_time: null, end_time: null, notes: null }, date, today, `due in a week, on ${weekday(date)} ${shortDate(date)}`), at });
      }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** One send: from where the last one stopped to now, looking back an hour at most (or to `since`, a nudge job's own time). The
 *  mark moves on only once the wake went, so a wake that failed is tried again by the next send. */
export async function dueReminders(ctx: RoutineCtx, now: Date = new Date(), opts: { since?: Date } = {}): Promise<void> {
  if (await prepInCore(ctx.platform)) return;
  const { sqlite } = ctx.kit;
  const back = now.getTime() - LOOK_BACK_MIN * 60_000;
  // A nudge job Flock delivered late (wake spacing, its daily budget) still sends what was due at its own time.
  const to = local(now), floor = local(new Date(opts.since ? Math.min(back, opts.since.getTime() - 60_000) : back));
  const last = getMeta<{ until?: string }>(sqlite, REMINDED_KEY)?.until;
  const from = typeof last === "string" && last > floor && last <= to ? last : floor;
  const store = storeOf(ctx.platform);
  let due: Due[];
  if (store) {
    await ensureMigrated(calOf(ctx, now));
    // A deadline is told a week ahead: the store is read through then.
    const r = await listRows(store, sqlite, from.slice(0, 10), addDays(to.slice(0, 10), DEADLINE_NOTICE_DAYS), addDays);
    if (!r.ok) throw new Error(`Flock's event store did not answer: ${r.message}`);
    due = dueOf(r.data, from, to);
  } else due = dueBetween(ctx.kit.db, from, to);
  if (due.length) {
    const r = await ctx.wakeAgent(DUE_PROMPT, { reminders: due.map(({ who, text }) => ({ who, text })) });
    if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  }
  setMeta(sqlite, REMINDED_KEY, { until: to });
}

// ---- Nudge jobs --------------------------------------------------------------------------------------------------------------

export const NUDGE_HANDLER = "nudge";
export const NUDGE_ARM_HANDLER = "nudgeArm";
/** How far ahead nudges are armed: the day until the next daily run, and a little over. */
const NUDGE_AHEAD_MS = 26 * 3600_000;

/** The event's next nudge after `now` and within the day ahead, as an ISO time; null when it has none then. */
export function nextNudgeAt(e: EventRow, now: Date): string | null {
  const at = dueOf([e], local(now), local(new Date(now.getTime() + NUDGE_AHEAD_MS)))[0]?.at;
  return at ? new Date(at).toISOString() : null;
}

/** Arms each saved event's next nudge, or cancels it: gone (null), cancelled, or none in the day ahead. */
export async function armNudgesFor(jobs: JobsApi, saved: Map<string, StoreRow | null>, now: Date): Promise<void> {
  for (const [id, row] of saved) {
    const at = row ? nextNudgeAt(row, now) : null;
    if (at) await scheduleJob(jobs, nudgeKey(id), { handler: NUDGE_HANDLER, at });
    else await jobs.cancel(nudgeKey(id));
  }
}

/** The daily sort: every event's nudge in the day ahead armed, every other nudge job cancelled. */
export async function armAllNudges(ctx: Omit<RoutineCtx, "wakeAgent">, now: Date = new Date()): Promise<void> {
  const jobs = jobsOf(ctx.platform), store = storeOf(ctx.platform);
  if (!jobs || !store || (await prepInCore(ctx.platform))) return;
  await ensureMigrated(calOf(ctx, now));
  const today = isoDate(now);
  const r = await listRows(store, ctx.kit.sqlite, today, addDays(today, DEADLINE_NOTICE_DAYS + 2), addDays);
  if (!r.ok) throw new Error(`Flock's event store did not answer: ${r.message}`);
  const armed = new Set<string>();
  for (const e of r.data) {
    const at = nextNudgeAt(e, now);
    if (!at) continue;
    if (await scheduleJob(jobs, nudgeKey(e.id), { handler: NUDGE_HANDLER, at })) armed.add(nudgeKey(e.id));
  }
  const listed = await jobs.list();
  if (!listed.ok) return;
  for (const { key } of listed.data.jobs) if (nudgeEventOf(key) && !armed.has(key)) await jobs.cancel(key);
}

/** A failed arming (the store not answering) goes again 15 minutes on, at most this many times. */
export const ARM_RETRIES = 3;
const RETRY_MS = 15 * 60_000;

/** armAllNudges; when it fails, one more go 15 minutes on (`tries`: the goes so far), logged, never thrown. */
export async function armAllNudgesOrRetry(ctx: Omit<RoutineCtx, "wakeAgent">, now: Date = new Date(), tries = 0): Promise<void> {
  try {
    await armAllNudges(ctx, now);
  } catch (e) {
    console.warn(`[family-calendar] the day's reminders were not set up: ${(e as Error)?.message ?? e}`);
    const jobs = jobsOf(ctx.platform);
    if (jobs && tries < ARM_RETRIES)
      await scheduleJob(jobs, NUDGE_ARM_RETRY_KEY, { handler: NUDGE_ARM_HANDLER, at: new Date(now.getTime() + RETRY_MS).toISOString(), payload: { tries: tries + 1 } });
  }
}

export const PLAN_NEXT_HANDLER = "planPrepNext";
/** A plan-prep wake that failed (not refused as off) goes again an hour on, at most this many times. */
export const PLAN_RETRIES = 3;
const PLAN_RETRY_MS = 3600_000;

/** One plan-prep run (calendar.ts planPrep), with the run's Flock and wake. `only`: just these saved events (events.saved);
 *  without it, every event waiting to be planned. A follow-up job (`plan-prep-next`) plans what is left: when the agent's
 *  answer is due back (an open plan waits PLAN_WAIT_MS), or an hour on after a failed wake (`tries`: the goes so far). */
export async function planPrepRoutine(ctx: RoutineCtx, now: Date = new Date(), opts: { only?: string[]; tries?: number } = {}): Promise<void> {
  if (await prepInCore(ctx.platform)) return;
  const cal = calOf(ctx, now);
  const store = storeOf(ctx.platform);
  if (store) await ensureMigrated(cal);
  const only = opts.only ? new Set(opts.only) : undefined;
  let r: { woke: boolean; planId?: string; waitUntil?: number };
  try {
    r = store ? await storePlanPrep(cal, store, ctx.wakeAgent, only) : await planPrep(cal, ctx.wakeAgent);
  } catch (e) {
    const tries = (opts.tries ?? 0) + 1;
    if (routineOn(ctx.kit.sqlite, "plan-prep") && tries <= PLAN_RETRIES) await armPlanNext(ctx.platform, new Date(now.getTime() + PLAN_RETRY_MS), tries);
    throw e;
  }
  if (r.woke) {
    console.log(`[family-calendar] plan-prep: woke the agent with plan ${r.planId}`);
    await armPlanNext(ctx.platform, new Date(now.getTime() + PLAN_WAIT_MS));
  }
  // Held back by the open plan: planned once it is overdue, if plan_done has not planned it first.
  else if (r.waitUntil) await armPlanNext(ctx.platform, new Date(r.waitUntil));
}

/** The follow-up plan-prep run at `at`; `tries` when it is a retry of a failed wake. */
export async function armPlanNext(platform: unknown, at: Date, tries?: number): Promise<void> {
  const jobs = jobsOf(platform);
  if (jobs) await scheduleJob(jobs, PLAN_NEXT_KEY, { handler: PLAN_NEXT_HANDLER, at: at.toISOString(), ...(tries ? { payload: { tries } } : {}) });
}

/** After plan_done: what is still waiting to be planned and not offered lately (more than one wake holds) is planned now; one
 *  the plan offered and plan_done left unplanned is planned when it may be offered again; nothing left, no follow-up. */
export async function planNextAfterDone(ctx: Omit<RoutineCtx, "wakeAgent">, now: Date = new Date()): Promise<void> {
  const store = storeOf(ctx.platform), jobs = jobsOf(ctx.platform);
  if (!store || !jobs || !routineOn(ctx.kit.sqlite, "plan-prep")) return;
  const cal = calOf(ctx, now), rows = await prepRows(cal, store);
  if (!rows) return;
  const { ready, nextAt } = planNow(cal, storeEventsToPlan(cal, rows));
  if (ready.length) await armPlanNext(ctx.platform, now);
  else if (nextAt !== null) await armPlanNext(ctx.platform, new Date(nextAt));
  else await jobs.cancel(PLAN_NEXT_KEY);
}

/** chat.say as the platform gives it (SDK 0.8.0): `{ ok: true, delivered } | { ok: false, code, message }`; never throws. */
type ChatSay = (text: string) => Promise<unknown>;

/**
 * One trip-offer run (3.3.0, live 35871: a wake in the long routine chat kept answering NOTHING_NEW, so no offer went out). Every
 * offer due (checked again first: travel a trip now covers, or cancelled, is withdrawn) is posted by the app itself, its exact
 * line, plain, in its own chat (the family group) with chat.say: no agent woken. Butler reads the line there and takes the
 * family's answer through trip_offers and trip_offer_answer. An offer is asked only once chat.say took its line; a refused line
 * (its limits, not plain) stays due, logged. Answers "rate_limited" when the hour's limit left lines waiting.
 */
export async function tripOfferRoutine(ctx: Pick<RoutineCtx, "kit"> & { platform?: unknown }, now: Date = new Date()): Promise<"rate_limited" | void> {
  if (await prepInCore(ctx.platform)) return;
  const kit = ctx.kit;
  const store = storeOf(ctx.platform);
  let snap: TravelSnap | undefined;
  if (store) {
    const s = await storeTravel(calOf(ctx, now), store);
    if (!s) { console.warn("[family-calendar] trip-offer: Flock's event store did not answer; the offers stay due"); return; }
    snap = s;
  }
  const due = tripOffersDue({ kit, now: () => now }, snap);
  if (!due.length) return;
  const say = (ctx.platform as { chat?: { say?: ChatSay } } | undefined)?.chat?.say;
  if (typeof say !== "function") { console.warn(`[family-calendar] trip-offer: this Flock gives the app no chat.say; ${due.length} offer(s) stay due`); return; }
  for (const o of due) {
    let r: any;
    try { r = await say.call((ctx.platform as any).chat, o.title_line); } catch (e) { r = { ok: false, code: "error", message: (e as Error).message }; }
    if (r?.ok === true) { markTripOfferAsked(kit.sqlite, [o.id], now.getTime()); continue; }
    console.warn(`[family-calendar] trip-offer: the line for ${o.id} was not taken (${r?.code ?? "no answer"}); it stays due`);
    // Its limits are the app's for the hour or the day: the rest wait too.
    if (r?.code === "rate_limited") return "rate_limited";
    if (r?.code === "daily_budget") return;
  }
}

export const TRIP_OFFERS_HANDLER = "tripOffers";
const HOUR_MS = 3600_000;

/** A one-off job that posts the offers due at `at` (now: right after plan_done). */
export async function armTripOffers(platform: unknown, at: Date): Promise<void> {
  const jobs = jobsOf(platform);
  if (jobs) await scheduleJob(jobs, TRIP_OFFERS_KEY, { handler: TRIP_OFFERS_HANDLER, at: at.toISOString() });
}

/** The trip offers, and when the hour's limit left lines waiting, one more go an hour on. */
export async function runTripOffers(ctx: Pick<RoutineCtx, "kit"> & { platform?: unknown }, now: Date = new Date()): Promise<void> {
  if ((await tripOfferRoutine(ctx, now)) === "rate_limited") await armTripOffers(ctx.platform, new Date(now.getTime() + HOUR_MS));
}

/** The run's calendar: the kit, the clock and Flock. The app's own id (a person's copy has a suffixed one) is the SDK
 *  platform's: the pointer a TODO is tied to starts with it. */
export function calOf(ctx: Pick<RoutineCtx, "kit"> & { platform?: unknown }, now?: Date): Cal {
  const appId = (ctx.platform as { appId?: string } | undefined)?.appId;
  return { kit: ctx.kit, now: () => now ?? new Date(), platform: () => (ctx.platform as TasksPlatform | undefined) ?? null, ...(appId ? { appId } : {}) };
}

/** A daily run of one of the routines, as Flock hands it over (the kit adds `kit`). */
type DailyRun = RoutineCtx & { platform?: TasksPlatform };
const daily = (id: RoutineId, work: (ctx: DailyRun) => Promise<void>) => async (ctx: DailyRun) => {
  noteRoutineRan(ctx.kit.sqlite, id);
  await work(ctx);
};

/** The daily catch-up runs: anything an event missed. */
export const routines: Record<RoutineId, (ctx: any) => Promise<void>> = {
  "due-reminders": daily("due-reminders", async (ctx) => { await armAllNudgesOrRetry(ctx); await dueReminders(ctx); }),
  "plan-prep": daily("plan-prep", (ctx) => planPrepRoutine(ctx)),
  "trip-offer": daily("trip-offer", (ctx) => runTripOffers(ctx)),
};
