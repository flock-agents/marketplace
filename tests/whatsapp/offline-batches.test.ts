// WhatsApp connector: the pinned Baileys with our patch (tools/whatsapp-bundle/patches, upstream PR #3014) under the real
// service, against a stand-in for WhatsApp's server that hands over what waited 100 items per ask, as WhatsApp does, and
// says it is done only when nothing is left. The unpatched library asks once and stalls. Only the encryption and the
// WebSocket are stood in for. package.test.ts checks the shipped bundle is built from these same patched files.
//
// Needs tools/whatsapp-bundle installed (bun install there). Run: bun test tests/whatsapp/offline-batches.test.ts
import { afterAll, beforeAll, describe, expect, it, mock, spyOn } from "bun:test";
import { createCipheriv, createHmac, randomBytes } from "crypto";
import { EventEmitter } from "events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { deflateSync } from "zlib";
import { WhatsAppService } from "../../skills/whatsapp/server/_whatsapp";
import { loadAuth, socketConfig, type BaileysLib } from "../../skills/whatsapp/server/_socket";
import { until } from "./_mock";

const LIB = join(import.meta.dir, "../../tools/whatsapp-bundle/node_modules/@whiskeysockets/baileys/lib");
const installed = existsSync(LIB);
const BATCH = 100;
const GROUPS = ["1203630001@g.us", "1203630002@g.us"];
const SERVER = "s.whatsapp.net";
type Node = { tag: string; attrs: Record<string, string>; content?: any };

/** What waits for this device on WhatsApp's server, and how often it was asked for. */
let queue: Node[] = [];
let asked = 0;
/** What this device said it received. */
let acked: string[] = [];
/** WhatsApp says it sent everything once nothing is left. */
let saysDone = true;
/** What the server waits for before it hands over batch `n`. */
let beforeBatch: (n: number) => Promise<void> = async () => {};
let decode: (b: Buffer) => Promise<Node>;
/** The connection open now. */
let server: FakeServer;

class FakeServer extends EventEmitter {
  isOpen = false; isClosed = false; isClosing = false; isConnecting = false;
  constructor(public url: URL, public config: any) { super(); this.setMaxListeners(0); server = this; }
  connect(): void { this.isOpen = true; setTimeout(() => this.emit("open"), 1); }
  async close(): Promise<void> { this.isOpen = false; this.isClosed = true; }
  send(data: Uint8Array, cb?: (e?: Error) => void): boolean { cb?.(); void this.answer(Buffer.from(data)); return true; }
  give(...nodes: any[]): void { this.emit("message", nodes); }

  private async answer(data: Buffer): Promise<void> {
    const node = await decode(data).catch(() => null);
    if (!node) {
      if (!this.greeted) { this.greeted = true; this.give(new Uint8Array()); }
      else this.give({ tag: "success", attrs: { t: "1" } }, { tag: "ib", attrs: { from: SERVER }, content: [{ tag: "offline_preview", attrs: { count: String(queue.length) } }] });
      return;
    }
    if (node.tag === "ack") acked.push(node.attrs.id);
    if (node.tag === "iq") this.give({ tag: "iq", attrs: { id: node.attrs.id, type: "result", from: SERVER }, content: [{ tag: "count", attrs: { value: "100" } }] });
    if (node.tag === "ib" && node.content?.[0]?.tag === "offline_batch") {
      await beforeBatch(++asked);
      this.give(...queue.splice(0, Number(node.content[0].attrs.count)));
      if (!queue.length && saysDone) this.give({ tag: "ib", attrs: { from: SERVER }, content: [{ tag: "offline", attrs: { count: "0" } }] });
    }
  }
  private greeted = false;
}

const dirs: string[] = [];
afterAll(() => { mock.restore(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

let lib: BaileysLib & { decodeBinaryNode: typeof decode };

/** The service over the real library, with `count` messages of two groups waiting for it. */
async function serviceWith(count: number): Promise<{ wa: WhatsAppService; dir: string }> {
  asked = 0;
  acked = [];
  const start = Math.floor(Date.now() / 1000) - 24 * 3600;
  queue = Array.from({ length: count }, (_, i) => ({
    tag: "message",
    attrs: { id: `W${i}`, from: GROUPS[i % 2], participant: `919822222222@${SERVER}`, t: String(start + i * 60), type: "text", notify: "Ravi", offline: "0" },
    content: [{ tag: "plaintext", attrs: {}, content: lib.proto.Message.encode({ conversation: `notice ${i}` }).finish() }],
  }));
  const dir = mkdtempSync(join(tmpdir(), "wa-offline-"));
  dirs.push(dir);
  const silent: any = { level: "silent", child: () => silent, trace() {}, debug() {}, info() {}, warn() {}, error() {} };
  const wa = new WhatsAppService({
    dataDir: dir, timeZone: "UTC", qrImage: async () => "", clearAuth: () => {},
    loadAuth: async () => {
      const auth = await loadAuth(lib, dir);
      Object.assign(auth.state.creds, { registered: true, accountSyncCounter: 1, me: { id: `919876545678:7@${SERVER}`, name: "Asha" } });
      return auth;
    },
    openSocket: async (auth) => lib.makeWASocket(socketConfig(lib, { env: {}, auth, version: [2, 3000, 1], logger: silent })),
    timings: { catchUpWaitMs: 20_000, settleMs: 300, groupsWaitMs: 100, contactsWaitMs: 100 },
  });
  return { wa, dir };
}

/** WhatsApp's word that the waiting message `id` was changed, sent by its own sender or by `by`. */
function changed(id: string, protocolMessage: Record<string, unknown>, by?: string): Node {
  const { attrs } = queue.find((n) => n.attrs.id === id)!;
  const key = { remoteJid: attrs.from, id, participant: attrs.participant, fromMe: false };
  return { tag: "message", attrs: { ...attrs, id: `${id}-changed-${by ?? "self"}`, participant: by ?? attrs.participant }, content: [{ tag: "plaintext", attrs: {}, content: lib.proto.Message.encode({ protocolMessage: { key, ...protocolMessage } } as any).finish() }] };
}

/** The messages on disk: what a hard kill now would leave. */
function onDisk(dir: string): number {
  const file = join(dir, "store.json");
  if (!existsSync(file)) return 0;
  return Object.values(JSON.parse(readFileSync(file, "utf8")).chats as Record<string, { messages: unknown[] }>).reduce((sum, c) => sum + c.messages.length, 0);
}

describe.skipIf(!installed)("what waited while away, over the real library", () => {
  beforeAll(async () => {
    mock.module(join(LIB, "Utils/noise-handler.js"), () => ({
      makeNoiseHandler: () => ({
        encodeFrame: (d: Uint8Array) => d, encrypt: (d: Uint8Array) => d, processHandshake: () => new Uint8Array(), finishInit: async () => {},
        decodeFrame: async (frames: any[], onFrame: (f: any) => void) => { for (const f of frames) { if (f?.unreadable) throw new Error(f.unreadable); onFrame(f); } },
      }),
    }));
    mock.module(join(LIB, "Socket/Client/index.js"), () => ({ WebSocketClient: FakeServer }));
    lib = (await import(join(LIB, "index.js"))) as unknown as typeof lib;
    decode = lib.decodeBinaryNode;
  });

  it("250 waiting messages all arrive on one connection, asked for batch by batch, then the read is complete", async () => {
    saysDone = true;
    const { wa } = await serviceWith(250);
    try {
      for (const [g, chat] of GROUPS.entries()) {
        const texts: string[] = [];
        let r: any = await wa.readChat({ chat, count: 30, after: "none" });
        expect(r.freshness.complete).toBe(true);
        for (;; r = await wa.readChat({ chat, count: 30, after: r.next })) {
          texts.push(...r.messages.map((m: any) => m.text));
          if (!r.more) break;
        }
        expect(texts).toEqual(Array.from({ length: 125 }, (_, i) => `notice ${2 * i + g}`));
      }
      expect(asked).toBe(Math.ceil(250 / BATCH));
    } finally { wa.shutdown(); }
  }, 60_000);

  it("a message edited, and one deleted, in a later batch than theirs: the edit is read, the deleted one is not", async () => {
    saysDone = true;
    const { wa } = await serviceWith(BATCH);
    const { MESSAGE_EDIT, REVOKE } = lib.proto.Message.ProtocolMessage.Type;
    const later = [changed("W50", { type: MESSAGE_EDIT, editedMessage: { conversation: "class moved to 5 pm" }, timestampMs: Date.now() }), changed("W52", { type: REVOKE })];
    // The first batch is taken in before the second is handed over.
    beforeBatch = async (n) => { if (n === 2) { await until(() => (wa.store.chatById(GROUPS[0])?.messages.length ?? 0) === BATCH / 2); } };
    queue.push(...later);
    try {
      const r: any = await wa.readChat({ chat: GROUPS[0], count: 30, after: "W48" });
      expect(r.messages.slice(0, 2).map((m: any) => m.text)).toEqual(["class moved to 5 pm", "notice 54"]);
    } finally { wa.shutdown(); beforeBatch = async () => {}; }
  }, 60_000);

  it("edits in the same batch as their message: its sender's is taken, another member's never, whichever comes last", async () => {
    saysDone = true;
    const { wa } = await serviceWith(6);
    const edit = (id: string, conversation: string, by?: string) => changed(id, { type: lib.proto.Message.ProtocolMessage.Type.MESSAGE_EDIT, editedMessage: { conversation }, timestampMs: Date.now() }, by);
    const other = `919833333333@${SERVER}`;
    queue.push(edit("W0", "forged", other), edit("W2", "moved to 5"), edit("W2", "forged", other), edit("W4", "forged", other), edit("W4", "moved to 6"));
    try {
      const r: any = await wa.readChat({ chat: GROUPS[0], count: 30, after: "none" });
      expect(r.messages.map((m: any) => m.text)).toEqual(["notice 0", "moved to 5", "moved to 6"]);
    } finally { wa.shutdown(); }
  }, 60_000);

  it("a contact's status update that waits among them is acknowledged, never read: it holds nothing back", async () => {
    saysDone = true;
    const { wa } = await serviceWith(4);
    const status = Buffer.from(lib.proto.Message.encode({ conversation: "on holiday" }).finish());
    queue.splice(1, 0, { tag: "status", attrs: { id: "ST", from: "status@broadcast", participant: `919833333333@${SERVER}`, t: "1766300000", type: "text", offline: "0" }, content: [{ tag: "plaintext", attrs: {}, content: status }] });
    try {
      const { chats }: any = await wa.listChats({});
      expect(chats.map((c: any) => c.id).sort()).toEqual(GROUPS);
      await until(() => acked.includes("ST"));
      expect(acked).toContain("ST");
      expect(((await wa.search({ query: "on holiday" })) as any).messages).toEqual([]);
    } finally { wa.shutdown(); }
  }, 60_000);

  it("what the library cannot read or handle leaves one line with the error's kind, never its text; the other messages still come", async () => {
    saysDone = true;
    const { wa } = await serviceWith(6);
    const words = "919822222222 wrote: fees are due";
    queue.splice(3, 0, { tag: "message", get attrs(): Record<string, string> { throw new TypeError(words); } });
    const said = spyOn(console, "error").mockImplementation(() => {});
    const lines = () => said.mock.calls.map((c) => c.join(" "));
    try {
      const r: any = await wa.readChat({ chat: GROUPS[0], count: 30, after: "none" });
      expect(r.messages.map((m: any) => m.text)).toEqual(["notice 0", "notice 2", "notice 4"]);
      expect(lines()).toEqual(["[whatsapp] error in handling received frame: TypeError"]);
      server.give({ unreadable: words });
      await until(() => lines().length === 2);
      expect(lines()[1]).toBe("[whatsapp] error in decoding frame: Error");
    } finally { said.mockRestore(); wa.shutdown(); }
  }, 60_000);

  /** Reads six waiting messages with `broken` among them; what the log says. */
  async function logOfReading(broken: Node): Promise<string[]> {
    saysDone = true;
    const { wa } = await serviceWith(6);
    queue.splice(3, 0, broken);
    const said = spyOn(console, "error").mockImplementation(() => {});
    try {
      const r: any = await wa.readChat({ chat: GROUPS[0], count: 30, after: "none" });
      expect(r.messages.map((m: any) => m.text)).toEqual(["notice 0", "notice 2", "notice 4"]);
      return said.mock.calls.map((c) => c.join(" "));
    } finally { said.mockRestore(); wa.shutdown(); }
  }
  const waiting = (attrs: Record<string, string>, content: unknown): Node =>
    ({ tag: "message", attrs: { id: "BROKEN", from: GROUPS[0], participant: `919833333333@${SERVER}`, t: "1766300000", type: "text", offline: "0", ...attrs }, content });

  it("a waiting message that cannot be decrypted leaves one line with the error's kind", async () => {
    const lines = await logOfReading(waiting({}, [{ tag: "enc", attrs: { type: "skmsg", v: "2" }, content: Buffer.from("fees are due") }]));
    expect(lines).toEqual([expect.stringMatching(/^\[whatsapp\] failed to decrypt message: \w+$/)]);
  });

  it("a waiting message that cannot be handled, its sender unreadable, leaves one line with the error's kind", async () => {
    const lines = await logOfReading(waiting({ from: "919833333333 wrote" }, [{ tag: "plaintext", attrs: {}, content: Buffer.from("fees are due") }]));
    expect(lines).toEqual(["[whatsapp] error in handling message: Error 500"]);
  });

  it("a signature made with someone else's key is refused (what the check of WhatsApp's own certificate rests on)", () => {
    const { Curve } = lib as any;
    const [own, other] = [Curve.generateKeyPair(), Curve.generateKeyPair()];
    const signature = Curve.sign(own.private, Buffer.from("certificate"));
    expect([own, other].map((k) => Curve.verify(k.public, Buffer.from("certificate"), signature))).toEqual([true, false]);
  });

  it("the chat list and the saved contact names, which come as encrypted files, are unpacked; a file changed on the way is refused", async () => {
    const l = lib as any;
    const realFetch = globalThis.fetch;
    /** What WhatsApp's file server holds for `content`: encrypted, with its check at the end. */
    const file = async (content: Uint8Array, type: string) => {
      const mediaKey = randomBytes(32);
      const { iv, cipherKey, macKey } = await l.getMediaKeys(mediaKey, type);
      const cipher = createCipheriv("aes-256-cbc", cipherKey, iv);
      const sealed = Buffer.concat([cipher.update(content), cipher.final()]);
      return { ref: { mediaKey, directPath: "/v/t62/file.enc" }, bytes: Buffer.concat([sealed, createHmac("sha256", macKey).update(iv).update(sealed).digest().subarray(0, 10)]) };
    };
    const serve = (bytes: Buffer) => { globalThis.fetch = (async () => new Response(new Uint8Array(bytes))) as any; };
    try {
      // Large enough to come in several pieces.
      const conversations = Array.from({ length: 3_000 }, (_, i) => ({ id: `12036300${i}@g.us`, name: `Group ${i} ${randomBytes(40).toString("hex")}` }));
      const { INITIAL_BOOTSTRAP } = l.proto.HistorySync.HistorySyncType;
      const list = await file(deflateSync(l.proto.HistorySync.encode({ syncType: INITIAL_BOOTSTRAP, conversations }).finish()), "md-msg-hist");
      serve(list.bytes);
      expect((await l.downloadAndProcessHistorySyncNotification(list.ref, {})).chats).toHaveLength(3_000);
      const names = await file(Buffer.from("saved names"), "md-app-state");
      serve(names.bytes);
      expect((await l.downloadExternalBlob(names.ref, {})).toString()).toBe("saved names");
      names.bytes[0] ^= 1;
      await expect(l.downloadExternalBlob(names.ref, {})).rejects.toThrow("Media MAC mismatch");
    } finally { globalThis.fetch = realFetch; }
  }, 60_000);

  it("what WhatsApp handed over is on disk within seconds, long before it says it is done: a hard kill loses none of it", async () => {
    saysDone = false;
    const { wa, dir } = await serviceWith(280);
    const list = wa.listChats({}).catch(() => {});
    try {
      await until(() => asked > 0 && !queue.length);
      const from = Date.now();
      await until(() => onDisk(dir) === 280);
      expect(onDisk(dir)).toBe(280);
      // The library alone gives it out after 30 seconds.
      expect(Date.now() - from).toBeLessThan(15_000);
    } finally { wa.shutdown(); await list; }
  }, 60_000);
});
