// The app's three routines, by the handler each one is named with in flock.app.json. Flock decides when a run is due; the
// handler decides whether there is anything to say, and wakes the agent only then.
import { gateRoutines } from "../gate";
import type { RoutineCtx } from "./ctx";
import { afternoonReminder, eveningReminder } from "./reminders";
import { weeklyPlan } from "./weekly-plan";

/** Before the family is known the weekly run does nothing (gate.ts). The reminders check that themselves: a reminder has
 *  something to do on every run, family or not (it records when it runs). `now` is the time, for tests. An order's clocks are
 *  jobs, not routines (orderJobs.ts). */
export const routines: Record<string, (ctx: RoutineCtx, now?: Date) => void | Promise<void>> = {
  ...gateRoutines<RoutineCtx>({ "weekly-plan": weeklyPlan }),
  "afternoon-reminder": afternoonReminder,
  "evening-reminder": eveningReminder,
};
