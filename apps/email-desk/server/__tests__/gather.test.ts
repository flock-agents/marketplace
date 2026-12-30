import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openStore, _setStoreForTesting } from "../store";
import {
  gatherNewMail, gatherWaitingOutBusy, BUSY_RETRY_MS, HARVEST_CONSUMER, EARLIER_MESSAGE_MARK, LIST_PARAMS, BOOKING_LOOKBACK,
  bookingLookbackQuery, pendingLookbackThreads, LOOKBACK_THREAD_LIFE_MS, THREAD_BATCH_SIZE, type GatherResult,
} from "../routines/gather";
import { runMemoryExtraction, runFirstRead, runBookingLookback, bookingLookbackDone } from "../routines/memory-extraction";
import { prepareBookingReread, bookingRereadDone, rereadThreads, bookingRereadKey, REREAD_ROUND } from "../routines/booking-reread";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import { markHandedOver, wasHandedOver } from "../routines/seen";
import { getCursor, setCursor, GMAIL_SOURCE } from "../journal";
import { recordMailDeleted } from "../mail-data";
import { getDraft, recordDraft } from "../drafts/records";
import type { RoutineCtx, ReadTurnResult } from "../platform-ext";

const ACCOUNT = "acct-1";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** One "now" for the file, so a message read in two runs carries the same date (and fingerprint). */
const BASE = Date.now();
/** Gmail's row title ("23 Nov 2026, 09:14") for a time `minutesAgo` before BASE. */
function dateFull(minutesAgo: number): string {
  const d = new Date(BASE - minutesAgo * 60_000);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${hh}:${mm}`;
}

interface Msg { from: string; body: string; minutesAgo: number; to?: string[]; cc?: string[] }
/** A thread as the inbox lists it (its newest message) and as a thread read returns it (`earlier` messages first). */
interface Mail { threadId: string; from: string; subject: string; body: string; minutesAgo: number; to?: string[]; cc?: string[]; earlier?: Msg[]; participants?: string[]; /** An unsent draft on it: only a thread read shows it, last, like a sent message. */ draft?: Msg; /** A reply the person sent after that draft. */ sentAfterDraft?: Msg }

interface Fake {
  ctx: RoutineCtx;
  calls: { fn: string; params: Record<string, unknown>; opts: Record<string, unknown> }[];
  released: number;
  turns: { accountHint: string | undefined; consumer: string; opts: unknown }[];
}

function fake(opts: {
  mailbox: string;
  inbox: Mail[];
  turn?: ReadTurnResult;
  throwOn?: string;
  /** A Gmail function that answers this refusal instead. */
  refuseOn?: { fn: string; result: Record<string, unknown>; /** Refuse only from this call of `fn` on (1 = the first). */ from?: number };
  /** Threads the person started: listed by in:sent, read like any thread. */
  sent?: Mail[];
  label?: string | null;
  platformExtra?: Record<string, unknown>;
  /** What the in:sent lookup (checkEngagedDomains) finds engaged; "fails": the lookup could not run. Default: none. */
  engaged?: string[] | "fails";
  /** Threads a getThreads batch does not bring back. */
  batchLeavesOut?: string[];
  /** Domains whose lookup fails (the call that asks about one of them answers an error). */
  engagedFailsFor?: string[];
  /** What the booking lookback's search finds (any searchEmails that is not in:sent); "fails": the search did not finish. */
  lookback?: Mail[] | "fails";
}): Fake {
  const f: Fake = { ctx: null as unknown as RoutineCtx, calls: [], released: 0, turns: [] };
  const rowOf = (m: Mail) => ({
    id: m.threadId, from: m.from, subject: m.subject, snippet: m.body.slice(0, 40),
    date: "", dateFull: dateFull(m.minutesAgo), isUnread: true, ...(m.participants ? { participants: m.participants } : {}),
  });
  const msgOf = (m: Msg) => ({ from: m.from, to: m.to ?? [opts.mailbox], cc: m.cc ?? [], date: dateFull(m.minutesAgo), body: m.body, recipientsVerified: true });
  const threadOf = (m: Mail) => ({ threadId: m.threadId, subject: m.subject, messages: [...(m.earlier ?? []).map(msgOf), msgOf(m), ...(m.draft ? [msgOf(m.draft)] : []), ...(m.sentAfterDraft ? [msgOf(m.sentAfterDraft)] : [])] });
  const all = () => [...opts.inbox, ...(opts.sent ?? []), ...(Array.isArray(opts.lookback) ? opts.lookback : [])];
  const exec = async (skillId: string, fn: string, params: Record<string, unknown> = {}, o: Record<string, unknown> = {}) => {
    f.calls.push({ fn, params, opts: o });
    if (skillId !== "gmail") return { ok: false as const, reason: "unknown skill" };
    if (opts.throwOn === fn) throw new Error(`${fn} blew up`);
    if (opts.refuseOn?.fn === fn && f.calls.filter((c) => c.fn === fn).length >= (opts.refuseOn.from ?? 1)) return { ok: false as const, ...opts.refuseOn.result } as { ok: false; reason: string };
    if (fn === "listInbox") return { ok: true as const, data: opts.inbox.map(rowOf) };
    if (fn === "getThreads") {
      const ids = (params.threadIds as string[]) ?? [];
      return { ok: true as const, data: { threads: all().filter((m) => ids.includes(m.threadId) && !opts.batchLeavesOut?.includes(m.threadId)).map(threadOf) } };
    }
    if (fn === "getThread") {
      const m = all().find((x) => x.threadId === params.threadId);
      return m ? { ok: true as const, data: threadOf(m) } : { ok: false as const, reason: "not found" };
    }
    if (fn === "listDraftThreads") return { ok: true as const, data: { threadIds: all().filter((m) => m.draft).map((m) => m.threadId), complete: true } };
    if (fn === "findDraftForThread") return { ok: true as const, data: { draftId: params.threadId, draftMessageId: all().find((m) => m.threadId === params.threadId)?.sentAfterDraft ? "" : "m-draft" } };
    if (fn === "checkEngagedDomains") {
      if (opts.engaged === "fails") return { ok: false as const, reason: "search did not finish" };
      const asked = (params.domains as string[]) ?? [];
      if (asked.some((d) => (opts.engagedFailsFor ?? []).includes(d))) return { ok: false as const, reason: "BROWSER_ERROR: did not finish rendering" };
      return { ok: true as const, data: asked.filter((d) => (opts.engaged ?? []).includes(d)) };
    }
    if (fn === "searchEmails" && String(params.query ?? "").startsWith("in:sent")) return { ok: true as const, data: (opts.sent ?? []).map((m) => ({ ...rowOf(m), from: "me" })) };
    if (fn === "searchEmails") {
      if (opts.lookback === "fails") return { ok: false as const, reason: "BROWSER_ERROR: did not finish rendering" };
      return { ok: true as const, data: (opts.lookback ?? []).slice(0, Number(params.maxResults) || 10).map(rowOf) };
    }
    return { ok: false as const, reason: `unexpected ${fn}` };
  };
  const platform = {
    appId: "email-desk", pairedAgent: { id: "pa-1", name: "Butler" }, dataDir: "test", configured: true,
    connectors: {
      readTurn: async (accountHint: string | undefined, consumer: string, o?: unknown): Promise<ReadTurnResult> => {
        f.turns.push({ accountHint, consumer, opts: o });
        return opts.turn ?? { ok: true, data: { turnId: "turn-1", accountId: ACCOUNT, release: async () => { f.released++; } } };
      },
      accounts: async () => ({ ok: true as const, data: { accounts: [{ accountId: ACCOUNT, email: opts.mailbox, label: opts.label ?? null }] } }),
      exec: async () => ({ ok: false as const, reason: "use ctx.connectors.exec" }),
      list: async () => [],
    },
    ...(opts.platformExtra ?? {}),
  };
  // harvestHour 0: today's 00:00 boundary has always passed, so a run is owed whatever hour the suite runs at.
  f.ctx = {
    routine: { id: "r1", appRoutineId: "memory-extraction", handler: "memory-extraction", agentId: "pa-1", name: "Build memory", accounts: { gmail: ACCOUNT }, trigger: {}, values: { harvestHour: 0 } },
    trigger: "event",
    platform,
    connectors: { exec },
    wakeAgent: async () => ({ ok: true as const, data: {} }),
    notify: async () => ({ ok: true as const, data: { delivered: 0 } }),
    state: { get: () => null, set: () => {} },
  } as unknown as RoutineCtx;
  return f;
}

let db: Database;
beforeEach(() => {
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-gather-")));
  _setStoreForTesting(db);
});
afterEach(() => {
  _setStoreForTesting(null);
  db.close();
});

/** A new empty store for a second scenario in one test. */
function freshDb(): void {
  _setStoreForTesting(null);
  db.close();
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-gather-")));
  _setStoreForTesting(db);
}

const stateOf = (eventLike: string) =>
  (db.query("SELECT c.state, c.reason FROM ingest_comprehension c JOIN ingest_events e USING (source_id, account_id, event_id) WHERE e.thread_key = ?")
    .get(eventLike) as { state: string; reason: string | null } | null);

const ASHA: Mail = { threadId: "t-asha", from: "Asha Rao <asha@acme.com>", subject: "Tuesday lunch", body: "Are you free for lunch on Tuesday?", minutesAgo: 30 };

describe("gatherNewMail", () => {
  test("reads from the cursor and advances it", async () => {
    setCursor(db, GMAIL_SOURCE, ACCOUNT, "1000");
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA] });
    const r = await gatherNewMail(f.ctx, ACCOUNT);

    expect(f.turns).toEqual([{ accountHint: ACCOUNT, consumer: "email-desk:harvest", opts: { skillId: "gmail", ttlMs: 20 * 60_000 } }]);
    expect(HARVEST_CONSUMER).toBe("email-desk:harvest");
    // Every Gmail read ran under the held turn, on this account.
    expect(f.calls.length).toBeGreaterThan(0);
    for (const c of f.calls) expect(c.opts).toMatchObject({ turnId: "turn-1", account: ACCOUNT });
    expect(f.calls[0]!.fn).toBe("listInbox");

    expect(r.busy).toBeFalsy();
    expect(r.kept).toHaveLength(1);
    const k = r.kept[0]!;
    expect(k).toMatchObject({ accountId: ACCOUNT, threadId: "t-asha", from: "Asha Rao <asha@acme.com>", subject: "Tuesday lunch", mailboxKind: "work", draftEligible: true });
    expect(k.body).toContain("Are you free for lunch on Tuesday?");
    expect(k.to).toBe("me@acme.com");

    expect(Number(r.cursor)).toBeGreaterThan(1000);
    expect(getCursor(db, GMAIL_SOURCE, ACCOUNT)).toBe(r.cursor);
    expect(f.released).toBe(1);

    // A second read of the same inbox journals nothing new; the cursor never rewinds.
    const again = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [{ ...ASHA, minutesAgo: 600 }] }).ctx, ACCOUNT);
    expect(again.cursor).toBe(r.cursor);
  });

  // Ruling P3-R13: the kept mail carries each message's To/Cc as the read gave them, in the order of the body's messages, so
  // Flock's item gate can tell a cc-only ask from one to the person.
  test("each kept message's To and Cc ride along, aligned with the body's messages", async () => {
    const cc: Mail = { threadId: "t-cc", from: "Priya <priya@acme.com>", subject: "MSA", body: "Raj, please send the signed MSA today.", minutesAgo: 20,
      to: ["raj@acme.com"], cc: ["me@acme.com"], earlier: [{ from: "Raj <raj@acme.com>", body: "Which MSA?", minutesAgo: 60, to: ["priya@acme.com", "me@acme.com"] }] };
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [cc] }).ctx, ACCOUNT);
    const k = r.kept[0]!;
    expect(k.body.split(THREAD_BODY_SEPARATOR)).toHaveLength(2);
    expect(k.recipients).toEqual([
      { to: ["priya@acme.com", "me@acme.com"], cc: [] },
      { to: ["raj@acme.com"], cc: ["me@acme.com"] },
    ]);
  });

  test('busy read-turn: no read, cursor unchanged, run ends ok with "mailbox busy"', async () => {
    setCursor(db, GMAIL_SOURCE, ACCOUNT, "1234");
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA], turn: { ok: false, reason: "busy", code: "busy", retryAfterMs: 60_000 } });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r).toMatchObject({ kept: [], skipped: 0, cursor: "1234", busy: true, note: "mailbox busy", retryAfterMs: 60_000 });
    expect(f.calls).toHaveLength(0);
    expect(getCursor(db, GMAIL_SOURCE, ACCOUNT)).toBe("1234");
    expect((db.query("SELECT COUNT(*) AS n FROM ingest_events").get() as { n: number }).n).toBe(0);
  });

  test("a refused turn other than busy is a run that did not read the mailbox (stopped)", async () => {
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA], turn: { ok: false, reason: "quarantined", code: "quarantined" } });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.busy).toBeFalsy();
    expect(r.stopped).toBe("quarantined");
  });

  test("a sign-in wall on the read stops the run: stopped, the mail left pending", async () => {
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA], refuseOn: { fn: "getThreads", result: { reason: "paused", code: "guard_quarantined" } } });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.stopped).toBe("quarantined");
    expect(r.kept).toEqual([]);
    expect(r.deferred).toBeGreaterThan(0);
  });

  test.each([["guard_busy", "busy"], ["turn_mismatch", "turn_mismatch"]])("a stop part way (%s) keeps the threads already read and leaves the rest pending", async (code, stopped) => {
    const inbox = Array.from({ length: THREAD_BATCH_SIZE + 2 }, (_, i): Mail => ({ ...ASHA, threadId: `t-part-${i}`, minutesAgo: 10 + i }));
    const f = fake({ mailbox: "me@acme.com", inbox, refuseOn: { fn: "getThreads", from: 2, result: { reason: code, code } } });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId).sort()).toEqual(inbox.slice(0, THREAD_BATCH_SIZE).map((m) => m.threadId));
    expect(r.stopped).toBe(stopped);
    expect(r.deferred).toBe(2);
    // Nothing more is asked of a mailbox that stopped.
    expect(f.calls.filter((c) => c.fn === "getThread")).toEqual([]);
    expect(stateOf(`t-part-${THREAD_BATCH_SIZE}`)?.state).toBe("pending");
  });

  test("a stop while reading a thread its batch left out keeps the later threads already read", async () => {
    const inbox = [0, 1, 2].map((i): Mail => ({ ...ASHA, threadId: `t-late-${i}`, minutesAgo: 10 + i }));
    const f = fake({ mailbox: "me@acme.com", inbox, batchLeavesOut: ["t-late-0"], refuseOn: { fn: "getThread", result: { reason: "turn_mismatch", code: "turn_mismatch" } } });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId).sort()).toEqual(["t-late-1", "t-late-2"]);
    expect(r.stopped).toBe("turn_mismatch");
    expect(r.deferred).toBe(1);
  });

  test("threads over the run's cap are left pending and counted (overCap)", async () => {
    const BEN: Mail = { ...ASHA, threadId: "t-ben", from: "Ben Ito <ben@acme.com>", subject: "Wednesday call", body: "Can we talk on Wednesday?", minutesAgo: 20 };
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA, BEN] });
    const r = await gatherNewMail(f.ctx, ACCOUNT, { maxThreads: 1 });
    expect(r.kept).toHaveLength(1);
    expect(r.overCap).toBe(1);
    expect(r.stopped).toBeUndefined();
  });

  test("a full read sets neither stopped nor overCap", async () => {
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA] }).ctx, ACCOUNT);
    expect(r.stopped).toBeUndefined();
    expect(r.overCap).toBeUndefined();
  });

  test("bulk mail skipped by body link", async () => {
    const news: Mail = { threadId: "t-news", from: "Priya at Acme <priya@acme.com>", subject: "This week at Acme",
      body: "Ten things we shipped.\n\nUnsubscribe: https://news.acme.com/unsubscribe?u=42", minutesAgo: 20 };
    const f = fake({ mailbox: "me@acme.com", inbox: [news, ASHA] });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-asha"]);
    expect(r.skipped).toBe(1);
    expect(stateOf("t-news")).toEqual({ state: "filtered", reason: "bulk_unsubscribe_link" });
  });

  test("personal mailbox (plain @gmail.com) applies personal rules", async () => {
    const alert: Mail = { threadId: "t-alert", from: "HDFC Bank <alerts@hdfcbank.net>", subject: "You have done a UPI txn", body: "Rs 450 debited from your account.", minutesAgo: 15 };
    const friend: Mail = { threadId: "t-friend", from: "Meera <meera.k@gmail.com>", subject: "Sunday?", body: "Coming over on Sunday?", minutesAgo: 10, to: ["family.home@gmail.com"] };

    const personal = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [alert, friend] }).ctx, ACCOUNT);
    expect(personal.kept.map((k) => k.threadId)).toEqual(["t-friend"]);
    expect(personal.kept[0]!.mailboxKind).toBe("personal");
    expect(stateOf("t-alert")).toEqual({ state: "filtered", reason: "personal_sender_role" });

    // The same alert on a work mailbox is not the personal rules' to drop.
    _setStoreForTesting(null);
    db.close();
    db = openStore(mkdtempSync(join(tmpdir(), "email-desk-gather-")));
    _setStoreForTesting(db);
    const work = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [{ ...alert, from: "HDFC Bank <alerts@acme.com>" }] }).ctx, ACCOUNT);
    expect(work.kept.map((k) => [k.threadId, k.mailboxKind])).toEqual([["t-alert", "work"]]);
  });

  test("a mail handed over once is never kept again", async () => {
    const first = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA] }).ctx, ACCOUNT);
    expect(first.kept).toHaveLength(1);
    // Not handed over yet: a run that ended before the hand-over offers it again.
    const retry = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA] }).ctx, ACCOUNT);
    expect(retry.kept.map((k) => k.messageId)).toEqual([first.kept[0]!.messageId]);

    markHandedOver(first.kept.map((k) => k.messageId));
    expect(wasHandedOver(first.kept[0]!.messageId)).toBe(true);
    const after = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA] }).ctx, ACCOUNT);
    expect(after.kept).toEqual([]);
    expect(stateOf("t-asha")).toEqual({ state: "extracted", reason: "handed_over" });
  });

  test("turn released when a read throws", async () => {
    setCursor(db, GMAIL_SOURCE, ACCOUNT, "77");
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA], throwOn: "listInbox" });
    await expect(gatherNewMail(f.ctx, ACCOUNT)).rejects.toThrow("listInbox blew up");
    expect(f.released).toBe(1);
    expect(getCursor(db, GMAIL_SOURCE, ACCOUNT)).toBe("77");
  });

  test("personal mailbox with no family given: bulk mail naming no one is kept (fail open)", async () => {
    const society: Mail = { threadId: "t-society", from: "Lakeview Society <lakeviewsociety@gmail.com>", subject: "Diwali meet-up",
      body: "Join us on the lawn at 7.\n\nUnsubscribe: https://lists.example.org/unsubscribe?u=9", minutesAgo: 25 };
    const r = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [society] }).ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-society"]);

    // With Flock's family (optional seam) the names are known, and bulk mail naming none of them drops (rule 7).
    freshDb();
    const family = { context: async () => ({ ok: true as const, data: { names: ["Agastya", "Priya"], addresses: [], schoolDomains: [] } }) };
    const withFamily = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [society], platformExtra: { family } }).ctx, ACCOUNT);
    expect(withFamily.kept).toEqual([]);
    expect(stateOf("t-society")).toEqual({ state: "filtered", reason: "bulk_impersonal" });
  });

  test("a new reply on a thread handed over before: earlier messages under the mark, only the new one above it", async () => {
    const first = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA] }).ctx, ACCOUNT);
    expect(first.kept[0]!.body).not.toContain(EARLIER_MESSAGE_MARK);
    markHandedOver(first.kept.map((k) => k.messageId));
    expect((db.query("SELECT COUNT(*) AS n FROM extracted_messages WHERE thread_key = 't-asha'").get() as { n: number }).n).toBe(1);

    const reply: Mail = {
      threadId: "t-asha", from: ASHA.from, subject: ASHA.subject, body: "Also, could you bring the deck?", minutesAgo: 5,
      earlier: [{ from: ASHA.from, body: ASHA.body, minutesAgo: ASHA.minutesAgo }],
    };
    const second = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [reply] }).ctx, ACCOUNT);
    expect(second.kept).toHaveLength(1);
    expect(second.kept[0]!.body).toBe(
      `${EARLIER_MESSAGE_MARK}\nFrom: ${ASHA.from}\n${ASHA.body}` + THREAD_BODY_SEPARATOR + `From: ${ASHA.from}\nAlso, could you bring the deck?`,
    );
  });

  test("after Delete my mail data, only mail newer than the delete is read; older messages of a thread are context", async () => {
    recordMailDeleted(BASE - 60 * 60_000);
    const old: Mail = { threadId: "t-old", from: "Ravi <ravi@acme.com>", subject: "Old news", body: "This came before the delete.", minutesAgo: 120 };
    const reply: Mail = {
      threadId: "t-asha", from: ASHA.from, subject: ASHA.subject, body: "Also, could you bring the deck?", minutesAgo: 5,
      earlier: [{ from: ASHA.from, body: ASHA.body, minutesAgo: 90 }],
    };
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [old, reply] }).ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-asha"]);
    // The older mail is not even journaled: nothing will read it later.
    expect(db.query("SELECT 1 FROM ingest_events WHERE thread_key = 't-old'").get()).toBeNull();
    // The message from before the delete rides as context only, under the earlier mark.
    expect(r.kept[0]!.body).toBe(
      `${EARLIER_MESSAGE_MARK}\nFrom: ${ASHA.from}\n${ASHA.body}` + THREAD_BODY_SEPARATOR + `From: ${ASHA.from}\nAlso, could you bring the deck?`,
    );
  });

  test("owner names come from the Gmail account label when Flock gives none", async () => {
    const receipt: Mail = { threadId: "t-receipt", from: "Acme Billing <no-reply@billing.acme.com>", subject: "Your invoice",
      body: "Hi Shiva, your invoice for November is ready.\n\nUnsubscribe: https://billing.acme.com/unsubscribe", minutesAgo: 12 };
    const blast: Mail = { threadId: "t-blast", from: "Acme Offers <no-reply@offers.acme.com>", subject: "Big sale",
      body: "Big sale this week only.\n\nUnsubscribe: https://offers.acme.com/unsubscribe", minutesAgo: 11 };

    const named = await gatherNewMail(fake({ mailbox: "ss@acme.com", label: "Shiva", inbox: [receipt, blast] }).ctx, ACCOUNT);
    expect(named.kept.map((k) => k.threadId)).toEqual(["t-receipt"]);
    expect(stateOf("t-blast")).toEqual({ state: "filtered", reason: "bulk_impersonal" });

    // No label and a two-letter address: no names, so the bulk test cannot judge and keeps both.
    freshDb();
    const unnamed = await gatherNewMail(fake({ mailbox: "ss@acme.com", inbox: [receipt, blast] }).ctx, ACCOUNT);
    expect(unnamed.kept.map((k) => k.threadId).sort()).toEqual(["t-blast", "t-receipt"]);
  });

  // Live 2026-12-30: an unsent "Would 4.30 suit you?" became a calendar event, and a draft of our own closed its card.
  test("an unsent draft is neither learned from nor taken for the person's reply; Gmail's drafts are listed once", async () => {
    const draft = { from: "Me <me@acme.com>", body: "Would 4.30 suit you?", minutesAgo: 5, to: ["asha@acme.com"] };
    const waiting: Mail = { ...ASHA, draft };
    const other: Mail = { ...ASHA, threadId: "t-other", from: "Ravi <ravi@acme.com>", subject: "Friday", draft };
    const made = recordDraft(db, { accountId: ACCOUNT, threadId: ASHA.threadId, draftId: "gm-1", bodyWritten: "Would 4.30 suit you?" }, BASE - 6 * 60_000);
    const f = fake({ mailbox: "me@acme.com", inbox: [waiting, other] });
    const out = await gatherNewMail(f.ctx, ACCOUNT);
    expect(out.kept).toHaveLength(2);
    for (const k of out.kept) expect(k.body).not.toContain("4.30");
    expect(out.kept.find((k) => k.threadId === "t-other")!.draftEligible).toBe(false);
    expect(getDraft(db, made.id)!.sentAt).toBeNull();
    expect(f.calls.filter((c) => c.fn === "listDraftThreads")).toHaveLength(1);
  });

  test("a reply sent after an older draft is learned from", async () => {
    const own = (body: string, minutesAgo: number) => ({ from: "Me <me@acme.com>", body, minutesAgo, to: ["asha@acme.com"] });
    const out = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [{ ...ASHA, draft: own("Maybe later", 9), sentAfterDraft: own("Yes, 1 pm works", 5) }] }).ctx, ACCOUNT);
    expect(out.kept[0]!.body).toContain("Yes, 1 pm works");
  });

  test("sent mail is journaled under the turn, never draft-eligible, and handed over once", async () => {
    const proposal: Mail = { threadId: "t-sent", from: "me <me@acme.com>", subject: "Proposal", body: "Here is the proposal we discussed.",
      minutesAgo: 40, to: ["client@globex.com"] };
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA], sent: [proposal] });
    const r = await gatherNewMail(f.ctx, ACCOUNT);

    const search = f.calls.find((c) => c.fn === "searchEmails")!;
    expect(search.params).toEqual({ query: "in:sent newer_than:2d", maxResults: 50 });
    expect(search.opts).toMatchObject({ turnId: "turn-1", account: ACCOUNT });
    const row = db.query("SELECT event_id, raw, actor FROM ingest_events WHERE thread_key = 't-sent'").get() as { event_id: string; raw: string; actor: string };
    expect(row.event_id.endsWith(":sent")).toBe(true);
    expect(JSON.parse(row.raw).folder).toBe("sent");
    expect(JSON.parse(row.actor).email).toBe("me@acme.com");

    const sentMail = r.kept.find((k) => k.threadId === "t-sent")!;
    expect(sentMail).toMatchObject({ draftEligible: false, mailboxKind: "work" });
    expect(sentMail.body).toContain("Here is the proposal we discussed.");

    markHandedOver(r.kept.map((k) => k.messageId));
    const again = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [ASHA], sent: [proposal] }).ctx, ACCOUNT);
    expect(again.kept).toEqual([]);
  });
});

// The drafting wake, end to end (live 2026-11-23: every Build memory run logged woke=0). The kept mail there was all
// automated senders, which draw no draft; this pins that a plainly reply-worthy mail from a sender the person writes to
// does wake the routine's agent.
describe("the drafting wake", () => {
  const RAVI: Mail = { threadId: "t-ravi", from: "Ravi K <ravi@partner.io>", subject: "Signed contract", body: "Can you send the signed contract by Friday?", minutesAgo: 30 };

  test("a plainly reply-worthy mail from an engaged sender is draft-eligible, and the routine wakes for it", async () => {
    const woken: any[] = [];
    const f = fake({
      mailbox: "me@acme.com", inbox: [RAVI], engaged: ["partner.io"],
      platformExtra: { memory: { extract: async () => ({ ok: true, data: { failedItems: 0, deferredItems: 0 } }) } },
    });
    (f.ctx as any).trigger = "manual";
    (f.ctx as any).wakeAgent = async (message: string, data: any) => { woken.push({ message, data }); return { ok: true, data: {} }; };
    await runMemoryExtraction(f.ctx, { ensureVoice: async () => undefined, voiceFor: () => ({ voice: "VOICE", voiceState: "ready" }) });
    expect(woken).toHaveLength(1);
    expect(woken[0].data.mails).toEqual([expect.objectContaining({ threadId: "t-ravi", accountId: ACCOUNT, subject: "Signed contract" })]);
  });

  test("the live run's senders (no-reply, notification, role and support addresses) draw no draft", async () => {
    const senders = [
      "Meta <noreply@email.meta.com>", "Facebook <notification@facebookmail.com>", "Fathom <no-reply@fathom.video>",
      "WorldClaw <hello@worldclaw.ai>", "OpenRouter <support@openrouter.ai>", "OpenRouter <notifications@openrouter.ai>",
      "Meta for Business <advertise-noreply@global.metamail.com>", "Google <no-reply@accounts.google.com>",
    ];
    const inbox: Mail[] = senders.map((from, i) => ({ threadId: `t-${i}`, from, subject: `Notice ${i}`, body: "Your account was updated.", minutesAgo: 30 + i }));
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox }).ctx, ACCOUNT);
    expect(r.kept).toHaveLength(senders.length);
    expect(r.kept.filter((k) => k.draftEligible)).toEqual([]);
  });
});

// The built-in desk's drafting gate (shouldTrigger's §4 gate, ported unchanged into lib/significance-gate.ts): new mail wakes
// the drafting agent only from a domain the person has written to. Here the lookup FAILS CLOSED for drafting (an unresolved
// domain wakes nobody), while the mail still goes to memory. A thread the person takes part in is never cold, so these mails
// are kept whatever the lookup says: only the drafting wake depends on it.
describe("the engaged-domain drafting gate", () => {
  const NEW: Mail = {
    threadId: "t-new", from: "Ravi K <ravi@partner.io>", subject: "Signed contract", body: "Can you send the signed contract by Friday?",
    minutesAgo: 30, participants: ["me@acme.com", "ravi@partner.io"],
  };
  const extracted: unknown[] = [];
  const memory = { memory: { extract: async (req: unknown) => { extracted.push(req); return { ok: true, data: { failedItems: 0, deferredItems: 0 } }; } } };
  beforeEach(() => { extracted.length = 0; });

  async function runWith(engaged: string[] | "fails"): Promise<{ woken: any[]; f: Fake }> {
    const woken: any[] = [];
    const f = fake({ mailbox: "me@acme.com", inbox: [NEW], engaged, platformExtra: memory });
    (f.ctx as any).trigger = "manual";
    (f.ctx as any).wakeAgent = async (message: string, data: any) => { woken.push({ message, data }); return { ok: true, data: {} }; };
    await runMemoryExtraction(f.ctx, { ensureVoice: async () => undefined, voiceFor: () => ({ voice: "VOICE", voiceState: "ready" }) });
    return { woken, f };
  }

  test("a domain the person has never written to draws no draft: kept for memory, no wake", async () => {
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [NEW], engaged: [] }).ctx, ACCOUNT);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-new"]);
    expect(r.kept[0]!.draftEligible).toBe(false);

    freshDb();
    const { woken } = await runWith([]);
    expect(woken).toEqual([]);
    expect(extracted).toHaveLength(1);
  });

  test("an engaged domain wakes the drafting agent", async () => {
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [NEW], engaged: ["partner.io"] }).ctx, ACCOUNT);
    expect(r.kept[0]!.draftEligible).toBe(true);

    freshDb();
    const { woken } = await runWith(["partner.io"]);
    expect(woken).toHaveLength(1);
    expect(woken[0].data.mails).toEqual([expect.objectContaining({ threadId: "t-new" })]);
  });

  test("a lookup that fails wakes nobody (fail closed), and the mail still goes to memory", async () => {
    const f = fake({ mailbox: "me@acme.com", inbox: [NEW], engaged: "fails" });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(f.calls.some((c) => c.fn === "checkEngagedDomains")).toBe(true);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-new"]);
    expect(r.kept[0]!.draftEligible).toBe(false);

    freshDb();
    const { woken } = await runWith("fails");
    expect(woken).toEqual([]);
    expect(extracted).toHaveLength(1);
  });

  test("a sender whose domain was learned engaged before is gated on the cache, with no lookup", async () => {
    db.query("INSERT INTO engaged_domains (account_id, domain, count, last_sent_at, seeded, updated_at) VALUES (?,?,0,0,0,?)").run(ACCOUNT, "partner.io", Date.now());
    const f = fake({ mailbox: "me@acme.com", inbox: [NEW], engaged: "fails" });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(r.kept[0]!.draftEligible).toBe(true);
    expect(f.calls.some((c) => c.fn === "checkEngagedDomains")).toBe(false);
  });

  test("a calendar auto-response from an engaged sender draws no draft (the gate's order, unchanged)", async () => {
    const accepted: Mail = { ...NEW, threadId: "t-acc", subject: "Accepted: Contract review" };
    const r = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox: [accepted], engaged: ["partner.io"] }).ctx, ACCOUNT);
    expect(r.kept.find((k) => k.threadId === "t-acc")?.draftEligible ?? false).toBe(false);
  });
});

// Live 2026-11-23 (email-desk-0932fc3e): one checkEngagedDomains call carried the batch's domains, its second in-session
// Gmail search did not settle, and the script's all-or-nothing exit (400 after 61 s) threw away the first domain's answer
// too. Each domain is now its own call, so one slow search costs only its own domain, and the failure's reason is logged.
describe("the engaged-domain lookup, one domain per call", () => {
  const A: Mail = { threadId: "t-a", from: "Ravi K <ravi@partner.io>", subject: "Contract", body: "Can you send the signed contract by Friday?", minutesAgo: 30, participants: ["me@acme.com"] };
  const B: Mail = { threadId: "t-b", from: "Lee <lee@slow.io>", subject: "Invoice", body: "Could you confirm the invoice total?", minutesAgo: 40, participants: ["me@acme.com"] };

  test("each domain is asked alone; a domain whose search fails leaves the others' answers standing", async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => { warned.push(a.join(" ")); };
    try {
      const f = fake({ mailbox: "me@acme.com", inbox: [B, A], engaged: ["partner.io"], engagedFailsFor: ["slow.io"] });
      const r = await gatherNewMail(f.ctx, ACCOUNT, { lookupPauseMs: 0 });
      const asked = f.calls.filter((c) => c.fn === "checkEngagedDomains").map((c) => c.params.domains);
      expect(asked.length).toBe(2);
      for (const d of asked) expect(d).toHaveLength(1);
      expect(r.kept.find((k) => k.threadId === "t-a")?.draftEligible).toBe(true);
      expect(r.kept.find((k) => k.threadId === "t-b")?.draftEligible).toBe(false);
      // The confirmed positive is kept for the next run; the failed domain is not cached either way.
      const cached = (db.query("SELECT domain FROM engaged_domains WHERE account_id = ? AND seeded = 0").all(ACCOUNT) as { domain: string }[]).map((x) => x.domain);
      expect(cached).toEqual(["partner.io"]);
      expect(warned.some((w) => w.includes("did not finish rendering"))).toBe(true);
    } finally {
      console.warn = warn;
    }
  });
});

describe("a busy mailbox is waited out (gatherWaitingOutBusy)", () => {
  const busy = { kept: [], skipped: 0, deferred: 0, cursor: "1", busy: true, note: "mailbox busy" } as GatherResult;
  const read = { kept: [], skipped: 0, deferred: 0, cursor: "2" } as GatherResult;

  test("asks again after the follow-up's turn ends, and returns that read", async () => {
    const answers = [busy, busy, read];
    const sleeps: number[] = [];
    const g = await gatherWaitingOutBusy(async () => answers.shift()!, { sleep: async (ms) => { sleeps.push(ms); } });
    expect(g).toBe(read);
    expect(sleeps).toEqual([BUSY_RETRY_MS, BUSY_RETRY_MS]);
  });

  test("gives up after the wait, returning busy", async () => {
    let calls = 0;
    const g = await gatherWaitingOutBusy(async () => { calls++; return busy; }, { waitMs: 30_000, retryMs: 10_000, sleep: async () => {} });
    expect(g.busy).toBe(true);
    expect(calls).toBe(4);
  });

  test("any other outcome is returned at once", async () => {
    let calls = 0;
    const quarantined = { ...read, stopped: "quarantined", note: "mailbox paused by Flock" } as GatherResult;
    const g = await gatherWaitingOutBusy(async () => { calls++; return quarantined; }, { sleep: async () => { throw new Error("no wait"); } });
    expect(g).toBe(quarantined);
    expect(calls).toBe(1);
  });
});

// The booking lookback (owner, 2026-11-29): a trip's confirmations are older than the first read's window. Expectations from
// the brief: one search on the first read only, booking threads up to 180 days old read under their own cap of 20, an old
// non-booking thread still dropped, a failed search never fails the read.
describe("the booking lookback", () => {
  const DAY = 24 * 60;
  const FIRST = { openDays: 14, horizonDays: 30, maxThreads: 10, lookback: BOOKING_LOOKBACK };
  const booking = (n: number, daysAgo: number): Mail => ({
    threadId: `t-book-${n}`, from: "IndiGo <noreply@goindigo.in>", subject: `Your booking is confirmed: PNR CY7L7${n}`,
    body: `Booking confirmed. Flight 6E 640${n}, Bengaluru to Hyderabad.`, minutesAgo: daysAgo * DAY, to: ["family.home@gmail.com"],
  });
  const lookbackSearches = (f: Fake) => f.calls.filter((c) => c.fn === "searchEmails" && !String(c.params.query).startsWith("in:sent"));

  test("the inbox listing reads Gmail's first page: 50 threads", async () => {
    expect(LIST_PARAMS).toEqual({ maxResults: 50 });
    const f = fake({ mailbox: "me@acme.com", inbox: [ASHA] });
    await gatherNewMail(f.ctx, ACCOUNT);
    expect(f.calls.find((c) => c.fn === "listInbox")!.params).toEqual({ maxResults: 50 });
  });

  test("the query: booking subject words over the last 180 days, not sent copies", () => {
    expect(BOOKING_LOOKBACK).toEqual({ days: 180, maxThreads: 40 });
    const q = bookingLookbackQuery(180);
    expect(q).toBe('subject:(booking OR booked OR "e-ticket" OR ticket OR tickets OR pnr OR reservation OR itinerary OR "boarding pass" OR "check-in" OR voucher OR "e-voucher" OR "entry pass") newer_than:180d -in:sent -from:notifications@github.com');
    // Review M1: no bare words that order, account and support mail use.
    for (const w of ["trip", "confirmation", "confirmed", "order"]) expect(q).not.toMatch(new RegExp(`[( ]${w}[ )]`));
  });

  test("first read: one search; a 60-day-old booking is read, a 60-day-old non-booking thread is still dropped", async () => {
    const old = booking(1, 60);
    const oldChat: Mail = { threadId: "t-old-chat", from: "Meera <meera.k@gmail.com>", subject: "Sunday?", body: "Coming over on Sunday?", minutesAgo: 60 * DAY, to: ["family.home@gmail.com"] };
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [oldChat, { ...ASHA, to: ["family.home@gmail.com"] }], lookback: [old] });
    const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);

    const searches = lookbackSearches(f);
    expect(searches).toHaveLength(1);
    expect(searches[0]!.params).toEqual({ query: bookingLookbackQuery(180), maxResults: 50 });
    expect(searches[0]!.opts).toMatchObject({ turnId: "turn-1", account: ACCOUNT });
    expect(r.lookback).toBe("searched");
    expect(r.kept.map((k) => k.threadId).sort()).toEqual(["t-asha", "t-book-1"]);
    expect(r.kept.find((k) => k.threadId === "t-book-1")!.body).toContain("Flight 6E 6401");
    // Read for memory and the calendar; an old booking is never offered for a reply.
    expect(r.kept.find((k) => k.threadId === "t-book-1")!.draftEligible).toBe(false);
    expect(stateOf("t-old-chat")).toEqual({ state: "filtered", reason: "too_old" });
  });

  test("a booking older than 180 days is dropped as too old", async () => {
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [booking(1, 200)] });
    const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);
    expect(r.kept).toEqual([]);
    expect(stateOf("t-book-1")).toEqual({ state: "filtered", reason: "too_old" });
  });

  test("the lookback reads at most its own cap of threads, outside the run's cap", async () => {
    const hits = Array.from({ length: 45 }, (_, i) => booking(i, 40 + i));
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [{ ...ASHA, to: ["family.home@gmail.com"] }], lookback: hits });
    const r = await gatherNewMail(f.ctx, ACCOUNT, { ...FIRST, maxThreads: 1 });
    expect(r.kept.filter((k) => k.threadId.startsWith("t-book-"))).toHaveLength(40);
    // The run's own cap still reads its newest inbox thread.
    expect(r.kept.some((k) => k.threadId === "t-asha")).toBe(true);
    // Short reads, the inbox's thread first, each thread asked for once.
    const batches = f.calls.filter((c) => c.fn === "getThreads").map((c) => c.params.threadIds as string[]);
    expect(batches.every((ids) => ids.length <= THREAD_BATCH_SIZE)).toBe(true);
    expect(batches[0]![0]).toBe("t-asha");
    expect(new Set(batches.flat()).size).toBe(41);
    expect(batches.flat()).toHaveLength(41);
  });

  test("ticket mails come through when Gmail ranks CI noise first: newest-first over 50 rows, tickets of any kind", async () => {
    const mk = (threadId: string, from: string, subject: string, body: string, daysAgo: number): Mail =>
      ({ threadId, from, subject, body, minutesAgo: daysAgo * DAY, to: ["family.home@gmail.com"] });
    // Gmail's relevance order: GitHub CI mails (newest, repeating "booking") first, then older rows in no date order.
    const noise = Array.from({ length: 30 }, (_, i) =>
      mk(`t-ci-${i}`, "GitHub <notifications@github.com>", `[acme/app] PR run failed: cancellations by booking id ${i}`, "Run failed.", 3 + i * 0.1));
    const tickets = [
      mk("t-irctc", "IRCTC <ticketadmin@irctc.co.in>", "Booking Confirmation on IRCTC, Train: 06555, SMVB - VAK", "PNR 4521. Train 06555.", 14),
      mk("t-confirmtkt", "ConfirmTkt <no-reply@confirmtkt.com>", "Train Ticket -TK123", "Your train ticket.", 14),
      mk("t-movie", "BookMyShow <tickets@bookmyshow.com>", "Your Tickets for Dune: Part Three", "Dune: Part Three, Sat 7pm, PVR.", 20),
      mk("t-voucher", "Klook <no-reply@klook.com>", "Your e-voucher for Sentosa Skyline Luge", "Entry pass attached. Sentosa.", 45),
      mk("t-itin", "Ankita <ankita.m@gmail.com>", "Fwd: ITINERARY for MISHRA/ANKITA", "Flight itinerary.", 22),
    ];
    const hits = [...noise.slice(0, 15), tickets[4]!, ...noise.slice(15), ...tickets.slice(0, 4)];
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: hits });
    const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);
    expect(lookbackSearches(f)[0]!.params.maxResults).toBe(50);
    expect(String(lookbackSearches(f)[0]!.params.query)).toContain("-from:notifications@github.com");
    const kept = r.kept.map((k) => k.threadId);
    for (const t of ["t-irctc", "t-confirmtkt", "t-movie", "t-voucher", "t-itin"]) expect(kept).toContain(t);
    // Newest first: the thread reads go out in date order, whatever order Gmail answered in.
    const ids = f.calls.filter((c) => c.fn === "getThreads").flatMap((c) => c.params.threadIds as string[]);
    expect(ids.indexOf("t-ci-0")).toBeLessThan(ids.indexOf("t-irctc"));
    expect(ids.indexOf("t-irctc")).toBeLessThan(ids.indexOf("t-voucher"));
  });

  test("a row beyond the cap is the oldest, not the last Gmail listed", async () => {
    const hits = Array.from({ length: 50 }, (_, i) => booking(i, 150 - i)); // listed oldest first
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: hits });
    const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);
    const kept = r.kept.map((k) => k.threadId);
    expect(kept).toContain("t-book-49");
    expect(kept).not.toContain("t-book-0");
  });

  test("the newest inbox mail is still read when the lookback's old rows fill the first claim page", async () => {
    const hits = Array.from({ length: 20 }, (_, i) => booking(i, 40 + i));
    const inbox = Array.from({ length: 50 }, (_, i): Mail => ({ threadId: `t-in-${i}`, from: `Friend ${i} <f${i}@gmail.com>`, subject: `Hello ${i}`,
      body: `Hi there, number ${i}.`, minutesAgo: 60 + i * 30, to: ["family.home@gmail.com"] }));
    const sent = Array.from({ length: 40 }, (_, i): Mail => ({ threadId: `t-sent-${i}`, from: "me <family.home@gmail.com>", subject: `Re: ${i}`,
      body: `My reply ${i}.`, minutesAgo: 20 + i * 30, to: [`f${i}@gmail.com`] }));
    const f = fake({ mailbox: "family.home@gmail.com", inbox, sent, lookback: hits });
    const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);
    expect(r.kept.filter((k) => k.threadId.startsWith("t-book-"))).toHaveLength(20);
    // The ten newest conversations (the first read's cap) are the run's newest, not the oldest page's.
    const others = r.kept.filter((k) => !k.threadId.startsWith("t-book-")).map((k) => k.threadId);
    expect(others).toHaveLength(10);
    expect(others).toContain("t-sent-0");
  });

  test("a booking an earlier read dropped as too old is read by the lookback", async () => {
    const old = booking(1, 45);
    await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [old] }).ctx, ACCOUNT, { openDays: 14, horizonDays: 30, maxThreads: 10 });
    expect(stateOf("t-book-1")).toEqual({ state: "filtered", reason: "too_old" });
    const r = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old] }).ctx, ACCOUNT, FIRST);
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-book-1"]);
  });

  test("a mail already handed over is not read twice by the lookback", async () => {
    const recent = booking(1, 3);
    const first = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [recent] }).ctx, ACCOUNT, FIRST);
    markHandedOver(first.kept.map((k) => k.messageId));
    const r = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [recent] }).ctx, ACCOUNT, FIRST);
    expect(r.kept).toEqual([]);
    expect((db.query("SELECT COUNT(*) AS n FROM ingest_events WHERE thread_key = 't-book-1'").get() as { n: number }).n).toBe(1);
  });

  test("the routine's run sends no lookback", async () => {
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [{ ...ASHA, to: ["family.home@gmail.com"] }], lookback: [booking(1, 60)] });
    const r = await gatherNewMail(f.ctx, ACCOUNT);
    expect(lookbackSearches(f)).toEqual([]);
    expect(r.lookback).toBeUndefined();
    expect(r.kept.map((k) => k.threadId)).toEqual(["t-asha"]);
  });

  test("a failed search does not fail the read: logged, the inbox still read", async () => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (line: string) => { warned.push(String(line)); };
    try {
      const f = fake({ mailbox: "family.home@gmail.com", inbox: [{ ...ASHA, to: ["family.home@gmail.com"] }], lookback: "fails" });
      const r = await gatherNewMail(f.ctx, ACCOUNT, FIRST);
      expect(r.lookback).toBe("failed");
      expect(r.stopped).toBeUndefined();
      expect(r.kept.map((k) => k.threadId)).toEqual(["t-asha"]);
    } finally { console.warn = warn; }
    expect(warned.some((l) => l.includes("booking lookback not read"))).toBe(true);
  });
});

describe("the booking lookback, end to end (once per mailbox)", () => {
  const DAY = 24 * 60;
  const old: Mail = { threadId: "t-varkala", from: "IRCTC <ticketadmin@irctc.co.in>", subject: "Booking Confirmed: PNR 4560634299",
    body: "Your e-ticket is booked. Train 16348, departs 25 Dec.", minutesAgo: 70 * DAY, to: ["family.home@gmail.com"] };
  const recent: Mail = { threadId: "t-hi", from: "Meera <meera.k@gmail.com>", subject: "Sunday?", body: "Coming over on Sunday?", minutesAgo: 30, to: ["family.home@gmail.com"] };
  const memory = (items: string[]) => ({ memory: { extract: async (batch: any[]) => { items.push(...batch.map((i) => i.id)); return { ok: true, data: { ok: true, processedItems: batch.length, failedItems: 0, deferredItems: 0 } }; } } });
  const lookbacks = (f: Fake) => f.calls.filter((c) => c.fn === "searchEmails" && !String(c.params.query).startsWith("in:sent")).length;

  test("a fresh first read looks back, reads the old booking into memory, and marks it done", async () => {
    const items: string[] = [];
    const f = fake({ mailbox: "family.home@gmail.com", inbox: [recent], lookback: [old], platformExtra: memory(items) });
    expect(await runFirstRead(f.ctx, ACCOUNT, "family.home@gmail.com")).toBe("read");
    expect(lookbacks(f)).toBe(1);
    expect(items.sort()).toEqual(["t-hi", "t-varkala"]);
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);
  });

  test("a mailbox read before the lookback gets it once; the routine's runs never look back", async () => {
    const items: string[] = [];
    // The old first read (no lookback): the booking was never listed.
    const before = fake({ mailbox: "family.home@gmail.com", inbox: [recent], platformExtra: memory(items) });
    await runFirstRead(before.ctx, ACCOUNT, "family.home@gmail.com", { gather: (c, a) => gatherNewMail(c, a, { openDays: 14, horizonDays: 30, maxThreads: 10 }) });
    expect(bookingLookbackDone(ACCOUNT)).toBe(false);

    const newer: Mail = { ...recent, threadId: "t-new", subject: "Monday?", body: "And Monday?", minutesAgo: 5 };
    const catchUp = fake({ mailbox: "family.home@gmail.com", inbox: [newer, recent], lookback: [old], platformExtra: memory(items) });
    expect(await runBookingLookback(catchUp.ctx, ACCOUNT, "family.home@gmail.com")).toBe("read");
    expect(lookbacks(catchUp)).toBe(1);
    // Review I2: the catch-up is the lookback only: no inbox listing, no sent read; new inbox mail is the routine's.
    expect(catchUp.calls.map((c) => c.fn)).not.toContain("listInbox");
    expect(catchUp.calls.filter((c) => c.fn === "searchEmails")).toHaveLength(1);
    expect(items).toEqual(["t-hi", "t-varkala"]);
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);

    const routine = fake({ mailbox: "family.home@gmail.com", inbox: [recent], lookback: [old], platformExtra: memory(items) });
    await runMemoryExtraction(routine.ctx, { ensureVoice: async () => {} });
    expect(lookbacks(routine)).toBe(0);
  });

  test("a failed search leaves the lookback owed", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const f = fake({ mailbox: "family.home@gmail.com", inbox: [recent], lookback: "fails", platformExtra: memory([]) });
      expect(await runFirstRead(f.ctx, ACCOUNT, "family.home@gmail.com")).toBe("read");
    } finally { console.warn = warn; }
    expect(bookingLookbackDone(ACCOUNT)).toBe(false);
  });
});

// Review I1: a lookback thread the run did not finish (Flock's write limit deferred its chunk) must be read by a later run,
// never dropped by the routine's 5-day horizon.
describe("the lookback's threads stay its own until read", () => {
  const DAY = 24 * 60;
  const old: Mail = { threadId: "t-varkala", from: "IRCTC <ticketadmin@irctc.co.in>", subject: "Booking Confirmed: PNR 4560634299",
    body: "Your e-ticket is booked. Train 16348, departs 25 Dec.", minutesAgo: 70 * DAY, to: ["family.home@gmail.com"] };
  const recent: Mail = { threadId: "t-hi", from: "Meera <meera.k@gmail.com>", subject: "Sunday?", body: "Coming over on Sunday?", minutesAgo: 30, to: ["family.home@gmail.com"] };

  test("a deferred lookback chunk, then the routine's run: the booking is still read", async () => {
    const extracted: string[] = [];
    let deferVarkala = true;
    const memory = { memory: { extract: async (batch: any[]) => {
      const id = batch[0].id;
      if (id === "t-varkala" && deferVarkala) return { ok: true, data: { ok: true, processedItems: 0, failedItems: 0, deferredItems: 1 } };
      extracted.push(id);
      return { ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0 } };
    } } };
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [recent], lookback: [old], platformExtra: memory });
    await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com");
    expect(extracted).toEqual(["t-hi"]);
    // The search answered: the lookback is done, and its unread thread stays its own.
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);
    expect(stateOf("t-varkala")).toEqual({ state: "pending", reason: null });
    expect([...pendingLookbackThreads(db, ACCOUNT).keys()]).toEqual(["t-varkala"]);

    // The routine's run (5-day horizon, no lookback search) reads it.
    deferVarkala = false;
    const routine = fake({ mailbox: "family.home@gmail.com", inbox: [recent], lookback: [old], platformExtra: memory });
    await runMemoryExtraction(routine.ctx, { ensureVoice: async () => {} });
    expect(routine.calls.filter((c) => c.fn === "searchEmails" && !String(c.params.query).startsWith("in:sent"))).toHaveLength(0);
    expect(extracted).toEqual(["t-hi", "t-varkala"]);
    expect(stateOf("t-varkala")?.state).toBe("extracted");
    // Read: no longer the lookback's (the next gather forgets it; asking prunes it the same way).
    expect([...pendingLookbackThreads(db, ACCOUNT).keys()]).toEqual([]);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`booking-lookback-threads:${ACCOUNT}`)).toBeNull();
  });

  test("once read, the routine's horizon applies to the thread again", async () => {
    const memory = { memory: { extract: async (batch: any[]) => ({ ok: true, data: { ok: true, processedItems: batch.length, failedItems: 0, deferredItems: 0 } }) } };
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: memory });
    await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com");
    expect(stateOf("t-varkala")?.state).toBe("extracted");
    // Read: no longer the lookback's (the next gather forgets it; asking prunes it the same way).
    expect([...pendingLookbackThreads(db, ACCOUNT).keys()]).toEqual([]);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`booking-lookback-threads:${ACCOUNT}`)).toBeNull();
  });
});

// Review N2: the lookback's hold on a thread is bounded.
describe("the lookback's hold on a thread ends", () => {
  const DAY = 24 * 60;
  const old: Mail = { threadId: "t-varkala", from: "IRCTC <ticketadmin@irctc.co.in>", subject: "Booking Confirmed: PNR 4560634299",
    body: "Your e-ticket is booked. Train 16348, departs 25 Dec.", minutesAgo: 70 * DAY, to: ["family.home@gmail.com"] };
  const answer = (extract: (id: string) => any) => ({ memory: { extract: async (batch: any[]) => extract(batch[0].id) } });
  const OK = { ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0 } };

  test("a lookback mail whose extraction always fails is offered three times, then never again", async () => {
    const offered: string[] = [];
    // Flock answered the call and failed the item (failedItems): the mail itself is the problem.
    const memory = answer((id) => { offered.push(id); return id === "t-varkala" ? { ok: true, data: { ok: true, processedItems: 0, failedItems: 1, deferredItems: 0 } } : OK; });
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: memory });
    expect(await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com")).toBe("failed");
    for (let run = 0; run < 4; run++) {
      // The thread is readable (the fake reads lookback mail); the routine's run sends no lookback search.
      const routine = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: memory });
      await runMemoryExtraction(routine.ctx, { ensureVoice: async () => {} }).catch(() => undefined);
    }
    expect(offered.filter((id) => id === "t-varkala")).toHaveLength(3);
    expect([...pendingLookbackThreads(db, ACCOUNT).keys()]).toEqual([]);
  });

  // Review N3: a failed CALL (timeout, rate limit, outage) says nothing about the mail and is not counted.
  test("three runs whose extract call fails, then a success: the booking is read", async () => {
    const offered: string[] = [];
    let down = true;
    const memory = answer((id) => { offered.push(id); return down ? { ok: false, reason: "timed out" } : OK; });
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: memory });
    await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com");
    for (let run = 0; run < 3; run++) {
      if (run === 2) down = false;
      const routine = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: memory });
      await runMemoryExtraction(routine.ctx, { ensureVoice: async () => {} }).catch(() => undefined);
    }
    // Two failed runs after the first read's, then the one that answered: four offers, the last read in.
    expect(offered.filter((id) => id === "t-varkala")).toHaveLength(4);
    expect(stateOf("t-varkala")?.state).toBe("extracted");
  });

  test("a thread leaves the lookback 7 days after it was found; then the routine's horizon applies", async () => {
    expect(LOOKBACK_THREAD_LIFE_MS).toBe(7 * 24 * 60 * 60_000);
    const deferred = answer(() => ({ ok: true, data: { ok: true, processedItems: 0, failedItems: 0, deferredItems: 1 } }));
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [old], platformExtra: deferred });
    await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com");
    expect([...pendingLookbackThreads(db, ACCOUNT, BASE + LOOKBACK_THREAD_LIFE_MS - 60_000).keys()]).toEqual(["t-varkala"]);
    // Eight days on, the routine's own gather: no longer the lookback's, so the 5-day horizon drops it.
    const later = await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [] }).ctx, ACCOUNT, { now: BASE + 8 * 24 * 60 * 60_000 });
    expect(later.kept).toEqual([]);
    expect(stateOf("t-varkala")).toEqual({ state: "filtered", reason: "too_old" });
  });

  test("a routine's run with no lookback threads claims no extra pages", async () => {
    const inbox = Array.from({ length: 105 }, (_, i): Mail => ({ threadId: `t-in-${i}`, from: `Colleague ${i} <c${i}@acme.com>`, subject: `Item ${i}`,
      body: `Please look at item ${i}.`, minutesAgo: 10 + i * 10 }));
    const plain = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox }).ctx, ACCOUNT, { maxThreads: 500 });
    // The first page (the oldest 100) gave threads: the run stops there, as before the lookback.
    expect(plain.kept).toHaveLength(100);
    // A lookback run claims on.
    freshDb();
    const looking = await gatherNewMail(fake({ mailbox: "me@acme.com", inbox, lookback: [] }).ctx, ACCOUNT, { maxThreads: 500, lookback: BOOKING_LOOKBACK });
    expect(looking.kept).toHaveLength(105);
  });
});

// Task 20 (3a): a one-off re-read of the booking threads, so a trip Flock filed as states is read again with the fixed Flock,
// and nothing the first read made (a to-do, a family item) is made twice.
describe("the one-off booking re-read", () => {
  const DAY = 24 * 60;
  const today = new Date().toLocaleDateString("en-CA");
  const inDays = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const TRIP = inDays(26);
  const train: Mail = { threadId: "t-train", from: "Rail Tickets <ticketadmin@rail.example>", subject: "Booking Confirmation on Rail, Train: 01234",
    body: `Booking confirmed. PNR 1234567890. Train 01234 departs City A ${TRIP} 22:00.`, minutesAgo: 30 * DAY, to: ["family.home@gmail.com"] };
  const chat: Mail = { threadId: "t-chat", from: "Meera <meera.k@gmail.com>", subject: "Sunday?", body: "Coming over on Sunday?", minutesAgo: 60, to: ["family.home@gmail.com"] };
  const journey = (kind: "state" | "event") => ({
    content: `Asha has a confirmed train booking (PNR 1234567890) from City A to City B on ${TRIP}, departing 22:00.`, kind, salience: 0.95,
    dateRole: "travel", audience: "family", category: "fact", domain: "travel", relationships: [], scope: "wiki", validFrom: null, validUntil: null,
    entities: [{ name: "Train to City B", type: "event" }], when: { date: TRIP, time: "22:00" },
  });
  const TODO = { title: "Save the train ticket screenshot", detail: null, due: TRIP, audience: "family" };

  /** Flock as it answers: the first read (old Flock) files the journey as a state and holds its to-do; a re-read item asks for
   *  facts only, and the fixed Flock files the journey as an event. */
  function flock(state: { items: any[]; imports: any[]; published: any[]; fixed: boolean }) {
    return {
      memory: { extract: async (batch: any[]) => {
        state.items.push(...batch);
        const item = batch[0];
        const blocks = item.id === "t-train" ? [{
          blockId: "t-train", facts: [journey(state.fixed ? "event" : "state")], factIds: ["f-1"], prevRef: null,
          heldTasks: item.hints?.extractTasks === false ? [] : [TODO],
          ctx: { threadKey: "t-train", messageId: null, mailDate: new Date().toISOString(), sender: "ticketadmin@rail.example" },
        }] : [];
        return { ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0, family: { blocks } } };
      } },
      family: {
        targets: async () => ({ ok: true, data: { appIds: ["family-calendar"] } }),
        importEvents: async (p: any) => { state.imports.push(p); return { ok: true, data: { answer: { results: p.items.map((i: any) => ({ ref: i.ref, id: "e", result: "added" })) } } }; },
        household: async () => ({ ok: true, data: { names: ["Asha"] } }),
      },
      tasks: { publish: async (t: any) => { state.published.push(t); return { ok: true, data: {} }; }, list: async () => ({ ok: true, data: { tasks: [] } }), withdraw: async () => ({ ok: true, data: undefined }) },
      identity: { names: async () => ({ ok: true, data: { names: ["Asha"] } }) },
    };
  }
  const todosIn = (state: { imports: any[]; published: any[] }) =>
    state.imports.flatMap((p) => p.items.flatMap((i: any) => (i.todos ?? []).map((t: any) => t.title))).concat(state.published.map((t) => t.title));

  test("re-reading a thread asks Flock for facts only; this app pushes nothing to a family calendar", async () => {
    const state = { items: [] as any[], imports: [] as any[], published: [] as any[], fixed: false };
    // The first read: Flock routes the family items now, so nothing is imported or published from here.
    const first = fake({ mailbox: "family.home@gmail.com", inbox: [chat], lookback: [train], platformExtra: flock(state) });
    await runFirstRead(first.ctx, ACCOUNT, "family.home@gmail.com");
    expect(todosIn(state)).toEqual([]);
    expect(state.imports).toHaveLength(0);
    expect(stateOf("t-train")?.state).toBe("extracted");

    // The re-read, once Flock is fixed.
    state.fixed = true;
    expect(prepareBookingReread(db, ACCOUNT)).toEqual(["t-train"]);
    expect(stateOf("t-train")).toEqual({ state: "pending", reason: "booking_reread" });
    expect(stateOf("t-chat")?.state).toBe("extracted");
    expect((db.query("SELECT COUNT(*) AS n FROM extracted_messages WHERE thread_key = 't-train'").get() as { n: number }).n).toBe(0);

    const routine = fake({ mailbox: "family.home@gmail.com", inbox: [], lookback: [train], platformExtra: flock(state) });
    await runMemoryExtraction(routine.ctx, { ensureVoice: async () => {} });
    // One more item, for the train only, asking Flock for facts only; read whole, nothing marked already read.
    const again = state.items.slice(2);
    expect(again.map((i) => i.id)).toEqual(["t-train"]);
    expect(again[0].hints).toEqual({ extractTasks: false });
    expect(again[0].context.tasksOff).toBe("booking_reread");
    expect(again[0].text).not.toContain("[EARLIER");
    // Still nothing pushed from this app.
    expect(state.imports).toHaveLength(0);
    expect(todosIn(state)).toEqual([]);
    expect(stateOf("t-train")?.state).toBe("extracted");
    expect([...rereadThreads(db, ACCOUNT)]).toEqual([]);
  });

  test("once per mailbox, and only the lookback's own threads", async () => {
    const memory = { memory: { extract: async () => ({ ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0 } }) } };
    const inboxBooking: Mail = { ...train, threadId: "t-inbox-booking", minutesAgo: 3 * DAY };
    await runFirstRead(fake({ mailbox: "family.home@gmail.com", inbox: [chat, inboxBooking], lookback: [train], platformExtra: memory }).ctx, ACCOUNT, "family.home@gmail.com");
    // A booking-subject thread the inbox listed (not the lookback's) and the chat are not read again.
    expect(prepareBookingReread(db, ACCOUNT)).toEqual(["t-train"]);
    expect(stateOf("t-inbox-booking")?.state).toBe("extracted");
    expect(bookingRereadDone(db, ACCOUNT)).toBe(true);
    expect(prepareBookingReread(db, ACCOUNT)).toBeNull();
  });

  // Live 2026-11-29: round 1 ran with a Flock that dropped the audience on a facts-only read; round 2 reads them again.
  test("a mark from round 1 is no mark: the re-read runs once more, then never again", async () => {
    const memory = { memory: { extract: async () => ({ ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0 } }) } };
    await runFirstRead(fake({ mailbox: "family.home@gmail.com", inbox: [chat], lookback: [train], platformExtra: memory }).ctx, ACCOUNT, "family.home@gmail.com");
    db.run("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, 1)", [bookingRereadKey(ACCOUNT), JSON.stringify({ at: 1, threads: 20 })]);
    expect(REREAD_ROUND).toBe(5);
    expect(bookingRereadDone(db, ACCOUNT)).toBe(false);
    expect(prepareBookingReread(db, ACCOUNT)).toEqual(["t-train"]);
    expect(JSON.parse((db.query("SELECT value FROM app_meta WHERE key = ?").get(bookingRereadKey(ACCOUNT)) as { value: string }).value).round).toBe(5);
    expect(prepareBookingReread(db, ACCOUNT)).toBeNull();
  });

  // Review R1-2: a gather prunes the lookback's list once its threads are read, so the re-read falls back to the journal.
  test("with the lookback's list emptied by a gather, the journal's booking-subject threads of 180 days are re-read; none found is not done", async () => {
    const memory = { memory: { extract: async () => ({ ok: true, data: { ok: true, processedItems: 1, failedItems: 0, deferredItems: 0 } }) } };
    const old: Mail = { ...train, threadId: "t-old-booking", minutesAgo: 200 * DAY };
    const f1 = fake({ mailbox: "family.home@gmail.com", inbox: [chat, old], lookback: [train], platformExtra: memory });
    await runFirstRead(f1.ctx, ACCOUNT, "family.home@gmail.com");
    // The routine's next gather prunes the list: every lookback thread is read.
    await gatherNewMail(fake({ mailbox: "family.home@gmail.com", inbox: [] }).ctx, ACCOUNT);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = 'booking-lookback-threads:acct-1'").get()).toBeNull();
    // The 30-day train comes back by its subject; the 200-day booking and the chat do not.
    expect(prepareBookingReread(db, ACCOUNT)).toEqual(["t-train"]);

    // A mailbox with nothing to re-read is not marked done.
    freshDb();
    expect(prepareBookingReread(db, ACCOUNT)).toEqual([]);
    expect(bookingRereadDone(db, ACCOUNT)).toBe(false);
  });
});
