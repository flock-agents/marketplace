// WhatsApp connector: the pinned Baileys with our patch (tools/whatsapp-bundle/patches, upstream PR #3014) under the real
// service, against a stand-in for WhatsApp's server that hands over what waited 100 items per ask, as WhatsApp does, and
// says it is done only when nothing is left. The unpatched library asks once and stalls. Only the encryption and the
// WebSocket are stood in for. package.test.ts checks the shipped bundle is built from these same patched files.
//
// Needs tools/whatsapp-bundle installed (bun install there). Run: bun test tests/whatsapp/offline-batches.test.ts
import { afterAll, describe, expect, it, mock } from "bun:test";
import { EventEmitter } from "events";
import { existsSync, mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { WhatsAppService } from "../../skills/whatsapp/server/_whatsapp";
import { loadAuth, socketConfig, type BaileysLib } from "../../skills/whatsapp/server/_socket";

const LIB = join(import.meta.dir, "../../tools/whatsapp-bundle/node_modules/@whiskeysockets/baileys/lib");
const installed = existsSync(LIB);
const BATCH = 100;
const GROUPS = ["1203630001@g.us", "1203630002@g.us"];
const SERVER = "s.whatsapp.net";
type Node = { tag: string; attrs: Record<string, string>; content?: any };

/** What waits for this device on WhatsApp's server, and how often it was asked for. */
let queue: Node[] = [];
let asked = 0;
let decode: (b: Buffer) => Promise<Node>;

class FakeServer extends EventEmitter {
  isOpen = false; isClosed = false; isClosing = false; isConnecting = false;
  constructor(public url: URL, public config: any) { super(); this.setMaxListeners(0); }
  connect(): void { this.isOpen = true; setTimeout(() => this.emit("open"), 1); }
  async close(): Promise<void> { this.isOpen = false; this.isClosed = true; }
  send(data: Uint8Array, cb?: (e?: Error) => void): boolean { cb?.(); void this.answer(Buffer.from(data)); return true; }
  private give(...nodes: any[]): void { this.emit("message", nodes); }

  private async answer(data: Buffer): Promise<void> {
    const node = await decode(data).catch(() => null);
    if (!node) {
      if (!this.greeted) { this.greeted = true; this.give(new Uint8Array()); }
      else this.give({ tag: "success", attrs: { t: "1" } }, { tag: "ib", attrs: { from: SERVER }, content: [{ tag: "offline_preview", attrs: { count: String(queue.length) } }] });
      return;
    }
    if (node.tag === "iq") this.give({ tag: "iq", attrs: { id: node.attrs.id, type: "result", from: SERVER }, content: [{ tag: "count", attrs: { value: "100" } }] });
    if (node.tag === "ib" && node.content?.[0]?.tag === "offline_batch") {
      asked++;
      this.give(...queue.splice(0, Number(node.content[0].attrs.count)));
      if (!queue.length) this.give({ tag: "ib", attrs: { from: SERVER }, content: [{ tag: "offline", attrs: { count: "0" } }] });
    }
  }
  private greeted = false;
}

const dirs: string[] = [];
afterAll(() => { mock.restore(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

describe.skipIf(!installed)("what waited while away, over the real library", () => {
  it("250 waiting messages all arrive on one connection, asked for batch by batch, then the read is complete", async () => {
    mock.module(join(LIB, "Utils/noise-handler.js"), () => ({
      makeNoiseHandler: () => ({
        encodeFrame: (d: Uint8Array) => d, encrypt: (d: Uint8Array) => d, processHandshake: () => new Uint8Array(), finishInit: async () => {},
        decodeFrame: async (frames: any[], onFrame: (f: any) => void) => { for (const f of frames) onFrame(f); },
      }),
    }));
    mock.module(join(LIB, "Socket/Client/index.js"), () => ({ WebSocketClient: FakeServer }));
    const lib = (await import(join(LIB, "index.js"))) as unknown as BaileysLib & { decodeBinaryNode: typeof decode };
    decode = lib.decodeBinaryNode;
    const start = Math.floor(Date.now() / 1000) - 24 * 3600;
    queue = Array.from({ length: 250 }, (_, i) => ({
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
});
