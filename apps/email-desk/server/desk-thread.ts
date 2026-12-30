// Which of this person's mailboxes a thread is in, for the drafting ops (reply_context, create_draft).
//
// The journal answers first: a thread the routines gathered is known with no Gmail call. A thread it does not hold (older
// than the first read's window, or mail the routine skipped) is still the person's own when they ask about it: the op
// reads it from Gmail on demand, under the mailbox's read turn and as one of THIS copy's own accounts, keeps it in the
// journal like a gathered thread, and goes on with the usual draft rules. Only a thread Gmail does not have, or one named
// under an account this copy does not hold, is refused. No other account is ever asked.
//
// A caller may name the mailbox by its account id or its address (an agent is mostly shown the address).
import type { PlatformContext } from "@flock/app-sdk";
import { getStore } from "./store";
import { appendEvents, GMAIL_SOURCE, normalizeInboxRow, setEventBody } from "./journal";
import { isOwnMessage, ownAddressSet, type OwnAddresses } from "./lib/own-message";
import { threadText } from "./routines/gather";
import { gmailRefusal, notInMailboxRefusal, unknownAccountRefusal, type DraftRefusal } from "./drafts/rules";
import type { ReadTurnResult } from "./platform-ext";
import { closeIfRepliedInGmail } from "./replied-in-gmail";
import { draftOnThread, setDraftAside, type UnsentDraft } from "./unsent-draft";
import { ownAddresses } from "./own-addresses";

/** One thread read's timeout (gather's THREAD_TIMEOUT_MS): a read, not the write budget of a draft. */
const READ_TIMEOUT_MS = 90_000;
export const REPLY_CONTEXT_CONSUMER = "email-desk:reply-context";

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const safeParse = (s: string): unknown => { try { return JSON.parse(s); } catch { return null; } };

/** The account this copy read the thread in: the journal holds a row of it (in `accountId`'s mailbox, when named). */
export function deskThreadAccount(threadId: string, accountId: string): string | null {
  if (!threadId) return null;
  const db = getStore();
  const row = (accountId
    ? db.query("SELECT account_id FROM ingest_events WHERE thread_key = ? AND account_id = ? LIMIT 1").get(threadId, accountId)
    : db.query("SELECT account_id FROM ingest_events WHERE thread_key = ? ORDER BY ts DESC LIMIT 1").get(threadId)) as { account_id: string } | null;
  return row?.account_id ?? null;
}

export type ThreadRead =
  | { status: "found"; read: any; unsentDraft: UnsentDraft | null }
  | { status: "missing" }
  | { status: "failed"; reason: string };

const hasMessages = (read: any): boolean =>
  !!read && typeof read === "object" && Array.isArray(read.messages) && read.messages.length > 0;

/** Gmail's getThread under the mailbox's read turn, released on every path. "missing": Gmail answered and has no such
 *  thread (no messages, or its own not-found code). "failed": the turn was refused or the read failed. */
export async function readThreadInTurn(platform: PlatformContext, accountId: string, threadId: string): Promise<ThreadRead> {
  if (!platform.connectors.readTurn) return { status: "failed", reason: "this Flock has no read turns" };
  let turn: ReadTurnResult;
  try {
    turn = await platform.connectors.readTurn(accountId, REPLY_CONTEXT_CONSUMER, { skillId: "gmail" });
  } catch (e: any) { return { status: "failed", reason: String(e?.message ?? e) }; }
  if (!turn.ok) return { status: "failed", reason: turn.reason || "the mailbox is busy" };
  try {
    const ask = (functionName: string, params: Record<string, unknown>) => platform.connectors.exec<unknown>({
      skillId: "gmail", functionName, params, accountHint: accountId, timeoutMs: READ_TIMEOUT_MS, turnId: turn.data.turnId,
    });
    const r = await ask("getThread", { threadId });
    if (!r.ok) {
      if (/NOT_FOUND/i.test(String((r as { code?: unknown }).code ?? ""))) return { status: "missing" };
      return { status: "failed", reason: (r as { message?: string }).message ?? r.reason };
    }
    let raw: any = typeof r.data === "string" ? safeParse(r.data) : r.data;
    if (!hasMessages(raw)) return { status: "missing" };
    const own = await ownAddresses(platform);
    const lookup = draftOnThread(ask);
    let noDraft = false;
    const first = await setDraftAside(raw, threadId, own, async (id) => {
      const held = await lookup(id);
      noDraft = held === false;
      return held;
    });
    // The person's own newest message, and no draft in Gmail now: the connector may have remembered one they deleted since.
    if (noDraft) {
      const again = await ask("getThread", { threadId, bypassCache: true });
      const fresh: any = again.ok ? (typeof again.data === "string" ? safeParse(again.data) : again.data) : null;
      if (hasMessages(fresh)) raw = fresh;
    }
    const { read, unsentDraft } = noDraft ? { read: raw, unsentDraft: null } : { read: first.read as any, unsentDraft: first.draft };
    // The person may have answered it in Gmail itself: the thread's open items close (replied-in-gmail.ts). Never throws.
    await closeIfRepliedInGmail(platform, accountId, threadId, read);
    return { status: "found", read, unsentDraft };
  } catch (e: any) {
    return { status: "failed", reason: String(e?.message ?? e) };
  } finally {
    try { await turn.data.release(); } catch { /* released by its ttl otherwise */ }
  }
}

interface CopyAccount { accountId: string; email: string }

/** This copy's own Gmail accounts (the person's), with their addresses. None when Flock cannot say: fails closed. */
async function copyAccounts(platform: PlatformContext): Promise<CopyAccount[]> {
  try {
    const r = await platform.connectors.accounts?.("gmail");
    if (r?.ok) return (r.data?.accounts ?? []).map((a) => ({ accountId: a.accountId, email: a.email ?? "" }));
  } catch { /* none known */ }
  return [];
}

/** The one account `named` is: its exact id, else its whole address, ignoring case only. Null for none, or for an address
 *  two accounts share: never a guess. */
function accountNamed(accounts: CopyAccount[], named: string): CopyAccount | null {
  const byId = accounts.find((a) => a.accountId === named);
  if (byId) return byId;
  const byAddress = accounts.filter((a) => a.email.toLowerCase() === named.toLowerCase());
  return byAddress.length === 1 ? byAddress[0]! : null;
}

/** Keeps an on-demand read in the journal like a gathered thread: one row for its newest message from someone other than
 *  the person (else its newest), with the thread's text parked on it. */
function keepThread(accountId: string, threadId: string, read: any, own: OwnAddresses): void {
  const messages: any[] = read.messages;
  const theirs = [...messages].reverse().find((m) => !isOwnMessage(m ?? {}, own)) ?? messages[messages.length - 1];
  const body = str(theirs?.body);
  const row = normalizeInboxRow({
    id: threadId, from: str(theirs?.from), subject: str(read.subject), snippet: body.slice(0, 200), dateFull: str(theirs?.date),
  }, accountId);
  const db = getStore();
  appendEvents(db, accountId, [row]);
  const text = threadText(read);
  if (text) setEventBody(db, { sourceId: GMAIL_SOURCE, accountId, eventId: row.eventId }, text);
}

/**
 * The mailbox a drafting op works the thread in, or its refusal. `named`: the caller's account id or address, "" for none
 * (then the mailbox that has the thread). `read`: Gmail's read when this call had to fetch the thread (so the caller need
 * not read it again).
 */
export async function resolveDeskThread(
  platform: PlatformContext, threadId: string, named: string,
): Promise<{ accountId: string; read?: unknown; unsentDraft?: UnsentDraft | null } | DraftRefusal> {
  if (!threadId) return notInMailboxRefusal();
  const known = deskThreadAccount(threadId, named);
  if (known) return { accountId: known };

  const accounts = await copyAccounts(platform);
  const account = named ? accountNamed(accounts, named) : null;
  if (named && !account) return unknownAccountRefusal(accounts);
  // Named by its address: the journal, which knows accounts by id, answers now.
  if (account && deskThreadAccount(threadId, account.accountId)) return { accountId: account.accountId };
  const candidates = account ? [account] : accounts;
  let failed: string | null = null;
  for (const a of candidates) {
    const got = await readThreadInTurn(platform, a.accountId, threadId);
    if (got.status === "found") {
      keepThread(a.accountId, threadId, got.read, ownAddressSet(accounts.map((x) => x.email)));
      return { accountId: a.accountId, read: got.read, unsentDraft: got.unsentDraft };
    }
    if (got.status === "failed") failed ??= got.reason;
  }
  return failed ? gmailRefusal("read this email thread", failed) : notInMailboxRefusal();
}
