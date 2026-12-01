// Nothing runs until the app knows the family: their household model is saved (core/householdStore.ts). A plan or an order
// made before that is noise.
import type { Database } from "bun:sqlite";

/** True once the household model of this family is saved. Null-safe on a boot before the schema landed. */
export function familyKnown(sqlite: Database): boolean {
  try { return ((sqlite.query(`SELECT count(*) n FROM planner_household`).get() as { n: number } | null)?.n ?? 0) > 0; } catch { return false; }
}

/** A routine: the kit calls it with its context alone; `now` is the time, for tests. */
type Handler<C> = (ctx: C, now?: Date) => void | Promise<void>;

/** The routines, each a silent no-op until the family is known. */
export function gateRoutines<C extends { kit: { sqlite: Database } }>(routines: Record<string, Handler<C>>): Record<string, Handler<C>> {
  return Object.fromEntries(Object.entries(routines).map(([id, run]) => [id, (ctx: C, now?: Date) => (familyKnown(ctx.kit.sqlite) ? run(ctx, now) : undefined)]));
}
