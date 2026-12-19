// When each routine is ready to start (flock.app.json `startsWhen`): the planner computes it from its own data and Flock's kit
// (mountKit `starts`) starts the routine once it holds. A handler checks its own rule too, so a routine a person switched on by
// hand early sends nothing until it holds.
import { ne } from "drizzle-orm";
import { orders } from "../db/schema";
import { findHouse, houseView, type Db } from "../family";
import { householdStore } from "../core/householdStore";

export const START_IDS = ["weekly-plan", "evening-reminder", "evening-prep", "order-clock"] as const;
export type StartId = (typeof START_IDS)[number];

/** The first week is planned: the household's setup has a `firstPlan`. One definition, for the start rules and the handlers. */
export const hasPlan = (db: Db): boolean => !!householdStore(db, () => {}).load().setup.firstPlan;

/** What each routine waits for: the first week planned, a connected grocery app, the first order. The morning message
 *  (evening-reminder) starts with either of the first two; the prep message with the first plan. */
export function wantedStarts({ db }: { db: Db }): Record<StartId, boolean> {
  const planned = hasPlan(db);
  // Read only: a start check runs as the kit mounts, before anyone used the app, and must not make the house row.
  const home = findHouse(db);
  const connected = !!home && houseView(home).connected_apps.length > 0;
  // The first order, not the first open cart: "Starts with your first order" (an order row is open while it is the cart).
  const ordered = db.select({ id: orders.id }).from(orders).where(ne(orders.status, "open")).limit(1).all().length > 0;
  return { "weekly-plan": planned, "evening-reminder": connected || planned, "evening-prep": planned, "order-clock": ordered };
}

/** The rules mountKit's `starts` takes: one per routine id, each `(k: { db, sqlite }) => boolean`. */
export const starts: Record<StartId, (k: { db: Db; sqlite?: unknown }) => boolean> =
  Object.fromEntries(START_IDS.map((id) => [id, (k: { db: Db }) => wantedStarts(k)[id]])) as Record<StartId, (k: { db: Db }) => boolean>;

/** The rules mountKit starts: all but the order clock, which orderJobs.ts starts itself, since its start's answer is how the app
 *  learns the clock is on. Two starters would race, and the second one's "already" would read as switched off. */
export const kitStarts: Record<string, (typeof starts)[StartId]> = Object.fromEntries(Object.entries(starts).filter(([id]) => id !== "order-clock"));
