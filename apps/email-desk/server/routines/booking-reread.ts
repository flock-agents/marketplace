// A ONE-OFF RE-READ OF A MAILBOX'S BOOKING THREADS (owner, 2026-11-29, task 20 "3a").
//
// Flock used to write a booked train or stay as a "state", and the event gate drops every state, so a family's trip that the
// booking lookback read never reached Family Calendar. Flock now writes them as events; mail read before that fix is handed
// over and never read again. This puts those threads back, once, so the next memory run extracts them with the fixed Flock.
//
// HOW IT IS ASKED FOR. The controller creates an empty file `booking-reread-<round>` (BOOKING_REREAD_FLAG) in the app's data dir ($APP_DATA_DIR, next to
// email-desk.db) and restarts the app (an update restarts it too). Flock asks the app to initialize on every start; initialize
// prepares the re-read for each personal mailbox already read, once per mailbox (app_meta `booking-reread:<account>`), and
// deletes the file only once every personal mailbox has it (one busy, not yet read, or failing keeps it for the next start). The next run of Build memory (its hourly run, or Run now) reads the threads. Nothing reads
// Gmail here, and nothing sends.
//
// WHICH THREADS, WHICH MAILBOXES. Only a personal mailbox (the family's bookings live there; lifecycle.ts asks). The booking
// lookback's own threads (app_meta booking-lookback-threads:<account>, as written, unpruned); when a gather has emptied that
// list (it prunes threads already read), the journal's threads of the last BOOKING_LOOKBACK.days whose subject has a booking
// word (the lookback's search, run on the journal). Newest first, at most REREAD_MAX_THREADS. None found is not done. Each goes back to pending (its read count reset), its recorded
// fingerprints are dropped (else the re-read would mark every message "already read"), and it joins the lookback's set, so
// the routine's run reads it under the lookback's horizon and cap.
//
// NO TO-DO TWICE. Flock mints a thread's to-dos again on a re-read once the first ones are done or dismissed (its dedupe index
// is partial), and a to-do whose title the model words differently is a new one anyway. So a re-read thread's item asks Flock
// for facts only (`hints.extractTasks: false`, memory-extraction.ts keptToItem): no Home task, no held family to-do. Its
// family facts still come back and are pushed; Family Calendar upserts an item by its ref (the mail's anchor + date), so an
// item already there from the first read is updated, never added again, and keeps its to-dos.
import type { Database } from "bun:sqlite";
import { existsSync, rmSync } from "fs";
import { join } from "path";
import { GMAIL_SOURCE, MEMORY_CONSUMER } from "../journal";
import { BOOKING_LOOKBACK, BOOKING_SUBJECT_WORDS, lookbackThreadsKey } from "./gather";

/** The re-read's round. Round 1 (3.1.2) ran with a Flock whose facts-only prompt dropped the audience rules, so nothing
 *  reached Family Calendar; round 2 (3.1.4) pushed the bookings; round 3 (3.1.5) reads them again so the cancellations among
 *  them take the cancelled bookings off (and the ledger of pushed bookings is filled); round 4 (3.1.6) again, for a
 *  cancellation the model worded "personal"; round 5 (3.1.8) again, with the cancellation read from the mail itself. A mark of an earlier round is no mark. */
export const REREAD_ROUND = 5;
/** The flag file names its round (`booking-reread-2`): live 2026-11-29, a plain `booking-reread` file was taken by the
 *  older copy still running when Flock restarted (its round was done, so it removed the flag) before the update to the
 *  round-2 code started. A copy only ever takes the flag of its own round. */
export const BOOKING_REREAD_FLAG = `booking-reread-${REREAD_ROUND}`;
export const REREAD_MAX_THREADS = 40;
export const bookingRereadKey = (accountId: string) => `booking-reread:${accountId}`;
export const rereadThreadsKey = (accountId: string) => `booking-reread-threads:${accountId}`;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Did the controller ask for the re-read (the flag file is there)? */
export function rereadFlagSet(dataDir: string | undefined): boolean {
  return !!dataDir && existsSync(join(dataDir, BOOKING_REREAD_FLAG));
}

/** The re-read was prepared for every personal mailbox: the flag is taken. */
export function clearRereadFlag(dataDir: string | undefined): void {
  if (!dataDir) return;
  try { rmSync(join(dataDir, BOOKING_REREAD_FLAG), { force: true }); } catch { /* asked again next start: each mailbox's mark keeps it once */ }
}

export function bookingRereadDone(db: Database, accountId: string): boolean {
  const row = db.query("SELECT value FROM app_meta WHERE key = ?").get(bookingRereadKey(accountId)) as { value: string } | null;
  if (!row) return false;
  try { return (JSON.parse(row.value)?.round ?? 1) >= REREAD_ROUND; } catch { return false; }
}

const put = (db: Database, key: string, value: unknown) => db.run(
  "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  [key, JSON.stringify(value), Date.now()],
);

function readKeys(db: Database, key: string): Record<string, number> {
  const row = db.query("SELECT value FROM app_meta WHERE key = ?").get(key) as { value: string } | null;
  if (!row) return {};
  try {
    const v = JSON.parse(row.value);
    if (Array.isArray(v)) return Object.fromEntries(v.filter((k) => typeof k === "string").map((k) => [k, 0]));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, at]) => typeof at === "number")) as Record<string, number>;
  } catch { /* none */ }
  return {};
}

// Built on first use: gather.ts and this module import each other.
let bookingSubject: RegExp | null = null;
const BOOKING_SUBJECT = () => (bookingSubject ??= new RegExp(
  `(?:^|[^a-z0-9])(?:${BOOKING_SUBJECT_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")).join("|")})(?:[^a-z0-9]|$)`, "i"));

/** The booking threads to read again (see WHICH THREADS), newest first: the lookback's own list, else the journal's. */
export function bookingThreadsToReread(db: Database, accountId: string, now = Date.now()): string[] {
  const found = Object.keys(readKeys(db, lookbackThreadsKey(accountId)));
  const rows = db.query(
    `SELECT thread_key, MAX(ts) AS ts, COALESCE(json_extract(raw, '$.subject'), preview, '') AS subject
       FROM ingest_events WHERE source_id = ? AND account_id = ? AND thread_key IS NOT NULL
      GROUP BY thread_key`,
  ).all(GMAIL_SOURCE, accountId) as { thread_key: string; ts: number; subject: string }[];
  const newest = new Map(rows.map((r) => [r.thread_key, r.ts]));
  const since = now - BOOKING_LOOKBACK.days * DAY_MS;
  const threads = found.length > 0 ? found
    : rows.filter((r) => r.ts >= since && BOOKING_SUBJECT().test(String(r.subject))).map((r) => r.thread_key);
  return threads.sort((a, b) => (newest.get(b) ?? 0) - (newest.get(a) ?? 0)).slice(0, REREAD_MAX_THREADS);
}

/**
 * Prepares the mailbox's one re-read (see the header). Returns the threads put back, or null when it was done before.
 * Writes only the app's own store.
 */
export function prepareBookingReread(db: Database, accountId: string, now = Date.now()): string[] | null {
  if (bookingRereadDone(db, accountId)) return null;
  const threads = bookingThreadsToReread(db, accountId, now);
  // Nothing found: not done, so the flag stays and the next start looks again (review R1-2).
  if (threads.length === 0) return [];
  db.transaction(() => {
    const reopen = db.query(
      `UPDATE ingest_comprehension SET state = 'pending', reason = 'booking_reread', attempts = 0, updated_at = ?
        WHERE source_id = ? AND account_id = ? AND consumer = ?
          AND event_id IN (SELECT event_id FROM ingest_events WHERE source_id = ? AND account_id = ? AND thread_key = ?)`,
    );
    const forget = db.query("DELETE FROM extracted_messages WHERE source_id = ? AND account_id = ? AND consumer = ? AND thread_key = ?");
    for (const t of threads) {
      reopen.run(now, GMAIL_SOURCE, accountId, MEMORY_CONSUMER, GMAIL_SOURCE, accountId, t);
      forget.run(GMAIL_SOURCE, accountId, MEMORY_CONSUMER, t);
    }
    // The lookback's set, so the routine's run reads them under the lookback's horizon and cap (their found time is now).
    put(db, lookbackThreadsKey(accountId), { ...readKeys(db, lookbackThreadsKey(accountId)), ...Object.fromEntries(threads.map((t) => [t, now])) });
    put(db, rereadThreadsKey(accountId), Object.fromEntries(threads.map((t) => [t, now])));
    put(db, bookingRereadKey(accountId), { at: now, threads: threads.length, round: REREAD_ROUND });
  })();
  return threads;
}

/** The threads of a re-read still to be read (a thread leaves once no row of it is claimable). */
export function rereadThreads(db: Database, accountId: string): Set<string> {
  const keys = Object.keys(readKeys(db, rereadThreadsKey(accountId)));
  if (keys.length === 0) return new Set();
  const open = db.query(
    `SELECT 1 FROM ingest_comprehension c JOIN ingest_events e USING (source_id, account_id, event_id)
      WHERE c.source_id = ? AND c.account_id = ? AND c.consumer = ? AND e.thread_key = ? AND c.state IN ('pending','failed') LIMIT 1`,
  );
  const still = keys.filter((k) => open.get(GMAIL_SOURCE, accountId, MEMORY_CONSUMER, k));
  if (still.length === keys.length) return new Set(still);
  if (still.length === 0) db.run("DELETE FROM app_meta WHERE key = ?", [rereadThreadsKey(accountId)]);
  else put(db, rereadThreadsKey(accountId), Object.fromEntries(still.map((k) => [k, Date.now()])));
  return new Set(still);
}
