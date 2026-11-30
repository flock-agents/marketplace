// make_plan's filled week scored (design 07): every meal of the week read with its add-ons, and the meals it planned that still
// fail a gate flagged (the least bad kept and asked about).
import type { PlanDay } from "../planDays";
import { slotDayKey } from "../planDays";
import type { Week } from "../planChecks";
import type { ScoreContext } from "./context";
import { mealFlags, type MealFlag } from "./flags";
import { scoreMeal } from "./mealScore";
import { DEFAULT_PROFILE } from "./profile";
import { mealMinutes } from "./window";
import { mealViews, type PlannedDish } from "./views";

export type FilledInput = { w: Week; days: PlanDay[]; toPlan: PlanDay[]; ctx: ScoreContext; today: string | null; dishOf: (d: PlanDay, name: string) => PlannedDish };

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
