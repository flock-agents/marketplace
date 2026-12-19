// The two daily messages (owner, 18 Dec): in the morning (9 am) tomorrow's meals and cart, in the evening (7 pm, within 17:00
// to 22:00) tonight's prep, only on a day with prep to do; reminder.ts builds each. The routine only decides whether the agent
// is woken: it builds the message as a dry run (nothing kept) and wakes the agent when there is something to say, or, in the
// morning, when a shopping app is connected (the day's read of its order history). The agent then builds the same message for
// real with get_reminder and sends it. Each run also records the time of day it really runs at: the time line names it, and
// the two are one message while their times are the same.
import { eq } from "drizzle-orm";
import { house } from "../db/schema";
import { addDays, householdClock, todayStr } from "../dates";
import { hasModel } from "../model";
import { FIRST_PLAN_LEAD_HOURS } from "../core/setup";
import { getHouse, houseAppNames, houseView, isObject, namedApps, readUntil, shoppingApps } from "../family";
import { familyKnown } from "../gate";
import { householdOf } from "../platform";
import { SEND_TO_LINE, sendTo } from "../core/sendTo";
import { buildReminder, changeRoutineTime, type Which } from "../reminder";
import { weekLink } from "../messages";
import { spouseAskDue } from "../core/grocery";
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
export function recordTime(ctx: RoutineCtx, column: "morning_time" | "prep_time" | "plan_time", time: string | null): void {
  try {
    const home = getHouse(ctx.kit.db);
    if ((home[column] ?? null) === time) return;
    ctx.kit.db.update(house).set({ [column]: time, updated_at: new Date().toISOString() }).where(eq(house.id, home.id)).run();
    ctx.kit.emitChange("house", home.id, "update", "app");
  } catch (e) { console.warn(`[planner] ${column} was not recorded`, e); }
}

/** What the agent does when a daily message wakes it, as the app's operations in the order they are called. The morning
 *  message's own lines are copied to the apps' carts before it is sent, so the delivery gap it quotes is the app's cart as it
 *  now is. */
export const REMINDER_PROMPT = (which: Which): string => [
  `${which === "morning" ? "The morning message about tomorrow's meals and tomorrow's cart" : "The evening message about tonight's prep"} is due. The data below has \`which\`, \`date\` (the day of the meals it is about), \`connected\` (the shopping apps the family signed in to), \`since\` (how far you read each app's order history) and \`send_to\`.`,
  "1. Never read the shops' orders yourself: the planner reads them in the background, and the message holds back what it cannot know yet.",
  `2. get_reminder { which: "${which}", date } with the \`date\` from the data. If it answers \`empty\`: true, stop and send nothing.`,
  "3. For each cart in `carts` with sync: true (only a Zepto or Instamart cart with changes not copied yet), put the same lines in that app's cart with its connector, then sync_cart what the app's cart now holds (its delivery gap included). Copy no other cart now: a Blinkit, BigBasket or Amazon cart is built on the shop only after the family says order.",
  `4. Call get_reminder { which: "${which}", date } again with the same date: the same message, nothing is added twice, and its delivery_gap is now the app's cart as it is. Send each of that answer's \`messages\` as its own message, in order, word for word, nothing added (in your one reply, a line with only --- between them: Flock sends each part as its own message), in every chat (WhatsApp, the family group, the app chat); never send a block. ${SEND_TO_LINE}`,
  "5. For each cart in `ordered` (Order without asking is on; a retry lists the same ones): send its `message` word for word, check out on its app as the guide says, then record_order { order_id, placed: true, app_order_ref }.",
  "6. The family's replies: to the shopping message (\"Tomorrow's cart on ...\"), \"remove the curd\" (or \"we still have curd\") is set_cart_line { item, qty: 0 }; \"add dal\" is set_cart_line { item, qty }; \"order\" or \"yes\" is order_cart { app } for every app in `tomorrow`, called FIRST, before anything else you say or ask (the payment question included), then check out as the guide says and record_order. To the plan message (it asks nothing; a reply about this plan is a change or an ok): a change (\"change Tuesday dinner\"), how a dish went, and anything else they say about the meals, goes to tell { lines } in their words; a reply to the prep lines (\"Tonight: ...\", \"If you buy batter ready, tell me ...\"), such as \"we buy it\" or \"we make it at home\", goes to tell { lines } with the prep lines you sent first, as your own line ({ who: \"Butler\" }), then theirs; \"go ahead\" or no reply, no call. A new time is set_reminder_time { time } in 24-hour HH:MM, with which: \"prep\" only when they ask to move the prep reminder (\"send the prep at 9 pm\"); a time with no message named moves the morning message. Say its `said` when it has one; when it answers ok: false with none, say you could not change it. A reply to the grocery question (\"Which apps do you order on?\") goes to tell { lines } with that question as your own line first ({ who: \"Butler\" }), then theirs; apps they name are connected as tell's answer says. A yes to \"Want me to connect your grocery app?\" is connected here in this chat with the app's connector (the apps they named, else ask which), then set_shopping_apps { main, fallback, connected, signed_in } as usual; a no or later is final, say nothing more. Pass any reply to it to tell { lines } too. Never ask what was cooked or how a dish went: the messages do not ask about dishes.",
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
  // No meal plan (owner 9 Dec): with no meals to lead with, the morning message is the shopping message only (silent when
  // tomorrow's cart is empty).
  await askSpouse(ctx, now);
  await remind(ctx, which, now);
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
  const ask = spouseAskDue(stored, shop.connections, namedApps(ctx.kit.db), to, ctx.agentId ? `agent:${ctx.agentId}` : null, houseAppNames(ctx.kit.db));
  if (!ask || !(await say(ctx, ask.text))) return;
  const cur = week.households.load();
  week.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
    offered: { ...cur.setup.grocery?.offered, [ask.person]: now.toISOString() } } } }, "app");
}

/** Wakes the agent for the message when it has something to say. */
async function remind(ctx: RoutineCtx, which: Which, now: Date): Promise<void> {
  const { db } = ctx.kit;
  const date = addDays(todayStr(now), 1);
  const { connected } = shoppingApps(db);
  const week = routineEnv.week;
  if (!week) throw new Error("the week's readers are not set up");
  const r = buildReminder(db, week, which, now, { dryRun: true, date, link: (w) => weekLink(routineEnv.basePath, w) });
  if (r.empty && !(which === "morning" && connected.length)) return;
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

export const morningMessage = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "morning", now);
export const prepMessage = (ctx: RoutineCtx, now?: Date) => reminder(ctx, "prep", now);
