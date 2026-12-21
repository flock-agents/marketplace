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
import type { WeekFacts } from "../core/cycle";
import { fitsWake, routineEnv, wake, type RoutineCtx } from "./ctx";
import { householdStore } from "../core/householdStore";
import { firstPlanUnanswered } from "../core/setup";
import { recordTime, scheduleTime } from "./reminders";

/** What the week's facts are and what they are for. */
export const WEEK_PROMPT =
  "`facts` in the data below is the week from `week_start` as the Meal Planner saved it, so the family knows it is planned and has the time to change it: `meals` (every meal of each day with all its dishes, whom a meal or a dish is for or not for when it is not everyone's), "
  + "`days_without_meals` (nothing is planned on them), `days_on_week_page` (planned, too long to list here: the Week page shows them), `prep` (what is done at home on which evenings before), `week_link` (the Week page, sent as [Week page](week_link)), `failed` (why there is no plan). "
  + `${PREP_ASSUMED_SAY}. `
  + "The Week page shows them every meal, so a short note with the link is usually enough. " + SHARE_RULE
  + " What they answer about the meals or the prep goes to tell. Plan nothing yourself: what is planned is already saved.";
/** Why the week has no meals. */
export const WEEK_NOT_PLANNED = (weekStart: string): string => `The meals of the week from ${dayLabel(weekStart)} could not be planned yet. The Meal Planner tries again every morning.`;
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
  if (!facts) return wake(ctx, WEEK_PROMPT, { week_start: weekStart, facts: { failed: model ? WEEK_NOT_PLANNED(weekStart) : FLOCK_CANNOT_PLAN } });
  // What the festival question is judged from: the family's names and their own words about fasts and observances.
  const h = week.households.load().household;
  const family = h.tree.filter((n) => n.kind !== "household").map((n) => n.name);
  const observances = allNeeds(h).map((x) => x.said.quote).filter(Boolean);
  const data = { week_start: weekStart, facts, family, ...(observances.length ? { observances } : {}) };
  await wake(ctx, `${NEWS_PROMPT} ${WEEK_PROMPT} ${FESTIVAL_PROMPT(weekStart)}`, fitted(data));
}

type WeekData = { facts: WeekFacts; observances?: string[] };
/** The week's data within what a wake carries. The meals are what it is about, so the family's own words about observances, which
 *  only help guess a festival, go first, from the last. A week that alone is too long gives whole days from the last to the Week
 *  page, each named (`days_on_week_page`), never a meal cut out of a day. */
export function fitted<T extends WeekData>({ observances = [], ...data }: T): Omit<T, "observances"> & WeekData {
  const sent = (facts: WeekFacts, words: string[]) => ({ ...data, facts, ...(words.length ? { observances: words } : {}) });
  let words = observances, facts = data.facts;
  while (words.length && !fitsWake(sent(facts, words))) words = words.slice(0, -1);
  while (facts.meals?.length && !fitsWake(sent(facts, words))) {
    const { date, day } = facts.meals[facts.meals.length - 1];
    facts = { ...facts, meals: facts.meals.filter((m) => m.date !== date), days_on_week_page: [{ date, day }, ...(facts.days_on_week_page ?? [])] };
  }
  return sent(facts, words);
}
