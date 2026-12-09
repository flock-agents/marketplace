// Which of the calendar's routines are ready to start (flock.app.json `startsWhen`): all three at its first real event, one that
// is saved, not a sample and not cancelled (the same test as the setup's `usable`). app-kit calls `starts[routineId](k)` on boot
// and after writes; a rule that holds starts its routine once, and the owner's own switch stays theirs after that.
import { usableOf } from "./setup";
import type { Cal } from "./calendar";

type Sqlite = Cal["kit"]["sqlite"];
export type StartRule = (k: { db?: unknown; sqlite: Sqlite }) => boolean;

const atFirstEvent: StartRule = ({ sqlite }) => usableOf({ kit: { sqlite } });

/** The map mountKit's `starts` takes: one rule per routine id. */
export const starts: Record<"due-reminders" | "plan-prep" | "trip-offer", StartRule> = {
  "due-reminders": atFirstEvent,
  "plan-prep": atFirstEvent,
  "trip-offer": atFirstEvent,
};

export function wantedStarts({ sqlite }: { sqlite: Sqlite }): Record<keyof typeof starts, boolean> {
  return { "due-reminders": starts["due-reminders"]({ sqlite }), "plan-prep": starts["plan-prep"]({ sqlite }), "trip-offer": starts["trip-offer"]({ sqlite }) };
}
