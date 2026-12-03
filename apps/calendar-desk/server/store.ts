// Calendar Desk's OWN store. Nothing else reads it.
//
// Calendar events (scraped), the notes the owner leaves on meetings, the record of which meetings
// were prepped, and the app's cursors live here. Reminders are Flock TODOs now, not this app's.
// This file has no platform import and no platform table.
//
// `$APP_DATA_DIR` is handed to the process at spawn and lives OUTSIDE the served code, so a
// redeploy replaces the code and leaves the data.

import { Database } from "bun:sqlite";
import { mkdirSync } from "fs";
import { prepShape, shapeChanged } from "./prep-shape";

const dataDir = process.env.APP_DATA_DIR ?? ".";
// An app that only works when someone else made its directory dies at import with no log line.
try { mkdirSync(dataDir, { recursive: true }); } catch { /* exists, or unwritable — the open reports it */ }
const db = new Database(`${dataDir}/calendar-desk.db`);
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;");

// Append-only. Add at the end; never edit or reorder an existing entry.
// An entry is SQL, or a function when the change needs a check first (SQLite has no ADD COLUMN IF NOT EXISTS).
const migrations: (string | (() => void))[] = [
  `CREATE TABLE IF NOT EXISTS events (
     account_id TEXT NOT NULL, event_key TEXT NOT NULL, calendar TEXT, title TEXT NOT NULL,
     start_at INTEGER, end_at INTEGER, all_day INTEGER NOT NULL DEFAULT 0, local_date TEXT NOT NULL,
     attendees_text TEXT, location TEXT, raw_time_text TEXT,
     first_seen_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, missing_since INTEGER,
     PRIMARY KEY (account_id, event_key))`,
  `CREATE INDEX IF NOT EXISTS idx_events_date ON events(local_date, missing_since)`,
  `CREATE TABLE IF NOT EXISTS event_notes (
     account_id TEXT NOT NULL, event_key TEXT NOT NULL, note TEXT NOT NULL, set_by TEXT NOT NULL, set_at INTEGER NOT NULL,
     PRIMARY KEY (account_id, event_key))`,
  `CREATE TABLE IF NOT EXISTS reminders (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT, due_date TEXT NOT NULL, due_time TEXT,
     recurrence TEXT NOT NULL DEFAULT 'none', lead_days TEXT NOT NULL DEFAULT '[0]',
     source_kind TEXT NOT NULL, source_ref TEXT, source_link TEXT, account_id TEXT,
     state TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_reminders_state_due ON reminders(state, due_date)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_reminders_source_ref ON reminders(source_ref) WHERE source_ref IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS fires (
     reminder_id TEXT NOT NULL, occurrence TEXT NOT NULL, kind TEXT NOT NULL, fired_at INTEGER NOT NULL,
     task_source_ref TEXT, session_id TEXT, status TEXT NOT NULL DEFAULT 'ok', attempts INTEGER NOT NULL DEFAULT 1,
     PRIMARY KEY (reminder_id, occurrence, kind))`,
  `CREATE TABLE IF NOT EXISTS preps (account_id TEXT NOT NULL, event_key TEXT NOT NULL, prepared_at INTEGER NOT NULL, session_id TEXT, PRIMARY KEY (account_id, event_key))`,
  `CREATE TABLE IF NOT EXISTS cursors (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS init_state (account_id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, finished_at INTEGER, outcome TEXT, note TEXT)`,
  // Reminders fold into Flock TODOs: the tables and the cursors only they used go.
  `DROP TABLE IF EXISTS reminders`,
  `DROP TABLE IF EXISTS fires`,
  `DELETE FROM cursors WHERE key = 'facts_since' OR key LIKE 'reminder_session:%'`,
  // Part B: dated facts from memory are events too. Rows the scraper writes keep 'google'.
  `ALTER TABLE events ADD COLUMN source TEXT NOT NULL DEFAULT 'google';
   ALTER TABLE events ADD COLUMN fact_id INTEGER;
   ALTER TABLE events ADD COLUMN source_link TEXT`,
  // Event details (2026-10-06): read from Google's detail popover.
  `ALTER TABLE events ADD COLUMN google_event_id TEXT;
   ALTER TABLE events ADD COLUMN guests_json TEXT;
   ALTER TABLE events ADD COLUMN guest_summary TEXT;
   ALTER TABLE events ADD COLUMN description TEXT;
   ALTER TABLE events ADD COLUMN meet_link TEXT;
   ALTER TABLE events ADD COLUMN details_at INTEGER`,
  // 2026-10-06: a missing mark from a read that saw rows is a confirmed removal; a blank read only hides the day.
  `ALTER TABLE events ADD COLUMN missing_confirmed INTEGER`,
  // 2026-10-06: Google's event id is the event's identity (a rename or move keeps it). Re-key rows that have one.
  `UPDATE OR IGNORE event_notes SET event_key = (SELECT google_event_id FROM events e WHERE e.account_id = event_notes.account_id AND e.event_key = event_notes.event_key)
     WHERE EXISTS (SELECT 1 FROM events e WHERE e.account_id = event_notes.account_id AND e.event_key = event_notes.event_key AND e.google_event_id IS NOT NULL);
   UPDATE OR IGNORE preps SET event_key = (SELECT google_event_id FROM events e WHERE e.account_id = preps.account_id AND e.event_key = preps.event_key)
     WHERE EXISTS (SELECT 1 FROM events e WHERE e.account_id = preps.account_id AND e.event_key = preps.event_key AND e.google_event_id IS NOT NULL);
   UPDATE OR IGNORE events SET event_key = google_event_id WHERE source = 'google' AND google_event_id IS NOT NULL;
   DELETE FROM events WHERE source = 'google' AND google_event_id IS NOT NULL AND event_key <> google_event_id`,
  // 2026-10-06 (planning): which events were planned (planned_at NULL = failed tries only), the plans handed to the working agent, and the step keys already made.
  `CREATE TABLE IF NOT EXISTS planned (account_id TEXT NOT NULL, event_key TEXT NOT NULL, date TEXT NOT NULL, start_at INTEGER, planned_at INTEGER, failed_tries INTEGER NOT NULL DEFAULT 0, try_date TEXT, try_start_at INTEGER, PRIMARY KEY (account_id, event_key))`,
  `CREATE TABLE IF NOT EXISTS plans (plan_id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, session_id TEXT, events_json TEXT NOT NULL, answered_at INTEGER, abandoned_at INTEGER, bad_reports INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS plan_steps (account_id TEXT NOT NULL, event_key TEXT NOT NULL, step_key TEXT NOT NULL, PRIMARY KEY (account_id, event_key, step_key))`,
  // 2026-10-07 (step tiers): a step remembers its kind and whether a matching TODO already covers it; a planned event remembers its type.
  // Existing steps get their kind from their key; cab and travel stay null until the planner sees their published title (backfillKind).
  function addKindColumns() {
    const has = (table: string, col: string) => (db.query(`PRAGMA table_info(${table})`).all() as { name: string }[]).some((c) => c.name === col);
    if (!has("plan_steps", "kind")) db.exec("ALTER TABLE plan_steps ADD COLUMN kind TEXT");
    if (!has("plan_steps", "covered")) db.exec("ALTER TABLE plan_steps ADD COLUMN covered INTEGER");
    if (!has("planned", "type")) db.exec("ALTER TABLE planned ADD COLUMN type TEXT");
    db.exec(`UPDATE plan_steps SET kind = CASE step_key WHEN 'checkin' THEN 'checkin' WHEN 'pack' THEN 'pack' WHEN 'gift' THEN 'gift' WHEN 'book-tickets' THEN 'book-opening' END
      WHERE kind IS NULL AND step_key IN ('checkin', 'pack', 'gift', 'book-tickets')`);
  },
  // 2026-10-07 (amendment 1): a ride, table or gift step remembers where it was for (a venue, or the person). Older steps stay null.
  function addPlaceColumn() {
    const has = (db.query("PRAGMA table_info(plan_steps)").all() as { name: string }[]).some((c) => c.name === "place");
    if (!has) db.exec("ALTER TABLE plan_steps ADD COLUMN place TEXT");
  },
  // 2026-10-19: appointment-schedule availability blocks are dropped at sync now; the ones already stored go.
  () => {
    if (db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get()) db.exec("DELETE FROM events WHERE source = 'google' AND (title LIKE 'appointment schedule:%' OR google_event_id LIKE 'appt\\_%' ESCAPE '\\')");
  },
  // 2026-10-19: series (same title, same calendar) the prep agent judged will never need prep: later occurrences are skipped without the agent.
  // The judged occurrence's shape is kept: an occurrence that differs from it in any way clears the skip.
  `CREATE TABLE IF NOT EXISTS skipped_series (account_id TEXT NOT NULL, series_key TEXT NOT NULL, shape_json TEXT NOT NULL, reason TEXT, event_key TEXT NOT NULL, decided_at INTEGER NOT NULL, PRIMARY KEY (account_id, series_key))`,
  // The PA's own events (source 'flock'): private (kept off a group's calendar), status (cancelled rows are kept), the refs that tie a row to the mail/chat it came from, and who it involves.
  function addOwnEventColumns() {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get()) return;
    const have = new Set((db.query("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name));
    for (const [name, ddl] of [["private", "INTEGER NOT NULL DEFAULT 0"], ["status", "TEXT"], ["refs_json", "TEXT"], ["people_json", "TEXT"]] as const) {
      if (!have.has(name)) db.exec(`ALTER TABLE events ADD COLUMN ${name} ${ddl}`);
    }
  },
  // The last day of an own event that spans days (a trip): NULL for a one-day event and for every Google row.
  function addEndDateColumn() {
    if (!db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'events'").get()) return;
    const have = new Set((db.query("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name));
    if (!have.has("end_date")) db.exec("ALTER TABLE events ADD COLUMN end_date TEXT");
  },
];

/** Index of the kinds migration (tests build a database from before it). */
export const KINDS_MIGRATION_IDX = migrations.findIndex((m) => typeof m === "function" && m.name === "addKindColumns");
/** Index of the places migration (tests build a database from before it). */
export const PLACES_MIGRATION_IDX = migrations.findIndex((m) => typeof m === "function" && m.name === "addPlaceColumn");

function applyMigrations(): void {
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (idx INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
  const row = db.query("SELECT COALESCE(MAX(idx), -1) AS max FROM _migrations").get() as { max: number };
  const now = Date.now();
  const tx = db.transaction(() => {
    migrations.forEach((sql, idx) => {
      if (idx <= row.max) return;
      if (typeof sql === "function") sql(); else db.exec(sql);
      db.query("INSERT INTO _migrations (idx, applied_at) VALUES (?, ?)").run(idx, now);
    });
  });
  tx();
}
applyMigrations();

// Calendar Desk's own copy of the google-calendar skill's detail types (no import across repos).
// The owner is never a guest: the skill leaves the signed-in account out.
export interface EventGuest { email: string; name?: string; rsvp?: "yes" | "no" | "maybe" | "awaiting"; organiser?: true }
/** `guests` absent = the skill could not read them reliably: stored as null (unknown), like never read. */
export interface EventDetails { guests?: EventGuest[]; guestSummary?: string; location?: string; description?: string; meetLink?: string }

/** `guests === null` means the details were never read (not "no guests"). */
export interface EventRow { accountId: string; eventKey: string; calendar: string | null; title: string; startAt: number | null; endAt: number | null; allDay: boolean; localDate: string; attendeesText: string | null; location: string | null; rawTimeText: string | null; firstSeenAt: number; lastSeenAt: number; missingSince: number | null; missingConfirmed: boolean; source: "google" | "fact" | "flock"; factId: number | null; sourceLink: string | null;
  googleEventId: string | null; guests: EventGuest[] | null; guestSummary: string | null; description: string | null; meetLink: string | null; detailsAt: number | null;
  private: boolean; status: string | null; refs: string[]; people: string[];
  /** An own event's last day (YYYY-MM-DD) when it spans days; null otherwise. */ endDate: string | null }
/** What a scrape writes: everything but the store's own bookkeeping and the details (saveEventDetails). */
export type ScrapedEventRow = Omit<EventRow, "accountId" | "firstSeenAt" | "lastSeenAt" | "missingSince" | "missingConfirmed" | "source" | "factId" | "sourceLink" | "googleEventId" | "guests" | "guestSummary" | "description" | "meetLink" | "detailsAt" | "private" | "status" | "refs" | "people" | "endDate"> & { googleEventId?: string | null }
function rowToEvent(r: any): EventRow {
  return {
    accountId: r.account_id, eventKey: r.event_key, calendar: r.calendar, title: r.title,
    startAt: r.start_at, endAt: r.end_at, allDay: !!r.all_day, localDate: r.local_date,
    attendeesText: r.attendees_text, location: r.location, rawTimeText: r.raw_time_text,
    firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at, missingSince: r.missing_since, missingConfirmed: r.missing_confirmed === 1,
    source: r.source ?? "google", factId: r.fact_id ?? null, sourceLink: r.source_link ?? null,
    googleEventId: r.google_event_id ?? null, guests: r.guests_json ? JSON.parse(r.guests_json) : null, guestSummary: r.guest_summary ?? null,
    description: r.description ?? null, meetLink: r.meet_link ?? null, detailsAt: r.details_at ?? null,
    private: r.private === 1, status: r.status ?? null, refs: r.refs_json ? JSON.parse(r.refs_json) : [], people: r.people_json ? JSON.parse(r.people_json) : [], endDate: r.end_date ?? null,
  };
}

// ── events ────────────────────────────────────────────────────────────────────────────────

/** A re-scrape never clobbers stored details; once details are read, the popover owns the location (even when it has none). */
export function upsertEvents(accountId: string, rows: ScrapedEventRow[], seenAt: number): { inserted: number; updated: number } {
  let inserted = 0, updated = 0;
  const ins = db.query(`INSERT INTO events (account_id, event_key, calendar, title, start_at, end_at, all_day, local_date, attendees_text, location, raw_time_text, first_seen_at, last_seen_at, missing_since, google_event_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(account_id, event_key) DO UPDATE SET calendar=excluded.calendar, title=excluded.title, start_at=excluded.start_at, end_at=excluded.end_at, all_day=excluded.all_day,
      local_date=excluded.local_date, attendees_text=excluded.attendees_text,
      location=CASE WHEN events.details_at IS NOT NULL THEN events.location ELSE excluded.location END,
      raw_time_text=excluded.raw_time_text, last_seen_at=excluded.last_seen_at, missing_since=NULL, missing_confirmed=NULL,
      google_event_id=COALESCE(excluded.google_event_id, events.google_event_id)`);
  const exists = db.query("SELECT 1 FROM events WHERE account_id = ? AND event_key = ?");
  const tx = db.transaction(() => {
    for (const r of rows) {
      const had = !!exists.get(accountId, r.eventKey);
      ins.run(accountId, r.eventKey, r.calendar, r.title, r.startAt, r.endAt, r.allDay ? 1 : 0, r.localDate, r.attendeesText, r.location, r.rawTimeText, seenAt, seenAt, r.googleEventId ?? null);
      if (had) updated++; else inserted++;
    }
  });
  tx();
  return { inserted, updated };
}

/** `rowLocation` is this scrape's agenda location: the fallback when the popover shows none. */
export function saveEventDetails(accountId: string, eventKey: string, d: EventDetails, at: number, rowLocation: string | null = null): void {
  db.query(`UPDATE events SET guests_json = ?, guest_summary = ?, description = ?, meet_link = ?, details_at = ?,
      location = ? WHERE account_id = ? AND event_key = ?`)
    .run(d.guests ? JSON.stringify(d.guests) : null, d.guestSummary ?? null, d.description ?? null, d.meetLink ?? null, at, d.location ?? rowLocation ?? null, accountId, eventKey);
}

// ── prep verdicts ─────────────────────────────────────────────────────────────────────────

const seriesKey = (e: { calendar: string | null; title: string }) => `${e.calendar ?? ""}|${e.title.toLowerCase().replace(/\s+/g, " ").trim()}`;

/** The prep agent's decision on a prepped occurrence: prep it, skip only this one, or skip the whole series from now on. */
export const PREP_VERDICTS = ["prep", "skip_once", "skip_series"] as const;
export type PrepVerdict = (typeof PREP_VERDICTS)[number];

/** An occurrence with other people on it (guests or a video link) is never skipped for good: the agent's skip_series is kept as skip_once. */
const hasOthers = (e: EventRow) => !!e.guests?.length || !!e.meetLink;

/** Only skip_series is remembered, with the occurrence's shape; prep and skip_once clear an earlier series skip.
 *  Returns the verdict that took effect, or null when no prepped event has this key. */
export function recordPrepVerdict(eventKey: string, asked: PrepVerdict, reason: string | null, at: number): PrepVerdict | null {
  const p = db.query("SELECT account_id FROM preps WHERE event_key = ? LIMIT 1").get(eventKey) as { account_id: string } | null;
  const e = p && getEvent(p.account_id, eventKey);
  if (!e) return null;
  const verdict = asked === "skip_series" && hasOthers(e) ? "skip_once" : asked;
  if (verdict !== "skip_series") {
    clearSeriesSkip(e);
    return verdict;
  }
  db.query(`INSERT INTO skipped_series (account_id, series_key, shape_json, reason, event_key, decided_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, series_key) DO UPDATE SET shape_json = excluded.shape_json, reason = excluded.reason, event_key = excluded.event_key, decided_at = excluded.decided_at`)
    .run(e.accountId, seriesKey(e), JSON.stringify(prepShape(e)), reason, eventKey, at);
  return verdict;
}

function clearSeriesSkip(e: { accountId: string; calendar: string | null; title: string }): void {
  db.query("DELETE FROM skipped_series WHERE account_id = ? AND series_key = ?").run(e.accountId, seriesKey(e));
}

/** True when the agent skipped this occurrence's series and the occurrence is unchanged from the one it judged.
 *  A changed occurrence clears the skip, so the agent decides again. */
export function isSkippedSeries(e: EventRow): boolean {
  const r = db.query("SELECT shape_json FROM skipped_series WHERE account_id = ? AND series_key = ?").get(e.accountId, seriesKey(e)) as { shape_json: string } | null;
  if (!r) return false;
  if (!shapeChanged(JSON.parse(r.shape_json), prepShape(e))) return true;
  clearSeriesSkip(e);
  return false;
}

export const DETAIL_FIRST_READ_MAX = 60;
export const DETAIL_STEADY_MAX = 15;
/** After a detail pass that got nothing back, the next scrapes only probe this many for a day. */
export const DETAIL_PROBE_MAX = 3;
const DETAIL_MISS_BACKOFF_MS = 24 * 3600_000;
export const detailMissCursor = (accountId: string) => `detail_miss:${accountId}`;
const DETAIL_FRESH_MS = 24 * 3600_000;
const DETAIL_HORIZON_MS = 48 * 3600_000;
const DETAIL_WINDOW_DAYS = 7;
const pad2 = (n: number) => String(n).padStart(2, "0");
const localYmd = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localMidnight = (ymd: string) => { const [y, m, d] = ymd.split("-").map(Number); return new Date(y!, m! - 1, d!).getTime(); };

/** What the next scrape asks the skill to read. A first read (no details yet, or more than 15 upcoming
 *  timed events in the 7-day window without them) covers up to 60; after that 15 per scrape. Events whose
 *  details are under a day old, or that start more than 48h out, are skipped (ordered by start), and so are
 *  events already over. `forceIds` (the meeting about to be prepped) are never skipped. */
export function detailPlan(accountId: string, now: Date, opts: { forceIds?: string[] } = {}): { max: number; skipIds: string[] } {
  const t = now.getTime();
  const force = new Set(opts.forceIds ?? []);
  const read = db.query(`SELECT google_event_id, start_at, local_date, details_at FROM events
    WHERE account_id = ? AND source = 'google' AND missing_since IS NULL AND google_event_id IS NOT NULL AND details_at IS NOT NULL`)
    .all(accountId) as { google_event_id: string; start_at: number | null; local_date: string; details_at: number }[];
  const skip = read
    .map((r) => ({ id: r.google_event_id, start: r.start_at ?? localMidnight(r.local_date), detailsAt: r.details_at }))
    .filter((r) => r.detailsAt > t - DETAIL_FRESH_MS || r.start > t + DETAIL_HORIZON_MS)
    .sort((a, b) => a.start - b.start)
    .map((r) => r.id);
  const over = db.query(`SELECT google_event_id FROM events WHERE account_id = ? AND source = 'google' AND missing_since IS NULL
      AND google_event_id IS NOT NULL AND COALESCE(end_at, start_at) IS NOT NULL AND COALESCE(end_at, start_at) < ? ORDER BY start_at`)
    .all(accountId, t) as { google_event_id: string }[];
  for (const r of over) if (!skip.includes(r.google_event_id)) skip.push(r.google_event_id);
  const skipIds = skip.filter((id) => !force.has(id));
  const anyRead = (db.query("SELECT 1 FROM events WHERE account_id = ? AND source = 'google' AND details_at IS NOT NULL LIMIT 1").get(accountId)) != null;
  const end = new Date(now); end.setDate(end.getDate() + DETAIL_WINDOW_DAYS);
  const unread = (db.query(`SELECT COUNT(*) AS n FROM events WHERE account_id = ? AND source = 'google' AND missing_since IS NULL
      AND all_day = 0 AND start_at IS NOT NULL AND start_at >= ? AND local_date BETWEEN ? AND ? AND details_at IS NULL`)
    .get(accountId, t, localYmd(now), localYmd(end)) as { n: number }).n;
  const missAt = Number(getCursor(detailMissCursor(accountId)) || 0);
  if (missAt && t - missAt < DETAIL_MISS_BACKOFF_MS) return { max: DETAIL_PROBE_MAX, skipIds };
  const firstRead = !anyRead || unread > DETAIL_STEADY_MAX;
  return { max: firstRead ? DETAIL_FIRST_READ_MAX : DETAIL_STEADY_MAX, skipIds };
}

/** Stored Google events on these dates not yet marked missing (what a read that saw none of them would mark). */
export function unmissedEvents(accountId: string, localDates: string[]): { eventKey: string; googleEventId: string | null }[] {
  if (localDates.length === 0) return [];
  return (db.query(`SELECT event_key, google_event_id FROM events WHERE account_id = ? AND source = 'google' AND missing_since IS NULL AND local_date IN (${localDates.map(() => "?").join(",")}) ORDER BY local_date, start_at`)
    .all(accountId, ...localDates) as { event_key: string; google_event_id: string | null }[]).map((r) => ({ eventKey: r.event_key, googleEventId: r.google_event_id }));
}

/** `confirmed`: Google said it can't find the event (a removal); unconfirmed = superseded by a renamed/moved copy. */
export function markEventsMissing(accountId: string, eventKeys: string[], at: number, confirmed: boolean): void {
  const upd = db.query("UPDATE events SET missing_since = ?, missing_confirmed = ? WHERE account_id = ? AND event_key = ? AND missing_since IS NULL");
  for (const k of eventKeys) upd.run(at, confirmed ? 1 : 0, accountId, k);
}

/** Marks every stored event on these dates that is not in `presentKeys` (tests and seeding; sync asks Google per event). */
export function markMissingEvents(accountId: string, localDates: string[], presentKeys: string[], at: number, confirmed = true): number {
  const keys = new Set(presentKeys);
  const gone = unmissedEvents(accountId, localDates).map((r) => r.eventKey).filter((k) => !keys.has(k));
  markEventsMissing(accountId, gone, at, confirmed);
  return gone.length;
}

export function listEvents(opts: { fromDate: string; toDate: string; accountId?: string; includeMissing?: boolean; source?: "google" | "fact" | "flock" }): EventRow[] {
  const where = ["local_date BETWEEN ? AND ?"];
  const args: (string | number)[] = [opts.fromDate, opts.toDate];
  if (opts.accountId) { where.push("account_id = ?"); args.push(opts.accountId); }
  if (opts.source) { where.push("source = ?"); args.push(opts.source); }
  if (!opts.includeMissing) where.push("missing_since IS NULL");
  const rows = db.query(`SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY local_date, all_day DESC, start_at`).all(...args) as any[];
  return rows.map(rowToEvent);
}

export const factEventKey = (factId: number) => `fact:${factId}`;
export interface FactEventInput { accountId: string; factId: number; title: string; localDate: string; startAt: number | null; sourceLink: string | null }
/** One row per fact (key fact:<id>). The account can change if the fact's link changes: the old row goes. */
export function upsertFactEvent(r: FactEventInput, at: number): "inserted" | "updated" | "unchanged" {
  const key = factEventKey(r.factId);
  const prev = db.query("SELECT * FROM events WHERE source = 'fact' AND event_key = ?").get(key) as any;
  if (prev && prev.account_id !== r.accountId) db.query("DELETE FROM events WHERE account_id = ? AND event_key = ?").run(prev.account_id, key);
  else if (prev && prev.title === r.title && prev.local_date === r.localDate && (prev.start_at ?? null) === r.startAt && (prev.source_link ?? null) === r.sourceLink) {
    db.query("UPDATE events SET last_seen_at = ? WHERE account_id = ? AND event_key = ?").run(at, r.accountId, key);
    return "unchanged";
  }
  db.query(`INSERT INTO events (account_id, event_key, calendar, title, start_at, end_at, all_day, local_date, attendees_text, location, raw_time_text, first_seen_at, last_seen_at, missing_since, source, fact_id, source_link)
    VALUES (?, ?, NULL, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?, ?, NULL, 'fact', ?, ?)
    ON CONFLICT(account_id, event_key) DO UPDATE SET title=excluded.title, start_at=excluded.start_at, all_day=excluded.all_day, local_date=excluded.local_date, last_seen_at=excluded.last_seen_at, source_link=excluded.source_link`)
    .run(r.accountId, key, r.title, r.startAt, r.startAt == null ? 1 : 0, r.localDate, at, at, r.factId, r.sourceLink);
  return prev && prev.account_id === r.accountId ? "updated" : "inserted";
}
export function listFactEvents(): EventRow[] {
  return (db.query("SELECT * FROM events WHERE source = 'fact' ORDER BY local_date, start_at").all() as any[]).map(rowToEvent);
}
export function deleteFactEvent(accountId: string, eventKey: string): void {
  db.query("DELETE FROM events WHERE source = 'fact' AND account_id = ? AND event_key = ?").run(accountId, eventKey);
}

// ── the PA's own events (source 'flock') ───────────────────────────────────────────────

/** The owner's own events have no Google account; they share this account id. */
const OWN_ACCOUNT = "";
export const flockEventKey = (uuid: string) => `flock:${uuid}`;
/** Statuses of an own event that is off this calendar: called off, or handed to a group (it lives on the group's calendar now). */
export const OFF_STATUSES: readonly string[] = ["cancelled", "handed_over"];
export const isOff = (status: string | null | undefined): boolean => !!status && OFF_STATUSES.includes(status);
export interface FlockEventInput { title: string; localDate: string; endDate?: string | null; startAt?: number | null; endAt?: number | null; location?: string | null; refs?: string[]; people?: string[]; private?: boolean;
  /** On an update: leave a cancelled row cancelled (the default brings it back, as a fresh add of the same ref does). */ keepStatus?: boolean }
const ownRows = () => db.query("SELECT * FROM events WHERE source = 'flock'").all() as any[];
/** The row that holds any of these refs (an exact match; titles are never compared). */
export function findOwnEventByRef(refs: string[]): EventRow | null {
  if (!refs.length) return null;
  const want = new Set(refs);
  const hit = ownRows().find((r) => (JSON.parse(r.refs_json ?? "[]") as string[]).some((x) => want.has(x)));
  return hit ? rowToEvent(hit) : null;
}
/** Adds the event, or, when a row already holds one of its refs, updates that row. Refs are merged; a cancelled row comes back,
 *  a handed-over one never does. */
export function upsertFlockEvent(r: FlockEventInput, at: number, eventKey?: string): { eventKey: string; result: "inserted" | "updated" } {
  const refs = r.refs ?? [];
  const prev = eventKey ? getEvent(OWN_ACCOUNT, eventKey) : findOwnEventByRef(refs);
  if (prev && prev.source === "flock") {
    const merged = [...new Set([...prev.refs, ...refs])];
    // A handed-over row is the group's now: never brought back here (the ops refuse first; this is the store's own guard).
    const status = `CASE WHEN status = 'handed_over' THEN status ELSE ${r.keepStatus ? "status" : "NULL"} END`;
    db.query(`UPDATE events SET title = ?, local_date = ?, end_date = ?, start_at = ?, end_at = ?, all_day = ?, location = ?, refs_json = ?, people_json = ?, private = ?, status = ${status}, last_seen_at = ? WHERE account_id = ? AND event_key = ?`)
      .run(r.title, r.localDate, r.endDate === undefined ? prev.endDate : r.endDate, r.startAt ?? null, r.endAt ?? null, r.startAt == null ? 1 : 0, r.location ?? null, JSON.stringify(merged), JSON.stringify(r.people ?? prev.people), r.private == null ? (prev.private ? 1 : 0) : r.private ? 1 : 0, at, OWN_ACCOUNT, prev.eventKey);
    return { eventKey: prev.eventKey, result: "updated" };
  }
  const key = flockEventKey(crypto.randomUUID());
  db.query(`INSERT INTO events (account_id, event_key, calendar, title, start_at, end_at, all_day, local_date, end_date, attendees_text, location, raw_time_text, first_seen_at, last_seen_at, missing_since, source, private, refs_json, people_json)
    VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?, NULL, 'flock', ?, ?, ?)`)
    .run(OWN_ACCOUNT, key, r.title, r.startAt ?? null, r.endAt ?? null, r.startAt == null ? 1 : 0, r.localDate, r.endDate ?? null, r.location ?? null, at, at, r.private ? 1 : 0, JSON.stringify(refs), JSON.stringify(r.people ?? []));
  return { eventKey: key, result: "inserted" };
}
/** The row is kept, with status 'cancelled' (or 'handed_over' when it went to a group), so the sorter and the planner can see
 *  it was dropped. False when there is no such own event, or it was handed over (never changed). */
export function cancelOwnEvent(eventKey: string, status: "cancelled" | "handed_over" = "cancelled"): boolean {
  // A handed-over row is the group's: its status never changes here (a cancellation goes to the group instead).
  return db.query("UPDATE events SET status = ? WHERE source = 'flock' AND event_key = ? AND (status IS NULL OR status != 'handed_over')").run(status, eventKey).changes > 0;
}
export function setPrivate(eventKey: string, on: boolean): boolean {
  return db.query("UPDATE events SET private = ? WHERE source = 'flock' AND event_key = ?").run(on ? 1 : 0, eventKey).changes > 0;
}
/** Today's and later private events that are still on: what Flock's sorter keeps out of group routing. */
export function listPrivate(fromDate: string): { title: string; date: string; refs: string[] }[] {
  return (db.query("SELECT * FROM events WHERE source = 'flock' AND private = 1 AND (status IS NULL OR status NOT IN ('cancelled', 'handed_over')) AND local_date >= ? ORDER BY local_date, start_at").all(fromDate) as any[])
    .map((r) => ({ title: r.title, date: r.local_date, refs: r.refs_json ? JSON.parse(r.refs_json) : [] }));
}

export function getEvent(accountId: string, eventKey: string): EventRow | null {
  const r = db.query("SELECT * FROM events WHERE account_id = ? AND event_key = ?").get(accountId, eventKey) as any;
  return r ? rowToEvent(r) : null;
}

export function setEventNote(accountId: string, eventKey: string, note: string, setBy: "user" | "agent"): void {
  db.query(`INSERT INTO event_notes (account_id, event_key, note, set_by, set_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(account_id, event_key) DO UPDATE SET note = excluded.note, set_by = excluded.set_by, set_at = excluded.set_at`)
    .run(accountId, eventKey, note, setBy, Date.now());
}

export function getEventNote(accountId: string, eventKey: string): { note: string; setBy: string; setAt: number } | null {
  const r = db.query("SELECT note, set_by, set_at FROM event_notes WHERE account_id = ? AND event_key = ?").get(accountId, eventKey) as any;
  return r ? { note: r.note, setBy: r.set_by, setAt: r.set_at } : null;
}

// ── preps ─────────────────────────────────────────────────────────────────────────────────

export function recordPrep(accountId: string, eventKey: string, sessionId: string | null): void {
  db.query(`INSERT INTO preps (account_id, event_key, prepared_at, session_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(account_id, event_key) DO UPDATE SET prepared_at = excluded.prepared_at, session_id = excluded.session_id`)
    .run(accountId, eventKey, Date.now(), sessionId);
}

export function getPrep(accountId: string, eventKey: string): { preparedAt: number; sessionId: string | null } | null {
  const r = db.query("SELECT prepared_at, session_id FROM preps WHERE account_id = ? AND event_key = ?").get(accountId, eventKey) as any;
  return r ? { preparedAt: r.prepared_at, sessionId: r.session_id } : null;
}

// ── cursors, init ─────────────────────────────────────────────────────────────────────────

export function getCursor(key: string): string | null {
  const r = db.query("SELECT value FROM cursors WHERE key = ?").get(key) as { value: string } | null;
  return r ? r.value : null;
}

export function setCursor(key: string, value: string): void {
  db.query(`INSERT INTO cursors (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(key, value, Date.now());
}

export function listInit(): { accountId: string; startedAt: number; finishedAt: number | null; outcome: string | null; note: string | null }[] {
  return (db.query("SELECT * FROM init_state ORDER BY started_at").all() as any[]).map((r) => ({
    accountId: r.account_id, startedAt: r.started_at, finishedAt: r.finished_at, outcome: r.outcome, note: r.note,
  }));
}

export function markInitStarted(accountId: string, note?: string): void {
  db.query(`INSERT INTO init_state (account_id, started_at, finished_at, outcome, note) VALUES (?, ?, NULL, NULL, ?)
    ON CONFLICT(account_id) DO UPDATE SET started_at = excluded.started_at, finished_at = NULL, outcome = NULL, note = excluded.note`)
    .run(accountId, Date.now(), note ?? null);
}

export function markInitFinished(accountId: string, outcome: "done" | "failed", note?: string): void {
  const now = Date.now();
  db.query(`INSERT INTO init_state (account_id, started_at, finished_at, outcome, note) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(account_id) DO UPDATE SET finished_at = excluded.finished_at, outcome = excluded.outcome, note = COALESCE(excluded.note, init_state.note)`)
    .run(accountId, now, now, outcome, note ?? null);
}

export { db as _db };
