// When each routine is ready to start (flock.app.json `startsWhen`): the planner computes it from its own data and Flock's kit
// (mountKit `starts`) starts the routine once it holds. A handler checks its own rule too, so a routine a person switched on by
// hand early sends nothing until it holds.
import { findHouse, houseView, type Db } from "../family";
import { householdStore } from "../core/householdStore";

export const START_IDS = ["weekly-plan", "afternoon-reminder", "evening-reminder"] as const;
export type StartId = (typeof START_IDS)[number];

/** The first week is planned: the household's setup has a `firstPlan`. One definition, for the start rules and the handlers. */
export const hasPlan = (db: Db): boolean => !!householdStore(db, () => {}).load().setup.firstPlan;

/** What each routine waits for: the first week planned, a connected grocery app. */
export function wantedStarts({ db }: { db: Db }): Record<StartId, boolean> {
  const planned = hasPlan(db);
  // Read only: a start check runs as the kit mounts, before anyone used the app, and must not make the house row.
  const home = findHouse(db);
  const connected = !!home && houseView(home).connected_apps.length > 0;
  return { "weekly-plan": planned, "afternoon-reminder": planned, "evening-reminder": connected || planned };
}

/** The rules mountKit's `starts` takes: one per routine id, each `(k: { db, sqlite }) => boolean`. */
export const starts: Record<StartId, (k: { db: Db; sqlite?: unknown }) => boolean> =
  Object.fromEntries(START_IDS.map((id) => [id, (k: { db: Db }) => wantedStarts(k)[id]])) as Record<StartId, (k: { db: Db }) => boolean>;
