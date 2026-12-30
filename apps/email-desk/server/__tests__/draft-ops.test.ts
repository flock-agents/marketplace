// create_draft / update_draft / discard_draft, and the approval card. Expectations from the brief, the Op contract and the
// source (gmail-middleware.ts gates, approval-card.ts, save-draft.ts), written before the code:
//   - create_draft: the thread must be one this copy read (its journal), the body passes the rules, one open draft per
//     thread; then Gmail createReplyDraft, a draft_records row, and ONE card in the contract's exact shape;
//   - the card names the copy's paired agent, whoever it is, never the caller and never an assumed PA;
//   - update_draft: by:"person" only counts with a press token (ruling R5); the person's edit is written to Gmail and
//     locks the draft against the agent; an agent update re-publishes the card (same sourceRef) with the new body;
//   - discard_draft: Gmail discardDraft, the row gone, the card withdrawn; again is still ok.
import { describe, test, expect, beforeEach, afterEach } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openStore, _setStoreForTesting } from "../store";
import { appendEvents, normalizeInboxRow, setEventBody, GMAIL_SOURCE } from "../journal";
import { THREAD_BODY_SEPARATOR } from "../lib/thread-format";
import { ops, withThreadTurn, changeDraft, _setOpsLogForTesting } from "../ops";
import { _setLogForTesting } from "../drafts/card";
import { markDraftRepliedInGmail } from "../drafts/records";
import { handleCardClosed } from "../drafts/send";
import { followUpAwaitingDraft, markFollowUpDrafting } from "../routines/follow-up-store";

const ACCOUNT = "acct-1";
const THREAD = "thread-1";

interface Call { functionName: string; params: Record<string, unknown>; accountHint?: string; pressToken?: string }

interface Fake {
  platform: any;
  calls: Call[];
  published: any[];
  withdrawn: string[];
  /** What Gmail holds per draft id (getDraft answers this). */
  gmail: Map<string, string>;
  /** A draft Gmail holds on the thread, which its Reply reopens (createReplyDraft then writes nothing). */
  leftInGmail: string | null;
  /** False: that draft also has an image, an attachment, formatting or an answer inside the quoted mail. */
  leftOnlyText: boolean;
  failNext: Partial<Record<string, { reason: string; code?: string }>>;
  /** The next getDraft answers, in order, before the map: "blank" is a body of null (its compose did not open in time,
   *  or the draft is gone: getDraft.ts cannot tell which), an object a failed read. */
  getDraftQueue: Array<"blank" | { reason: string; code?: string }>;
}

function fake(pairedAgent: { id: string; name: string } | null = { id: "inbox-assistant-7", name: "Inbox Assistant" }): Fake {
  const f: Fake = { platform: null, calls: [], published: [], withdrawn: [], gmail: new Map(), leftInGmail: null, leftOnlyText: true, failNext: {}, getDraftQueue: [] };
  let n = 0;
  f.platform = {
    appId: "email-desk", pairedAgent, dataDir: "test", configured: true,
    connectors: {
      exec: async (req: any) => {
        f.calls.push({ functionName: req.functionName, params: req.params ?? {}, accountHint: req.accountHint, pressToken: req.pressToken });
        const fail = f.failNext[req.functionName];
        if (fail) { delete f.failNext[req.functionName]; return { ok: false, reason: fail.reason, ...(fail.code ? { code: fail.code } : {}) }; }
        const p = req.params ?? {};
        if (req.functionName === "createReplyDraft") {
          if (f.leftInGmail !== null) return { ok: true, data: { draftId: null, threadId: p.threadId, existingDraftBody: f.leftInGmail, existingDraftOnlyText: f.leftOnlyText, reason: "a draft is there" } };
          const draftId = `gm-${++n}`;
          f.gmail.set(draftId, String(p.body));
          return { ok: true, data: { draftId, draftMessageId: `msg-${n}`, threadId: p.threadId, bodyAsSaved: String(p.body) } };
        }
        if (req.functionName === "updateDraft") {
          f.gmail.set(String(p.draftId), String(p.body));
          return { ok: true, data: { ok: true, draftId: p.draftId, bodyAsSaved: String(p.body) } };
        }
        if (req.functionName === "getDraft") {
          const next = f.getDraftQueue.shift();
          if (next === "blank") return { ok: true, data: { draftId: p.draftId, body: null, threadId: THREAD } };
          if (next) return { ok: false, reason: next.reason, ...(next.code ? { code: next.code } : {}) };
          const body = f.gmail.get(String(p.draftId));
          return { ok: true, data: { draftId: p.draftId, body: body ?? null, threadId: THREAD } };
        }
        if (req.functionName === "discardDraft") {
          f.gmail.delete(String(p.draftId));
          f.leftInGmail = null;
          return { ok: true, data: { draftId: p.draftId, discarded: true } };
        }
        if (req.functionName === "findDraftForThread") {
          return { ok: true, data: { threadId: p.threadId, draftId: f.gmail.has("gm-found") ? "gm-found" : null, draftMessageId: "" } };
        }
        return { ok: false, reason: `unexpected ${req.functionName}` };
      },
    },
    tasks: {
      publish: async (t: any) => { f.published.push(t); return { ok: true, data: {} }; },
      withdraw: async (ref: string) => { f.withdrawn.push(ref); return { ok: true, data: undefined }; },
    },
  };
  return f;
}

let db: Database;
let f: Fake;

const agentCtx = (agentId: string | null = "butler-1") => ({ platform: f.platform, agentId, pressToken: null });
const pressCtx = () => ({ platform: f.platform, agentId: null, pressToken: "press-token-1" });

function seedThread(threadId = THREAD, account = ACCOUNT): void {
  const at = new Date(Date.UTC(2026, 10, 23, 9, 0));
  const row = normalizeInboxRow({ id: threadId, from: "Asha Rao <asha@acme.com>", subject: "Tuesday?", snippet: "Are you free on Tuesday?", dateFull: "Mon, Nov 23, 2026, 9:00 AM" }, account, at);
  appendEvents(db, account, [row]);
  setEventBody(db, { sourceId: GMAIL_SOURCE, accountId: account, eventId: row.eventId },
    ["From: Me <me@acme.com>\nHow about next week?", "From: Asha Rao <asha@acme.com>\nAre you free on Tuesday?"].join(THREAD_BODY_SEPARATOR));
}

const create = (payload: Record<string, unknown>, ctx = agentCtx()) => ops.create_draft(payload, ctx as any) as Promise<any>;
const update = (payload: Record<string, unknown>, ctx: any = agentCtx()) => ops.update_draft(payload, ctx) as Promise<any>;
const discard = (payload: Record<string, unknown>, ctx: any = agentCtx()) => ops.discard_draft(payload, ctx) as Promise<any>;
const row = (id: string) => db.query("SELECT * FROM draft_records WHERE id = ?").get(id) as any;

beforeEach(() => {
  db = openStore(mkdtempSync(join(tmpdir(), "email-desk-drafts-")));
  _setStoreForTesting(db);
  _setLogForTesting(() => {});
  _setOpsLogForTesting(() => {});
  f = fake();
  seedThread();
});
afterEach(() => {
  _setStoreForTesting(null);
  _setLogForTesting(null);
  _setOpsLogForTesting(null);
  db.close();
});

describe("create_draft", () => {
  test("writes the Gmail reply draft and records it", async () => {
    const out = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works.", why: "Asha asked if you are free." });
    expect(out).toEqual({ id: expect.any(String), savedInGmail: true, body: "Hi Asha, Tuesday works." });
    const gm = f.calls.filter((c) => c.functionName === "createReplyDraft");
    expect(gm).toHaveLength(1);
    expect(gm[0].params).toMatchObject({ threadId: THREAD, to: "asha@acme.com", body: "Hi Asha, Tuesday works." });
    expect(gm[0].accountHint).toBe(ACCOUNT);
    expect(gm[0].pressToken).toBeUndefined();
    const r = row(out.id);
    expect(r).toMatchObject({ account_id: ACCOUNT, thread_id: THREAD, draft_id: "gm-1", body_written: "Hi Asha, Tuesday works.", person_edited: 0, sent_at: null });
  });

  test("second draft on a thread is refused naming the first id", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const second = await create({ threadId: THREAD, body: "Hi Asha, Wednesday instead." });
    expect(second.code).toBe("DRAFT_EXISTS");
    expect(second.error).toContain(first.id);
    expect(f.calls.filter((c) => c.functionName === "createReplyDraft")).toHaveLength(1);
  });

  test("an open draft gone from Gmail (sent or deleted there) does not block a new one: its row is cleared", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.gmail.delete("gm-1");
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.id).toBeTruthy();
    expect(again.id).not.toBe(first.id);
    expect(row(first.id)).toBeNull();
    expect(f.withdrawn).toEqual([`draft:${first.id}`]);
    expect(f.calls.filter((c) => c.functionName === "createReplyDraft")).toHaveLength(2);
  });

  test("Gmail answering DRAFT_NOT_FOUND for the open draft also clears it", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.failNext.getDraft = { reason: "Draft not found", code: "DRAFT_NOT_FOUND" };
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.id).toBeTruthy();
    expect(row(first.id)).toBeNull();
  });

  // Ruling R31: a slow or failed read of the open draft is GMAIL_FAILED and never "gone"; only an explicit not-found, or
  // two blank reads in a row of a draft the person never edited that Gmail's list does not have either, is gone. A person-edited draft is never replaced.
  const untouched = (first: { id: string }, before: { published: number }) => {
    expect(row(first.id)).toMatchObject({ draft_id: "gm-1", body_written: "Hi Asha, Tuesday works.", sent_at: null });
    expect(f.withdrawn).toHaveLength(0);
    expect(f.published).toHaveLength(before.published);
    expect(f.gmail.get("gm-1")).toBe("Hi Asha, Tuesday works.");
    expect(f.calls.filter((c) => c.functionName === "createReplyDraft")).toHaveLength(1);
    expect(f.calls.some((c) => c.functionName === "discardDraft" || c.functionName === "updateDraft")).toBe(false);
  };

  test("a read timeout on the open draft: GMAIL_FAILED, the draft, row and card untouched", async () => {
    for (const failure of [{ reason: "timeout" }, { reason: "browser busy" }, { reason: "The gmail operation took too long", code: "skill_timeout" }]) {
      db.run("DELETE FROM draft_records"); f.calls.length = 0; f.published.length = 0; f.withdrawn.length = 0; f.gmail.clear();
      const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
      f.gmail.set("gm-1", "Hi Asha, Tuesday works.");
      db.run("UPDATE draft_records SET draft_id = 'gm-1' WHERE id = ?", [first.id]);
      const before = { published: f.published.length };
      f.getDraftQueue.push(failure);
      const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
      expect(again.code).toBe("GMAIL_FAILED");
      expect(again.error).not.toMatch(/[–—]/);
      untouched(first, before);
    }
  });

  test("one blank read (a compose that did not open) is not gone: DRAFT_EXISTS, nothing cleared", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const before = { published: f.published.length };
    f.getDraftQueue.push("blank");
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.code).toBe("DRAFT_EXISTS");
    expect(f.calls.filter((c) => c.functionName === "getDraft")).toHaveLength(2);
    untouched(first, before);
  });

  test("a blank read, then a failed one: GMAIL_FAILED, nothing cleared", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const before = { published: f.published.length };
    f.getDraftQueue.push("blank", { reason: "timeout" });
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.code).toBe("GMAIL_FAILED");
    untouched(first, before);
  });

  test("two blank reads while Gmail's list still has the draft: GMAIL_FAILED, nothing cleared", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const before = { published: f.published.length };
    f.gmail.set("gm-found", "Hi Asha, Tuesday works.");
    f.getDraftQueue.push("blank", "blank");
    expect((await create({ threadId: THREAD, body: "Hi Asha, see you then." })).code).toBe("GMAIL_FAILED");
    untouched(first, before);
  });

  test("not found (two blank reads, not on Gmail's list): the open draft is replaced by one new Gmail draft", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.gmail.delete("gm-1");
    f.calls.length = 0;
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.id).toBeTruthy();
    expect(f.calls.map((c) => c.functionName)).toEqual(["getDraft", "getDraft", "findDraftForThread", "createReplyDraft"]);
    expect(row(first.id)).toBeNull();
    expect(f.withdrawn).toEqual([`draft:${first.id}`]);
  });

  test("a person-edited open draft is never replaced, even when Gmail no longer holds it", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    expect(await update({ id: first.id, body: "Hi Asha, Tuesday works. Bring the deck.", by: "person" }, pressCtx())).toEqual({ ok: true });
    f.gmail.delete("gm-1");
    const published = f.published.length;
    f.calls.length = 0;
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.code).toBe("DRAFT_EXISTS");
    expect(again.error).toContain(first.id);
    expect(f.calls).toHaveLength(0);
    expect(row(first.id)).toMatchObject({ person_edited: 1, body_written: "Hi Asha, Tuesday works. Bring the deck.", sent_at: null });
    expect(f.withdrawn).toHaveLength(0);
    expect(f.published).toHaveLength(published);
  });

  test("two drafts for one thread at once: one is written, the other names it", async () => {
    const [a, b] = await Promise.all([
      create({ threadId: THREAD, body: "Hi Asha, Tuesday works." }),
      create({ threadId: THREAD, body: "Hi Asha, Wednesday instead." }),
    ]);
    expect(f.calls.filter((c) => c.functionName === "createReplyDraft")).toHaveLength(1);
    expect(a.id).toBeTruthy();
    expect(b.code).toBe("DRAFT_EXISTS");
    expect(b.error).toContain(a.id);
  });

  test("a thread whose draft was sent takes a new draft", async () => {
    const first = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    db.run("UPDATE draft_records SET sent_at = 1 WHERE id = ?", [first.id]);
    const again = await create({ threadId: THREAD, body: "Hi Asha, see you then." });
    expect(again.id).toBeTruthy();
    expect(again.id).not.toBe(first.id);
    expect(row(again.id).sent_at).toBeNull();
  });

  test("placeholder like [Name] is refused and nothing is written", async () => {
    const out = await create({ threadId: THREAD, body: "Hi [Name], Tuesday works." });
    expect(out.code).toBe("PLACEHOLDER");
    expect(f.calls).toHaveLength(0);
    expect(f.published).toHaveLength(0);
  });

  test("quality check refusal carries its reason", async () => {
    const out = await create({ threadId: THREAD, body: "Hi Asha — Tuesday works." });
    expect(out.code).toBe("QUALITY");
    expect(out.error).toContain("dash");
    expect(f.calls).toHaveLength(0);
  });

  test("a thread this copy never read is refused NOT_DESK_THREAD, an account it does not hold UNKNOWN_ACCOUNT", async () => {
    expect((await create({ threadId: "someone-elses", body: "Hi." })).code).toBe("NOT_DESK_THREAD");
    expect((await create({ threadId: THREAD, accountId: "acct-other", body: "Hi." })).code).toBe("UNKNOWN_ACCOUNT");
    expect(f.calls).toHaveLength(0);
  });

  test("a Gmail failure records nothing and publishes nothing", async () => {
    f.failNext.createReplyDraft = { reason: "browser busy" };
    const out = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    expect(out.code).toBe("GMAIL_FAILED");
    expect(out.error).toContain("browser busy");
    expect(db.query("SELECT COUNT(*) AS n FROM draft_records").get()).toEqual({ n: 0 });
    expect(f.published).toHaveLength(0);
  });

  test("create_draft publishes one card with Send = send_draft, passesEdit, byReply, draftSaveOp update_draft", async () => {
    const out = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works.", why: "Asha asked if you are free." });
    expect(f.published).toHaveLength(1);
    const card = f.published[0];
    expect(card.title).toBe("Reply to Asha Rao");
    expect(card.sourceRef).toBe(`draft:${out.id}`);
    expect(card.context.why).toBe("Asha asked if you are free.");
    expect(card.context.card.draftSaveOp).toBe("update_draft");
    // F-R16: Flock's thread-keyed checks (dedup, Sent view, Discuss seed) read the draft's Gmail thread and account here.
    expect(card.context.threadId).toBe(THREAD);
    expect(card.context.accountId).toBe(ACCOUNT);
    const blocks = card.context.card.blocks;
    expect(blocks.map((b: any) => b.type)).toEqual(["message", "draft"]);
    expect(blocks[0]).toMatchObject({ type: "message", from: "Asha Rao <asha@acme.com>", subject: "Tuesday?", body: "Are you free on Tuesday?" });
    expect(blocks[1]).toEqual({ type: "draft", from: "You", to: "Asha Rao <asha@acme.com>", body: "Hi Asha, Tuesday works." });
    expect(card.actions).toEqual([{
      id: "send", label: "Send", kind: "primary", sideEffect: true,
      executor: { mode: "app", op: "send_draft", opArgs: { id: out.id }, passesEdit: true, byReply: true },
    }]);
    expect(JSON.stringify(card)).not.toMatch(/[–—]/);
  });

  test("a card without a why says plainly that nothing sends", async () => {
    await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const why = f.published[0].context.why as string;
    expect(why.length).toBeGreaterThan(0);
    expect(why).not.toMatch(/[–—]/);
  });

  test("card names the paired agent, not the PA", async () => {
    // Paired with a custom agent; the caller is the person's Butler. The card belongs to the copy's agent.
    await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." }, agentCtx("butler-1"));
    expect(f.published[0].context.agentId).toBe("inbox-assistant-7");
  });
});

// Live 2026-12-29: a follow-up was typed onto the end of an older draft Gmail still held, and one card carried both.
describe("create_draft when Gmail still holds a draft on the thread", () => {
  const OLD = "Hi Asha, Tuesday works.";
  const NEW = "Hi Asha, following up on Tuesday.";
  const ran = () => f.calls.map((c) => c.functionName);
  const leftRows = () => (db.query("SELECT COUNT(*) AS n FROM left_drafts").get() as { n: number }).n;
  const expectReplaced = (out: any) => {
    expect(ran()).toEqual(["createReplyDraft", "discardDraft", "createReplyDraft"]);
    expect(f.calls[1].params).toEqual({ draftId: "gm-1" });
    expect(row(out.id).body_written).toBe(NEW);
    expect(f.published.at(-1).context.card.blocks.at(-1).body).toBe(NEW);
    expect(leftRows()).toBe(0);
  };

  test("our draft left by a failed discard is discarded, and the new reply stands alone", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    f.failNext.discardDraft = { reason: "browser busy" };
    expect(await discard({ id: first.id })).toEqual({ ok: true });
    f.leftInGmail = OLD; f.calls.length = 0;
    expectReplaced(await create({ threadId: THREAD, body: NEW }));
  });

  test("Gmail's own attribution line after our reopened draft does not make it the person's", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    f.failNext.discardDraft = { reason: "browser busy" };
    await discard({ id: first.id });
    f.leftInGmail = `${OLD}\n\nOn Mon, Nov 23, 2026 at 9:00 AM Asha Rao wrote:`; f.calls.length = 0;
    expectReplaced(await create({ threadId: THREAD, body: NEW }));
  });

  test("our draft left in Gmail when its card expired is replaced the same way", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    await handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "expired" } as any, { platform: f.platform });
    f.leftInGmail = OLD; f.calls.length = 0;
    expectReplaced(await create({ threadId: THREAD, body: NEW }));
  });

  test("our draft left when the person answered in Gmail itself is replaced the same way", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    markDraftRepliedInGmail(db, first.id, 1);
    f.leftInGmail = OLD; f.calls.length = 0;
    expectReplaced(await create({ threadId: THREAD, body: NEW }));
  });

  const expectLeftAlone = (out: any) => {
    expect(out.code).toBe("GMAIL_DRAFT");
    expect(out.error).not.toMatch(/[\u2013\u2014]/);
    expect(ran()).toEqual(["createReplyDraft"]);
    expect(f.published).toHaveLength(0);
  };

  test("a draft the person wrote in Gmail is refused and untouched", async () => {
    f.leftInGmail = "My own words";
    const out = await create({ threadId: THREAD, body: NEW });
    expectLeftAlone(out);
    expect(out.unsentDraft).toBe("My own words");
    expect(db.query("SELECT COUNT(*) AS n FROM draft_records").get()).toEqual({ n: 0 });
  });

  test("our left draft the person changed in Gmail is refused and untouched", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    f.failNext.discardDraft = { reason: "browser busy" };
    await discard({ id: first.id });
    f.leftInGmail = `${OLD} See you at 4.`; f.calls.length = 0; f.published.length = 0;
    expectLeftAlone(await create({ threadId: THREAD, body: NEW }));
  });

  test("our words with something of the person's added (an attachment, an image) are refused and untouched", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    await handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "expired" } as any, { platform: f.platform });
    f.leftInGmail = OLD; f.leftOnlyText = false; f.calls.length = 0; f.published.length = 0;
    expectLeftAlone(await create({ threadId: THREAD, body: NEW }));
  });

  test("a failed write never takes the person's own draft for ours", async () => {
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", "My own words");
    expect((await create({ threadId: THREAD, body: NEW })).code).toBe("GMAIL_DRAFT");
    expect(db.query("SELECT COUNT(*) AS n FROM draft_records").get()).toEqual({ n: 0 });
    expect(f.published).toHaveLength(0);
    expect(f.gmail.get("gm-found")).toBe("My own words");
  });

  test("a write that timed out but landed is ours, by its text", async () => {
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", NEW);
    const out = await create({ threadId: THREAD, body: NEW });
    expect(row(out.id)).toMatchObject({ draft_id: "gm-found", body_written: NEW });
  });

  test("a write that landed is ours with the person's signature after it, or its table's divider row gone", async () => {
    const TABLE = "Hi Asha,\n\n| Day | Time |\n| --- | --- |\n| Tue | 4 pm |";
    for (const [body, held] of [[NEW, `${NEW}\n\n--\nRavi Rao`], [TABLE, "Hi Asha,\n\n\n| Day | Time |\n\n| Tue | 4 pm |"]]) {
      db.run("DELETE FROM draft_records");
      f.failNext.createReplyDraft = { reason: "timeout" };
      f.gmail.set("gm-found", held!);
      const out = await create({ threadId: THREAD, body });
      expect(row(out.id)).toMatchObject({ draft_id: "gm-found", body_written: held });
    }
  });

  test("words the person added under a draft taken up after a failed write are shown on the card and safe from the agent", async () => {
    const held = `${NEW}\n\nAlso bring the signed lease.`;
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", held);
    const out = await create({ threadId: THREAD, body: NEW });
    expect(f.published.at(-1).context.card.blocks.at(-1).body).toBe(held);
    expect((await update({ id: out.id, body: "Replaced by agent text." })).code).toBe("PERSON_EDITED");
    expect((await discard({ id: out.id })).code).toBe("PERSON_EDITED");
    expect(f.gmail.get("gm-found")).toBe(held);
  });

  test("a draft taken up after a failed write whose card cannot be shown is let go, still in Gmail", async () => {
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", NEW);
    f.platform.tasks.publish = async () => ({ ok: false, reason: "unreachable" });
    markFollowUpDrafting({ accountId: ACCOUNT, threadId: THREAD, ownerMsgKey: "k" }, 1, {} as any);
    const inRoutine = { ...agentCtx(), routineId: "follow-up" };
    expect((await create({ threadId: THREAD, body: NEW }, inRoutine as any)).code).toBe("GMAIL_DRAFT");
    expect(followUpAwaitingDraft(ACCOUNT, THREAD)).toBe(true);
    expect(db.query("SELECT COUNT(*) AS n FROM draft_records").get()).toEqual({ n: 0 });
    expect(f.withdrawn).toHaveLength(1);
    expect(f.gmail.get("gm-found")).toBe(NEW);
  });

  test("a write that says nothing was typed takes up no draft, even one with the same words", async () => {
    f.failNext.createReplyDraft = { reason: "BROWSER_ERROR: The thread did not open in Gmail. Nothing was typed and no draft was written." };
    f.gmail.set("gm-found", NEW);
    expect((await create({ threadId: THREAD, body: NEW })).code).toBe("GMAIL_FAILED");
    expect(ran()).toEqual(["createReplyDraft"]);
    expect(f.published).toHaveLength(0);
  });

  test("the person's draft that only starts with the same word is not ours", async () => {
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", "Yes, my own words");
    expect((await create({ threadId: THREAD, body: "Yes" })).code).toBe("GMAIL_DRAFT");
  });

  test("a later attempt that cannot see the declined draft discards nothing and is asked again", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    const decline = () => handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "declined" } as any, { platform: f.platform });
    f.failNext.discardDraft = { reason: "browser busy" };
    await expect(decline()).rejects.toThrow("browser busy");
    f.getDraftQueue.push("blank", "blank"); f.calls.length = 0;
    await expect(decline()).rejects.toThrow("did not show");
    expect(ran()).toEqual(["getDraft", "getDraft", "findDraftForThread"]);
  });

  test("a failed write over our own old draft says try again, not that it is the person's", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    await handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "expired" } as any, { platform: f.platform });
    f.failNext.createReplyDraft = { reason: "timeout" };
    f.gmail.set("gm-found", OLD);
    expect((await create({ threadId: THREAD, body: NEW })).code).toBe("GMAIL_FAILED");
  });

  test("a declined draft the person rewrote in Gmail is not discarded by a later attempt", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    const decline = () => handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "declined" } as any, { platform: f.platform });
    f.failNext.discardDraft = { reason: "browser busy" };
    await expect(decline()).rejects.toThrow("browser busy");
    f.gmail.set("gm-1", "My own words"); f.calls.length = 0;
    await decline();
    expect(ran()).toEqual(["getDraft"]);
    expect(f.gmail.get("gm-1")).toBe("My own words");
  });

  test("a draft the person edited on its card is theirs, even after the card expired", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    await update({ id: first.id, body: "My own words", by: "person" }, pressCtx());
    await handleCardClosed({ sourceRef: `draft:${first.id}`, outcome: "expired" } as any, { platform: f.platform });
    f.leftInGmail = "My own words"; f.calls.length = 0; f.published.length = 0;
    expectLeftAlone(await create({ threadId: THREAD, body: NEW }));
  });

  test("the old draft cannot be discarded: GMAIL_FAILED, nothing written, and the next try still knows it", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    f.failNext.discardDraft = { reason: "browser busy" };
    await discard({ id: first.id });
    f.leftInGmail = OLD; f.calls.length = 0; f.published.length = 0;
    f.failNext.discardDraft = { reason: "browser busy" };
    expect((await create({ threadId: THREAD, body: NEW })).code).toBe("GMAIL_FAILED");
    expect(ran()).toEqual(["createReplyDraft", "discardDraft"]);
    expect(f.published).toHaveLength(0);
    f.calls.length = 0;
    expectReplaced(await create({ threadId: THREAD, body: NEW }));
  });

  test("a discard Gmail confirmed keeps no text", async () => {
    const first = await create({ threadId: THREAD, body: OLD });
    await discard({ id: first.id });
    expect(leftRows()).toBe(0);
  });
});

describe("update_draft", () => {
  test("an agent update writes Gmail and re-publishes the card with the new body, same sourceRef", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works.", why: "Asha asked." });
    const out = await update({ id, body: "Hi Asha, Tuesday at 4 works." });
    expect(out).toEqual({ ok: true });
    expect(f.calls.find((c) => c.functionName === "updateDraft")?.params).toEqual({ draftId: "gm-1", body: "Hi Asha, Tuesday at 4 works." });
    expect(row(id).body_written).toBe("Hi Asha, Tuesday at 4 works.");
    expect(f.published).toHaveLength(2);
    expect(f.published[1].sourceRef).toBe(`draft:${id}`);
    expect(f.published[1].context.why).toBe("Asha asked.");
    expect(f.published[1].context.card.blocks[1].body).toBe("Hi Asha, Tuesday at 4 works.");
  });

  test("person edit is written to Gmail and kept", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const out = await update({ id, body: "Asha, Tuesday is good [after lunch].", by: "person" }, pressCtx());
    expect(out).toEqual({ ok: true });
    expect(f.gmail.get("gm-1")).toBe("Asha, Tuesday is good [after lunch].");
    expect(row(id)).toMatchObject({ body_written: "Asha, Tuesday is good [after lunch].", person_edited: 1 });
    // The person's text is theirs: no placeholder rule. And no Gmail press token for a draft.
    expect(f.calls.find((c) => c.functionName === "updateDraft")?.pressToken).toBeUndefined();
    // Ruling R16: the card shows the person's text (same card, why kept).
    expect(f.published).toHaveLength(2);
    expect(f.published[1].sourceRef).toBe(`draft:${id}`);
    expect(f.published[1].context.why).toBe(f.published[0].context.why);
    expect(f.published[1].context.card.blocks[1].body).toBe("Asha, Tuesday is good [after lunch].");
  });

  test("agent update after a person's edit is refused", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    await update({ id, body: "Asha, Tuesday is good.", by: "person" }, pressCtx());
    const before = f.calls.length;
    const out = await update({ id, body: "Hi Asha, Wednesday instead." });
    expect(out.code).toBe("PERSON_EDITED");
    expect(f.calls.length).toBe(before);
    expect(row(id).body_written).toBe("Asha, Tuesday is good.");
  });

  test("an agent saying by:person without a press token is still the agent (ruling R5)", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    await update({ id, body: "Asha, Tuesday is good.", by: "person" }, pressCtx());
    const out = await update({ id, body: "Hi Asha, Wednesday instead.", by: "person" }, agentCtx());
    expect(out.code).toBe("PERSON_EDITED");
    expect(row(id).body_written).toBe("Asha, Tuesday is good.");
  });

  test("an agent cannot set the lock itself", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    expect(await update({ id, body: "Hi Asha, Tuesday at 4.", by: "person" }, agentCtx())).toEqual({ ok: true });
    expect(row(id).person_edited).toBe(0);
    // ...and the agent's body rules still apply to it.
    expect((await update({ id, body: "Hi [Name].", by: "person" }, agentCtx())).code).toBe("PLACEHOLDER");
    expect(await update({ id, body: "Hi Asha, Tuesday at 5." })).toEqual({ ok: true });
  });

  test("a person's edit made in Gmail itself locks the draft too", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.gmail.set("gm-1", "Hi Asha, Tuesday works. Bring the deck.");
    const out = await update({ id, body: "Hi Asha, Wednesday instead." });
    expect(out.code).toBe("PERSON_EDITED");
    expect(f.calls.some((c) => c.functionName === "updateDraft")).toBe(false);
    expect(row(id).person_edited).toBe(1);
  });

  test("a draft deleted in Gmail is gone: NOT_FOUND, row dropped, card withdrawn", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.gmail.delete("gm-1");
    const out = await update({ id, body: "Hi Asha, Wednesday instead." });
    expect(out.code).toBe("NOT_FOUND");
    expect(row(id)).toBeNull();
    expect(f.withdrawn).toEqual([`draft:${id}`]);
  });

  test("a read timeout on the agent's update: GMAIL_FAILED, row and card untouched", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const published = f.published.length;
    f.getDraftQueue.push({ reason: "timeout" });
    const out = await update({ id, body: "Hi Asha, Wednesday instead." });
    expect(out.code).toBe("GMAIL_FAILED");
    expect(row(id)).toMatchObject({ body_written: "Hi Asha, Tuesday works.", person_edited: 0 });
    expect(f.gmail.get("gm-1")).toBe("Hi Asha, Tuesday works.");
    expect(f.withdrawn).toHaveLength(0);
    expect(f.published).toHaveLength(published);
    expect(f.calls.some((c) => c.functionName === "updateDraft")).toBe(false);
  });

  test("one blank read on the agent's update is not gone: the second read decides, and the update goes through", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.getDraftQueue.push("blank");
    expect(await update({ id, body: "Hi Asha, Wednesday instead." })).toEqual({ ok: true });
    expect(row(id).body_written).toBe("Hi Asha, Wednesday instead.");
    expect(f.withdrawn).toHaveLength(0);
  });

  test("a blank read, then a failed one, on the agent's update: GMAIL_FAILED, nothing dropped", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.getDraftQueue.push("blank", { reason: "timeout" });
    expect((await update({ id, body: "Hi Asha, Wednesday instead." })).code).toBe("GMAIL_FAILED");
    expect(row(id)).not.toBeNull();
    expect(f.withdrawn).toHaveLength(0);
  });

  test("Gmail answering DRAFT_NOT_FOUND to the agent's update is the draft gone too", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.failNext.getDraft = { reason: "Draft not found", code: "DRAFT_NOT_FOUND" };
    const out = await update({ id, body: "Hi Asha, Wednesday instead." });
    expect(out.code).toBe("NOT_FOUND");
    expect(row(id)).toBeNull();
    expect(f.withdrawn).toEqual([`draft:${id}`]);
  });

  test("a sent draft is refused SENT; an unknown id NOT_FOUND", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    db.run("UPDATE draft_records SET sent_at = 1 WHERE id = ?", [id]);
    expect((await update({ id, body: "Hi again." })).code).toBe("SENT");
    expect((await update({ id, body: "Hi again.", by: "person" }, pressCtx())).code).toBe("SENT");
    expect((await update({ id: "nope", body: "Hi again." })).code).toBe("NOT_FOUND");
  });

  test("an agent update is held to the body rules", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    expect((await update({ id, body: "Hi [Name]." })).code).toBe("PLACEHOLDER");
    expect((await update({ id, body: "Hi Asha -- sure." })).code).toBe("QUALITY");
  });
});

describe("discard_draft", () => {
  test("discard withdraws the card", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    expect(await discard({ id })).toEqual({ ok: true });
    expect(f.calls.find((c) => c.functionName === "discardDraft")?.params).toEqual({ draftId: "gm-1" });
    expect(f.withdrawn).toEqual([`draft:${id}`]);
    // Gone: no open draft on the thread any more (memory-extraction reads sent_at IS NULL as open).
    expect(db.query("SELECT COUNT(*) AS n FROM draft_records WHERE thread_id = ? AND sent_at IS NULL").get(THREAD)).toEqual({ n: 0 });
    expect((await update({ id, body: "Hi." })).code).toBe("NOT_FOUND");
  });

  test("is idempotent: a second discard is ok and touches no Gmail", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    await discard({ id });
    const before = f.calls.length;
    expect(await discard({ id })).toEqual({ ok: true });
    expect(f.calls.length).toBe(before);
  });

  test("a draft already gone from Gmail is still discarded", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.failNext.discardDraft = { reason: "Draft gm-1 did not open", code: "DRAFT_NOT_FOUND" };
    expect(await discard({ id })).toEqual({ ok: true });
    expect(row(id)).toBeNull();
  });

  test("a Gmail failure is still a discard: row gone, card withdrawn (ruling R15)", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    f.failNext.discardDraft = { reason: "browser busy" };
    expect(await discard({ id })).toEqual({ ok: true });
    expect(row(id)).toBeNull();
    expect(f.withdrawn).toEqual([`draft:${id}`]);
  });

  test("an agent cannot discard a draft the person edited (ruling R18)", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    await update({ id, body: "Asha, Tuesday is good.", by: "person" }, pressCtx());
    const out = await discard({ id });
    expect(out.code).toBe("PERSON_EDITED");
    expect(out.error).not.toMatch(/[–—]/);
    expect(f.calls.some((c) => c.functionName === "discardDraft")).toBe(false);
    expect(f.withdrawn).toEqual([]);
    // ...so it cannot overwrite the edit by drafting again either.
    expect((await create({ threadId: THREAD, body: "Hi Asha, Wednesday instead." })).code).toBe("DRAFT_EXISTS");
    expect(f.calls.filter((c) => c.functionName === "createReplyDraft")).toHaveLength(1);
    expect(row(id)).toMatchObject({ body_written: "Asha, Tuesday is good.", person_edited: 1 });
    expect(f.gmail.get("gm-1")).toBe("Asha, Tuesday is good.");
  });

  test("with a press token, the person's own discard of their edited draft goes through", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    await update({ id, body: "Asha, Tuesday is good.", by: "person" }, pressCtx());
    expect(await discard({ id }, pressCtx())).toEqual({ ok: true });
    expect(row(id)).toBeNull();
  });
});

describe("withThreadTurn", () => {
  test("send_draft can edit inside the thread's turn without waiting on itself", async () => {
    const { id } = await create({ threadId: THREAD, body: "Hi Asha, Tuesday works." });
    const out = await withThreadTurn(ACCOUNT, THREAD, () =>
      changeDraft(id, { body: "Asha, Tuesday is good.", by: "person" }, pressCtx()));
    expect(out).toEqual({ ok: true });
    expect(row(id).person_edited).toBe(1);
  });
});

describe("ops", () => {
  test("serves the three draft ops and send_draft", () => {
    expect(Object.keys(ops).sort()).toEqual(["create_draft", "discard_draft", "send_draft", "update_draft"]);
  });
});
