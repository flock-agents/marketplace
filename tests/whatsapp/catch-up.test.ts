// WhatsApp connector: taking in what came while Flock was away. WhatsApp sends it in batches and then says it is done;
// a read before that says it is still catching up, and a reader goes on from the last message it had, losing none.
//
// Run: bun test tests/whatsapp.
import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { createHash } from "crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { WhatsAppService } from "../../skills/whatsapp/server/_whatsapp";
import { MESSAGES_PER_CHAT, Store } from "../../skills/whatsapp/server/_store";
import { history, sleep, until, waiting, world, type MockSocket, type World } from "./_mock";

setDefaultTimeout(30_000);

const made: World[] = [];
const track = (w: World) => { made.push(w); return w; };
afterEach(() => { for (const w of made.splice(0)) { w.wa.shutdown(); rmSync(w.dir, { recursive: true, force: true }); } });

const GROUP = "School Parents";
const upsert = (sock: MockSocket, messages: any[], type = "append") => sock.emit("messages.upsert", { type, messages });
const textsOf = (r: any): string[] => r.messages.map((m: any) => m.text);
const notices = (count: number, from = 0) => Array.from({ length: count }, (_, i) => `notice ${from + i}`);
const readPage = (w: World, after: string, chat = GROUP) => w.wa.readChat({ chat, count: 30, after }) as Promise<any>;

/** A linked world whose group is known, before `script` plays each connection. */
const groupWorld = (script: (sock: MockSocket, n: number) => void, timings = {}) => track(world((sock, n) => {
  sock.connect();
  if (n === 0) sock.emit("messaging-history.set", history());
  script(sock, n);
}, { linked: true, timings: { openWaitMs: 10_000, ...timings } }));

/** Waits until `done()`, for as long as a busy machine needs. */
async function eventually(done: () => boolean): Promise<void> {
  await until(done);
  expect(done()).toBe(true);
}

/** Every page after `after` until none is left: the texts, the pages, and where to go on. */
async function readOn(w: World, after: string, chat = GROUP): Promise<{ texts: string[]; pages: number; after: string }> {
  const texts: string[] = [];
  for (let pages = 1; ; pages++) {
    const r = await readPage(w, after, chat);
    texts.push(...textsOf(r));
    after = r.next;
    if (!r.more) return { texts, pages, after };
  }
}

describe("a read while WhatsApp still sends what came while away", () => {
  it("waits for all 250, sent in batches on one connection, and gives every one of each group", async () => {
    const OTHER = "1203630002@g.us";
    const items = Array.from({ length: 125 }, (_, i) => [...waiting(1, i), ...waiting(1, i, OTHER)]).flat();
    const w = groupWorld((sock) => {
      [0, 100, 200].forEach((from, i) => setTimeout(() => upsert(sock, items.slice(from, from + 100)), 20 * (i + 1)));
      setTimeout(() => sock.sentAll(), 80);
    }, { catchUpWaitMs: 10_000, settleMs: 30 });
    const { texts, pages } = await readOn(w, "M3");
    expect(texts).toEqual(notices(125));
    expect(pages).toBe(5);
    expect((await readOn(w, "none", OTHER)).texts).toEqual(notices(125));
    expect(w.sockets).toHaveLength(1);
  });

  it("no end marker: the read is not complete, says when its newest message was sent, and never that this is all", async () => {
    const w = groupWorld((sock) => upsert(sock, waiting(3)));
    const r: any = await w.wa.readChat({ chat: GROUP, count: 30 });
    expect(r.freshness).toEqual({ complete: false, newestAt: r.messages.at(-1).time });
    expect(r.note).toContain("For you only: the newest message here was sent");
    expect(r.note).toContain("Never tell anyone a read is incomplete, late or still coming in: with nothing useful here, a scheduled run says nothing.");
    expect(r.note).toContain("Only if a person asked about this, say in plain words up to when you have read.");
    expect(r.note).not.toContain("These are all the messages");
    for (const other of [await w.wa.listChats({}), await w.wa.search({ query: "notice" })] as any[]) {
      // No time of the newest message: it may be of a chat this reader was not given.
      expect(other.freshness).toEqual({ complete: false });
      expect(other.note).not.toContain("was sent");
      expect(other.note).toContain("Never tell anyone a read is incomplete");
    }
  });

  it("the end marker makes it complete, and it stays so when a new message comes", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(1)); sock.sentAll(); }, { catchUpWaitMs: 10_000, settleMs: 40 });
    expect((await readPage(w, "M3")).freshness.complete).toBe(true);
    upsert(w.sockets[0], waiting(1, 1), "notify");
    const next = await readPage(w, "W0");
    expect(next.freshness.complete).toBe(true);
    expect(textsOf(next)).toEqual(["notice 1"]);
  });

  it("the wait is per connection, not per call", async () => {
    const w = groupWorld(() => {}, { catchUpWaitMs: 3_000 });
    await readPage(w, "M3");
    const from = Date.now();
    await readPage(w, "M3");
    expect(Date.now() - from).toBeLessThan(2_000);
  });

  it("the rest comes in after the answer: the connection stays open while messages still come, then closes", async () => {
    const w = groupWorld((sock) => {
      [1_200, 2_400, 3_600, 4_800].forEach((ms, i) => setTimeout(() => upsert(sock, waiting(10, i * 10)), ms));
      setTimeout(() => sock.sentAll(), 4_900);
    }, { catchUpWaitMs: 30, idleCloseMs: 3_000 });
    expect((await readPage(w, "M3")).freshness.complete).toBe(false);
    await eventually(() => w.sockets[0].ended);
    expect(new Store(w.dir).chatById("1203630001@g.us")!.messages.filter((m) => m.text.startsWith("notice"))).toHaveLength(40);
  });

  it("a catch-up that never ends closes at the last idle check that fits, not later", async () => {
    let feed: ReturnType<typeof setInterval> | undefined;
    const w = groupWorld((sock) => { let i = 0; feed = setInterval(() => upsert(sock, waiting(1, i++)), 50); }, { catchUpWaitMs: 50, idleCloseMs: 1_000, catchUpStayMs: 3_000 });
    try {
      await readPage(w, "M3");
      const from = Date.now();
      await eventually(() => w.sockets[0].ended);
      expect(Date.now() - from).toBeGreaterThan(1_900);
    } finally { clearInterval(feed); }
  });

  it("a catch-up that brings nothing does not hold the connection open", async () => {
    const w = groupWorld(() => {}, { catchUpWaitMs: 20, idleCloseMs: 40 });
    await readPage(w, "M3");
    await eventually(() => w.sockets[0].ended);
  });
});

describe("a restart or a drop in the middle of a catch-up", () => {
  it("what came, held back by Baileys too, is kept; the next connection brings the rest", async () => {
    const w = groupWorld((sock, n) => {
      if (n === 0) { upsert(sock, waiting(60)); sock.heldBack.push(waiting(40, 60)); return; }
      upsert(sock, waiting(50, 100)); sock.sentAll();
    });
    const first = await readPage(w, "M3");
    expect(first.freshness.complete).toBe(false);
    w.wa.shutdown();
    const again = new WhatsAppService((w.wa as any).deps);
    w.wa = again;
    const { texts } = await readOn(w, first.next);
    expect([...textsOf(first), ...texts]).toEqual(notices(150));
    expect(w.sockets).toHaveLength(2);
  });

  it("a connection WhatsApp drops keeps what was held back", async () => {
    let dropped = false;
    const w = groupWorld((sock, n) => {
      if (n === 0) { sock.heldBack.push(waiting(20)); setTimeout(() => { sock.close(428, "Connection Terminated"); dropped = true; }, 20); return; }
      upsert(sock, waiting(5, 20)); sock.sentAll();
    });
    await readPage(w, "M3");
    await eventually(() => dropped);
    expect((await readOn(w, "M3")).texts).toEqual(notices(25));
  });

  it("messages are on disk soon after they come, with no call waiting", async () => {
    const w = groupWorld((sock) => sock.sentAll(), { idleCloseMs: 60_000 });
    await readPage(w, "M3");
    upsert(w.sockets[0], waiting(1), "notify");
    await eventually(() => new Store(w.dir).search("notice 0", 5).messages.length === 1);
  });

  it("an unlink right after messages came leaves nothing on disk", async () => {
    const w = groupWorld((sock) => sock.sentAll());
    await readPage(w, "M3");
    upsert(w.sockets[0], waiting(1), "notify");
    await w.wa.unlink();
    await sleep(2_200);
    expect(existsSync(join(w.dir, "store.json"))).toBe(false);
  });
});

describe("reading on from the last message (after)", () => {
  it("75 new messages come in 3 reads, none lost, none twice; then nothing", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(75)); sock.sentAll(); });
    const { texts, pages, after } = await readOn(w, "M3");
    expect(texts).toEqual(notices(75));
    expect(pages).toBe(3);
    const none = await readPage(w, after);
    expect(none.messages).toEqual([]);
    expect(none.more).toBeUndefined();
    expect(none.note).toBeUndefined();
  });

  it("a full page says there is more", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(31)); sock.sentAll(); });
    const r = await readPage(w, "M3");
    expect(r.more).toBe(true);
    expect(r.note).toContain("read it again");
  });

  it("an older message that comes late is still given", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(5, 10)); sock.sentAll(); });
    const { after } = await readOn(w, "M3");
    upsert(w.sockets[0], waiting(1, 2), "notify");
    expect(textsOf(await readPage(w, after))).toEqual(["notice 2"]);
    const latest: any = await w.wa.readChat({ chat: GROUP, count: 30 });
    expect(textsOf(latest).indexOf("notice 2")).toBeLessThan(textsOf(latest).indexOf("notice 10"));
  });

  it("goes on from an earlier Flock's mark of the last message", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(40)); sock.sentAll(); });
    const seen = (await readPage(w, "W34")).messages[0];
    const mark = createHash("sha256").update(JSON.stringify([seen.from, seen.time, seen.text])).digest("hex").slice(0, 24);
    expect(textsOf(await readPage(w, mark))).toEqual(notices(4, 36));
  });

  it("a last message not kept any more: from the oldest kept, and it says some are gone", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(3)); sock.sentAll(); });
    const r = await readPage(w, "long-gone");
    expect(textsOf(r)).toContain("notice 0");
    expect(r.note).toContain("not kept here any more");
  });

  it("with no mark, only the last messages: a first read never brings the whole backlog", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(140)); sock.sentAll(); });
    const r: any = await w.wa.readChat({ chat: GROUP, count: 30 });
    expect(textsOf(r).filter((t) => t.startsWith("notice"))).toEqual(notices(28, 112));
    expect((await readPage(w, r.next)).messages).toEqual([]);
  });

  it("each message says when it was sent, on the family's clock, beside the time now", async () => {
    const at = Date.parse("2026-12-18T19:10:00Z");
    const w = groupWorld((sock) => { upsert(sock, [{ ...waiting(1)[0], messageTimestamp: at / 1000 }]); sock.sentAll(); });
    (w.wa as any).deps.timeZone = "Asia/Kolkata";
    const r = await readPage(w, "M3");
    expect(r.messages[0].sent).toContain("Sat, 19 Dec 2026");
    expect(r.messages[0].sent).toContain("00:40 GMT+5:30");
    expect(r.messages[0].time).toBe("2026-12-18T19:10:00.000Z");
    expect(r.now).toMatch(/GMT\+5:30$/);
  });
});

describe("messages edited or deleted after they came", () => {
  const G = "1203630001@g.us";
  const key = (id: string, remoteJid = G) => ({ remoteJid, id, participant: "919822222222@s.whatsapp.net", fromMe: false });
  /** As the library says an edit and a deletion. */
  const edit = (id: string, words: string) => ({ key: key(id), update: { message: { editedMessage: { message: { conversation: words } } }, messageTimestamp: 1 } });
  const deletion = (id: string, remoteJid = G) => ({ key: key(id, remoteJid), update: { message: null, messageStubType: 1, key: key("PX") } });
  const change = (sock: MockSocket, ...updates: any[]) => sock.emit("messages.update", updates);
  const markOf = (m: any) => createHash("sha256").update(JSON.stringify([m.from, m.time, m.text])).digest("hex").slice(0, 24);

  it("in the connection that brought them: the new words in the same place, a deleted one not given at all", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(5)); change(sock, edit("W1", "class moved to 5 pm"), deletion("W3")); sock.sentAll(); });
    const r = await readPage(w, "M3");
    expect(textsOf(r)).toEqual(["notice 0", "class moved to 5 pm", "notice 2", "notice 4"]);
    expect(r.messages.map((m: any) => m.time)).toEqual([...r.messages.map((m: any) => m.time)].sort());
  });

  it("on a later connection, kept on disk; a reader whose last message was changed goes on from it", async () => {
    const w = groupWorld((sock, n) => {
      if (n === 0) { upsert(sock, waiting(3)); sock.sentAll(); return; }
      change(sock, edit("W1", "class moved to 5 pm"), deletion("W2")); upsert(sock, waiting(2, 3)); sock.sentAll();
    });
    const first = await readPage(w, "M3");
    const [, edited, deleted] = first.messages;
    w.wa.shutdown();
    w.wa = new WhatsAppService((w.wa as any).deps);
    // The mark by id, and an earlier Flock's by what the message was.
    for (const after of [first.next, markOf(deleted)]) expect(textsOf(await readPage(w, after))).toEqual(["notice 3", "notice 4"]);
    for (const after of ["W1", markOf(edited), markOf({ ...edited, text: "class moved to 5 pm" })]) expect(textsOf(await readPage(w, after))).toEqual(["notice 3", "notice 4"]);
    expect(textsOf(await readPage(w, "W0"))[0]).toBe("class moved to 5 pm");
    w.wa.shutdown();
    expect(new Store(w.dir).chatById(G)!.messages.find((m) => m.id === "W2")).toMatchObject({ text: "" });
  });

  it("a deleted last message shows nowhere: not in the last messages, the chat's preview or its newest time, nor a search", async () => {
    const OTHER = "1203630002@g.us";
    const w = groupWorld((sock) => { upsert(sock, waiting(3, 0, OTHER)); change(sock, deletion("W2", OTHER)); sock.sentAll(); });
    const r: any = await w.wa.readChat({ chat: OTHER, count: 30 });
    expect(textsOf(r)).toEqual(notices(2));
    expect(r.freshness.newestAt).toBe(r.messages.at(-1).time);
    expect((await readPage(w, r.next, OTHER)).messages).toEqual([]);
    expect(((await w.wa.listChats({})) as any).chats.find((c: any) => c.id === OTHER).preview).toContain("notice 1");
    expect(((await w.wa.search({ query: "notice 2" })) as any).messages).toEqual([]);
  });

  it("only deleted messages are left to read: nothing, and no more", async () => {
    const w = groupWorld((sock) => { upsert(sock, waiting(40)); change(sock, ...Array.from({ length: 40 }, (_, i) => deletion(`W${i}`))); sock.sentAll(); });
    const r = await readPage(w, "M3");
    expect([r.messages, r.more]).toEqual([[], undefined]);
  });

  it("one not kept here, or an update that is no edit, changes nothing", async () => {
    const w = groupWorld((sock) => {
      upsert(sock, waiting(2));
      change(sock, edit("never-came", "x"), deletion("W0", "1203639999@g.us"), { key: key("W0"), update: { status: 4 } }, { key: key("W1"), update: { starred: true } });
      sock.sentAll();
    });
    expect(textsOf(await readPage(w, "M3"))).toEqual(notices(2));
    expect(w.wa.store.chatById("1203639999@g.us")).toBeNull();
  });

  it("only its sender edits a message, known by a phone number, a private id or both; an admin may delete it", async () => {
    const [PHONE, LID, OTHER, OTHER_LID] = ["919822222222@s.whatsapp.net", "555@lid", "919833333333@s.whatsapp.net", "777@lid"];
    const by = (id: string, participant: string, participantAlt?: string) => ({ remoteJid: G, id, participant, ...(participantAlt ? { participantAlt } : {}), fromMe: false });
    const from = (id: string, i: number, participant: string, alt?: string) => ({ ...waiting(1, i)[0], key: by(id, participant, alt) });
    const editBy = (words: string, k: any) => ({ ...edit(k.id, words), key: k });
    const w = groupWorld((sock) => {
      upsert(sock, [from("A", 0, PHONE), from("B", 1, LID, PHONE), from("C", 2, PHONE, LID), from("D", 3, LID), from("E", 4, PHONE), from("F", 5, PHONE), { ...from("S", 6, PHONE), key: { remoteJid: G, id: "S", fromMe: true } }]);
      const forged = ["A", "B", "C", "D", "S"].flatMap((id) => [editBy("FORGED", by(id, OTHER, OTHER_LID)), editBy("FORGED", by(id, OTHER_LID))]);
      change(sock, ...forged, editBy("FORGED", { remoteJid: G, id: "E", fromMe: true }));
      change(sock, editBy("a", by("A", LID, PHONE)), editBy("b", by("B", LID)), editBy("c", by("C", LID)), editBy("d", by("D", PHONE, LID)), editBy("s", { remoteJid: G, id: "S", fromMe: true }));
      change(sock, { key: by("F", OTHER), update: { message: null } }, editBy("back again", by("F", PHONE)));
      sock.sentAll();
    });
    expect(textsOf(await readPage(w, "M3"))).toEqual(["a", "b", "c", "d", "notice 4", "s"]);
  });

  it("a new caption keeps the file's name and label, however it comes; an edit with no content, or one that is still locked, changes nothing", async () => {
    const circular = { documentWithCaptionMessage: { message: { documentMessage: { fileName: "circular.pdf", fileLength: 2048, caption: "due 4th" } } } };
    const edits = [{ documentWithCaptionMessage: { message: { documentMessage: { fileName: "circular.pdf", fileLength: 2048, caption: "due 5th" } } } }, { documentMessage: { caption: "due 5th" } }, { conversation: "due 5th" }, undefined];
    const w = groupWorld((sock) => {
      upsert(sock, edits.map((_, i) => ({ ...waiting(1, i)[0], message: circular })));
      change(sock, ...edits.map((message, i) => ({ key: key(`W${i}`), update: { message: { editedMessage: { message } } } })));
      upsert(sock, [{ ...waiting(1, 9)[0], message: { secretEncryptedMessage: { targetMessageKey: key("W0"), secretEncType: 2 } } }]);
      sock.sentAll();
    });
    const r = await readPage(w, "M3");
    expect(textsOf(r)).toEqual(["[document] due 5th", "[document] due 5th", "[document] due 5th", "[document] due 4th"]);
    for (const m of r.messages) expect(m.media).toMatchObject({ kind: "document", fileName: "circular.pdf", size: 2048 });
  });

  it("pinning a message is no message of its own", async () => {
    const w = groupWorld((sock) => { upsert(sock, [...waiting(1), { ...waiting(1, 1)[0], message: { pinInChatMessage: { key: key("W0"), type: 1 } } }]); sock.sentAll(); });
    expect(textsOf(await readPage(w, "M3"))).toEqual(["notice 0"]);
  });

  it("a caption taken away is gone", async () => {
    const w = groupWorld((sock) => {
      upsert(sock, [{ ...waiting(1)[0], message: { imageMessage: { caption: "at 4" } } }]);
      change(sock, { key: key("W0"), update: { message: { editedMessage: { message: { imageMessage: { fileLength: 9 } } } } } });
      sock.sentAll();
    });
    expect((await readPage(w, "M3")).messages[0]).toMatchObject({ text: "[photo]" });
  });
});

describe("the store's room", () => {
  it("keeps each chat's last messages", () => {
    const w = track(world(() => {}));
    const store = new Store(w.dir);
    store.addMessages(waiting(MESSAGES_PER_CHAT + 20));
    store.save();
    const kept = new Store(w.dir).chatById("1203630001@g.us")!.messages;
    expect(kept.map((m) => m.text)).toEqual(notices(MESSAGES_PER_CHAT, 20));
  });

  it("a store of the version before loads, its messages in order", () => {
    const w = track(world(() => {}));
    const m = (id: string, at: number) => ({ id, at, fromJid: "x@s.whatsapp.net", from: "x", mine: false, text: id });
    writeFileSync(join(w.dir, "store.json"), JSON.stringify({ chats: { "1@g.us": { jid: "1@g.us", name: "G", kind: "group", lastAt: 2, unread: 0, messages: [m("a", 1), m("b", 2)] } }, names: {}, profiles: {}, syncedAt: 5, groupsFetchedAt: 5 }));
    expect(new Store(w.dir).chatById("1@g.us")!.messages.map((x) => x.id)).toEqual(["a", "b"]);
  });
});

describe("a chat not here yet", () => {
  it("is not called gone while WhatsApp still sends, and is once everything came", async () => {
    const w = groupWorld(() => {}, { idleCloseMs: 60_000 });
    const ask = () => w.wa.readChat({ chat: "Swimming" }).catch((e) => e.code);
    expect(await ask()).toBe("STILL_CATCHING_UP");
    w.sockets[0].sentAll();
    await sleep(200);
    expect(await ask()).toBe("CHAT_NOT_FOUND");
  });
});
