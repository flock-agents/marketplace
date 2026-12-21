// A pretend Baileys socket and the service wired to it, for the WhatsApp connector's tests. Each test
// scripts what WhatsApp does on each connection (`script(sock, n)`, n counting from 0).
import { mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { WhatsAppService, type Timings } from "../../skills/whatsapp/server/_whatsapp";
import type { AuthHandle, WASocketLike } from "../../skills/whatsapp/server/_socket";

type Handler = (arg: any) => void;

export class MockSocket implements WASocketLike {
  private handlers = new Map<string, Handler[]>();
  ev = {
    on: (event: string, fn: Handler) => { this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]); },
    /** Baileys' buffer: gives out what it holds back (`heldBack`). */
    flush: () => { const held = this.heldBack.splice(0); for (const messages of held) this.emit("messages.upsert", { type: "append", messages }); },
    off: (event: string, fn: Handler) => { this.handlers.set(event, (this.handlers.get(event) ?? []).filter((f) => f !== fn)); },
  };
  /** Batches Baileys took from WhatsApp and has not given out yet. */
  heldBack: any[][] = [];
  user = null;
  ended = false;
  pairing: string[] = [];
  sent: Array<{ jid: string; content: Record<string, unknown> }> = [];
  loggedOut = false;
  /** Never called by the connector: a media download or a profile picture or presence ask would show here. */
  forbidden: string[] = [];
  downloadMediaMessage = () => { this.forbidden.push("downloadMediaMessage"); };
  updateMediaMessage = () => { this.forbidden.push("updateMediaMessage"); };
  profilePictureUrl = () => { this.forbidden.push("profilePictureUrl"); };
  presenceSubscribe = () => { this.forbidden.push("presenceSubscribe"); };
  sendPresenceUpdate = () => { this.forbidden.push("sendPresenceUpdate"); };
  groups: Record<string, { id: string; subject: string }> = {};
  pairingCode = "k7qd2m9x";
  /** The app-state versions the link keeps (the world's, shared by its connections). */
  appState: Record<string, unknown> = {};
  /** What WhatsApp's contacts collection holds: a full sync gives all, a later one only `contactChanges`. */
  contacts: any[] = [];
  contactChanges: any[] = [];
  /** Each app-state sync asked for: its collections and whether it was a first (full) one. */
  resyncs: Array<{ collections: string[]; initial: boolean }> = [];
  /** A sync that never answers (WhatsApp slow), or fails. */
  resyncMode: "ok" | "hang" | "fail" = "ok";

  emit(event: string, arg: any): void { for (const f of this.handlers.get(event) ?? []) f(arg); }
  /** Connected, with nothing waiting: WhatsApp says at once that it sent everything. */
  open(): void { this.connect(); this.sentAll(); }
  /** Connected only: what waited is still to come. */
  connect(): void { this.emit("connection.update", { connection: "open" }); }
  /** WhatsApp's end marker: everything that waited was sent. */
  sentAll(): void { this.emit("connection.update", { receivedPendingNotifications: true }); }
  close(code: number, message = "closed"): void {
    this.emit("connection.update", { connection: "close", lastDisconnect: { error: { message, output: { statusCode: code } } } });
  }
  qr(qr = "2@qr-ref"): void { this.emit("connection.update", { qr }); }

  async requestPairingCode(phone: string): Promise<string> { this.pairing.push(phone); return this.pairingCode; }
  async sendMessage(jid: string, content: Record<string, unknown>): Promise<any> {
    this.sent.push({ jid, content });
    return { key: { id: `S${this.sent.length}`, remoteJid: jid, fromMe: true }, message: { conversation: content.text }, messageTimestamp: Math.floor(Date.now() / 1000) };
  }
  async logout(): Promise<void> { this.loggedOut = true; }
  /** The numbers on WhatsApp (digits only), and each number asked about. */
  onWhatsAppNumbers = new Set<string>(["919632104368"]);
  whatsAppAsks: string[] = [];
  onWhatsAppFails = false;
  async onWhatsApp(...phones: string[]) {
    this.whatsAppAsks.push(...phones);
    if (this.onWhatsAppFails) throw new Error("timed out");
    return phones.map((p) => ({ jid: `${p.replace("+", "")}@s.whatsapp.net`, exists: this.onWhatsAppNumbers.has(p.replace("+", "")) }));
  }
  /** How many times the groups were asked for, and whether the ask fails. */
  groupFetches = 0;
  groupsMode: "ok" | "fail" | "hang" = "ok";
  async groupFetchAllParticipating() {
    this.groupFetches++;
    if (this.groupsMode === "fail") throw Object.assign(new Error("rate-overlimit"), { data: 429 });
    if (this.groupsMode === "hang") return new Promise<never>(() => {});
    return this.groups;
  }
  async resyncAppState(collections: string[], initial: boolean): Promise<void> {
    this.resyncs.push({ collections, initial });
    if (this.resyncMode === "hang") return new Promise(() => {});
    if (this.resyncMode === "fail") throw new Error("failed to sync");
    this.emit("contacts.upsert", initial ? this.contacts : this.contactChanges);
    for (const c of collections) this.appState[c] = { version: 1 };
  }
  end(): void { this.ended = true; }
}

export const FAST: Partial<Timings> = {
  openWaitMs: 300, catchUpWaitMs: 200, settleMs: 5, linkWindowMs: 400, firstQrWaitMs: 300, historyWaitMs: 100, contactsWaitMs: 100, groupsWaitMs: 100, reconnectDelayMs: 1,
  idleCloseMs: 60, sendGapMs: 20, sendJitterMinMs: 1_000, sendJitterMaxMs: 3_000,
};

export interface World {
  dir: string;
  wa: WhatsAppService;
  sockets: MockSocket[];
  auth: { linked: boolean; cleared: number; saved: number };
  qrImages: string[];
  /** Every wait the service asked for (send pacing and jitter, reconnect backoff); each really waits at most 30 ms. */
  sleeps: number[];
}

/** The linked account's own WhatsApp user id the pretend link holds (its device 7). */
export const OWN_JID = "919876545678:7@s.whatsapp.net";

/** A service on a fresh data folder. `linked`: a finished link is saved already. `me`: the link's own
 *  user id (OWN_JID by default; it only counts once linked, as in Baileys). */
export function world(script: (sock: MockSocket, n: number, w: World) => void, opts: { linked?: boolean; me?: string; timings?: Partial<Timings>; random?: () => number; now?: () => number } = {}): World {
  const dir = mkdtempSync(join(tmpdir(), "wa-service-"));
  const auth = { linked: !!opts.linked, cleared: 0, saved: 0 };
  const sockets: MockSocket[] = [];
  const qrImages: string[] = [];
  const appState: Record<string, unknown> = {};
  const keys = { get: async (type: string, ids: string[]) => (type === "app-state-sync-version" ? Object.fromEntries(ids.filter((i) => appState[i]).map((i) => [i, appState[i]])) : {}) };
  const handle = (): AuthHandle => ({ state: { creds: { me: { id: opts.me ?? OWN_JID } }, keys }, saveCreds: async () => { auth.saved++; }, registered: () => auth.linked });
  const sleeps: number[] = [];
  const w = { dir, sockets, auth, qrImages, sleeps } as World;
  w.wa = new WhatsAppService({
    dataDir: dir,
    timeZone: "UTC",
    timings: { ...FAST, ...opts.timings },
    random: opts.random ?? (() => 0.5),
    ...(opts.now ? { now: opts.now } : {}),
    sleep: (ms) => { sleeps.push(ms); return new Promise((r) => setTimeout(r, Math.min(ms, 30))); },
    loadAuth: async () => handle(),
    clearAuth: () => { auth.linked = false; auth.cleared++; },
    qrImage: async (qr) => { qrImages.push(qr); return `data:image/png;base64,${Buffer.from(qr).toString("base64")}`; },
    openSocket: async () => {
      const sock = new MockSocket();
      sock.appState = appState;
      const n = sockets.length;
      sockets.push(sock);
      setTimeout(() => script(sock, n, w), 1);
      return sock;
    },
  });
  return w;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `done()`, for as long as a busy machine needs; what the test then expects says whether it came. */
export async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (const end = Date.now() + 20_000; !(await done()) && Date.now() < end;) await sleep(10);
}

/** A link's waits, long enough that a busy machine never ends one before the test's script does. */
export const LINK_IN_ITS_TIME: Partial<Timings> = { openWaitMs: 20_000, linkWindowMs: 20_000, firstQrWaitMs: 20_000 };

/** The link is over, and its connections are closed. */
export const linkDone = (w: World): Promise<void> =>
  until(async () => ((await w.wa.linkStatus()) as any).link.phase !== "waiting" && w.sockets.every((s) => s.ended));

/** The refusal code `p` rejects with, or null. */
export async function codeOf(p: Promise<unknown>): Promise<string | null> {
  try { await p; return null; } catch (e: any) { return e?.code ?? String(e); }
}

/** A chat list and a few messages, as WhatsApp sends them when a device is linked. */
export function history(now = Date.now()) {
  const s = Math.floor(now / 1000);
  return {
    isLatest: true,
    contacts: [{ id: "919811111111@s.whatsapp.net", name: "Mom" }, { id: "919822222222@s.whatsapp.net", notify: "Ravi" }],
    chats: [
      { id: "919811111111@s.whatsapp.net", conversationTimestamp: s - 60, unreadCount: 1 },
      { id: "1203630001@g.us", name: "School Parents", conversationTimestamp: s - 120 },
      { id: "status@broadcast", conversationTimestamp: s },
    ],
    messages: [
      { key: { id: "M1", remoteJid: "919811111111@s.whatsapp.net", fromMe: false }, message: { conversation: "Dinner at 8?" }, messageTimestamp: s - 60, pushName: "Mummy" },
      { key: { id: "M2", remoteJid: "1203630001@g.us", participant: "919822222222@s.whatsapp.net", fromMe: false }, pushName: "Ravi",
        message: { imageMessage: { caption: "Sports day notice", url: "https://mmg.whatsapp.net/x", mediaKey: "k", fileLength: 120000 } }, messageTimestamp: s - 130 },
      { key: { id: "M3", remoteJid: "1203630001@g.us", participant: "919822222222@s.whatsapp.net", fromMe: false }, pushName: "Ravi",
        message: { documentWithCaptionMessage: { message: { documentMessage: { fileName: "circular.pdf", fileLength: { low: 2048, high: 0 }, url: "https://mmg.whatsapp.net/y" } } } }, messageTimestamp: s - 120 },
      { key: { id: "M4", remoteJid: "status@broadcast", participant: "919822222222@s.whatsapp.net" }, message: { conversation: "my status" }, messageTimestamp: s },
      { key: { id: "M5", remoteJid: "919811111111@s.whatsapp.net" }, message: { reactionMessage: { text: "👍" } }, messageTimestamp: s },
    ],
  };
}

/** A linked world whose every connection opens and gets `history` once. */
export function linkedWorld(onSock?: (sock: MockSocket, n: number) => void): World {
  return world((sock, n) => {
    sock.open();
    if (n === 0) sock.emit("messaging-history.set", history());
    onSock?.(sock, n);
  }, { linked: true });
}

/** `count` messages of a group (School Parents), a minute apart, numbered from `from`: what waited while away. */
export function waiting(count: number, from = 0, group = "1203630001@g.us"): any[] {
  const start = Math.floor(Date.now() / 1000) - 24 * 3600;
  return Array.from({ length: count }, (_, i) => ({
    key: { id: `W${from + i}`, remoteJid: group, participant: "919822222222@s.whatsapp.net", fromMe: false },
    pushName: "Ravi", message: { conversation: `notice ${from + i}` }, messageTimestamp: start + (from + i) * 60,
  }));
}
