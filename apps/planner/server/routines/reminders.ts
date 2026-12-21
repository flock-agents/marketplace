// The two daily messages (owner, 18 Dec): in the morning (9 am) tomorrow's meals and cart, in the evening (7 pm, within 17:00
// to 22:00) tonight's prep, only on a day with prep to do; reminder.ts builds what each is about, as facts. The routine only
// decides whether the agent is woken: it builds them as a dry run (nothing kept) and wakes the agent when there is something to
// know, or, in the morning, when a shopping app is connected (the day's read of its order history). The agent then builds them
// for real with get_reminder and decides whether, what and how to tell the family. Each run also records the time of day it
// really runs at: the question of its time names it, and the two are one message while their times are the same.
import { eq } from "drizzle-orm";
import { house } from "../db/schema";
import { addDays, householdClock, todayStr } from "../dates";
import { hasModel } from "../model";
import { FIRST_PLAN_LEAD_HOURS } from "../core/setup";
import { getHouse, houseAppNames, houseView, isObject, namedApps, readUntil, shoppingApps } from "../family";
import { familyKnown } from "../gate";
import { householdOf } from "../platform";
import { sendTo } from "../core/sendTo";
import { buildReminder, changeRoutineTime, type Which } from "../reminder";
import { weekLink } from "../messages";
import { spouseAskDue } from "../core/grocery";
import { hasPlan } from "./starts";
import type { OpenQuestion } from "../dailyFacts";
import { routineEnv, wake, type RoutineCtx } from "./ctx";

/** The time of day a routine runs at, as "HH:MM", read from its trigger as Flock sends it (`{ type: "schedule", cron }`, or
 *  the cron itself). `daily`: "0 15 * * *" is 15:00. `weekly`: one day of the week, "0 11 * * 0" is 11:00. Null for anything
 *  that is not one time a day (or a week): every 15 minutes, weekdays only, two times a day. */
export function scheduleTime(trigger: unknown, kind: "daily" | "weekly"): string | null {
  const cron = typeof trigger === "string" ? trigger : isObject(trigger) && trigger.type === "schedule" && typeof trigger.cron === "string" ? trigger.cron : null;
  const day = kind === "daily" ? "\\*" : "[0-7]";
  const m = cron ? new RegExp(`^(\\d{1,2}) +(\\d{1,2}) +\\* +\\* +${day}$`).exec(cron.trim()) : null;
  if (!m || Number(m[1]) > 59 || Number(m[2]) > 23) return null;
  return `${m[2].padStart(2, "0")}:${m[1].padStart(2, "0")}`;
}
export const dailyTime = (trigger: unknown): string | null => scheduleTime(trigger, "daily");

/** Write the time a routine runs at on the house, on every run, family or not. A routine with no one time has none: a time
 *  written earlier is cleared, so the intro never names a time that no longer holds. Nothing is written before the app's
 *  tables are there. */
export function recordTime(ctx: RoutineCtx, column: "morning_time" | "prep_time" | "plan_time", time: string | null): void {
  try {
    const home = getHouse(ctx.kit.db);
    if ((home[column] ?? null) === time) return;
    ctx.kit.db.update(house).set({ [column]: time, updated_at: new Date().toISOString() }).where(eq(house.id, home.id)).run();
    ctx.kit.emitChange("house", home.id, "update", "app");
  } catch (e) { console.warn(`[planner] ${column} was not recorded`, e); }
}

/** What the agent does when a daily message wakes it, as the app's operations in the order they are called. The carts are copied to
 *  their apps before it writes to anyone, so the delivery gap it reads is the app's cart as it now is. */
export const REMINDER_PROMPT = (which: Which): string => [
  `${which === "morning" ? "The morning message about tomorrow's meals and tomorrow's cart" : "The evening message about tonight's prep"} is due. The data below has \`which\`, \`date\` (the day of the meals it is about), \`connected\` (the shopping apps the family signed in to), \`since\` (how far you read each app's order history) and, at times, \`open_question\` (what the Meal Planner would like to know: \`find_out\`, \`why\`, and \`then\`, what to do with the answer).`,
  "1. Never read the shops' orders yourself: the planner reads them in the background, and holds back what it cannot know yet.",
  `2. get_reminder { which: "${which}", date } with the \`date\` from the data. If it answers \`empty\`: true and there is no \`open_question\`, stop: there is nothing new for them.`,
  "3. For each cart in `carts` with sync: true (only a Zepto or Instamart cart with changes not copied yet), put the same lines in that app's cart with its connector, then sync_cart what the app's cart now holds (its delivery gap included). Copy no other cart now: a Blinkit, BigBasket or Amazon cart is built on the shop only after the family says order.",
  `4. Call get_reminder { which: "${which}", date } again with the same date: nothing is added twice, and \`free_delivery_short\` now comes from the app's cart. Its \`facts\` are what this is about; decide whether, what and how to tell the family, as its \`facts_say\` says.`,
  "5. For each order in `facts.ordered` (Order without asking is on; a retry lists the same ones): check out on its app as the guide says, then record_order { order_id, placed: true, app_order_ref }.",
  "6. The family's replies. About the cart: \"remove the curd\" (or \"we still have curd\") is set_cart_line { item, qty: 0 }; \"add dal\" is set_cart_line { item, qty }; \"order\" or \"yes\" to the cart is order_cart { app } for every app in `facts.cart`, called FIRST, before anything else you say or ask (the payment question included), then check out as the guide says and record_order. About the meals, a dish or the prep (\"change Tuesday dinner\", \"we buy it ready\"): tell { lines } with what you wrote first, as your own line ({ who: \"Butler\" }), then their words; \"go ahead\" or no reply, no call. A new time is set_reminder_time { time } in 24-hour HH:MM, with which: \"prep\" only when they ask to move the prep reminder (\"send the prep at 9 pm\"); a time with no message named moves the morning message. An answer to an open question: do its `then`. Never ask what was cooked or how a dish went.",
].join("\n");

/** One daily message's run: record its time; for a family the app knows, wake the agent when the message has something to say
 *  (a dry run: nothing is kept), or in the morning when an app is connected. The morning run first keeps the plan a week ahead
 *  (topUpAhead). The prep run first takes the time the upgrade asked for (movePrep); it says nothing before the first plan. The
 *  wake carries the message's `date`, so the agent's get_reminder builds this same message whenever it runs (a wake held past
 *  midnight included). */
export async function reminder(ctx: RoutineCtx, which: Which, now: Date = new Date()): Promise<void> {
  const time = dailyTime(ctx.routine?.trigger);
  if (which === "prep" && (await movePrep(ctx, time))) return;
  recordTime(ctx, which === "morning" ? "morning_time" : "prep_time", time);
  if (!familyKnown(ctx.kit.sqlite)) return;
  if (which === "prep") {
    if (!hasPlan(ctx.kit.db)) return;
    await remind(ctx, which, now);
    return;
  }
  // The rolling plan first (owner, 11 Dec): the next 7 days always planned, so tomorrow's meals are there.
  await topUpAhead(ctx, now);
  await remind(ctx, which, now, await spouseQuestion(ctx));
}

/** The prep message's time the upgrade asked for (house.prep_time_wanted: a home that had moved its evening reminder into the
 *  evening keeps both messages at that time, upgrades.ts twoDailyMessages), set on Flock by the prep routine's own run, the
 *  first time its row surely exists. Moved: true, and this run says nothing: the prep goes at the new time (today when it is
 *  later; when it is earlier the morning message at that time said it). A time Flock would not set is let go: the prep stays
 *  where it runs, and the two are two messages. */
async function movePrep(ctx: RoutineCtx, time: string | null): Promise<boolean> {
  try {
    const { db } = ctx.kit;
    const h = getHouse(db), want = h.prep_time_wanted;
    if (!want) return false;
    const moved = want !== time && (await changeRoutineTime(ctx.platform, "prep", want));
    if (!moved && want !== time) console.warn(`[planner] the prep message was not moved to ${want}; it stays at ${time ?? "its time"}`);
    db.update(house).set({ prep_time_wanted: null, ...(moved ? { prep_time: want } : {}), updated_at: new Date().toISOString() }).where(eq(house.id, h.id)).run();
    ctx.kit.emitChange("house", h.id, "update", "app");
    return moved;
  } catch (e) { console.warn("[planner] the prep message's time was not checked", e); return false; }
}

/** How many days ahead, today included, the plan is kept filled (owner, 11 Dec: "meals planned for next 7 days"). */
export const ROLLING_DAYS = 7;

/** The rolling top-up (cycle.ts topUp), at the start of the morning run: today and the six days after it, each day with no
 *  planned meal planned, today only from the meals at least FIRST_PLAN_LEAD_HOURS away. Normally
 *  that is the one new day at the end; a gap (a first week that ran out) fills itself on the first run. Days with meals are
 *  never touched; with none missing there is no model call. Never throws: a failure is logged and the reminder goes on with
 *  what is planned. */
export async function topUpAhead(ctx: RoutineCtx, now: Date): Promise<void> {
  try {
    if (!hasPlan(ctx.kit.db)) return;
    const cycle = routineEnv.cycle;
    if (!cycle?.topUp) return;
    if (!hasModel(ctx.platform)) { console.warn("[planner] top-up: no model call on this Flock, nothing planned"); return; }
    const clock = householdClock(now);
    const fromMinute = clock.getHours() * 60 + clock.getMinutes() + FIRST_PLAN_LEAD_HOURS * 60;
    const r = await cycle.topUp(todayStr(clock), ROLLING_DAYS, { fromMinute });
    if (!r.ok) console.warn(`[planner] top-up failed (${r.code}); the reminder goes on with what is planned`);
  } catch (e) { console.warn("[planner] top-up failed; the reminder goes on with what is planned", e); }
}

type SpouseQuestion = { person: string; question: OpenQuestion };
/** The question about the spouse's own account (grocery.ts spouseAskDue, owner 9 Dec), only where the spouse has written: the chat
 *  this routine's agent relays (grocery.ts spouseReached). Null when not due. */
async function spouseQuestion(ctx: RoutineCtx): Promise<SpouseQuestion | null> {
  const week = routineEnv.week;
  if (!week) throw new Error("the week's readers are not set up");
  const stored = week.households.load();
  const to = sendTo(await householdOf(ctx.platform), stored.household);
  return spouseAskDue(stored, shoppingApps(ctx.kit.db).connections, namedApps(ctx.kit.db), to, ctx.agentId ? `agent:${ctx.agentId}` : null, houseAppNames(ctx.kit.db));
}

/** Wakes the agent for the message when it is about something, or with the spouse's question (`ask`), kept as asked once the wake
 *  went: a wake that failed keeps nothing and the next run has it again. */
async function remind(ctx: RoutineCtx, which: Which, now: Date, ask: SpouseQuestion | null = null): Promise<void> {
  const { db } = ctx.kit;
  const date = addDays(todayStr(now), 1);
  const { connected } = shoppingApps(db);
  const week = routineEnv.week;
  if (!week) throw new Error("the week's readers are not set up");
  const r = buildReminder(db, week, which, now, { dryRun: true, date, link: (w) => weekLink(routineEnv.basePath, w) });
  if (r.empty && !ask && !(which === "morning" && connected.length)) return;
  // How far the agent woken read each app: its own reading only, so orders another person's agent gave from that person's
  // account never make this one skip its own. A run that does not say which agent it wakes gets the earliest reading of each
  // app: orders read twice are recorded once, orders skipped are lost. An account read with import_order_history's `account`
  // is its own entry, since["<app>:<account>"]; an account with none yet reads 3 months back.
  const synced = houseView(getHouse(db)).history_synced;
  const mine = (app: string) => (ctx.agentId ? readUntil(synced, app, `agent:${ctx.agentId}`, true) : Object.values(synced[app]).sort()[0] ?? null);
  const since = Object.fromEntries(Object.keys(synced).map((app) => [app, mine(app)]).filter((e): e is [string, string] => !!e[1]));
  await wake(ctx, REMINDER_PROMPT(which),
    { which, date, connected, since, ...(ask ? { open_question: ask.question } : {}) });
  if (!ask) return;
  const cur = week.households.load();
  week.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
    offered: { ...cur.setup.grocery?.offered, [ask.person]: now.toISOString() } } } }, "app");
}

export const morningMessage = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "morning", now);
export const prepMessage = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "prep", now);
