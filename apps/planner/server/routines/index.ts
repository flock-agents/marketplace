// The app's four routines, by the handler each one is named with in flock.app.json. Flock decides when a run is due; the
// handler decides whether there is anything to say, and wakes the agent only then.
import { gateRoutines } from "../gate";
import { routineEnv, type RoutineCtx } from "./ctx";
import { afternoonReminder, eveningReminder } from "./reminders";
import { weeklyPlan } from "./weekly-plan";

/** Before the family is known the weekly run does nothing (gate.ts). The reminders check that themselves: a reminder has
 *  something to do on every run, family or not (it records when it runs). `now` is the time, for tests. The order clock
 *  runs once a day: it arms every order's unpaid and stuck jobs again (orderJobs.ts) and tries once more any unpaid line not
 *  yet said; the jobs do the work on time, and wake the agent as this routine. */
export const routines: Record<string, (ctx: RoutineCtx, now?: Date) => void | Promise<void>> = {
  ...gateRoutines<RoutineCtx>({ "weekly-plan": weeklyPlan }),
  "afternoon-reminder": afternoonReminder,
  "evening-reminder": eveningReminder,
  "order-clock": async () => { await routineEnv.orderJobs?.ran(); },
};
