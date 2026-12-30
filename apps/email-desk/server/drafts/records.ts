// Draft records: the one draft per (account, thread), in draft_records. Ported from Flock's draft-records.ts and the
// ingest-db.ts draft functions, now direct db calls on the copy's own store, plus what the app's draft needs: its own `id`
// (the card is `draft:<id>`), the person-edit lock and the card's why.
//
// What "open" means is fixed (memory-extraction.ts reads it): a row with sent_at IS NULL is an open draft on its thread.
// So a discarded draft's row is deleted, never kept with a mark (as the source's clearDraftRecord did): a thread with no
// row is a thread with no draft.
//
// `bodyWritten` is what Gmail held after our last write (the writer's own read-back, bodyAsSaved), the base of the
// three-way compare that tells a person's edit in Gmail from our own text (draftStatus).
import type { Database } from "bun:sqlite";
import { sameDraftText } from "./draft-text";
import type { ComposedReply, ReplyAddressing } from "./addressing";

export interface DraftRecord {
  id: string;
  accountId: string;
  threadId: string;
  /** Gmail's draft id (a reply draft's id is its thread's). */
  draftId: string;
  bodyWritten: string;
  /** The journal event id of the message this draft answers; "" when unknown. */
  answeredMessageRef: string;
  /** The draft's own message id, as Gmail's #drafts row gives it. */
  draftMessageId: string;
  updatedAt: number;
  sentAt: number | null;
  sentBy: string | null;
  /** The person changed this draft (on its card, or in Gmail): the agent may not change it again. */
  personEdited: boolean;
  why: string | null;
  /** Who the reply reaches, derived in code when the draft was written (drafts/addressing.ts); null when unknown. */
  replyAll: ReplyAddressing | null;
  /** Who Gmail put on the reply it composed, for the card; null when the write did not say. */
  composedReply: ComposedReply | null;
  /** Made in one of the copy's routine runs, on Flock's proof (Ruling P3-R15): a standing mail rule may send it. */
  automated: boolean;
}

export type DraftStatus = "untouched" | "person-edited" | "missing";

function toRecord(r: any): DraftRecord {
  return {
    id: r.id,
    accountId: r.account_id,
    threadId: r.thread_id,
    draftId: r.draft_id,
    bodyWritten: r.body_written,
    answeredMessageRef: r.answered_message_ref ?? "",
    draftMessageId: r.draft_message_id ?? "",
    updatedAt: r.updated_at,
    sentAt: r.sent_at ?? null,
    sentBy: r.sent_by ?? null,
    personEdited: r.person_edited === 1,
    why: typeof r.why === "string" && r.why ? r.why : null,
    replyAll: replyAllOf(r.reply_all),
    composedReply: r.composed_reply ? JSON.parse(r.composed_reply) : null,
    automated: r.automated === 1,
  };
}

function replyAllOf(raw: unknown): ReplyAddressing | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v.to === "string" && typeof v.cc === "string" && Array.isArray(v.recipients)
      && v.recipients.length > 0 && v.recipients.every((e: unknown) => typeof e === "string") ? v : null;
  } catch { return null; }
}

export function getDraft(db: Database, id: string): DraftRecord | null {
  if (!id) return null;
  const r = db.query("SELECT * FROM draft_records WHERE id = ?").get(id);
  return r ? toRecord(r) : null;
}

/** The thread's draft row, sent or not (one per thread). */
export function getDraftForThread(db: Database, accountId: string, threadId: string): DraftRecord | null {
  const r = db.query("SELECT * FROM draft_records WHERE account_id = ? AND thread_id = ?").get(accountId, threadId);
  return r ? toRecord(r) : null;
}

/** The thread's open draft (sent_at IS NULL), or null. */
export function openDraftForThread(db: Database, accountId: string, threadId: string): DraftRecord | null {
  const d = getDraftForThread(db, accountId, threadId);
  return d && d.sentAt === null ? d : null;
}

export interface NewDraft {
  accountId: string;
  threadId: string;
  draftId: string;
  bodyWritten: string;
  answeredMessageRef?: string;
  draftMessageId?: string;
  why?: string | null;
  replyAll?: ReplyAddressing | null;
  composedReply?: ComposedReply | null;
  automated?: boolean;
}

/** Records the thread's one draft under a new id. A row already there (a sent draft: create_draft refuses an open one) is
 *  replaced, never joined by a second. */
export function recordDraft(db: Database, d: NewDraft, now = Date.now()): DraftRecord {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, answered_message_ref, draft_message_id,
       updated_at, sent_at, sent_by, id, person_edited, why, reply_all, composed_reply, automated)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 0, ?, ?, ?, ?)
     ON CONFLICT(account_id, thread_id) DO UPDATE SET draft_id = excluded.draft_id, body_written = excluded.body_written,
       answered_message_ref = excluded.answered_message_ref, draft_message_id = excluded.draft_message_id,
       updated_at = excluded.updated_at, sent_at = NULL, sent_by = NULL, id = excluded.id, person_edited = 0, why = excluded.why,
       reply_all = excluded.reply_all, composed_reply = excluded.composed_reply, automated = excluded.automated`,
    [d.accountId, d.threadId, d.draftId, d.bodyWritten, d.answeredMessageRef ?? "", d.draftMessageId ?? "", now, id, d.why ?? null,
      d.replyAll ? JSON.stringify(d.replyAll) : null, d.composedReply ? JSON.stringify(d.composedReply) : null, d.automated ? 1 : 0],
  );
  forgetLeftDraft(db, d.accountId, d.threadId);
  return getDraft(db, id)!;
}

/** The body Gmail now holds for the draft; `personEdited` sets the lock (it is never cleared here). */
export function setDraftBody(db: Database, id: string, bodyWritten: string, opts: { personEdited?: boolean } = {}, now = Date.now()): void {
  db.run(
    `UPDATE draft_records SET body_written = ?, updated_at = ?, person_edited = CASE WHEN ? THEN 1 ELSE person_edited END WHERE id = ?`,
    [bodyWritten, now, opts.personEdited ? 1 : 0, id],
  );
}

/** Gmail lost this draft: its record no longer names one there (a reply draft's id is its thread's, so a new draft on the
 *  thread would answer to it), and no press of its card can send. The record holds the text to write again, a person's edit
 *  included, however the rewrite ends. */
export function markDraftGone(db: Database, id: string, body: string, byPerson: boolean): void {
  db.run("UPDATE draft_records SET draft_id = '', body_written = ?, person_edited = CASE WHEN ? THEN 1 ELSE person_edited END WHERE id = ?",
    [body, byPerson ? 1 : 0, id]);
}

/** The card may not show this record's text (its publish failed, or its answer was lost): who the reply was composed for is
 *  dropped, so a rewrite is never taken for the reply the card shows, and goes on a card of its own (addressing.ts sameReply). */
export function markCardUnsure(db: Database, id: string): void {
  db.run("UPDATE draft_records SET composed_reply = NULL WHERE id = ?", [id]);
}

/** The thread's new Gmail draft becomes the one behind `card`'s card: its row takes that card's id, so the card's Send, its
 *  ledger key and its close all go on meaning this reply. `theirs`: the words are the person's. */
export function putOnCard(db: Database, newId: string, card: DraftRecord, theirs: boolean): DraftRecord {
  db.run("UPDATE draft_records SET id = ?, why = ?, automated = ?, person_edited = ? WHERE id = ?",
    [card.id, card.why, card.automated ? 1 : 0, theirs ? 1 : 0, newId]);
  return getDraft(db, card.id)!;
}

/** A record as it stands, to put back over the one that took its thread. */
export function keepRecord(db: Database, id: string): () => void {
  const row = db.query("SELECT * FROM draft_records WHERE id = ?").get(id) as Record<string, string | number | null> | null;
  return () => {
    if (!row) return;
    const columns = Object.keys(row);
    db.run(`INSERT OR REPLACE INTO draft_records (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(row));
  };
}

/** The person changed the draft outside its card (in Gmail): lock it against the agent. */
export function lockDraft(db: Database, id: string, now = Date.now()): void {
  db.run("UPDATE draft_records SET person_edited = 1, updated_at = ? WHERE id = ?", [now, id]);
}

/** The person answered the thread in Gmail itself: the draft is closed, not sent from its card. Its row stays, stamped
 *  with the reply's time and `sent_by` "replied-in-gmail", so the thread has no open draft (replied-in-gmail.ts). */
export function markDraftRepliedInGmail(db: Database, id: string, at: number): void {
  db.run("UPDATE draft_records SET sent_at = ?, sent_by = 'replied-in-gmail', updated_at = ? WHERE id = ? AND sent_at IS NULL", [at, Date.now(), id]);
}

/** The thread has no draft any more (discarded, expired, or deleted in Gmail). Gmail may still hold it, so the text this app
 *  wrote is kept in left_drafts; a draft the person edited is theirs and never is. */
export function deleteDraft(db: Database, id: string, now = Date.now()): void {
  db.transaction(() => {
    db.run(
      `INSERT INTO left_drafts (account_id, thread_id, draft_id, body, updated_at)
       SELECT account_id, thread_id, draft_id, body_written, ? FROM draft_records WHERE id = ? AND person_edited = 0
       ON CONFLICT(account_id, thread_id) DO UPDATE SET draft_id = excluded.draft_id, body = excluded.body, updated_at = excluded.updated_at`,
      [now, id],
    );
    db.run("DELETE FROM draft_records WHERE id = ?", [id]);
  })();
}

/** Gmail no longer holds the thread's left draft, or a new draft took its place. */
export function forgetLeftDraft(db: Database, accountId: string, threadId: string): void {
  db.run("DELETE FROM left_drafts WHERE account_id = ? AND thread_id = ?", [accountId, threadId]);
}

/** The Gmail draft id of the untouched draft this app left on the thread, when `gmailBody` is its text (sameDraftText: a reopened
 *  draft may carry Gmail's own "On … wrote:" line); else null (the text is the person's). It is a draft whose row is gone, or one closed because the person answered in Gmail itself. */
export function leftDraftId(db: Database, accountId: string, threadId: string, gmailBody: string): string | null {
  const closed = getDraftForThread(db, accountId, threadId);
  // A rewrite that landed though it was reported as failed: exactly the text the record was to be
  // written with. Anything more in it may be the person's, and is left alone.
  if (closed && !closed.draftId && sameDraftText(closed.bodyWritten, gmailBody)) return threadId;
  if (closed && !closed.personEdited && sameDraftText(closed.bodyWritten, gmailBody)) return closed.draftId;
  const left = db.query("SELECT draft_id, body FROM left_drafts WHERE account_id = ? AND thread_id = ?")
    .get(accountId, threadId) as { draft_id: string; body: string } | null;
  return left && sameDraftText(left.body, gmailBody) ? left.draft_id || threadId : null;
}

/**
 * The three-way compare (source draftStatus): `gmailBody` is the draft's text in Gmail now, null when Gmail no longer has
 * it. Exact on purpose: both sides come from the gmail skill's one extractor, and a false "untouched" overwrites the
 * person's own writing. When in doubt it reads "person-edited".
 */
export function draftStatus(record: Pick<DraftRecord, "bodyWritten">, gmailBody: string | null | undefined): DraftStatus {
  if (gmailBody === null || gmailBody === undefined) return "missing";
  return gmailBody === record.bodyWritten ? "untouched" : "person-edited";
}
