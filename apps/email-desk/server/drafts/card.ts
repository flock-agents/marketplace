// The draft's approval card on Home (Op contract "Draft card shape"; Twitter desk routes/drafts.ts publishDraftCard, the
// built-in desk's approval-card.ts buildDraftCardBody). One card per draft, `draft:<id>`; publishing again upserts it, so
// an agent's update shows the new body on the same card and Flock re-posts its line.
//
// The card names the record, never the text: Send runs this app's `send_draft` with `{ id }`, which re-reads the draft as
// it stands at the press (passesEdit hands it the person's edit; byReply lets their "send" reply be the press). What the
// card shows: the message being answered (the built-in card's message block) and the draft.
import type { Database } from "bun:sqlite";
import type { PlatformContext } from "@flock/app-sdk";
import { rfc5322Actor } from "../journal";
import { isOwnAddress, isOwnMessage, type OwnAddresses } from "../lib/own-message";
import { ownAddressesOn } from "../own-addresses";
import { PREVIEW_SEPARATOR, THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import { getStore } from "../store";
import type { DraftRecord } from "./records";
import { getFollowUp } from "../routines/follow-up-store";

export const DRAFT_SOURCE_PREFIX = "draft:";
export const draftSourceRef = (id: string): string => `${DRAFT_SOURCE_PREFIX}${id}`;

/** What a card shows of one text at most (the built-in card's CARD_BODY_MAX). */
const CARD_TEXT_MAX = 8000;
/** The longest To or Cc line Flock takes on a card. */
const CARD_LINE_MAX = 500;
const DEFAULT_WHY = "A reply is drafted for you. Nothing sends until you press Send.";
const FOLLOW_UP_WHY = "No reply yet, so a follow-up is drafted for you.";

let log: (line: string) => void = (line) => console.warn(line);
/** Tests: silence (or capture) the card's warnings; null restores console.warn. */
export function _setLogForTesting(fn: ((line: string) => void) | null): void {
  log = fn ?? ((line) => console.warn(line));
}

/** The message a reply answers: who wrote it and what it said. */
export interface AnsweredMessage {
  /** The journal event id of the message, when it came from the journal. */
  eventId: string | null;
  /** As shown: "Name <addr>", or the address alone. */
  from: string;
  address: string;
  /** The sender's name for the card's title; the address when no name is known. */
  name: string;
  to?: string;
  date?: string;
  subject?: string;
  body: string;
  quoted?: string;
}

const clip = (s: string, max = CARD_TEXT_MAX): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function shown(name: string, address: string): string {
  if (name && address && name !== address) return `${name} <${address}>`;
  return address || name;
}

/** The text of the newest message of a stored thread written by `address` (the separator format each message opens with
 *  `From: <who>`), without its From line. Falls back to the newest message of all. */
function messageText(threadBody: string, address: string): string {
  const parts = threadBody.split(THREAD_BODY_SEPARATOR).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return "";
  const lower = address.toLowerCase();
  const pick = [...parts].reverse().find((p) => !!lower && /^From:/i.test(p) && p.split("\n", 1)[0]!.toLowerCase().includes(lower))
    ?? parts[parts.length - 1]!;
  return pick.replace(/^From:[^\n]*\n?/i, "").trim();
}

/**
 * The message the draft answers. The reply_messages row reply_context keeps (the built-in card's source) when there is
 * one, else the journal: the thread's newest message that is not the person's own (own-message.ts), else its newest at all
 * (mail to themselves, or one nobody answered). Null when this copy holds nothing of the thread.
 */
export function answeredMessage(db: Database, accountId: string, threadId: string, own: OwnAddresses): AnsweredMessage | null {
  const kept = db.query("SELECT * FROM reply_messages WHERE account_id = ? AND thread_id = ?").get(accountId, threadId) as any;
  const rows = db.query(
    `SELECT e.event_id, e.actor, e.ts, e.raw, e.preview, COALESCE(c.body, e.body) AS body
       FROM ingest_events e
       LEFT JOIN ingest_content c ON c.source_id = e.source_id AND c.account_id = e.account_id AND c.event_id = e.event_id
      WHERE e.account_id = ? AND e.thread_key = ?
      ORDER BY e.ts DESC, e.created_at DESC`,
  ).all(accountId, threadId) as any[];
  const parse = (s: unknown): Record<string, unknown> => { try { return typeof s === "string" && s ? JSON.parse(s) : {}; } catch { return {}; } };
  const journal = rows.map((r) => ({ ...r, raw: parse(r.raw), actor: parse(r.actor) }));
  const newest = journal.find((r) => !isOwnMessage({ from: r.actor.email, raw: r.raw }, own)) ?? journal[0];

  if (kept && str(kept.from_addr) && str(kept.body)) {
    const who = rfc5322Actor(kept.from_addr);
    const address = who.email || str(kept.from_addr);
    return {
      eventId: newest?.event_id ?? null,
      from: str(kept.from_addr), address, name: who.email ? str(who.name) || address : address,
      ...(str(kept.to_addrs) ? { to: str(kept.to_addrs) } : {}),
      ...(str(kept.date_text) ? { date: str(kept.date_text) } : {}),
      ...(str(kept.subject) ? { subject: str(kept.subject) } : {}),
      body: str(kept.body),
      ...(str(kept.quoted) ? { quoted: str(kept.quoted) } : {}),
    };
  }
  if (!newest) return null;
  const address = str(newest.actor.email);
  const rawName = str(newest.actor.name);
  const name = rawName && !rawName.includes("@") ? rawName : address || rawName;
  const subject = str(newest.raw.subject) || str(newest.preview).split(PREVIEW_SEPARATOR)[0]!.trim();
  const body = (typeof newest.body === "string" && newest.body.trim() ? messageText(newest.body, address) : "")
    || str(newest.raw.snippet) || str(newest.preview);
  return {
    eventId: newest.event_id,
    from: shown(name, address),
    address,
    name,
    ...(Number.isFinite(newest.ts) ? { date: new Date(newest.ts).toISOString() } : {}),
    ...(subject ? { subject } : {}),
    body,
  };
}

/** Who the draft goes to, as the card and Flock's line say it: the people Gmail put on the reply, else the set a rule may
 *  send to, else the sender of the message being answered. `name` is the first of them who is not the person, for the title
 *  (Gmail puts the person's own other mailbox first when it wrote last). */
function recipientsShown(draft: DraftRecord, m: AnsweredMessage | null, own: OwnAddresses): { to: string; cc: string; name: string } {
  const composed = draft.composedReply;
  if (!composed) return { to: draft.replyAll?.to ?? m?.from ?? "", cc: draft.replyAll?.cc ?? "", name: rfc5322Actor(draft.replyAll?.to ?? "").name || m?.name || "" };
  // Gmail's compose gives bare addresses; the names are the ones already known on this thread.
  const known = new Map([m?.from, draft.replyAll?.to].map((who) => rfc5322Actor(who)).filter((a) => a.email).map((a) => [a.email.toLowerCase(), a.name]));
  const nameOf = (address: string): string => known.get(address) || address;
  const other = [...composed.to, ...composed.cc].find((a) => !isOwnAddress(a, own)) ?? composed.to[0]!;
  return { to: composed.to.map((a) => shown(nameOf(a), a)).join(", "), cc: composed.cc.join(", "), name: nameOf(other) };
}

/** Publishes (or re-publishes) the draft's card as it stands now. Never throws: the draft is already in Gmail, and a card
 *  that failed is logged, not a failed draft. */
export async function publishDraftCard(platform: PlatformContext, draft: DraftRecord, opts: { republished?: boolean } = {}): Promise<boolean> {
  try {
    const own = await ownAddressesOn(platform, draft.accountId, draft.threadId);
    const m = answeredMessage(getStore(), draft.accountId, draft.threadId, own);
    const goesTo = recipientsShown(draft, m, own);
    const blocks: Record<string, unknown>[] = [];
    if (m) {
      blocks.push({
        type: "message", from: m.from,
        ...(m.to ? { to: m.to } : {}), ...(m.date ? { date: m.date } : {}), ...(m.subject ? { subject: m.subject } : {}),
        body: clip(m.body),
        ...(m.quoted ? { quoted: clip(m.quoted) } : {}),
      });
    }
    blocks.push({ type: "draft", from: "You", to: clip(goesTo.to, CARD_LINE_MAX), ...(goesTo.cc ? { cc: clip(goesTo.cc, CARD_LINE_MAX) } : {}), body: clip(draft.bodyWritten) });

    // An "always follow up" rule's draft (follow-up-store.ts): Flock scopes its card as a follow-up to these people, the
    // scope of that rule, so the rule sends it.
    const fu = getFollowUp(draft.accountId, draft.threadId);
    const followUp = fu?.draftId === draft.id;
    const published = await platform.tasks.publish({
      title: followUp ? (fu?.recipientName ? `Follow up with ${fu.recipientName}` : "Follow up on an email you sent") : `Reply to ${goesTo.name || "this email"}`,
      sourceRef: draftSourceRef(draft.id),
      // An upgrade moving the person's existing card under this copy: not a new draft, so Flock does not notify about it.
      ...(opts.republished ? { republished: true } : {}),
      context: {
        why: draft.why || (followUp ? FOLLOW_UP_WHY : DEFAULT_WHY),
        ...(followUp ? { followUp: true } : {}),
        // The copy's own agent, whoever it is (an Inbox Assistant, the Butler, any agent the person paired): never the
        // caller's, never an assumed PA.
        agentId: platform.pairedAgent?.id,
        // The draft's Gmail thread and mailbox (F-R16): Flock's thread-keyed checks (dedup, Sent view, Discuss seed) read them.
        threadId: draft.threadId,
        accountId: draft.accountId,
        // Who the reply reaches, derived in code (drafts/addressing.ts): a standing mail rule in Flock sends the card only
        // when these name exactly its people. Left out when unknown, so no rule sends it.
        ...(draft.replyAll ? { to: draft.replyAll.to, cc: draft.replyAll.cc, replyAllRecipients: draft.replyAll.recipients } : {}),
        // Made in one of this copy's routine runs (Ruling P3-R14/R15): only then may a standing rule send it. Never set
        // for a draft the person asked for in chat.
        ...(draft.automated ? { automated: true } : {}),
        card: { blocks, draftSaveOp: "update_draft" },
      },
      actions: [{
        id: "send", label: "Send", kind: "primary", sideEffect: true,
        executor: { mode: "app", op: "send_draft", opArgs: { id: draft.id }, passesEdit: true, byReply: true },
      }],
    });
    if (!published.ok) {
      log(`[email-desk] card publish refused for draft ${draft.id}: ${published.skipped ? published.reason : (published.message ?? published.reason)}`);
      return false;
    }
    return true;
  } catch (e: any) {
    log(`[email-desk] card publish threw for draft ${draft.id}: ${e?.message ?? e}`);
    return false;
  }
}

/** Takes the draft's card off Home. Idempotent; never throws. `reason` tells Flock why (e.g. "replied": the person answered
 *  the thread in Gmail itself, so nothing was sent from the card). */
export async function withdrawDraftCard(platform: Pick<PlatformContext, "tasks">, id: string, reason?: string): Promise<void> {
  try {
    const r = await platform.tasks.withdraw(draftSourceRef(id), ...(reason ? [{ reason }] as const : []));
    if (!r.ok && !r.skipped) log(`[email-desk] card withdraw failed for draft ${id}: ${r.message ?? r.reason}`);
  } catch (e: any) {
    log(`[email-desk] card withdraw threw for draft ${id}: ${e?.message ?? e}`);
  }
}
