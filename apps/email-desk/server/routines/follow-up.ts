// The follow-up routine: sent mail nobody answered raises a TODO for the person's paired agent, and an answer withdraws it.
//
// Ported from Flock's built-in desk: follow-up-runner.ts (the daily pass, its caps and its day stamp), follow-up-rules.ts
// (lib/follow-up-rules.ts), follow-up-store.ts (follow-up-store.ts here) and the sent list of sent-source.ts. Once a day
// per mailbox (the routine runs on each hourly new-mail event and gates itself on the person's follow-up hour, as the source
// did): list the recent sent threads, read the few old enough to matter (print view, which leaves mail unread), keep those
// where the PERSON spoke last N business days ago, and raise ONE TODO per thread: `tasks.publish` with the source ref
// `follow-up:<threadId>`, addressed to the paired agent (never an assumed PA). A reply withdraws it (`tasks.withdraw`).
//
// WHAT CHANGED FROM THE BUILT-IN DESK. It woke the Inbox Assistant in a session of its own with the day's candidates, gave
// that session a grant to draft a follow-up on exactly those threads, judged the session's turn (`considered`, `nudged`,
// `not_needed`) and discarded its untouched draft when a reply landed. None of that is here: the routine writes no draft and
// wakes no agent, save for an "always" rule's threads (below). The TODO is the offer, and the person (with their agent, when they ask) decides. So the grant window, the
// wake outcome handling and the settle's draft proofs are gone; the statuses are `waiting`, `offered` (the TODO is up) and
// `replied` (answered, or closed because the person wrote again). The person's follow-up rules stay: a dropped kind raises
// nothing, a "send follow-ups to" rule for the same people stands over the drop (read from Flock, readFollowUpRules).
//
// AN "ALWAYS FOLLOW UP" RULE SENDS (owner decision 2026-11-23, as the built-in desk did). A thread whose people (To and Cc,
// the person left out) are exactly a "send follow-ups to" rule's raises no TODO: once the mailbox is let go, the routine
// wakes the copy's paired agent in its own run with those threads as data (`followUps`), and the row waits (`drafting`).
// The agent writes each with create_draft; made in this routine's run (Flock's x-flock-routine-id), it is a routine-made
// follow-up draft (ops.ts marks the row `drafted`, the card says `followUp: true`), so Flock's rule send (Ruling
// P3-R14/R15) sends it, once, through the card's own send_draft and its ledger. A wake that fails raises the TODO at once;
// a draft that has not come DRAFT_WAIT_MS after the wake (or after a usage hold ends) raises it on a later run. A thread
// whose send is in doubt (an in_flight ledger row, SEND_UNCONFIRMED) is not woken for: it waits for the next run.
//
// EVERY GMAIL READ runs inside ONE read turn (`connectors.readTurn(account, "email-desk:follow-up")`), released on every path
// out. A held or paused mailbox, or a refusal from the account guard, leaves the day due. A heavy day spans ticks: a pass
// reads at most `maxReads` threads, remembers what it read today, and the next tick carries on; the day is stamped only
// when the sent list was worked through or the daily limit was reached.
//
// THE REPLY CHECK IS CHEAP. Every run (hourly, before the daily gate) looks in the journal, which the gather keeps, for a
// message on a TODO's thread newer than the TODO that is neither sent mail nor the person's own: that is a reply, with no
// Gmail read. The daily pass catches the rest when it reads the thread again.
import { createTransport, readAppEnv, type RoutineContext } from "@flock/app-sdk";
import { NO_READ_TURNS, routineCtx, type ReadTurnResult, type RoutineCtx } from "../platform-ext";
import { getStore } from "../store";
import { SENT_LIST_MAX, sentQuery } from "../journal";
import { extractEmailAddress } from "../lib/email-address";
import { decideNudgeEligibility, nextFollowUpAction, ownerMsgKey, businessDaysSetting, type NudgeThread, type FollowUpStatus } from "../lib/follow-up-rules";
import { followUpKindForTo } from "../lib/reply-context";
import { isOwnAddress, isOwnMessage, ownAddressSet } from "../lib/own-message";
import { ownAddresses } from "../own-addresses";
import { addBusinessDays } from "../lib/business-days";
import { parseGmailDate, parseGmailDateTime } from "../lib/gmail-date";
import { processTimezone } from "../lib/local-day";
import { stopReason } from "./gather";
import { threadLink } from "./memory-extraction";
import { mailDeletedAt } from "../mail-data";
import { closeIfRepliedInGmail } from "../replied-in-gmail";
import { draftsInMailbox, setDraftAside } from "../unsent-draft";
import { threadSendInDoubt } from "../drafts/send-check";
import {
  followUpRef, getFollowUp, listAwaitingDrafts, listFollowUps, listFollowUpsOfferedSince, lastFollowUpRunAt, markFollowUpDrafting,
  putFollowUp, recordFollowUpRun, type FollowUpRow,
} from "./follow-up-store";
export { followUpRef };

/** The read turn's consumer name: Flock's lease and its logs say who holds the mailbox. */
export const FOLLOW_UP_CONSUMER = "email-desk:follow-up";
/** One pass's worst case: the sent list (up to 2 min), then up to MAX_READS_PER_PASS paced thread reads of up to 90 s each
 *  (about 25 min in all), with room to spare. A turn that still ends mid-pass answers `turn_mismatch`, which stops the
 *  pass with the day left due (gather.ts stopReason). */
export const FOLLOW_UP_TURN_TTL_MS = 40 * 60_000;
const GMAIL = "gmail";
const LIST_TIMEOUT_MS = 2 * 60_000;
const THREAD_TIMEOUT_MS = 90_000;
/** Thread reads per pass (ruling M6): paced reads must fit the turn; a heavier day continues on the next hourly tick. */
const MAX_READS_PER_PASS = 15;
/** Owner decision 2026-09-24: follow-ups for at most 25 threads a day per mailbox, by default. */
const DEFAULT_DAILY_LIMIT = 25;
/** The pause between thread reads: a background pass reads like a person, not a crawler. */
const READ_PACE_MS = 1500;
const SETTLE_MAX_ROWS = 5000;
/** How long the woken agent has to write an "always" rule's follow-up before the TODO is raised instead. */
export const DRAFT_WAIT_MS = 45 * 60_000;
/** The words of the person's message a wake shows. */
const WAKE_SNIPPET_CHARS = 400;

export interface FollowUpConfig { hour: number; businessDays: number; lookbackDays: number; dailyLimit: number; maxReads: number }

/** The routine's settings, with defaults. Reads per pass are a fixed cap, not derived from the daily limit. */
export function followUpConfig(filter: Record<string, unknown> = {}): FollowUpConfig {
  const rawHour = filter.followUpHour;
  const hour = rawHour !== undefined && rawHour !== null && rawHour !== "" && Number.isFinite(Number(rawHour)) ? Number(rawHour) : 8;
  const dailyLimit = Number(filter.dailyLimit) >= 1 ? Math.floor(Number(filter.dailyLimit)) : DEFAULT_DAILY_LIMIT;
  return {
    hour,
    // 0 is a real setting ("follow up the same day", for trying the routine out); only an absent, blank, non-numeric or
    // negative value falls back to the default of 3.
    businessDays: businessDaysSetting(filter.businessDays),
    lookbackDays: Number(filter.lookbackDays) > 0 ? Number(filter.lookbackDays) : 14,
    dailyLimit,
    maxReads: MAX_READS_PER_PASS,
  };
}

/** The person's follow-up rules, as Flock answers them for the addresses asked about (GET /api/apps/:appId/follow-up-rules):
 *  `always`, the people sets of their "send follow-ups to" rules; `never`, the asked addresses whose follow-up kind they
 *  dropped. Null when they could not be read. */
export interface FollowUpRules { always: string[][]; never: string[] }

export interface FollowUpDeps {
  now: () => number;
  tz: () => string;
  sleep: (ms: number) => Promise<void>;
  log: (line: string) => void;
  /** The person's follow-up rules for these addresses. Default: Flock's route, with the app's own token. */
  rules?: (who: string[]) => Promise<FollowUpRules | null>;
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim().toLowerCase()).filter(Boolean) : [];

/** Flock's answer for this copy's own person (the route answers only an Email Desk copy, with its own token). Null on any
 *  failure, an unpaired app or an older Flock without the route: the routine then drops nothing. */
export async function readFollowUpRules(who: string[]): Promise<FollowUpRules | null> {
  const env = readAppEnv();
  if (!env.configured) return null;
  const q = new URLSearchParams();
  for (const w of who) q.append("who", w);
  const r = await createTransport(env).request<{ always?: unknown; never?: unknown }>("GET", `/api/apps/${encodeURIComponent(env.appId)}/follow-up-rules?${q}`);
  if (!r.ok || !r.data || typeof r.data !== "object") return null;
  const always = Array.isArray(r.data.always) ? r.data.always.map(strings).filter((p) => p.length > 0) : [];
  return { always, never: strings(r.data.never) };
}
const realDeps = (): FollowUpDeps => ({
  now: () => Date.now(),
  tz: () => processTimezone(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  log: (line) => console.log(line),
});

export interface FollowUpTally {
  /** True when the day's work is done and the caller should stamp it: the sent list was worked through or the daily limit was
   *  reached. False (the day stays due; the next tick continues) when there is no mailbox address, the mailbox was held, the
   *  sent list failed, the account guard stopped the pass, the read cap stopped it with rows left, or a TODO did not publish
   *  (the first such pass of the day; the second closes the day, ruling M12). */
  completed: boolean;
  listed: number; read: number; offered: number; settled: number;
  /** Threads an "always" rule covers that the agent was woken to write. */
  woke: number;
}

function localDateKey(ms: number, tz: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
}
function localHour(ms: number, tz: string): number {
  return parseInt(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hour12: false }).format(new Date(ms)), 10) % 24;
}
export function isFollowUpDue(lastRunAt: number | null, now: number, hour: number, tz: string): boolean {
  if (localHour(now, tz) < hour) return false;
  return lastRunAt === null || localDateKey(lastRunAt, tz) !== localDateKey(now, tz);
}

/** A first name for the TODO: the first To's display name, else the first piece of its local part ("priya.shah@x" -> "Priya"). */
function fallbackName(to: string[]): string {
  const first = (to[0] ?? "").trim();
  if (!first) return "";
  const display = first.match(/^\s*"?([^"<]+?)"?\s*</)?.[1]?.trim();
  if (display && !display.includes("@")) return display.split(/\s+/)[0]!;
  const local = extractEmailAddress(first).split("@")[0] ?? "";
  const piece = local.split(/[._+-]/)[0] ?? "";
  return piece ? piece[0]!.toUpperCase() + piece.slice(1) : "";
}

/** What this local day has already done per account, in memory (a restart only costs re-reads): threads read today that need
 *  no second read today, so the next tick of a heavy day continues past them; and passes whose TODOs failed to publish
 *  (the source's ruling M12: a second such pass in one local day closes the day instead of re-reading every tick). */
interface DayMemory { day: string; read: Set<string>; publishFailures: number }
const passMemory = new Map<string, DayMemory>();
function dayMemory(accountId: string, day: string): DayMemory {
  const m = passMemory.get(accountId);
  if (m && m.day === day) return m;
  const fresh = { day, read: new Set<string>(), publishFailures: 0 };
  passMemory.set(accountId, fresh);
  return fresh;
}
export function _resetFollowUpPassMemoryForTesting(): void { passMemory.clear(); }

/** States that are a final answer for their message until new mail lands on the thread. */
const DECIDED = new Set<FollowUpStatus>(["offered", "drafting", "drafted", "replied"]);

const plain = (s: string): string => s.replace(/[–\u2014]/g, "-").replace(/--+/g, "-").replace(/\s+/g, " ").trim();

function parsed(data: unknown): any {
  if (typeof data !== "string") return data;
  try { return JSON.parse(data); } catch { return null; }
}

/** Takes a thread's TODO down. True when it is gone (or never was up); false leaves the row as it was for the next run. */
async function withdrawTodo(ctx: RoutineCtx, row: FollowUpRow, deps: FollowUpDeps): Promise<boolean> {
  if (row.status !== "offered") return true;
  try {
    const r = await ctx.platform.tasks.withdraw(followUpRef(row.threadId), { reason: "replied" });
    if (r.ok || r.skipped) return true;
    deps.log(`[email-desk] follow-up ${row.accountId}/${row.threadId}: withdraw failed (${r.message ?? r.reason}); left for the next run`);
  } catch (e: any) {
    deps.log(`[email-desk] follow-up ${row.accountId}/${row.threadId}: withdraw threw (${e?.message ?? e}); left for the next run`);
  }
  return false;
}

/** They replied: the TODO comes down and the row is closed. Marks the row `replied` only once the TODO is gone. */
async function settleOne(ctx: RoutineCtx, row: FollowUpRow, deps: FollowUpDeps): Promise<boolean> {
  if (!(await withdrawTodo(ctx, row, deps))) return false;
  putFollowUp({ ...row, status: "replied", checkedAt: deps.now() });
  return true;
}

interface Candidate {
  threadId: string; ownerMsgKey: string; subject: string; recipientName: string; to: string[]; sentAt: number;
  /** An "always follow up" rule covers exactly its people: the agent writes it, the rule sends it. */
  auto?: { cc: string[]; body: string };
}

export async function runFollowUpForAccount(
  ctx: RoutineCtx, accountId: string, owner: string, cfgIn: Pick<FollowUpConfig, "businessDays" | "lookbackDays" | "dailyLimit" | "maxReads">,
  deps: FollowUpDeps = realDeps(),
): Promise<FollowUpTally> {
  const cfg = cfgIn;
  const tally: FollowUpTally = { completed: false, listed: 0, read: 0, offered: 0, settled: 0, woke: 0 };
  const me = owner.trim().toLowerCase();
  if (!me) { deps.log(`[email-desk] follow-up ${accountId}: no mailbox address, skipped`); return tally; }
  const now = deps.now();
  const tz = deps.tz();
  const own = ownAddressSet([me, ...(await ownAddresses(ctx.platform))]);
  const otherMailboxes = ownAddressSet([...own].filter((a) => a !== me));

  // Today's room under the daily limit: TODOs already raised today (a second Run now) count.
  const today = localDateKey(now, tz);
  const mem = dayMemory(accountId, today);
  const offeredToday = listFollowUpsOfferedSince(accountId, now - 36 * 3600_000)
    .filter((r) => r.offeredAt !== null && localDateKey(r.offeredAt, tz) === today).length;
  const room = Math.max(0, cfg.dailyLimit - offeredToday);
  if (room === 0) {
    deps.log(`[email-desk] follow-up ${accountId}: the daily limit of ${cfg.dailyLimit} is already raised today, nothing read`);
    tally.completed = true;
    return tally;
  }

  const turn: ReadTurnResult = ctx.platform.connectors.readTurn
    ? await ctx.platform.connectors.readTurn(accountId, FOLLOW_UP_CONSUMER, { skillId: GMAIL, ttlMs: FOLLOW_UP_TURN_TTL_MS })
    : NO_READ_TURNS;
  if (!turn.ok) {
    const code = "code" in turn ? turn.code : undefined;
    deps.log(`[email-desk] follow-up ${accountId}: ${turn.skipped ? "not connected to Flock" : code === "busy" ? "mailbox busy" : `could not take the mailbox (${turn.reason})`}; day left due`);
    return tally;
  }
  const { turnId } = turn.data;
  const gmail = <T = unknown>(fn: string, params: Record<string, unknown>, timeoutMs: number) =>
    ctx.connectors.exec<T>(GMAIL, fn, params, { account: accountId, turnId, timeoutMs });

  // After "Delete my mail data" (R29): sent mail from before the delete raises nothing again.
  const deletedAt = mailDeletedAt();
  const readRules = deps.rules ?? readFollowUpRules;
  const candidates: Candidate[] = [];
  const hasDraft = draftsInMailbox((fn, params) => gmail(fn, params, LIST_TIMEOUT_MS));
  let limitReached = false;
  let cappedWithRowsLeft = false;
  let stopped = false;
  try {
    const listed = await gmail("searchEmails", { query: sentQuery(cfg.lookbackDays), maxResults: SENT_LIST_MAX }, LIST_TIMEOUT_MS);
    if (!listed.ok) {
      const stop = stopReason(listed);
      deps.log(`[email-desk] follow-up ${accountId}: ${stop ? `stopped by the account guard (${stop})` : "sent list failed"}; day left due`);
      return tally;
    }
    const data = parsed(listed.data);
    const rows = (Array.isArray(data) ? data : []) as Array<{ id: string; dateFull?: string; date?: string }>;
    tally.listed = rows.length;

    for (const row of rows) {
      if (candidates.length >= room) { limitReached = true; break; }
      if (!row?.id) continue;
      // Read earlier today with nothing to raise (or already raised today): an earlier tick's work.
      if (mem.read.has(row.id)) continue;
      // Coarse age filter off the row date (day-precise for older mail): never read a thread that cannot possibly be due.
      // A row we cannot date is read (fail toward looking, not skipping).
      const rowAt = parseGmailDateTime(row.dateFull ?? "") ?? parseGmailDate(row.date ?? "", new Date(now));
      if (deletedAt !== null && rowAt !== null && rowAt <= deletedAt) { mem.read.add(row.id); continue; }
      let prev = getFollowUp(accountId, row.id);
      // A thread we hold a row for is read whatever its age: the person may have written again, or they may have replied
      // (a newer sent-list date), and the TODO has to come down.
      if (!prev && rowAt !== null && addBusinessDays(rowAt, cfg.businessDays, tz) > now + 24 * 3600_000) continue;
      // Nothing on the thread since we last decided it (the sent list dates a thread by its newest message): skipped BEFORE
      // reading, so it never spends the read cap. An undatable row is read.
      if (prev && DECIDED.has(prev.status) && rowAt !== null && rowAt <= prev.checkedAt) continue;

      // The cap is checked only when another read is actually needed, so a pass whose remaining rows are all skipped
      // without a read still counts as having worked the list.
      if (tally.read >= cfg.maxReads) { cappedWithRowsLeft = true; break; }
      if (tally.read > 0) await deps.sleep(READ_PACE_MS);
      tally.read++;
      // bypassCache: the message key is the raw date string, whose format differs between print and thread view, so a
      // thread-view cache entry served here would change the key.
      const res = await gmail("getThread", { threadId: row.id, view: "print", bypassCache: true }, THREAD_TIMEOUT_MS);
      if (!res.ok) {
        const stop = stopReason(res);
        if (stop) { deps.log(`[email-desk] follow-up ${accountId}: stopped by the account guard (${stop}); day left due`); stopped = true; break; }
        continue; // not remembered: the next tick reads it again
      }
      const { read: thread, draft: unsentDraft } = await setDraftAside(parsed(res.data) as NudgeThread | null, row.id, own, hasDraft);
      // The person may have answered it in Gmail itself: the thread's open items close (replied-in-gmail.ts), and the row
      // is read again so the pass works from what is open now.
      if (thread) {
        await closeIfRepliedInGmail(ctx.platform, accountId, row.id, thread);
        prev = getFollowUp(accountId, row.id);
      }
      const last = thread?.messages?.[thread.messages.length - 1];
      // Sent from another of the person's mailboxes: that one's pass follows it up, so a thread both hold raises one TODO.
      const lastIsOwner = !!last && isOwnMessage(last, own) && !isOwnAddress(last.from, otherMailboxes);
      const key = lastIsOwner ? ownerMsgKey(last!) : null;
      const action = nextFollowUpAction(prev, { lastIsOwner, ownerMsgKey: key });
      if (action === "settle_replied") {
        if (await settleOne(ctx, prev!, deps)) { tally.settled++; mem.read.add(row.id); }
        continue;
      }
      // A draft already waits on the thread: nothing to offer.
      if (action !== "judge" || unsentDraft) { mem.read.add(row.id); continue; }

      const lastMsg = last!;
      const lastAt = parseGmailDateTime(lastMsg.date);
      if (deletedAt !== null && lastAt !== null && lastAt <= deletedAt) { mem.read.add(row.id); continue; }
      const gate = decideNudgeEligibility(own, thread!, now, cfg.businessDays, tz);
      const others = (list?: string[]) => (list ?? []).filter((a) => !isOwnAddress(a, own));
      const to = others(lastMsg.to);
      if (!gate.ok) {
        // The person wrote again since their TODO went up: it is out of date, so it comes down.
        if (prev?.status === "offered") {
          if (!(await withdrawTodo(ctx, prev, deps))) continue;
          putFollowUp({ accountId, threadId: row.id, ownerMsgKey: key!, status: !gate.ok && gate.code === "draft_nudge_too_soon" ? "waiting" : "replied", checkedAt: now });
        } else if (!gate.ok && gate.code === "draft_nudge_too_soon") {
          putFollowUp({ accountId, threadId: row.id, ownerMsgKey: key!, status: "waiting", checkedAt: now });
        }
        mem.read.add(row.id);
        continue;
      }
      // THE PERSON'S RULES (the built-in desk's runner, P24): a follow-up whose kind (its first To) they dropped is never
      // raised, remembered for today only, since a drop can end. A "send follow-ups to" rule for exactly the people this
      // follow-up reaches (To and Cc, the person left out: asks/scope.ts mailSendScope) stands for them, over a drop.
      // An "always" rule for exactly these people also SENDS (owner decision 2026-11-23): the agent writes it, no TODO.
      const kind = followUpKindForTo(to);
      let always = false;
      if (kind) {
        let rules: FollowUpRules | null = null;
        try { rules = await readRules([kind]); }
        catch (e: any) { deps.log(`[email-desk] follow-up ${accountId}: rules unreadable (${e?.message ?? e}); nothing dropped`); }
        const people = [...new Set([...to, ...others(lastMsg.cc)].map((a) => extractEmailAddress(a)).filter(Boolean))].sort();
        always = !!rules?.always.some((set) => [...new Set(set)].sort().join(",") === people.join(","));
        if (!always && rules?.never.includes(kind)) { mem.read.add(row.id); continue; }
      }
      // A send on the thread whose outcome is unknown: no draft may be written now, so nothing is woken for; next run.
      if (always && threadSendInDoubt(accountId, row.id)) {
        deps.log(`[email-desk] follow-up ${accountId}/${row.id}: a send on the thread is unconfirmed; left for the next run`);
        continue;
      }
      candidates.push({
        threadId: row.id, ownerMsgKey: key!, subject: typeof thread!.subject === "string" ? thread!.subject : "",
        recipientName: fallbackName(to), to, sentAt: parseGmailDateTime(lastMsg.date) ?? now,
        ...(always ? { auto: { cc: others(lastMsg.cc), body: plain(String(lastMsg.body ?? "")).slice(0, WAKE_SNIPPET_CHARS) } } : {}),
      });
    }
  } finally {
    try { await turn.data.release(); }
    catch (err: any) { deps.log(`[email-desk] follow-up ${accountId}: releasing the read turn failed: ${err?.message}`); }
  }

  // The "always" rule's threads, once the mailbox is let go: the agent is woken to write them. A wake that failed leaves
  // them to the TODOs below.
  const todos = await wakeForAlways(ctx, accountId, candidates, now, tally, mem, deps);

  // The TODOs, once the mailbox is let go. A TODO that did not publish leaves no row, so the next tick raises it.
  let publishFailed = false;
  for (const c of todos) {
    const raised = await publishTodo(ctx, accountId, me, c, tz, deps);
    if (!raised) { publishFailed = true; continue; }
    putFollowUp({ accountId, threadId: c.threadId, ownerMsgKey: c.ownerMsgKey, status: "offered", checkedAt: now, offeredAt: now, recipientName: c.recipientName });
    mem.read.add(c.threadId);
    tally.offered++;
  }
  if (tally.offered > 0) deps.log(`[email-desk] follow-up ${accountId}: raised ${tally.offered} follow-up TODO(s)`);

  if (stopped) return tally;
  if (publishFailed) {
    // Ruling M12 (source): a second pass today whose TODOs would not publish closes the day; the first leaves it due.
    mem.publishFailures++;
    if (mem.publishFailures >= 2) {
      deps.log(`[email-desk] follow-up ${accountId}: TODOs failed to publish twice today; day closed`);
      tally.completed = true;
    }
    return tally;
  }
  // Stamp the day only when the list was worked through or the daily limit reached.
  if (cappedWithRowsLeft && !limitReached) {
    deps.log(`[email-desk] follow-up ${accountId}: read cap of ${cfg.maxReads} reached with rows left; day left due, the next tick continues`);
    return tally;
  }
  tally.completed = true;
  return tally;
}

/** The wake's one line. */
export function followUpWakeLine(n: number): string {
  return n === 1
    ? "1 email the person sent got no reply, and their rule says to follow up."
    : `${n} emails the person sent got no reply, and their rule says to follow up.`;
}

/** Wakes the paired agent, in this routine's run, for the candidates an "always" rule covers; their rows wait on the draft.
 *  Returns the candidates that still need a TODO: every other one, and these too when the wake failed. Never throws. */
async function wakeForAlways(
  ctx: RoutineCtx, accountId: string, candidates: Candidate[], now: number, tally: FollowUpTally, mem: DayMemory, deps: FollowUpDeps,
): Promise<Candidate[]> {
  const auto = candidates.filter((c) => c.auto);
  if (auto.length === 0) return candidates;
  const followUps = auto.map((c) => ({
    threadId: c.threadId, accountId, subject: plain(c.subject), to: c.to, cc: c.auto!.cc,
    sentAt: new Date(c.sentAt).toISOString(), yourMessage: c.auto!.body,
  }));
  let woke: Awaited<ReturnType<RoutineCtx["wakeAgent"]>>;
  try {
    woke = await ctx.wakeAgent(followUpWakeLine(auto.length), { followUps });
  } catch (e: any) {
    woke = { ok: false, reason: e?.message ?? String(e) };
  }
  if (!woke.ok) {
    deps.log(`[email-desk] follow-up ${accountId}: could not wake the agent (${woke.skipped ? "not paired" : woke.reason}); raising ${auto.length} TODO(s) instead`);
    return candidates;
  }
  // A wake held over the usage limit runs when the hold ends: the agent's time to draft starts then.
  const held = woke.data?.heldUntil ? Date.parse(woke.data.heldUntil) : NaN;
  const waitFrom = Number.isFinite(held) && held > now ? held : now;
  for (const c of auto) {
    markFollowUpDrafting(
      { accountId, threadId: c.threadId, ownerMsgKey: c.ownerMsgKey, offeredAt: now, recipientName: c.recipientName },
      waitFrom, { subject: c.subject, to: c.to, sentAt: c.sentAt },
    );
    mem.read.add(c.threadId);
    tally.woke++;
  }
  deps.log(`[email-desk] follow-up ${accountId}: woke the agent to write ${auto.length} follow-up(s) a rule sends`);
  return candidates.filter((c) => !c.auto);
}

/** Hourly: an "always" rule's thread whose draft has not come DRAFT_WAIT_MS after the wake gets its TODO, as any other
 *  follow-up. A TODO that did not publish leaves the row waiting for the next run. */
export async function raiseOverdueDrafts(ctx: RoutineCtx, accountId: string, owner: string, deps: FollowUpDeps = realDeps()): Promise<number> {
  const me = owner.trim().toLowerCase();
  if (!me) return 0;
  const now = deps.now();
  let raised = 0;
  for (const row of listAwaitingDrafts(accountId)) {
    if (row.checkedAt + DRAFT_WAIT_MS > now) continue;
    const fb = row.fallback ?? { subject: "", to: [], sentAt: row.checkedAt };
    const c: Candidate = { threadId: row.threadId, ownerMsgKey: row.ownerMsgKey, subject: fb.subject, recipientName: row.recipientName ?? fallbackName(fb.to), to: fb.to, sentAt: fb.sentAt };
    deps.log(`[email-desk] follow-up ${accountId}/${row.threadId}: no follow-up draft came; raising the TODO`);
    if (!(await publishTodo(ctx, accountId, me, c, deps.tz(), deps))) continue;
    putFollowUp({ accountId, threadId: row.threadId, ownerMsgKey: row.ownerMsgKey, status: "offered", checkedAt: now, offeredAt: now });
    raised++;
  }
  return raised;
}

async function publishTodo(ctx: RoutineCtx, accountId: string, ownerEmail: string, c: Candidate, tz: string, deps: FollowUpDeps): Promise<boolean> {
  const name = c.recipientName;
  const subject = plain(c.subject);
  const sent = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "numeric", month: "short" }).format(new Date(c.sentAt));
  const about = subject ? `"${subject}"` : "your email";
  const why = `No reply yet to ${about}, which you sent on ${sent}.`;
  const kind = followUpKindForTo(c.to);
  try {
    const r = await ctx.platform.tasks.publish({
      title: name ? `Follow up with ${name}` : "Follow up on an email you sent",
      sourceRef: followUpRef(c.threadId),
      deeplink: threadLink(ownerEmail, c.threadId),
      context: {
        why,
        // The copy's own agent, whoever it is (an Inbox Assistant, the Butler, any agent the person paired): never an assumed PA.
        agentId: ctx.platform.pairedAgent?.id,
        threadId: c.threadId,
        accountId,
        ...(kind ? { kindRef: { who: kind, guess: "follow-up" } } : {}),
      },
    });
    if (r.ok) return true;
    deps.log(`[email-desk] follow-up ${accountId}/${c.threadId}: TODO not raised (${r.skipped ? "not paired" : r.message ?? r.reason})`);
  } catch (e: any) {
    deps.log(`[email-desk] follow-up ${accountId}/${c.threadId}: TODO threw (${e?.message ?? e})`);
  }
  return false;
}

const actorEmail = (actor: unknown): string => {
  const o = typeof actor === "string" ? parsed(actor) : actor;
  return o && typeof o === "object" && typeof (o as any).email === "string" ? extractEmailAddress((o as any).email) : "";
};

/** Journal only, after each read of new mail (settleAfterRead, and lifecycle.ts after a first read): for every raised TODO, a journal row on its thread newer than the TODO, neither sent mail nor the
 *  person's own, is a reply: the TODO comes down. One walk per account from the oldest open TODO. No Gmail read. */
export async function settleRepliedFollowUps(ctx: RoutineCtx, accountId: string, owner: string, deps: FollowUpDeps = realDeps()): Promise<number> {
  const open = listFollowUps(accountId, ["offered"]);
  if (open.length === 0) return 0;
  const me = owner.trim().toLowerCase();
  if (!me) return 0; // cannot tell the person's rows from a reply: settle nothing
  const own = ownAddressSet([me, ...(await ownAddresses(ctx.platform))]);
  const byThread = new Map(open.map((f) => [f.threadId, f]));
  const since = Math.min(...open.map((f) => f.checkedAt));
  const rows = getStore().query(
    "SELECT thread_key, ts, actor, raw FROM ingest_events WHERE source_id = 'gmail' AND account_id = ? AND ts > ? AND thread_key IS NOT NULL ORDER BY ts LIMIT ?",
  ).all(accountId, since, SETTLE_MAX_ROWS) as Array<{ thread_key: string; ts: number; actor: string | null; raw: string | null }>;
  const replied = new Set<string>();
  for (const r of rows) {
    const f = byThread.get(r.thread_key);
    if (!f || !(r.ts > f.checkedAt)) continue;
    if (isOwnMessage({ from: actorEmail(r.actor), raw: parsed(r.raw ?? "") }, own)) continue;
    replied.add(f.threadId);
  }
  let settled = 0;
  for (const threadId of replied) {
    try {
      if (await settleOne(ctx, byThread.get(threadId)!, deps)) settled++;
    } catch (e: any) {
      deps.log(`[email-desk] follow-up ${accountId}/${threadId}: settle failed (${e?.message ?? e}), next thread`);
    }
  }
  return settled;
}

/** The routine's Gmail account (one per account for an event routine), else every Gmail account the agent holds. */
async function routineAccounts(ctx: RoutineCtx): Promise<Array<{ accountId: string; email: string }>> {
  let known: Array<{ accountId: string; email: string }> = [];
  try {
    const r = await ctx.platform.connectors.accounts?.(GMAIL);
    if (r?.ok) known = (r.data?.accounts ?? []).map((a) => ({ accountId: a.accountId, email: a.email ?? "" }));
  } catch { /* with no address the daily pass skips and the settle does nothing */ }
  const own = ctx.routine.accounts?.[GMAIL];
  if (own) return [{ accountId: own, email: known.find((a) => a.accountId === own)?.email ?? "" }];
  return known;
}

/** After a read of new mail (each memory-extraction run): a follow-up TODO whose thread got a reply in it comes down now,
 *  not at the follow-up routine's next run. Journal only. Never throws. */
export async function settleAfterRead(ctxIn: RoutineContext | RoutineCtx, deps: FollowUpDeps = realDeps()): Promise<void> {
  const ctx = routineCtx(ctxIn as RoutineContext);
  for (const { accountId, email } of await routineAccounts(ctx)) {
    try {
      await settleRepliedFollowUps(ctx, accountId, email, deps);
    } catch (e: any) {
      deps.log(`[email-desk] follow-up ${accountId}: settle after the read failed (${e?.message ?? e})`);
    }
  }
}

/** The routine handler (flock.app.json routines[].handler "follow-up"). */
export async function followUp(ctxIn: RoutineContext | RoutineCtx, deps: FollowUpDeps = realDeps()): Promise<void> {
  const ctx = routineCtx(ctxIn as RoutineContext);
  const trigger = (ctx.routine.trigger ?? {}) as { filter?: Record<string, unknown> };
  const cfg = followUpConfig({ ...(trigger.filter ?? {}), ...(ctx.routine.values ?? {}) });
  const force = ctx.trigger === "manual";
  const failures: string[] = [];
  for (const { accountId, email } of await routineAccounts(ctx)) {
    try {
      await settleRepliedFollowUps(ctx, accountId, email, deps);
      await raiseOverdueDrafts(ctx, accountId, email, deps);
      if (!force && !isFollowUpDue(lastFollowUpRunAt(accountId), deps.now(), cfg.hour, deps.tz())) continue;
      const t = await runFollowUpForAccount(ctx, accountId, email, cfg, deps);
      deps.log(`[email-desk] follow-up ${accountId}: completed=${t.completed} listed=${t.listed} read=${t.read} raised=${t.offered} settled=${t.settled}`);
      // Stamp only a pass that finished the day's work; anything else stays due for the next tick.
      if (t.completed) recordFollowUpRun(accountId, deps.now());
    } catch (e: any) {
      failures.push(`${accountId}: ${e?.message ?? String(e)}`);
    }
  }
  if (failures.length) throw new Error(failures.join("; "));
}
