// make_plan's filled week scored (design 07): every meal of the week read with its add-ons, and the meals it planned that still
// fail a gate flagged (the least bad kept and asked about).
import type { PlanDay } from "../planDays";
import { slotDayKey } from "../planDays";
import type { Week } from "../planChecks";
import type { ScoreContext } from "./context";
import { mealFlags, type MealFlag } from "./flags";
import { scoreMeal } from "./mealScore";
import { profileAt } from "../exceptions";
import type { MealScore } from "./types";
import { DEFAULT_PROFILE } from "./profile";
import { mealMinutes } from "./window";
import { mealViews, type PastMeal, type PlannedDish } from "./views";

export type FilledInput = { w: Week; days: PlanDay[]; toPlan: PlanDay[]; ctx: ScoreContext; today: string | null; dishOf: (d: PlanDay, name: string) => PlannedDish;
  /** The meals saved before the plan's first day (a week back): repeats read them, as scorePlan does. */ past?: PastMeal[] };
/** A meal as the loop scores it: its score, its cooking minutes and the minutes of the meals made with it, who cooks it, its
 *  Ease bar there, and whether this run plans it. */
export type LoopScore = MealScore & { minutes: number; groupMinutes: number; cook: string | null; easeBar: number; planned: boolean; /** Its cooking session (date and group). */ session: string };

/** The planned meals scored as they are now, by the main slot-day's key (a meal and its add-ons are one): the same views and
 *  profile as scorePlan reads the saved plan with, so the plan saved scores as the loop scored it. */
export function scoreMeals(o: FilledInput): Map<string, LoopScore> {
  const planned = new Set(o.toPlan.map((d) => slotDayKey(d.date, d.slot)));
  const views = viewsOf(o);
  // Every meal of the week counts for the week's overall (the repair keeps only what raises it); each with its cooking minutes.
  return new Map(views.map((v) => { const p = profileAt(o.ctx.profile, o.ctx.exceptions ?? [], v.date, v.slot, v.window.cook ?? null);
    return [slotDayKey(v.date, v.slot), { ...scoreMeal(v, p), minutes: mealMinutes(v.dishes, o.ctx.profile.cook_times), groupMinutes: v.window.groupPrep, cook: v.window.cook ?? null,
      easeBar: p.ease_cutoff, planned: planned.has(slotDayKey(v.date, v.slot)), session: `${v.date}|${v.window.group}` }]; }));
}

/** The week's meals as the loop scores them (the views scoreMeals reads). */
export const viewsOf = (o: FilledInput) => mealViews({ w: o.w, meals: o.days.filter((d) => !d.skip && d.dishes.length).map((d) => ({ day: d, dishes: d.dishes.map((n) => o.dishOf(d, n)) })),
  past: o.past ?? [], ...o.ctx, today: o.today });

export function scoreFilled(o: FilledInput): MealFlag[] {
  const eaten = o.days.filter((d) => !d.skip && d.dishes.length);
  const planned = new Set(o.toPlan.map((d) => slotDayKey(d.date, d.slot)));
  const views = mealViews({ w: o.w, meals: eaten.map((d) => ({ day: d, dishes: d.dishes.map((n) => o.dishOf(d, n)) })), past: [], ...o.ctx, today: o.today });
  // The family said the meals are too much work: their cut-off is above the default one.
  const workSaid = o.ctx.profile.ease_cutoff > DEFAULT_PROFILE.ease_cutoff;
  return mealFlags(views.filter((v) => planned.has(slotDayKey(v.date, v.slot)))
    .map((v) => ({ score: scoreMeal(v, o.ctx.profile), dishes: v.dishes.filter((d) => !d.forPeople.length).map((d) => d.name),
      work: workSaid ? { dishes: v.dishes.filter((d) => !d.made).length, minutes: mealMinutes(v.dishes, o.ctx.profile.cook_times) } : null })));
}
