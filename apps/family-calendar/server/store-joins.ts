// When Flock joins two copies of one real thing, one event is kept and the other's row goes: Flock's list then has the kept one
// alone, and get answers the gone id with the kept event. What this app keeps by an event's id moves to the kept id here.
import type { Database } from "bun:sqlite";
import { getMeta, idsOf, setMeta } from "./calendar";
import type { StoreApi, StoreEvent, StoreResult } from "./store";

/** The fc_meta values kept per event id: what the last brief saw, what a brief told as cancelled, the plan's types and offers. */
const BY_EVENT_ID = ["brief_seen", "brief_cancelled", "types", "plan_offers"];

/** Everything kept for `goneId` now under `keptId`. What the kept event already has of its own stays. */
function rekey(sqlite: Database, goneId: string, keptId: string): void {
  sqlite.transaction(() => {
    for (const key of BY_EVENT_ID) {
      const { [goneId]: gone, ...rest } = getMeta<Record<string, unknown>>(sqlite, key) ?? {};
      if (gone !== undefined) setMeta(sqlite, key, { [keptId]: gone, ...rest });
    }
    for (const table of ["fc_store_plan", "fc_store_live"]) {
      sqlite.run(`UPDATE OR IGNORE ${table} SET event_id = ? WHERE event_id = ?`, [keptId, goneId]);
      sqlite.run(`DELETE FROM ${table} WHERE event_id = ?`, [goneId]);
    }
    sqlite.run("UPDATE fc_store_refs SET event_id = ? WHERE event_id = ?", [keptId, goneId]);
    // Travel is in one offer: when the kept event is in one already, the gone id only leaves its own.
    const offers = (sqlite.query("SELECT id, event_ids FROM trip_offers").all() as { id: string; event_ids: string }[]).map((o) => ({ id: o.id, ids: idsOf(o.event_ids) }));
    const offered = offers.some((o) => o.ids.includes(keptId));
    for (const { id, ids } of offers.filter((o) => o.ids.includes(goneId)))
      sqlite.run("UPDATE trip_offers SET event_ids = ? WHERE id = ?", [JSON.stringify(offered ? ids.filter((x) => x !== goneId) : ids.map((x) => (x === goneId ? keptId : x))), id]);
  })();
}

/** Asks Flock for each of `ids` and moves what is kept for one joined into another event to that event. Answers what Flock
 *  said, by the id each event has now. */
export async function followJoins(sqlite: Database, store: StoreApi, ids: string[]): Promise<Map<string, StoreResult<StoreEvent>>> {
  const answers = new Map<string, StoreResult<StoreEvent>>();
  await Promise.all(ids.map(async (id) => {
    const r = await store.get(id);
    if (r.ok && r.data.id !== id) rekey(sqlite, id, r.data.id);
    answers.set(r.ok ? r.data.id : id, r);
  }));
  return answers;
}
