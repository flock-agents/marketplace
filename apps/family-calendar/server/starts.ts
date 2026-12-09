// Which of the calendar's routines are ready to start (flock.app.json `startsWhen`): all three at its first real event, one that
// is saved, not a sample and not cancelled (the same test as the setup's `usable`). app-kit evaluates each rule on boot and after
// writes; a rule that holds starts its routine once, and the owner's own switch stays theirs after that.
import { usableOf } from "./setup";

export type StartRules = Record<"due-reminders" | "plan-prep" | "trip-offer", boolean>;

export function wantedStarts({ sqlite }: { sqlite: any }): StartRules {
  const ready = usableOf({ kit: { sqlite } });
  return { "due-reminders": ready, "plan-prep": ready, "trip-offer": ready };
}
