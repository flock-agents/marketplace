// The person pressed Send and Gmail no longer holds the draft: deleted there, or sent from there. When the reply surely has not
// gone, it is written again and sent on that press if it is the same text to the same people (send.ts replaceGone), else shown
// on a card of its own. This file only says which of the two it is.
import type { PlatformContext } from "@flock/app-sdk";
import { gmail } from "../ops";
import { isOwnMessage } from "../lib/own-message";
import { parseGmailDateTime } from "../lib/gmail-date";
import { ownAddresses } from "../own-addresses";
import { draftOnThread, mayEndInDraft, setDraftAside } from "../unsent-draft";
import { opensWithDraftText } from "./draft-text";
import type { DraftRecord } from "./records";

/** Does Gmail hold a draft on the thread? Null when it could not say: a slow page is not a missing draft. */
export async function gmailHoldsDraft(platform: PlatformContext, draft: Pick<DraftRecord, "accountId" | "threadId">): Promise<boolean | null> {
  const found = await gmail<{ draftId?: unknown }>(platform, "findDraftForThread", { threadId: draft.threadId }, draft.accountId);
  return found.ok && found.data && "draftId" in found.data ? !!found.data.draftId : null;
}

/** What the thread holds since the draft was made. */
export interface SinceDraft {
  /** Answered: by this very text, whoever Gmail names as its sender (an alias of theirs), or by anything the person wrote since. */
  answered: boolean;
  /** Anyone wrote since: the reply may no longer be what the person would send. */
  movedOn: boolean;
}

/** A message with no readable time counts as since. Null when it cannot be told. */
export async function sinceDraft(platform: PlatformContext, draft: DraftRecord): Promise<SinceDraft | null> {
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
  const written = messages.filter((m) => m && typeof m === "object");
  const isSince = (m: any): boolean => {
    const at = parseGmailDateTime(typeof m.date === "string" ? m.date : "");
    return at === null || at >= since;
  };
  return {
    answered: written.some((m) => opensWithDraftText(draft.bodyWritten, typeof m.body === "string" ? m.body : "") || (isOwnMessage(m, own) && isSince(m))),
    movedOn: written.some(isSince),
  };
}
