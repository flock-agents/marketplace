// The memory-extraction routine: the person's new mail into their memory, their TODOs and their family's calendar, then
// the routine's agent woken for the mail that may want a reply.
//
// Ported from Flock's built-in desk: memory-relay.ts (blockToItem, the relay's POST to /api/memory/extract) and the extract
// half of harvest-runner.ts (one call per block, a failed or deferred block left for the next run, the rows marked only
// once their facts were committed, the family run's one push). The read half is gather.ts (Task 2.3).
//
// One run, per account of the routine:
//   1. gather (gather.ts): read new mail under the mailbox lease and keep what the rules keep. A held mailbox ends the run
//      ok with the note; the next run reads it.
//   2. extract: `platform.memory.extract`, one item per call (EXTRACT_SERVABLE_ITEMS). Facts go to the paired agent's memory (the person's) and TODOs to their Home, as today: Flock writes both. A
//      chunk that fails (refused, timed out, or answered with a failed item) does not stop the next; its mail stays pending
//      and is offered again next run. A deferred chunk (Flock's hourly write limit) is left pending without a failure.
//   3. family: a personal mailbox whose person has a Family Calendar (`family.targets()`, asked once per run: ruling R14)
//      asks for its family items back (`source.familyCandidates`). They are planned into Family Calendar items and sent in
//      ONE import per run through Flock's gate (family/push.ts). A failed send, or an item refused or over the op's limits,
//      puts the to-dos Flock held on Home. With no Family Calendar, extraction answers as today (TODOs are Flock's rows).
//   4. hand over (seen.ts markHandedOver) everything that went into memory, so it is never extracted twice. Its
//      draft-eligible mail becomes a pending draft offer in the app's store.
//   5. voice: a mailbox with no voice and no crawl in flight starts one (voice/crawl.ts ensureVoiceCrawl), after the read
//      above released the mailbox; an existing mailbox from before this app is learned this way.
//   6. wake: the pending offers whose thread has no open draft go to the routine's agent, whoever it is: one line of
//      counts, the mail itself only in `data`, with the mailbox's voice: `{ mails, voice, voiceState }` (voice the block a
//      reply is written from, or null; voiceState "ready" | "none", as reply_context answers them). One wake is one
//      mailbox, so one voice. A wake that reached the agent clears them; a failed one keeps them for the next run, which
//      offers them again without extracting again.
//      RULING R22: while the mailbox's voice is "learning", no wake: its offers stay pending, and the wake is sent once the
//      voice settles (learned, or its crawl ended without one, or the 45-minute cap passed; voice/crawl.ts whenVoiceSettles),
//      through the routine's own wake, or by the next run, whichever comes first. A woken agent's create_draft would only be
//      refused, and nothing makes it retry.
// A run with a failure throws once everything else is done, so the owner's routine history shows it.
//
// CLOSURE (ruling R12). The extraction closes a TODO once the thread shows it done, but only a TODO the item carries
// (`context.openTasks`). The person's own reply, which usually finishes it, now reaches this routine as kept sent mail
// (gather, ruling R11), so the built-in desk's daily closure RE-READS are not needed for it. What is still missing is the
// list of the thread's open TODOs: they are Flock's board rows (source "gmail"), which `tasks.list` cannot see. The seam's
// optional `board.openTasks` is the proposed read; until Flock serves it, items carry none and nothing is closed here.
import type { RoutineContext } from "@flock/app-sdk";
import type { ImportPayload, MemoryExtractAnswer } from "@flock/app-sdk";
import { routineCtx, type OpenTaskWire, type RoutineCtx } from "../platform-ext";
import { getStore } from "../store";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import { blockAddressing } from "../lib/addressing";
import { localDayStart, processTimezone, todayIn } from "../lib/local-day";
import {
  gatherNewMail, gatherWaitingOutBusy, markLookbackExtractFailed, BOOKING_LOOKBACK, EARLIER_MESSAGE_MARK, type GatherResult, type KeptMail,
} from "./gather";
import { markHandedOver } from "./seen";
import { recordHarvestRun } from "../platform-ops";
import { harvestHourOf, isMemoryRunDue, routineSettings } from "./harvest-schedule";
import { FamilyPushBatch, NAMING_SCHEMA, cancellationsInMail, emailLabel, slugOf, type FamilyBlock, type HeldTask, type ImportCallResult, type KnownBooking, type Cancellation, knownByRef } from "../family/push";
import { householdNames, personFirstName } from "../family/context";
import { blockTaskGate, senderKindOf } from "../lib/task-gates";
import { voiceBlockOrNull } from "../voice/block";
import { ensureVoiceCrawl, voiceStateFor, whenVoiceSettles, type VoiceState } from "../voice/crawl";

/**
 * Items per memory.extract call: ONE. The answer carries one status for the whole call (failedItems / deferredItems are
 * counts, not per item), so with two items a failure of one would leave both pending and the next run would extract the
 * sibling Flock already wrote a second time (its TODOs minted again). One item per call gives each mail its own status.
 */
export const EXTRACT_SERVABLE_ITEMS = 1;

/** memory-relay MAX_RELAY_MESSAGES: how many messages of one thread ride the wire. */
const MAX_ITEM_MESSAGES = 200;
/** harvest-runner MAX_OPEN_TASKS_PER_BLOCK. */
const MAX_OPEN_TASKS_PER_ITEM = 20;
const SNIPPET_CHARS = 200;
const GMAIL = "gmail";

/** The wake's one line: counts only. */
export function wakeLine(n: number): string {
  return n === 1 ? "1 new mail may want a reply." : `${n} new mails may want a reply.`;
}

let log: (line: string) => void = (line) => console.log(line);
/** Tests: capture or silence the run's log lines (null restores the console). */
export function _setLogForTesting(fn: ((line: string) => void) | null): void {
  log = fn ?? ((line) => console.log(line));
}
const say = (accountId: string, what: string) => log(`[email-desk] memory-extraction account=${accountId} ${what}`);

// ---- the wire item -------------------------------------------------------------------------------------------------------

/** One message of a kept thread, as the extract item carries it (memory-relay messagesForWire). */
export interface ItemMessage { index: number; from: string; to?: string[]; cc?: string[]; text: string }

/** The thread kept apart, message by message, oldest first: KeptMail.body split back on its separator. */
export function messagesOf(body: string): ItemMessage[] {
  return body.split(THREAD_BODY_SEPARATOR).slice(0, MAX_ITEM_MESSAGES).map((raw, index) => {
    let text = raw.trim();
    if (text.startsWith(EARLIER_MESSAGE_MARK)) text = text.slice(EARLIER_MESSAGE_MARK.length).trim();
    const head = /^From:[ \t]*(.*)\n?/i.exec(text);
    const from = head ? head[1]!.trim() : "";
    if (head) text = text.slice(head[0].length).trim();
    return { index, from, text };
  });
}

/** The thread's text without the messages an earlier read already carried. */
export function newMessagesOf(body: string): string {
  return body.split(THREAD_BODY_SEPARATOR).filter((m) => !m.trim().startsWith(EARLIER_MESSAGE_MARK)).join(THREAD_BODY_SEPARATOR);
}

/** A link the person can click, on the right account (Flock's mailbox.ts gmailThreadLink); the journal's own otherwise. */
export function threadLink(email: string | null | undefined, threadId: string): string {
  return email
    ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(email)}#all/${encodeURIComponent(threadId)}`
    : `https://mail.google.com/mail/u/0/#inbox/${encodeURIComponent(threadId)}`;
}

/** The thread's open TODOs as the item carries them (harvest buildOpenTaskRefs): T1..Tn in the order they were made. The
 *  anchor is what Flock stored; Flock re-resolves it against its own row before closing anything. */
export function openTaskRefs(tasks: readonly OpenTaskWire[]): Array<Record<string, unknown>> {
  return [...tasks]
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(0, MAX_OPEN_TASKS_PER_ITEM)
    .map((t, i) => ({
      ref: `T${i + 1}`,
      id: t.id,
      title: t.title,
      ...(typeof t.why === "string" && t.why.trim() ? { why: t.why } : {}),
      anchor: typeof t.anchor === "number" ? t.anchor : null,
      createdAt: t.createdAt,
    }));
}

/** A kept mail as a /api/memory/extract item (memory-relay blockToItem). Enumerated, never spread; optional fields omitted. */
export function keptToItem(k: KeptMail, owner: { email: string | null }, openTasks: readonly OpenTaskWire[] = []): Record<string, unknown> {
  // Each message's To/Cc (Ruling P3-R13), aligned with the body's messages; a message the read did not address has none.
  const messages = messagesOf(k.body).map((m) => {
    const r = k.recipients?.[m.index];
    return { index: m.index, from: m.from, ...(r?.to ? { to: r.to } : {}), ...(r?.cc ? { cc: r.cc } : {}), text: m.text };
  });
  const participants = [...new Set(messages.map((m) => m.from).filter(Boolean))];
  const owners = owner.email ? [owner.email] : [];
  const context: Record<string, unknown> = {};
  // WHO WROTE IT (harvest toContentBlock, memory-relay blockToItem T1/T3/T11): a thread only the person wrote is labelled so
  // the extraction mints only their own commitments, never their asks of others (sent mail is kept now, R11); the other
  // end's kind caps a role or no-reply mailbox to one item. `addressing` is the thread's verdict from each message's To/Cc
  // (lib/addressing.ts blockAddressing), sent only when the read gave recipients and the person's address is known.
  const gate = blockTaskGate(messages, owners);
  if (gate.tasks && gate.selfAuthored) context.selfAuthored = true;
  context.senderKind = senderKindOf(messages, owners);
  if (owners.length) context.ownerAddresses = owners;
  if (owners.length && k.recipients?.length) context.addressing = blockAddressing(messages, owners);
  if (k.mailboxKind === "personal") context.mailboxKind = "personal";
  const refs = openTaskRefs(openTasks);
  if (refs.length > 0) context.openTasks = refs;
  const ts = Date.parse(k.date);
  const item: Record<string, unknown> = {
    id: k.threadId,
    text: k.body,
    timestamp: Number.isFinite(ts) ? new Date(ts).toISOString() : new Date().toISOString(),
    reference: threadLink(owner.email, k.threadId),
    context,
  };
  if (participants.length > 0) item.participants = participants;
  if (messages.length > 0) item.messages = messages;
  // The one-off booking re-read (booking-reread.ts): facts only. Its to-dos were made by the first read; asked again, Flock
  // would mint the ones already done a second time.
  if (k.reread) {
    item.hints = { extractTasks: false };
    context.tasksOff = "booking_reread";
  }
  return item;
}

/** The newest message's words, short: what the wake's data shows of a mail. */
function snippetOf(body: string): string {
  const last = messagesOf(body).at(-1)?.text ?? "";
  const flat = last.replace(/\s+/g, " ").trim();
  return flat.length <= SNIPPET_CHARS ? flat : `${flat.slice(0, SNIPPET_CHARS - 1).trimEnd()}…`;
}

// ---- the run -------------------------------------------------------------------------------------------------------------

export interface MemoryExtractionDeps {
  gather?: (ctx: RoutineCtx, accountId: string) => Promise<GatherResult>;
  handOver?: (ids: readonly string[]) => void;
  /** Start the mailbox's voice crawl when it has none (default voice/crawl.ts ensureVoiceCrawl). Awaited only until the
   *  crawl has the mailbox's turn; the crawl itself runs on in the background. */
  ensureVoice?: (ctx: RoutineCtx, accountId: string) => Promise<unknown>;
  /** The mailbox's voice for the wake (default voice/block.ts and voice/crawl.ts). */
  voiceFor?: (accountId: string) => { voice: string | null; voiceState: VoiceState };
  /** When a learning mailbox's voice settles (default voice/crawl.ts whenVoiceSettles); null when it is not learning. */
  voiceSettles?: (accountId: string) => Promise<void> | null;
  /** The clock the cadence is asked on (default Date.now). */
  now?: () => number;
}

/** The wake's voice: the block when there is one, else whether it is being learned. */
export function wakeVoice(accountId: string): { voice: string | null; voiceState: VoiceState } {
  const voice = voiceBlockOrNull(accountId);
  if (voice) return { voice, voiceState: "ready" };
  return { voice: null, voiceState: voiceStateFor(accountId) === "learning" ? "learning" : "none" };
}

/** The routine handler (flock.app.json routines[].handler "memory-extraction"). */
export async function memoryExtraction(ctx: RoutineContext): Promise<void> {
  await runMemoryExtraction(routineCtx(ctx));
}

export async function runMemoryExtraction(ctx: RoutineCtx, deps: MemoryExtractionDeps = {}): Promise<void> {
  const gather = deps.gather ?? ((c, a) => gatherWaitingOutBusy(() => gatherNewMail(c, a)));
  const handOver = deps.handOver ?? markHandedOver;
  const voice: Voice = {
    ensure: deps.ensureVoice ?? ((c, a) => ensureVoiceCrawl(c.platform as never, a)),
    of: deps.voiceFor ?? wakeVoice,
    settles: deps.voiceSettles ?? whenVoiceSettles,
  };
  const accounts = await routineAccounts(ctx);
  const failures: string[] = [];
  // RULING R25: the built-in desk's cadence (harvest-schedule.ts). A run on new mail reads a mailbox only when a harvest is
  // owed; "Run now" always reads. The run stamps the day at the moment it asked.
  const now = (deps.now ?? Date.now)();
  const hour = harvestHourOf(routineSettings(ctx.routine));
  const manual = ctx.trigger === "manual";
  for (const { accountId, email } of accounts) {
    if (!manual && !isMemoryRunDue(accountId, now, hour)) {
      // No read owed, but family facts a failed import kept go again on every run (one import call, no mailbox read).
      try { await retryHeldFamily(ctx, accountId, email); }
      catch (e: any) { say(accountId, `held family items not retried: ${e?.message ?? String(e)}`); }
      continue;
    }
    try {
      await runAccount(ctx, accountId, email, gather, handOver, voice, failures, true, now);
    } catch (e: any) {
      failures.push(`${accountId}: ${e?.message ?? String(e)}`);
    }
  }
  if (failures.length) throw new Error(failures.join("; "));
}

/** The routine's Gmail account (one per account for an event routine), else every Gmail account the agent holds. */
async function routineAccounts(ctx: RoutineCtx): Promise<Array<{ accountId: string; email: string | null }>> {
  let known: Array<{ accountId: string; email: string | null }> = [];
  try {
    const r = await ctx.platform.connectors.accounts?.(GMAIL);
    if (r?.ok) known = (r.data?.accounts ?? []).map((a) => ({ accountId: a.accountId, email: a.email ?? null }));
  } catch { /* the address is a nice-to-have: the routine's own account still runs */ }
  const own = ctx.routine.accounts?.[GMAIL];
  if (own) return [{ accountId: own, email: known.find((a) => a.accountId === own)?.email ?? null }];
  return known;
}

interface Voice {
  ensure: NonNullable<MemoryExtractionDeps["ensureVoice"]>;
  of: NonNullable<MemoryExtractionDeps["voiceFor"]>;
  settles: NonNullable<MemoryExtractionDeps["voiceSettles"]>;
}

async function runAccount(
  ctx: RoutineCtx,
  accountId: string,
  email: string | null,
  gather: NonNullable<MemoryExtractionDeps["gather"]>,
  handOver: NonNullable<MemoryExtractionDeps["handOver"]>,
  voice: Voice,
  failures: string[],
  wake: boolean,
  /** When the run asked whether the day was owed: the stamp a run that worked the whole mailbox records. Absent (the first
   *  read, which never asks: ruling R27), nothing is stamped and the next boundary stays owed. */
  stampAt?: number,
): Promise<{ outcome: "read" | "busy" | "stopped"; lookback?: GatherResult["lookback"] }> {
  const g = await gather(ctx, accountId);
  if (g.busy) {
    say(accountId, `ended: ${g.note ?? "mailbox busy"}`);
    await retryHeldFamily(ctx, accountId, email);
    return { outcome: "busy" };
  }
  if (g.note) say(accountId, g.note);

  const extracted: KeptMail[] = [];
  let failed = 0;
  let deferredChunks = 0;
  /** This run opened a family batch: it sent (or kept) any facts an earlier run kept, so they are not sent again below. */
  let heldTaken = false;
  if (g.kept.length > 0) {
    const personal = g.kept.some((k) => k.mailboxKind === "personal");
    const openTasks = await openTasksFor(ctx, g.kept);
    // RULING R14: family candidates only when this person has a Family Calendar to import into, asked once per run.
    // Otherwise the extraction answers as today and every TODO stays Flock's own row.
    const target = personal ? await familyTarget(ctx, accountId) : null;
    const family = target ? await openFamilyBatch(ctx, target) : null;
    // Family facts an earlier run's failed import kept ride in this run's one import.
    const held = family ? readHeldFamily(accountId) : null;
    if (family) heldTaken = true;
    if (family && held) family.batch.addHeld(held.blocks);

    // 2. EXTRACT, chunk by chunk.
    const reasons = new Set<string>();
    for (let i = 0; i < g.kept.length; i += EXTRACT_SERVABLE_ITEMS) {
      const chunk = g.kept.slice(i, i + EXTRACT_SERVABLE_ITEMS);
      const items = chunk.map((k) => keptToItem(k, { email }, openTasks.get(k.threadId)));
      const source: Record<string, unknown> = { type: "email", connectorSkill: GMAIL, account: accountId };
      if (family) source.familyCandidates = true;
      let r: Awaited<ReturnType<RoutineCtx["platform"]["memory"]["extract"]>>;
      try {
        r = await ctx.platform.memory.extract<MemoryExtractAnswer>(items, source);
      } catch (e: any) {
        r = { ok: false, reason: e?.message ?? String(e) };
      }
      if (!r.ok) {
        failed += chunk.length;
        reasons.add(r.skipped ? "not paired" : r.reason);
        // A failed CALL (timed out, rate limited, Flock down, not paired) says nothing about the mail: not counted against a
        // lookback row (review N3); the lookback's 7-day hold bounds it.
        continue;
      }
      const answer = (r.data ?? {}) as Partial<MemoryExtractAnswer>;
      // The family items Flock wrote and held come back whatever else happened: they are placed either way.
      if (family && Array.isArray(answer.family?.blocks)) family.batch.addBlocks(answer.family!.blocks);
      // One call answers for the whole chunk, so a failed item fails the chunk: it is offered again, never marked done.
      if ((answer.failedItems ?? 0) > 0) {
        failed += chunk.length;
        reasons.add("an item failed");
        lookbackFailed(accountId, chunk, "an item failed");
        continue;
      }
      if ((answer.deferredItems ?? 0) > 0) {
        say(accountId, `deferred ${chunk.length} mail(s): Flock's write limit; left for the next run`);
        deferredChunks++;
        continue;
      }
      extracted.push(...chunk);
    }
    if (failed > 0) {
      const why = [...reasons].join(", ");
      say(accountId, `extract failed for ${failed} mail(s): ${why}`);
      failures.push(`${failed} of ${g.kept.length} mails could not be read into memory (${why})`);
    }

    // A cancellation the mail itself states (read in code, not by the model: its wording does not change between reads).
    // Only the messages this read brought: an earlier one (EARLIER_MESSAGE_MARK) was scanned when it was new.
    if (family) for (const k of extracted) family.batch.addMailCancellations(k.threadId, cancellationsInMail(newMessagesOf(k.body), k.date));

    // 3. FAMILY: the run's one import.
    if (family && !family.batch.isEmpty) await flushFamily(ctx, accountId, email, family, held);
    else if (held) writeHeldFamily(accountId, null);

    // 4. HAND OVER everything that went into memory: it is never extracted again, whatever happens to the wake.
    if (extracted.length > 0) handOver(extracted.map((k) => k.messageId));
    // What may want a reply joins the pending draft offers (kept until a wake reaches the agent).
    addDraftOffers(extracted);
  }
  if (!heldTaken) await retryHeldFamily(ctx, accountId, email);

  // 5. VOICE: learn it if the mailbox has none (the read above has released the mailbox). Never fails the run.
  try {
    await voice.ensure(ctx, accountId);
  } catch (e: any) {
    say(accountId, `voice crawl not started: ${e?.message ?? String(e)}`);
  }

  // 6. WAKE for the pending draft offers: this run's and any an earlier failed wake left. The first read (lifecycle
  // initialize) does not wake: the draft offers its mail makes are kept, and the routine's next run wakes the agent for them.
  const woke = wake ? await wakeForOffers(ctx, accountId, voice, failures) : 0;
  // A run that read the mailbox and put every kept mail into memory is a finished harvest (last_harvest op). A failed chunk
  // leaves the day open.
  // STAMP ONLY A RUN THAT WORKED THE WHOLE MAILBOX (the source relay's rule): read through (no refused turn, no sign-in wall
  // or paused account), nothing left over the thread cap, every chunk taken by Flock. Mail left for good (past the age
  // cutoff, cold outreach) counts as worked. Anything else leaves the day owed, so the next boundary's run picks it up.
  const worked = failed === 0 && !g.stopped && !(g.overCap ?? 0) && deferredChunks === 0;
  if (stampAt !== undefined && worked) recordHarvestRun(accountId, stampAt);
  else if (stampAt !== undefined) say(accountId, `day left owed: ${g.stopped ? `mailbox not read (${g.stopped})` : g.overCap ? `${g.overCap} mail(s) over the run's cap` : deferredChunks ? "Flock's write limit" : "a chunk failed"}`);
  say(accountId, `kept=${g.kept.length} extracted=${extracted.length} failed=${failed} woke=${woke}`);
  return { outcome: g.stopped ? "stopped" : "read", ...(g.lookback ? { lookback: g.lookback } : {}) };
}

/** A lookback thread whose ITEM failed (the call answered, failedItems > 0) counts against its rows' attempts (gather.ts
 *  markLookbackExtractFailed): the lookback keeps a thread past the routine's horizon, so without this a mail Flock always
 *  refuses would be offered on every run for a week (review N2). A failed call does not count (review N3). Other mail ages
 *  out by the horizon, as before. */
function lookbackFailed(accountId: string, chunk: readonly KeptMail[], reason: string): void {
  for (const k of chunk) if (k.lookback) markLookbackExtractFailed(getStore(), accountId, k.threadId, `extract: ${reason}`);
}

/** The first read's window, as the built-in desk's landing read it (initialize.ts ONBOARDING_*): the recent weeks, the ten
 *  newest conversations, plus the booking lookback (gather.ts BOOKING_LOOKBACK: booking mail of the last 180 days, its own
 *  cap of 20). What it does not read is not carried forward: the daily window follows new mail only. */
export const FIRST_READ_WINDOW = { openDays: 14, horizonDays: 30, maxThreads: 10, lookback: BOOKING_LOOKBACK } as const;

// ---- the booking lookback, once per mailbox --------------------------------------------------------------------------------
// The first read looks back for booking mail; a mailbox whose first read finished before this version gets the same lookback
// once, on a tick (lifecycle.ts), without the person reconnecting Gmail. Its state is app_meta `booking-lookback:<account>`:
// done once the search answered (the threads it found stay the lookback's until read: gather.ts pendingLookbackThreads, so
// nothing else about the run decides it). Only a search that answered an error is a try (review N1): it waits
// LOOKBACK_BACKOFF_MS[tries - 1], and LOOKBACK_MAX_TRIES of them give it up (logged, marked done). Anything else that kept the
// search from running (a busy mailbox, a sign-in wall, a paused account, the account guard, a read that threw) is no try:
// the lookback stays owed and is asked again after LOOKBACK_WAIT_MS (growing, no cap). Kept in the db, so a restart does not retry early.

export const bookingLookbackKey = (accountId: string) => `booking-lookback:${accountId}`;
export const LOOKBACK_BACKOFF_MS = [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000] as const;
export const LOOKBACK_MAX_TRIES = 5;
/** The waits after runs in a row that could not search (no try, no cap): 15 min, 1 h, then 6 h each time. */
export const LOOKBACK_WAIT_MS = [15 * 60_000, 60 * 60_000, 6 * 60 * 60_000] as const;
/** `waits`: runs in a row that could not search (reset by a search). */
export interface BookingLookbackState { done?: number; givenUp?: boolean; tries: number; nextAt?: number; waits?: number }

export function bookingLookbackState(accountId: string): BookingLookbackState | null {
  const row = getStore().query("SELECT value FROM app_meta WHERE key = ?").get(bookingLookbackKey(accountId)) as { value: string } | null;
  if (!row) return null;
  try {
    const v = JSON.parse(row.value);
    if (v && typeof v === "object" && typeof v.tries === "number") return v as BookingLookbackState;
  } catch { /* an older mark: done */ }
  return { done: Number(row.value) || 1, tries: 0 };
}

export function bookingLookbackDone(accountId: string): boolean {
  return bookingLookbackState(accountId)?.done !== undefined;
}

/** Owed now: not done, and past the wait of its last run. */
export function bookingLookbackOwed(accountId: string, now: number): boolean {
  const st = bookingLookbackState(accountId);
  if (!st) return true;
  return st.done === undefined && (st.nextAt === undefined || now >= st.nextAt);
}

/** One run's lookback: "searched" (done), "error" (the search answered an error: a try, backed off, given up after the cap),
 *  or "not_run" (the mailbox kept it from searching: no try, asked again after LOOKBACK_WAIT_MS). */
export function recordLookbackTry(accountId: string, outcome: "searched" | "error" | "not_run", now: number): void {
  const prev = bookingLookbackState(accountId) ?? { tries: 0 };
  if (prev.done !== undefined) return;
  let next: BookingLookbackState;
  if (outcome === "searched") next = { done: now, tries: prev.tries };
  else if (outcome === "not_run") {
    const waits = (prev.waits ?? 0) + 1;
    next = { tries: prev.tries, waits, nextAt: now + LOOKBACK_WAIT_MS[Math.min(waits, LOOKBACK_WAIT_MS.length) - 1]! };
  }
  else {
    const tries = prev.tries + 1;
    if (tries >= LOOKBACK_MAX_TRIES) {
      next = { done: now, givenUp: true, tries };
      say(accountId, `booking lookback given up after ${tries} tries: its search answered an error each time`);
    } else next = { tries, nextAt: now + LOOKBACK_BACKOFF_MS[tries - 1]! };
  }
  getStore().run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [bookingLookbackKey(accountId), JSON.stringify(next), now],
  );
}

/** The catch-up's window: the lookback only (review I2): no inbox listing, no sent read, only the lookback's threads. */
export const LOOKBACK_CATCH_UP_WINDOW = { lookback: BOOKING_LOOKBACK, lookbackOnly: true } as const;

/**
 * The booking lookback for a mailbox read before it existed: the search and the threads it finds, through the routine's
 * per-account run (extract, family, hand over), with no wake and no day stamp, like the first read. Same outcomes as
 * runFirstRead. Never throws.
 */
export async function runBookingLookback(
  ctx: RoutineCtx, accountId: string, email: string | null, deps: MemoryExtractionDeps = {},
): Promise<"read" | "busy" | "failed"> {
  const gather = deps.gather ?? ((c, a) => gatherNewMail(c, a, LOOKBACK_CATCH_UP_WINDOW));
  return firstReadLike(ctx, accountId, email, gather, deps, "booking lookback");
}

/**
 * One mailbox's FIRST read (lifecycle initialize): the same per-account run as the routine's (gather, extract, hand over,
 * family, draft offers, the voice crawl's start), over the first read's window and without the wake. "read": the mailbox was
 * read through and every kept mail went into memory. "busy": another reader held the mailbox, nothing was read. "failed": the
 * read threw, stopped before the mailbox was read through (a refused turn, a sign-in wall), or a mail could not be put into memory (what stayed pending is offered again by the daily run). Never throws.
 */
export async function runFirstRead(
  ctx: RoutineCtx, accountId: string, email: string | null, deps: MemoryExtractionDeps = {},
): Promise<"read" | "busy" | "failed"> {
  const gather = deps.gather ?? ((c, a) => gatherNewMail(c, a, FIRST_READ_WINDOW));
  return firstReadLike(ctx, accountId, email, gather, deps, "first read");
}

async function firstReadLike(
  ctx: RoutineCtx, accountId: string, email: string | null,
  gather: NonNullable<MemoryExtractionDeps["gather"]>, deps: MemoryExtractionDeps, what: string,
): Promise<"read" | "busy" | "failed"> {
  const handOver = deps.handOver ?? markHandedOver;
  const voice: Voice = {
    // The first read starts no crawl of its own: initialize runs the voice stage next, and waits for it.
    ensure: deps.ensureVoice ?? (async () => undefined),
    of: deps.voiceFor ?? wakeVoice,
    settles: deps.voiceSettles ?? whenVoiceSettles,
  };
  const failures: string[] = [];
  const at = () => (deps.now ?? Date.now)();
  try {
    const run = await runAccount(ctx, accountId, email, gather, handOver, voice, failures, false);
    recordLookbackTry(accountId, run.lookback === "searched" ? "searched" : run.lookback === "failed" ? "error" : "not_run", at());
    const outcome = run.outcome;
    return outcome === "busy" ? "busy" : outcome === "stopped" || failures.length > 0 ? "failed" : "read";
  } catch (e: any) {
    say(accountId, `${what} failed: ${e?.message ?? String(e)}`);
    recordLookbackTry(accountId, "not_run", at());
    return "failed";
  }
}

// ---- pending draft offers ------------------------------------------------------------------------------------------------
// A mail that may want a reply is offered to the agent until a wake reaches it, or a draft exists for its thread. Kept in
// the app's own store (app_meta `draft-offer:<account>:<thread>`), so a failed wake costs a re-offer next run, never a
// second extraction (which would re-mint TODOs the person ticked, and pay the model again).

const OFFER_PREFIX = "draft-offer:";
const offerKey = (accountId: string, threadId: string) => `${OFFER_PREFIX}${accountId}:${threadId}`;
/** `at`: the offered mail's time (epoch ms), to tell it from an open draft written before it. */
interface DraftOffer { threadId: string; accountId: string; from: string; subject: string; snippet: string; at?: number }

/** Draft-eligible mail, one offer per thread; the newest mail of a thread replaces its older offer. */
function addDraftOffers(mail: readonly KeptMail[]): void {
  const db = getStore();
  const put = db.query(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  const now = Date.now();
  for (const k of mail) {
    if (!k.draftEligible) continue;
    const at = Date.parse(k.date);
    const offer: DraftOffer = {
      threadId: k.threadId, accountId: k.accountId, from: k.from, subject: k.subject, snippet: snippetOf(k.body),
      ...(Number.isFinite(at) ? { at } : {}),
    };
    put.run(offerKey(k.accountId, k.threadId), JSON.stringify(offer), now);
  }
}

// One wake at a time per mailbox: the run's wake and a held wake sent when the voice settles must not both send the same
// offers.
const wakeTurns = new Map<string, Promise<unknown>>();
function inWakeTurn<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
  const run = (wakeTurns.get(accountId) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => undefined);
  wakeTurns.set(accountId, tail);
  void tail.then(() => { if (wakeTurns.get(accountId) === tail) wakeTurns.delete(accountId); });
  return run;
}
/** Mailboxes with a held wake already waiting on their voice. */
const heldWakes = new Set<string>();
/** Tests: forget held wakes and wake turns. */
export function _resetWakesForTesting(): void {
  heldWakes.clear();
  wakeTurns.clear();
}

/** Wakes the routine's agent for this account's pending offers whose thread has no open draft. Returns how many it woke for.
 *  While the mailbox's voice is learning it wakes nobody and keeps the offers (ruling R22), and sends the wake once the voice
 *  settles. */
function wakeForOffers(ctx: RoutineCtx, accountId: string, voice: Voice, failures: string[], hold = true): Promise<number> {
  return inWakeTurn(accountId, () => wakeNow(ctx, accountId, voice, failures, hold));
}

/** `hold`: on a learning voice, also arrange the wake for when it settles. The settled wake itself never re-arranges one
 *  (a clock that disagrees with the cap's timer must not loop); the next run picks the offers up then. */
async function wakeNow(ctx: RoutineCtx, accountId: string, voice: Voice, failures: string[], hold: boolean): Promise<number> {
  const db = getStore();
  const prefix = offerKey(accountId, "");
  const rows = db.query("SELECT key, value FROM app_meta WHERE substr(key, 1, ?) = ? ORDER BY updated_at, key")
    .all(prefix.length, prefix) as { key: string; value: string }[];
  const open = db.query("SELECT updated_at FROM draft_records WHERE account_id = ? AND thread_id = ? AND sent_at IS NULL LIMIT 1");
  const drop = db.query("DELETE FROM app_meta WHERE key = ?");
  const offers: Array<{ key: string; offer: DraftOffer }> = [];
  for (const row of rows) {
    let offer: DraftOffer | null = null;
    try { offer = JSON.parse(row.value) as DraftOffer; } catch { offer = null; }
    // A broken row, or a thread drafted after this mail came: nothing left to offer. An open draft OLDER than the mail
    // never mutes the thread (it may be gone from Gmail, or its card expired): the mail is offered, and the agent updates
    // that draft (reply_context shows it), or writes a new one once create_draft finds the old one gone.
    if (!offer?.threadId) { drop.run(row.key); continue; }
    const draft = open.get(accountId, offer.threadId) as { updated_at: number } | null;
    if (draft && !(typeof offer.at === "number" && offer.at > draft.updated_at)) { drop.run(row.key); continue; }
    offers.push({ key: row.key, offer });
  }
  if (offers.length === 0) return 0;
  const v = voice.of(accountId);
  if (v.voiceState === "learning") {
    say(accountId, `holding ${offers.length} offer(s): the voice is still being learned`);
    if (hold) holdUntilVoiceSettles(ctx, accountId, voice);
    return 0;
  }
  const mails = offers.map(({ offer: o }) => ({ threadId: o.threadId, accountId: o.accountId, from: o.from, subject: o.subject, snippet: o.snippet }));
  let woke: Awaited<ReturnType<RoutineCtx["wakeAgent"]>>;
  try {
    woke = await ctx.wakeAgent(wakeLine(mails.length), { mails, voice: v.voice, voiceState: v.voiceState });
  } catch (e: any) {
    woke = { ok: false, reason: e?.message ?? String(e) };
  }
  if (!woke.ok) {
    const why = woke.skipped ? "not paired" : woke.reason;
    say(accountId, `could not wake the agent: ${why}; ${mails.length} offer(s) kept for the next run`);
    failures.push(`could not wake the agent (${why})`);
    return 0;
  }
  db.transaction(() => { for (const { key } of offers) drop.run(key); })();
  return mails.length;
}

/** Sends the held wake once the voice settles (once per mailbox at a time). The routine's wake is by routine id, so it works
 *  after this run has ended. A wake that fails then keeps the offers for the next run, as any failed wake does. Never throws. */
function holdUntilVoiceSettles(ctx: RoutineCtx, accountId: string, voice: Voice): void {
  if (heldWakes.has(accountId)) return;
  const settles = voice.settles(accountId);
  if (!settles) return; // not learning any more: the next run wakes
  heldWakes.add(accountId);
  void settles
    .then(() => {
      heldWakes.delete(accountId);
      return wakeForOffers(ctx, accountId, voice, [], false);
    })
    .then((n) => { if (n > 0) say(accountId, `woke for ${n} held offer(s) once the voice settled`); })
    .catch((e: any) => { heldWakes.delete(accountId); say(accountId, `held wake failed: ${e?.message ?? String(e)}`); });
}

/** The kept threads' open TODOs, when Flock serves them (seam `board.openTasks`); none otherwise. Never throws. */
async function openTasksFor(ctx: RoutineCtx, mail: readonly KeptMail[]): Promise<Map<string, OpenTaskWire[]>> {
  const byThread = new Map<string, OpenTaskWire[]>();
  const read = ctx.platform.board?.openTasks;
  if (!read) return byThread;
  try {
    const r = await read({ connectorSkill: GMAIL, threadKeys: [...new Set(mail.map((k) => k.threadId))] });
    if (!r.ok) return byThread;
    for (const t of r.data?.tasks ?? []) {
      if (!t || typeof t.id !== "string" || typeof t.threadKey !== "string" || typeof t.title !== "string" || typeof t.createdAt !== "number") continue;
      byThread.set(t.threadKey, [...(byThread.get(t.threadKey) ?? []), t]);
    }
  } catch { /* no closure this run; the next run asks again */ }
  return byThread;
}

// ---- the family push -----------------------------------------------------------------------------------------------------

/** `target` null: no Family Calendar this run (a kept batch only, sent nowhere). */
interface FamilyRun { batch: FamilyPushBatch; tz: string; target: string | null }

/** The Family Calendar this person's mail may go to (the oldest group's), or null: none, a Flock without the import, or an
 *  unreadable answer. Asked once per run (ruling R14). Never throws. */
async function familyTarget(ctx: RoutineCtx, accountId: string): Promise<string | null> {
  const fam = ctx.platform.family;
  if (!fam?.targets || !fam.importEvents) return null;
  try {
    const t = await fam.targets();
    const ids = t.ok ? t.data?.appIds ?? [] : [];
    if (ids.length > 1) say(accountId, `family_push_target ${ids[0]} (the oldest group's); not used: ${ids.slice(1).join(", ")}`);
    return ids[0] ?? null;
  } catch {
    return null;
  }
}

async function openFamilyBatch(ctx: RoutineCtx, target: string | null): Promise<FamilyRun> {
  const tz = processTimezone();
  const [names, first] = await Promise.all([householdNames(ctx), personFirstName(ctx)]);
  return { tz, target, batch: new FamilyPushBatch({ sourceId: ctx.platform.appId, label: emailLabel(first), today: todayIn(tz), tz, familyNames: names }) };
}

/** `held`: what an earlier failed import kept (already in the batch); a failed call keeps the facts again under its first
 *  time, and any other outcome clears it. */
async function flushFamily(ctx: RoutineCtx, accountId: string, email: string | null, run: FamilyRun, held: HeldFamily | null): Promise<void> {
  const fam = ctx.platform.family;
  let kept = false;
  // Flock's gate picks the calendar (the same oldest group's this run was told of); the target only says there is one.
  const send = async (payload: ImportPayload): Promise<ImportCallResult> => {
    if (!run.target || !fam?.importEvents) return { ok: false, error: "no Family Calendar to import into" };
    const r = await fam.importEvents(payload);
    return r.ok ? { ok: true, answer: r.data?.answer } : { ok: false, error: r.skipped ? "not paired" : (r.message ?? r.reason) };
  };
  const out = await run.batch.flush({
    send,
    name: ctx.platform.model?.json
      ? async (prompt) => {
        const r = await ctx.platform.model!.json({ ...prompt, schema: NAMING_SCHEMA, tier: "fast", maxTokens: 2000, purpose: "family-calendar-names" });
        if (!r.ok) throw new Error(`${r.code}: ${r.message}`);
        return r.json !== undefined ? JSON.stringify(r.json) : r.text ?? "";
      }
      : undefined,
    publishTasks: (tasks) => publishHome(ctx, email, tasks, run.tz),
    log: (outcome, detail) => say(accountId, `${outcome} ${detail}`),
    hold: (blocks) => { writeHeldFamily(accountId, { since: held?.since ?? Date.now(), blocks }); kept = true; },
    known: readKnownBookings(accountId, todayIn(run.tz)),
    remember: (pushed) => rememberBookings(accountId, pushed, todayIn(run.tz)),
    pendingCancels: readPendingCancels(accountId),
    keepCancels: (unmatched, matched) => keepPendingCancels(accountId, unmatched, matched),
  });
  if (!kept && held) writeHeldFamily(accountId, null);
  say(accountId, `family push to ${run.target} ok=${out.ok} sent=${out.sent} fellBack=${out.fellBack} home=${out.tasksPublished} held=${out.held}`);
}

// ---- the bookings this app pushed ------------------------------------------------------------------------------------------
// What a later cancellation is matched against (family/push.ts planCancellations): app_meta `family-pushed:<account>`, one
// entry per ref the calendar took, kept until its day has passed, at most KNOWN_BOOKINGS_MAX (the newest dates kept).

const KNOWN_BOOKINGS_MAX = 300;
const knownBookingsKey = (accountId: string) => `family-pushed:${accountId}`;

export function readKnownBookings(accountId: string, today: string): KnownBooking[] {
  const row = getStore().query("SELECT value FROM app_meta WHERE key = ?").get(knownBookingsKey(accountId)) as { value: string } | null;
  if (!row) return [];
  try {
    const v = JSON.parse(row.value) as Record<string, KnownBooking>;
    return Object.values(v ?? {}).filter((k) => k && typeof k.ref === "string" && typeof k.date === "string" && k.date >= today);
  } catch { return []; }
}

function rememberBookings(accountId: string, pushed: readonly KnownBooking[], today: string): void {
  // Merged per ref, never replaced: a later push of the same ref may carry fewer ids (live 35871: the 3 Dec booking was
  // re-recorded with no ids, and its cancellation then matched nothing).
  const kept = knownByRef([...readKnownBookings(accountId, today), ...pushed]).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, KNOWN_BOOKINGS_MAX);
  getStore().run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [knownBookingsKey(accountId), JSON.stringify(Object.fromEntries(kept.map((k) => [k.ref, k]))), Date.now()],
  );
}

// ---- cancellations waiting for their booking -------------------------------------------------------------------------------
// A cancellation that matched no booking yet (its booking mail not read yet: the lookback reads newest first, 20 a run) is
// kept in app_meta `family-cancels-pending:<account>` for PENDING_CANCEL_MS and tried again by every later push.

export const PENDING_CANCEL_MS = 30 * 24 * 60 * 60 * 1000;
const pendingCancelsKey = (accountId: string) => `family-cancels-pending:${accountId}`;
type KeptCancel = Cancellation & { keptAt: number };

function readKept(accountId: string): KeptCancel[] {
  const row = getStore().query("SELECT value FROM app_meta WHERE key = ?").get(pendingCancelsKey(accountId)) as { value: string } | null;
  if (!row) return [];
  try {
    const v = JSON.parse(row.value);
    return (Array.isArray(v) ? v : []).filter((c: KeptCancel) => c?.fact?.content && typeof c.keptAt === "number" && Date.now() - c.keptAt < PENDING_CANCEL_MS);
  } catch { return []; }
}

export function readPendingCancels(accountId: string): Cancellation[] {
  return readKept(accountId).map(({ keptAt: _k, ...c }) => c);
}

function keepPendingCancels(accountId: string, unmatched: readonly Cancellation[], matched: readonly Cancellation[]): void {
  const done = new Set(matched.map((c) => c.fact.content));
  const kept = new Map(readKept(accountId).filter((c) => !done.has(c.fact.content)).map((c) => [c.fact.content, c]));
  for (const c of unmatched) if (!kept.has(c.fact.content)) kept.set(c.fact.content, { ...c, keptAt: Date.now() });
  const db = getStore();
  if (kept.size === 0) { db.run("DELETE FROM app_meta WHERE key = ?", [pendingCancelsKey(accountId)]); return; }
  db.run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [pendingCancelsKey(accountId), JSON.stringify([...kept.values()]), Date.now()],
  );
}

// ---- family facts kept across runs ----------------------------------------------------------------------------------------
// An import call that failed (Family Calendar unreachable, an answer without results) keeps the run's family facts in
// app_meta `family-held:<account>`, like the draft offers; their to-dos went on Home as always. Every later run of the routine
// sends them again (with that run's own items, or alone when it reads nothing), until the calendar answers. With no Family
// Calendar they wait. After FAMILY_HELD_MAX_MS they are dropped: by then Calendar Desk has offered them, and the push's own
// gate drops any whose day has passed.

export const FAMILY_HELD_MAX_MS = 3 * 24 * 60 * 60 * 1000;
const heldFamilyKey = (accountId: string) => `family-held:${accountId}`;
interface HeldFamily { since: number; blocks: FamilyBlock[] }

export function readHeldFamily(accountId: string): HeldFamily | null {
  const row = getStore().query("SELECT value FROM app_meta WHERE key = ?").get(heldFamilyKey(accountId)) as { value: string } | null;
  if (!row) return null;
  try {
    const h = JSON.parse(row.value) as HeldFamily;
    return typeof h?.since === "number" && Array.isArray(h.blocks) && h.blocks.length > 0 ? h : null;
  } catch { return null; }
}

function writeHeldFamily(accountId: string, held: HeldFamily | null): void {
  const db = getStore();
  if (!held) { db.run("DELETE FROM app_meta WHERE key = ?", [heldFamilyKey(accountId)]); return; }
  db.run(
    "INSERT INTO app_meta (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [heldFamilyKey(accountId), JSON.stringify(held), Date.now()],
  );
}

/** Sends the kept family facts alone, when this run has no import of its own. Never throws. */
async function retryHeldFamily(ctx: RoutineCtx, accountId: string, email: string | null): Promise<void> {
  try {
    const held = readHeldFamily(accountId);
    if (!held) return;
    if (Date.now() - held.since >= FAMILY_HELD_MAX_MS) {
      writeHeldFamily(accountId, null);
      say(accountId, `family_push_held_dropped ${held.blocks.length} mail(s) kept since ${new Date(held.since).toISOString()}`);
      return;
    }
    const target = await familyTarget(ctx, accountId);
    if (!target) { say(accountId, `family_push_held ${held.blocks.length} mail(s) wait: no Family Calendar yet`); return; }
    const run = await openFamilyBatch(ctx, target);
    run.batch.addHeld(held.blocks);
    if (run.batch.isEmpty) { writeHeldFamily(accountId, null); return; }
    await flushFamily(ctx, accountId, email, run, held);
  } catch (e: any) {
    say(accountId, `held family items not retried: ${e?.message ?? String(e)}`);
  }
}

/** Home, for the family to-dos the push could not take: one of this app's TODOs each, keyed on its thread and title. */
async function publishHome(ctx: RoutineCtx, email: string | null, held: HeldTask[], tz: string): Promise<number> {
  let n = 0;
  for (const h of held) {
    const t = h.task;
    const due = dueOf(t.due ?? null, tz);
    const r = await ctx.platform.tasks.publish({
      title: t.title,
      sourceRef: `todo:${h.threadKey}#${slugOf(t.title)}`,
      deeplink: threadLink(email, h.threadKey),
      ...(t.detail ? { body: t.detail } : {}),
      ...(due ? { due: due.at, dueTimed: due.timed } : {}),
      context: { threadId: h.threadKey, audience: t.audience ?? "family" },
    });
    if (r.ok) n++;
  }
  return n;
}

function dueOf(due: string | null, tz: string): { at: number; timed: boolean } | null {
  if (!due) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    const at = localDayStart(due, tz);
    return at === null ? null : { at, timed: false };
  }
  const at = Date.parse(due);
  return Number.isFinite(at) ? { at, timed: true } : null;
}
