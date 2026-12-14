// Family Calendar 3.0's own logic beside the kit's data routes: events imported from sources (import_events), their to-dos on
// Flock's list (the SDK's tasks.publish / withdraw), the prep plan (the plan-prep routine and plan_done) and the brief. The
// contract these follow: docs/specs/2026-11-22-family-calendar-3-contract.md (marketplace repo).
//
// To-dos are kept here too (the private `todos` table), and Flock is told after each write: a row with `synced = 0` is one
// Flock does not have yet (published when open, withdrawn when done or withdrawn). A call Flock did not take stays unsynced and
// goes on the next run, so a write never waits on Flock or fails for it.
import type { Database } from "bun:sqlite";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { and, eq } from "drizzle-orm";
import { events, event_sources, members, members as membersTable, todos } from "./db/schema";
import { realEvents } from "./samples";
import { COLOURS, KINDS } from "./db/constants";
import { addDays, clock12, isoDate, lastDay, nextOccurrence, occurrences, pad, parseClock, parseDate, repeats, shortDate, toMin, weekday } from "../src/pages/dates";
import { defaultShowFrom, slug } from "./db/reminder-events";
import * as K from "./kinds";
import { placeState, placeTally, tally, type TallyRow } from "./tally";
import { tripDestination } from "./trip-town";
import { ensureStoreTables, STORE_TABLES, storeOf } from "./store";
import { importToStore } from "./store-writes";
import { storeBrief } from "./store-reads";
import { storeBookingTravellers, storePlanDone, storeTripOfferEvents } from "./store-prep";

type Db = BunSQLiteDatabase<any>;
type EventRow = typeof events.$inferSelect;
type TodoRow = typeof todos.$inferSelect;
export type Emit = (table: string, id: string, op: "insert" | "update" | "delete", by: string) => void;
export interface KitLike { db: Db; sqlite: Database; emitChange: Emit }

/** The part of the SDK's PlatformContext the app uses: Flock's to-do list. */
type Res<T = unknown> = { ok: true; data: T } | { ok: false; reason?: string; status?: number; skipped?: boolean };
export interface TasksPlatform {
  /** Flock's central event store (SDK 0.11.0; store.ts storeOf). Absent on an older Flock: the app runs as 3.6 did. */
  events?: unknown;
  tasks: {
    publish(task: Record<string, unknown>): Promise<Res>;
    withdraw(sourceRef: string, opts?: { reason?: string }): Promise<Res>;
    /** Mark the app's own open task done, as `by` (SDK 0.5.0; an older SDK has none, an older Flock answers 404). */
    complete?(sourceRef: string, opts?: { by?: string }): Promise<Res>;
    list(opts?: { prefix?: string }): Promise<Res<{ tasks: TallyRow[] }>>;
  };
}
/** What every piece here needs: the kit's database, the clock, and Flock (null when the app runs with no Flock, as in a check). */
export interface Cal { kit: KitLike; now: () => Date; platform: () => TasksPlatform | null; /** the app's own id (Flock's APP_ID): a TODO is tied to `<appId>:<event id>` */ appId?: string }
export type OpError = { error: string; code: string; status: number };
const refuse = (error: string, status = 400): OpError => ({ error, code: "APP_REFUSED", status });

/** The app's own bookkeeping, beside the kit's tables (mountKit keepTables: the kit never changes or shows them):
 *  fc_meta, a few values (the open plan, the brief's mark, the update's marks); fc_log, what imports added, moved or cancelled. */
export const INTERNAL_TABLES = ["fc_meta", "fc_log", "trip_offers", ...STORE_TABLES];
/** Written only by the app's own routes (import_events, plan_done, a tick on the page): hidden from /api/_data. */
export const PRIVATE_TABLES: Record<string, string> = {
  event_sources: "Read an event's sources with GET /api/events/extras; they are written only by import_events.",
  todos: "Read an event's to-dos with GET /api/events/extras; they come from plan-prep (plan_done) and import_events, never written by hand.",
};
export function ensureInternalTables(sqlite: Database) {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS fc_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS fc_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL, at INTEGER NOT NULL, change TEXT NOT NULL, was_date TEXT, was_time TEXT);
    CREATE TABLE IF NOT EXISTS trip_offers (id TEXT PRIMARY KEY, event_ids TEXT NOT NULL, first_date TEXT NOT NULL, last_date TEXT NOT NULL,
      title_line TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'due', asked_at INTEGER, answered_at INTEGER)`);
  ensureStoreTables(sqlite);
}
export const getMeta = <T,>(sqlite: Database, key: string): T | null => {
  const r = sqlite.query("SELECT value FROM fc_meta WHERE key = ?").get(key) as { value: string } | null;
  try { return r ? (JSON.parse(r.value) as T) : null; } catch { return null; }
};
export const setMeta = (sqlite: Database, key: string, value: unknown) => sqlite.run("INSERT INTO fc_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, JSON.stringify(value)]);
export const logChange = (sqlite: Database, eventId: string, at: number, change: "added" | "moved" | "cancelled", was?: { date: string; time: string | null }) =>
  sqlite.run("INSERT INTO fc_log (event_id, at, change, was_date, was_time) VALUES (?, ?, ?, ?, ?)", [eventId, at, change, was?.date ?? null, was?.time ?? null]);

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const realDate = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && isoDate(parseDate(v)) === v ? v : null);
const same = (a: string | null, b: string | null): boolean => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
const stamp = () => new Date().toISOString();
export const basisOf = (e: { date: string; start_time: string | null }) => (e.start_time ? `${e.date}T${e.start_time}` : e.date);
const timezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const hhmm = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// ---- Members ----------------------------------------------------------------------------------------------------------------

/** The member of that name, whatever its capitals; made when there is none, with the next colour so each has their own. */
export function memberNamed(db: Db, name: string, by: string, added: string[], changes: [string, string, "insert" | "update" | "delete"][]): string {
  const family = db.select().from(members).all();
  const had = family.find((f) => same(f.name, name));
  if (had) return had.name;
  const row = db.insert(members).values({ name, colour: COLOURS[family.length % COLOURS.length], emoji: null, updated_by: by }).returning().get();
  added.push(row.name); changes.push(["members", row.id, "insert"]);
  return row.name;
}

// ---- To-dos -----------------------------------------------------------------------------------------------------------------

export const todoRef = (eventId: string, key: string) => `event:${eventId}:${key}`;
const dayStart = (date: string) => parseDate(date).getTime();

/** The task Flock is given for a to-do: due on its day, hidden until show_from, never past its event (maxDue). */
export function taskOf(t: TodoRow, e: EventRow | undefined, appId: string): Record<string, unknown> {
  const day = e ? parseDate(e.date) : parseDate(t.due);
  const maxDue = e?.start_time ? day.getTime() + toMin(e.start_time) * 60_000 : new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 59, 59, 999).getTime();
  const reason = e ? `${e.title}, ${weekday(e.date)} ${shortDate(e.date)}${e.start_time ? ` ${e.start_time}` : ""}` : t.title;
  const due = dayStart(t.due) + (t.due_time ? toMin(t.due_time) * 60_000 : 0);
  const spec = t.kind ? K.kindSpec(t.kind) : undefined;
  return { sourceRef: todoRef(t.event_id, t.key), title: t.title, due, dueTimed: !!t.due_time, showFrom: t.show_from, status: "backlog",
    maxDue: Math.max(maxDue, due), maxDueReason: reason.length > 120 ? `${reason.slice(0, 119)}…` : reason,
    // Prepared: the agent already decided this step, its due day and why (plan_done, or the reader's import), so Flock puts it
    // on Home at once and no Personal Assistant sorts it again (owner 2026-12-01).
    // eventKey is the event's pointer `<appId>:<event id>` (plan-prep's format): Flock needs it to tie a cover to the event.
    context: { app: "family-calendar", eventId: t.event_id, eventKey: `${appId}:${t.event_id}`, prepared: true, ...(t.kind ? { kind: t.kind } : {}), ...(t.why ? { why: t.why } : {}) },
    // A step that follows from the event or the family's habits is offered to Flock as a cover (Calendar Desk's): when the family
    // already has that TODO, Flock ties it to the event and makes nothing.
    ...(e && spec && spec.tier !== "judgement" ? { cover: { kind: spec.kind, eventTitle: e.title, ...(e.location ? { eventLocation: e.location } : {}), eventDate: e.date } } : {}) };
}

/** Write a to-do of an event: a new key is made open; an open one takes the new title and dates; a closed one is never made
 *  again (false). Leaves it unsynced when anything changed. */
type TodoIn = { key: string; title: string; due: string; show_from: string; why?: string | null; due_time?: string | null; kind?: string | null; place?: string | null };
export function putTodo(db: Db, eventId: string, t: TodoIn, by: string): "added" | "changed" | "same" | "closed" {
  const had = db.select().from(todos).where(and(eq(todos.event_id, eventId), eq(todos.key, t.key))).get();
  if (had && had.status !== "open") return "closed";
  const extra = { ...(t.due_time !== undefined ? { due_time: t.due_time } : {}), ...(t.kind !== undefined ? { kind: t.kind } : {}), ...(t.place !== undefined ? { place: t.place } : {}) };
  if (had) {
    if (had.title === t.title && had.due === t.due && had.show_from === t.show_from && (t.why === undefined || had.why === (t.why ?? null))
      && Object.entries(extra).every(([k, v]) => (had as any)[k] === v)) return "same";
    db.update(todos).set({ title: t.title, due: t.due, show_from: t.show_from, ...(t.why !== undefined ? { why: t.why } : {}), ...extra, synced: 0, updated_at: stamp(), updated_by: by }).where(eq(todos.id, had.id)).run();
    return "changed";
  }
  db.insert(todos).values({ event_id: eventId, key: t.key, title: t.title, due: t.due, show_from: t.show_from, why: t.why ?? null, ...extra, status: "open", synced: 0, updated_by: by }).run();
  return "added";
}

/** Take back an event's open to-dos (its event was cancelled or removed). */
export function withdrawTodos(db: Db, eventId: string, at: number, by: string): number {
  const open = db.select().from(todos).where(and(eq(todos.event_id, eventId), eq(todos.status, "open"))).all();
  for (const t of open) db.update(todos).set({ status: "withdrawn", closed_at: at, synced: 0, updated_at: stamp(), updated_by: by }).where(eq(todos.id, t.id)).run();
  return open.length;
}

/** An event that moved earlier: its open to-dos due after its new day come back to that day (and show by then). */
function clampTodos(db: Db, e: EventRow, by: string) {
  for (const t of db.select().from(todos).where(and(eq(todos.event_id, e.id), eq(todos.status, "open"))).all()) {
    if (t.due <= e.date) continue;
    db.update(todos).set({ due: e.date, due_time: null, show_from: t.show_from > e.date ? e.date : t.show_from, synced: 0, updated_at: stamp(), updated_by: by }).where(eq(todos.id, t.id)).run();
  }
}

/** Tell Flock every to-do it does not have yet. Returns how many Flock took and how many are still to go. */
export async function syncTodos(cal: Cal): Promise<{ sent: number; left: number; covered: Set<string> }> {
  const platform = cal.platform();
  const { db } = cal.kit;
  const byId = new Map(db.select().from(events).all().map((e) => [e.id, e]));
  // An event deleted on the page, or cancelled, takes its open to-dos with it.
  for (const t of db.select().from(todos).where(eq(todos.status, "open")).all()) {
    const e = byId.get(t.event_id);
    if (!e || e.status === "cancelled") db.update(todos).set({ status: "withdrawn", closed_at: cal.now().getTime(), synced: 0, updated_at: stamp(), updated_by: "app" }).where(eq(todos.id, t.id)).run();
  }
  const waiting = db.select().from(todos).where(eq(todos.synced, 0)).all();
  const covered = new Set<string>();
  if (!platform || !waiting.length) return { sent: 0, left: waiting.length, covered };
  let sent = 0;
  for (const t of waiting) {
    const ref = todoRef(t.event_id, t.key);
    let r: Res, note: string | null = null;
    try {
      if (t.status === "open") r = await platform.tasks.publish(taskOf(t, byId.get(t.event_id), cal.appId ?? "family-calendar"));
      else if (t.status === "done") ({ r, note } = await completeTask(platform, ref, t.done_by));
      else r = await platform.tasks.withdraw(ref, { reason: "Its event was cancelled" });
    } catch (err) { r = { ok: false, reason: (err as Error).message }; }
    if (!r.ok) { console.warn(`[family-calendar] Flock did not take to-do ${ref}: ${r.reason ?? "unknown"}`); continue; }
    // Flock found a TODO of the family's that does this work and tied it to the event instead: never made here again.
    const isCovered = t.status === "open" && !!(r.data as { covered?: unknown } | null)?.covered;
    if (isCovered) covered.add(ref);
    // Only the version sent is marked: a change made while Flock answered goes on the next run.
    db.update(todos).set({ synced: 1, ...(note ? { done_note: note } : {}), ...(isCovered ? { status: "covered", closed_at: cal.now().getTime() } : {}) })
      .where(and(eq(todos.id, t.id), eq(todos.updated_at, t.updated_at), eq(todos.status, t.status))).run();
    sent++;
  }
  return { sent, left: waiting.length - sent, covered };
}

/**
 * A to-do ticked in the app, on Flock's list: marked done as the person who ticked it (tasks.complete). Settled there already by
 * someone else (409): it stays done, with Flock's words for who did it. `by` not someone the task is for (403): done as the app's.
 * No open task by that ref, or a Flock or SDK older than the call (404, or no complete at all): taken back, as before.
 */
async function completeTask(platform: TasksPlatform, ref: string, by: string | null): Promise<{ r: Res; note: string | null }> {
  const withdraw = async () => ({ r: await platform.tasks.withdraw(ref, { reason: "Done in Family Calendar" }), note: null });
  if (typeof platform.tasks.complete !== "function") return withdraw();
  let r = await platform.tasks.complete(ref, by ? { by } : undefined);
  if (!r.ok && r.status === 403 && by) r = await platform.tasks.complete(ref);
  if (r.ok) return { r, note: null };
  if (r.status === 409) return { r: { ok: true, data: null }, note: (r.reason ?? "").replace(/^platform 409:\s*/, "").trim() || "Already done" };
  if (r.status === 404) return withdraw();
  return { r, note: null };
}

/** What the family did with the to-dos on Flock's list: one ticked or dismissed there is closed here too (never made again). */
export async function readBackTodos(cal: Cal): Promise<number> {
  const platform = cal.platform();
  if (!platform) return 0;
  const listed = await platform.tasks.list({ prefix: "event:" }).catch(() => null);
  if (!listed?.ok) return 0;
  const { db } = cal.kit;
  const state = new Map(listed.data.tasks.map((t) => [t.sourceRef, t]));
  let closed = 0;
  for (const t of db.select().from(todos).where(eq(todos.status, "open")).all()) {
    const f = state.get(todoRef(t.event_id, t.key));
    if (!f || f.status === "open" || f.withdrawn || !t.synced) continue;
    db.update(todos).set({ status: "done", closed_at: cal.now().getTime(), updated_at: stamp(), updated_by: "flock" }).where(eq(todos.id, t.id)).run();
    closed++;
  }
  return closed;
}

/** Tick (or untick) a to-do on the page: settled here, then marked done on Flock's list as `person` (syncTodos). */
export function setTodoDone(cal: Cal, eventId: string, key: string, done: boolean, by: string, person: string | null = null): TodoRow | null {
  const { db } = cal.kit;
  const t = db.select().from(todos).where(and(eq(todos.event_id, eventId), eq(todos.key, key))).get();
  if (!t || t.status === "withdrawn" || t.status === "covered") return null;
  const status = done ? "done" : "open";
  if (t.status === status) return t;
  return db.update(todos).set({ status, closed_at: done ? cal.now().getTime() : null, done_by: done ? person : null, done_note: null, synced: 0, updated_at: stamp(), updated_by: by }).where(eq(todos.id, t.id)).returning().get();
}

// ---- import_events ----------------------------------------------------------------------------------------------------------

export const IMPORT_MAX_ITEMS = 50, IMPORT_MAX_BYTES = 32 * 1024;
export const IMPORT_FIELDS = ["source", "label", "items"];
export const ITEM_FIELDS = ["ref", "event_id", "match", "kind", "title", "date", "end_date", "start_time", "end_time", "who", "location", "notes", "cancelled", "todos", "changed_at", "travellers"];
/** A new timed import is nudged this long before it starts. */
export const IMPORT_REMINDER_MINUTES = 30;

const STOP = new Set(["the", "a", "an", "of", "for", "to", "and", "on", "at", "in", "with", "is", "our", "your", "my", "s"]);
/** A title as the words that name the thing: lower case, no punctuation or possessive, no small words. */
export const titleWords = (t: string): Set<string> =>
  new Set(t.toLowerCase().replace(/['’]s\b/g, "").replace(/[^a-z0-9ऀ-ॿ]+/g, " ").split(" ").filter((w) => w && !STOP.has(w)));
/** Rule 3's titles: one word set contains the other, or their Jaccard is 0.5 or more. */
export function titlesAlike(a: string, b: string): boolean {
  const A = titleWords(a), B = titleWords(b);
  if (!A.size || !B.size) return false;
  const inter = [...A].filter((w) => B.has(w)).length;
  if (inter === A.size || inter === B.size) return true;
  return inter / (A.size + B.size - inter) >= 0.5;
}
const timesNear = (a: string | null, b: string | null) => !a || !b || Math.abs(toMin(a) - toMin(b)) <= 60;
const idsOf = (m: string | null): string[] => { try { const v = JSON.parse(m ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
/** An identifier as both sides compare it: case, spaces and hyphens ignored ("6E-512" from a mail is the trip's "6E512"). */
const norm = (id: string) => id.trim().toLowerCase().replace(/[\s-]+/g, "");

export type Item = { ref: string; match: string[]; kind: (typeof KINDS)[number]; title: string; date: string; end_date: string | null; start_time: string | null; end_time: string | null;
  who: string | null; location: string | null; notes: string | null; cancelled: boolean; todos: { key: string; title: string; due: string | null; show_from: string | null }[];
  changed_at: number | null; given: Set<string>; /** A booking's passengers, as its ticket names them (JSON), or null. */ travellers: string | null;
  /** The Flock store event this item is (Flock's own delivery names it): the write updates that event, never adds a second. */ event_id: string | null };

/** One item, checked; every problem said, so the source can fix it. */
export function checkItem(v: unknown): { ok: Item } | { why: string } {
  if (!isObject(v)) return { why: "an item must be an object: { ref, title, date, ... }" };
  const errors: string[] = [];
  const unknown = Object.keys(v).filter((k) => !ITEM_FIELDS.includes(k));
  if (unknown.length) errors.push(`${unknown.join(", ")} ${unknown.length > 1 ? "are not fields" : "is not a field"} of an item (${ITEM_FIELDS.join(", ")})`);
  // An item with no ref of its own but its store event's id (Flock's Calendar updates, an event with no booking ref): the id is
  // its ref, stable and unique, so a re-send finds the same event (live eval 14 Dec: the Butler left ref out on such events).
  const ref = text(v.ref) ?? text(v.event_id), title = text(v.title), date = realDate(v.date);
  if (!ref) errors.push("ref is required (or event_id, which then stands for it)");
  if (!title) errors.push("title is required");
  if (!date) errors.push(v.date == null ? "date is required" : `date must be a real date as YYYY-MM-DD (${JSON.stringify(v.date)} is not)`);
  const kind = v.kind == null ? "event" : (KINDS as readonly unknown[]).includes(v.kind) ? (v.kind as Item["kind"]) : null;
  if (!kind) errors.push(`kind must be one of: ${KINDS.join(", ")}`);
  const times: Record<"start_time" | "end_time", string | null> = { start_time: null, end_time: null };
  for (const k of ["start_time", "end_time"] as const) {
    if (v[k] == null || v[k] === "") continue;
    const t = parseClock(v[k]);
    if (t) times[k] = t; else errors.push(`${k} must be a time like "16:30"`);
  }
  if (times.end_time && !times.start_time) times.end_time = null;   // an end with no start says nothing a page can show
  for (const k of ["who", "location", "notes"] as const) if (v[k] != null && typeof v[k] !== "string") errors.push(`${k} must be text`);
  // The last day of something over several days (a trip, a stay): after its date, never on a deadline.
  const end_date = v.end_date == null ? null : realDate(v.end_date);
  // An end before the start is dropped only on one day: an overnight journey arrives at 06:30 the next day (live 35871).
  const overnight = !!end_date && !!date && end_date > date;
  if (times.start_time && times.end_time && !overnight && toMin(times.end_time) <= toMin(times.start_time)) times.end_time = null;
  if (v.end_date != null && !end_date) errors.push(`end_date must be a real date as YYYY-MM-DD (${JSON.stringify(v.end_date)} is not)`);
  else if (end_date && kind === "deadline") errors.push("end_date is not for a deadline (a deadline is the one day something is due by)");
  else if (end_date && date && end_date <= date) errors.push(`end_date (${end_date}) must be after date (${date}): it is the last day; leave it out for one day`);
  if (v.match != null && (!Array.isArray(v.match) || v.match.some((m) => typeof m !== "string"))) errors.push("match must be a list of identifiers (text)");
  if (v.cancelled != null && typeof v.cancelled !== "boolean") errors.push("cancelled must be true or false");
  if (v.event_id != null && !text(v.event_id)) errors.push("event_id must be the event's id (text), as Flock's line gives it");
  // A booking's passengers as its ticket names them (live run 5: the agent's guess replaced them).
  let travellers: string | null = null;
  if (v.travellers != null) {
    const names = Array.isArray(v.travellers) && v.travellers.every((x) => typeof x === "string") ? (v.travellers as string[]).map((x) => x.trim()).filter(Boolean) : null;
    if (!names || names.length > 20 || names.some((x) => x.length > 80)) errors.push("travellers must be a list of names (at most 20)");
    else if (names.length) travellers = JSON.stringify([...new Set(names)]);
  }
  // When the change itself happened (a mail's own sent time, the trip app's own update time), not when it was read.
  const changed_at = v.changed_at == null ? null : changedAt(v.changed_at);
  if (v.changed_at != null && changed_at == null) errors.push(`changed_at must be a date and time like "2026-11-20T09:30:00+05:30" (${JSON.stringify(v.changed_at)} is not)`);
  const list: Item["todos"] = [];
  if (v.todos != null) {
    if (!Array.isArray(v.todos)) errors.push("todos must be a list of { title, due?, show_from? }");
    else v.todos.forEach((t, i) => {
      if (!isObject(t) || !text(t.title)) { errors.push(`todos[${i}]: title is required`); return; }
      const due = t.due == null ? null : realDate(t.due), show = t.show_from == null ? null : realDate(t.show_from);
      if (t.due != null && !due) errors.push(`todos[${i}]: due must be a real date as YYYY-MM-DD`);
      if (t.show_from != null && !show) errors.push(`todos[${i}]: show_from must be a real date as YYYY-MM-DD`);
      if (date && due && due > date) errors.push(`todos[${i}]: due (${due}) is after the event (${date})`);
      if (show && (due ?? date) && show > (due ?? date)!) errors.push(`todos[${i}]: show_from is after its due date`);
      list.push({ key: slug(text(t.title)!), title: text(t.title)!, due, show_from: show });
    });
  }
  if (errors.length) return { why: errors.join("; ") };
  return { ok: { ref: ref!, match: ((v.match as string[] | undefined) ?? []).map((m) => m.trim()).filter(Boolean), kind: kind!, title: title!, date: date!, end_date, ...times,
    who: text(v.who), location: text(v.location), notes: text(v.notes), cancelled: v.cancelled === true, todos: list, changed_at,
    given: new Set(Object.keys(v).filter((k) => v[k] != null)), travellers, event_id: text(v.event_id) } };
}

/** An ISO date and time as ms, or null when it is not one. */
const changedAt = (v: unknown): number | null => {
  // A time zone is required (a bare local time is read differently by each side), and the day must be a real one (no 31 February).
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(v.trim()) || !realDate(v.trim().slice(0, 10))) return null;
  const t = Date.parse(v.trim());
  return Number.isFinite(t) ? t : null;
};

/** The event an item is: rule 1 (same source and ref), else rule 2 (a shared identifier on the same date), else rule 3 (the same
 *  date, titles alike, times within an hour). Rules 2 and 3 look only at events that do not repeat, and take a match only when
 *  exactly one event fits: when two could be meant, or a set `who` differs, nothing matches and both are kept. */
function findMatch(db: Db, source: string, it: Item): { hit: EventRow; by: "ref" | "id" | "title" } | null {
  const own = db.select().from(event_sources).where(and(eq(event_sources.source, source), eq(event_sources.ref, it.ref))).get();
  if (own) { const e = db.select().from(events).where(eq(events.id, own.event_id)).get(); if (e) return { hit: e, by: "ref" }; }
  const sameDay = db.select().from(events).where(eq(events.date, it.date)).all().filter((e) => !repeats(e) && !(it.who && e.who && !same(it.who, e.who)));
  // A source's own ref counts as an identifier too: Flock's mail delivery sends the booking number (a PNR) as its ref with
  // no match list (live 7 Dec: the trip's onward train, PNR in its match, stayed a second event beside the mail's). The incoming
  // item's own ref counts the same way, so the order does not matter (live 8 Dec: the trip first, then the mail, made two rows).
  // Its own source row is never counted: rule 1 above already took an item its source has sent before.
  const want = new Set(it.match.concat(it.ref).map(norm));
  const hits = sameDay.filter((e) => db.select().from(event_sources).where(eq(event_sources.event_id, e.id)).all()
    .some((s) => !(s.source === source && s.ref === it.ref) && idsOf(s.match).concat(s.ref).some((m) => want.has(norm(m)))));
  if (hits.length === 1) return { hit: hits[0], by: "id" };
  if (hits.length > 1) return null;
  // Found by its title alone, a booking never joins a cancelled event: a new booking after a cancellation is a new event (a
  // cancellation of it still finds it, by title, to say nothing changed).
  const alike = sameDay.filter((e) => titlesAlike(e.title, it.title) && timesNear(e.start_time, it.start_time) && (it.cancelled || e.status !== "cancelled"));
  return alike.length === 1 ? { hit: alike[0], by: "title" } : null;
}

/** Whether this item's event is known to another source by a shared identifier (a booking both sides know): found by it
 *  now, or found by its own ref on an event another source row names with one of the same identifiers. */
function bookingMatched(db: Db, eventId: string, source: string, it: Item, by: "ref" | "id" | "title"): boolean {
  if (by === "id") return true;
  if (by !== "ref") return false;
  const rows = db.select().from(event_sources).where(eq(event_sources.event_id, eventId)).all();
  const mine = rows.find((r) => r.source === source && r.ref === it.ref);
  const want = new Set([...it.match, it.ref, ...idsOf(mine?.match ?? null)].map(norm));
  return want.size > 0 && rows.some((r) => r !== mine && idsOf(r.match).concat(r.ref).some((m) => want.has(norm(m))));
}

/** The source that made the event: its first source row, for an event an import made; none for a typed-in one. */
const originOf = (db: Db, e: EventRow): string | null => {
  if (!e.imported) return null;
  const rows = db.select().from(event_sources).where(eq(event_sources.event_id, e.id)).all().sort((a, b) => a.first_seen_at - b.first_seen_at);
  return rows[0]?.source ?? null;
};

export type ImportResult = { ref: string; id?: string; result: "added" | "merged" | "updated" | "moved" | "cancelled" | "unchanged" | "ignored" | "refused"; reason?: string };

export async function importEvents(cal: Cal, p: Record<string, unknown>): Promise<{ results: ImportResult[]; members_added: string[] } | OpError> {
  // Family Calendar 4.0: the items go to Flock's event store (store-writes.ts); an older Flock keeps them here, as 3.6 did.
  const store = storeOf(cal.platform());
  if (store) return importToStore(cal, store, p, { maxItems: IMPORT_MAX_ITEMS, maxBytes: IMPORT_MAX_BYTES });
  const source = text(p.source);
  if (!source) return refuse("source is required, e.g. \"email:<personId>\"");
  if (!Array.isArray(p.items)) return refuse("items must be a list of { ref, title, date, ... }");
  if (p.items.length > IMPORT_MAX_ITEMS) return refuse(`at most ${IMPORT_MAX_ITEMS} items in one call (${p.items.length} sent): send the rest in another call`);
  if (JSON.stringify(p).length > IMPORT_MAX_BYTES) return refuse("a call carries 32 KB at most: send fewer items, or shorter notes");
  const label = text(p.label);
  const { db, sqlite } = cal.kit;
  const nowMs = cal.now().getTime(), today = isoDate(cal.now());
  const by = `import:${source}`;
  const results: ImportResult[] = [], added: string[] = [];
  const changes: [string, string, "insert" | "update"][] = [];
  for (const raw of p.items) {
    const ref = isObject(raw) && typeof raw.ref === "string" ? raw.ref : isObject(raw) && typeof raw.event_id === "string" ? raw.event_id : "?";
    const c = checkItem(raw);
    if ("why" in c) { results.push({ ref, result: "refused", reason: c.why }); continue; }
    const it = c.ok;
    try {
      results.push(db.transaction((tx) => importOne(tx as unknown as Db, sqlite, source, label, it, nowMs, today, by, added, changes)));
    } catch (err) {
      results.push({ ref: it.ref, result: "refused", reason: `not kept: ${(err as Error).message}` });
    }
  }
  for (const [table, id, op] of changes) cal.kit.emitChange(table, id, op, by);
  await syncTodos(cal);
  return { results, members_added: added };
}

function importOne(db: Db, sqlite: Database, source: string, label: string | null, it: Item, nowMs: number, today: string, by: string, added: string[], changes: [string, string, "insert" | "update"][]): ImportResult {
  const found = findMatch(db, source, it), hit = found?.hit ?? null;
  if (!hit && it.cancelled) return { ref: it.ref, result: "ignored", reason: "no event on the calendar matches this cancellation" };
  const who = it.who ? memberNamed(db, it.who, by, added, changes) : null;

  if (!hit) {
    const row = db.insert(events).values({ title: it.title, date: it.date, end_date: it.end_date, repeat: "none", start_time: it.start_time, end_time: it.end_time, who, location: it.location, notes: it.notes,
      reminder_minutes: it.start_time ? IMPORT_REMINDER_MINUTES : null, kind: it.kind, status: "active", added_by: null, imported: 1, changed_at: it.changed_at, travellers: it.travellers, updated_by: by }).returning().get();
    db.insert(event_sources).values({ event_id: row.id, source, ref: it.ref, label, match: JSON.stringify(it.match), first_seen_at: nowMs, last_seen_at: nowMs, changed_at: it.changed_at, updated_by: by }).run();
    for (const t of it.todos) { const due = t.due ?? row.date; putTodo(db, row.id, { key: t.key, title: t.title, due, show_from: t.show_from ?? defaultShowFrom(due, today) }, by); }
    logChange(sqlite, row.id, nowMs, "added");
    changes.push(["events", row.id, "insert"]);
    return { ref: it.ref, id: row.id, result: "added" };
  }

  // The source row: a new one joins the event (merged); a known one is seen again and takes any new identifiers.
  let joined = false;
  const booking = bookingMatched(db, hit.id, source, it, found!.by);
  const mine = db.select().from(event_sources).where(and(eq(event_sources.event_id, hit.id), eq(event_sources.source, source), eq(event_sources.ref, it.ref))).get();
  if (!mine) {
    db.insert(event_sources).values({ event_id: hit.id, source, ref: it.ref, label, match: JSON.stringify(it.match), first_seen_at: nowMs, last_seen_at: nowMs, changed_at: it.changed_at, updated_by: by }).run();
    joined = true;
  } else {
    const ids = [...new Set([...idsOf(mine.match), ...it.match])];
    const later = it.changed_at != null && (mine.changed_at == null || it.changed_at > mine.changed_at);
    db.update(event_sources).set({ last_seen_at: nowMs, match: JSON.stringify(ids), ...(label && label !== mine.label ? { label } : {}), ...(later ? { changed_at: it.changed_at } : {}) }).where(eq(event_sources.id, mine.id)).run();
  }

  if (it.cancelled) {
    if (hit.status === "cancelled") return { ref: it.ref, id: hit.id, result: "unchanged" };
    db.update(events).set({ status: "cancelled", updated_at: stamp(), updated_by: by }).where(eq(events.id, hit.id)).run();
    setMeta(sqlite, `cancelled_by:${hit.id}`, { source, ref: it.ref });   // only this source's own ref may reopen it
    withdrawTodos(db, hit.id, nowMs, by);
    logChange(sqlite, hit.id, nowMs, "cancelled");
    changes.push(["events", hit.id, "update"]);
    return { ref: it.ref, id: hit.id, result: "cancelled" };
  }

  // Fields: the event's own source changes what it sends; any other source only fills what is empty. On a booking both sides
  // know (a shared identifier) and an item that says when its change happened, the latest change wins instead, from either
  // side (no changed_at on the event counts as oldest). A cancelled event is never brought back by an import (a re-send of
  // the first mail would undo the cancellation that came after it).
  const fromOrigin = originOf(db, hit) === source;
  // An item without changed_at on a booking whose event has one counts as oldest; while neither says, today's rule holds.
  const timed = booking && (it.changed_at != null || hit.changed_at != null);
  const newer = timed && it.changed_at != null && (hit.changed_at == null || it.changed_at > hit.changed_at);
  // A trip's push never replaces the details a family's email gave the event (live 35871: the train back lost its notes): its
  // title, notes, place and who are only filled when empty, and the trip's own line goes beside the notes. When it happens
  // still follows the latest change (a booking the trip moved moves the event).
  const tripOverEmail = source.startsWith("trip:") && !!sqlite.query("SELECT 1 FROM event_sources WHERE event_id = ? AND source LIKE 'email:%' LIMIT 1").get(hit.id);
  const DETAILS = new Set(["title", "notes", "location", "who", "travellers"]);
  const changes_fields = timed ? newer : fromOrigin;
  const want: Partial<EventRow> = { title: it.title, date: it.date, end_date: it.end_date, start_time: it.start_time, end_time: it.end_time, who, location: it.location, notes: it.notes, kind: it.kind, travellers: it.travellers };
  const field: Record<string, string> = { who: "who", start_time: "start_time", end_time: "end_time", location: "location", notes: "notes", kind: "kind", title: "title", date: "date", end_date: "end_date", travellers: "travellers" };
  const set: Partial<EventRow> = {};
  for (const [k, v] of Object.entries(want) as [keyof EventRow, any][]) {
    if (!it.given.has(field[k as string]) && k !== "title" && k !== "date") continue;   // a field the item left out is never cleared
    if (v == null || v === (hit as any)[k]) continue;
    const replaces = changes_fields && !(tripOverEmail && DETAILS.has(k as string));
    if (replaces || (hit as any)[k] == null || (hit as any)[k] === "") (set as any)[k] = v;
  }
  if (tripOverEmail && it.notes && hit.notes && !hit.notes.includes(it.notes)) set.notes = `${hit.notes} ${it.notes}`;
  // A cancelled event comes back only when the source that cancelled it sends the same ref again with cancelled: false (a
  // trip's place approved again); a cancellation by another source (the mail that cancelled the booking) still wins.
  const was = hit.status === "cancelled" ? getMeta<{ source: string; ref: string }>(sqlite, `cancelled_by:${hit.id}`) : null;
  const reopen = hit.status === "cancelled" && found!.by === "ref" && it.given.has("cancelled") && !it.cancelled && was?.source === source && was.ref === it.ref;
  if (hit.status === "cancelled" && !reopen) for (const k of Object.keys(set)) delete (set as any)[k];
  if (reopen) { set.status = "active"; sqlite.run("DELETE FROM fc_meta WHERE key = ?", [`cancelled_by:${hit.id}`]); logChange(sqlite, hit.id, nowMs, "added"); }
  // A trip moved by its own source without its last day keeps its length; a last day left on or before the new date is dropped.
  if (set.date !== undefined && set.end_date === undefined && hit.end_date) {
    const shifted = addDays(hit.end_date, Math.round((parseDate(set.date).getTime() - parseDate(hit.date).getTime()) / 86_400_000));
    set.end_date = shifted > set.date ? shifted : null;
  }
  if ((set.end_date ?? hit.end_date) && (set.end_date ?? hit.end_date)! <= (set.date ?? hit.date)) set.end_date = null;
  const moved = set.date !== undefined || set.start_time !== undefined;
  // The event keeps the time of the latest change it took (its own source's, or a booking's newer one).
  const stampChange = (hit.status !== "cancelled" || reopen) && it.changed_at != null && (newer || (fromOrigin && (hit.changed_at == null || it.changed_at > hit.changed_at)));
  let row = hit;
  if (stampChange && !Object.keys(set).length) row = db.update(events).set({ changed_at: it.changed_at, updated_at: stamp(), updated_by: by }).where(eq(events.id, hit.id)).returning().get();
  if (Object.keys(set).length) {
    row = db.update(events).set({ ...set, ...(stampChange ? { changed_at: it.changed_at } : {}), updated_at: stamp(), updated_by: by }).where(eq(events.id, hit.id)).returning().get();
    if (moved) { logChange(sqlite, hit.id, nowMs, "moved", { date: hit.date, time: hit.start_time }); clampTodos(db, row, by); }
    changes.push(["events", hit.id, "update"]);
  }

  // The source's own to-dos: a new one is added; the event's own source may re-date one still open; a closed one stays closed.
  let todosChanged = false;
  if (row.status === "active") for (const t of it.todos) {
    const due = t.due && t.due <= row.date ? t.due : row.date;
    const exists = db.select().from(todos).where(and(eq(todos.event_id, row.id), eq(todos.key, t.key))).get();
    if (exists && !fromOrigin) continue;
    const r = putTodo(db, row.id, { key: t.key, title: t.title, due, show_from: t.show_from && t.show_from <= due ? t.show_from : exists?.show_from && exists.show_from <= due && !t.show_from ? exists.show_from : defaultShowFrom(due, today) }, by);
    if (r === "added" || r === "changed") todosChanged = true;
  }
  const result = moved ? "moved" : Object.keys(set).length ? (joined && !fromOrigin ? "merged" : "updated") : joined ? "merged" : todosChanged ? "updated" : "unchanged";
  return { ref: it.ref, id: hit.id, result };
}

// ---- plan-prep and plan_done ------------------------------------------------------------------------------------------------

/** How far ahead an imported event is planned. */
export const PLAN_HORIZON_DAYS = 90;
/** A plan the agent has not answered is waited for this long before the events are offered again. */
export const PLAN_WAIT_MS = 3 * 3600_000;
export const MAX_OPEN_STEPS = 3;
/** One wake carries at most this many events, soonest first, and stays under Flock's 20,000-character data limit; the rest wait
 *  for the next run. */
export const PLAN_MAX_EVENTS = 15, PLAN_MAX_CHARS = 18_000;
const KEY = /^[a-z0-9-]{1,40}$/;

/** The plan the agent was last woken with; `answeredAt` once plan_done reported on it (an answered plan holds nothing back). */
export type PlanRecord = { planId: string; createdAt: number; answeredAt?: number; events: { ref: string; id: string; basis: string }[] };
/** The plan still waiting for the agent's answer at `nowMs` (younger than PLAN_WAIT_MS, not answered), or null. */
export function openPlan(sqlite: Database, nowMs: number): PlanRecord | null {
  const plan = getMeta<PlanRecord>(sqlite, "plan");
  return plan && !plan.answeredAt && nowMs - plan.createdAt < PLAN_WAIT_MS ? plan : null;
}
/** plan_done reported on the plan: it no longer holds back the next one. */
export function markPlanAnswered(sqlite: Database, plan: PlanRecord, nowMs: number): void {
  setMeta(sqlite, "plan", { ...plan, answeredAt: nowMs } satisfies PlanRecord);
}

/** The events plan-prep offers: imported, active, from today to 90 days ahead, never planned or no longer on the date and time
 *  they were planned for. Typed-in and repeating events never are. */
export function eventsToPlan(cal: Cal): { e: EventRow; change: "new" | "moved" }[] {
  const today = isoDate(cal.now()), last = addDays(today, PLAN_HORIZON_DAYS);
  return cal.kit.db.select().from(events).all()
    .filter((e) => e.imported === 1 && e.status === "active" && !repeats(e) && e.date >= today && e.date <= last)
    .filter((e) => e.planned_at == null || e.plan_basis !== basisOf(e))
    .sort((a, b) => a.date.localeCompare(b.date) || (a.start_time ?? "").localeCompare(b.start_time ?? ""))
    .map((e) => ({ e, change: e.planned_at == null ? "new" as const : "moved" as const }));
}

const labelsOf = (db: Db, eventId: string): string[] => {
  const out: string[] = [];
  for (const s of db.select().from(event_sources).where(eq(event_sources.event_id, eventId)).all().sort((a, b) => a.first_seen_at - b.first_seen_at)) {
    const l = s.label ?? s.source;
    if (!out.includes(l)) out.push(l);
  }
  return out;
};
const stepsOf = (db: Db, eventId: string) => db.select().from(todos).where(eq(todos.event_id, eventId)).all()
  .filter((t) => t.status !== "withdrawn").map((t) => ({ key: t.key, ...(t.kind ? { kind: t.kind } : {}), title: t.title, due: t.due, ...(t.due_time ? { due_time: t.due_time } : {}),
    show_from: t.show_from, closed: t.status !== "open" }));

export const PLAN_MESSAGE = "These Family Calendar events are new or have moved. Decide for each what the family must physically do before it, then report with plan_done, and reply exactly NOTHING_NEW: this run never posts to the family.";
export type Wake = (message: string, data?: unknown) => Promise<{ ok: boolean; reason?: string }>;

/** What the family did with past steps (Calendar Desk's habits): Flock's rows of the app's tasks, with each step's kind and place
 *  from the app's own to-dos. Read once per run; nothing known when Flock does not answer. */
export type Habits = { off: Set<string>; tallied: ReturnType<typeof tally>; places: ReturnType<typeof placeTally> };
/** `steps`: the steps to read kinds and places from (4.0: the store events' steps); 3.6 reads its own to-dos. */
export async function habitsOf(cal: Cal, steps?: { event_id: string; key: string; kind: string | null; place: string | null; status: string }[]): Promise<Habits> {
  const platform = cal.platform();
  const listed = platform ? await platform.tasks.list({ prefix: "event:" }).catch(() => null) : null;
  const rows: TallyRow[] = listed?.ok ? listed.data.tasks : [];
  const kinds = new Map<string, string>(), places = new Map<string, { kind: string; place: string }>(), covered = new Set<string>();
  for (const t of steps ?? cal.kit.db.select().from(todos).all()) {
    const ref = todoRef(t.event_id, t.key);
    if (t.kind) kinds.set(ref, t.kind);
    if (t.kind && t.place) places.set(ref, { kind: t.kind, place: t.place });
    if (t.status === "covered") covered.add(ref);
  }
  const now = cal.now().getTime();
  const tallied = tally(rows, kinds, now, covered);
  return { tallied, places: placeTally(rows, places, now, covered), off: new Set([...tallied].filter(([, v]) => v.state === "off").map(([k]) => k)) };
}
export const typesOf = (sqlite: Database) => getMeta<Record<string, string>>(sqlite, "types") ?? {};

/** One plan-prep run. Nothing to plan, or a plan still waiting for its answer: no wake, no model call. */
export async function planPrep(cal: Cal, wake: Wake): Promise<{ woke: boolean; planId?: string; skipped?: "nothing" | "waiting" }> {
  const { sqlite, db } = cal.kit;
  await readBackTodos(cal);
  await syncTodos(cal);
  let picks = eventsToPlan(cal).slice(0, PLAN_MAX_EVENTS);
  if (!picks.length) return { woke: false, skipped: "nothing" };
  const now = cal.now(), nowMs = now.getTime();
  const open = openPlan(sqlite, nowMs);
  if (open && open.events.some((r) => picks.some((p) => p.e.id === r.id && basisOf(p.e) === r.basis))) return { woke: false, skipped: "waiting" };
  const planId = `p-${nowMs}`, appId = cal.appId ?? "family-calendar";
  const { tallied, places } = await habitsOf(cal);
  const habits: Record<string, { tier: K.Tier; tally: "on" | "off"; facts: string[] }> = {};
  for (const k of [...K.KINDS].sort((a, b) => (a.kind < b.kind ? -1 : 1))) {
    const st = tallied.get(k.kind)?.state;
    if (k.tier !== "judgement" && (st === "on" || st === "off")) habits[k.kind] = { tier: k.tier, tally: st, facts: [] };
  }
  const types = typesOf(sqlite);
  const members = db.select().from(membersTable).all().map((m) => m.name);
  const payloadOf = (list: typeof picks) => ({
    planId, appId, today: isoDate(now), nowLocal: hhmm(now), timezone: timezone(), members, habits,
    events: list.map(({ e, change }, i) => {
      const was = change === "moved" && e.plan_basis ? { date: e.plan_basis.slice(0, 10), start_time: e.plan_basis.length > 10 ? e.plan_basis.slice(11) : null } : undefined;
      const pattern: Record<string, "on" | "off"> = {};
      for (const kind of K.PLACE_KINDS) { const st = placeState(places, kind, K.placeOf(kind, e)); if (st !== "none") pattern[kind] = st; }
      return { ref: `e${i + 1}`, event: `${appId}:${e.id}`, id: e.id, title: e.title, date: e.date, ...(lastDay(e) ? { end_date: lastDay(e) } : {}), start_time: e.start_time, who: e.who, location: e.location, notes: e.notes, kind: e.kind,
        sources: labelsOf(db, e.id), change, ...(types[e.id] ? { type: types[e.id] } : {}), ...(Object.keys(pattern).length ? { pattern } : {}),
        ...(was ? { was } : {}), steps: stepsOf(db, e.id) };
    }),
  });
  let payload = payloadOf(picks);
  while (picks.length > 1 && JSON.stringify(payload, null, 2).length > PLAN_MAX_CHARS) payload = payloadOf(picks = picks.slice(0, -1));
  const r = await wake(PLAN_MESSAGE, payload);
  if (!r?.ok) throw new Error(`the agent was not woken: ${r?.reason ?? "no answer"}`);
  setMeta(sqlite, "plan", { planId, createdAt: nowMs, events: picks.map(({ e }, i) => ({ ref: `e${i + 1}`, id: e.id, basis: basisOf(e) })) } satisfies PlanRecord);
  return { woke: true, planId };
}

export const PLAN_DONE_FIELDS = ["planId", "events"];
export const STEP_FIELDS = ["key", "kind", "title", "due", "due_time", "show_from", "why"];
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The agent's report for a plan (Calendar Desk's plan_events_done rules): each event's type, each step checked against the
 *  kinds table, the family's habits and the dates, then made a to-do; each event reported with a good type marked planned. */
export async function planDone(cal: Cal, p: Record<string, unknown>, by: string): Promise<{ accepted: string[]; refused: { step: string; reason: string }[] } | OpError> {
  // Family Calendar 4.0: the steps go on the store's events (store-prep.ts).
  const store = storeOf(cal.platform());
  if (store) return storePlanDone(cal, store, p);
  const { sqlite, db } = cal.kit;
  const plan = getMeta<PlanRecord>(sqlite, "plan");
  if (typeof p.planId !== "string" || !plan || plan.planId !== p.planId) return refuse("planId is not the plan you were woken with (it was answered by a later plan, or never made): report the plan in your latest wake", 409);
  if (!Array.isArray(p.events)) return refuse("events must be a list of { event: \"e1\", type, steps: [{ key, kind, title, due, due_time?, show_from?, why? }] }");
  const now = cal.now(), today = isoDate(now), nowMs = now.getTime();
  const accepted: { item: string; ref: string }[] = [], refused: { step: string; reason: string }[] = [];
  const seenEvents = new Set<string>();
  const habits = await habitsOf(cal);
  const types = typesOf(sqlite);
  for (const entry of p.events as unknown[]) {
    const evRef = isObject(entry) && typeof entry.event === "string" ? entry.event : "?";
    const pr = plan.events.find((x) => x.ref === evRef);
    if (!pr) { refused.push({ step: evRef, reason: "event is not in this plan" }); continue; }
    if (seenEvents.has(evRef)) { refused.push({ step: evRef, reason: "event listed twice" }); continue; }
    seenEvents.add(evRef);
    const e = db.select().from(events).where(eq(events.id, pr.id)).get();
    if (!e) { refused.push({ step: evRef, reason: "the event is no longer on the calendar" }); continue; }
    const type = (entry as Record<string, unknown>).type as K.EventType;
    if (!K.EVENT_TYPES.includes(type)) { refused.push({ step: evRef, reason: `type must be one of ${K.EVENT_TYPES.join(", ")}` }); continue; }
    const steps = (entry as Record<string, unknown>).steps;
    if (!Array.isArray(steps)) { refused.push({ step: evRef, reason: "steps must be a list (an empty one when nothing is needed)" }); continue; }
    if (steps.length && !K.typeTakesSteps(type)) { refused.push({ step: evRef, reason: `a ${type} gets no steps` }); continue; }
    db.transaction((tx) => {
      const t = tx as unknown as Db;
      if (e.status === "cancelled") {
        for (const s of steps) refused.push({ step: `${evRef}/${isObject(s) && typeof s.key === "string" ? s.key : "?"}`, reason: "the event was cancelled" });
        withdrawTodos(t, e.id, nowMs, by);
      } else {
        const mine = t.select().from(todos).where(eq(todos.event_id, e.id)).all();
        const closed = new Set(mine.filter((x) => x.status !== "open").map((x) => x.key));
        const open = new Set(mine.filter((x) => x.status === "open").map((x) => x.key));
        const prepare = new Set(mine.filter((x) => x.status === "open" && x.kind === "prepare-ahead").map((x) => x.key));
        const seen = new Set<string>();
        for (const s of steps) {
          const key = isObject(s) && typeof s.key === "string" ? s.key : "?";
          const why = stepRefusal(s, e, type, now, seen, closed, open, prepare, habits);
          if (why) { refused.push({ step: `${evRef}/${key}`, reason: why }); continue; }
          const st = s as Record<string, string>;
          const due = st.due, show = st.show_from ? (st.show_from < today ? today : st.show_from) : defaultShowFrom(due, today);
          putTodo(t, e.id, { key, title: st.title.trim(), due, due_time: st.due_time ?? null, show_from: show, why: text(st.why), kind: st.kind, place: K.placeOf(st.kind, e) }, by);
          open.add(key);
          if (st.kind === "prepare-ahead") prepare.add(key);
          accepted.push({ item: `${evRef}/${key}`, ref: todoRef(e.id, key) });
        }
        clampTodos(t, e, by);
      }
      // Every event listed with a type is planned, with no steps too, for the date and time it was offered on (a move since is
      // offered again); its type is kept and shown when it is offered again.
      t.update(events).set({ planned_at: nowMs, plan_basis: pr.basis }).where(eq(events.id, e.id)).run();
      types[e.id] = type;
    });
  }
  setMeta(sqlite, "types", types);
  markPlanAnswered(sqlite, plan, nowMs);
  markTripOffers(cal);
  const { covered } = await syncTodos(cal);
  return { accepted: accepted.map((a) => (covered.has(a.ref) ? `${a.item} covered by a TODO` : a.item)), refused };
}

/** Why the step's kind is unusable for the event (Calendar Desk's kindRefusal), or null. */
function kindRefusal(s: Record<string, unknown>, e: EventRow, type: K.EventType, prepare: Set<string>, h: Habits): string | null {
  const spec = typeof s.kind === "string" ? K.kindSpec(s.kind) : undefined;
  if (!spec) return `kind must be one of ${K.KINDS.map((x) => x.kind).join(", ")}`;
  if (!spec.types.includes(type)) return `${spec.kind} does not fit ${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;
  if (spec.kind === "cab-local" && !e.location?.trim()) return "cab-local needs the event's location";
  if (spec.kind === "prepare-ahead" && [...prepare].some((k) => k !== s.key)) return "at most one prepare-ahead per meeting";
  // The place before the kind: two skips here refuse it here; a done here lifts a switch-off earned elsewhere.
  const here = placeState(h.places, spec.kind, K.placeOf(spec.kind, e));
  if (here === "off") return `the family dismissed the last two ${spec.kind} steps for this place`;
  if (here !== "on" && h.off.has(spec.kind)) return `the family dismissed the last two ${spec.kind} steps`;
  return null;
}

export function stepRefusal(s: unknown, e: EventRow, type: K.EventType, now: Date, seen: Set<string>, closed: Set<string>, open: Set<string>, prepare: Set<string>, h: Habits): string | null {
  const today = isoDate(now);
  if (!isObject(s)) return "a step must be an object: { key, kind, title, due, due_time?, show_from?, why? }";
  const bad = Object.keys(s).filter((k) => !STEP_FIELDS.includes(k) && s[k] !== undefined);
  if (bad.length) return `${bad.join(", ")} is not a field of a step (${STEP_FIELDS.join(", ")})`;
  if (typeof s.key !== "string" || !KEY.test(s.key)) return "key must be lowercase letters, digits and hyphens, at most 40";
  if (seen.has(s.key)) return `key ${s.key} is used twice`;
  seen.add(s.key);
  if (closed.has(s.key)) return `step ${s.key} was already done, dismissed, covered or taken back: it is never made again`;
  const kindWhy = kindRefusal(s, e, type, prepare, h);
  if (kindWhy) return kindWhy;
  if (!text(s.title)) return "title is required";
  if (String(s.title).length > 200) return "title is longer than 200 characters";
  if (!realDate(s.due)) return "due must be a real date, YYYY-MM-DD";
  if (s.due_time != null && (typeof s.due_time !== "string" || !HM.test(s.due_time))) return "due_time must be HH:MM";
  if ((s.due as string) < today) return `due (${s.due}) is before today (${today})`;
  if (s.show_from != null && !realDate(s.show_from)) return "show_from must be a real date, YYYY-MM-DD";
  if (s.show_from != null && (s.show_from as string) > (s.due as string)) return "show_from is after its due date";
  if (s.due_time && s.due === today && (s.due_time as string) <= hhmm(now)) return "it is already past";
  if ((s.due as string) > e.date) return `due (${s.due}) is after the event (${e.date})`;
  if (s.due_time && s.due === e.date && e.start_time && (s.due_time as string) > e.start_time) return "it is due after its event";
  if (s.why != null && typeof s.why !== "string") return "why must be text";
  if (!open.has(s.key) && open.size >= MAX_OPEN_STEPS) return `the event already has ${open.size} open steps (at most ${MAX_OPEN_STEPS})`;
  return null;
}

// ---- brief ------------------------------------------------------------------------------------------------------------------

export const BRIEF_FIELDS = ["kind"];

/** When an event is over, as a local "YYYY-MM-DDTHH:MM": its last day (end_date, else date) at its end_time, or the end of that
 *  day when it has none; a one-date event whose end_time is before its start_time ends the next morning (an overnight train).
 *  A repeating event is never over. */
export function endsAt(e: { date: string; end_date?: string | null; start_time: string | null; end_time: string | null; repeat?: string | null }): string | null {
  if (e.repeat && e.repeat !== "none") return null;
  const last = e.end_date && e.end_date > e.date ? e.end_date : e.date;
  if (!e.end_time) return `${last}T24:00`;
  const overnight = last === e.date && !!e.start_time && toMin(e.end_time) < toMin(e.start_time);
  return `${overnight ? addDays(last, 1) : last}T${e.end_time}`;
}
/** True when the event ended before `nowLocal` ("YYYY-MM-DDTHH:MM", the household's local time). */
export const endedBefore = (e: Parameters<typeof endsAt>[0], nowLocal: string): boolean => { const end = endsAt(e); return end != null && end < nowLocal; };

/** The day's events (and, in the morning, the to-dos showing) for the family's morning or evening brief, with what imports added, moved or cancelled since the
 *  last brief of either kind; the call moves that mark on. */
export function brief(cal: Cal, p: Record<string, unknown>): Record<string, unknown> | OpError | Promise<Record<string, unknown> | OpError> {
  if (p.kind !== "morning" && p.kind !== "evening") return refuse("kind must be \"morning\" (today) or \"evening\" (tomorrow)");
  // Family Calendar 4.0 reads the day from Flock's event store (store-reads.ts).
  const store = storeOf(cal.platform());
  if (store) return storeBrief(cal, store, p.kind);
  const { db, sqlite } = cal.kit;
  const now = cal.now(), today = isoDate(now);
  const day = p.kind === "morning" ? today : addDays(today, 1);
  const all = realEvents(db);
  const byId = new Map(all.map((e) => [e.id, e]));
  const openTodos = db.select().from(todos).where(eq(todos.status, "open")).all().filter((t) => byId.get(t.event_id)?.status === "active");
  const onDay = all.filter((e) => occurrences(e, day, day).length)
    .sort((a, b) => (a.start_time ?? "").localeCompare(b.start_time ?? "") || a.title.localeCompare(b.title))
    .map((e) => {
      const mine = openTodos.filter((t) => t.event_id === e.id).sort((a, b) => a.due.localeCompare(b.due));
      // An event over several days is on each of them: it says its first and last day.
      return { id: e.id, title: e.title, ...(lastDay(e) ? { date: e.date } : {}), end_date: lastDay(e), start_time: e.start_time, end_time: e.end_time, who: e.who, location: e.location, notes: e.notes, kind: e.kind, status: e.status,
        sources: labelsOf(db, e.id), added_by: e.added_by, todos: { open: mine.length, titles: mine.map((t) => t.title) } };
    });

  const mark = getMeta<number>(sqlite, "brief_mark") ?? 0;
  const log = sqlite.query("SELECT event_id, at, change, was_date FROM fc_log WHERE at > ? ORDER BY seq").all(mark) as { event_id: string; at: number; change: string; was_date: string | null }[];
  const fresh = new Set(log.filter((l) => l.change === "added").map((l) => l.event_id));
  // An event already over is not news (live 2026-12-06: the 9 pm brief named a train that had arrived that morning).
  const nowLocal = `${today}T${hhmm(now)}`;
  const news = [...fresh].map((id) => byId.get(id)).filter((e): e is EventRow => !!e && e.status === "active" && !endedBefore(e, nowLocal))
    .map((e) => ({ id: e.id, title: e.title, date: e.date, sources: labelsOf(db, e.id) }));
  const changed: { id: string; title: string; date: string; status: "cancelled" | "moved"; was?: string }[] = [];
  for (const id of new Set(log.filter((l) => l.change !== "added" && !fresh.has(l.event_id)).map((l) => l.event_id))) {
    const e = byId.get(id);
    if (!e) continue;
    if (e.status === "cancelled") { changed.push({ id, title: e.title, date: e.date, status: "cancelled" }); continue; }
    const first = log.find((l) => l.event_id === id && l.change === "moved");
    if (first?.was_date && first.was_date !== e.date) changed.push({ id, title: e.title, date: e.date, status: "moved", was: first.was_date });
  }

  // The morning's "To do": the to-dos already showing. The evening names none (owner 2026-12-06: a to-do is its own reminder,
  // so the evening one would be a reminder for a reminder); the list stays, empty, so a reader of either kind sees one shape.
  const due = (p.kind === "morning" ? openTodos.filter((t) => t.show_from <= today) : [])
    .sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title))
    .map((t) => ({ title: t.title, due: t.due, event: byId.get(t.event_id)!.title }));
  setMeta(sqlite, "brief_mark", now.getTime());
  return { day, timezone: timezone(), events: onDay, changed, new: news, todos_due: due };
}

// ---- The page's view of the extras ------------------------------------------------------------------------------------------

/** Per event: its source labels and its to-dos (open and done), for the pages. */
type TodoView = { key: string; title: string; due: string; show_from: string; done: boolean; note?: string };
export function extras(db: Db): Record<string, { sources: string[]; todos: TodoView[] }> {
  const out: Record<string, { sources: string[]; todos: TodoView[] }> = {};
  const at = (id: string) => (out[id] ??= { sources: [], todos: [] });
  for (const s of db.select().from(event_sources).all().sort((a, b) => a.first_seen_at - b.first_seen_at)) {
    const l = s.label ?? s.source;
    if (!at(s.event_id).sources.includes(l)) at(s.event_id).sources.push(l);
  }
  for (const t of db.select().from(todos).all().sort((a, b) => a.due.localeCompare(b.due))) {
    if (t.status === "withdrawn") continue;
    at(t.event_id).todos.push({ key: t.key, title: t.title, due: t.due, show_from: t.show_from, done: t.status === "done", ...(t.done_note ? { note: t.done_note } : {}) });
  }
  return out;
}

/** "Skating class: tomorrow, 4 pm to 5:30 pm, Rink. Lakshmi drops": what a nudge says. */
export function eventLine(e: { title: string; start_time: string | null; end_time: string | null; location: string | null; notes: string | null; date?: string; repeat?: string | null; end_date?: string | null }, date: string, today: string, prefix?: string): string {
  // An event over several days says its last: "Goa trip: today to Wed Dec 23".
  const last = e.date && lastDay({ date: e.date, repeat: e.repeat, end_date: e.end_date });
  const day = (prefix ?? (date === today ? "today" : date === addDays(today, 1) ? "tomorrow" : `on ${weekday(date)} ${shortDate(date)}`)) + (last && !prefix ? ` to ${weekday(last)} ${shortDate(last)}` : "");
  const time = e.start_time ? `, ${clock12(e.start_time)}${e.end_time ? ` to ${clock12(e.end_time)}` : ""}` : "";
  return [`${e.title}: ${day}${time}${e.location ? `, ${e.location}` : ""}`, e.notes].filter(Boolean).join(". ");
}
export { nextOccurrence };

// ---- Trip offers ------------------------------------------------------------------------------------------------------------
// After plan_done types an event `journey` or `stay`, travel no trip covers gets an offer of a trip dashboard (the internal
// `trip_offers` table): the trip-offer routine (routines.ts) has the agent ask the family once, in a wake of its own, and the
// answer is stored here. Plan-prep itself never asks.

/** `void`: withdrawn before it was sent (its travel is now covered by a trip, cancelled or gone); never woken, never answered. */
export type TripOfferState = "due" | "asked" | "yes" | "no" | "void";
type TripOfferRow = { id: string; event_ids: string; first_date: string; last_date: string; title_line: string; state: TripOfferState; asked_at: number | null; answered_at: number | null };
type Clocked = { kit: KitLike; now: () => Date };
const TRAVEL_TYPES = new Set(["journey", "stay"]);
/** Travel this many days apart or closer is one trip: one offer. */
export const TRIP_GROUP_DAYS = 3;
const endOf = (e: EventRow) => lastDay(e) ?? e.date;
const dayMonth = (date: string) => { const [m, d] = shortDate(date).split(" "); return `${d} ${m}`; };
const overlaps = (e: EventRow, [from, to]: [string, string]) => e.date <= to && endOf(e) >= from;
const byStart = (a: EventRow, b: EventRow) => (a.date === b.date ? (a.start_time ?? "").localeCompare(b.start_time ?? "") : a.date.localeCompare(b.date));

/** The offer's line, exactly as the family reads it: the first journey's word and the trip's town (tripDestination), else the stay's place. */
export function tripOfferLine(group: { e: EventRow; type: string }[]): string {
  const journey = group.find((g) => g.type === "journey");
  if (journey) {
    const first = journey.e.title.trim().split(/\s+/)[0].toLowerCase();
    const word = first === "flight" || first === "train" ? first : "trip";
    // The trip's town (a stay's address first, never home), else the words after "to".
    const to = tripDestination(group.map((g) => g.e), Object.fromEntries(group.map((g) => [g.e.id, g.type])))
      ?? /\bto\s+([^,(]+)/i.exec(journey.e.title)?.[1]?.trim();
    return `Your ${word}${to ? ` to ${to}` : ""} on ${dayMonth(journey.e.date)} is on the calendar. Want a trip dashboard for it?`;
  }
  const stay = group[0].e;
  const place = /^stay at\s+([^,(]+)/i.exec(stay.title.trim())?.[1]?.trim() || text(stay.location) || stay.title.trim();
  return `Your stay at ${place} on ${dayMonth(stay.date)} is on the calendar. Want a trip dashboard for it?`;
}

/** What decides whether travel is still to offer, read once: the plan's types, every event, and each trip's span (its active
 *  `trip:` events' first date to last day, one day either side). `uncovered(e)`: typed `journey` or `stay`, active, not over,
 *  with no `trip:` source and no day inside a trip's span. */
/** What travelState reads: every event, and each event's sources (only `trip:` ones count). 3.6 reads its own tables; 4.0 the
 *  store (store-prep.ts storeTravel). */
export type TravelSnap = { all: EventRow[]; sources: { event_id: string; source: string }[] };
export const tableTravel = (cal: Clocked): TravelSnap => ({ all: cal.kit.db.select().from(events).all(), sources: cal.kit.db.select().from(event_sources).all() });

function travelState(cal: Clocked, snap: TravelSnap = tableTravel(cal)) {
  const { sqlite } = cal.kit;
  const types = typesOf(sqlite), today = isoDate(cal.now());
  const all = snap.all;
  const byId = new Map(all.map((e) => [e.id, e]));
  const tripEvents = new Map<string, Set<string>>(), tripSourced = new Set<string>();
  for (const s of snap.sources) {
    if (!s.source.startsWith("trip:")) continue;
    tripSourced.add(s.event_id);
    if (!tripEvents.has(s.source)) tripEvents.set(s.source, new Set());
    tripEvents.get(s.source)!.add(s.event_id);
  }
  const spans: [string, string][] = [];
  for (const ids of tripEvents.values()) {
    const list = [...ids].map((id) => byId.get(id)).filter((e): e is EventRow => !!e && e.status !== "cancelled");
    if (!list.length) continue;
    spans.push([addDays(list.map((e) => e.date).sort()[0], -1), addDays(list.map(endOf).sort().at(-1)!, 1)]);
  }
  const uncovered = (e: EventRow | undefined): e is EventRow => !!e && TRAVEL_TYPES.has(types[e.id]) && e.status !== "cancelled" && endOf(e) >= today
    && !tripSourced.has(e.id) && !spans.some((s) => overlaps(e, s));
  const grouped = (list: EventRow[]) => list.map((e) => ({ e, type: types[e.id] }));
  return { all, byId, uncovered, grouped };
}

/** Writes an offer's events, dates and line again (its travel grew or shrank). */
function rewriteOffer(sqlite: Database, id: string, g: { e: EventRow; type: string }[]) {
  sqlite.run("UPDATE trip_offers SET event_ids = ?, first_date = ?, last_date = ?, title_line = ? WHERE id = ?",
    [JSON.stringify(g.map((x) => x.e.id)), g[0].e.date, g.map((x) => endOf(x.e)).sort().at(-1)!, tripOfferLine(g), id]);
}

/** Marks the travel no trip covers as offers due (at the end of plan_done), and answers how many offers it made. Uncovered
 *  travel (travelState) within 3 days of each other (a chain: out, stay, back) is one offer; a lone flight or train is one too.
 *  An event in any offer is never offered again. Travel within 3 days of an existing offer's dates is that trip: it joins the
 *  offer while it is still due, and is never offered on its own once the family was asked (answered or not). */
export function markTripOffers(cal: Clocked, snap?: TravelSnap): number {
  const { sqlite } = cal.kit;
  const { all, byId, uncovered, grouped } = travelState(cal, snap);
  const offers = sqlite.query("SELECT * FROM trip_offers ORDER BY first_date, rowid").all() as TripOfferRow[];
  const offered = new Set(offers.flatMap((o) => idsOf(o.event_ids)));
  const open = all.filter((e) => !offered.has(e.id) && uncovered(e)).sort(byStart);
  // An existing offer's trip, as it grows: its events and its span, widened by the grouping days.
  const trips = offers.map((o) => ({ o, list: idsOf(o.event_ids).map((id) => byId.get(id)).filter((e): e is EventRow => !!e), first: o.first_date, last: o.last_date, grew: false }));
  const fresh: EventRow[] = [];
  for (const e of open) {
    const t = trips.find((x) => overlaps(e, [addDays(x.first, -TRIP_GROUP_DAYS), addDays(x.last, TRIP_GROUP_DAYS)]));
    if (!t) { fresh.push(e); continue; }
    if (t.o.state !== "due") continue;   // the family was asked about this trip already
    t.list.push(e); t.grew = true;
    if (e.date < t.first) t.first = e.date;
    if (endOf(e) > t.last) t.last = endOf(e);
  }
  for (const t of trips) if (t.grew) rewriteOffer(sqlite, t.o.id, grouped(t.list.sort(byStart)));
  const groups: EventRow[][] = [];
  let last = "";
  for (const e of fresh) {
    const g = groups.at(-1);
    if (g && e.date <= addDays(last, TRIP_GROUP_DAYS)) { g.push(e); if (endOf(e) > last) last = endOf(e); }
    else { groups.push([e]); last = endOf(e); }
  }
  for (const g of groups)
    sqlite.run("INSERT INTO trip_offers (id, event_ids, first_date, last_date, title_line, state) VALUES (?, ?, ?, ?, ?, 'due')",
      [crypto.randomUUID(), JSON.stringify(g.map((e) => e.id)), g[0].date, g.map(endOf).sort().at(-1)!, tripOfferLine(grouped(g))]);
  return groups.length;
}

/** The offers to send now, checked again first (a trip push, a cancel or a removal may have landed since plan_done): an offer
 *  whose travel is all covered, cancelled, over or gone is withdrawn (`void`, never sent); one partly so keeps the rest, with
 *  its dates and line made again. */
export function tripOffersDue(cal: Clocked, snap?: TravelSnap): TripOfferRow[] {
  const { sqlite } = cal.kit;
  const due = sqlite.query("SELECT * FROM trip_offers WHERE state = 'due' ORDER BY first_date, rowid").all() as TripOfferRow[];
  if (!due.length) return [];
  const { byId, uncovered, grouped } = travelState(cal, snap);
  const out: TripOfferRow[] = [];
  for (const o of due) {
    const ids = idsOf(o.event_ids), keep = ids.map((id) => byId.get(id)).filter(uncovered).sort(byStart);
    if (!keep.length) { sqlite.run("UPDATE trip_offers SET state = 'void' WHERE id = ? AND state = 'due'", [o.id]); continue; }
    if (keep.length !== ids.length) rewriteOffer(sqlite, o.id, grouped(keep));
    out.push(sqlite.query("SELECT * FROM trip_offers WHERE id = ?").get(o.id) as TripOfferRow);
  }
  return out;
}
export const markTripOfferAsked = (sqlite: Database, ids: string[], at: number) => {
  for (const id of ids) sqlite.run("UPDATE trip_offers SET state = 'asked', asked_at = ? WHERE id = ? AND state = 'due'", [at, id]);
};
const offerOf = (sqlite: Database, id: unknown): TripOfferRow | null =>
  typeof id === "string" ? (sqlite.query("SELECT * FROM trip_offers WHERE id = ?").get(id) as TripOfferRow | null) : null;

export const TRIP_OFFER_ANSWER_FIELDS = ["offer_id", "answer"];
/** The family's answer to an offer, stored once: yes or no (Not now). A second answer is refused. */
export function tripOfferAnswer(cal: Cal, p: Record<string, unknown>): { offer_id: string; state: TripOfferState; next?: string } | OpError {
  const o = offerOf(cal.kit.sqlite, p.offer_id);
  if (!o) return refuse("offer_id is not an offer of this calendar: use an offer_id from trip_offers", 404);
  if (p.answer !== "yes" && p.answer !== "no") return refuse("answer must be \"yes\" or \"no\" (Not now, or anything that is not a yes, is no)");
  if (o.state === "yes" || o.state === "no") return refuse(`this offer was already answered ${o.state}: an answer is final`, 409);
  if (o.state === "void") return refuse("this offer was withdrawn before it was sent (its travel is now covered by a trip, or cancelled): nothing to answer", 409);
  cal.kit.sqlite.run("UPDATE trip_offers SET state = ?, answered_at = ? WHERE id = ?", [p.answer, cal.now().getTime(), o.id]);
  // Live run 5: after yes, Butler said the trips were "being set up" and made nothing for 13 minutes. The answer is the next step.
  return p.answer === "yes" ? { offer_id: o.id, state: "yes", next: TRIP_OFFER_NEXT } : { offer_id: o.id, state: p.answer };
}
export const TRIP_OFFER_NEXT = 'Now make its trip app: member_choose_help { app: "trip-planner", new_copy: true, name: "<trip name>" } in this chat. Say nothing about it until the app\'s setup asks.';

/** An event's passengers, as its ticket named them: [] when none were said. */
const travellersOf = (e: { travellers?: string | null }): string[] => {
  try { const t = e.travellers ? JSON.parse(e.travellers) : []; return Array.isArray(t) ? t.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};

export const GET_BOOKING_TRAVELLERS_FIELDS = ["refs"];
/** A booking's passengers as its ticket named them, found by any of its references (a PNR, a confirmation number) on an
 *  event's sources, any case or spacing; the first active event that has passengers. For the trip app's add_booking: its
 *  travellers come from the ticket, never a guess (live run 5). Read only. */
export function getBookingTravellers(cal: Cal, p: Record<string, unknown>): { travellers: string[]; event_id?: string; title?: string } | OpError | Promise<{ travellers: string[]; event_id?: string; title?: string }> {
  const refs = Array.isArray(p.refs) ? p.refs.filter((x): x is string => typeof x === "string" && !!x.trim()).map(norm) : null;
  if (!refs?.length) return refuse("refs must be a list of booking references (a PNR, a confirmation number)");
  const store = storeOf(cal.platform());
  if (store) return storeBookingTravellers(cal, store, refs);
  const { db } = cal.kit;
  for (const s of db.select().from(event_sources).all()) {
    let match: string[] = [];
    try { const m = s.match ? JSON.parse(s.match) : []; if (Array.isArray(m)) match = m.filter((x): x is string => typeof x === "string"); } catch { /* none */ }
    if (!match.some((m) => refs.includes(norm(m)))) continue;
    const e = db.select().from(events).where(eq(events.id, s.event_id)).get();
    if (!e || e.status === "cancelled") continue;
    const travellers = travellersOf(e);
    if (travellers.length) return { travellers, event_id: e.id, title: e.title };
  }
  return { travellers: [] };
}

/** The offers the family was asked about (asked, or answered yes), with their ids: the answer may come in another chat than
 *  the wake that asked, and `trip_offer_answer` and `trip_offer_events` take the id. */
export function tripOffers(cal: Cal) {
  const rows = cal.kit.sqlite.query("SELECT * FROM trip_offers WHERE state IN ('asked', 'yes') ORDER BY first_date, rowid").all() as TripOfferRow[];
  return { offers: rows.map((o) => ({ offer_id: o.id, state: o.state, line: o.title_line, first_date: o.first_date, last_date: o.last_date })) };
}

export const TRIP_OFFER_EVENTS_FIELDS = ["offer_id"];
/** The offer's events, to build the trip from: times, places, type, and each source with its match ids (PNR, flight number). */
export function tripOfferEvents(cal: Cal, p: Record<string, unknown>) {
  const { sqlite, db } = cal.kit;
  const o = offerOf(sqlite, p.offer_id);
  if (!o) return refuse("offer_id is not an offer of this calendar: use an offer_id from trip_offers", 404);
  const store = storeOf(cal.platform());
  if (store) return storeTripOfferEvents(cal, store, o);
  const types = typesOf(sqlite);
  let ids: string[] = [];
  try { ids = JSON.parse(o.event_ids); } catch { /* none */ }
  const own = ids.map((id) => db.select().from(events).where(eq(events.id, id)).get()).filter((e): e is EventRow => !!e);
  // Travel that came after the family was asked never joins the offer (markTripOffers), but it is this trip: active travel
  // within the grouping days of the offer's dates, in no offer and no trip, comes with it (the train back, a stay booked later).
  const offered = new Set((sqlite.query("SELECT event_ids FROM trip_offers").all() as { event_ids: string }[]).flatMap((r) => idsOf(r.event_ids)));
  const tripSourced = new Set(db.select().from(event_sources).all().filter((s) => s.source.startsWith("trip:")).map((s) => s.event_id));
  const span: [string, string] = [addDays(o.first_date, -TRIP_GROUP_DAYS), addDays(o.last_date, TRIP_GROUP_DAYS)];
  const later = db.select().from(events).all().filter((e) => !offered.has(e.id) && !tripSourced.has(e.id) && TRAVEL_TYPES.has(types[e.id])
    && e.status !== "cancelled" && overlaps(e, span));
  const list = [...own, ...later].sort(byStart);
  return {
    offer_id: o.id, state: o.state, line: o.title_line,
    events: list.map((e) => ({
      id: e.id, title: e.title, type: types[e.id] ?? null, date: e.date, end_date: lastDay(e), start_time: e.start_time, end_time: e.end_time,
      location: e.location, who: e.who, notes: e.notes, status: e.status, travellers: travellersOf(e),
      // When the event's latest change happened, as its source said (a mail's sent time): add_booking takes it as changed_at.
      changed_at: e.changed_at != null ? new Date(e.changed_at).toISOString() : null,
      sources: db.select().from(event_sources).where(eq(event_sources.event_id, e.id)).all().map((s) => {
        let match: string[] = [];
        try { const m = s.match ? JSON.parse(s.match) : []; if (Array.isArray(m)) match = m.filter((x): x is string => typeof x === "string"); } catch { /* none */ }
        return { source: s.source, label: s.label, match };
      }),
    })),
  };
}
