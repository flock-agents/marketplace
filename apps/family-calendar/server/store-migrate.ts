// The first start of Family Calendar 4.0 on a Flock with the event store: the app's events, their sources and their to-dos
// move into the store, under the group the app sits in (Flock sets the owner). Each event is put once under the app's own
// ref `fc:<old id>` with the booking refs its sources knew, so the store joins it to the same booking another source already
// wrote; each source's old ref becomes another name for it, so a source sending that item again changes this event. Its
// to-dos become the event's steps (adoptSteps): an open one is taken over in place (re-pointed, no new card), a done one comes
// across done, a withdrawn or covered one dismissed, so prep never proposes them again. Plan marks, plan types and trip offers
// follow the event to its store id.
//
// It runs until it is done (fc_meta "store_migrated"), and every write is idempotent (the store finds the event by its ref),
// so a start cut short simply goes again. The old tables are only read: they stay, read-only, for this version.
import { eq } from "drizzle-orm";
import { STORE_MOVE_CHANGE } from "./db/constants";
import { event_sources, todos } from "./db/schema";
import { basisOf, getMeta, setMeta, todoRef, typesOf, type Cal } from "./calendar";
import { realEvents } from "./samples";
import { adoptSteps, itemOf, keepAlias, keepRef, markPlanned, refsFor, storeOf, type AdoptStep } from "./store";
import { importRef } from "./store-writes";

export const MIGRATED_KEY = "store_migrated";
const idsOf = (m: string | null): string[] => { try { const v = JSON.parse(m ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
const STEP_STATUS: Record<string, AdoptStep["status"]> = { open: "open", done: "done", withdrawn: "dismissed", covered: "dismissed" };

export type MigrateResult = { done: boolean; ran: boolean; events: number; steps: number; reason?: string };

export async function migrateToStore(cal: Cal): Promise<MigrateResult> {
  const store = storeOf(cal.platform());
  if (!store) return { done: false, ran: false, events: 0, steps: 0, reason: "this Flock has no event store" };
  const { db, sqlite } = cal.kit;
  if (getMeta(sqlite, MIGRATED_KEY)) return { done: true, ran: false, events: 0, steps: 0 };
  const moved = new Map<string, string>();
  let steps = 0;
  const problems: string[] = [];
  for (const e of realEvents(db)) {
    const sources = db.select().from(event_sources).where(eq(event_sources.event_id, e.id)).all().sort((a, b) => a.first_seen_at - b.first_seen_at);
    const ref = `fc:${e.id}`;
    const item = {
      ...itemOf(ref, e),
      ...(sources.length ? { refs: refsFor(sources.flatMap((s) => [...idsOf(s.match), s.ref])) } : {}),
      ...(e.status === "cancelled" ? { status: "cancelled" as const } : {}),
      ...(e.changed_at != null ? { sourceAt: new Date(e.changed_at).toISOString() } : {}),
      ...(sources[0]?.label ? { label: sources[0].label } : {}),
    };
    if (!item.refs?.length) delete item.refs;
    const r = await store.put(item);
    if (!r.ok) { problems.push(`${e.title}: ${r.message}`); continue; }
    const id = r.data.id;
    moved.set(e.id, id);
    keepRef(sqlite, ref, id, e.imported ? "migrated-import" : "migrated");
    for (const s of sources) keepAlias(sqlite, importRef(s.source, s.ref), ref);
    const mine = db.select().from(todos).where(eq(todos.event_id, e.id)).all();
    if (mine.length) {
      const list: AdoptStep[] = mine.map((t) => ({
        key: t.key, kind: t.kind ?? "other", title: t.title, due_date: t.due, ...(t.due_time ? { due_time: t.due_time } : {}), status: STEP_STATUS[t.status] ?? "dismissed",
        // An open to-do Flock has is taken over in place, by the ref the app filed it under.
        ...(t.status === "open" ? { todo: { source_ref: todoRef(e.id, t.key) } } : {}),
      }));
      if (await adoptSteps(store, id, list)) steps += list.length;
      else problems.push(`${e.title}: its to-dos could not be kept on the event (this Flock cannot take steps yet)`);
    }
    if (e.planned_at != null && e.plan_basis === basisOf(e)) markPlanned(sqlite, id, e.planned_at, e.plan_basis);
  }
  // The plan's types and the trip offers name events by id: the store's ids from now on.
  const types = typesOf(sqlite);
  for (const [old, id] of moved) if (types[old] && !types[id]) types[id] = types[old];
  setMeta(sqlite, "types", types);
  for (const o of sqlite.query("SELECT id, event_ids FROM trip_offers").all() as { id: string; event_ids: string }[]) {
    const ids = idsOf(o.event_ids), next = ids.map((x) => moved.get(x) ?? x);
    if (next.some((x, i) => x !== ids[i])) sqlite.run("UPDATE trip_offers SET event_ids = ? WHERE id = ?", [JSON.stringify(next), o.id]);
  }
  if (problems.length) {
    console.warn(`[family-calendar] moving into Flock's event store: ${problems.length} to go again (${problems.slice(0, 3).join("; ")})`);
    return { done: false, ran: true, events: moved.size, steps, reason: problems.join("; ") };
  }
  setMeta(sqlite, MIGRATED_KEY, { at: cal.now().getTime(), events: moved.size, steps });
  // Open pages still on the old table switch to the store now.
  cal.kit.emitChange(STORE_MOVE_CHANGE, MIGRATED_KEY, "update", "app");
  console.log(`[family-calendar] moved ${moved.size} event(s) and ${steps} step(s) into Flock's event store`);
  return { done: true, ran: true, events: moved.size, steps };
}

/** True once the move is done: until then the pages read the old tables (the store holds only part of the group's events). */
export const moveDone = (sqlite: Parameters<typeof getMeta>[0]): boolean => !!getMeta(sqlite, MIGRATED_KEY);

/** Moves the app into the store when it has not yet: at start, and before each routine run until it is done. */
export async function ensureMigrated(cal: Cal): Promise<void> {
  try { await migrateToStore(cal); } catch (err) { console.warn(`[family-calendar] moving into Flock's event store: ${(err as Error).message}`); }
}
