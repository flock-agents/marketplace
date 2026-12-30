// The person pressed Send and Gmail no longer holds the draft (deleted there, or replaced by another one that went): the
// text they approved is on the card, so the reply is written again rather than refused (live 2026-12-30: "Not sent. Try
// again in a moment.", for ever). Nothing here sends; send.ts does, once this has put the draft back.
//
// Only a draft Gmail says it does not hold is written again: a slow page is not a missing draft. And only while the person
// has not answered the thread since the draft was written, and the reply still reaches the people the card names.
import type { PlatformContext } from "@flock/app-sdk";
import { getStore } from "../store";
import { gmail } from "../ops";
import { isOwnMessage } from "../lib/own-message";
import { parseGmailDateTime } from "../lib/gmail-date";
import { ownAddresses } from "../own-addresses";
import { answeredMessage, publishDraftCard } from "./card";
import { composedReplyOf, type ComposedReply } from "./addressing";
import { opensWithDraftText } from "./draft-text";
import { getDraft, putDraftBack, type DraftRecord } from "./records";

export type WrittenAgain =
  | { kind: "written"; draft: DraftRecord }
  /** The person has answered the thread since. */
  | { kind: "answered" }
  | { kind: "failed"; reason: string };

/** Does Gmail hold a draft on the thread? Null when it could not say. */
export async function gmailHoldsDraft(platform: PlatformContext, draft: DraftRecord): Promise<boolean | null> {
  const found = await gmail<{ draftId?: unknown }>(platform, "findDraftForThread", { threadId: draft.threadId }, draft.accountId);
  return found.ok && found.data && "draftId" in found.data ? !!found.data.draftId : null;
}

/** Has the person written on the thread since the draft was made, whoever wrote last? A last message of theirs with no readable
 *  time counts. Null when the thread could not be read. */
async function answeredSince(platform: PlatformContext, draft: DraftRecord): Promise<boolean | null> {
  const read = await gmail<{ messages?: unknown }>(platform, "getThread", { threadId: draft.threadId, bypassCache: true }, draft.accountId);
  const messages = read.ok ? read.data?.messages : null;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const own = await ownAddresses(platform);
  const since = Math.floor(draft.updatedAt / 60_000) * 60_000;
  return messages.some((m, i) => {
    if (!m || typeof m !== "object" || !isOwnMessage(m, own)) return false;
    const at = parseGmailDateTime(typeof m.date === "string" ? m.date : "");
    return at === null ? i === messages.length - 1 : at >= since;
  });
}

const reached = (r: ComposedReply): string => [...r.to, ...r.cc].map((a) => a.toLowerCase()).sort().join(",");

export async function writeDraftAgain(platform: PlatformContext, draft: DraftRecord, body: string, byPerson: boolean): Promise<WrittenAgain> {
  const db = getStore();
  const answered = await answeredSince(platform, draft);
  if (answered === null) return { kind: "failed", reason: "the draft is gone from Gmail, and the email could not be read to write it again" };
  if (answered) return { kind: "answered" };

  const to = answeredMessage(db, draft.accountId, draft.threadId, await ownAddresses(platform));
  const written = await gmail<{ draftId?: unknown; draftMessageId?: unknown; bodyAsSaved?: unknown }>(platform, "createReplyDraft", {
    threadId: draft.threadId, to: to?.address || to?.from || "", body, ...(to?.subject ? { subject: to.subject } : {}),
  }, draft.accountId);
  const draftId = written.ok && typeof written.data?.draftId === "string" ? written.data.draftId : "";
  const saved = written.ok && typeof written.data?.bodyAsSaved === "string" ? written.data.bodyAsSaved : "";
  if (!draftId || !opensWithDraftText(body, saved)) {
    return { kind: "failed", reason: `the draft is gone from Gmail and could not be written again${written.ok ? "" : ` (${written.reason})`}` };
  }
  const composed = composedReplyOf(written.ok ? written.data : null);
  putDraftBack(db, draft.id, {
    draftId, draftMessageId: written.ok && typeof written.data?.draftMessageId === "string" ? written.data.draftMessageId : "",
    bodyWritten: saved, composedReply: composed, personEdited: byPerson,
  });
  const now = getDraft(db, draft.id)!;
  await publishDraftCard(platform, now);
  // The card named who it goes to when they pressed: anyone else is theirs to see first.
  if (draft.composedReply && (!composed || reached(composed) !== reached(draft.composedReply))) {
    return { kind: "failed", reason: "the reply now goes to other people than the card said. Look at the card, then press Send again" };
  }
  return { kind: "written", draft: now };
}
