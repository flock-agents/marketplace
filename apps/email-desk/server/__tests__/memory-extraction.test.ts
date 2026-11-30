// The memory-extraction routine: kept mail into memory (memory.extract, in chunks), a personal mailbox's family items to the
// Family Calendar (one import per run, through Flock's gate), and the routine's agent woken for the mail that may want a
// reply. Expectations written from the brief and the source (memory-relay.ts blockToItem, harvest-runner extract half):
//   - each kept mail is one extract item, its thread as text, the mailbox's kind on it; a personal mailbox asks for family
//     candidates back;
//   - only mail whose extraction succeeded is handed over; a failed chunk does not stop the next, and the run reports it;
//   - the wake is one line of counts; mail text rides only in data; mail with an open draft is not offered again;
//   - the wake goes to the routine's own agent, whatever it is.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openStore, _setStoreForTesting } from "../store";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import {
  memoryExtraction, runMemoryExtraction, runFirstRead, runBookingLookback, bookingLookbackDone, bookingLookbackKey,
  bookingLookbackOwed, bookingLookbackState, LOOKBACK_BACKOFF_MS, LOOKBACK_MAX_TRIES, LOOKBACK_WAIT_MS,
  readHeldFamily, wakeLine, EXTRACT_SERVABLE_ITEMS, FAMILY_HELD_MAX_MS, _setLogForTesting, newMessagesOf,
} from "../routines/memory-extraction";
import { noteTickCadence, _resetTickCadenceForTesting } from "../routines/harvest-schedule";
import { recordHarvestRun } from "../platform-ops";
import { EARLIER_MESSAGE_MARK, type GatherResult, type KeptMail } from "../routines/gather";
import type { FamilyBlockWire, ImportPayload, MemoryExtractAnswer } from "@flock/app-sdk";

type ExtractAnswer = Partial<MemoryExtractAnswer>;

const ACCOUNT = "acct-1";

function kept(n: number, over: Partial<KeptMail> = {}): KeptMail {
  return {
    accountId: ACCOUNT, threadId: `t-${n}`, messageId: `m-${n}`,
    from: `Asha Rao <asha${n}@acme.com>`, to: "me@acme.com", date: new Date(Date.UTC(2026, 10, 23, 9, n)).toISOString(),
    subject: `Subject ${n}`,
    body: [`From: Asha Rao <asha${n}@acme.com>\nFirst message ${n}.`, `From: Asha Rao <asha${n}@acme.com>\nAre you free on Tuesday? (mail ${n})`].join(THREAD_BODY_SEPARATOR),
    mailboxKind: "work", draftEligible: false,
    ...over,
  };
}

interface Fake {
  ctx: any;
  extracts: { items: any[]; source: any }[];
  wakes: { message: string; data: any }[];
  handed: string[][];
  imports: ImportPayload[];
  published: any[];
  models: any[];
  targetsCalls: number;
  /** Change between runs: the next run's kept mail, and whether the agent can be woken. */
  next: { kept: KeptMail[]; wakeFails: boolean };
}

function fake(opts: {
  kept?: KeptMail[];
  gather?: Partial<GatherResult>;
  extract?: (items: any[], call: number) => { ok: true; data: ExtractAnswer } | { ok: false; reason: string };
  agentId?: string;
  pairedAgent?: { id: string; name: string } | null;
  accounts?: Record<string, string>;
  family?: { targets?: string[] | (() => string[]); importAnswer?: (p: ImportPayload) => any } | null;
  household?: string[];
  openTasks?: any[];
  wakeFails?: boolean;
  /** The run's trigger: "manual" (Run now, never gated) unless a test asks for the cadence with "event". */
  trigger?: "event" | "manual" | "scheduled";
  values?: Record<string, unknown>;
  now?: () => number;
} = {}): Fake & { run: () => Promise<void> } {
  const f: Fake = { ctx: null, extracts: [], wakes: [], handed: [], imports: [], published: [], models: [], targetsCalls: 0,
    next: { kept: opts.kept ?? [], wakeFails: opts.wakeFails ?? false } };
  let call = 0;
  const platform: any = {
    appId: "email-desk-p1", pairedAgent: opts.pairedAgent === undefined ? { id: "pa-1", name: "Butler" } : opts.pairedAgent,
    dataDir: "test", configured: true,
    connectors: {
      accounts: async () => ({ ok: true, data: { accounts: [{ accountId: ACCOUNT, email: "me@acme.com", label: "Shiva" }] } }),
      readTurn: async () => ({ ok: false, reason: "unused", code: "busy" }),
      exec: async () => ({ ok: false, reason: "unused" }),
      list: async () => [],
    },
    memory: {
      extract: async (items: any[], source: any) => {
        f.extracts.push({ items, source });
        const n = call++;
        return opts.extract ? opts.extract(items, n) : { ok: true, data: { ok: true, processedItems: items.length, failedItems: 0, deferredItems: 0 } };
      },
    },
    tasks: {
      publish: async (t: any) => { f.published.push(t); return { ok: true, data: {} }; },
      list: async () => ({ ok: true, data: { tasks: [] } }),
      withdraw: async () => ({ ok: true, data: undefined }),
    },
    model: {
      json: async (req: any) => { f.models.push(req); return { ok: true, json: [], model: "fast" }; },
    },
    identity: { names: async () => ({ ok: true, data: { names: ["Shiva Shankar"] } }) },
  };
  if (opts.family !== null && opts.family !== undefined) {
    platform.family = {
      targets: async () => {
        f.targetsCalls++;
        const t = opts.family!.targets;
        return { ok: true, data: { appIds: typeof t === "function" ? t() : t ?? ["family-calendar"] } };
      },
      importEvents: async (p: ImportPayload) => {
        f.imports.push(p);
        // F's route answers { answer, marked } (family/import-route.ts; the SDK passes both through).
        const answer = opts.family!.importAnswer ? opts.family!.importAnswer(p) : { results: p.items.map((i) => ({ ref: i.ref, id: "e", result: "added" })) };
        return { ok: true, data: { answer, marked: p.items.reduce((n, i) => n + (i.factIds?.length ?? 0), 0) } };
      },
      household: async () => ({ ok: true, data: { names: opts.household ?? ["Agastya Shankar", "Shiva"] } }),
    };
  }
  if (opts.openTasks) {
    platform.board = { openTasks: async () => ({ ok: true, data: { tasks: opts.openTasks } }) };
  }
  f.ctx = {
    routine: { id: "r1", appRoutineId: "memory-extraction", handler: "memory-extraction", agentId: opts.agentId ?? "pa-1", name: "Build memory",
      accounts: opts.accounts ?? { gmail: ACCOUNT }, trigger: {}, values: opts.values ?? {} },
    trigger: opts.trigger ?? "manual",
    platform,
    connectors: { exec: async () => ({ ok: false, reason: "unused" }) },
    wakeAgent: async (message: string, data: any) => {
      f.wakes.push({ message, data });
      return f.next.wakeFails ? { ok: false, reason: "agent busy" } : { ok: true, data: { sessionId: "s1" } };
    },
    notify: async () => ({ ok: true, data: { delivered: 0 } }),
    state: { get: () => null, set: () => {} },
  };
  const run = () => runMemoryExtraction(f.ctx, {
    gather: async () => ({ kept: f.next.kept, skipped: 0, cursor: "1", deferred: 0, ...opts.gather } as GatherResult),
    handOver: (ids) => { f.handed.push([...ids]); },
    // The voice catch-up crawl is voice.test.ts's: here the mailbox has no voice and starts none.
    ensureVoice: async () => {},
    ...(opts.now ? { now: opts.now } : {}),
  });
  return Object.assign(f, { run });
}

let db: Database;
const logs: string[] = [];
beforeEach(() => {
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-extract-")));
  _setStoreForTesting(db);
  logs.length = 0;
  _setLogForTesting((line) => { logs.push(line); });
});
afterEach(() => {
  _resetTickCadenceForTesting();
  _setLogForTesting(null);
  _setStoreForTesting(null);
  db.close();
});

describe("memory-extraction: into memory", () => {
  test("kept mail goes to memory.extract with mailboxKind", async () => {
    const work = fake({ kept: [kept(1)] });
    await work.run();
    expect(work.extracts).toHaveLength(1);
    const { items, source } = work.extracts[0]!;
    expect(source).toMatchObject({ type: "email", connectorSkill: "gmail", account: ACCOUNT });
    expect(source.familyCandidates).toBeFalsy();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "t-1", text: kept(1).body, timestamp: kept(1).date });
    expect(items[0].context.mailboxKind).toBeUndefined();
    expect(items[0].context.ownerAddresses).toEqual(["me@acme.com"]);
    // The thread kept apart, message by message, for Flock's item gate and closure judge.
    expect(items[0].messages).toEqual([
      { index: 0, from: "Asha Rao <asha1@acme.com>", text: "First message 1." },
      { index: 1, from: "Asha Rao <asha1@acme.com>", text: "Are you free on Tuesday? (mail 1)" },
    ]);
    expect(items[0].reference).toBe("https://mail.google.com/mail/?authuser=me%40acme.com#all/t-1");
    expect(work.handed).toEqual([["m-1"]]);

    const personal = fake({ kept: [kept(2, { mailboxKind: "personal" })], family: {} });
    await personal.run();
    expect(personal.extracts[0]!.items[0].context.mailboxKind).toBe("personal");
    expect(personal.extracts[0]!.source.familyCandidates).toBe(true);
  });

  test("a thread only the person wrote carries selfAuthored; every item carries its sender kind", async () => {
    const own = kept(1, { body: [`From: Me <me@acme.com>\nCan you send the deck, Raj?`, `From: me@acme.com\nPinging again.`].join(THREAD_BODY_SEPARATOR) });
    const bot = kept(2, { body: `From: Acme Billing <no-reply@acme.com>\nYour invoice is ready.` });
    const f = fake({ kept: [own, bot, kept(3)] });
    await f.run();
    const [a, b] = [f.extracts[0]!.items[0], f.extracts[1]!.items[0]];
    expect(a.context.selfAuthored).toBe(true);
    expect(a.context.senderKind).toBe("human");
    expect(b.context.selfAuthored).toBeUndefined();
    expect(b.context.senderKind).toBe("automated");
    const c = f.extracts[2]!.items[0];
    expect(c.context.selfAuthored).toBeUndefined();
    expect(c.context.senderKind).toBe("human");
    // A kept mail whose read gave no To/Cc claims no addressing verdict.
    expect(a.context.addressing).toBeUndefined();
  });

  // Ruling P3-R13: Flock's item gate rejects a cc-only ask from each message's To/Cc and the owner's addresses; the item carries
  // both, in the shape /api/memory/extract reads (messages[].to / .cc, context.addressing), so the gate works on the copy path.
  test("each message carries its To/Cc and the item its addressing verdict; a cc-only thread reads cc", async () => {
    const ccOnly = kept(1, { recipients: [{ to: ["priya@acme.com", "me@acme.com"], cc: [] }, { to: ["raj@acme.com"], cc: ["me@acme.com"] }] });
    const ccOnlyAll = kept(2, { recipients: [{ to: ["raj@acme.com"], cc: ["me@acme.com"] }, { to: ["raj@acme.com"], cc: ["me@acme.com"] }] });
    const unread = kept(3, { recipients: [{}, { to: ["raj@acme.com"], cc: [] }] });
    const f = fake({ kept: [ccOnly, ccOnlyAll, unread] });
    await f.run();
    const [a, b, c] = f.extracts.map((e) => e.items[0]);
    expect(a.messages).toEqual([
      { index: 0, from: "Asha Rao <asha1@acme.com>", to: ["priya@acme.com", "me@acme.com"], cc: [], text: "First message 1." },
      { index: 1, from: "Asha Rao <asha1@acme.com>", to: ["raj@acme.com"], cc: ["me@acme.com"], text: "Are you free on Tuesday? (mail 1)" },
    ]);
    expect(a.context.addressing).toBe("to");
    expect(b.context.addressing).toBe("cc");
    // A message the read could not address is unknown, never a confident negative.
    expect(c.messages[0]).toEqual({ index: 0, from: "Asha Rao <asha3@acme.com>", text: "First message 3." });
    expect(c.context.addressing).toBe("unknown");
  });

  test(`mail goes one item per call (EXTRACT_SERVABLE_ITEMS = ${EXTRACT_SERVABLE_ITEMS}): each item has its own answer`, async () => {
    expect(EXTRACT_SERVABLE_ITEMS).toBe(1);
    const f = fake({ kept: [1, 2, 3].map((n) => kept(n)) });
    await f.run();
    expect(f.extracts.map((e) => e.items.map((i) => i.id))).toEqual([["t-1"], ["t-2"], ["t-3"]]);
    expect(f.handed.flat()).toEqual(["m-1", "m-2", "m-3"]);
  });

  test("one item failing never re-extracts a sibling that was written", async () => {
    const f = fake({ kept: [kept(1), kept(2)], extract: (items) => ({ ok: true, data: { failedItems: items[0].id === "t-1" ? 1 : 0, deferredItems: 0 } }) });
    await expect(f.run()).rejects.toThrow(/1 of 2 mails could not be read into memory/);
    expect(f.handed.flat()).toEqual(["m-2"]);
  });

  test("extract failure on one chunk: later chunks still run, run reports the failure", async () => {
    const f = fake({
      kept: [1, 2, 3, 4].map((n) => kept(n)),
      extract: (_items, n) => (n === 0 ? { ok: false, reason: "timeout" } : { ok: true, data: { failedItems: 0, deferredItems: 0 } }),
    });
    await expect(f.run()).rejects.toThrow(/1 of 4 mails could not be read into memory/);
    expect(f.extracts).toHaveLength(4);
    // Only the items that went in are handed over; the failed one is offered again next run.
    expect(f.handed.flat()).toEqual(["m-2", "m-3", "m-4"]);
  });

  test("a chunk Flock answered with a failed item is not handed over; a deferred one is left for later without a failure", async () => {
    const failed = fake({ kept: [kept(1), kept(2)], extract: () => ({ ok: true, data: { failedItems: 1, deferredItems: 0 } }) });
    await expect(failed.run()).rejects.toThrow(/could not be read into memory/);
    expect(failed.handed.flat()).toEqual([]);

    const deferred = fake({ kept: [kept(1), kept(2)], extract: () => ({ ok: true, data: { failedItems: 0, deferredItems: 1 } }) });
    await deferred.run();
    expect(deferred.handed.flat()).toEqual([]);
  });

  test("busy mailbox: the run ends ok with the note, nothing extracted", async () => {
    const f = fake({ gather: { busy: true, note: "mailbox busy", kept: [] } });
    await f.run();
    expect(f.extracts).toEqual([]);
    expect(f.wakes).toEqual([]);
    expect(logs.join("\n")).toContain("mailbox busy");
  });

  test("the thread's open TODOs ride along when Flock serves them (closure)", async () => {
    const f = fake({
      kept: [kept(1), kept(2)],
      openTasks: [
        { id: "task-9", threadKey: "t-1", title: "Send Asha the deck", why: "Can you send the deck?", anchor: 0, createdAt: 2 },
        { id: "task-8", threadKey: "t-1", title: "Book the room", createdAt: 1 },
      ],
    });
    await f.run();
    const [first, second] = [f.extracts[0]!.items[0], f.extracts[1]!.items[0]];
    expect(first.context.openTasks).toEqual([
      { ref: "T1", id: "task-8", title: "Book the room", anchor: null, createdAt: 1 },
      { ref: "T2", id: "task-9", title: "Send Asha the deck", why: "Can you send the deck?", anchor: 0, createdAt: 2 },
    ]);
    expect(second.context.openTasks).toBeUndefined();
  });

  test("with no account on the routine, every Gmail account of the agent is read", async () => {
    const f = fake({ kept: [kept(1)], accounts: {} });
    await f.run();
    expect(f.extracts).toHaveLength(1);
  });
});

describe("memory-extraction: the wake", () => {
  test("no draft-eligible mail: no wake", async () => {
    const f = fake({ kept: [kept(1), kept(2, { draftEligible: false })] });
    await f.run();
    expect(f.wakes).toEqual([]);
  });

  test("wake message is counts only, mail text only in data", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true, subject: "Lunch on Tuesday?" }), kept(2, { draftEligible: true }), kept(3)] });
    await f.run();
    expect(f.wakes).toHaveLength(1);
    const { message, data } = f.wakes[0]!;
    expect(message).toBe("2 new mails may want a reply.");
    expect(wakeLine(1)).toBe("1 new mail may want a reply.");
    expect(message).toBe(wakeLine(2));
    expect(message).not.toContain("Lunch");
    expect(message).not.toContain("Asha");
    expect(data).toEqual({
      mails: [
        { threadId: "t-1", accountId: ACCOUNT, from: "Asha Rao <asha1@acme.com>", subject: "Lunch on Tuesday?", snippet: "Are you free on Tuesday? (mail 1)" },
        { threadId: "t-2", accountId: ACCOUNT, from: "Asha Rao <asha2@acme.com>", subject: "Subject 2", snippet: "Are you free on Tuesday? (mail 2)" },
      ],
      // The mailbox's voice rides with its mail (Task 2.9): none learned here.
      voice: null,
      voiceState: "none",
    });
  });

  test("a thread with an open draft written after its mail is not offered again; one whose draft was sent is", async () => {
    const after = Date.UTC(2026, 10, 24);
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at) VALUES (?,?,?,?,?)", [ACCOUNT, "t-1", "d1", "x", after]);
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at, sent_at) VALUES (?,?,?,?,?,?)", [ACCOUNT, "t-2", "d2", "x", 1, 2]);
    const f = fake({ kept: [kept(1, { draftEligible: true }), kept(2, { draftEligible: true })] });
    await f.run();
    expect(f.wakes[0]!.message).toBe("1 new mail may want a reply.");
    expect(f.wakes[0]!.data.mails.map((m: any) => m.threadId)).toEqual(["t-2"]);
  });

  test("an open draft older than the thread's newest mail never mutes it: the mail is offered (to update that draft)", async () => {
    // A draft sent or deleted in Gmail itself, or an expired card, can leave a row: new mail on its thread still wakes.
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at) VALUES (?,?,?,?,?)", [ACCOUNT, "t-1", "d1", "x", 1]);
    const f = fake({ kept: [kept(1, { draftEligible: true })] });
    await f.run();
    expect(f.wakes).toHaveLength(1);
    expect(f.wakes[0]!.data.mails.map((m: any) => m.threadId)).toEqual(["t-1"]);
  });

  test("only mail that went into memory is offered to draft", async () => {
    const f = fake({
      kept: [kept(1, { draftEligible: true }), kept(2, { draftEligible: true }), kept(3, { draftEligible: true })],
      extract: (_items, n) => (n === 0 ? { ok: false, reason: "timeout" } : { ok: true, data: {} }),
    });
    await expect(f.run()).rejects.toThrow();
    expect(f.wakes[0]!.data.mails.map((m: any) => m.threadId)).toEqual(["t-2", "t-3"]);
  });

  test("wake is addressed to the paired agent whatever it is", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true })], agentId: "inbox-assistant-7", pairedAgent: null });
    await f.run();
    expect(f.wakes).toHaveLength(1);
    expect(f.wakes[0]!.message).toBe("1 new mail may want a reply.");
    expect(f.handed.flat()).toEqual(["m-1"]);
  });

  test("a failed wake: the mail is handed over all the same, and the next run offers it again with no second extract", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true }), kept(2)], wakeFails: true });
    await expect(f.run()).rejects.toThrow(/could not wake the agent/);
    // Into memory once (one call per mail): handed over, never extracted again.
    expect(f.handed.flat()).toEqual(["m-1", "m-2"]);
    expect(f.extracts).toHaveLength(2);

    // Next run: no new mail, the agent can be woken. The pending offer goes; nothing is extracted.
    f.next = { kept: [], wakeFails: false };
    await f.run();
    expect(f.extracts).toHaveLength(2);
    expect(f.wakes).toHaveLength(2);
    expect(f.wakes[1]!.message).toBe("1 new mail may want a reply.");
    expect(f.wakes[1]!.data.mails.map((m: any) => m.threadId)).toEqual(["t-1"]);

    // Woken once: the offer is cleared.
    await f.run();
    expect(f.wakes).toHaveLength(2);
  });

  test("a pending offer whose thread got a draft meanwhile is dropped, not woken", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true })], wakeFails: true });
    await expect(f.run()).rejects.toThrow();
    db.run("INSERT INTO draft_records (account_id, thread_id, draft_id, body_written, updated_at) VALUES (?,?,?,?,?)", [ACCOUNT, "t-1", "d1", "x", Date.UTC(2026, 10, 24)]);
    f.next = { kept: [], wakeFails: false };
    await f.run();
    expect(f.wakes).toHaveLength(1);
    await f.run();
    expect(f.wakes).toHaveLength(1);
  });

  test("a pending offer met again in new mail is offered once", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true })], wakeFails: true });
    await expect(f.run()).rejects.toThrow();
    f.next = { kept: [kept(1, { draftEligible: true, messageId: "m-1b" })], wakeFails: false };
    await f.run();
    expect(f.wakes[1]!.data.mails.map((m: any) => m.threadId)).toEqual(["t-1"]);
  });

  test("the routine's entry point is the handler", () => {
    expect(typeof memoryExtraction).toBe("function");
  });
});

describe("memory-extraction: the family calendar", () => {
  const today = new Date().toLocaleDateString("en-CA");
  const inDays = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const EVENT_DAY = inDays(18), DUE = inDays(11);
  const annual = (threadKey: string): FamilyBlockWire => ({
    blockId: threadKey,
    facts: [{ content: `Agastya's Annual Day is on ${EVENT_DAY} at 10:00 at Greenwood High.`, kind: "event", salience: 0.8, dateRole: "occasion", audience: "family",
      category: "event", domain: "family", relationships: [], scope: "wiki", validFrom: null, validUntil: null,
      entities: [{ name: "Agastya", type: "person" }, { name: "Annual Day", type: "event" }], when: { date: EVENT_DAY, time: "10:00" } }],
    factIds: [`${threadKey}-f0`], prevRef: null,
    heldTasks: [{ title: "Buy Agastya's farmer costume", detail: null, due: DUE, audience: "family" }],
    ctx: { threadKey, messageId: null, mailDate: new Date().toISOString(), sender: "info@greenwoodhigh.edu.in" },
  });

  test("family items imported once per ref", async () => {
    const mails = [kept(1, { mailboxKind: "personal" }), kept(2, { mailboxKind: "personal" }), kept(3, { mailboxKind: "personal" })];
    const f = fake({
      kept: mails,
      family: {},
      // Every call hands back the same mail's family items (a mail met more than once in one run).
      extract: () => ({ ok: true, data: { family: { blocks: [annual("t-1")] } } }),
    });
    await f.run();
    expect(f.extracts).toHaveLength(3);
    expect(f.imports).toHaveLength(1);
    expect(f.imports[0]!.items).toHaveLength(1);
    expect(f.imports[0]!.items[0]).toMatchObject({ ref: `gmail-thread:t-1#${EVENT_DAY}`, title: "Annual Day", who: "Agastya", start_time: "10:00",
      todos: [{ title: "Buy Agastya's farmer costume", due: DUE }] });
    expect(f.imports[0]).toMatchObject({ source: "email:email-desk-p1", label: "Shiva's email" });
    // The facts it came from, so Flock marks them imported (R24).
    expect(f.imports[0]!.items[0]!.factIds).toEqual(["t-1-f0"]);
    // The run's one naming call, on the Fast tier.
    expect(f.models).toHaveLength(1);
    expect(f.models[0]).toMatchObject({ tier: "fast" });
    // Pushed: nothing on Home.
    expect(f.published).toEqual([]);
    // Flock asked once per run where the family's items may go (R14).
    expect(f.targetsCalls).toBe(1);
  });

  test("nowhere to push (R14): no family candidates asked for, nothing imported, no app TODOs", async () => {
    const f = fake({ kept: [kept(1, { mailboxKind: "personal" })], family: { targets: [] } });
    await f.run();
    expect(f.targetsCalls).toBe(1);
    expect(f.extracts[0]!.source.familyCandidates).toBeFalsy();
    // Still read as a personal mailbox.
    expect(f.extracts[0]!.items[0].context.mailboxKind).toBe("personal");
    expect(f.imports).toEqual([]);
    expect(f.published).toEqual([]);
    expect(f.models).toEqual([]);
  });

  test("a Flock with no family import asks for no candidates", async () => {
    const f = fake({ kept: [kept(1, { mailboxKind: "personal" })] });
    await f.run();
    expect(f.extracts[0]!.source.familyCandidates).toBeFalsy();
  });

  test("a refused item's held to-dos go on Home", async () => {
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: (p) => ({ results: p.items.map((i) => ({ ref: i.ref, id: "x", result: "refused", reason: "bad date" })) }) },
      extract: () => ({ ok: true, data: { family: { blocks: [annual("t-1")] } } }),
    });
    await f.run();
    expect(f.published).toHaveLength(1);
    expect(f.published[0]).toMatchObject({ title: "Buy Agastya's farmer costume", sourceRef: "todo:t-1#buy-agastyas-farmer-costume" });
  });

  test("a failed import puts the held to-dos on Home; the run still ends ok", async () => {
    const f = fake({ kept: [kept(1, { mailboxKind: "personal" })], family: { importAnswer: () => ({ nope: true }) }, extract: () => ({ ok: true, data: { family: { blocks: [annual("t-1")] } } }) });
    await f.run();
    expect(f.imports).toHaveLength(1);
    expect(f.published.map((t) => t.title)).toEqual(["Buy Agastya's farmer costume"]);
    expect(f.handed.flat()).toEqual(["m-1"]);
  });

  test("a work mailbox never asks for family candidates nor imports", async () => {
    const f = fake({ kept: [kept(1)], family: {} });
    await f.run();
    expect(f.extracts[0]!.source.familyCandidates).toBeFalsy();
    expect(f.imports).toEqual([]);
  });
});

describe("memory-extraction: last_harvest", () => {
  const stamp = () => (db.query("SELECT value FROM app_meta WHERE key = ?").get(`last_harvest:${ACCOUNT}`) as { value: string } | null)?.value ?? null;

  test("a finished run stamps the account; a busy mailbox or a failed chunk does not", async () => {
    const busy = fake({ gather: { busy: true, note: "mailbox busy", kept: [] } });
    await busy.run();
    expect(stamp()).toBeNull();

    const failed = fake({ kept: [kept(1)], extract: () => ({ ok: false, reason: "timeout" }) });
    await expect(failed.run()).rejects.toThrow();
    expect(stamp()).toBeNull();

    const before = Date.now();
    await fake({ kept: [kept(1)] }).run();
    expect(Number(stamp())).toBeGreaterThanOrEqual(before);
  });
});

describe("memory-extraction: when it runs (R25, the built-in desk's cadence)", () => {
  // The platform's cadence as a tick hands it: every day 09:00-19:00 hourly, no shoulder runs, in India time.
  const IST = "Asia/Kolkata";
  const at = (hhmm: string) => Date.parse(`2026-11-24T${hhmm}:00+05:30`);
  beforeEach(() => { noteTickCadence({ tz: IST, window: { days: [0, 1, 2, 3, 4, 5, 6], start: 9, end: 19 }, everyHours: 1, morningHour: 5 }); });

  test("a new-mail run before the harvest hour reads nothing", async () => {
    const f = fake({ kept: [kept(1)], trigger: "event", values: { harvestHour: 6 }, now: () => at("05:30") });
    await f.run();
    expect(f.extracts).toEqual([]);
    expect(f.wakes).toEqual([]);
  });

  test("at the harvest hour it runs, once; the next hour of the window owes another", async () => {
    let now = at("06:10");
    const f = fake({ kept: [kept(1)], trigger: "event", values: { harvestHour: 6 }, now: () => now });
    await f.run();
    expect(f.extracts).toHaveLength(1);
    now = at("06:40");
    f.next.kept = [kept(2)];
    await f.run();
    expect(f.extracts).toHaveLength(1);
    now = at("09:05");
    await f.run();
    expect(f.extracts).toHaveLength(2);
  });

  test("the routine's own harvest hour moves the morning run", async () => {
    const early = fake({ kept: [kept(1)], trigger: "event", values: { harvestHour: 3 }, now: () => at("03:30") });
    await early.run();
    expect(early.extracts).toHaveLength(1);
  });

  test("with no hour set, 05:00", async () => {
    const before = fake({ kept: [kept(1)], trigger: "event", now: () => at("04:50") });
    await before.run();
    expect(before.extracts).toEqual([]);
    const after = fake({ kept: [kept(1)], trigger: "event", now: () => at("05:01") });
    await after.run();
    expect(after.extracts).toHaveLength(1);
  });

  test("Run now (manual) always runs", async () => {
    const f = fake({ kept: [kept(1)], trigger: "manual", values: { harvestHour: 6 }, now: () => at("05:30") });
    await f.run();
    expect(f.extracts).toHaveLength(1);
  });

  test("a run that finished stamps the moment it asked", async () => {
    const f = fake({ kept: [kept(1)], trigger: "event", values: { harvestHour: 6 }, now: () => at("06:10") });
    await f.run();
    const v = (db.query("SELECT value FROM app_meta WHERE key = ?").get(`last_harvest:${ACCOUNT}`) as { value: string }).value;
    expect(Number(v)).toBe(at("06:10"));
  });

  test("the first read (lifecycle initialize) is never gated", async () => {
    recordHarvestRun(ACCOUNT, Date.now());
    const gated = fake({ kept: [kept(1)], trigger: "event" });
    await gated.run();
    expect(gated.extracts).toEqual([]);
    const f = fake({ kept: [kept(1)] });
    const outcome = await runFirstRead(f.ctx, ACCOUNT, "me@acme.com", {
      gather: async () => ({ kept: [kept(1)], skipped: 0, cursor: "1", deferred: 0 } as GatherResult),
      handOver: () => {},
    });
    expect(outcome).toBe("read");
    expect(f.extracts).toHaveLength(1);
  });
});

describe("memory-extraction: the day is closed only by a run that worked the whole mailbox", () => {
  const IST = "Asia/Kolkata";
  const at = (hhmm: string) => Date.parse(`2026-11-24T${hhmm}:00+05:30`);
  const stamp = () => (db.query("SELECT value FROM app_meta WHERE key = ?").get(`last_harvest:${ACCOUNT}`) as { value: string } | null)?.value ?? null;
  beforeEach(() => { noteTickCadence({ tz: IST, window: { days: [0, 1, 2, 3, 4, 5, 6], start: 9, end: 19 }, everyHours: 1, morningHour: 5 }); });
  const event = (over: Parameters<typeof fake>[0] = {}) => fake({ kept: [kept(1)], trigger: "event", now: () => at("06:10"), ...over });

  test("a full read stamps; mail left for good (deferred, not stopped, not over the cap) still counts as worked", async () => {
    const f = event({ gather: { deferred: 3 } });
    await f.run();
    expect(Number(stamp())).toBe(at("06:10"));
  });

  test("a mailbox not read through (a sign-in wall, a paused account) leaves the day owed", async () => {
    let now = at("06:10");
    const f = event({ gather: { stopped: "quarantined", note: "mailbox not read (quarantined)", kept: [], deferred: 2 }, now: () => now });
    await f.run();
    expect(stamp()).toBeNull();
    // The next run in the same hour is still owed: it reads the mailbox again.
    now = at("06:40");
    await f.run();
    expect(logs.filter((l) => l.includes("day left owed: mailbox not read (quarantined)"))).toHaveLength(2);
    expect(stamp()).toBeNull();
  });

  test("threads left over the run's cap leave the day owed", async () => {
    const f = event({ gather: { overCap: 4, deferred: 4 } });
    await f.run();
    expect(stamp()).toBeNull();
    expect(f.extracts).toHaveLength(1);
  });

  test("a chunk Flock deferred on its write limit leaves the day owed", async () => {
    const f = event({ extract: () => ({ ok: true, data: { ok: true, processedItems: 0, failedItems: 0, deferredItems: 1 } }) });
    await f.run();
    expect(stamp()).toBeNull();
  });

  test("a busy mailbox never stamps", async () => {
    const f = event({ gather: { busy: true, note: "mailbox busy", kept: [] } });
    await f.run();
    expect(stamp()).toBeNull();
  });

  test("an owed day is read again on the next new mail in the same hour", async () => {
    let now = at("06:10");
    const f = event({ now: () => now, extract: () => ({ ok: true, data: { ok: true, processedItems: 0, failedItems: 0, deferredItems: 1 } }) });
    await f.run();
    now = at("06:40");
    await f.run();
    expect(f.extracts).toHaveLength(2);
  });
});

describe("memory-extraction: the first read leaves the morning run owed (R27)", () => {
  const IST = "Asia/Kolkata";
  const at = (hhmm: string) => Date.parse(`2026-11-24T${hhmm}:00+05:30`);
  beforeEach(() => { noteTickCadence({ tz: IST, window: { days: [0, 1, 2, 3, 4, 5, 6], start: 9, end: 19 }, everyHours: 1, morningHour: 5 }); });

  test("the first read stamps nothing", async () => {
    const f = fake({ kept: [kept(1)] });
    expect(await runFirstRead(f.ctx, ACCOUNT, "me@acme.com", {
      gather: async () => ({ kept: [kept(1)], skipped: 0, cursor: "1", deferred: 0 } as GatherResult), handOver: () => {},
    })).toBe("read");
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`last_harvest:${ACCOUNT}`)).toBeNull();
  });

  test("first read at 05:30, then a new-mail run still reads for the 05:00 boundary", async () => {
    const first = fake({ kept: [kept(1)] });
    await runFirstRead(first.ctx, ACCOUNT, "me@acme.com", {
      gather: async () => ({ kept: [kept(1)], skipped: 0, cursor: "1", deferred: 0 } as GatherResult), handOver: () => {},
    });
    const f = fake({ kept: [kept(2)], trigger: "event", now: () => at("05:40") });
    await f.run();
    expect(f.extracts).toHaveLength(1);
  });
});

// The missed IndiGo push (live 2026-11-29): an import that did not reach the calendar must not lose the mail's family items,
// because the mail is handed over and never read again. Expectations from the brief: the facts are kept in app_meta, like
// the draft offers, and sent again on the next run; their to-dos go on Home at once, as before, so nothing is minted twice.
describe("memory-extraction: family facts a failed import kept", () => {
  const today = new Date().toLocaleDateString("en-CA");
  const inDays = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const FLIGHT_DAY = inDays(5);
  const flight = (threadKey: string, day = FLIGHT_DAY, withTask = true): FamilyBlockWire => ({
    blockId: threadKey,
    facts: [{ content: `IndiGo flight 6E 6404 Bengaluru to Hyderabad on ${day} at 13:35, PNR CY7L7M, for the family.`, kind: "event", salience: 0.9,
      dateRole: "occasion", audience: "family", category: "event", domain: "family", relationships: [], scope: "wiki", validFrom: null, validUntil: null,
      entities: [{ name: "Flight to Hyderabad", type: "event" }], when: { date: day, time: "13:35" } }],
    factIds: [`${threadKey}-f0`], prevRef: null,
    heldTasks: withTask ? [{ title: "Web check-in for the Hyderabad flight", detail: null, due: day, audience: "family" }] : [],
    ctx: { threadKey, messageId: null, mailDate: new Date().toISOString(), sender: "noreply@goindigo.in" },
  });
  const heldRow = () => db.query("SELECT value FROM app_meta WHERE key = ?").get(`family-held:${ACCOUNT}`) as { value: string } | null;

  test("a failed import keeps the facts; the next run sends them again, once, and clears them", async () => {
    let down = true;
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: (p) => (down ? { nope: true } : { results: p.items.map((i) => ({ ref: i.ref, id: "e", result: "added" })) }) },
      extract: () => ({ ok: true, data: { family: { blocks: [flight("t-1")] } } }),
    });
    await f.run();
    expect(f.imports).toHaveLength(1);
    // The to-do went on Home as before; the mail was handed over.
    expect(f.published.map((t) => t.title)).toEqual(["Web check-in for the Hyderabad flight"]);
    expect(f.handed.flat()).toEqual(["m-1"]);
    const held = readHeldFamily(ACCOUNT)!;
    expect(held.blocks).toHaveLength(1);
    expect(held.blocks[0]!.tasks).toEqual([]);
    expect(held.blocks[0]!.facts[0]!.content).toContain("CY7L7M");

    // The next run reads no new mail: the kept facts go alone.
    down = false;
    f.next.kept = [];
    await f.run();
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]!.items).toHaveLength(1);
    expect(f.imports[1]!.items[0]).toMatchObject({ ref: `gmail-thread:t-1#${FLIGHT_DAY}`, date: FLIGHT_DAY, factIds: ["t-1-f0"] });
    expect(f.imports[1]!.items[0]!.todos).toBeUndefined();
    expect(f.published).toHaveLength(1);
    expect(heldRow()).toBeNull();

    // Nothing kept: the run after imports nothing.
    await f.run();
    expect(f.imports).toHaveLength(2);
  });

  test("kept facts ride in the next run's own import, with that run's items", async () => {
    let down = true;
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: (p) => (down ? { nope: true } : { results: p.items.map((i) => ({ ref: i.ref, id: "e", result: "added" })) }) },
      extract: (items) => ({ ok: true, data: { family: { blocks: [flight(items[0].id, items[0].id === "t-1" ? FLIGHT_DAY : inDays(9), false)] } } }),
    });
    await f.run();
    down = false;
    f.next.kept = [kept(2, { mailboxKind: "personal" })];
    await f.run();
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]!.items.map((i) => i.ref).sort()).toEqual([`gmail-thread:t-1#${FLIGHT_DAY}`, `gmail-thread:t-2#${inDays(9)}`]);
    expect(heldRow()).toBeNull();
  });

  test("with no Family Calendar yet the kept facts wait, then go once it is there", async () => {
    let targets: string[] = ["family-calendar"];
    let down = true;
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { targets: () => targets, importAnswer: (p) => (down ? { nope: true } : { results: p.items.map((i) => ({ ref: i.ref, id: "e", result: "added" })) }) },
      extract: () => ({ ok: true, data: { family: { blocks: [flight("t-1")] } } }),
    });
    await f.run();
    targets = [];
    down = false;
    f.next.kept = [];
    await f.run();
    expect(f.imports).toHaveLength(1);
    expect(readHeldFamily(ACCOUNT)).not.toBeNull();
    targets = ["family-calendar"];
    await f.run();
    expect(f.imports).toHaveLength(2);
    expect(readHeldFamily(ACCOUNT)).toBeNull();
  });

  test("a run with no read owed (the hour's run already done) still sends the kept facts", async () => {
    let down = true;
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: (p) => (down ? { nope: true } : { results: p.items.map((i) => ({ ref: i.ref, id: "e", result: "added" })) }) },
      extract: () => ({ ok: true, data: { family: { blocks: [flight("t-1")] } } }),
    });
    await f.run();
    recordHarvestRun(ACCOUNT, Date.now());
    down = false;
    f.ctx.trigger = "event";
    await f.run();
    // No mail read (gated), but the import went.
    expect(f.extracts).toHaveLength(1);
    expect(f.imports).toHaveLength(2);
    expect(readHeldFamily(ACCOUNT)).toBeNull();
  });

  test("kept facts are dropped after FAMILY_HELD_MAX_MS", async () => {
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: () => ({ nope: true }) },
      extract: () => ({ ok: true, data: { family: { blocks: [flight("t-1")] } } }),
    });
    await f.run();
    const held = readHeldFamily(ACCOUNT)!;
    db.run("UPDATE app_meta SET value = ? WHERE key = ?", [JSON.stringify({ ...held, since: Date.now() - FAMILY_HELD_MAX_MS }), `family-held:${ACCOUNT}`]);
    f.next.kept = [];
    await f.run();
    expect(f.imports).toHaveLength(1);
    expect(heldRow()).toBeNull();
    expect(logs.some((l) => l.includes("family_push_held_dropped"))).toBe(true);
  });

  test("a refused item is the calendar's answer: nothing is kept", async () => {
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })],
      family: { importAnswer: (p) => ({ results: p.items.map((i) => ({ ref: i.ref, id: "x", result: "refused", reason: "bad date" })) }) },
      extract: () => ({ ok: true, data: { family: { blocks: [flight("t-1")] } } }),
    });
    await f.run();
    expect(heldRow()).toBeNull();
  });
});

describe("memory-extraction: the booking lookback is marked done once it ran", () => {
  const read = (over: Partial<GatherResult>) => async () => ({ kept: [kept(1)], skipped: 0, cursor: "1", deferred: 0, ...over } as GatherResult);

  test("a first read whose lookback searched marks it done", async () => {
    const f = fake();
    expect(await runFirstRead(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "searched" }), handOver: () => {} })).toBe("read");
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);
    expect(bookingLookbackKey(ACCOUNT)).toBe(`booking-lookback:${ACCOUNT}`);
  });

  test("a failed search leaves it owed; a busy mailbox is not a try", async () => {
    const f = fake();
    await runFirstRead(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "failed" }), handOver: () => {} });
    expect(bookingLookbackDone(ACCOUNT)).toBe(false);
    expect(bookingLookbackState(ACCOUNT)!.tries).toBe(1);
    await runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ busy: true, kept: [] }), handOver: () => {} });
    expect(bookingLookbackState(ACCOUNT)!.tries).toBe(1);
  });

  // Review I2: the mark is the lookback's own outcome. Unrelated mail that fails, or a lookback mail left pending, does not
  // hold it open (its threads stay the lookback's until read: gather.ts pendingLookbackThreads).
  test("the search answered: done, whatever else the run met", async () => {
    const failing = fake({ extract: () => ({ ok: false, reason: "timed out" }) });
    expect(await runBookingLookback(failing.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "searched" }), handOver: () => {} })).toBe("failed");
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);
  });

  test("search errors back off (15 min, 1 h, 6 h, 24 h) and give up after 5, with a log line; the state is the db's", async () => {
    expect(LOOKBACK_BACKOFF_MS).toEqual([15 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000]);
    expect(LOOKBACK_MAX_TRIES).toBe(5);
    let t = Date.UTC(2026, 10, 29, 9, 0);
    const f = fake();
    const attempt = () => runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "failed" }), handOver: () => {}, now: () => t });
    for (const [i, wait] of LOOKBACK_BACKOFF_MS.entries()) {
      await attempt();
      expect(bookingLookbackState(ACCOUNT)).toEqual({ tries: i + 1, nextAt: t + wait });
      expect(bookingLookbackOwed(ACCOUNT, t + wait - 1)).toBe(false);
      expect(bookingLookbackOwed(ACCOUNT, t + wait)).toBe(true);
      t += wait;
    }
    await attempt();
    expect(bookingLookbackState(ACCOUNT)).toMatchObject({ givenUp: true, tries: 5 });
    expect(logs.some((l) => l.includes("booking lookback given up after 5 tries"))).toBe(true);
    expect(bookingLookbackOwed(ACCOUNT, t + 1e9)).toBe(false);
  });

  // Review N1: a stop is not a search error. A sign-in wall the person clears the next morning must not lose the lookback.
  test("a sign-in wall for a day, a paused account, the guard: no try; the lookback stays owed and runs once the mailbox is back", async () => {
    let t = Date.UTC(2026, 10, 29, 22, 0);
    const f = fake();
    const stopped = (stop: string) => read({ stopped: stop, note: `mailbox not read (${stop})`, kept: [], lookback: "stopped" });
    // The wait grows (15 min, 1 h, then 6 h each time), with no cap and no try counted.
    expect(LOOKBACK_WAIT_MS).toEqual([15 * 60_000, 60 * 60_000, 6 * 60 * 60_000]);
    const waits: number[] = [];
    const end = t + 24 * 60 * 60_000;
    for (let run = 0; t < end; run++) {
      const stop = run % 3 === 0 ? "session_not_ready" : run % 3 === 1 ? "quarantined" : "too_soon";
      await runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: stopped(stop), handOver: () => {}, now: () => t });
      const st = bookingLookbackState(ACCOUNT)!;
      expect(st.tries).toBe(0);
      expect(bookingLookbackOwed(ACCOUNT, st.nextAt! - 1)).toBe(false);
      expect(bookingLookbackOwed(ACCOUNT, st.nextAt!)).toBe(true);
      waits.push(st.nextAt! - t);
      t = st.nextAt!;
    }
    expect(waits.slice(0, 5)).toEqual([15 * 60_000, 60 * 60_000, 6 * 60 * 60_000, 6 * 60 * 60_000, 6 * 60 * 60_000]);
    // A run that threw before searching is no try either.
    await runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: async () => { throw new Error("could not list the inbox"); }, handOver: () => {}, now: () => t });
    expect(bookingLookbackState(ACCOUNT)).toMatchObject({ tries: 0 });
    expect(bookingLookbackDone(ACCOUNT)).toBe(false);
    t += 15 * 60_000;
    await runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "searched" }), handOver: () => {}, now: () => t });
    expect(bookingLookbackState(ACCOUNT)).toEqual({ done: t, tries: 0 });
  });

  test("the catch-up lookback reads like the first read (no wake, no day stamp) and marks it done", async () => {
    const f = fake({ kept: [kept(1, { draftEligible: true })] });
    expect(await runBookingLookback(f.ctx, ACCOUNT, "me@acme.com", { gather: read({ lookback: "searched", kept: [kept(1, { draftEligible: true })] }), handOver: () => {} })).toBe("read");
    expect(f.extracts).toHaveLength(1);
    expect(f.wakes).toEqual([]);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`last_harvest:${ACCOUNT}`)).toBeNull();
    expect(bookingLookbackDone(ACCOUNT)).toBe(true);
  });
});

// Owner, 2026-11-29: a booking pushed in one run is cancelled by a mail read in a later run (the ledger of pushed bookings).
describe("memory-extraction: a later run's cancellation takes an earlier run's booking off", () => {
  const today = new Date().toLocaleDateString("en-CA");
  const inDays = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const TRIP = inDays(26);
  const base = { category: "event", domain: "travel", relationships: [], scope: "wiki", validFrom: null, validUntil: null, entities: [], audience: "family" } as const;
  const booking = (key: string): FamilyBlockWire => ({ blockId: key, facts: [{ ...base, content: `Asha has a confirmed train booking (PNR 1234567890, train 06555) from City A to City B on ${TRIP}, departing 22:00.`, kind: "event", salience: 0.95, dateRole: "travel", when: { date: TRIP, time: "22:00" } } as any],
    factIds: [`${key}-f0`], prevRef: null, heldTasks: [], ctx: { threadKey: key, messageId: null, mailDate: "2026-11-20T10:00:00Z", sender: "rail@example.com" } });
  const cancellation = (key: string): FamilyBlockWire => ({ blockId: key, facts: [{ ...base, content: "Asha's train ticket against PNR Number 1234567890 was cancelled on 2026-11-26.", kind: "event", salience: 0.6, dateRole: "milestone", when: { date: today } } as any],
    factIds: [`${key}-f0`], prevRef: null, heldTasks: [], ctx: { threadKey: key, messageId: null, mailDate: "2026-11-26T10:00:00Z", sender: "rail@example.com" } });

  test("a cancellation read before its booking is kept, and cancels the booking when a later run pushes it", async () => {
    const f = fake({
      kept: [kept(2, { mailboxKind: "personal" })], family: {},
      extract: (items) => ({ ok: true, data: { family: { blocks: [items[0].id === "t-1" ? booking("t-1") : cancellation("t-2")] } } }),
    });
    await f.run();
    expect(f.imports).toEqual([]);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`family-cancels-pending:${ACCOUNT}`)).not.toBeNull();
    f.next.kept = [kept(1, { mailboxKind: "personal" })];
    await f.run();
    expect(f.imports[0]!.items.map((i: any) => [i.ref, !!i.cancelled])).toEqual([[`gmail-thread:t-1#${TRIP}`, false], [`gmail-thread:t-1#${TRIP}`, true]]);
    expect(db.query("SELECT 1 FROM app_meta WHERE key = ?").get(`family-cancels-pending:${ACCOUNT}`)).toBeNull();
  });

  test("the booking is remembered when the calendar takes it; the cancellation, a run later, cancels it under its ref", async () => {
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })], family: {},
      extract: (items) => ({ ok: true, data: { family: { blocks: [items[0].id === "t-1" ? booking("t-1") : cancellation("t-2")] } } }),
    });
    await f.run();
    expect(f.imports[0]!.items.map((i: any) => [i.ref, !!i.cancelled])).toEqual([[`gmail-thread:t-1#${TRIP}`, false]]);
    f.next.kept = [kept(2, { mailboxKind: "personal" })];
    await f.run();
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]!.items).toEqual([expect.objectContaining({ ref: `gmail-thread:t-1#${TRIP}`, date: TRIP, cancelled: true })]);
  });
});

// Live 35871 round 4: the mail says the booking was cancelled; the model's fact did not. The mail's own words cancel it.
describe("memory-extraction: a cancellation the mail states, read in code", () => {
  const today = new Date().toLocaleDateString("en-CA");
  const inDays = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const TRIP = inDays(26);
  test("a booking pushed again with fewer ids keeps the ids it was recorded with", async () => {
    const block = (key: string, content: string): FamilyBlockWire => ({ blockId: key, facts: [{ content, kind: "event", salience: 0.95, dateRole: "travel", audience: "family", category: "event",
      domain: "travel", relationships: [], scope: "wiki", validFrom: null, validUntil: null, entities: [], when: { date: TRIP, time: "22:00" } } as any],
      factIds: [`${key}-f0`], prevRef: null, heldTasks: [], ctx: { threadKey: key, messageId: null, mailDate: "2026-11-20T10:00:00Z", sender: "rail@example.com" } });
    let round = 0;
    const f = fake({ kept: [kept(1, { mailboxKind: "personal" })], family: {},
      extract: () => ({ ok: true, data: { family: { blocks: [block("t-1", round++ === 0
        ? `Asha has a confirmed train booking (PNR 2222222222, train 06555) from City A to City B on ${TRIP}, departing 22:00.`
        : `Asha's train from City A to City B on ${TRIP} departs at 22:00 from platform 4.`)] } } }) });
    await f.run();
    await f.run();
    const rows = Object.values(JSON.parse((db.query("SELECT value FROM app_meta WHERE key = ?").get(`family-pushed:${ACCOUNT}`) as { value: string }).value)) as any[];
    expect(rows.find((r) => r.ref === `gmail-thread:t-1#${TRIP}`).match).toContain("2222222222");
  });

  test("an IRCTC cancellation mail cancels the pushed booking even when extraction gave no family fact for it", async () => {
    const bookingBlock: FamilyBlockWire = { blockId: "t-1", facts: [{ content: `Asha has a confirmed train booking (PNR 2222222222, train 06555) from City A to City B on ${TRIP}, departing 22:00.`,
      kind: "event", salience: 0.95, dateRole: "travel", audience: "family", category: "event", domain: "travel", relationships: [], scope: "wiki", validFrom: null, validUntil: null, entities: [], when: { date: TRIP, time: "22:00" } } as any],
      factIds: ["t-1-f0"], prevRef: null, heldTasks: [], ctx: { threadKey: "t-1", messageId: null, mailDate: "2026-11-20T10:00:00Z", sender: "rail@example.com" } };
    const cancelMail = kept(2, { mailboxKind: "personal", date: "2026-11-26T15:49:00.000Z",
      body: "From: ticketadmin@irctc.co.in\nDear Customer,\nWe wish to inform you that your ticket against PNR Number: 2222222222 has been cancelled successfully as per your request. Please collect Rs. 3841.08 from agent" });
    const f = fake({
      kept: [kept(1, { mailboxKind: "personal" })], family: {},
      extract: (items) => ({ ok: true, data: items[0].id === "t-1" ? { family: { blocks: [bookingBlock] } } : { family: { blocks: [] } } }),
    });
    await f.run();
    f.next.kept = [cancelMail];
    await f.run();
    expect(f.imports).toHaveLength(2);
    expect(f.imports[1]!.items).toEqual([expect.objectContaining({ ref: `gmail-thread:t-1#${TRIP}`, cancelled: true })]);
  });
});

describe("memory-extraction: newMessagesOf", () => {
  test("drops the messages an earlier read carried", () => {
    const body = [`${EARLIER_MESSAGE_MARK}\nFrom: a\nold: your ticket against PNR 2222222222 has been cancelled.`, "From: b\nnew words"].join(THREAD_BODY_SEPARATOR);
    expect(newMessagesOf(body)).toBe("From: b\nnew words");
  });
});
