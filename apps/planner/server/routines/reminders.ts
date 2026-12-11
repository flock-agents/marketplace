// The two daily reminders: at 15:00 about tonight's dinner, at 19:00 about tomorrow's meals (reminder.ts builds each). The
// routine only decides whether the agent is woken: it builds the reminder as a dry run (nothing kept) and wakes the agent when
// there is something to say, or, in the evening, when a shopping app is connected (the day's read of its order history). The
// agent then builds the same reminder for real with get_reminder and sends it. Each run also records the time of day it
// really runs at, for the how-to-use intro to name.
import { eq } from "drizzle-orm";
import { house } from "../db/schema";
import { addDays, householdClock, todayStr } from "../dates";
import { hasModel } from "../model";
import { FIRST_PLAN_LEAD_HOURS } from "../core/setup";
import { getHouse, houseView, isObject, namedApps, readUntil, shoppingApps } from "../family";
import { familyKnown } from "../gate";
import { householdOf } from "../platform";
import { SEND_TO_LINE, sendTo } from "../core/sendTo";
import { buildReminder, type Which } from "../reminder";
import { groceryNudge, spouseAskDue } from "../core/grocery";
import { hasPlan } from "./starts";
import { routineEnv, say, wake, type RoutineCtx } from "./ctx";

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
export function recordTime(ctx: RoutineCtx, column: "afternoon_time" | "evening_time" | "plan_time", time: string | null): void {
  try {
    const home = getHouse(ctx.kit.db);
    if ((home[column] ?? null) === time) return;
    ctx.kit.db.update(house).set({ [column]: time, updated_at: new Date().toISOString() }).where(eq(house.id, home.id)).run();
    ctx.kit.emitChange("house", home.id, "update", "app");
  } catch (e) { console.warn(`[planner] ${column} was not recorded`, e); }
}

/** What the agent does when a reminder wakes it, as the app's operations in the order they are called. The reminder's own
 *  lines are copied to the apps' carts before it is sent, so the delivery gap it quotes is the app's cart as it now is. */
export const REMINDER_PROMPT = (which: Which): string => [
  `The ${which === "afternoon" ? "15:00 reminder about tonight's dinner" : "19:00 reminder about tomorrow's meals"} is due. The data below has \`which\`, \`date\` (the reminder's day), \`connected\` (the shopping apps the family signed in to), \`since\` (how far you read each app's order history) and \`send_to\`.`,
  "1. Order history first, so nothing bought already is asked about: for each app in `connected` whose connector can read past orders, read the orders placed since `since[app]` (the last 3 months for an app not in `since`) and give them to import_order_history oldest first, delivered or paid orders only, about 8 orders a call, one app a call. Holding more than one account of an app: read each, pass its `account` (its account id, else its label, always the same), and read from `since[\"app:account\"]`, else 3 months back. Skip an app whose connector cannot read orders. Nothing new: go on.",
  `2. get_reminder { which: "${which}", date } with the \`date\` from the data. If it answers \`read_orders_first\`, do step 1 for those apps now, then call it again. If it answers \`empty\`: true, stop and send nothing.`,
  "3. For each cart in `carts` with sync: true, put the same lines in that app's cart with its connector, then sync_cart what the app's cart now holds (its delivery gap included).",
  `4. Call get_reminder { which: "${which}", date } again with the same date: the same reminder, nothing is asked or added twice, and its delivery_gap is now the app's cart as it is. Send each of that answer's \`messages\` as its own message, in order, word for word, nothing added (in your one reply, a line with only --- between them: Flock sends each part as its own message), in every chat (WhatsApp, the family group, the app chat); never send a block. ${SEND_TO_LINE}`,
  "5. For each cart in `ordered` (Order without asking is on; a retry lists the same ones): send its `message` word for word, check out on its app as the guide says, then record_order { order_id, placed: true, app_order_ref }.",
  "6. The family's replies: to the shopping message's numbered items (\"1 3 2 5 4\", \"ketchup low, rest fine for a week\", or a voice note's words), the answers come in the items' order (\"1 3 2 5 4\": item 1 is option 1, item 2 is option 3, and so on), so match each to its item in `asks` by `n` and save them all in ONE answer_running_low call: option 1 is answer \"low\"; 2 is \"in_stock\" with days 3; 3 is days 7; 4 is days 14; 5 is \"in_stock\" without days. \"add dal\" is set_cart_line; a yes to a cart is order_cart { app }. To the plan message: a change (\"change Tuesday dinner\"), the answer to \"Yesterday's plan had <dish>...\" or to \"Tomorrow's new dish...: OK to make it, or swap?\", and anything else they say about the meals, goes to tell { lines } in their words; \"go ahead\" or no reply, no call. A new time for this reminder (\"send it at 8\") is set_reminder_time { time } in 24-hour HH:MM. When it answers ok: false, say you could not change it. A yes to \"Want me to connect your grocery app?\" is connected here in this chat with the app's connector (the apps they named, else ask which), then set_shopping_apps { main, fallback, connected, signed_in } as usual; a no or later is final, say nothing more. Pass any reply to it to tell { lines } too. Never ask anything else about what was cooked.",
].join("\n");

/** One reminder's run: record its time; for a family the app knows, wake the agent when the reminder has something to say
 *  (a dry run: nothing is kept), or in the evening when an app is connected. The wake carries the reminder's `date`, so the
 *  agent's get_reminder builds this same reminder whenever it runs (a wake held past midnight included). */
export async function reminder(ctx: RoutineCtx, which: Which, now: Date = new Date()): Promise<void> {
  recordTime(ctx, which === "afternoon" ? "afternoon_time" : "evening_time", dailyTime(ctx.routine?.trigger));
  if (!familyKnown(ctx.kit.sqlite)) return;
  // The rolling plan first (owner, 11 Dec): the next 7 days always planned, so tonight's dinner and tomorrow's meals are there.
  if (which === "afternoon") await topUpAhead(ctx, now);
  // No meal plan (owner 9 Dec): the 15:00 reminder is about tonight's dinner, so it says nothing; the 19:00 one runs and, with
  // no meals to lead with, is the shopping message only (silent when nothing is low).
  if (which === "afternoon" && !hasPlan(ctx.kit.db)) return;
  await askSpouse(ctx, now);
  await remind(ctx, which, now);
  if (which === "afternoon") await nudgeGrocery(ctx, now);
}

/** How many days ahead, today included, the plan is kept filled (owner, 11 Dec: "meals planned for next 7 days"). */
export const ROLLING_DAYS = 7;

/** The rolling top-up (cycle.ts topUp), at the start of the 15:00 run: today and the six days after it, each day with no
 *  planned meal planned, today only from the meals at least FIRST_PLAN_LEAD_HOURS away (tonight's dinner, at 15:00). Normally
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

/** The spouse's own-account ask (grocery.ts spouseAskDue, owner 9 Dec): said by the planner itself, word for word, in the
 *  chat it is attached to (platform.chat.say: the Family group for a shared planner), with no model in between. Kept as asked,
 *  stamped then, only when Flock said it; a line not said keeps nothing and is said on the next run. */
async function askSpouse(ctx: RoutineCtx, now: Date): Promise<void> {
  const week = routineEnv.week;
  if (!week) throw new Error("the week's readers are not set up");
  const stored = week.households.load();
  const shop = shoppingApps(ctx.kit.db);
  const to = sendTo(await householdOf(ctx.platform), stored.household);
  // Said only where the spouse has written: the chat its paired agent (this routine's) relays (grocery.ts spouseReached).
  const ask = spouseAskDue(stored, shop.connections, namedApps(ctx.kit.db), to, ctx.agentId ? `agent:${ctx.agentId}` : null);
  if (!ask || !(await say(ctx, ask.text))) return;
  const cur = week.households.load();
  week.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
    offered: { ...cur.setup.grocery?.offered, [ask.person]: now.toISOString() } } } }, "app");
}

/** How the agent sends the grocery question's one nudge. */
export const NUDGE_PROMPT = `The Meal Planner's grocery question had no reply for a day. Send the data's \`message\` word for word as one message, nothing added, only to the people in \`send_to\`. ${SEND_TO_LINE} Their answer goes to tell { lines } as usual.`;

/** The grocery question's one nudge (grocery.ts groceryNudge), a day after it went with no reply: the agent is woken to send
 *  it, and it is kept as sent, so never a second. */
export async function nudgeGrocery(ctx: RoutineCtx, now: Date): Promise<void> {
  const week = routineEnv.week;
  if (!week) return;
  const stored = week.households.load();
  const apps = shoppingApps(ctx.kit.db);
  const message = groceryNudge(stored, { named: namedApps(ctx.kit.db), connected: apps.connected }, now);
  if (!message) return;
  // Kept as sent only when the wake went: a wake that did not go is a failed run, and the nudge is still due next time.
  const r = await ctx.wakeAgent(NUDGE_PROMPT, { message, send_to: sendTo(await householdOf(ctx.platform), stored.household) });
  if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  const cur = week.households.load();
  week.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery, nudgedAt: now.toISOString() } } }, "app");
}

/** Wakes the agent for the reminder when it has something to say. */
async function remind(ctx: RoutineCtx, which: Which, now: Date): Promise<void> {
  const { db } = ctx.kit;
  const today = todayStr(now), date = which === "afternoon" ? today : addDays(today, 1);
  const { connected } = shoppingApps(db);
  const week = routineEnv.week;
  if (!week) throw new Error("the week's readers are not set up");
  const r = buildReminder(db, week, which, now, { dryRun: true, date });
  if (r.empty && !(which === "evening" && connected.length)) return;
  // How far the agent woken read each app: its own reading only, so orders another person's agent gave from that person's
  // account never make this one skip its own. A run that does not say which agent it wakes gets the earliest reading of each
  // app: orders read twice are recorded once, orders skipped are lost. An account read with import_order_history's `account`
  // is its own entry, since["<app>:<account>"]; an account with none yet reads 3 months back.
  const synced = houseView(getHouse(db)).history_synced;
  const mine = (app: string) => (ctx.agentId ? readUntil(synced, app, `agent:${ctx.agentId}`, true) : Object.values(synced[app]).sort()[0] ?? null);
  const since = Object.fromEntries(Object.keys(synced).map((app) => [app, mine(app)]).filter((e): e is [string, string] => !!e[1]));
  await wake(ctx, REMINDER_PROMPT(which),
    { which, date, connected, since, send_to: sendTo(await householdOf(ctx.platform), week.households.load().household) });
}

export const afternoonReminder = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "afternoon", now);
export const eveningReminder = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "evening", now);
