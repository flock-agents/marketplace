// Who a draft's reply reaches, on its card (Ruling P3-R5). Expectations written from the ruling and Flock's mail-rule scope
// (asks/scope.ts mailSendScope: the card's To/Cc and its replyAllRecipients must agree, else no rule sends), before the
// code:
//   - from Gmail's live read of the thread (reply_context): the newest message's sender plus its To and Cc, minus the
//     mailbox; the card's `to` is the sender as shown, `cc` the others, `replyAllRecipients` the set;
//   - no set (fail closed) when the read cannot say who Reply all reaches: a Reply-To naming anyone else, a read without
//     verified header rows, the person's own newest message, a stored (not live) read, no mailbox address;
//   - no set when the draft is written long after the read, or with no read at all, or when Gmail did not open Reply all
//     for a reply that reaches more than one person;
//   - every publish of the draft's card (an update re-publishes it) carries the same set;
//   - no set unless Gmail reports whom the reply it composed really goes to, and they are exactly the set (the person's own
//     addresses aside), answering the read's newest message. So a standing rule never sends a draft to anyone else.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createOpsRouter } from "@flock/app-sdk";
import { extractEmailAddress } from "../lib/email-address";
import { openStore, _setStoreForTesting } from "../store";
import { appendEvents, normalizeInboxRow, setEventBody, GMAIL_SOURCE } from "../journal";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import { _setOpsLogForTesting } from "../ops";
import { _setLogForTesting } from "../drafts/card";
import { allOps } from "../registry";
import { replyAddressingOf, followUpAddressingOf, confirmedByWrite, newestMessageKey, _resetAddressingForTesting, ADDRESSING_FRESH_MS } from "../drafts/addressing";
import { getFollowUp, putFollowUp } from "../routines/follow-up-store";
import { ownAddressSet } from "../lib/own-message";

const ME = "me@acme.com";
const OWN = ownAddressSet([ME]);
const A1 = "acct-1";
const T1 = "thread-1";
const TOKEN = "app-token";

let db: Database;
let gmailThread: any;
let gmailFails: boolean;
let replyMode: string | undefined;
let published: any[];
let now: number;
let threadReads: number;
/** What createReplyDraft read from its own open compose (gmail 1.6.8+): `reply` and `newestMessage`. Undefined: an older skill. */
let writeFacts: Record<string, unknown> | undefined;

function platform(): any {
  return {
    appId: "email-desk", pairedAgent: { id: "ia-1", name: "Inbox Assistant" }, dataDir: "test", configured: true,
    connectors: {
      accounts: async () => ({ ok: true, data: { accounts: [{ accountId: A1, email: ME, label: null }, { accountId: "acct-2", email: "me@home.com", label: null }] } }),
      readTurn: async (account: string) => ({ ok: true, data: { turnId: `turn-${account}`, accountId: account, release: async () => {} } }),
      exec: async (req: any) => {
        if (req.functionName === "getThread") { threadReads++; return gmailFails ? { ok: false, reason: "mailbox busy" } : { ok: true, data: gmailThread }; }
        if (req.functionName === "createReplyDraft") {
          return { ok: true, data: { draftId: "gm-1", draftMessageId: "m-1", bodyAsSaved: String(req.params.body), ...(replyMode ? { replyMode } : {}), ...(writeFacts ?? composed()) } };
        }
        if (req.functionName === "getDraft") return { ok: true, data: { draftId: req.params.draftId, body: "Hi all, Tuesday works.", threadId: T1 } };
        if (req.functionName === "updateDraft") return { ok: true, data: { ok: true, draftId: req.params.draftId, bodyAsSaved: String(req.params.body) } };
        return { ok: false, reason: `unexpected ${req.functionName}` };
      },
    },
    memory: { search: async () => ({ ok: true, data: { facts: [] } }) },
    tasks: { publish: async (t: any) => { published.push(t); return { ok: true, data: {} }; }, withdraw: async () => ({ ok: true, data: undefined }) },
  };
}

/** What Gmail reports of the reply it composed on the thread as it stands: Reply all reaches the newest message's sender, To and
 *  Cc without the mailbox itself; plain Reply its sender alone. On the mailbox's own message both reach its To (and Cc). */
function composed() {
  const last = gmailThread.messages.at(-1);
  const others = (list: string[]) => list.map((a) => extractEmailAddress(a)).filter((a) => a !== ME);
  const all = replyMode !== "reply";
  const sender = others([last.from]);
  return {
    reply: { to: sender.length ? [...sender, ...(all ? others(last.to) : [])] : others(last.to), cc: all ? others(last.cc) : [], bcc: [] },
    newestMessage: { id: "m-9", from: last.from, date: last.date },
  };
}

async function call(name: string, payload: Record<string, unknown>, headers: Record<string, string> = {}): Promise<any> {
  const res = await createOpsRouter({ handlers: allOps, token: TOKEN, platform: platform() }).request(`/ops/${name}`, {
    method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...headers }, body: JSON.stringify(payload),
  });
  return res.json();
}

/** The newest message: Asha writes to the person, Sam and the person's other address on Cc. */
const newest = (m: Record<string, unknown> = {}) => ({
  from: "Asha Rao <asha@acme.com>", to: [ME], cc: ["sam@acme.com", "Ravi <ravi@acme.com>"], replyTo: [], replyToKnown: true,
  date: "Mon, 23 Nov 2026, 09:00", body: "Are you free on Tuesday?", ...m,
});
const threadWith = (m: Record<string, unknown> = {}) => ({
  threadId: T1, subject: "Re: Tuesday?",
  messages: [{ from: `Me <${ME}>`, to: ["asha@acme.com"], cc: [], replyTo: [], replyToKnown: true, date: "d", body: "How about next week?" }, newest(m)],
});

beforeEach(() => {
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-addressing-")));
  _setStoreForTesting(db);
  _setLogForTesting(() => {});
  _setOpsLogForTesting(() => {});
  now = Date.UTC(2026, 10, 23, 9, 30);
  _resetAddressingForTesting(() => now);
  published = []; gmailFails = false; replyMode = "reply-all"; threadReads = 0; writeFacts = undefined;
  gmailThread = threadWith();
  const r = normalizeInboxRow({ id: T1, from: "Asha Rao <asha@acme.com>", subject: "Tuesday?", snippet: "Are you free on Tuesday?", dateFull: "Mon, Nov 23, 2026, 9:00 AM" }, A1, new Date(Date.UTC(2026, 10, 23, 9, 0)));
  appendEvents(db, A1, [r]);
  setEventBody(db, { sourceId: GMAIL_SOURCE, accountId: A1, eventId: r.eventId }, [`From: Me <${ME}>\nHow about next week?`, "From: Asha Rao <asha@acme.com>\nAre you free on Tuesday?"].join(THREAD_BODY_SEPARATOR));
});
afterEach(() => {
  _setStoreForTesting(null);
  _setLogForTesting(null);
  _setOpsLogForTesting(null);
  _resetAddressingForTesting();
  db.close();
});

const cardContext = () => published[published.length - 1]?.context ?? null;
const STAMP = ["asha@acme.com", "sam@acme.com", "ravi@acme.com"];

describe("the person's other mailbox is the person", () => {
  const BOTH = ownAddressSet([ME, "me@home.com"]);
  test("a message from it is not someone to answer, and it is never among who the reply reaches", () => {
    expect(replyAddressingOf(threadWith({ from: "Me <me@home.com>" }), BOTH)).toBeNull();
    expect(replyAddressingOf(threadWith({ to: [ME, "me@home.com"] }), BOTH)?.recipients).toEqual(STAMP);
  });
  test("the card's set leaves it out", async () => {
    gmailThread = threadWith({ to: [ME, "me@home.com"] });
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    expect(cardContext().replyAllRecipients).toEqual(STAMP);
  });
  test("someone who calls themselves \"me\" stays in the card's set, so a rule without them never sends", async () => {
    appendEvents(db, A1, [normalizeInboxRow({ id: T1, from: "me <sam@acme.com>", subject: "Tuesday?", snippet: "Hi", dateFull: "Mon, Nov 23, 2026, 9:01 AM",
      chips: [{ name: "me", email: "sam@acme.com" }] }, A1, new Date(Date.UTC(2026, 10, 23, 9, 1)))]);
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    expect(cardContext().replyAllRecipients).toEqual(STAMP);
  });
  test("a rule still sends to the others when it is on Cc: Gmail puts it on the reply, and it is the person", async () => {
    gmailThread = threadWith({ cc: ["sam@acme.com", "ravi@acme.com", "me@home.com"] });
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    expect(cardContext().replyAllRecipients).toEqual(STAMP);
  });
  test("it wrote last and Gmail opened a plain Reply, to it alone: the follow-up carries no set, so no rule sends it", async () => {
    gmailThread = { threadId: T1, subject: "Re: Tuesday?", messages: [newest(),
      { ...newest(), from: "Me <me@home.com>", to: ["Asha Rao <asha@acme.com>"], cc: [], date: "Tue, 17 Nov 2026, 10:00", body: "Tuesday at 4 then?" }] };
    replyMode = "reply";
    putFollowUp({ accountId: A1, threadId: T1, ownerMsgKey: "k", status: "drafting", checkedAt: now, offeredAt: now, recipientName: "Asha" });
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi Asha, just checking in on Tuesday." }, { "x-flock-routine-id": "routine-follow-up" });
    expect(cardContext()).toMatchObject({ followUp: true, automated: true });
    expect(cardContext().replyAllRecipients).toBeUndefined();
  });
  test("a follow-up on a message sent from it reaches that message's To and Cc, the person left out", () => {
    const sent = { messages: [newest({ from: "Me <me@home.com>", to: ["me@acme.com", "Asha Rao <asha@acme.com>"], cc: ["sam@acme.com"], replyTo: ["me@home.com"] })] };
    expect(followUpAddressingOf(sent, BOTH)).toEqual({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com", recipients: ["asha@acme.com", "sam@acme.com"] });
  });
});

describe("replyAddressingOf", () => {
  test("the newest message's sender, then its To and Cc, minus the mailbox", () => {
    expect(replyAddressingOf(threadWith(), OWN)).toEqual({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com, ravi@acme.com", recipients: STAMP });
    expect(replyAddressingOf(threadWith({ cc: [] }), ownAddressSet(["ME@acme.com"]))).toEqual({ to: "Asha Rao <asha@acme.com>", cc: "", recipients: ["asha@acme.com"] });
    // A Reply-To that is the sender itself changes nothing.
    expect(replyAddressingOf(threadWith({ replyTo: ["asha@ACME.com"] }), OWN)?.recipients).toEqual(STAMP);
  });

  test("null when the read cannot say who Reply all reaches", () => {
    expect(replyAddressingOf(threadWith({ replyTo: ["lists@acme.com"] }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ replyToKnown: false }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ replyToKnown: undefined, replyTo: undefined }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ from: `Me <${ME}>` }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ cc: undefined }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ from: "Asha" }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith(), ownAddressSet([]))).toBeNull();
    expect(replyAddressingOf({ messages: [] }, OWN)).toBeNull();
  });
});

describe("the draft's card carries who the reply reaches", () => {
  test("reply_context's live read, then create_draft: the card's to, cc and replyAllRecipients; an update keeps them", async () => {
    await call("reply_context", { threadId: T1 });
    const made = await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    expect(made.id).toBeTruthy();
    expect(threadReads).toBe(1);
    expect(cardContext()).toMatchObject({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com, ravi@acme.com", replyAllRecipients: STAMP });
    // An update re-publishes the card with the same people.
    published = [];
    expect(await call("update_draft", { id: made.id, body: "Hi all, Tuesday at 4 works." })).toEqual({ ok: true });
    expect(cardContext()).toMatchObject({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com, ravi@acme.com", replyAllRecipients: STAMP });
  });

  const unstamped = () => {
    const c = cardContext();
    expect(c).not.toBeNull();
    expect(c.replyAllRecipients).toBeUndefined();
    expect(c.to).toBeUndefined();
    expect(c.cc).toBeUndefined();
  };

  test("no read before the draft: no set", async () => {
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("the read is the journal's, not Gmail's (Gmail could not be read): no set", async () => {
    gmailFails = true;
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("a Reply-To naming someone else: no set", async () => {
    gmailThread = threadWith({ replyTo: ["lists@acme.com"] });
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("a later read that cannot say replaces an earlier one that could", async () => {
    await call("reply_context", { threadId: T1 });
    gmailThread = threadWith({ replyToKnown: false });
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("the draft written long after the read: no set", async () => {
    await call("reply_context", { threadId: T1 });
    now += ADDRESSING_FRESH_MS + 1;
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("Gmail opened plain Reply (or did not say) for a reply that reaches three people: no set", async () => {
    replyMode = "reply";
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("one person: plain Reply reaches them", async () => {
    gmailThread = threadWith({ cc: [] });
    replyMode = "reply";
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi Asha, Tuesday works." });
    expect(cardContext()).toMatchObject({ to: "Asha Rao <asha@acme.com>", cc: "", replyAllRecipients: ["asha@acme.com"] });
  });

  const newer = (m: Record<string, unknown>) => ({ ...gmailThread, messages: [...gmailThread.messages, { ...newest(), date: "Mon, 23 Nov 2026, 09:20", ...m }] });

  test("review fix 1: a newer message from someone else between the read and the draft: no set", async () => {
    await call("reply_context", { threadId: T1 });
    gmailThread = newer({ from: "Ben <ben@acme.com>", cc: ["sam@acme.com", "kim@acme.com"], body: "Adding Kim." });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("review fix 1: the same sender writes again, to the same people: no set (another message is newest)", async () => {
    await call("reply_context", { threadId: T1 });
    gmailThread = newer({ body: "Or Wednesday?" });
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });

  test("Gmail does not report whom the reply goes to: no set", async () => {
    await call("reply_context", { threadId: T1 });
    writeFacts = {};
    await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
    unstamped();
  });
});

// R-F5 (Ruling P3-R14/R15): the card says `automated: true` only for a draft made in one of the copy's routine runs, which
// the app knows only from Flock's x-flock-routine-id on the call (Flock sends it only on proof of the run session).
describe("a routine's draft is marked automated; a chat's never", () => {
  const ROUTINE = { "x-flock-routine-id": "routine-memory-extraction" };
  test("create_draft in a routine run: the card carries automated: true, and an update keeps it", async () => {
    const made = await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." }, ROUTINE);
    expect(cardContext().automated).toBe(true);
    expect((db.query("SELECT automated FROM draft_records WHERE id = ?").get(made.id) as any).automated).toBe(1);
    published = [];
    // An update asked for later in chat (no routine) re-publishes the same draft: still the routine's draft.
    expect(await call("update_draft", { id: made.id, body: "Hi all, Tuesday at 4 works." })).toEqual({ ok: true });
    expect(cardContext().automated).toBe(true);
  });

  test("create_draft from a chat (no routine header, or an empty one): no automated flag", async () => {
    await call("create_draft", { threadId: T1, body: "Hi Asha, Tuesday works." });
    expect(cardContext().automated).toBeUndefined();
    db.run("DELETE FROM draft_records");
    await call("create_draft", { threadId: T1, body: "Hi Asha, Tuesday works.", automated: true, routineId: "r" }, { "x-flock-routine-id": "" });
    expect(cardContext().automated).toBeUndefined();
  });
});


// Owner decision 2026-11-23: an "always follow up with X" rule sends the follow-up. The follow-up routine marks the thread
// as awaiting its draft (follow_up_state `drafting`) and wakes the agent in its run; the agent's create_draft there is a
// follow-up: the newest message is the person's own, and Gmail's Reply all on it reaches its To and Cc. The card says
// `followUp: true` (Flock scopes it "follow-up:<people>", the always rule's scope), `automated: true`, and who it reaches.
// The same create_draft from a chat, or on a thread nobody awaits a follow-up on, carries no follow-up set.
describe("a follow-up draft the routine woke the agent for", () => {
  const ROUTINE = { "x-flock-routine-id": "routine-follow-up" };
  /** The person wrote last: to Asha, Sam on Cc. Nobody answered. */
  const followUpThread = () => ({
    threadId: T1, subject: "Re: Tuesday?",
    messages: [
      newest(),
      { from: `Me <${ME}>`, to: ["Asha Rao <asha@acme.com>"], cc: ["sam@acme.com"], replyTo: [], replyToKnown: true, date: "Tue, 17 Nov 2026, 10:00", body: "Tuesday at 4 then?" },
    ],
  });
  const awaiting = () => putFollowUp({ accountId: A1, threadId: T1, ownerMsgKey: "k", status: "drafting", checkedAt: now, offeredAt: now, recipientName: "Asha" });

  test("in the routine's run: followUp, automated, and the To and Cc of the person's message; the row is drafted", async () => {
    gmailThread = followUpThread();
    awaiting();
    await call("reply_context", { threadId: T1 });
    const made = await call("create_draft", { threadId: T1, body: "Hi Asha, just checking in on Tuesday." }, ROUTINE);
    expect(made.id).toBeTruthy();
    expect(cardContext()).toMatchObject({
      followUp: true, automated: true, to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com", replyAllRecipients: ["asha@acme.com", "sam@acme.com"],
    });
    expect(published[published.length - 1].title).toBe("Follow up with Asha");
    expect(getFollowUp(A1, T1)).toMatchObject({ status: "drafted", draftId: made.id });
  });

  test("from a chat: no follow-up set, and the row still awaits the routine's draft", async () => {
    gmailThread = followUpThread();
    awaiting();
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi Asha, just checking in on Tuesday." });
    expect(cardContext().followUp).toBeUndefined();
    expect(cardContext().replyAllRecipients).toBeUndefined();
    expect(getFollowUp(A1, T1)).toMatchObject({ status: "drafting" });
  });

  test("in a routine run on a thread nobody awaits a follow-up on: the person's own newest message gives no set", async () => {
    gmailThread = followUpThread();
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi Asha, just checking in on Tuesday." }, ROUTINE);
    expect(cardContext().followUp).toBeUndefined();
    expect(cardContext().replyAllRecipients).toBeUndefined();
  });

  test("someone answered before the draft was written: not the person's message, no follow-up set", async () => {
    gmailThread = { ...followUpThread(), messages: [...followUpThread().messages, newest({ date: "Wed, 18 Nov 2026, 10:00", body: "Yes, Tuesday at 4." })] };
    awaiting();
    await call("reply_context", { threadId: T1 });
    await call("create_draft", { threadId: T1, body: "Hi Asha, just checking in on Tuesday." }, ROUTINE);
    expect(cardContext().replyAllRecipients).toBeUndefined();
  });

  test("followUpAddressingOf: the person's newest message reaches its To and Cc; anyone else's, or a foreign Reply-To, none", () => {
    expect(followUpAddressingOf(followUpThread(), OWN)).toEqual({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com", recipients: ["asha@acme.com", "sam@acme.com"] });
    expect(followUpAddressingOf(threadWith(), OWN)).toBeNull();
    const t = followUpThread();
    t.messages[1] = { ...t.messages[1]!, replyTo: ["other@acme.com"] } as any;
    expect(followUpAddressingOf(t, OWN)).toBeNull();
    const u = followUpThread();
    u.messages[1] = { ...u.messages[1]!, replyToKnown: false } as any;
    expect(followUpAddressingOf(u, OWN)).toBeNull();
  });
});

// What createReplyDraft reads from the compose it just wrote (`reply`, `newestMessage`) is the only proof of whom a draft goes
// to: any difference from the set, or a half it could not read, and the card carries no set, so no standing rule sends it.
describe("only the write's own facts confirm the set", () => {
  const facts = (over: { reply?: unknown; newestMessage?: unknown } = {}) => ({
    reply: { to: ["asha@acme.com"], cc: ["sam@acme.com", "ravi@acme.com"], bcc: [] },
    newestMessage: { id: "m-9", from: "Asha Rao <asha@acme.com>", date: "Mon, 23 Nov 2026, 09:00" },
    ...over,
  });

  test("matching facts: the card is stamped and the thread is read once (reply_context's read only)", async () => {
    writeFacts = facts();
    await call("reply_context", { threadId: T1 });
    expect(await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." })).toHaveProperty("id");
    expect(threadReads).toBe(1);
    expect(cardContext()).toMatchObject({ to: "Asha Rao <asha@acme.com>", cc: "sam@acme.com, ravi@acme.com", replyAllRecipients: STAMP });
  });

  for (const [why, over] of [
    ["one person more on the compose", { reply: { to: ["asha@acme.com"], cc: ["sam@acme.com", "ravi@acme.com", "kim@acme.com"], bcc: [] } }],
    ["someone else on the compose", { reply: { to: ["kim@acme.com"], cc: ["sam@acme.com", "ravi@acme.com"], bcc: [] } }],
    ["one person fewer on the compose", { reply: { to: ["asha@acme.com"], cc: ["sam@acme.com"], bcc: [] } }],
    ["a Bcc on the compose", { reply: { to: ["asha@acme.com"], cc: ["sam@acme.com", "ravi@acme.com"], bcc: ["x@acme.com"] } }],
    ["another newest message (time)", { newestMessage: { id: "", from: "Asha Rao <asha@acme.com>", date: "Mon, 23 Nov 2026, 09:05" } }],
    ["another newest message (sender)", { newestMessage: { id: "", from: "Sam <sam@acme.com>", date: "Mon, 23 Nov 2026, 09:00" } }],
    ["no recipients read", { reply: undefined }],
    ["no newest message read", { newestMessage: undefined }],
  ] as const) {
    test(`${why}: no set, so no rule sends it`, async () => {
      writeFacts = facts(over as any);
      await call("reply_context", { threadId: T1 });
      await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
      expect(threadReads).toBe(1);
      expect(cardContext().replyAllRecipients).toBeUndefined();
    });
  }

  // The read is the print view, the compose the conversation view: each writes the same minute its own way.
  for (const [read, compose] of [
    ["Mon, Nov 23, 2026, 9:00 AM", "Nov 23, 2026, 9:00 AM"],
    ["Mon, 23 Nov 2026, 09:00", "Nov 23, 2026, 9:00\u202fAM"],
    ["23 Nov 2026 at 14:05", "Mon, Nov 23, 2026, 2:05 PM"],
  ] as const) {
    test(`one minute written as "${read}" and "${compose}" is one message; a minute later is not`, async () => {
      gmailThread = threadWith({ date: read });
      await call("reply_context", { threadId: T1 });
      writeFacts = facts({ newestMessage: { from: "Asha Rao <asha@acme.com>", date: compose } });
      await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
      expect(cardContext().replyAllRecipients).toEqual(STAMP);
      db.run("DELETE FROM draft_records");
      writeFacts = facts({ newestMessage: { from: "Asha Rao <asha@acme.com>", date: compose.replace(/:0(\d)/, (_, m) => `:0${Number(m) + 1}`) } });
      await call("create_draft", { threadId: T1, body: "Hi all, Tuesday works." });
      expect(cardContext().replyAllRecipients).toBeUndefined();
    });
  }

  test("a time Gmail writes in a way we cannot read counts only when both write it the same", () => {
    const candidate = { addressing: replyAddressingOf(threadWith(), OWN)!, newestKey: newestMessageKey(threadWith({ date: "gestern um 9" }))! };
    const at = (date: string) => confirmedByWrite(candidate, facts({ newestMessage: { from: "asha@acme.com", date } }), OWN);
    expect(at("gestern um  9")).toEqual(candidate.addressing);
    expect(at("gestern um 10")).toBeNull();
    expect(at("Mon, 23 Nov 2026, 09:00")).toBeNull();
    expect(at("")).toBeNull();
    expect(newestMessageKey(threadWith({ date: "" }))).toBeNull();
  });

  test("a second message in the same minute: from someone else, or reaching anyone else, no set; the same sender to the same people, the set still holds", () => {
    const candidate = { addressing: replyAddressingOf(threadWith(), OWN)!, newestKey: newestMessageKey(threadWith())! };
    const same = "Nov 23, 2026, 9:00 AM";
    expect(confirmedByWrite(candidate, facts({ newestMessage: { from: "sam@acme.com", date: same } }), OWN)).toBeNull();
    expect(confirmedByWrite(candidate, facts({ newestMessage: { from: "asha@acme.com", date: same }, reply: { to: ["asha@acme.com"], cc: ["sam@acme.com", "ravi@acme.com", "kim@acme.com"], bcc: [] } }), OWN)).toBeNull();
    expect(confirmedByWrite(candidate, facts({ newestMessage: { from: "asha@acme.com", date: same } }), OWN)).toEqual(candidate.addressing);
  });

  test("someone on To or Cc with no address: whom the reply reaches is not known, so no set", () => {
    expect(replyAddressingOf(threadWith({ cc: ["sam@acme.com", "Kim"] }), OWN)).toBeNull();
    expect(replyAddressingOf(threadWith({ to: [ME, "Kim"] }), OWN)).toBeNull();
    const sent = { messages: [newest({ from: ME, to: ["asha@acme.com"], cc: ["Kim"] })] };
    expect(followUpAddressingOf(sent, OWN)).toBeNull();
  });

  test("confirmedByWrite: order and case of addresses do not matter; spacing in the time does not either", () => {
    const candidate = { addressing: replyAddressingOf(threadWith(), OWN)!, newestKey: newestMessageKey(threadWith())! };
    expect(confirmedByWrite(candidate, facts({ reply: { to: ["ASHA@acme.com"], cc: ["ravi@acme.com", "sam@acme.com"], bcc: [] } }), OWN)).toEqual(candidate.addressing);
    expect(confirmedByWrite(candidate, facts({ newestMessage: { from: "asha@acme.com", date: "Mon,\u202f23 Nov 2026,  09:00" } }), OWN)).toEqual(candidate.addressing);
    expect(confirmedByWrite(candidate, null, OWN)).toBeNull();
    expect(confirmedByWrite(candidate, facts({ reply: { to: "asha@acme.com", cc: [], bcc: [] } }), OWN)).toBeNull();
    expect(confirmedByWrite(candidate, facts({ reply: { to: [], cc: ["asha@acme.com", "sam@acme.com", "ravi@acme.com"], bcc: [] } }), OWN)).toBeNull();
  });
});
