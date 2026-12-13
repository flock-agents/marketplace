// Whether the owner has each of the calendar's routines on, as Flock last said. The app's jobs (jobs.ts) work for a routine
// only while it is on, so a routine the owner switched off sends nothing and arms nothing.
//
// Flock says it in three ways: `initialize` names the routines that are on (every boot when paired, and when an account is
// added), a run of a routine means it is on, and a wake of a routine refused as turned off or paused means it is off. A routine
// `initialize` leaves out that the app has no word on yet (still waiting for the first event, or just started by app-kit's
// debounced `starts` check) is left unknown, and an unknown routine counts as on once its start rule holds (starts.ts), since
// app-kit starts it at that moment, and stays on. A refused wake or the next `initialize` corrects any guess.
import type { Database } from "bun:sqlite";
import { getMeta, setMeta } from "./calendar";
import { starts, type RoutineId } from "./starts";

const KEY = "routine_switches";
type Switches = Partial<Record<RoutineId, boolean>>;

const read = (sqlite: Database): Switches => getMeta<Switches>(sqlite, KEY) ?? {};

/** `enabled`: the routine ids Flock's `initialize` says are on (an array, maybe empty), or undefined when it did not say.
 *  Answers the routines that were on and are off now, so their jobs can go. */
export function noteEnabledRoutines(sqlite: Database, enabled: string[] | undefined): RoutineId[] {
  if (!Array.isArray(enabled)) return [];
  const before = read(sqlite), next: Switches = { ...before };
  for (const id of Object.keys(starts) as RoutineId[]) {
    if (enabled.includes(id)) next[id] = true;
    else if (before[id] !== undefined) next[id] = false;
  }
  setMeta(sqlite, KEY, next);
  return (Object.keys(starts) as RoutineId[]).filter((id) => before[id] === true && next[id] === false);
}

/** Flock refused a wake of the routine: the owner has it off or paused. */
export function noteRoutineOff(sqlite: Database, id: RoutineId): void {
  setMeta(sqlite, KEY, { ...read(sqlite), [id]: false });
}

/** A run of the routine (Flock ran it), or its start: it is on. */
export function noteRoutineRan(sqlite: Database, id: RoutineId): void {
  const s = read(sqlite);
  if (s[id] === true) return;
  setMeta(sqlite, KEY, { ...s, [id]: true });
}

/** On as Flock last said; a routine Flock has not spoken of is on from the moment its start rule holds, kept so (an event
 *  deleted later does not turn it off) until Flock says otherwise. */
export function routineOn(sqlite: Database, id: RoutineId): boolean {
  const known = read(sqlite)[id];
  if (known !== undefined) return known;
  if (!starts[id]({ sqlite })) return false;
  noteRoutineRan(sqlite, id);
  return true;
}
