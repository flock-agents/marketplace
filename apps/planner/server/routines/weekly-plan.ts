// The weekly run (Sunday 11:00): a reminder of the coming week (owner, 11 Dec: "The Sunday message is just a reminder to the
// user for the upcoming week"). The plan is kept 7 days ahead every day by the morning run's top-up (reminders.ts topUpAhead);
// here any day of next Monday to Sunday still with no meal is filled the same way (cycle.ts topUp, a safety net), and the agent
// is woken only to send the family the week as saved, in the app's words (cycle.ts savedMessage), with one question when a
// festival the family likely keeps is near (FESTIVAL_PROMPT). Nothing is bought or put on a cart here.
import { addDays, dayLabel, nextMonday, todayStr } from "../dates";
import { WEEK_SEND_TEXT } from "../messages";
import { hasModel, stopSaid } from "../model";
import { PLAN_LATER } from "../core/cycle";
import { householdOf } from "../platform";
import { SEND_TO_LINE, sendTo } from "../core/sendTo";
import { allNeeds } from "../core/types";
import { routineEnv, wake, type RoutineCtx } from "./ctx";
import { householdStore } from "../core/householdStore";
import { firstPlanUnanswered } from "../core/setup";
import { recordTime, scheduleTime } from "./reminders";

/** The wake with the coming week as saved: deliver what the app wrote, nothing else. */
export const DELIVER_PROMPT =
  `Send this message to the family word for word: \`message\` in the data below. ${WEEK_SEND_TEXT} Plan nothing and change nothing: the week is already saved.`;

/** The safety net of the weekly run (design 03 "After setup"): before the week goes out, the agent passes on anything new about
 *  the family's food it heard that week and did not send yet; update plans again only the meals it changes. */
export const NEWS_PROMPT = "First, check your memory and this week's chats for anything new about the family's food you have not passed on yet "
  + "(a new diet, a dislike, a visit, a fast): send it to the Meal Planner's update in the family's own words. It plans again only the meals it changes. "
  + "Then send the week as below; if update answered a `message`, send it right after, word for word.";

/** The festival question (spec §5.6): not a table or a list, the agent's own judgement, always asked, never assumed. */
export const FESTIVAL_PROMPT = (weekStart: string): string =>
  `Before ending your turn, look at the week of ${dayLabel(weekStart)} to ${dayLabel(addDays(weekStart, 6))}: if a festival or observance this family likely keeps falls in it `
  + "(judge from the people's names in `family` and what they said about fasts or observances in `observances`; check the date with a calendar or search tool when you have one), "
  + "send one more short line after the message, asking whether to change anything for it, for example \"<festival> is around <weekday>. Want any changes?\". "
  + "Always as a question: dates of lunar festivals can be off by a day. Never change the plan for it yourself. No such day: send nothing more.";

export async function weeklyPlan(ctx: RoutineCtx, now: Date = new Date()): Promise<void> {
  // Its own rule first (routines/starts.ts): a person who switched it on by hand early gets nothing until the first week is planned.
  if (!householdStore(ctx.kit.db, () => {}).load().setup.firstPlan) return;
  // The time it really runs at, for the how-to-use intro ("every Sunday morning").
  recordTime(ctx, "plan_time", scheduleTime(ctx.routine?.trigger, "weekly"));
  const weekStart = nextMonday(todayStr(now));
  const { cycle, week } = routineEnv;
  if (!cycle || !week) throw new Error("the planner's cycle is not set up");
  // The safety net: a day of next week with no meal yet is planned (code checks first; no model call when none is missing). A
  // failure is logged and the week goes out as saved.
  const model = hasModel(ctx.platform);
  let fill: Awaited<ReturnType<typeof cycle.topUp>> | null = null;
  if (model) {
    try { fill = await cycle.topUp(weekStart, 7); if (!fill.ok) console.warn(`[planner] weekly: next week not filled (${fill.code}); sent as saved`); }
    catch (e) { console.warn("[planner] weekly: next week not filled; sent as saved", e); }
  }
  // A family still in setup stays silent on Sunday (owner, 14 Dec): while the first plan is out and not answered, the setup's
  // own messages carry the plan, even though the top-up has planned days already (owner, 15 Dec). Logged, not silent.
  if ((fill?.ok && fill.skipped === "setup") || firstPlanUnanswered(week.households.load().setup, todayStr(now))) {
    console.warn("[planner] weekly: the setup still waits for the first plan's answer; nothing sent");
    return;
  }
  const message = cycle.savedMessage(weekStart, 7);
  if (!message) {
    // Nothing saved for next week: the family is told plainly (a Flock with no model call: to update it).
    await wake(ctx, DELIVER_PROMPT, { week_start: weekStart, message: model ? PLAN_LATER : stopSaid("not_declared") });
    return;
  }
  // What the festival question is judged from: the family's names and their own words about fasts and observances.
  const h = week.households.load().household;
  const family = h.tree.filter((n) => n.kind !== "household").map((n) => n.name);
  const observances = allNeeds(h).map((x) => x.said.quote).filter(Boolean);
  await wake(ctx, `${NEWS_PROMPT} ${DELIVER_PROMPT} ${SEND_TO_LINE} ${FESTIVAL_PROMPT(weekStart)}`,
    { week_start: weekStart, message, send_to: sendTo(await householdOf(ctx.platform), h), family, ...(observances.length ? { observances } : {}) });
}
