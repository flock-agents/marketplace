// The Private Calendar (3.0) writes what it reads from Google into Flock's central event store (platform.events), where
// every calendar reads from (spec "Central event store and prep in Flock core", step 3). Nothing is written back to Google.
//
// - Each read puts every Google event it saw, by ref google:<account>:<Google key>, with no reminder (Google reminds
//   itself). Only a changed event is put again (300 writes an hour per app). One Google confirmed deleted is cancelled.
// - The first start on 3.0 moves the app's own rows (Google and the PA's own events) into the store, and hands its
//   planning steps over with adoptSteps: open to-dos are re-pointed to the store, closed ones come across closed.
// - Flock prepares the events (3.2). prepInCore() says it has started to: the steps are then handed over once more.
//
// A Flock with no event store (platform.events missing) gets none of this: the app works as 2.x did.
import { createHash } from "node:crypto";
import type { PlatformContext } from "@flock/app-sdk";
import { _db as db, getCursor, setCursor, getEvent, getEventNote, type EventRow } from "./store";
import { ymd } from "./events";

type Res<T> = { ok: true; data: T } | { ok: false; code?: string; message?: string; reason?: string };
/** One step as adoptSteps takes it (contract E). */
export interface AdoptStep { key: string; kind: string; title: string; due_date?: string; due_time?: string; status: "open" | "done" | "dismissed"; todo?: { source_ref: string } }
/** What this app needs of platform.events. prepInCore and adoptSteps come in a later Flock than put and cancel. */
interface StoreEvents {
  put(item: Record<string, unknown>): Promise<Res<{ id: string }>>;
  cancel(req: { ref: string; sourceAt?: string | null }): Promise<Res<{ id: string | null; result: string }>>;
  prepInCore?: () => Promise<unknown>;
  adoptSteps?: (eventId: string, steps: AdoptStep[]) => Promise<unknown>;
}

/** The platform's event store, or null on a Flock without one. */
export function storeEvents(platform: PlatformContext): StoreEvents | null {
  const ev = (platform as unknown as { events?: Partial<StoreEvents> }).events;
  return ev && typeof ev.put === "function" && typeof ev.cancel === "function" ? (ev as StoreEvents) : null;
}

// ── prep in core ──────────────────────────────────────────────────────────────────────────

const PREP_CACHE_MS = 5 * 60_000;
let prepCache = new WeakMap<object, { at: number; value: boolean }>();

/** True once Flock runs prep for this app's owner. Missing, failing or anything but a clear yes is false. Asked at
 *  most every 5 minutes. */
export async function prepInCore(platform: PlatformContext, now = Date.now()): Promise<boolean> {
  const ev = (platform as unknown as { events?: StoreEvents }).events;
  if (!ev || typeof ev.prepInCore !== "function") return false;
  const hit = prepCache.get(ev);
  if (hit && now - hit.at < PREP_CACHE_MS) return hit.value;
  let value = false;
  try {
    const r = (await ev.prepInCore()) as any;
    value = r === true || (r?.ok === true && (r.data === true || r.data?.core === true));
  } catch { value = false; }
  prepCache.set(ev, { at: now, value });
  return value;
}

// ── writing events ────────────────────────────────────────────────────────────────────────

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s);
const pad2 = (n: number) => String(n).padStart(2, "0");
const hm = (ms: number) => { const d = new Date(ms); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const MAX_DETAILS_BYTES = 4000;

/** The store's ref for a row: a Google row by its account and Google key (the store cannot name the account in the
 *  source, so the ref does); a PA's own row by its own key (flock:<uuid>). At most 200 characters. */
export function storeRef(e: Pick<EventRow, "source" | "accountId" | "eventKey">): string {
  const ref = e.source === "google" ? `google:${e.accountId}:${e.eventKey}` : e.eventKey;
  return ref.length <= 200 ? ref : `google:${createHash("sha1").update(ref).digest("hex")}`;
}

/** The event as the store takes it. A Google event: a meeting when timed, else an event, and no reminder. A PA's own
 *  event leaves kind and reminder to Flock (its default reminder for a timed one). */
export function itemOf(e: EventRow): Record<string, unknown> {
  const google = e.source === "google";
  const timed = !e.allDay && e.startAt != null;
  const endDay = timed && e.endAt != null ? ymd(new Date(e.endAt)) : null;
  const details: Record<string, unknown> = {};
  if (google) {
    if (e.meetLink) details.meetLink = clip(e.meetLink, 300);
    if (e.guests?.length) details.guests = e.guests.slice(0, 30).map((g) => clip(g.name ? `${g.name} <${g.email}>` : g.email, 120));
    if (e.guestSummary) details.guestSummary = clip(e.guestSummary, 300);
  }
  // What the person said to do or raise at it: Flock's meeting prep note carries it word for word.
  const note = getEventNote(e.accountId, e.eventKey)?.note;
  if (note) details.my_note = clip(note, 1500);
  if (Buffer.byteLength(JSON.stringify(details)) > MAX_DETAILS_BYTES) delete details.guests;
  return {
    ref: storeRef(e),
    ...(google ? { kind: timed ? "meeting" : "event" } : {}),
    title: clip(e.title, 200),
    date: e.localDate,
    endDate: google ? (endDay && endDay > e.localDate ? endDay : null) : (e.endDate ?? null),
    startTime: timed ? hm(e.startAt!) : null,
    endTime: timed && e.endAt != null ? hm(e.endAt) : null,
    location: e.location ? clip(e.location, 200) : null,
    notes: e.description ? clip(e.description, 2000) : null,
    ...(Object.keys(details).length ? { details } : {}),
    ...(google ? {} : { people: e.people.filter((p) => p.trim()).map((p) => clip(p, 100)).slice(0, 30), refs: e.refs.filter((r) => r.trim() && r.length <= 80).slice(0, 10) }),
    status: e.status === "cancelled" ? "cancelled" : "booked",
    ...(google ? { reminderMinutes: null } : {}),
    label: google ? "Google Calendar" : "Calendar Desk",
  };
}

const hashOf = (item: Record<string, unknown>) => createHash("sha1").update(JSON.stringify(item)).digest("hex");
type Pushed = { hash: string; event_id: string | null; cancelled: number };
const pushedRow = (accountId: string, eventKey: string) =>
  db.query("SELECT hash, event_id, cancelled FROM store_pushed WHERE account_id = ? AND event_key = ?").get(accountId, eventKey) as Pushed | null;
function recordPush(accountId: string, eventKey: string, hash: string, eventId: string | null, at: number): void {
  db.query(`INSERT INTO store_pushed (account_id, event_key, hash, event_id, pushed_at, cancelled) VALUES (?, ?, ?, ?, ?, 0)
    ON CONFLICT(account_id, event_key) DO UPDATE SET hash = excluded.hash, event_id = COALESCE(excluded.event_id, store_pushed.event_id), pushed_at = excluded.pushed_at, cancelled = 0`)
    .run(accountId, eventKey, hash, eventId, at);
}

/** Codes after which no other write in this pass can do better (the next pass tries again). */
const STOP_CODES = new Set(["rate_limited", "unavailable", "not_declared", "no_owner"]);
export interface PushResult { put: number; failed: number; stopped: boolean }

/** Puts each row the store does not hold as it is now. A row the store refused as bad is remembered, so it is not sent
 *  again until it changes; any other refusal leaves it for the next pass, and one that would refuse every write stops. */
export async function pushRows(platform: PlatformContext, rows: EventRow[], now: Date): Promise<PushResult> {
  const out: PushResult = { put: 0, failed: 0, stopped: false };
  const ev = storeEvents(platform);
  if (!ev) return out;
  for (const e of rows) {
    const item = itemOf(e);
    const hash = hashOf(item);
    const had = pushedRow(e.accountId, e.eventKey);
    if (had && had.hash === hash && !had.cancelled) continue;
    let r: Res<{ id: string }>;
    try { r = await ev.put({ ...item, sourceAt: now.toISOString() }); }
    catch (err: any) { r = { ok: false, code: "unavailable", message: err?.message ?? String(err) }; }
    if (r.ok) { recordPush(e.accountId, e.eventKey, hash, r.data.id, now.getTime()); out.put++; continue; }
    out.failed++;
    console.warn(`[calendar-desk] event store refused ${item.ref}: ${r.code ?? ""} ${r.message ?? r.reason ?? ""}`);
    if (r.code === "bad_request") { recordPush(e.accountId, e.eventKey, hash, null, now.getTime()); continue; }
    if (!r.code || STOP_CODES.has(r.code)) { out.stopped = true; break; }
  }
  return out;
}

/** Cancels in the store each event this account put that Google confirmed deleted (missing_confirmed), once. */
export async function cancelGone(platform: PlatformContext, accountId: string, now: Date): Promise<number> {
  const ev = storeEvents(platform);
  if (!ev) return 0;
  const gone = db.query(`SELECT p.event_key FROM store_pushed p JOIN events e ON e.account_id = p.account_id AND e.event_key = p.event_key
    WHERE p.account_id = ? AND p.cancelled = 0 AND p.event_id IS NOT NULL AND e.source = 'google' AND e.missing_confirmed = 1`).all(accountId) as { event_key: string }[];
  let n = 0;
  for (const { event_key } of gone) {
    const ref = storeRef({ source: "google", accountId, eventKey: event_key });
    let r: Res<{ id: string | null; result: string }>;
    try { r = await ev.cancel({ ref, sourceAt: now.toISOString() }); }
    catch (err: any) { r = { ok: false, code: "unavailable", message: err?.message ?? String(err) }; }
    if (!r.ok) { console.warn(`[calendar-desk] event store did not cancel ${ref}: ${r.code ?? ""} ${r.message ?? r.reason ?? ""}`); break; }
    db.query("UPDATE store_pushed SET cancelled = 1 WHERE account_id = ? AND event_key = ?").run(accountId, event_key);
    n++;
  }
  return n;
}

/** After a read: the account's Google events still shown are put, the deleted ones cancelled. Never throws. */
export async function writeAccountToStore(platform: PlatformContext, accountId: string, now: Date): Promise<void> {
  if (!storeEvents(platform)) return;
  try {
    const rows = (db.query("SELECT event_key FROM events WHERE account_id = ? AND source = 'google' AND missing_since IS NULL AND local_date >= ? ORDER BY local_date, start_at")
      .all(accountId, ymd(now)) as { event_key: string }[]).map((r) => getEvent(accountId, r.event_key)).filter((e): e is EventRow => !!e);
    const r = await pushRows(platform, rows, now);
    if (!r.stopped) await cancelGone(platform, accountId, now);
    if (r.put || r.failed) console.log(`[calendar-desk] event store ${accountId}: ${r.put} put, ${r.failed} refused${r.stopped ? ", stopped" : ""}`);
  } catch (err: any) {
    console.warn(`[calendar-desk] event store ${accountId}: ${err?.message ?? err}`);
  }
}

// ── the move on first start ─────────────────────────────────────────────────────────────────

const MOVED = "store_moved";
const ADOPTED = "store_steps_adopted";   // "start" (at the move) or "core" (again, once prep moved into core)
const RETRY_AT = "store_move_retry_at";
const RETRY_MS = 10 * 60_000;

/** Every row the app holds of the person's own: Google rows still shown and the PA's own events (a cancelled one goes as
 *  cancelled). Rows a group took over (handed_over) are the group's; old memory rows (fact) came from mail, which writes
 *  the store itself; both stay out. */
function ownRows(): EventRow[] {
  const keys = db.query(`SELECT account_id, event_key FROM events WHERE (source = 'google' AND missing_since IS NULL)
    OR (source = 'flock' AND (status IS NULL OR status != 'handed_over')) ORDER BY local_date, start_at`).all() as { account_id: string; event_key: string }[];
  return keys.map((k) => getEvent(k.account_id, k.event_key)).filter((e): e is EventRow => !!e);
}

type TaskState = { sourceRef: string; status: "open" | "done" | "dismissed"; withdrawn?: true; title: string; due: number | null; dueTimed?: boolean };

/** Hands each moved event's recorded steps to the store. True when every call went through. */
async function adoptAll(platform: PlatformContext, ev: StoreEvents): Promise<boolean> {
  const listed = await (platform.tasks as unknown as { list(o: { prefix?: string }): Promise<Res<{ tasks: TaskState[] }>> }).list({ prefix: "step:" });
  if (!listed.ok) { console.warn(`[calendar-desk] steps to the store: could not read steps: ${listed.reason ?? listed.message ?? ""}`); return false; }
  const byRef = new Map(listed.data.tasks.map((t) => [t.sourceRef, t]));
  const rows = db.query(`SELECT s.account_id, s.event_key, s.step_key, s.kind, p.event_id FROM plan_steps s
    JOIN store_pushed p ON p.account_id = s.account_id AND p.event_key = s.event_key WHERE p.event_id IS NOT NULL ORDER BY s.rowid`)
    .all() as { account_id: string; event_key: string; step_key: string; kind: string | null; event_id: string }[];
  const byEvent = new Map<string, AdoptStep[]>();
  for (const r of rows) {
    const ref = `step:${r.event_key}:${r.step_key}`;
    const t = byRef.get(ref);
    // A step never published (a matching to-do covered it) or withdrawn with a deleted event has no to-do to move.
    if (!t || t.withdrawn) continue;
    const step: AdoptStep = {
      key: r.step_key, kind: r.kind ?? r.step_key, title: t.title,
      ...(t.due != null ? { due_date: ymd(new Date(t.due)) } : {}), ...(t.due != null && t.dueTimed ? { due_time: hm(t.due) } : {}),
      status: t.status, todo: { source_ref: ref },
    };
    byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), step]);
  }
  let allOk = true;
  for (const [eventId, steps] of byEvent) {
    try {
      const r = (await ev.adoptSteps!(eventId, steps)) as any;
      if (r && r.ok === false) { allOk = false; console.warn(`[calendar-desk] steps to the store for ${eventId}: ${r.code ?? ""} ${r.message ?? r.reason ?? ""}`); }
    } catch (err: any) { allOk = false; console.warn(`[calendar-desk] steps to the store for ${eventId}: ${err?.message ?? err}`); }
  }
  return allOk;
}

/**
 * The first start on 3.0: the app's own rows go into the store, then its planning steps. Steps are handed over again
 * once, when prep moves into core, so steps the old planner made in between come across too. Idempotent: a row the store
 * holds as it is is not put again, and adoptSteps re-points a to-do only once. A failure waits 10 minutes and tries
 * again. Null on a Flock with no event store.
 */
export async function moveToStore(platform: PlatformContext, now = new Date()): Promise<{ moved: boolean; adopted: boolean } | null> {
  const ev = storeEvents(platform);
  if (!ev || !platform.configured) return null;
  const stage = getCursor(ADOPTED);
  const moved = getCursor(MOVED) === "done";
  if (moved && stage === "core") return { moved: true, adopted: true };
  if (now.getTime() < Number(getCursor(RETRY_AT) || 0)) return { moved, adopted: !!stage };
  const retryLater = () => setCursor(RETRY_AT, String(now.getTime() + RETRY_MS));
  if (!moved) {
    const r = await pushRows(platform, ownRows(), now);
    if (r.stopped || r.failed) { retryLater(); return { moved: false, adopted: false }; }
    setCursor(MOVED, "done");
    console.log(`[calendar-desk] moved ${r.put} event(s) into Flock's event store`);
  }
  const core = await prepInCore(platform, now.getTime());
  if (stage === "start" && !core) return { moved: true, adopted: true };
  if (typeof ev.adoptSteps !== "function") return { moved: true, adopted: false };
  if (!(await adoptAll(platform, ev))) { retryLater(); return { moved: true, adopted: false }; }
  setCursor(ADOPTED, core ? "core" : "start");
  return { moved: true, adopted: true };
}

/** Test seam: forget cached prepInCore answers. */
export function _resetForTesting(): void { prepCache = new WeakMap(); }
