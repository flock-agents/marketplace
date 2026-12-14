// Which of the calendar's routines are ready to start (flock.app.json `startsWhen`): all three at its first real event, one that
// is saved, not a sample and not cancelled. app-kit calls `starts[routineId](k)` on boot and after every change it hears of
// (debounced); a rule that holds starts its routine once, and the owner's own switch stays theirs after that.
//
// 4.0 keeps the events in Flock's event store, where any source writes them (the Butler's event_put, mail, a trip): the rule
// counts the old local table (an older Flock, or rows not yet moved) and the store events the app has seen live
// (fc_store_live, store.ts). app-kit's rules are synchronous, so the store side is read from that table, which the app keeps
// up to date whenever it reads the store or a person adds an event. A store write the app did not make reaches the app as
// Flock's events.saved (jobs.ts storeChanged), which reads the saved events and tells app-kit to check `starts` again.
import { usableOf } from "./setup";
import { hasLiveStoreEvent } from "./store";
import type { Cal } from "./calendar";

type Sqlite = Cal["kit"]["sqlite"];
export type StartRule = (k: { db?: unknown; sqlite: Sqlite }) => boolean;

/** The calendar's first real event: a local one (setup's `usable`: saved, not a sample, not cancelled) or a live one in the store. */
const atFirstEvent: StartRule = ({ sqlite }) => usableOf({ kit: { sqlite } }) || hasLiveStoreEvent(sqlite);

export type RoutineId = "due-reminders" | "plan-prep" | "trip-offer";
/** The map mountKit's `starts` takes: one rule per routine id. */
export const starts: Record<RoutineId, StartRule> = {
  "due-reminders": atFirstEvent,
  "plan-prep": atFirstEvent,
  "trip-offer": atFirstEvent,
};

export function wantedStarts({ sqlite }: { sqlite: Sqlite }): Record<keyof typeof starts, boolean> {
  return { "due-reminders": starts["due-reminders"]({ sqlite }), "plan-prep": starts["plan-prep"]({ sqlite }), "trip-offer": starts["trip-offer"]({ sqlite }) };
}
