// When Flock joins two copies of one real thing, one event is kept and the other's row goes: Flock's list then has the kept one
// alone, and get answers the gone id with the kept event. What this app keeps by an event's id moves to the kept id here.
import type { Database } from "bun:sqlite";
import { getMeta, idsOf, setMeta } from "./calendar";
import { planMarks, type StoreApi, type StoreEvent, type StoreResult } from "./store";

/** The fc_meta values kept per event id: what the last brief saw, what a brief told as cancelled or as ending
 *  sooner, the plan's types and offers. */
const BY_EVENT_ID = ["brief_seen", "brief_cancelled", "brief_ended", "types", "plan_offers"];

/** Everything kept for `goneId` now under `keptId`. What the kept event already has of its own stays. The app's own refs do not
 *  move: refFrom (store.ts) reads them off the kept event's sources. */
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
    // Travel is in one offer: when the kept event is in one already, the gone id only leaves its own.
    const offers = (sqlite.query("SELECT id, event_ids FROM trip_offers").all() as { id: string; event_ids: string }[]).map((o) => ({ id: o.id, ids: idsOf(o.event_ids) }));
    const offered = offers.some((o) => o.ids.includes(keptId));
    for (const { id, ids } of offers.filter((o) => o.ids.includes(goneId)))
      sqlite.run("UPDATE trip_offers SET event_ids = ? WHERE id = ?", [JSON.stringify(offered ? ids.filter((x) => x !== goneId) : ids.map((x) => (x === goneId ? keptId : x))), id]);
  })();
}

/** The day the family was told, or the plan was made for, of an event (null: neither). */
function dayKept(sqlite: Database, id: string): string | null {
  const seen = getMeta<Record<string, string | { date: string }>>(sqlite, "brief_seen")?.[id];
  return seen ? (typeof seen === "string" ? seen : seen.date) : (planMarks(sqlite).get(id)?.plan_basis.slice(0, 10) ?? null);
}

/** Asks Flock for each of `ids` and moves what is kept for one joined into another event to that event; of several joined into
 *  one, what is kept for the one on the kept event's own day goes first. Answers what Flock said of each, by the id it has now
 *  (null: the store no longer has it). When Flock did not answer for one of them, that failure, and nothing is moved. */
export async function followJoins(sqlite: Database, store: StoreApi, ids: string[]): Promise<StoreResult<Map<string, StoreEvent | null>>> {
  const asked = await Promise.all([...ids].sort().map(async (id) => ({ id, r: await store.get(id) })));
  const now = new Map<string, StoreEvent | null>(), joined: { id: string; to: StoreEvent }[] = [];
  for (const { id, r } of asked) {
    if (!r.ok && r.code !== "not_found") return r;
    now.set(r.ok ? r.data.id : id, r.ok ? r.data : null);
    if (r.ok && r.data.id !== id) joined.push({ id, to: r.data });
  }
  const onItsDay = joined.filter(({ id, to }) => dayKept(sqlite, id) === to.date);
  for (const { id, to } of new Set([...onItsDay, ...joined])) rekey(sqlite, id, to.id);
  return { ok: true, data: now };
}
