// The app's own jobs with Flock (platform.jobs): the app keeps no timer of its own. Flock wakes it for them.
// - `storeChanged` hears Flock's events.saved (any source saving an event: the Butler's event_put, mail, a trip, the app's
//   own form). It reads the saved events, so the routines' start rule sees the first one (app-kit checks `starts` on the
//   change it is told of) and open pages read the events again. Then, for each routine the owner has on, it re-arms the saved
//   events' nudges, plans the ones that came in, and hands over any trip offer waiting.
// - `nudge` (one-off `nudge:<event id>` at the event's nudge time): sends what has come due, then arms the event's next one.
//   A failed send goes again (`nudge-retry`); a failed daily arming too (`nudgeArm`, `nudge-arm-retry`).
// - `planPrepNext` (one-off `plan-prep-next`): plans what is still waiting, once the open plan is answered or overdue.
// - `tripOffers` (one-off `trip-offers`, right after plan_done): hands the trip offers due to the agent.
// A routine switched off (initialize, or a wake Flock refuses as off) takes its jobs with it (flock-jobs.ts).
// Every handler is safe to run twice: a reminder goes once (fc_meta reminders_until), an offer is asked once, a planned event
// is not offered again.
import type { Database } from "bun:sqlite";
import { addDays, isoDate } from "../src/pages/dates";
import { STORE_EVENTS_CHANGE } from "./db/constants";
import type { KitLike, TasksPlatform } from "./calendar";
import {
  armAllNudgesOrRetry, armNudgesFor, armTripOffers, dueReminders, NUDGE_ARM_HANDLER, NUDGE_HANDLER, PLAN_NEXT_HANDLER, planNextAfterDone,
  planPrepRoutine, tripOfferRoutine, TRIP_OFFERS_HANDLER,
} from "./routines";
import { cancelRoutineJobs, jobsOf, NUDGE_RETRY_KEY, nudgeEventOf, routineWake, scheduleJob, type JobsApi } from "./flock-jobs";
import { listRows, noteStoreEvents, storeOf, toRow, type StoreApi, type StoreRow } from "./store";
import { noteEnabledRoutines, routineOn } from "./switches";

/** A job run's context as the kit hands it over, and the item it is for (the SDK's JobWakeItem, as far as the app reads it). */
export type JobCtx = { kit: KitLike; platform?: TasksPlatform };
export type JobItem =
  | { kind: "job"; key: string; dueAt?: string; payload?: unknown }
  | { kind: "event"; payloads: Array<Record<string, unknown>>; overflow: boolean };

export const STORE_CHANGED_HANDLER = "storeChanged";
const NUDGE_RETRY_MS = 15 * 60_000;
/** A failed send is tried again this many times, 15 minutes apart, while its reminders are still within the look-back. */
const NUDGE_RETRIES = 3;

/** Subscribes the app to events.saved. Registering again replaces it, so every `initialize` does it. */
export async function registerJobs(platform: unknown): Promise<void> {
  const r = await jobsOf(platform)?.on("events.saved", STORE_CHANGED_HANDLER);
  if (r && !r.ok) console.warn(`[family-calendar] could not hear Flock's saved events: ${r.reason ?? "no answer"}`);
}

/** `initialize` (every boot when paired, when an account is added, and whenever the owner toggles or edits a routine): what is
 *  on (a routine turned off takes its jobs with it), the subscription, and the day's nudges (so an update or a long stop never
 *  waits for the next daily run). */
export async function initialize(kit: KitLike, ctx: { enabledRoutines?: string[]; platform: unknown }, now: Date = new Date()): Promise<void> {
  for (const id of noteEnabledRoutines(kit.sqlite, ctx.enabledRoutines)) await cancelRoutineJobs(ctx.platform, id);
  await registerJobs(ctx.platform);
  if (routineOn(kit.sqlite, "due-reminders")) await armAllNudgesOrRetry({ kit, platform: ctx.platform as TasksPlatform }, now);
}

/** The ids events.saved names; null when Flock kept no ids (overflow: read in full). */
function savedIds(item: Extract<JobItem, { kind: "event" }>): string[] | null {
  if (item.overflow) return null;
  return [...new Set(item.payloads.flatMap((p) => (Array.isArray(p.ids) ? p.ids.filter((x): x is string => typeof x === "string") : [])))];
}

/** Each saved event as it is now (null: gone), noted live or not for the start rule. An event Flock did not answer is left out. */
async function readSaved(store: StoreApi, sqlite: Database, ids: string[]): Promise<Map<string, StoreRow | null>> {
  const out = new Map<string, StoreRow | null>();
  await Promise.all(ids.map(async (id) => {
    const r = await store.get(id);
    if (r.ok) out.set(id, toRow(r.data));
    else if (r.code === "not_found") out.set(id, null);
    else console.warn(`[family-calendar] could not read saved event ${id}: ${r.message}`);
  }));
  noteStoreEvents(sqlite, [...out].map(([id, row]) => ({ id, status: row?.status ?? "cancelled" })));
  return out;
}

/** Runs one piece of the work, so one that fails (logged) never stops the others. */
async function attempt(what: string, work: () => Promise<unknown>): Promise<void> {
  try { await work(); } catch (e) { console.warn(`[family-calendar] ${what}: ${(e as Error)?.message ?? e}`); }
}

export async function storeChanged(ctx: JobCtx, item: JobItem, now: Date = new Date()): Promise<void> {
  const store = storeOf(ctx.platform), jobs = jobsOf(ctx.platform);
  if (item.kind !== "event" || !store) return;
  const { sqlite } = ctx.kit;
  const ids = savedIds(item);
  if (ids && !ids.length) return;
  const saved = ids ? await readSaved(store, sqlite, ids) : null;
  if (!saved) {
    const today = isoDate(now);
    await listRows(store, sqlite, addDays(today, -31), addDays(today, 365), addDays);
  }
  // Pages read the events again; app-kit checks `starts` again (the first event starts the routines).
  ctx.kit.emitChange(STORE_EVENTS_CHANGE, ids?.[0] ?? "all", "update", "flock");
  if (jobs && routineOn(sqlite, "due-reminders"))
    await attempt("arming the nudges", () => (saved ? armNudgesFor(jobs, saved, now) : armAllNudgesOrRetry(ctx, now)));
  if (routineOn(sqlite, "plan-prep"))
    await attempt("plan-prep", () => planPrepRoutine({ ...ctx, wakeAgent: routineWake(ctx, "plan-prep") }, now, ids ? { only: ids } : {}));
  if (routineOn(sqlite, "trip-offer") && hasDueOffers(sqlite)) await attempt("trip-offer", () => tripOfferRoutine({ ...ctx, wakeAgent: routineWake(ctx, "trip-offer") }, now));
}

const hasDueOffers = (sqlite: Database): boolean => !!sqlite.query("SELECT 1 FROM trip_offers WHERE state = 'due' LIMIT 1").get();

const triesOf = (payload: unknown): number => {
  const n = (payload as { tries?: unknown } | undefined)?.tries;
  return typeof n === "number" ? n : 0;
};

export async function nudge(ctx: JobCtx, item: JobItem, now: Date = new Date()): Promise<void> {
  if (item.kind !== "job" || !routineOn(ctx.kit.sqlite, "due-reminders")) return;
  const jobs = jobsOf(ctx.platform);
  const dueAt = item.dueAt ? new Date(item.dueAt) : null;
  try {
    await dueReminders({ ...ctx, wakeAgent: routineWake(ctx, "due-reminders") }, now, dueAt && !Number.isNaN(dueAt.getTime()) ? { since: dueAt } : {});
  } catch (e) {
    // Refused as off: the routine and its jobs are gone, so no retry.
    const tries = triesOf(item.payload) + 1;
    if (jobs && tries <= NUDGE_RETRIES && routineOn(ctx.kit.sqlite, "due-reminders"))
      await scheduleJob(jobs, NUDGE_RETRY_KEY, { handler: NUDGE_HANDLER, at: new Date(now.getTime() + NUDGE_RETRY_MS).toISOString(), payload: { tries } });
    throw e;
  } finally {
    if (routineOn(ctx.kit.sqlite, "due-reminders")) await armNext(ctx, jobs, nudgeEventOf(item.key), now);
  }
}

/** A daily arming that failed, again (`nudge-arm-retry`). */
export async function nudgeArm(ctx: JobCtx, item: JobItem, now: Date = new Date()): Promise<void> {
  if (item.kind !== "job" || !routineOn(ctx.kit.sqlite, "due-reminders")) return;
  await armAllNudgesOrRetry(ctx, now, triesOf(item.payload));
}

/** Plans what is still waiting (`plan-prep-next`). */
export async function planPrepNext(ctx: JobCtx, item: JobItem, now: Date = new Date()): Promise<void> {
  if (item.kind !== "job" || !routineOn(ctx.kit.sqlite, "plan-prep")) return;
  await planPrepRoutine({ ...ctx, wakeAgent: routineWake(ctx, "plan-prep") }, now, { tries: triesOf(item.payload) });
}

/** The event's next nudge (a weekly event's next week, or none). */
async function armNext(ctx: JobCtx, jobs: JobsApi | null, eventId: string | null, now: Date): Promise<void> {
  const store = storeOf(ctx.platform);
  if (!jobs || !store || !eventId) return;
  await armNudgesFor(jobs, await readSaved(store, ctx.kit.sqlite, [eventId]), now);
}

export async function tripOffers(ctx: JobCtx, item: JobItem, now: Date = new Date()): Promise<void> {
  if (item.kind !== "job" || !routineOn(ctx.kit.sqlite, "trip-offer")) return;
  await tripOfferRoutine({ ...ctx, wakeAgent: routineWake(ctx, "trip-offer") }, now);
}

/** After plan_done: the offers it marked go out now, and what is still waiting to be planned is planned next. */
export async function afterPlanDone(ctx: JobCtx, now: Date = new Date()): Promise<void> {
  if (routineOn(ctx.kit.sqlite, "trip-offer") && hasDueOffers(ctx.kit.sqlite)) await attempt("trip-offer", () => armTripOffers(ctx.platform, now));
  await attempt("plan-prep", () => planNextAfterDone(ctx, now));
}

/** The handlers mountKit's `jobs` takes, by the names the app registers with Flock. */
export const jobs: Record<string, (ctx: any, item: any) => Promise<void>> = {
  [STORE_CHANGED_HANDLER]: (ctx, item) => storeChanged(ctx, item),
  [NUDGE_HANDLER]: (ctx, item) => nudge(ctx, item),
  [NUDGE_ARM_HANDLER]: (ctx, item) => nudgeArm(ctx, item),
  [PLAN_NEXT_HANDLER]: (ctx, item) => planPrepNext(ctx, item),
  [TRIP_OFFERS_HANDLER]: (ctx, item) => tripOffers(ctx, item),
};
