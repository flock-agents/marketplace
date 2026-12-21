// "Is this message the person's own?" has one answer (lib/own-message.ts), and the card built on it. The case it came from:
// the person answered in Gmail, an inbox read journaled that answer under their own address with no folder mark, and the
// card named the person as who the reply goes to.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { openStore, _setStoreForTesting } from "../store";
import { appendEvents, normalizeInboxRow, normalizeSentRow } from "../journal";
import { answeredMessage, publishDraftCard } from "../drafts/card";
import { composedReplyOf } from "../drafts/addressing";
import { recordDraft } from "../drafts/records";
import { isOwnMessage, ownAddressSet } from "../lib/own-message";

const ACCOUNT = "acct-1", THREAD = "thread-1", ME = "me@acme.com";
const own = ownAddressSet([ME, "Me <me@home.com>"]);

describe("isOwnMessage", () => {
  test("a sent row, any of their addresses in any case, and the address Gmail labels me (an alias)", () => {
    expect(isOwnMessage({ from: "", raw: { folder: "sent" } }, own)).toBe(true);
    expect(isOwnMessage({ from: "Me <ME@acme.com>" }, own)).toBe(true);
    expect(isOwnMessage({ from: "me@home.com" }, own)).toBe(true);
    expect(isOwnMessage({ from: "hello@acme.com", raw: { chips: [{ name: "me", email: "hello@acme.com" }] } }, own)).toBe(true);
  });
  test("someone else, also with the person's name or a me chip of another message on the row; no sender", () => {
    expect(isOwnMessage({ from: "Me <me@other.com>" }, own)).toBe(false);
    expect(isOwnMessage({ from: "asha@acme.com", raw: { chips: [{ name: "me", email: ME }, { name: "Asha", email: "asha@acme.com" }] } }, own)).toBe(false);
    expect(isOwnMessage({ from: "" }, own)).toBe(false);
  });
});

describe("the card", () => {
  let db: Database;
  let published: any[];
  const platform = () => ({
    pairedAgent: { id: "ia-1", name: "Inbox Assistant" },
    connectors: { accounts: async () => ({ ok: true, data: { accounts: [{ accountId: ACCOUNT, email: ME, label: null }, { accountId: "acct-2", email: "me@home.com", label: null }] } }) },
    tasks: { publish: async (t: any) => { published.push(t); return { ok: true, data: {} }; } },
  }) as any;
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 23, hour));
  const inbox = (from: string, snippet: string, hour: number) =>
    appendEvents(db, ACCOUNT, [normalizeInboxRow({ id: THREAD, from, subject: "Tuesday?", snippet, dateFull: `Mon, Nov 23, 2026, ${hour}:00 AM` }, ACCOUNT, at(hour))]);
  const publish = async (written: unknown) => {
    const draft = recordDraft(db, { accountId: ACCOUNT, threadId: THREAD, draftId: "gm-1", bodyWritten: "See you then.", composedReply: composedReplyOf(written) });
    expect(await publishDraftCard(platform(), draft)).toBe(true);
    const card = published.at(-1);
    return { title: card.title, context: card.context, draft: card.context.card.blocks.find((b: any) => b.type === "draft"), message: card.context.card.blocks.find((b: any) => b.type === "message") };
  };

  beforeEach(() => { db = openStore(mkdtempSync(join(tmpdir(), "email-desk-own-"))); _setStoreForTesting(db); published = []; });
  afterEach(() => { _setStoreForTesting(null); db.close(); });

  test("the person's own answer read from the inbox is not the message answered: the title and To name the other person", async () => {
    inbox("Asha Rao <asha@acme.com>", "Are you free on Tuesday?", 9);
    inbox(`me <${ME}>`, "Yes, I am.", 10);
    expect(answeredMessage(db, ACCOUNT, THREAD, own)?.address).toBe("asha@acme.com");
    const c = await publish(null);
    expect([c.title, c.message.from, c.draft.to]).toEqual(["Reply to Asha Rao", "Asha Rao <asha@acme.com>", "Asha Rao <asha@acme.com>"]);
  });

  test("the people Gmail put on the reply are shown, and a standing rule still gets none of them", async () => {
    inbox("Asha Rao <asha@acme.com>", "Are you free on Tuesday?", 9);
    const c = await publish({ reply: { to: ["ravi@acme.com", "asha@acme.com"], cc: ["sam@acme.com"], bcc: [] } });
    expect(c.title).toBe("Reply to ravi@acme.com");
    expect(c.draft).toMatchObject({ to: "ravi@acme.com, Asha Rao <asha@acme.com>", cc: "sam@acme.com" });
    expect(c.context.replyAllRecipients).toBeUndefined();
    expect(c.context.to).toBeUndefined();
  });

  test("the person's other mailbox wrote last, so Gmail puts it first in To: the title names the other person", async () => {
    inbox("Asha Rao <asha@acme.com>", "Are you free on Tuesday?", 9);
    inbox("Me <me@home.com>", "Yes, I am.", 10);
    expect((await publish({ reply: { to: ["me@home.com", "asha@acme.com"], cc: [], bcc: [] } })).title).toBe("Reply to Asha Rao");
    expect((await publish({ reply: { to: ["me@home.com"], cc: ["asha@acme.com"], bcc: [] } })).title).toBe("Reply to Asha Rao");
  });

  test("a thread only the person wrote on: Gmail's To names who it goes to", async () => {
    appendEvents(db, ACCOUNT, [normalizeSentRow({ id: THREAD, subject: "Tuesday?", snippet: "Any news?", dateFull: "Mon, Nov 23, 2026, 9:00 AM" }, ACCOUNT, ME, at(9))!]);
    const c = await publish({ reply: { to: ["asha@acme.com"], cc: [], bcc: [] } });
    expect([c.title, c.draft.to]).toEqual(["Reply to asha@acme.com", "asha@acme.com"]);
  });

  test("a mail to themselves and nobody else still gets a card, to themselves", async () => {
    inbox(`me <${ME}>`, "Note to self", 9);
    const c = await publish({ reply: { to: [ME], cc: [], bcc: [] } });
    expect(c.draft.to).toContain(ME);
    expect((await publish(null)).draft.to).toContain(ME);
  });
});
