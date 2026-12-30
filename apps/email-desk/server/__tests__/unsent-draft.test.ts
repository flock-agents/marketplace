// An unsent draft is not a message (live 2026-12-30): Gmail's print view shows it as the person's newest mail.
import { describe, test, expect } from "bun:test";
import { draftOnThread, draftsInMailbox, setDraftAside } from "../unsent-draft";
import { ownAddressSet } from "../lib/own-message";

const OWN = ownAddressSet(["me@acme.com"]);
const theirs = { from: "Asha <asha@acme.org>", date: "d1", body: "Coffee on Monday?" };
const mine = { from: "Me <me@acme.com>", date: "d2", body: "Would 4.30 suit you?\n" };
const read = (...messages: any[]) => ({ threadId: "t1", subject: "Coffee", messages });

describe("setDraftAside", () => {
  test("the person's newest message is set aside when Gmail holds a draft on the thread", async () => {
    const out = await setDraftAside(read(theirs, mine), "t1", OWN, async () => true);
    expect(out.draft).toEqual({ body: "Would 4.30 suit you?" });
    expect(out.read).toEqual({ ...read(theirs), hasDraft: true } as any);
  });

  test("a sent message stays, and so does one Gmail could not say about", async () => {
    for (const held of [false, null]) {
      const r = read(theirs, mine);
      expect(await setDraftAside(r, "t1", OWN, async () => held)).toEqual({ read: r, draft: null });
    }
  });

  test("Gmail is asked nothing when someone else wrote last, on a lone message, or on no read", async () => {
    const never = async () => { throw new Error("asked"); };
    for (const r of [read(mine, theirs), read(mine), read(), null]) expect((await setDraftAside(r as any, "t1", OWN, never)).draft).toBeNull();
  });
});

describe("the lookups", () => {
  test("one thread: found, none, and a failed look", async () => {
    expect(await draftOnThread(async () => ({ ok: true, data: { draftId: "g1" } }))("t1")).toBe(true);
    expect(await draftOnThread(async () => ({ ok: true, data: JSON.stringify({ draftId: null }) }))("t1")).toBe(false);
    expect(await draftOnThread(async () => ({ ok: false }))("t1")).toBeNull();
    expect(await draftOnThread(async () => { throw new Error("x"); })("t1")).toBeNull();
  });

  test("a run lists the mailbox's drafts once, and an unfinished list never says there is none", async () => {
    let asked = 0;
    const done = draftsInMailbox(async () => { asked++; return { ok: true, data: { threadIds: ["t1"], complete: true } }; });
    expect([await done("t1"), await done("t2"), await done("t3")]).toEqual([true, false, false]);
    expect(asked).toBe(1);
    const cut = draftsInMailbox(async () => ({ ok: true, data: { threadIds: ["t1"], complete: false } }));
    expect([await cut("t1"), await cut("t2")]).toEqual([true, null]);
  });
});
