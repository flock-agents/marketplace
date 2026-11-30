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

export const DUE_PROMPT = "These Family Calendar reminders are due now. Tell each person the reminders that are theirs: `who` names the family member, and an empty `who` is for everyone in the family. Send each `text` as it is, one short message per person, and nothing else. Do not ask anything and do not wait for a reply.";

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

export const TRIP_OFFER_PROMPT = "Family Calendar found travel on the family's calendar that no trip dashboard covers. For each offer in `offers`, send its `line` to the family chat exactly as it is, as plain text, followed by the two answers Yes / Not now (on WhatsApp too: plain text only, no link, no card). Send the line of every offer in this wake, even when an older line in this chat looks the same: each wake brings offers the family has not been asked about. This run always has an offer to send: never reply NOTHING_NEW. Ask nothing else. Your final reply is only those lines and their answers: never a word about this run (what you sent, how many, that nothing else was due). Never ask about an offer again on your own: Family Calendar wakes you with each offer to send. When the family answers, call trip_offer_answer { offer_id, answer: \"yes\" }, or answer: \"no\" for Not now or anything that is not a yes. On yes, follow the trip steps in your SOUL: read the offer's events with trip_offer_events { offer_id } and build the trip dashboard from them.";

/** One trip-offer run: every offer due (checked again first: travel a trip now covers, or cancelled, is withdrawn) goes in one
 *  wake, and is asked once the wake went. A wake that failed leaves them due
 *  for the next run; an asked offer is never woken again, answered or not. */
export async function tripOfferRoutine(ctx: Pick<RoutineCtx, "kit" | "wakeAgent">, now: Date = new Date()): Promise<void> {
  const kit = ctx.kit as KitLike;
  const due = tripOffersDue({ kit, now: () => now });
  if (!due.length) return;
  const r = await ctx.wakeAgent(TRIP_OFFER_PROMPT, { offers: due.map((o) => ({ offer_id: o.id, line: o.title_line })) });
  if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  markTripOfferAsked(kit.sqlite, due.map((o) => o.id), now.getTime());
}

export const routines: Record<string, (ctx: any) => Promise<void>> = {
  "due-reminders": (ctx) => dueReminders(ctx),
  "plan-prep": (ctx) => planPrepRoutine(ctx),
  "trip-offer": (ctx) => tripOfferRoutine(ctx),
};
