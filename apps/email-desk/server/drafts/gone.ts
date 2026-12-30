// The person pressed Send and Gmail no longer holds the draft: deleted there, or sent from there. Such a press never sends
// (live 2026-12-30: the card answered "Not sent. Try again in a moment." for ever). When the reply surely has not gone, it is
// written again on a card of its own, which shows its text and who it reaches; that card's Send is the approval. This file only
// says which of the two it is.
import type { PlatformContext } from "@flock/app-sdk";
import { gmail } from "../ops";
import { isOwnMessage } from "../lib/own-message";
import { parseGmailDateTime } from "../lib/gmail-date";
import { ownAddresses } from "../own-addresses";
import { draftOnThread, mayEndInDraft, setDraftAside } from "../unsent-draft";
import { opensWithDraftText } from "./draft-text";
import type { DraftRecord } from "./records";

/** Does Gmail hold a draft on the thread? Null when it could not say: a slow page is not a missing draft. */
export async function gmailHoldsDraft(platform: PlatformContext, draft: DraftRecord): Promise<boolean | null> {
  const found = await gmail<{ draftId?: unknown }>(platform, "findDraftForThread", { threadId: draft.threadId }, draft.accountId);
  return found.ok && found.data && "draftId" in found.data ? !!found.data.draftId : null;
}

/**
 * Has the thread been answered: by this very text, whoever Gmail names as its sender (an alias of theirs), or by anything the
 * person wrote since the draft was made? A message of theirs with no readable time counts. Null when it cannot be told.
 */
export async function answeredAlready(platform: PlatformContext, draft: DraftRecord): Promise<boolean | null> {
  const own = await ownAddresses(platform);
  const read = await gmail<{ messages?: unknown }>(platform, "getThread", { threadId: draft.threadId, bypassCache: true }, draft.accountId);
  if (!read.ok || own.size === 0) return null;
  // Gmail shows an unsent draft as their newest message: ours, when an earlier rewrite landed after all. Never an answer.
  let isDraft: boolean | null = false;
  const ask = draftOnThread((functionName, params) => gmail(platform, functionName, params, draft.accountId));
  const sent = await setDraftAside(read.data, draft.threadId, own, async (id) => (isDraft = await ask(id)));
  if (mayEndInDraft(read.data, own) && isDraft === null) return null;
  const messages = (sent.read as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(messages) || messages.length === 0) return null;
  const since = Math.floor(draft.updatedAt / 60_000) * 60_000;
  return messages.some((m) => {
    if (!m || typeof m !== "object") return false;
    if (opensWithDraftText(draft.bodyWritten, typeof m.body === "string" ? m.body : "")) return true;
    if (!isOwnMessage(m, own)) return false;
    const at = parseGmailDateTime(typeof m.date === "string" ? m.date : "");
    return at === null || at >= since;
  });
}
