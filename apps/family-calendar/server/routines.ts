// The app's three routines.
// - `due-reminders` (every 15 minutes): what has come due since its last run (an event's own nudge, `reminder_minutes` before its
//   start, every week for a weekly event; a deadline's notice a week before) is handed to the agent to send. The app decides what
//   is due and what each line says; the agent only delivers it. Nothing due: no wake, so no model call.
// - `plan-prep` (hourly): imported events that are new or have moved are handed to the agent with the manifest's planning prompt;
//   its answer comes back through plan_done (calendar.ts). Nothing to plan: no wake.
// - `trip-offer` (hourly, after plan-prep): travel plan_done typed that no trip covers (calendar.ts markTripOffers) is offered
//   once: the agent sends each offer's line to the family and stores their answer with trip_offer_answer. Nothing due: no wake.
//
// Family Calendar 4.0: once Flock preps this group itself (contract E, platform.events.prepInCore), all three return at once,
// so nothing is prepared twice. Until then they run as before, over the store's events when Flock has the store.
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { realEvents } from "./samples";
import { addDays, deadlineNoticeAt, DEADLINE_NOTICE_DAYS, eventRemindersDue, isoDate, pad, shortDate, starts, weekday } from "../src/pages/dates";
import { eventLine, markTripOfferAsked, planPrep, tripOffersDue, type Cal, type KitLike, type TasksPlatform, type TravelSnap } from "./calendar";
import type { EventRow } from "./samples";
import { listRows, prepInCore, storeOf } from "./store";
import { ensureMigrated } from "./store-migrate";
import { storePlanPrep, storeTravel } from "./store-prep";

/** What the routine uses of its run: the SDK's RoutineContext (the wake, its own small state, Flock) and the kit's database. */
export type RoutineCtx = {
  kit: KitLike | { db: BunSQLiteDatabase<any> };
  state: { get<T = unknown>(): T | null; set(value: unknown): void };
  platform?: TasksPlatform;
  wakeAgent(message: string, data?: unknown): Promise<{ ok: boolean; reason?: string }>;
};
export type Due = { who: string | null; text: string; at: string };

/** A run looks back no further than this: a first run, or one after the app was stopped for a day, does not send a backlog. */
export const LOOK_BACK_MIN = 60;

export const DUE_PROMPT = "These Family Calendar reminders are due now. Tell each person the reminders that are theirs: `who` names the family member (several names, comma-separated, for one event they share: still one message), and an empty `who` is for everyone in the family. Send each `text` as it is, one short message per person, and nothing else. Do not ask anything and do not wait for a reply.";

const local = (d: Date): string => `${isoDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** Everything due after `from` and up to `to` (local moments), soonest first. A cancelled event says nothing. */
export function dueBetween(db: BunSQLiteDatabase<any>, from: string, to: string): Due[] {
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

/** One run: from where the last one stopped (kept in the routine's own state) to now. The state moves on only once the wake
 *  went, so a wake that failed is tried again on the next run, and a failed run shows in the routine's history. */
export async function dueReminders(ctx: RoutineCtx, now: Date = new Date()): Promise<void> {
  if (await prepInCore(ctx.platform)) return;
  const to = local(now), floor = local(new Date(now.getTime() - LOOK_BACK_MIN * 60_000));
  const last = ctx.state.get<{ until?: string }>()?.until;
  const from = typeof last === "string" && last > floor && last <= to ? last : floor;
  const store = storeOf(ctx.platform);
  let due: Due[];
  if (store) {
    const kit = ctx.kit as KitLike;
    await ensureMigrated(calOf(ctx, now));
    // A deadline is told a week ahead: the store is read through then.
    const r = await listRows(store, kit.sqlite, from.slice(0, 10), addDays(to.slice(0, 10), DEADLINE_NOTICE_DAYS), addDays);
    if (!r.ok) throw new Error(`Flock's event store did not answer: ${r.message}`);
    due = dueOf(r.data, from, to);
  } else due = dueBetween(ctx.kit.db, from, to);
  if (due.length) {
    const r = await ctx.wakeAgent(DUE_PROMPT, { reminders: due.map(({ who, text }) => ({ who, text })) });
    if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  }
  ctx.state.set({ until: to });
}

/** One plan-prep run (calendar.ts planPrep), with the run's Flock and wake. */
export async function planPrepRoutine(ctx: Omit<RoutineCtx, "state"> & { state?: RoutineCtx["state"] }, now?: Date): Promise<void> {
  if (await prepInCore(ctx.platform)) return;
  const cal = calOf(ctx, now);
  const store = storeOf(ctx.platform);
  if (store) await ensureMigrated(cal);
  const r = store ? await storePlanPrep(cal, store, (m, d) => ctx.wakeAgent(m, d)) : await planPrep(cal, (m, d) => ctx.wakeAgent(m, d));
  if (r.woke) console.log(`[family-calendar] plan-prep: woke the agent with plan ${r.planId}`);
}

/** chat.say as the platform gives it (SDK 0.8.0): `{ ok: true, delivered } | { ok: false, code, message }`; never throws. */
type ChatSay = (text: string) => Promise<unknown>;

/**
 * One trip-offer run (3.3.0, live 35871: a wake in the long routine chat kept answering NOTHING_NEW, so no offer went out). Every
 * offer due (checked again first: travel a trip now covers, or cancelled, is withdrawn) is posted by the app itself, its exact
 * line, plain, in its own chat (the family group) with chat.say: no agent woken. Butler reads the line there and takes the
 * family's answer through trip_offers and trip_offer_answer. An offer is asked only once chat.say took its line; a refused line
 * (its limits, not plain, an older Flock) stays due for the next run, logged.
 */
export async function tripOfferRoutine(ctx: Pick<RoutineCtx, "kit"> & { platform?: unknown }, now: Date = new Date()): Promise<void> {
  if (await prepInCore(ctx.platform)) return;
  const kit = ctx.kit as KitLike;
  const store = storeOf(ctx.platform);
  let snap: TravelSnap | undefined;
  if (store) {
    const s = await storeTravel(calOf(ctx as RoutineCtx, now), store);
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
    // Its limits are the app's for the hour or the day: the rest wait for the next run too.
    if (r?.code === "rate_limited" || r?.code === "daily_budget") return;
  }
}

/** The run's calendar: the kit, the clock and Flock. The app's own id (a person's copy has a suffixed one) is the SDK
 *  platform's: the pointer a TODO is tied to starts with it. */
function calOf(ctx: Pick<RoutineCtx, "kit"> & { platform?: unknown }, now?: Date): Cal {
  const appId = (ctx.platform as { appId?: string } | undefined)?.appId;
  return { kit: ctx.kit as KitLike, now: () => now ?? new Date(), platform: () => (ctx.platform as TasksPlatform | undefined) ?? null, ...(appId ? { appId } : {}) };
}

export const routines: Record<string, (ctx: any) => Promise<void>> = {
  "due-reminders": (ctx) => dueReminders(ctx),
  "plan-prep": (ctx) => planPrepRoutine(ctx),
  "trip-offer": (ctx) => tripOfferRoutine(ctx),
};
