// The app's three routines.
// - `due-reminders` (every 15 minutes): what has come due since its last run (an event's own nudge, `reminder_minutes` before its
//   start, every week for a weekly event; a deadline's notice a week before) is handed to the agent to send. The app decides what
//   is due and what each line says; the agent only delivers it. Nothing due: no wake, so no model call.
// - `plan-prep` (hourly): imported events that are new or have moved are handed to the agent with the manifest's planning prompt;
//   its answer comes back through plan_done (calendar.ts). Nothing to plan: no wake.
// - `trip-offer` (hourly, after plan-prep): travel plan_done typed that no trip covers (calendar.ts markTripOffers) is offered
//   once: the agent sends each offer's line to the family and stores their answer with trip_offer_answer. Nothing due: no wake.
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { realEvents } from "./samples";
import { addDays, deadlineNoticeAt, DEADLINE_NOTICE_DAYS, eventRemindersDue, isoDate, pad, shortDate, starts, weekday } from "../src/pages/dates";
import { kickPhotos } from "./event-photos";
import { eventLine, markTripOfferAsked, planPrep, tripOffersDue, type KitLike, type TasksPlatform } from "./calendar";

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
  const today = to.slice(0, 10), out: Due[] = [];
  for (const e of realEvents(db)) {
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
  const to = local(now), floor = local(new Date(now.getTime() - LOOK_BACK_MIN * 60_000));
  const last = ctx.state.get<{ until?: string }>()?.until;
  const from = typeof last === "string" && last > floor && last <= to ? last : floor;
  const due = dueBetween(ctx.kit.db, from, to);
  if (due.length) {
    const r = await ctx.wakeAgent(DUE_PROMPT, { reminders: due.map(({ who, text }) => ({ who, text })) });
    if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  }
  ctx.state.set({ until: to });
}

/** One plan-prep run (calendar.ts planPrep), with the run's Flock and wake. */
export async function planPrepRoutine(ctx: Omit<RoutineCtx, "state"> & { state?: RoutineCtx["state"] }, now?: Date): Promise<void> {
  // The app's own id (a person's copy has a suffixed one) is the SDK platform's: the pointer a TODO is tied to starts with it.
  const appId = (ctx.platform as { appId?: string } | undefined)?.appId;
  const r = await planPrep({ kit: ctx.kit as KitLike, now: () => now ?? new Date(), platform: () => ctx.platform ?? null, ...(appId ? { appId } : {}) }, (m, d) => ctx.wakeAgent(m, d));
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
  const kit = ctx.kit as KitLike;
  const due = tripOffersDue({ kit, now: () => now });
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

export const routines: Record<string, (ctx: any) => Promise<void>> = {
  "due-reminders": (ctx) => dueReminders(ctx),
  // Each hour also finds photos still missing (an event typed on the page, a lookup Wikipedia did not answer), in the background.
  "plan-prep": (ctx) => { void kickPhotos(); return planPrepRoutine(ctx); },
  "trip-offer": (ctx) => tripOfferRoutine(ctx),
};
