// The weekly run (Sunday 11:00): what the coming week holds (owner, 11 Dec: "The Sunday message is just a reminder to the user for
// the upcoming week"). The plan is kept 7 days ahead every day by the morning run's top-up (reminders.ts topUpAhead); here any day
// of next Monday to Sunday still with no meal is filled the same way (cycle.ts topUp, a safety net), and the agent is woken with
// the week as saved, as facts (cycle.ts weekFacts): it decides whether, what and how to tell the family, and whether a festival
// the family likely keeps is worth asking about (FESTIVAL_PROMPT). Nothing is bought or put on a cart here.
import { addDays, dayLabel, nextMonday, todayStr } from "../dates";
import { hasModel } from "../model";
import { PREP_ASSUMED_SAY } from "../dailyFacts";
import { SHARE_RULE } from "../core/shareRule";
import { allNeeds } from "../core/types";
import { fitsWake, routineEnv, wake, type RoutineCtx } from "./ctx";
import { householdStore } from "../core/householdStore";
import { firstPlanUnanswered } from "../core/setup";
import { recordTime, scheduleTime } from "./reminders";

/** What the week's facts are and what they are for. */
export const WEEK_PROMPT =
  "`facts` in the data below is next week as the Meal Planner saved it, so the family knows it is planned and has the time to change it: `meals` (every meal of each day with its dishes, whom a dish is for when it is not for everyone), "
  + "`prep` (what is done at home on which evenings before), `week_link` (the Week page, sent as [Week page](week_link)), `failed` (why there is no plan). "
  + `${PREP_ASSUMED_SAY}. `
  + "The Week page shows them every meal, so a short note with the link is usually enough. " + SHARE_RULE
  + " What they answer about the meals or the prep goes to tell. Plan nothing yourself: the week is already saved.";
/** In place of the meals, for a week too long for a wake's data. */
export const MEALS_LEFT_OUT = "The meals are too many to list here: plan { from: week_start, days: 7 } answers them, and plans nothing again.";
/** Why next week has no meals. */
export const WEEK_NOT_PLANNED = "Next week's meals could not be planned yet. The Meal Planner tries again every morning.";
export const FLOCK_CANNOT_PLAN = "This version of Flock cannot plan meals. Once Flock is updated, they can ask for the week to be planned.";

/** The safety net of the weekly run (design 03 "After setup"): before the week goes out, the agent passes on anything new about
 *  the family's food it heard that week and did not send yet; update plans again only the meals it changes. */
export const NEWS_PROMPT = "First, check your memory and this week's chats for anything new about the family's food you have not passed on yet "
  + "(a new diet, a dislike, a visit, a fast): send it to the Meal Planner's update in the family's own words. It plans again only the meals it changes. "
  + "For a meal it changes, its answer replaces what the data below says.";

/** The festival question (spec §5.6): not a table or a list, the agent's own judgement, always asked, never assumed. */
export const FESTIVAL_PROMPT = (weekStart: string): string =>
  `Before ending your turn, look at the week of ${dayLabel(weekStart)} to ${dayLabel(addDays(weekStart, 6))}: if a festival or observance this family likely keeps falls in it `
  + "(judge from the people's names in `family` and what they said about fasts or observances in `observances`; check the date with a calendar or search tool when you have one), "
  + "it is worth asking whether they want anything changed for it. "
  + "Ask, never state: dates of lunar festivals can be off by a day. Never change the plan for it yourself.";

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
  const facts = cycle.weekFacts(weekStart, 7);
  if (!facts) return wake(ctx, WEEK_PROMPT, { week_start: weekStart, facts: { failed: model ? WEEK_NOT_PLANNED : FLOCK_CANNOT_PLAN } });
  // What the festival question is judged from: the family's names and their own words about fasts and observances.
  const h = week.households.load().household;
  const family = h.tree.filter((n) => n.kind !== "household").map((n) => n.name);
  const observances = allNeeds(h).map((x) => x.said.quote).filter(Boolean);
  const data = { week_start: weekStart, facts, family, ...(observances.length ? { observances } : {}) };
  const { meals: _tooMany, ...rest } = facts;
  await wake(ctx, `${NEWS_PROMPT} ${WEEK_PROMPT} ${FESTIVAL_PROMPT(weekStart)}`,
    fitsWake(data) ? data : { ...data, facts: { ...rest, notes: [MEALS_LEFT_OUT] } });
}
