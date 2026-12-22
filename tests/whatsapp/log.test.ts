// WhatsApp connector: what reaches its log (stderr). An error's text can hold a word of a message, a phone number, a
// WhatsApp id or a part of a key, so only what failed, the error's kind and a plain code are written.
//
// Run: bun test tests/whatsapp/log.test.ts
import { afterAll, afterEach, beforeEach, describe, expect, it, setDefaultTimeout, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { errorKind } from "../../skills/whatsapp/server/_log";
import * as bundle from "../../skills/whatsapp/server/lib/baileys.bundle.js";
import { realSocketFactory, type BaileysLib } from "../../skills/whatsapp/server/_socket";
import { Store } from "../../skills/whatsapp/server/_store";
import { linkedWorld } from "./_mock";

// Some tests start the real server: on a busy computer its start alone can pass bun's 5 seconds.
setDefaultTimeout(30_000);

const PRIVATE = "919800000001@s.whatsapp.net wrote: the fee is due, key 5Gh2kQ";
const serverDir = join(import.meta.dir, "../../skills/whatsapp/server");
const dir = mkdtempSync(join(tmpdir(), "wa-log-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("an error in the log", () => {
  it("is its kind, with a plain code when it has one", () => {
    expect(errorKind(new TypeError(PRIVATE))).toBe("TypeError");
    expect(errorKind(Object.assign(new Error(PRIVATE), { code: "ENOSPC" }))).toBe("Error ENOSPC");
    expect(errorKind(Object.assign(new Error(PRIVATE), { data: 429, output: { statusCode: 500 } }))).toBe("Error 429");
    expect(errorKind(Object.assign(new Error(PRIVATE), { output: { statusCode: 428 } }))).toBe("Error 428");
  });

  it("never shows a code that could be data, nor a thing thrown that is no error", () => {
    for (const code of [919800000001, "919800000001", PRIVATE, { PRIVATE }]) expect(errorKind(Object.assign(new Error(PRIVATE), { code }))).toBe("Error");
    expect(errorKind(PRIVATE)).toBe("unknown");
  });

  it("goes through _log.ts everywhere: no other file of the server writes to the console", () => {
    const writing = readdirSync(serverDir).filter((f) => f.endsWith(".ts") && /console\.|process\.stderr/.test(readFileSync(join(serverDir, f), "utf8")));
    expect(writing).toEqual(["_log.ts"]);
  });
});

describe("the library's own log", () => {
  it("is silent, and no setting turns it on", async () => {
    let logger: any;
    const lib = { ...bundle, fetchLatestWaWebVersion: async () => ({ version: [2, 3000, 1], isLatest: true }), makeWASocket: (config: any) => { logger = config.logger; return {}; } } as unknown as BaileysLib;
    const auth = { state: { creds: {}, keys: {} }, saveCreds: async () => {}, registered: () => true };
    const anySetting = new Proxy({}, { get: (_, name) => (String(name).includes("LOG") ? "trace" : undefined) });
    await realSocketFactory(lib, anySetting)(auth);
    expect([logger.level, logger.child({}).level]).toEqual(["silent", "silent"]);
  });
});

describe("the server's own process", () => {
  /** What the real server writes to stderr when `failing` runs inside it; it is asked to stop once it wrote something. */
  async function stderrOf(failing: string): Promise<{ stderr: string; code: number | null }> {
    const preload = join(dir, "failing.ts");
    writeFileSync(preload, `setTimeout(() => { ${failing} }, 1_500);`);
    const proc = Bun.spawn(["bun", "--preload", preload, join(serverDir, "server.ts")], { stdin: "pipe", stdout: "ignore", stderr: "pipe", env: { PATH: process.env.PATH ?? "", MCP_DATA_DIR: dir }, cwd: tmpdir() });
    const ended = proc.exited;
    let stderr = "";
    const decoder = new TextDecoder();
    for await (const part of proc.stderr) {
      stderr += decoder.decode(part);
      proc.kill("SIGTERM");
    }
    return { stderr, code: await ended };
  }

  it("a promise nobody waited for that fails leaves one line without its text, and the server goes on", async () => {
    const { stderr, code } = await stderrOf(`void Promise.reject(new TypeError(${JSON.stringify(PRIVATE)}));`);
    expect(stderr).toBe("[whatsapp] unhandled: TypeError\n");
    expect(code).toBe(0);
  });

  it("an error nobody caught leaves one line without its text, and the server goes on", async () => {
    const { stderr, code } = await stderrOf(`throw new RangeError(${JSON.stringify(PRIVATE)});`);
    expect(stderr).toBe("[whatsapp] uncaught: RangeError\n");
    expect(code).toBe(0);
  });
});

describe("what fails while it works", () => {
  let said: ReturnType<typeof spyOn>;
  const lines = () => said.mock.calls.map((c: unknown[]) => c.join(" "));
  beforeEach(() => { said = spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { said.mockRestore(); });

  it("the groups' names, and the last messages held back", async () => {
    const w = linkedWorld((sock) => {
      sock.groupFetchAllParticipating = async () => { throw Object.assign(new Error(PRIVATE), { data: 429 }); };
      (sock.ev as any).flush = () => { throw new TypeError(PRIVATE); };
    });
    try { await w.wa.listChats({}); } finally { w.wa.shutdown(); rmSync(w.dir, { recursive: true, force: true }); }
    expect(lines()).toContain("[whatsapp] group fetch (session start) failed: Error 429");
    expect(lines()).toContain("[whatsapp] taking in the last messages failed: TypeError");
    expect(lines().join()).not.toContain(PRIVATE);
  });

  it("saving the chats", async () => {
    const folder = join(dir, "store");
    mkdirSync(folder);
    const store = new Store(folder);
    store.save = () => { throw Object.assign(new Error(PRIVATE), { code: "ENOSPC" }); };
    store.saveSoon();
    for (let i = 0; i < 500 && !lines().length; i++) await Bun.sleep(20);
    expect(lines()).toEqual(["[whatsapp] saving the chats failed: Error ENOSPC"]);
  });

  const cipher = join(import.meta.dir, "../../tools/whatsapp-bundle/node_modules/libsignal/src/session_cipher.js");
  it.skipIf(!existsSync(cipher))("a message the library cannot decrypt", async () => {
    const SessionCipher = (await import(cipher)).default;
    const failing = { doDecryptWhisperMessage: async () => { throw new TypeError(PRIVATE); } };
    await expect(SessionCipher.prototype.decryptWithSessions.call(failing, new Uint8Array(), [{}])).rejects.toThrow("No matching sessions");
    expect(lines()).toEqual(["Failed to decrypt message with any known session...", "Session error: TypeError"]);
  });
});
