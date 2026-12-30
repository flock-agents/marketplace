// Gather: read the person's new mail in code, under the mailbox lease, and keep what is worth a model's time.
//
// Ported from Flock's built-in desk, which split this across two engines: the ingest poll (ingest-runner.ts runReadCycle,
// with the gmail manifest's `ingest` block: listInbox, the F-SELF resolve read, normalize, journal) and the read half of
// the comprehension harvest (email-desk/harvest-runner.ts: claim → group by thread → horizon → cold outreach → fetch →
// filter). Both ran in-process against Flock's account guard. Here the whole gather runs inside ONE read turn
// (`connectors.readTurn(account, "email-desk:harvest")`, Flock's account-turn for a subprocess), every Gmail call is
// `connectors.exec("gmail", <the same function>, params, { turnId })`, and the turn is released on every path out.
//
// What it hands back is the thread-level mail that passed the read/skip rules, with the whole thread as its body. Nothing
// here extracts, wakes the agent or drafts (Task 2.4 does, with this result); nothing here can send.
//
// THE LEDGER IS THE BUILT-IN DESK'S. A journaled message is enrolled `pending` for the memory consumer; the gather marks
// what it skips `filtered` (with the rule's reason) and what it could not read `failed` (re-tried up to 3 times). What it
// keeps stays `pending` until the caller hands it over (seen.ts markHandedOver → `extracted`), so a run that dies between
// gathering and handing over offers the same mail again, and a mail handed over is never offered twice.
import type { Database } from "bun:sqlite";
import type { Result } from "@flock/app-sdk";
import { NO_READ_TURNS, type ReadTurnResult, type RoutineCtx } from "../platform-ext";
import { getStore } from "../store";
import {
  GMAIL_SOURCE, MAX_COMPREHENSION_ATTEMPTS, MEMORY_CONSUMER, RESOLVE,
  SENT_LIST_MAX, appendEvents, applyResolve, claimPending, getCursor, isValidEvent, knownEventIds, markComprehension,
  needsResolve, normalizeInboxRow, normalizeSentRow, sentQuery, setCursor, setEventBody,
  type ClaimedJournalEntry, type EventKey,
} from "../journal";
import { engagedFromSearch, listEngagedDomains, resolveEngagement, seedOwnerDomains } from "../engaged-domains";
import { isColdOutreachThread, isMemoryEligible } from "../lib/memory-eligibility";
import { isPersonalMailbox, personalVerdict, type FamilyContext } from "../lib/personal-mail-rules";
import { decideDraftEligibility } from "../lib/draft-eligibility";
import { extractEmailAddress } from "../lib/email-address";
import { isAutomatedSender } from "../lib/automated-sender";
import { decide as decideSignificance } from "../lib/significance-gate";
import { isOwnMessage, isSentRow, ownAddressSet, type OwnAddresses } from "../lib/own-message";
import { ownAddresses } from "../own-addresses";
import { THREAD_BODY_SEPARATOR as SEPARATOR, MAX_BODY_CHARS, PREVIEW_SEPARATOR } from "../lib/thread-format";
import { parseGmailDateTime } from "../lib/gmail-date";
import { messageFingerprint } from "../lib/message-fingerprint";
import { noteHandoverFingerprints, wasHandedOver } from "./seen";
import { mailDeletedAt } from "../mail-data";
import { closeIfRepliedInGmail } from "../replied-in-gmail";
import { draftsInMailbox, setDraftAside } from "../unsent-draft";
import { rereadThreads } from "./booking-reread";

/** The read turn's consumer name: Flock's lease and its logs say who holds the mailbox. */
export const HARVEST_CONSUMER = "email-desk:harvest";
/** The built-in desk's harvest turn (mailbox-turns.ts TTL_MS.harvest): the extract stage's budget plus detection latency. */
export const HARVEST_TURN_TTL_MS = 20 * 60_000;

/** The inbox's newest 50 threads (Gmail's first page; listInbox scrapes one page and caps nothing itself), no watermark
 *  (Gmail's list view has none); dedupe by event id. Was 25, the gmail manifest's poll (owner, 2026-11-29: a trip's bookings
 *  were never in the newest 25). */
export const LIST_PARAMS = { maxResults: 50 } as const;
/** Heads a message an earlier hand-over of its thread already carried. Byte-for-byte Flock's wiki-extraction-prompts
 *  EARLIER_MESSAGE_MARK: the email extraction preamble tells the model to read such a message as context only. */
export const EARLIER_MESSAGE_MARK = "[EARLIER: already read]";

/** Flock's POLL_CALL_TIMEOUT_MS for the listing. */
export const LIST_TIMEOUT_MS = 2 * 60_000;
/** A resolve read's worst case (manifest ingest.resolve.maxCallMs). */
const RESOLVE_TIMEOUT_MS = 105_000;
/** checkEngagedDomains' own declared timeout. */
const ENGAGED_TIMEOUT_MS = 90_000;
/** The pause between two engaged-domain searches (the skill's own pacing, nextPauseMs: 3-7 s, randomised). */
const LOOKUP_PAUSE_MIN_MS = 3_000;
const LOOKUP_PAUSE_SPREAD_MS = 4_000;

/** Two windows (owner, 2026-09-15): a thread whose newest message is older than OPEN is left pending (not read this run);
 *  one older than HORIZON is dropped for good as `too_old`. */
export const OPEN_DAYS = 2;
export const HORIZON_DAYS = 5;
const DAY_MS = 24 * 60 * 60 * 1000;

/** THE BOOKING LOOKBACK (owner, 2026-11-29). A trip is booked weeks or months before it happens, so its confirmations are
 *  older than the first read's window and rarely in the newest page of the inbox. Once per mailbox (the first read, or the
 *  lookback job for a mailbox read before this), one Gmail search for booking-subject mail of the last `days`, at most
 *  `maxThreads` threads. Those threads are exempt from the run's horizon, open window and thread cap (their own cap); they
 *  go through the same rules, extraction and family push as any mail (the push's own event gate drops a past trip). */
export const BOOKING_LOOKBACK = { days: 180, maxThreads: 40 } as const;
/** The lookback's one search asks Gmail's whole first page (50 rows, as the inbox listing does); the rows are then sorted newest
 *  first (Gmail returns them by relevance, so CI mails could crowd out a ticket) and the newest `maxThreads` kept. */
export const BOOKING_SEARCH_ROWS = 50;
/** Threads per getThreads call. One call holds the mailbox's Gmail session until it ends, so the calls stay short: something
 *  a person asks for (a sign-in code, a search) gets its turn between two of them. */
export const THREAD_BATCH_SIZE = 3;
/** KEEP_SUBJECT's travel and booking words (lib/personal-mail-rules.ts rule 2), plus "itinerary" and "boarding pass". */
export const BOOKING_SUBJECT_WORDS: readonly string[] = [
  "booking", "booked", "e-ticket", "ticket", "tickets", "pnr", "reservation", "itinerary", "boarding pass", "check-in",
  "voucher", "e-voucher", "entry pass",
];
// Not "trip", "confirmation" or "confirmed" alone (review M1): order, account and support mail say them, and the newest 20
// of those would fill the cap before a booking made months ago. "Booking confirmation/confirmed" is matched by "booking".
/** The lookback's one search: booking-subject mail of the last `days`, not the person's own sent copies. */
export function bookingLookbackQuery(days: number): string {
  const words = BOOKING_SUBJECT_WORDS.map((w) => (/[^a-z0-9]/i.test(w) ? `"${w}"` : w)).join(" OR ");
  return `subject:(${words}) newer_than:${Math.max(1, Math.ceil(days))}d -in:sent -from:notifications@github.com`;
}
/** THE LOOKBACK'S THREADS STAY ITS OWN UNTIL READ (review I1). A thread the lookback found is 5 to 180 days old, so the
 *  routine's 5-day horizon would drop it for good if this run left it unread (a deferred chunk, a failed thread read, over
 *  the cap). Its key is kept in app_meta `booking-lookback-threads:<account>` (key -> when the lookback found it) while any
 *  of its rows is still claimable, and every gather (the routine's too) reads such a thread under the lookback's horizon and
 *  cap. Bounded (review N2): a key leaves LOOKBACK_THREAD_LIFE_MS after it was found, and a failed extraction of a lookback
 *  thread counts against its rows' attempts (markLookbackExtractFailed), so MAX_COMPREHENSION_ATTEMPTS ends it. */
export const lookbackThreadsKey = (accountId: string) => `booking-lookback-threads:${accountId}`;
export const LOOKBACK_THREAD_LIFE_MS = 7 * 24 * 60 * 60 * 1000;

/** The lookback threads still its own (found under LOOKBACK_THREAD_LIFE_MS ago, a row still claimable), with when each was
 *  found; the rest are forgotten. */
export function pendingLookbackThreads(db: Database, accountId: string, now = Date.now()): Map<string, number> {
  const row = db.query("SELECT value FROM app_meta WHERE key = ?").get(lookbackThreadsKey(accountId)) as { value: string } | null;
  if (!row) return new Map();
  const found = new Map<string, number>();
  try {
    const v = JSON.parse(row.value);
    if (Array.isArray(v)) for (const k of v) { if (typeof k === "string") found.set(k, now); }
    else if (v && typeof v === "object") for (const [k, at] of Object.entries(v)) if (typeof at === "number") found.set(k, at);
  } catch { /* none */ }
  const open = db.query(
    `SELECT 1 FROM ingest_comprehension c JOIN ingest_events e USING (source_id, account_id, event_id)
      WHERE c.source_id = ? AND c.account_id = ? AND c.consumer = ? AND e.thread_key = ?
        AND c.state IN ('pending','failed') AND c.attempts < ? LIMIT 1`,
  );
  const still = new Map([...found].filter(([k, at]) =>
    now - at < LOOKBACK_THREAD_LIFE_MS && open.get(GMAIL_SOURCE, accountId, MEMORY_CONSUMER, k, MAX_COMPREHENSION_ATTEMPTS)));
  saveLookbackThreads(db, accountId, still);
  return still;
}

function saveLookbackThreads(db: Database, accountId: string, keys: Map<string, number>): void {
  if (keys.size === 0) { db.run("DELETE FROM app_meta WHERE key = ?", [lookbackThreadsKey(accountId)]); return; }
  db.run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [lookbackThreadsKey(accountId), JSON.stringify(Object.fromEntries(keys)), Date.now()],
  );
}

/** A lookback thread whose extraction failed: each of its claimable rows counts one failed attempt, so a mail Flock always
 *  refuses stops being offered after MAX_COMPREHENSION_ATTEMPTS runs (and leaves the lookback's set). */
export function markLookbackExtractFailed(db: Database, accountId: string, threadKey: string, reason: string): void {
  db.run(
    `UPDATE ingest_comprehension SET state = 'failed', reason = ?, attempts = attempts + 1, updated_at = ?
      WHERE source_id = ? AND account_id = ? AND consumer = ? AND state IN ('pending','failed')
        AND event_id IN (SELECT event_id FROM ingest_events WHERE source_id = ? AND account_id = ? AND thread_key = ?)`,
    [reason, Date.now(), GMAIL_SOURCE, accountId, MEMORY_CONSUMER, GMAIL_SOURCE, accountId, threadKey],
  );
}

const CLAIM_LIMIT = 100;
const MAX_CLAIM_PAGES = 5;
/** Threads read per run (harvest HARVEST_BATCH_LIMIT); the rest stay pending for the next run. */
export const MAX_THREADS_PER_RUN = 15;
const BATCH_MAX_BODY_CHARS = 20_000;
const THREAD_TIMEOUT_MS = 90_000;
/** One batch: getThreads gives each thread up to 20 s, plus opening Gmail. */
const THREAD_BATCH_TIMEOUT_MS = THREAD_BATCH_SIZE * 20_000 + 60_000;

export interface KeptMail {
  accountId: string;
  threadId: string;
  /** The journal event id of the newest kept message: pass it to markHandedOver once handed over. */
  messageId: string;
  /** The newest message's sender, as Gmail shows it ("Name <addr>"). */
  from: string;
  /** A thread the booking lookback found (its failed extraction counts against its rows: markLookbackExtractFailed). */
  lookback?: true;
  /** A thread of the one-off booking re-read (booking-reread.ts): extracted for facts only, its to-dos were made before. */
  reread?: true;
  /** The newest message's To addresses, comma-separated; "" when the read did not say. */
  to: string;
  /** The newest kept message's time, ISO. */
  date: string;
  subject: string;
  /** The whole thread, oldest first: each message opened with `From: <who>`, messages separated by a `---` line. */
  body: string;
  /** Each message of `body`, in the same order: its To and Cc as the read gave them (absent: the read did not say, e.g. a
   *  parked body). Flock's item gate reads them to tell a cc-only ask from one to the person (Ruling P3-R13). */
  recipients?: MessageRecipients[];
  mailboxKind: "personal" | "work";
  /** Today's draft gate, in code, on the thread as read now: the newest message is to the person (To, not cc), not their
   *  own, not bulk, not from an automated sender, and no draft is open; and its sender's domain is one the person has written
   *  to (gateDraftingWake: a lookup that did not answer means no). Sent mail never is. create_draft checks again. */
  draftEligible: boolean;
}

export interface GatherResult {
  kept: KeptMail[];
  /** Messages skipped for good this run (a read/skip rule, or past the horizon). */
  skipped: number;
  /** The journal's read-through watermark after this run (see readCursor). */
  cursor: string | null;
  /** Messages left pending for a later run (quiet thread, first contact from a stranger, over this run's thread cap). */
  deferred: number;
  /** True when the mailbox was held by someone else: nothing was read and the cursor is unchanged. */
  busy?: boolean;
  /** Why the run read nothing or stopped early, in a few plain words ("mailbox busy"). */
  note?: string;
  /** From a refused turn, when Flock said when to try again. */
  retryAfterMs?: number;
  /** The mailbox was not read through: a refused turn, or a read that stopped (a sign-in wall, a paused account). Whatever
   *  was not read stays pending. A run with this set never closes the day (memory-extraction's stamp). */
  stopped?: string;
  /** Messages over this run's thread cap, left pending for the next run (counted in `deferred` too). */
  overCap?: number;
  /** The booking lookback, when this run was asked for one: "searched" (Gmail answered the search), "failed" (the search
   *  answered an error) or "stopped" (the mailbox refused it: a sign-in wall, a paused account, the account guard). */
  lookback?: "searched" | "failed" | "stopped";
}

export interface GatherOptions {
  /** Who the family is, for a personal mailbox's rules. Else Flock's `family.context()` when it has one, else the mailbox
   *  alone with no names, so the rules that need names fail open (keep). */
  family?: FamilyContext;
  now?: number;
  /** The first read's wider window (lifecycle initialize): threads that moved within `openDays` are opened, those older than
   *  `horizonDays` dropped, and `maxThreads` are read. Default: the daily window (OPEN_DAYS, HORIZON_DAYS, MAX_THREADS_PER_RUN). */
  openDays?: number;
  horizonDays?: number;
  maxThreads?: number;
  /** The booking lookback (BOOKING_LOOKBACK): asked by the first read and a mailbox's one catch-up, never the routine's run. */
  lookback?: { days: number; maxThreads: number };
  /** The catch-up (review I2): only the lookback, no inbox listing, no sent read, and only lookback threads claimed. The
   *  routine's own runs read the rest on their cadence. */
  lookbackOnly?: boolean;
  /** The pause between two engaged-domain searches. Default 3-7 s, randomised; tests pass 0. */
  lookupPauseMs?: number;
}

type Gmail = <T = unknown>(fn: string, params: Record<string, unknown>, timeoutMs: number) => Promise<Result<T>>;

// ---- reading Gmail's answers ---------------------------------------------------------------------------------------------

const SESSION_UNAVAILABLE = /\bsession_(not_ready|outdated)\b/i;
const GUARD = /\b(busy|too_soon|budget_exhausted|quarantined|queue_full)\b/;
const PAUSED = /Flock paused using this \S+ account/;
const TURN_MISMATCH = /\bturn_mismatch\b|read turn is not this app's on this account/i;

/** A refusal that says "stop reading this mailbox for now" (the account guard, or a sign-in that needs redoing), or null. */
export function stopReason(r: Result<unknown>): string | null {
  if (r.ok) return null;
  if (r.skipped) return "not_configured";
  if (typeof r.code === "string" && r.code.startsWith("guard_")) return r.code.slice("guard_".length) || "refused";
  const text = `${r.code ?? ""} ${r.reason ?? ""} ${r.message ?? ""}`;
  // The read turn ended (its TTL passed) or is not this app's on this account: Flock refuses every further read under it.
  if (TURN_MISMATCH.test(text)) return "turn_mismatch";
  if (SESSION_UNAVAILABLE.test(text)) return "session_not_ready";
  if (PAUSED.test(text)) return "quarantined";
  return text.match(GUARD)?.[1] ?? null;
}

const errorText = (r: Result<unknown>): string =>
  r.ok ? "" : r.skipped ? r.reason : [r.code, r.reason, r.message].filter(Boolean).join(": ") || "failed";

function parsed(data: unknown): any {
  if (typeof data !== "string") return data;
  try { return JSON.parse(data); } catch { return null; }
}

// ---- threads -------------------------------------------------------------------------------------------------------------

/** One message's addressing, as the read gave it. Absent: unknown; [] known-and-empty. */
export interface MessageRecipients { to?: string[]; cc?: string[] }

interface Segment {
  from: string;
  text: string;
  to?: string[];
  cc?: string[];
  /** The message's own time, when the read gave a full Gmail datetime. */
  ts?: number;
  /** message-fingerprint.ts, from a live read only (a parked body has none). */
  fingerprint?: string;
}

interface Block {
  key: string;
  rows: ClaimedJournalEntry[];
  segments: Segment[];
}

function actorEmail(row: ClaimedJournalEntry): string {
  const actor = row.actor as Record<string, unknown> | undefined;
  return actor && typeof actor.email === "string" ? actor.email : "";
}

/** A row's parked body split back into messages (the separator format the harvest writes), else its preview. */
function segmentsFromRow(row: ClaimedJournalEntry): Segment[] {
  const body = typeof row.body === "string" ? row.body.trim() : "";
  const text = body || (typeof row.preview === "string" ? row.preview.trim() : "");
  if (!text) return [];
  const from = actorEmail(row);
  if (!text.includes(SEPARATOR)) return [{ from, text }];
  return text.split(SEPARATOR).map((part) => {
    const named = part.match(/^From: ([^\n]*)\n([\s\S]*)$/);
    return named ? { from: named[1]!, text: named[2]! } : { from, text: part };
  });
}

/**
 * Whole messages, oldest first, under MAX_BODY_CHARS; identical texts once (harvest renderBlock). A message an earlier
 * hand-over of the thread carried (`isEarlier`) is headed with EARLIER_MESSAGE_MARK. `fingerprints` are those of the
 * messages that made it into the text, recorded once the text is handed over.
 */
export function renderBlock(segments: Segment[], isEarlier: (seg: Segment) => boolean): { text: string; fingerprints: string[]; recipients: MessageRecipients[] } {
  const seen = new Set<string>();
  const parts: string[] = [];
  const fingerprints: string[] = [];
  // One per rendered message, so index i is the i-th message of `text`.
  const recipients: MessageRecipients[] = [];
  const addressed = (seg: Segment): MessageRecipients => ({ ...(seg.to ? { to: seg.to } : {}), ...(seg.cc ? { cc: seg.cc } : {}) });
  let length = 0;
  for (const seg of segments) {
    const text = (seg.text ?? "").trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const named = seg.from && !/^from:/i.test(text) ? `From: ${seg.from}\n${text}` : text;
    const piece = isEarlier(seg) ? `${EARLIER_MESSAGE_MARK}\n${named}` : named;
    if (parts.length === 0 && piece.length > MAX_BODY_CHARS) {
      return { text: piece.slice(0, MAX_BODY_CHARS), fingerprints: seg.fingerprint ? [seg.fingerprint] : [], recipients: [addressed(seg)] };
    }
    const sep = parts.length === 0 ? 0 : SEPARATOR.length;
    if (length + sep + piece.length > MAX_BODY_CHARS) break;
    parts.push(piece);
    recipients.push(addressed(seg));
    if (seg.fingerprint) fingerprints.push(seg.fingerprint);
    length += sep + piece.length;
  }
  return { text: parts.join(SEPARATOR), fingerprints, recipients };
}

/** The thread's text with nothing marked: what is parked on the journal rows. */
export function renderSegments(segments: Segment[]): string {
  return renderBlock(segments, () => false).text;
}

/** Which messages an earlier hand-over of the thread carried (harvest earlierReadOf): exactly the recorded fingerprints
 *  once the thread has any; for a thread extracted before fingerprints were recorded, a message at or before the newest
 *  extracted time. */
function earlierReadOf(rows: readonly ClaimedJournalEntry[]): (seg: Segment) => boolean {
  const read = new Set(rows.flatMap((r) => r.threadFingerprints ?? []));
  if (read.size > 0) return (seg) => seg.fingerprint !== undefined && read.has(seg.fingerprint);
  const times = rows.map((r) => r.threadExtractedThrough).filter((t): t is number => typeof t === "number");
  if (times.length === 0) return () => false;
  const through = Math.max(...times);
  return (seg) => seg.ts !== undefined && seg.ts <= through;
}

/** Adds a block to a run's list; a thread met again on a later claim page joins its block (rows kept oldest first). */
function addBlock(list: Block[], block: Block): void {
  const same = list.find((b) => b.key === block.key);
  if (!same) { list.push(block); return; }
  same.rows = [...same.rows, ...block.rows].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  same.segments = same.rows.flatMap(segmentsFromRow);
}

/** A lookback hit an earlier read dropped only for its age (`too_old`) was never read: it is pending again. */
function reopenTooOld(db: Database, accountId: string, eventIds: string[]): void {
  const ids = eventIds.filter(Boolean).slice(0, 500);
  if (ids.length === 0) return;
  db.run(
    `UPDATE ingest_comprehension SET state = 'pending', reason = NULL, updated_at = ?
      WHERE source_id = ? AND account_id = ? AND consumer = ? AND state = 'filtered' AND reason = 'too_old'
        AND event_id IN (${ids.map(() => "?").join(",")})`,
    [Date.now(), GMAIL_SOURCE, accountId, MEMORY_CONSUMER, ...ids],
  );
}

/** Rows grouped by thread, oldest first within and across threads. The thread is the unit: read whole or skipped whole. */
function groupIntoBlocks(rows: ClaimedJournalEntry[]): Block[] {
  const sorted = [...rows].sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const byKey = new Map<string, ClaimedJournalEntry[]>();
  for (const row of sorted) {
    const key = (typeof row.threadKey === "string" ? row.threadKey.trim() : "") || row.eventId;
    const members = byKey.get(key);
    if (members) members.push(row); else byKey.set(key, [row]);
  }
  return [...byKey.entries()].map(([key, members]) => ({ key, rows: members, segments: members.flatMap(segmentsFromRow) }));
}

const addressList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((a): a is string => typeof a === "string" && a.trim().length > 0).map((a) => a.trim()) : undefined;

/** A Gmail thread read as the text a gathered thread parks on its journal rows (an op's on-demand read keeps it so). */
export function threadText(thread: unknown): string {
  return renderSegments(segmentsFromThread(thread));
}

function segmentsFromThread(thread: any): Segment[] {
  const messages = thread && Array.isArray(thread.messages) ? thread.messages : [];
  return messages.map((m: any) => ({
    from: typeof m?.from === "string" ? m.from : "",
    text: typeof m?.body === "string" ? m.body : "",
    to: addressList(m?.to),
    cc: addressList(m?.cc),
    ts: (typeof m?.date === "string" ? parseGmailDateTime(m.date) : null) ?? undefined,
    fingerprint: messageFingerprint(m ?? {}),
  }));
}

// The bulk-mail signal (harvest findUnsubscribeLink / bulkSignalStrength). The browser read has no List-Unsubscribe header,
// so the link is found in the body; a footer that only SAYS unsubscribe is weaker evidence.
const UNSUBSCRIBE_URL = /https?:\/\/[^\s"'<>)\]]*(?:unsubscribe|opt[-_]?out|manage[-_]?(?:preferences|subscription)|email[-_]?preferences)[^\s"'<>)\]]*/i;
const UNSUBSCRIBE_LINE = /^.*\b(?:unsubscribe|opt[- ]?out|manage your preferences|email preferences)\b.*$/im;
const FOOTER_CHARS = 700;

export function findUnsubscribeLink(thread: any, text: string): string | null {
  const declared = thread && typeof thread === "object" ? thread.unsubscribeLink : null;
  if (typeof declared === "string" && declared.trim()) return declared.trim();
  const direct = text.match(UNSUBSCRIBE_URL);
  if (direct) return direct[0];
  const line = text.match(UNSUBSCRIBE_LINE);
  if (line) {
    const url = line[0].match(/https?:\/\/[^\s"'<>)\]]+/);
    if (url) return url[0];
  }
  const footer = text.length > FOOTER_CHARS ? text.slice(-FOOTER_CHARS) : text;
  const footerLine = footer.match(UNSUBSCRIBE_LINE);
  return footerLine ? footerLine[0].trim().slice(0, 200) : null;
}

function bulkSignalStrength(text: string): "url" | "footer_text" | null {
  if (UNSUBSCRIBE_URL.test(text)) return "url";
  const line = text.match(UNSUBSCRIBE_LINE);
  if (line && /https?:\/\/[^\s"'<>)\]]+/.test(line[0])) return "url";
  return findUnsubscribeLink(null, text) ? "footer_text" : null;
}

function subjectOf(row: ClaimedJournalEntry): string {
  const raw = row.raw ?? {};
  return typeof raw.subject === "string" && raw.subject.trim()
    ? raw.subject.trim()
    : String(row.preview ?? "").split(PREVIEW_SEPARATOR)[0]!.trim();
}

/** The personal rules' verdict for one row (harvest personalEligibility). A sent row's actor is the recipient: the
 *  person is the sender, a family address. */
function personalEligibility(row: ClaimedJournalEntry, family: FamilyContext, text: string, bulk: boolean): { eligible: boolean; reason?: string } {
  const from = isSentRow(row) ? (family.addresses[0] ?? "") : actorEmail(row);
  const v = personalVerdict({ from, subject: subjectOf(row), text, bulk }, family);
  return v.keep ? { eligible: true } : { eligible: false, reason: v.reason };
}

/** The mailbox address's local part as a name ("asha.rao@" names "asha rao"); under three letters names nobody. Used only
 *  for the work bulk test's owner names (harvest resolveOwnerIdentity), never as family names. */
function namesFromAddress(address: string | null): string[] {
  const local = (address ?? "").split("@")[0]?.replace(/[._-]+/g, " ").trim() ?? "";
  return local.length > 2 ? [local] : [];
}

/** The family for the personal rules: the caller's, else Flock's (optional seam), else the mailbox with no names (R9:
 *  fail open; the address is never read as a name). The mailbox's own address is always a family address. */
async function familyFor(ctx: RoutineCtx, ownerAddresses: string[], given?: FamilyContext): Promise<FamilyContext> {
  const lower = (a: readonly string[]) => a.map((x) => x.trim().toLowerCase()).filter(Boolean);
  const withMailbox = (f: FamilyContext): FamilyContext => ({ ...f, addresses: [...new Set([...lower(ownerAddresses), ...lower(f.addresses ?? [])])] });
  if (given) return withMailbox(given);
  try {
    const r = await ctx.platform.family?.context?.();
    if (r?.ok) return withMailbox({ names: r.data.names ?? [], addresses: r.data.addresses ?? [], schoolDomains: r.data.schoolDomains ?? [] });
  } catch { /* fail open below */ }
  return { names: [], addresses: lower(ownerAddresses), schoolDomains: [] };
}

/** The person's names for the work bulk test (R10): Flock's (optional seam), else the Gmail account's label and the
 *  address's local part. Empty is safe: the bulk test then keeps the mail. */
async function ownerNamesFor(ctx: RoutineCtx, mailbox: { email: string | null; label: string | null }): Promise<string[]> {
  try {
    const r = await ctx.platform.identity?.names?.();
    if (r?.ok) {
      const names = (r.data.names ?? []).filter((n) => typeof n === "string" && n.trim().length > 1).map((n) => n.trim());
      if (names.length > 0) return [...names, ...namesFromAddress(mailbox.email)];
    }
  } catch { /* fall back below */ }
  const label = (mailbox.label ?? "").trim();
  return [...(label.length > 1 && !label.includes("@") ? [label] : []), ...namesFromAddress(mailbox.email)];
}

const keyOf = (row: ClaimedJournalEntry): EventKey => ({ sourceId: row.sourceId, accountId: row.accountId, eventId: row.eventId });

// ---- the gather ----------------------------------------------------------------------------------------------------------

/** The cursor is the journal's read-through watermark for (gmail, account) in ingest_cursors: the newest message time
 *  (epoch ms, as text) read so far. Gmail's listing takes no watermark, so it bounds nothing in the read; it moves only
 *  forward, only after a read was journaled, and a refused turn leaves it as it was. */
function advancedCursor(prev: string | null, newestTs: number): string | null {
  const before = Number(prev);
  const was = Number.isFinite(before) && prev !== null ? before : -Infinity;
  if (!Number.isFinite(newestTs) || newestTs <= was) return prev;
  return String(newestTs);
}

async function mailboxOf(ctx: RoutineCtx, accountId: string): Promise<{ email: string | null; label: string | null }> {
  try {
    const r = await ctx.platform.connectors.accounts?.("gmail");
    if (!r?.ok) return { email: null, label: null };
    const a = r.data.accounts.find((x) => x.accountId === accountId);
    return { email: a?.email?.trim() || null, label: a?.label?.trim() || null };
  } catch {
    return { email: null, label: null };
  }
}

/** How long the routine's read waits out a mailbox another reader holds, and how often it asks again. */
export const BUSY_WAIT_MS = 120_000;
export const BUSY_RETRY_MS = 10_000;

/**
 * One read, asked again while the mailbox is busy, for up to `waitMs`. Flock triggers a copy's routines for an account at the
 * same moment, so Build memory and the follow-up check race for the one read turn; the loser used to give up until the next
 * hourly tick (35626, 2026-11-24: the follow-up held the turn for 8 s and the memory read ended "mailbox busy"). Any other
 * outcome, and the last busy one, is returned as it is.
 */
export async function gatherWaitingOutBusy(
  once: () => Promise<GatherResult>,
  opts: { waitMs?: number; retryMs?: number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<GatherResult> {
  const waitMs = opts.waitMs ?? BUSY_WAIT_MS;
  const retryMs = opts.retryMs ?? BUSY_RETRY_MS;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  for (;;) {
    const g = await once();
    if (!g.busy || waited >= waitMs) return g;
    await sleep(retryMs);
    waited += retryMs;
  }
}

/**
 * Read the account's new mail inside the mailbox's read turn, journal it, and return what passed the read/skip rules.
 * A refused turn reads nothing, changes nothing and returns normally with `note` (busy: `busy: true`, "mailbox busy").
 * A Gmail call that throws, or a listing that fails for a reason other than the guard's, fails the run (it throws);
 * the turn is released either way.
 */
export async function gatherNewMail(ctx: RoutineCtx, accountId: string, opts: GatherOptions = {}): Promise<GatherResult> {
  const db = getStore(ctx.platform.dataDir);
  const cursor = getCursor(db, GMAIL_SOURCE, accountId);

  const turn: ReadTurnResult = ctx.platform.connectors.readTurn
    ? await ctx.platform.connectors.readTurn(accountId, HARVEST_CONSUMER, { skillId: "gmail", ttlMs: HARVEST_TURN_TTL_MS })
    : NO_READ_TURNS;
  if (!turn.ok) {
    const code = "code" in turn ? turn.code : undefined;
    const note = turn.skipped ? "not connected to Flock"
      : code === "busy" ? "mailbox busy"
      : code === "quarantined" ? "mailbox paused by Flock"
      : code === "not_yours" ? "not this person's mailbox"
      : `could not take the mailbox (${turn.reason})`;
    const retryAfterMs = "retryAfterMs" in turn && typeof turn.retryAfterMs === "number" ? turn.retryAfterMs : undefined;
    return { kept: [], skipped: 0, deferred: 0, cursor, note, stopped: turn.skipped ? "not_configured" : code ?? turn.reason, ...(code === "busy" ? { busy: true } : {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) };
  }

  const { turnId } = turn.data;
  const gmail: Gmail = (fn, params, timeoutMs) => ctx.connectors.exec("gmail", fn, params, { account: accountId, turnId, timeoutMs });
  const engagement = runEngagement(db, accountId, gmail, opts.lookupPauseMs);
  const run: RunInfo = { mailbox: null };
  try {
    const out = await gatherUnderTurn(db, ctx, gmail, accountId, cursor, opts, engagement, run);
    // Still under the turn: the drafting gate may look a domain up.
    await gateDraftingWake(out, run.mailbox, engagement);
    return out;
  } finally {
    try { await turn.data.release(); }
    catch (err: any) { console.warn(`[gather] ${accountId}: releasing the read turn failed: ${err?.message}`); }
  }
}

/** What the gather learned that the drafting gate needs after it: the mailbox's address. */
interface RunInfo { mailbox: string | null }

/** Engagement for one run: each domain is asked at most once a run (a "no" is never cached across runs, and a failed lookup
 *  is not retried until the next run), cache hits cost nothing. Answers, for the domains given, which are engaged and which
 *  were classified at all. */
type RunEngagement = (domains: string[]) => Promise<{ engaged: string[]; resolved: string[] }>;

function runEngagement(db: Database, accountId: string, gmail: Gmail, pauseMs: number | undefined): RunEngagement {
  const asked = new Set<string>();
  const engaged = new Set<string>();
  const resolved = new Set<string>();
  // A refusal of the mailbox (the account guard, a sign-in wall) ends the run's lookups: every later search would be refused.
  let refused = false;
  const search = async (misses: string[]): Promise<string[] | null> => {
    const r = await gmail("checkEngagedDomains", { domains: misses }, ENGAGED_TIMEOUT_MS);
    if (!r.ok) {
      if (stopReason(r)) refused = true;
      console.warn(`[gather] ${accountId}: an engaged-domain lookup did not answer (${errorText(r).slice(0, 300)}); that domain stays unresolved`);
    }
    return engagedFromSearch(r);
  };
  const pause = () => new Promise<void>((done) => setTimeout(done, pauseMs ?? LOOKUP_PAUSE_MIN_MS + Math.random() * LOOKUP_PAUSE_SPREAD_MS));
  return async (domains) => {
    const wanted = [...new Set(domains.map((d) => (d || "").trim().toLowerCase()).filter(Boolean))];
    const ask = wanted.filter((d) => !asked.has(d));
    if (ask.length > 0) {
      for (const d of ask) asked.add(d);
      const res = await resolveEngagement(db, accountId, ask, search, { pause, stop: () => refused });
      for (const d of res.engaged) engaged.add(d);
      for (const d of res.resolved) resolved.add(d);
    }
    return { engaged: wanted.filter((d) => engaged.has(d)), resolved: wanted.filter((d) => resolved.has(d)) };
  };
}

/**
 * THE DRAFTING WAKE'S ENGAGEMENT GATE (the built-in desk's new-mail drafting trigger, lib/significance-gate.ts unchanged): of
 * the mail that passed the thread's draft rules, only a sender from a domain the person has written to wakes the drafting
 * agent. Run with the trigger's own settings (`ignoreAutomated` on, the mailbox's address as the owner's, velocity off).
 *
 * FAILS CLOSED, unlike the source: a domain whose lookup did not answer (failed, or past the per-pass cap), a sender with no
 * readable address, or a run that stopped reading draws no wake. Only the wake: the mail stays kept and goes to memory.
 */
async function gateDraftingWake(out: GatherResult, mailbox: string | null, engagement: RunEngagement): Promise<void> {
  const candidates = out.kept.filter((k) => k.draftEligible);
  if (candidates.length === 0) return;
  if (out.stopped || !mailbox) { for (const k of candidates) k.draftEligible = false; return; }
  const senderOf = (k: KeptMail) => extractEmailAddress(k.from);
  const domainOf = (email: string) => { const at = email.lastIndexOf("@"); return at > 0 ? email.slice(at + 1) : ""; };
  let known: { engaged: string[]; resolved: string[] } = { engaged: [], resolved: [] };
  try { known = await engagement(candidates.map((k) => domainOf(senderOf(k))).filter(Boolean)); }
  catch (err: any) { console.warn(`[gather] engaged-domain lookup threw (${err?.message}); no drafting wake this run`); }
  const engaged = new Set(known.engaged);
  const decisions = decideSignificance(
    candidates.map((k, i) => ({ eventId: String(i), actor: { email: senderOf(k) }, preview: k.subject })),
    { ignoreAutomated: true, ownerAddresses: [mailbox], engagedDomains: known.engaged, resolvedDomains: known.resolved },
  );
  candidates.forEach((k, i) => {
    const domain = domainOf(senderOf(k));
    k.draftEligible = decisions[i]?.wake === true && !!domain && engaged.has(domain);
  });
}

async function gatherUnderTurn(
  db: Database,
  ctx: RoutineCtx,
  gmail: Gmail,
  accountId: string,
  cursorBefore: string | null,
  opts: GatherOptions,
  engagement: RunEngagement,
  run: RunInfo,
): Promise<GatherResult> {
  const now = opts.now ?? Date.now();
  const out: GatherResult = { kept: [], skipped: 0, deferred: 0, cursor: cursorBefore };

  // 1. LIST (ingest-runner runReadCycle with the gmail manifest's poll).
  const listedAt = Date.now();
  const listed: Result<unknown> = opts.lookbackOnly ? { ok: true, data: [] } : await gmail("listInbox", { ...LIST_PARAMS }, LIST_TIMEOUT_MS);
  if (!listed.ok) {
    const stop = stopReason(listed);
    if (stop) return { ...out, note: `mailbox not read (${stop})`, stopped: stop };
    throw new Error(`could not list the inbox: ${errorText(listed)}`);
  }
  const page = parsed(listed.data);
  let items: Record<string, unknown>[] = Array.isArray(page) ? page.filter((i) => i && typeof i === "object") : [];

  // AFTER "DELETE MY MAIL DATA" (mail-data.ts, R29) only mail newer than the delete is journaled, so nothing older is read
  // into memory again; an older message of a thread that moved since rides as context under the earlier mark.
  const deletedAt = mailDeletedAt(db);
  const afterDelete = (e: { ts: number }) => deletedAt === null || e.ts > deletedAt;

  // 2. RESOLVE (F-SELF): a row listInbox could not name a sender for is read from its thread first, at most 5 a run and
  // only rows not journaled yet. A row left unresolved is not journaled this run (never stored with a guessed sender).
  const flagged = items.filter(needsResolve);
  if (flagged.length > 0) {
    const idOf = (i: Record<string, unknown>) => normalizeInboxRow(i, accountId).eventId;
    const known = knownEventIds(db, GMAIL_SOURCE, accountId, flagged.map(idOf));
    const batch = flagged.filter((i) => !known.has(idOf(i)) && afterDelete(normalizeInboxRow(i, accountId))).slice(0, RESOLVE.maxPerPass);
    let resolved: Record<string, unknown>[] = [];
    if (batch.length > 0) {
      const r = await gmail(RESOLVE.functionName, {
        ...RESOLVE.params, threadIds: batch.map((i) => String(i.id ?? "").trim()).filter(Boolean), freshAfter: listedAt,
      }, RESOLVE_TIMEOUT_MS);
      if (r.ok) resolved = applyResolve(batch, parsed(r.data));
    }
    items = items.flatMap((i) => (needsResolve(i) ? resolved.filter((x) => x.id === i.id) : [i]));
  }

  // 3. JOURNAL, then move the watermark.
  const events = items.map((i) => normalizeInboxRow(i, accountId)).filter(isValidEvent).filter(afterDelete);
  appendEvents(db, accountId, events);
  const cursor = advancedCursor(cursorBefore, events.reduce((m, e) => Math.max(m, e.ts), -Infinity));
  if (cursor !== cursorBefore) setCursor(db, GMAIL_SOURCE, accountId, cursor);
  out.cursor = cursor;

  // 4. WHO THE MAILBOX IS. Fails open: no address → work rules, and the cold check keeps everything.
  const account = await mailboxOf(ctx, accountId);
  const mailbox = account.email;
  run.mailbox = mailbox;
  const own = ownAddressSet([mailbox, ...(await ownAddresses(ctx.platform))]);
  const ownerAddresses = mailbox ? [mailbox] : [];
  if (mailbox) seedOwnerDomains(db, accountId, ownerAddresses);
  const personal = isPersonalMailbox(mailbox);
  const mailboxKind: KeptMail["mailboxKind"] = personal ? "personal" : "work";
  const family: FamilyContext | null = personal ? await familyFor(ctx, ownerAddresses, opts.family) : null;
  const ownerNames = personal ? [] : await ownerNamesFor(ctx, account);
  const identity = { engagedDomains: listEngagedDomains(db, accountId), ownerAddresses };

  // 4b. SENT MAIL (harvest's sent pre-step, sent-source.ts readSentIntoJournal): `in:sent` over the open window, journaled
  // like the inbox so a thread the person started reaches memory. Best effort: a failed read is logged and the run goes on;
  // a refusal of the mailbox stops the run as any read's does.
  const sent: Result<unknown> = opts.lookbackOnly ? { ok: true, data: [] }
    : await gmail("searchEmails", { query: sentQuery(opts.openDays ?? OPEN_DAYS), maxResults: SENT_LIST_MAX }, LIST_TIMEOUT_MS);
  const sentStop = stopReason(sent);
  if (sentStop) return { ...out, note: `mailbox not read (${sentStop})`, stopped: sentStop };
  if (sent.ok) {
    const rows = parsed(sent.data);
    const sentEvents = (Array.isArray(rows) ? rows : [])
      .filter((i: unknown): i is Record<string, unknown> => !!i && typeof i === "object")
      .map((i) => normalizeSentRow(i, accountId, mailbox))
      .filter((e): e is NonNullable<typeof e> => !!e && isValidEvent(e))
      .filter(afterDelete);
    appendEvents(db, accountId, sentEvents);
  } else {
    console.warn(`[gather] ${accountId}: sent mail not read (${errorText(sent)}); the inbox is still read`);
  }

  // 4c. THE BOOKING LOOKBACK (BOOKING_LOOKBACK): one search, its rows journaled like the inbox's (an event id already
  // journaled is not added twice). A row an earlier read dropped only for its age is opened again: it was never read. Best
  // effort like the sent read: a failed search is logged and the run goes on; a refusal of the mailbox stops the run.
  // Threads an earlier lookback found and no run has read yet stay the lookback's (pendingLookbackThreads).
  const lookbackThreads = pendingLookbackThreads(db, accountId, now);
  const rereading = rereadThreads(db, accountId);
  if (opts.lookback) {
    const found = await gmail("searchEmails", { query: bookingLookbackQuery(opts.lookback.days), maxResults: BOOKING_SEARCH_ROWS }, LIST_TIMEOUT_MS);
    const foundStop = stopReason(found);
    if (foundStop) return { ...out, note: `mailbox not read (${foundStop})`, stopped: foundStop, lookback: "stopped" };
    if (found.ok) {
      const rows = parsed(found.data);
      const hits = (Array.isArray(rows) ? rows : [])
        .filter((i: unknown): i is Record<string, unknown> => !!i && typeof i === "object")
        .map((i) => normalizeInboxRow(i, accountId))
        .filter(isValidEvent)
        .filter(afterDelete)
        .sort((a, b) => b.ts - a.ts)
        .slice(0, opts.lookback.maxThreads);
      appendEvents(db, accountId, hits);
      reopenTooOld(db, accountId, hits.map((e) => e.eventId));
      for (const e of hits) if (e.threadKey && !lookbackThreads.has(e.threadKey)) lookbackThreads.set(e.threadKey, now);
      saveLookbackThreads(db, accountId, lookbackThreads);
      out.lookback = "searched";
    } else {
      out.lookback = "failed";
      console.warn(`[gather] ${accountId}: booking lookback not read (${errorText(found)}); the inbox is still read`);
    }
  }

  // 5. CLAIM in pages → threads → horizon → cold outreach (harvest runHarvestOnceInner).
  const retentionCutoff = now - (opts.horizonDays ?? HORIZON_DAYS) * DAY_MS;
  const openCutoff = now - (opts.openDays ?? OPEN_DAYS) * DAY_MS;
  const lookbackActive = !!opts.lookback || lookbackThreads.size > 0;
  const lookbackCutoff = lookbackActive ? now - (opts.lookback?.days ?? BOOKING_LOOKBACK.days) * DAY_MS : null;
  const blocks: Block[] = [];
  const lookbackBlocks: Block[] = [];
  let offset = 0;
  for (let pages = 0; pages < MAX_CLAIM_PAGES; pages++) {
    const rows = claimPending(db, MEMORY_CONSUMER, GMAIL_SOURCE, accountId, CLAIM_LIMIT, offset);
    if (rows.length === 0) break;
    let dropped = 0;
    const coldCandidates: Block[] = [];
    const tooOld = (block: Block) => {
      for (const row of block.rows) { markComprehension(db, MEMORY_CONSUMER, keyOf(row), "filtered", "too_old"); out.skipped++; dropped++; }
    };
    for (const block of groupIntoBlocks(rows)) {
      const newest = block.rows[block.rows.length - 1]?.ts ?? 0;
      // A lookback thread: its own horizon, no open window, its own cap (below).
      if (lookbackCutoff !== null && lookbackThreads.has(block.key)) {
        if (newest < lookbackCutoff) tooOld(block); else addBlock(lookbackBlocks, block);
        continue;
      }
      // The catch-up claims only the lookback's threads: the rest is the routine's, untouched.
      if (opts.lookbackOnly) continue;
      if (newest < retentionCutoff) { tooOld(block); continue; }
      if (newest < openCutoff) { out.deferred += block.rows.length; continue; }
      // A personal mailbox has no cold-outreach deferral: on a family's Gmail a stranger is the class teacher.
      if (personal || !isColdOutreachThread(block.rows, identity).cold) addBlock(blocks, block);
      else coldCandidates.push(block);
    }
    if (coldCandidates.length > 0) {
      // One real lookup per page for the senders the cache calls cold; only a RESOLVED negative still defers.
      const domains = new Set<string>();
      for (const b of coldCandidates) for (const r of b.rows) {
        const email = actorEmail(r).trim().toLowerCase();
        const at = email.lastIndexOf("@");
        if (at > 0 && at < email.length - 1) domains.add(email.slice(at + 1));
      }
      const res = await engagement([...domains]);
      const settled = { ...identity, engagedDomains: [...identity.engagedDomains, ...res.engaged], resolvedDomains: res.resolved };
      for (const b of coldCandidates) {
        if (isColdOutreachThread(b.rows, settled).cold) out.deferred += b.rows.length;
        else addBlock(blocks, b);
      }
    }
    // Claimed oldest first: a lookback's old rows come first, so a lookback run claims every page (up to the cap) rather than
    // stopping at the first page that gave something, which would leave the newest inbox mail unclaimed.
    if ((blocks.length > 0 && !lookbackActive) || rows.length < CLAIM_LIMIT) break;
    // Everything claimed and not dropped is still pending, and the next claim skips past it.
    offset += rows.length - dropped;
  }

  // 6. READ the threads, newest conversations first, a few per getThreads call; a thread its batch did not bring
  // back is read alone. Every worked thread is read, parked text or not: the draft gate needs the thread as it is now.
  blocks.sort((a, b) => (b.rows[b.rows.length - 1]?.ts ?? 0) - (a.rows[a.rows.length - 1]?.ts ?? 0));
  const maxThreads = opts.maxThreads ?? MAX_THREADS_PER_RUN;
  const overCap = (b: Block) => { out.deferred += b.rows.length; out.overCap = (out.overCap ?? 0) + b.rows.length; };
  const inboxWork = blocks.slice(0, maxThreads);
  for (const b of blocks.slice(maxThreads)) overCap(b);
  lookbackBlocks.sort((a, b) => (b.rows[b.rows.length - 1]?.ts ?? 0) - (a.rows[a.rows.length - 1]?.ts ?? 0));
  const lookbackWork = lookbackBlocks.slice(0, opts.lookback?.maxThreads ?? BOOKING_LOOKBACK.maxThreads);
  for (const b of lookbackBlocks.slice(lookbackWork.length)) overCap(b);
  const work = [...inboxWork, ...lookbackWork];
  if (work.length === 0) return out;

  const freshAfter = work.flatMap((b) => b.rows).reduce((m, r) => Math.max(m, r.createdAt ?? 0), 0) || undefined;
  const threads = new Map<string, unknown>();
  // A stop part way keeps every thread already read; the rest stay pending.
  const stopAt = (stop: string) => { out.stopped = stop; out.note = `mailbox not read (${stop})`; };
  for (let i = 0; i < work.length && !out.stopped; i += THREAD_BATCH_SIZE) {
    const batch = await gmail("getThreads", {
      threadIds: work.slice(i, i + THREAD_BATCH_SIZE).map((b) => b.key), maxBodyChars: BATCH_MAX_BODY_CHARS, ...(freshAfter ? { freshAfter } : {}),
    }, THREAD_BATCH_TIMEOUT_MS);
    const stop = stopReason(batch);
    if (stop) stopAt(stop);
    if (batch.ok) {
      const list = parsed(batch.data)?.threads;
      if (Array.isArray(list)) for (const t of list) {
        const id = t && typeof t === "object" ? String(t.threadId ?? "").trim() : "";
        if (id) threads.set(id, t);
      }
    }
  }

  const ownDraft = db.query("SELECT 1 FROM draft_records WHERE account_id = ? AND thread_id = ?");
  // A stopped mailbox is asked nothing more.
  const isDraft = draftsInMailbox(async (fn, params) => {
    if (out.stopped) return { ok: false };
    const r = await gmail(fn, params, THREAD_BATCH_TIMEOUT_MS);
    if (!r.ok) console.warn(`[gather] ${accountId}: Gmail did not say which mail is an unsent draft (${errorText(r)}); read as sent`);
    return r;
  });
  for (const block of work) {
    let thread = threads.get(block.key);
    if (thread === undefined) {
      if (out.stopped) { out.deferred += block.rows.length; continue; }
      const one = await gmail("getThread", { threadId: block.key, ...(freshAfter ? { freshAfter } : {}) }, THREAD_TIMEOUT_MS);
      const stop = stopReason(one);
      if (stop) {
        stopAt(stop);
        out.deferred += block.rows.length;
        continue;
      }
      if (!one.ok) {
        for (const row of block.rows) markComprehension(db, MEMORY_CONSUMER, keyOf(row), "failed", errorText(one));
        continue;
      }
      thread = parsed(one.data);
    }

    thread = (await setDraftAside(thread, block.key, own, isDraft)).read;
    // The person may have answered it in Gmail itself: the thread's open items close (replied-in-gmail.ts). Never throws.
    await closeIfRepliedInGmail(ctx.platform, accountId, block.key, thread, { own });

    // Prefer the read, but a read that found headers and no text must not wipe a parked body.
    const fetched = segmentsFromThread(thread);
    const fetchedText = renderSegments(fetched);
    const segments = fetchedText ? fetched : block.segments;
    if (fetchedText) for (const row of block.rows) setEventBody(db, keyOf(row), fetchedText);

    // 7. FILTER, per row; the thread's text and opt-out link are every row's.
    const text = segments.map((s) => s.text).join("\n");
    const unsubscribeLink = findUnsubscribeLink(thread, text);
    const eligible: ClaimedJournalEntry[] = [];
    for (const row of block.rows) {
      if (wasHandedOver(row.eventId)) continue;
      const verdict = family
        ? personalEligibility(row, family, text, Boolean(unsubscribeLink))
        : isMemoryEligible(row, { unsubscribeLink, bulkSignal: bulkSignalStrength(text), text, personalNames: ownerNames });
      if (verdict.eligible) eligible.push(row);
      else { markComprehension(db, MEMORY_CONSUMER, keyOf(row), "filtered", verdict.reason); out.skipped++; }
    }
    const newestRow = eligible[eligible.length - 1];
    if (!newestRow) continue;

    const earlier = earlierReadOf(block.rows);
    const { text: body, fingerprints, recipients } = renderBlock(segments, (seg) =>
      earlier(seg) || (deletedAt !== null && seg.ts !== undefined && seg.ts <= deletedAt));
    noteHandoverFingerprints(newestRow.eventId, accountId, block.key, fingerprints);
    const newestSeg = segments[segments.length - 1];
    const from = newestSeg?.from || String((newestRow.actor as { name?: unknown })?.name ?? "") || actorEmail(newestRow);
    out.kept.push({
      accountId,
      threadId: block.key,
      messageId: newestRow.eventId,
      from,
      to: (newestSeg?.to ?? []).join(", "),
      date: new Date(newestRow.ts).toISOString(),
      subject: subjectOf(newestRow),
      body,
      ...(recipients.some((r) => r.to || r.cc) ? { recipients } : {}),
      mailboxKind,
      ...(lookbackThreads.has(block.key) ? { lookback: true as const } : {}),
      ...(rereading.has(block.key) ? { reread: true as const } : {}),
      // An old booking the lookback found is read for memory and the calendar, never offered for a reply.
      draftEligible: !isOwnMessage({ from: actorEmail(newestRow), raw: newestRow.raw }, own) && !(lookbackThreads.has(block.key) && newestRow.ts < openCutoff) && !rereading.has(block.key)
        && draftEligible(thread, mailbox, own, Boolean(unsubscribeLink), !!ownDraft.get(accountId, block.key)),
    });
  }
  return out;
}

/** Today's draft gate on the thread as read (decideDraftEligibility), plus the sender check: no reply to a no-reply. */
function draftEligible(thread: any, mailbox: string | null, own: OwnAddresses, bulk: boolean, ownDraftOnThread: boolean): boolean {
  if (!mailbox || !thread || typeof thread !== "object") return false;
  const messages = Array.isArray(thread.messages) ? [...thread.messages] : [];
  const last = messages[messages.length - 1];
  if (last && bulk) messages[messages.length - 1] = { ...last, unsubscribeLink: true };
  const verdict = decideDraftEligibility(mailbox, { ...thread, messages }, { ownDraftOnThread, ownAddresses: own });
  if (!verdict.ok) return false;
  const sender = extractEmailAddress(typeof last?.from === "string" ? last.from : "");
  return !isAutomatedSender(sender);
}
