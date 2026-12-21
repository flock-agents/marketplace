/**
 * WhatsApp: what the connector does, on top of one Baileys connection at a time.
 *
 * A session: the first call connects (taking in what arrived while away), later calls reuse that
 * connection, and it closes after a few idle minutes or when today's connected time runs out. WhatsApp
 * sends what came while away in batches and then says it is done: until it does, every read says it is
 * still catching up (`freshness`), and the connection stays open a little longer to take in the rest. A link
 * keeps its own connection while it waits for the person. Reads answer from the store (_store.ts).
 * The safety limits are in _limits.ts: sessions, connected time, a runaway guard on calls, the send
 * limits and pacing, and a pause when WhatsApp logs the device out or keeps refusing it.
 */
import { createHash } from "crypto";
import {
  addConnectedTime, clearPause, connectTimeLeft, LimitHit, LIMITS, minutesLeftToday, noteConnect, pause, pausedState, unreachableMessage,
  reserveSend, takeCall, takeSession, timeZoneOf, type LimitOpts,
} from "./_limits";
import { Store, newestIn, type StoredChat } from "./_store";
import { isGroupJid, type MediaNote, type StoredMessage } from "./_messages";
import { LINK_CODE_STEPS, LINK_QR_STEPS, QR_MESSAGE, linkCodeMessage } from "./_guide";
import { CONTACTS_COLLECTION, contactsSynced, deviceNameOf, type AuthHandle, type WASocketLike } from "./_socket";

/** A refusal the agent reads: a code and plain words. */
export class Fail extends Error { constructor(public code: string, msg: string) { super(msg); } }
export const fail = (code: string, msg: string): never => { throw new Fail(code, msg); };

export interface Timings {
  openWaitMs: number; settleMs: number; linkWindowMs: number;
  /** The longest calls wait, from when a connection was started, for WhatsApp to send all that came while away. */
  catchUpWaitMs: number;
  /** A connection still catching up is checked every `idleCloseMs` and stays only while another wait fits in this: about
   *  6 minutes after the last call. Under the 10 idle minutes after
   *  which Flock freezes this server: a frozen one would lose what comes. */
  catchUpStayMs: number;
  firstQrWaitMs: number; historyWaitMs: number; contactsWaitMs: number; reconnectDelayMs: number;
  idleCloseMs: number; sendGapMs: number; sendJitterMinMs: number; sendJitterMaxMs: number;
  /** How old the stored groups may get before a session start asks WhatsApp for them again. */
  groupsRefreshMs: number;
  /** The least time between two asks for the groups, so lookup misses never cause a storm of them. */
  groupsRetryGapMs: number;
  /** The longest a call waits for the groups. */
  groupsWaitMs: number;
}
export const TIMINGS: Timings = {
  openWaitMs: 30_000, catchUpWaitMs: 40_000, catchUpStayMs: 9 * 60_000, settleMs: 1_500, linkWindowMs: 4 * 60_000,
  firstQrWaitMs: 30_000, historyWaitMs: 40_000, contactsWaitMs: 20_000, reconnectDelayMs: 2_000,
  idleCloseMs: 3 * 60_000, sendGapMs: LIMITS.sendGapMs, sendJitterMinMs: 1_000, sendJitterMaxMs: 3_000,
  groupsRefreshMs: 24 * 60 * 60_000, groupsRetryGapMs: 10 * 60_000, groupsWaitMs: 15_000,
};
/** Reconnects one call (or one link) may make after its first try. */
export const MAX_RECONNECTS = 2;
/** Times a session may reconnect after a dropped connection (a lease move) before the next call is a new session. */
export const MAX_SESSION_RECONNECTS = 5;

export interface ServiceDeps {
  dataDir: string;
  openSocket(auth: AuthHandle): Promise<WASocketLike>;
  loadAuth(): Promise<AuthHandle>;
  clearAuth(): void;
  qrImage(qr: string): Promise<string>;
  now?(): number;
  sleep?(ms: number): Promise<void>;
  /** A number in [0, 1) for the send jitter. */
  random?(): number;
  timeZone?: string;
  timings?: Partial<Timings>;
}


/** WhatsApp's close codes (Baileys DisconnectReason). */
const CLOSE = { loggedOut: 401, forbidden: 403, multideviceMismatch: 411, connectionReplaced: 440, badSession: 500, restartRequired: 515 } as const;

const MAX_SEND_TEXT = 4000;
const LIST_PARAMS = ["chats", "to", "recipients", "recipient", "numbers", "number", "phone", "jid", "jids"];
const MASS_MENTION = /(^|[^\p{L}\p{N}_@])@(all|everyone|here|channel|group|members)\b/iu;

/** A close that is the network's doing, not WhatsApp's: the WebSocket failed (Baileys' "WebSocket
 *  Error (...)", often with code 500 or the upgrade's HTTP status), or the connection, the egress or
 *  TLS broke. */
const TRANSPORT_FAILURE = /WebSocket Error|Failed to connect|Proxy connection failed|ECONN[A-Z]*|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|\bTLS\b|SSL|certificate/i;
export const isTransportFailure = (message: string): boolean => TRANSPORT_FAILURE.test(message);

export type CloseKind = "logged_out" | "refused" | "replaced" | "failed";

/**
 * What a close means. Only WhatsApp's own verdict ends the link: a logout (401), a device mismatch
 * (411), or a bad session (500) WhatsApp sent as a stream error ("Stream Errored (...)", before or after
 * the connection opened). Baileys also gives 500 to a WebSocket that never connected and to its own
 * errors ("Cancelled", "All encryptions failed"), which say nothing about the link. A 403 the network
 * gave is no refusal either. Anything else is a failed connection: retried within the caps, counted
 * toward the pause.
 */
export function closeKind(code: number, message: string): CloseKind {
  const transport = isTransportFailure(message);
  if (code === CLOSE.loggedOut || code === CLOSE.multideviceMismatch) return "logged_out";
  if (code === CLOSE.badSession) return message.startsWith("Stream Errored") && !transport ? "logged_out" : "failed";
  if (code === CLOSE.forbidden) return transport ? "failed" : "refused";
  if (code === CLOSE.connectionReplaced) return "replaced";
  return "failed";
}

type Update = { kind: "qr"; qr: string } | { kind: "open" } | { kind: "newLogin" } | { kind: "closed"; code: number; message: string };

/** How often what Baileys holds back is taken in until everything came: WhatsApp counts it as delivered already. */
const TAKE_IN_EVERY_MS = 1_000;

/** One socket with its events fed into the store, and its connection updates queued for whoever waits. */
class Connection {
  private updates: Update[] = [];
  private waiters: Array<() => void> = [];
  historyDone = false;
  lastMessageAt = 0;
  /** When WhatsApp said it had sent everything that came while away (0: not yet). */
  private sentAllAt = 0;
  private allTakenIn = false;
  ended = false;
  /** WhatsApp's close code once it closed (0: closed here). */
  closeCode = 0;
  closeMessage = "";
  readonly openedAt: number;
  closedAt = 0;
  timeCounted = false;
  private endCalled = false;
  private readonly takingIn: ReturnType<typeof setInterval>;

  constructor(readonly sock: WASocketLike, readonly auth: AuthHandle, store: Store, private readonly now: () => number) {
    this.openedAt = now();
    this.takingIn = unref(setInterval(() => this.takeHeldBack(), TAKE_IN_EVERY_MS));
    const ev = sock.ev;
    ev.on("creds.update", () => { auth.saveCreds().catch(() => {}); });
    ev.on("messaging-history.set", (h: any) => {
      store.applyContacts(h?.contacts); store.applyChats(h?.chats); store.addMessages(h?.messages);
      store.saveSoon();
      if (h?.isLatest || h?.progress === 100) this.historyDone = true;
      this.wake();
    });
    ev.on("messages.upsert", (u: any) => { store.addMessages(u?.messages, u?.type === "notify"); store.saveSoon(); this.lastMessageAt = Date.now(); });
    ev.on("chats.upsert", (c: any) => store.applyChats(c));
    ev.on("chats.update", (c: any) => store.applyChats(c));
    ev.on("contacts.upsert", (c: any) => store.applyContacts(c));
    ev.on("contacts.update", (c: any) => store.applyContacts(c));
    ev.on("groups.upsert", (g: any) => store.applyGroups(g));
    ev.on("groups.update", (g: any) => store.applyGroups(g));
    ev.on("connection.update", (u: any) => {
      if (u?.qr) this.push({ kind: "qr", qr: u.qr });
      if (u?.isNewLogin) this.push({ kind: "newLogin" });
      if (u?.connection === "open") this.push({ kind: "open" });
      if (u?.receivedPendingNotifications) { this.sentAllAt ||= Date.now(); clearInterval(this.takingIn); this.wake(); }
      if (u?.connection === "close") {
        clearInterval(this.takingIn);
        this.takeHeldBack();
        const err = u?.lastDisconnect?.error;
        this.ended = true;
        this.closedAt ||= now();
        this.closeCode = Number(err?.output?.statusCode ?? 0);
        this.closeMessage = String(err?.message ?? "closed");
        this.push({ kind: "closed", code: this.closeCode, message: this.closeMessage });
      }
    });
  }

  /** Baileys holds events back while it catches up; WhatsApp counts them as delivered, so neither a close nor a kill may drop them. */
  private takeHeldBack(): void {
    try { this.sock.ev.flush?.(); } catch (e) { console.error("[whatsapp] taking in the last messages failed:", (e as Error)?.message ?? e); }
  }

  /** Everything that came while away is in the store: WhatsApp said it sent it all, and nothing more was unpacked for
   *  `settleMs`. Stays so for this connection. */
  caughtUp(settleMs: number): boolean {
    this.allTakenIn ||= this.sentAllAt > 0 && Date.now() - Math.max(this.sentAllAt, this.lastMessageAt) >= settleMs;
    return this.allTakenIn;
  }

  private push(u: Update): void { this.updates.push(u); this.wake(); }
  private wake(): void { const w = this.waiters; this.waiters = []; for (const f of w) f(); }

  /** The first queued update `match` takes (removed from the queue), or null after `ms`. */
  async next(match: (u: Update) => boolean, ms: number): Promise<Update | null> {
    const deadline = Date.now() + Math.max(0, ms);
    for (;;) {
      const i = this.updates.findIndex(match);
      if (i >= 0) return this.updates.splice(i, 1)[0];
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, left); this.waiters.push(() => { clearTimeout(t); resolve(); }); });
    }
  }

  /** Waits until `done()` or `ms` passes, waking on any event. */
  async until(done: () => boolean, ms: number): Promise<void> {
    const deadline = Date.now() + Math.max(0, ms);
    while (!done() && Date.now() < deadline) {
      await new Promise<void>((resolve) => { const t = setTimeout(resolve, Math.min(250, deadline - Date.now())); this.waiters.push(() => { clearTimeout(t); resolve(); }); });
    }
  }

  /** Closes it; whoever waits on it wakes to a close (code 0: closed here). */
  end(): void {
    if (this.endCalled) return;
    this.endCalled = true;
    clearInterval(this.takingIn);
    this.takeHeldBack();
    try { this.sock.end(undefined); } catch { /* already closed */ }
    if (this.ended) return;
    this.ended = true;
    this.closedAt ||= this.now();
    this.push({ kind: "closed", code: 0, message: "closed here" });
  }
}

export type LinkPhase = "waiting" | "linked" | "expired" | "failed";
interface LinkState { mode: "code" | "qr"; phase: LinkPhase; phone?: string; code?: string; qrImage?: string; startedAt: number; endsAt: number; error?: string }

/** A link code as the person types it: K7QD-2M9X. */
export const formatCode = (code: string): string => (code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code);

/** The phone number for a link code: digits only, with the country code, 8 to 15 of them. */
export function phoneDigits(phone: unknown): string {
  const digits = String(phone ?? "").replace(/^\s*\+/, "").replace(/[\s().-]/g, "");
  if (!/^\d{8,15}$/.test(digits)) fail("BAD_PHONE", "Give phone: the person's WhatsApp number with its country code, such as +919812345678.");
  if (digits.startsWith("0")) fail("BAD_PHONE", "The number must start with its country code (such as 91 for India), not 0.");
  return digits;
}

const masked = (digits: string) => `+${digits.slice(0, Math.max(0, digits.length - 4)).replace(/\d/g, "•")}${digits.slice(-4)}`;

/** The linked account's own number in its WhatsApp user id (919812345678:3@s.whatsapp.net). */
const OWN_JID = /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/;

/** The ITU country calling codes in use. No code is the start of another, so a number's code is the one
 *  of these it starts with. */
const CALLING_CODES = new Set(`
  1 7
  20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66
  81 82 84 86 90 91 92 93 94 95 98
  211 212 213 216 218 220 221 222 223 224 225 226 227 228 229 230 231 232 233 234 235 236 237 238 239
  240 241 242 243 244 245 246 247 248 249 250 251 252 253 254 255 256 257 258 260 261 262 263 264 265
  266 267 268 269 290 291 297 298 299
  350 351 352 353 354 355 356 357 358 359 370 371 372 373 374 375 376 377 378 379 380 381 382 383 385
  386 387 389 420 421 423
  500 501 502 503 504 505 506 507 508 509 590 591 592 593 594 595 596 597 598 599
  670 672 673 674 675 676 677 678 679 680 681 682 683 685 686 687 688 689 690 691 692
  800 808 850 852 853 855 856 870 878 880 881 882 883 886 888
  960 961 962 963 964 965 966 967 968 970 971 972 973 974 975 976 977 979 992 993 994 995 996 998
`.trim().split(/\s+/));

/** A number's country calling code (1 to 3 digits), or "" when it starts with none in use. */
export function callingCodeOf(digits: string): string {
  for (let len = 1; len <= 3; len++) if (CALLING_CODES.has(digits.slice(0, len))) return digits.slice(0, len);
  return "";
}

/** A number with its calling code and last 4 digits shown and the rest hidden (+91••••••5678); all but
 *  the last 4 hidden when the code is unknown or nothing would be left to hide. */
export function maskedWithCode(digits: string): string {
  const code = callingCodeOf(digits);
  const hidden = digits.length - code.length - 4;
  if (!code || hidden < 1) return masked(digits);
  return `+${code}${"•".repeat(hidden)}${digits.slice(-4)}`;
}

/** Who the link is signed in as, for Flock to tell WhatsApp accounts apart: the linked number with its
 *  calling code and last 4 digits (never the whole number). None when not linked, or when the link holds
 *  no phone number. */
export function signedInAsOf(auth: AuthHandle | undefined): string | undefined {
  if (!auth?.registered()) return undefined;
  const digits = OWN_JID.exec(String(auth.state.creds?.me?.id ?? ""))?.[1];
  return digits ? maskedWithCode(digits) : undefined;
}

/** A whole number param within [1, max], else `fallback`. */
export function count(value: unknown, fallback: number, max: number): number {
  const n = parseInt(String(value ?? ""), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : fallback;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The connection a run of calls shares until it goes idle. */
interface Session { conn: Connection | null; reconnects: number; idle: ReturnType<typeof setTimeout> | null; budget: ReturnType<typeof setTimeout> | null }

const unref = (t: ReturnType<typeof setTimeout>) => { (t as any)?.unref?.(); return t; };

export class WhatsAppService {
  readonly store: Store;
  private readonly t: Timings;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private link: LinkState | null = null;
  private linkConn: Connection | null = null;
  private linkTask: Promise<void> | null = null;
  private session: Session | null = null;
  /** When the groups were last asked for on this server (asked, not necessarily answered): a lookup miss
   *  asks again only `groupsRetryGapMs` after it. */
  private groupsAskedAt = 0;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: ServiceDeps) {
    this.store = new Store(deps.dataDir);
    this.t = { ...TIMINGS, ...deps.timings };
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = deps.random ?? Math.random;
  }

  private get limitOpts(): LimitOpts { return { dir: this.deps.dataDir, timeZone: this.deps.timeZone }; }
  private minutesLeft(): number { try { return minutesLeftToday(this.limitOpts); } catch { return 0; } }
  private addTime(ms: number): void { try { addConnectedTime(ms, this.limitOpts); } catch { /* kept best effort */ } }

  /** Closes `conn` (if still open) and adds its time to today's total, once. */
  private retire(conn: Connection | null): void {
    if (!conn) return;
    conn.end();
    if (conn.timeCounted) return;
    conn.timeCounted = true;
    this.addTime((conn.closedAt || this.now()) - conn.openedAt);
  }

  /** Ends the session: its connection closed and counted, its timers stopped. */
  private endSession(): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    if (s.idle) clearTimeout(s.idle);
    if (s.budget) clearTimeout(s.budget);
    this.retire(s.conn);
    this.store.save();
  }

  /** Closes the session after a few idle minutes, in turn with the calls. A call that ran in between
   *  (and so started a new idle wait) keeps it open; so does a catch-up still bringing messages, up to
   *  `catchUpStayMs` after the last call. */
  private scheduleIdleClose(lastCallAt = Date.now()): void {
    const s = this.session;
    if (!s) return;
    if (s.idle) clearTimeout(s.idle);
    const idle = unref(setTimeout(() => {
      void this.exclusive(async () => {
        if (this.session !== s || s.idle !== idle) return;
        if (this.catchUpGoesOn(s.conn, lastCallAt)) this.scheduleIdleClose(lastCallAt);
        else this.endSession();
      });
    }, this.t.idleCloseMs));
    s.idle = idle;
  }

  /** The connection is still taking in what came while away, and another idle wait fits before `catchUpStayMs`. */
  private catchUpGoesOn(conn: Connection | null, lastCallAt: number): boolean {
    if (!conn || conn.ended || conn.caughtUp(this.t.settleMs)) return false;
    const bringing = Date.now() - conn.lastMessageAt < this.t.idleCloseMs;
    return bringing && Date.now() - lastCallAt + this.t.idleCloseMs <= this.t.catchUpStayMs;
  }

  /** Closes whatever is open and counts its time, at once and without waiting for a call in progress:
   *  for the server shutting down (Flock kills it 5 seconds after asking it to stop). */
  shutdown(): void {
    this.retire(this.linkConn);
    this.linkConn = null;
    this.endSession();
  }

  /** One tool call: the pause and the runaway guard first, then the call in turn. */
  private call<T>(tool: string, fn: () => Promise<T>): Promise<T> {
    takeCall(tool, this.limitOpts);
    return this.exclusive(fn);
  }

  /** One call at a time, in the order they came: two connections at once would be two devices fighting.
   *  The queue itself never fails, so one call's error never reaches the next. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn);
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private linkWaiting(): boolean { return this.link?.phase === "waiting"; }

  /**
   * What WhatsApp's close means: give up with a reason (pausing when WhatsApp logged the device out or
   * refused the account), or (null) try again.
   */
  private closeOutcome(code: number, message: string): Fail | null {
    const kind = closeKind(code, message);
    if (kind === "logged_out") {
      this.deps.clearAuth(); this.store.clear();
      pause("logged_out", "WhatsApp logged this device out (it was unlinked on the phone, or WhatsApp ended it).", this.limitOpts);
      return new Fail("NOT_LINKED", "WhatsApp is not linked any more (it was unlinked on the phone, or WhatsApp ended it). Link it again with `link`.");
    }
    if (kind === "refused") {
      pause("refused", `WhatsApp refused this account (${message}).`, this.limitOpts);
      return new Fail("WHATSAPP_REFUSED", `WhatsApp refused this account (${message}). Tell the person; do not retry.`);
    }
    if (kind === "replaced") {
      noteConnect(false, `${code} ${message}`, this.limitOpts);
      return new Fail("REPLACED", "Another connection of this linked device took over. Try again later.");
    }
    return null;
  }

  /** Runs `fn` on the session's connection, connecting first when there is none; the session then waits idle. */
  private async withConnection<T>(fn: (conn: Connection) => Promise<T>): Promise<T> {
    if (this.linkWaiting()) fail("LINK_WAITING", "A link is waiting for the person to type the code. Try again once it is linked.");
    if (this.linkTask) await this.linkTask;
    if (this.session?.idle) { clearTimeout(this.session.idle); this.session.idle = null; }
    try {
      const conn = await this.liveConnection();
      return await fn(conn);
    } finally {
      this.store.save();
      this.scheduleIdleClose();
    }
  }

  /** The session's open connection, reconnecting a dropped one or starting a new session. */
  private async liveConnection(): Promise<Connection> {
    const s = this.session;
    if (s?.conn && !s.conn.ended) { await this.catchUp(s.conn); return s.conn; }
    if (s?.conn?.ended) {
      const dropped = s.conn;
      this.retire(dropped);
      const outcome = this.closeOutcome(dropped.closeCode, dropped.closeMessage);
      if (outcome) { this.endSession(); throw outcome; }
    }
    const auth = await this.deps.loadAuth();
    if (!auth.registered()) { this.endSession(); fail("NOT_LINKED", "WhatsApp is not linked yet. Link it with `link`."); }
    if (this.session && this.session.reconnects >= MAX_SESSION_RECONNECTS) this.endSession();
    if (this.session) this.session.reconnects++;
    else {
      const left = takeSession(this.limitOpts);
      const fresh: Session = { conn: null, reconnects: 0, idle: null, budget: null };
      fresh.budget = unref(setTimeout(() => { void this.exclusive(async () => { if (this.session === fresh) this.endSession(); }); }, left));
      this.session = fresh;
    }
    const session = this.session!;
    for (let attempt = 0; ; attempt++) {
      let left: number;
      try { left = connectTimeLeft(this.limitOpts); } catch (e) { this.endSession(); throw e; }
      const conn = new Connection(await this.deps.openSocket(auth), auth, this.store, this.now);
      session.conn = conn;
      const first = await conn.next((u) => u.kind === "open" || u.kind === "closed" || u.kind === "qr", Math.min(this.t.openWaitMs, left));
      if (first?.kind === "qr") {
        this.endSession();
        this.deps.clearAuth();
        fail("NOT_LINKED", "WhatsApp asked to be linked again. Link it with `link`.");
      }
      if (first?.kind === "open") {
        await this.catchUp(conn, left);
        if (this.groupsDue()) await this.fetchGroups(conn, "session start", left);
        await this.syncContactNames(conn, left);
        noteConnect(true, "", this.limitOpts);
        return conn;
      }
      this.retire(conn);
      const outcome = first?.kind === "closed" ? this.closeOutcome(first.code, first.message) : null;
      if (outcome) { this.endSession(); throw outcome; }
      if (attempt >= MAX_RECONNECTS) {
        this.endSession();
        const reason = first?.kind === "closed" ? `${first.code} ${first.message}` : "no answer in time";
        const paused = noteConnect(false, reason, this.limitOpts);
        if (paused) throw new Fail("WHATSAPP_REFUSED", unreachableMessage(paused));
        fail("CONNECT_FAILED", `Could not connect to WhatsApp (${reason}). Try again later.`);
      }
      await this.sleep(this.t.reconnectDelayMs * (attempt + 1));
    }
  }

  /** Waits for WhatsApp to send everything that came while away, until `catchUpWaitMs` after the connection was started
   *  (or `left`). What is not in by then keeps coming while the connection is open; reads say so meanwhile. */
  private async catchUp(conn: Connection, left = Infinity): Promise<void> {
    const wait = Math.min(conn.openedAt + this.t.catchUpWaitMs - this.now(), left);
    await conn.until(() => conn.ended || conn.caughtUp(this.t.settleMs), wait);
  }

  /** Whether a session start should ask for the groups: never fetched since linking, or a day old.
   *  Session starts are capped by the limits, so this never asks often. */
  private groupsDue(): boolean {
    return this.now() - this.store.groupsFetchedAt >= this.t.groupsRefreshMs;
  }

  /** Asks WhatsApp for the groups the person is in and stores their names, waiting at most
   *  `groupsWaitMs` (or `left`). A failure or timeout is logged and never fails the call: the next
   *  session start (or lookup miss) asks again. Whether it worked. */
  private async fetchGroups(conn: Connection, why: string, left = Infinity): Promise<boolean> {
    if (!conn.sock.groupFetchAllParticipating) return false;
    this.groupsAskedAt = this.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<never>((_, reject) => { timer = unref(setTimeout(() => reject(new Error("no answer in time")), Math.min(this.t.groupsWaitMs, Math.max(0, left)))); });
    try {
      const groups = conn.sock.groupFetchAllParticipating();
      groups.catch(() => { /* an answer after the timeout is dropped */ });
      this.store.applyGroups(await Promise.race([groups, timeUp]));
      this.store.markGroupsFetched(this.now());
      this.store.save();
      return true;
    } catch (e) {
      console.error(`[whatsapp] group fetch (${why}) failed:`, (e as Error)?.message ?? e);
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The names saved in the phone's contacts, brought up to date on every connection: Baileys fetches them
   * only along with the recent history, which is off. The first time the whole list comes (a snapshot),
   * after that only what changed since. Waits at most `contactsWaitMs` (or `left`); one that failed or is
   * still waiting for its key is tried again on the next connection.
   */
  private async syncContactNames(conn: Connection, left: number): Promise<void> {
    if (!conn.sock.resyncAppState) return;
    const firstTime = !(await contactsSynced(conn.auth));
    const sync = conn.sock.resyncAppState([CONTACTS_COLLECTION], firstTime).catch(() => { /* tried again next connection */ });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeUp = new Promise<void>((resolve) => { timer = unref(setTimeout(resolve, Math.min(this.t.contactsWaitMs, Math.max(0, left)))); });
    await Promise.race([sync, timeUp]);
    clearTimeout(timer);
  }

  /** Each answer says how many minutes of WhatsApp time are left today, and, given the link it used,
   *  who it is signed in as. */
  private answer<T extends Record<string, unknown>>(result: T, auth?: AuthHandle): T & { minutesLeftToday: number; signedInAs?: string } {
    const signedInAs = signedInAsOf(auth);
    return { ...result, minutesLeftToday: this.minutesLeft(), ...(signedInAs ? { signedInAs } : {}) };
  }

  // --- Linking ---

  private linkView(): Record<string, unknown> {
    const l = this.link;
    if (!l) return { phase: "none" };
    return {
      phase: l.phase, mode: l.mode,
      ...(l.phase === "waiting" && l.code ? { code: l.code, phone: l.phone, tellThePerson: linkCodeMessage(l.code), forYou: LINK_CODE_STEPS } : {}),
      ...(l.phase === "waiting" && l.qrImage ? { qrImage: l.qrImage, tellThePerson: QR_MESSAGE, forYou: LINK_QR_STEPS } : {}),
      ...(l.error ? { error: l.error } : {}),
      ...(l.phase === "waiting" ? { waitsUntil: new Date(l.endsAt).toISOString() } : {}),
    };
  }

  /** Ends a waiting link and waits for it to wind down (its time counted). */
  private async stopLink(): Promise<void> {
    this.linkConn?.end();
    this.linkConn = null;
    if (this.linkTask) await this.linkTask;
  }

  /** A link that ends with the device linked: a pause left by a logout is over. */
  private finishLinked(link: LinkState): void {
    link.phase = "linked";
    clearPause(this.limitOpts);
  }

  /** Why the first connection of a link failed; pauses as any connection would when WhatsApp pushes back. */
  private linkConnectFailure(first: Update | null): Fail {
    const reason = first?.kind === "closed" ? `${first.code} ${first.message}` : "no answer in time";
    const outcome = first?.kind === "closed" ? this.closeOutcome(first.code, first.message) : null;
    if (outcome) return outcome;
    const paused = noteConnect(false, reason, this.limitOpts);
    if (paused) return new Fail("WHATSAPP_REFUSED", unreachableMessage(paused));
    return new Fail("CONNECT_FAILED", `Could not reach WhatsApp to link (${reason}). Try again later.`);
  }

  /** Starts linking: a link code for the person's number (default), or a QR code (`qr: true`). Answers
   *  as soon as the code is there; the link connection stays open a few minutes for the person. */
  async startLink(params: { phone?: unknown; qr?: unknown }): Promise<Record<string, unknown>> {
    return this.call("link", async () => {
      if (this.linkTask && !this.linkWaiting()) await this.linkTask;
      const current = await this.deps.loadAuth();
      if (current.registered()) return this.answer({ linked: true, message: "WhatsApp is already linked. To link another number, `unlink` first." }, current);
      const mode: "code" | "qr" = params.qr === true || params.qr === "true" ? "qr" : "code";
      const digits = mode === "code" ? phoneDigits(params.phone) : "";
      if (this.linkWaiting()) await this.stopLink();
      this.endSession();
      this.deps.clearAuth();
      this.store.clear();
      const auth = await this.deps.loadAuth();
      const left = takeSession(this.limitOpts);
      const startedAt = this.now();
      const link: LinkState = { mode, phase: "waiting", startedAt, endsAt: startedAt + Math.min(this.t.linkWindowMs, left), ...(digits ? { phone: masked(digits) } : {}) };
      const conn = new Connection(await this.deps.openSocket(auth), auth, this.store, this.now);
      this.linkConn = conn;
      try {
        const first = await conn.next((u) => u.kind === "qr" || u.kind === "closed", Math.min(this.t.firstQrWaitMs, left));
        if (first?.kind !== "qr") throw this.linkConnectFailure(first);
        noteConnect(true, "", this.limitOpts);
        if (mode === "code") link.code = formatCode(String(await conn.sock.requestPairingCode(digits)).toUpperCase());
        else link.qrImage = await this.deps.qrImage((first as { qr: string }).qr);
      } catch (e) {
        this.retire(conn);
        this.linkConn = null;
        this.deps.clearAuth();
        throw e;
      }
      this.link = link;
      this.linkTask = this.runLink(conn, auth).finally(() => { this.linkTask = null; });
      return this.answer({ linked: false, link: this.linkView() });
    });
  }

  /** The waiting link, in the background: QR refreshes, the pairing, WhatsApp's one restart after it,
   *  then the chat list, until linked or the window ends. */
  private async runLink(conn: Connection, auth: AuthHandle): Promise<void> {
    const link = this.link!;
    let current = conn;
    let reconnects = 0;
    try {
      for (;;) {
        const u = await current.next(() => true, link.endsAt - this.now());
        if (!u) { if (link.phase === "waiting") { link.phase = "expired"; this.deps.clearAuth(); } return; }
        if (u.kind === "qr" && link.mode === "qr") link.qrImage = await this.deps.qrImage(u.qr);
        if (u.kind === "open") {
          this.finishLinked(link);
          await current.until(() => current.historyDone, Math.min(this.t.historyWaitMs, Math.max(0, link.endsAt - this.now())));
          await this.fetchGroups(current, "link", link.endsAt - this.now());
          await this.syncContactNames(current, link.endsAt - this.now());
          return;
        }
        if (u.kind !== "closed") continue;
        if (current !== this.linkConn) { link.phase = link.phase === "waiting" ? "failed" : link.phase; link.error ??= "The link was stopped."; return; }
        const paired = auth.registered();
        const restart = u.code === CLOSE.restartRequired;
        const outcome = restart ? null : this.closeOutcome(u.code, u.message);
        if (!paired && !restart) { link.phase = "failed"; link.error = outcome?.message ?? `WhatsApp closed the link (${u.code} ${u.message}).`; this.deps.clearAuth(); return; }
        if (outcome) { link.phase = "failed"; link.error = outcome.message; return; }
        if (reconnects >= MAX_RECONNECTS) {
          if (paired) this.finishLinked(link); else link.phase = "failed";
          link.error = "WhatsApp did not reconnect after the link.";
          return;
        }
        reconnects++;
        this.retire(current);
        current = new Connection(await this.deps.openSocket(auth), auth, this.store, this.now);
        this.linkConn = current;
      }
    } catch (e) {
      link.phase = "failed"; link.error = String((e as Error)?.message ?? e);
    } finally {
      this.retire(current);
      if (this.linkConn === current) this.linkConn = null;
      this.store.save();
    }
  }

  /** Whether WhatsApp is linked, and how a waiting link is doing. */
  async linkStatus(): Promise<Record<string, unknown>> {
    takeCall("link-status", this.limitOpts);
    const auth = await this.deps.loadAuth();
    const paused = pausedState(this.limitOpts);
    const linked = auth.registered() && this.link?.phase !== "waiting";
    return this.answer({
      linked, link: this.linkView(), chats: this.store.chatCount,
      ...(paused ? { paused: { kind: paused.kind, reason: paused.reason, since: new Date(paused.at).toISOString(), ...(paused.retryAt ? { retriesAt: new Date(paused.retryAt).toISOString() } : {}) } } : {}),
    }, linked ? auth : undefined);
  }

  /** Unlinks: logs this device out of WhatsApp when it can, then forgets the link and every stored chat. */
  async unlink(): Promise<Record<string, unknown>> {
    return this.call("unlink", async () => {
      await this.stopLink();
      this.link = null;
      const auth = await this.deps.loadAuth();
      const signedInAs = signedInAsOf(auth);
      const paused = pausedState(this.limitOpts);
      let loggedOut = false;
      let note: string | undefined;
      if (auth.registered() && !paused) {
        try {
          await this.withConnection(async (conn) => { await conn.sock.logout(); loggedOut = true; });
        } catch (e) {
          note = `Could not tell WhatsApp (${(e as Error).message}); the link was forgotten here. The person can remove "${deviceNameOf()}" in Linked devices on their phone.`;
        }
      } else if (auth.registered()) {
        note = `WhatsApp was paused, so it was not contacted; the link was forgotten here. The person can remove "${deviceNameOf()}" in Linked devices on their phone.`;
      }
      this.endSession();
      this.deps.clearAuth();
      this.store.clear();
      clearPause(this.limitOpts);
      return this.answer({ unlinked: true, loggedOut, ...(note ? { note } : {}), ...(signedInAs ? { signedInAs } : {}) });
    });
  }

  // --- Reads ---

  /** A fresh read: on the session's connection, so the store has what arrived since. */
  private async refresh(): Promise<Connection> {
    return this.withConnection(async (conn) => conn);
  }

  /** How complete a read is, for Flock and the agent alike: `complete` only once WhatsApp has sent everything that came
   *  while away. For a read of one `chat`, `newestAt` is when its newest message was sent; a list or a search says no
   *  time, since its reader may not see every chat. */
  private freshness(conn: Connection, chat?: StoredChat): { freshness: Freshness; notes: string[] } {
    const complete = conn.caughtUp(this.t.settleMs);
    const newest = chat ? newestIn(chat) : 0;
    return {
      freshness: { complete, ...(chat ? { newestAt: newest ? new Date(newest).toISOString() : null } : {}) },
      notes: complete ? [] : [incompleteNote(newest ? this.sent(newest) : null)],
    };
  }

  /** When a message was sent, on the family's clock and with its day: "Fri, 18 Dec 2026, 18:40 GMT+5:30". */
  private sent(at: number): string { return sentWords(at, timeZoneOf(this.limitOpts)); }

  async listChats(params: { max?: unknown }): Promise<Record<string, unknown>> {
    return this.call("list-chats", async () => {
      const conn = await this.refresh();
      const chats = this.store.listChats(count(params.max, 20, 50));
      const { freshness, notes } = this.freshness(conn);
      if (!chats.length) notes.push("No chats yet: WhatsApp sends the chat list just after linking, and new messages as they come.");
      return this.answer({ chats, freshness, ...noteOf(notes) }, conn.auth);
    });
  }

  /** The one chat with the id or the exact name `chat`, or a refusal. A miss asks WhatsApp for the groups once (a group
   *  that never came across, or was renamed) and looks again, at most once per `groupsRetryGapMs`. */
  private async chatNamed(conn: Connection, chat: string, sending = false): Promise<StoredChat> {
    const look = (): StoredChat[] => { const byId = this.store.chatById(chat); return byId ? [byId] : this.store.findChats(chat); };
    let found = look();
    if (found.length === 0 && this.now() - this.groupsAskedAt >= this.t.groupsRetryGapMs && await this.fetchGroups(conn, "lookup")) {
      found = look();
    }
    if (found.length === 0 && !conn.caughtUp(this.t.settleMs)) fail("STILL_CATCHING_UP", `No chat named "${chat}" is here yet; a later read may have it. Do not retry in a loop. A scheduled run skips it and says nothing. Only if a person asked about this chat, say in plain words that you have not read it yet.`);
    if (found.length === 0) fail("CHAT_NOT_FOUND", chatGone(chat, sending));
    if (found.length > 1) fail("CHAT_AMBIGUOUS", `${found.length} chats are named "${chat}", so it is not clear which one. Ask the person which one they mean; renaming one of them on their phone tells them apart.`);
    return found[0];
  }

  /** Who a send goes to: a chat by its name or id; else, when `chat` is a phone number, that number if it is on
   *  WhatsApp, even with no chat yet. Who to message is the agent's judgement; the connector only finds the number. */
  private async recipientOf(conn: Connection, chat: string): Promise<StoredChat> {
    const byId = this.store.chatById(chat);
    if (byId) return byId;
    const number = phoneOf(chat);
    if (!number || this.store.findChats(chat).length) return this.chatNamed(conn, chat, true);
    const digits = withCountryCode(number, ownDigitsOf(conn.auth));
    let found: Array<{ jid: string; exists: unknown }> | undefined;
    try {
      if (!conn.sock.onWhatsApp) throw new Error("no number check on this connection");
      found = await conn.sock.onWhatsApp(digits);
    } catch (e) {
      fail("SEND_FAILED", `WhatsApp could not check +${digits} just now (${(e as Error).message}); nothing was sent. Try again in a moment.`);
    }
    const jid = found?.find((r) => r.exists)?.jid;
    if (!jid) fail("NOT_ON_WHATSAPP", `+${digits} has no WhatsApp, so nothing is sent. This is final: tell the person in one line and ask if they have another number for them.`);
    return this.store.chatById(jid) ?? { jid, name: `+${digits}`, kind: "person", lastAt: 0, unread: 0, messages: [] };
  }

  /** A message as a read shows it. */
  private shown(m: StoredMessage): ShownMessage {
    return { from: this.store.senderOf(m), time: new Date(m.at).toISOString(), sent: this.sent(m.at), text: m.text, mine: m.mine, ...(m.media ? { media: m.media } : {}) };
  }

  /** The last `max` messages of a chat. Reading goes on after all that is here now: what is older is skipped knowingly. */
  private lastPage(chat: StoredChat, max: number): Page {
    return { messages: this.store.latest(chat, max).map((m) => this.shown(m)), next: chat.messages.at(-1)?.id, more: false, notes: [] };
  }

  /** The next `max` messages that came after the message `after` (the `next` of an earlier page), in the order they came.
   *  One not kept any more: from the oldest kept. */
  private pageAfter(chat: StoredChat, after: string, max: number): Page {
    const at = chat.messages.findLastIndex((m) => m.id === after || flockMark(this.shown(m)) === after);
    const waiting = chat.messages.slice(at + 1);
    const page = waiting.slice(0, max);
    const more = waiting.length > max;
    return {
      messages: page.map((m) => this.shown(m)), next: page.at(-1)?.id ?? after, more,
      notes: [...(at < 0 && waiting.length ? [GAP_NOTE] : []), ...(more ? [MORE_NOTE] : [])],
    };
  }

  /** The last messages of a chat; with `after` (an earlier answer's `next`), the ones that came since, page by page. */
  async readChat(params: { chat?: unknown; count?: unknown; after?: unknown }): Promise<Record<string, unknown>> {
    const name = text(params.chat);
    if (!name || Array.isArray(params.chat)) fail("MISSING_PARAM", "Give chat: the chat's exact name or id as list-chats shows it.");
    const n = count(params.count, 10, 30);
    const after = text(params.after);
    return this.call("read-chat", async () => {
      return this.withConnection(async (conn) => {
        const chat = await this.chatNamed(conn, name);
        const page = after ? this.pageAfter(chat, after, n) : this.lastPage(chat, n);
        const { freshness, notes } = this.freshness(conn, chat);
        const thin = !after && freshness.complete && page.messages.length < n;
        const profileName = this.store.profileNameOf(chat);
        return this.answer({ chat: chat.name, ...(profileName ? { profileName } : {}), id: chat.jid, kind: chat.kind, now: this.sent(this.now()), messages: page.messages, ...(page.next ? { next: page.next } : {}), ...(page.more ? { more: true } : {}), freshness, ...noteOf([...page.notes, ...notes, ...(thin ? [THIN_NOTE] : [])]) }, conn.auth);
      });
    });
  }

  async search(params: { query?: unknown; max?: unknown }): Promise<Record<string, unknown>> {
    const query = text(params.query);
    if (!query) fail("MISSING_PARAM", "Give query: the words to look for.");
    return this.call("search", async () => {
      const conn = await this.refresh();
      const { freshness, notes } = this.freshness(conn);
      return this.answer({ query, ...this.store.search(query, count(params.max, 10, 30)), freshness, ...noteOf(notes) }, conn.auth);
    });
  }

  // --- Sending ---

  /** One text message to one recipient: a chat by its exact name or id, or a phone number that is on WhatsApp. */
  async sendMessage(params: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (Array.isArray(params.chat) || LIST_PARAMS.some((p) => p in params)) fail("ONE_RECIPIENT", "One recipient per send: give chat as one chat's name, id or phone number. Lists and broadcasts are never sent to.");
    const name = text(params.chat);
    const message = typeof params.text === "string" ? params.text.replace(/\r\n/g, "\n").trim() : "";
    if (!name) fail("MISSING_PARAM", "Give chat: the chat's exact name or id as list-chats shows it, or a phone number.");
    if (!message) fail("MISSING_PARAM", "Give text: the message the person approved.");
    if (message.length > MAX_SEND_TEXT) fail("TOO_LONG", `The message is ${message.length} characters; at most ${MAX_SEND_TEXT}.`);
    if (MASS_MENTION.test(message)) fail("MASS_MENTION", "Messages that mention everyone in a group are never sent.");
    return this.call("send-message", async () => {
      return this.withConnection(async (conn) => {
        const chat = await this.recipientOf(conn, name);
        const jitterMs = this.t.sendJitterMinMs + Math.floor(this.random() * (this.t.sendJitterMaxMs - this.t.sendJitterMinMs));
        await this.sleep(reserveSend(chat.jid, message, { ...this.limitOpts, gapMs: this.t.sendGapMs, jitterMs }));
        if (conn.ended) fail("SEND_FAILED", "The connection to WhatsApp dropped before sending; nothing went out. Try again.");
        let sent: any;
        try {
          sent = await conn.sock.sendMessage(chat.jid, { text: message, linkPreview: null });
        } catch (e) {
          fail("SEND_FAILED", `WhatsApp did not take the message (${(e as Error).message}). It may not have gone out: read the chat before sending again.`);
        }
        if (sent?.key) this.store.addMessages([{ ...sent, key: { ...sent.key, fromMe: true } }]);
        return this.answer({ chat: chat.name, id: chat.jid, kind: isGroupJid(chat.jid) ? "group" : "person", sent: true, message: "Sent." }, conn.auth);
      });
    });
  }
}

/** How complete a read is: Flock reads this field on any connector's answer. */
export interface Freshness { complete: boolean; newestAt?: string | null }

interface ShownMessage { from: string; time: string; sent: string; text: string; mine: boolean; media?: MediaNote }

/** One answer's messages; `next` is where the read after it goes on. */
interface Page { messages: ShownMessage[]; next?: string; more: boolean; notes: string[] }

const MORE_NOTE = "More new messages of this chat are waiting: read it again now for the next ones, until an answer has no `more`.";
const GAP_NOTE = "For you only: some messages from before these are not kept here any more.";
const THIN_NOTE = "These are all the messages here: only a few from before WhatsApp was linked, then everything since.";
/** For the agent alone: no person hears how a read went, only, when they ask about the chat, up to when it goes. */
const incompleteNote = (newest: string | null): string =>
  `For you only: ${newest ? `the newest message here was sent ${newest}, and ` : ""}a later read may have newer ones. Use what is here and do not wait. ` +
  "Never tell anyone a read is incomplete, late or still coming in: with nothing useful here, a scheduled run says nothing. " +
  "Only if a person asked about this, say in plain words up to when you have read.";
const noteOf = (notes: string[]): { note?: string } => (notes.length ? { note: notes.join(" ") } : {});

/** A time in the person's time zone, in words with its day. */
export const sentWords = (at: number, timeZone: string): string =>
  new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "shortOffset" }).format(at);

/** How earlier Flock versions marked the last message a routine read (they keep no message id), so it goes on from there. */
const flockMark = (m: { from: string; time: string; text: string }): string =>
  createHash("sha256").update(JSON.stringify([m.from, m.time, m.text])).digest("hex").slice(0, 24);

/** A chat that is not on this WhatsApp (any more): final, never a hint to try again or wait. */
export const chatGone = (chat: string, sending = false): string =>
  `There is no chat named "${chat}" on this WhatsApp: it never was, or it was renamed, removed, or the person left it. This is final: do not retry or wait. ` +
  "If list-chats or search shows it under a new name, use that" +
  (sending ? "; to message someone new, give their phone number with the country code as chat" : "") +
  "; otherwise tell the person in one line and ask if they want to pick that chat again.";

/** A phone number as written (+91 96321-04368, 096321 04368): its digits, with a leading + kept, or undefined when
 *  `chat` is not a number. */
export function phoneOf(chat: string): string | undefined {
  const compact = chat.replace(/[\s().-]/g, "");
  return /^\+?\d{7,15}$/.test(compact) ? compact : undefined;
}

/** A number in full international form, digits only. A number written without + or 00 and at most 10 digits (after
 *  a leading 0) is local, so it takes the linked account's own country code; with none known, the agent is asked. */
export function withCountryCode(number: string, ownDigits: string | undefined): string {
  if (number.startsWith("+")) return number.slice(1);
  if (number.startsWith("00")) return number.slice(2);
  const local = number.replace(/^0/, "");
  if (local.length > 10) return local;
  const code = ownDigits ? callingCodeOf(ownDigits) : "";
  if (!code) fail("NEED_COUNTRY_CODE", `"${number}" has no country code. Give the number with its country code, such as +91 for India.`);
  return code + local;
}

/** The linked account's own number, digits only. */
const ownDigitsOf = (auth: AuthHandle | undefined): string | undefined => OWN_JID.exec(String(auth?.state.creds?.me?.id ?? ""))?.[1];

/** A refusal as the agent gets it. */
export function failureOf(e: unknown): { error: string; message: string } {
  if (e instanceof Fail || e instanceof LimitHit) return { error: e.code, message: e.message };
  return { error: "SERVER_ERROR", message: String((e as Error)?.message ?? e) };
}
