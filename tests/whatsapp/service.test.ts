// WhatsApp connector: what the server does on a (pretend) Baileys socket. Linking with a link code or a
// QR code, the reconnect cap, the store and its placeholders, the limits, and the send's safety checks.
//
// Run: bun test tests/whatsapp.
import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { MAX_RECONNECTS, MAX_SESSION_RECONNECTS, closeKind, formatCode, isTransportFailure, maskedWithCode, phoneDigits, signedInAsOf } from "../../skills/whatsapp/server/_whatsapp";
import { LIMITS, pause } from "../../skills/whatsapp/server/_limits";
import { deviceNameOf } from "../../skills/whatsapp/server/_socket";
import { LINK_IN_ITS_TIME, OWN_JID, codeOf, history, linkDone, linkedWorld, sleep, until, world, type World } from "./_mock";

// A busy machine is slow, not wrong.
setDefaultTimeout(30_000);

const made: World[] = [];
const track = (w: World) => { made.push(w); return w; };
afterEach(() => { for (const w of made.splice(0)) rmSync(w.dir, { recursive: true, force: true }); });
const limits = (w: World) => JSON.parse(readFileSync(join(w.dir, "limits.json"), "utf8"));

describe("link with a link code", () => {
  it("answers the code for the person's number at once and keeps the link open while they type it", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    const out: any = await w.wa.startLink({ phone: "+91 98123 45678" });
    expect(out.linked).toBe(false);
    expect(out.link).toMatchObject({ phase: "waiting", mode: "code", code: "K7QD-2M9X", phone: "+••••••••5678" });
    expect(w.sockets[0].pairing).toEqual(["919812345678"]);
    expect(w.sockets[0].ended).toBe(false);
    expect(out.link.qrImage).toBeUndefined();
  });

  it("finishes after WhatsApp's restart: reconnects on the saved link, takes the chat list, then closes", async () => {
    const w = track(world((sock, n, w) => {
      if (n === 0) {
        sock.qr();
        setTimeout(() => { w.auth.linked = true; sock.close(515, "restart required"); }, 30);
      } else {
        sock.groups = { "1203630001@g.us": { id: "1203630001@g.us", subject: "School Parents" } };
        sock.open();
        sock.emit("messaging-history.set", history());
      }
    }, { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    await linkDone(w);
    const status: any = await w.wa.linkStatus();
    expect(status.linked).toBe(true);
    expect(status.link.phase).toBe("linked");
    expect(status.chats).toBeGreaterThan(0);
    expect(w.sockets.length).toBe(2);
    expect(w.sockets.every((s) => s.ended)).toBe(true);
    expect(limits(w).sessions.length).toBe(1);
    expect(limits(w).usage.ms).toBeGreaterThan(0);
  });

  it("a finished link clears a pause left by a logout", async () => {
    const w = track(world((sock, n, w) => {
      if (n === 0) { sock.qr(); setTimeout(() => { w.auth.linked = true; sock.close(515, "restart required"); }, 20); }
      else { sock.open(); sock.emit("messaging-history.set", history()); }
    }, { timings: LINK_IN_ITS_TIME }));
    pause("logged_out", "WhatsApp logged this device out.", { dir: w.dir, timeZone: "UTC" });
    await w.wa.startLink({ phone: "919812345678" });
    await linkDone(w);
    expect(limits(w).paused).toBeNull();
  });

  it("expires after its window when nobody types it: closed, the half-made link forgotten", async () => {
    const w = track(world((sock) => sock.qr()));
    await w.wa.startLink({ phone: "919812345678" });
    await sleep(600);
    const status: any = await w.wa.linkStatus();
    expect(status.link.phase).toBe("expired");
    expect(status.linked).toBe(false);
    expect(w.sockets[0].ended).toBe(true);
    expect(w.auth.cleared).toBeGreaterThanOrEqual(2);
  });

  it("refuses a number without its country code, and says an existing link is there", async () => {
    expect(() => phoneDigits("09812345678")).toThrow(/country code/);
    expect(() => phoneDigits("12345")).toThrow(/WhatsApp number/);
    expect(formatCode("ABCD1234")).toBe("ABCD-1234");
    const w = track(linkedWorld());
    expect(await w.wa.startLink({ phone: "919812345678" })).toMatchObject({ linked: true });
    expect(w.sockets.length).toBe(0);
  });

  it("a read while the link waits is refused, not run on the half-made link", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    expect(await codeOf(w.wa.listChats({}))).toBe("LINK_WAITING");
    expect(w.sockets.length).toBe(1);
  });

  it("a new link code ends the waiting one first", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    const again: any = await w.wa.startLink({ phone: "919812345678" });
    expect(again.link.phase).toBe("waiting");
    expect(w.sockets[0].ended).toBe(true);
    expect(w.sockets[1].ended).toBe(false);
  });
});

describe("link with a QR code", () => {
  it("gives a QR picture, asks for no link code, and keeps the picture fresh as WhatsApp changes it", async () => {
    const w = track(world((sock) => { sock.qr("2@first"); setTimeout(() => sock.qr("2@second"), 20); }, { timings: LINK_IN_ITS_TIME }));
    const out: any = await w.wa.startLink({ qr: true });
    expect(out.link.mode).toBe("qr");
    expect(out.link.qrImage).toBe(`data:image/png;base64,${Buffer.from("2@first").toString("base64")}`);
    expect(w.sockets[0].pairing).toEqual([]);
    await until(() => w.qrImages.length > 1);
    const status: any = await w.wa.linkStatus();
    expect(status.link.qrImage).toBe(`data:image/png;base64,${Buffer.from("2@second").toString("base64")}`);
  });
});

describe("connecting for a read: one session reused while calls keep coming", () => {
  it("connects once for a run of calls, then closes after the idle minutes", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.listChats({});
    expect(out.chats.map((c: any) => c.name)).toEqual(["Mom", "School Parents"]);
    await w.wa.readChat({ chat: "Mom" });
    await w.wa.search({ query: "sports" });
    expect(w.sockets.length).toBe(1);
    expect(w.sockets[0].ended).toBe(false);
    expect(limits(w).sessions.length).toBe(1);
    expect(limits(w).calls.length).toBe(3);
    await sleep(150);
    expect(w.sockets[0].ended).toBe(true);
    expect(limits(w).usage.ms).toBeGreaterThan(0);
    expect(typeof out.minutesLeftToday).toBe("number");
  });

  it("each call pushes the idle close back", async () => {
    const w = track(world((sock, n) => { sock.open(); if (n === 0) sock.emit("messaging-history.set", history()); }, { linked: true, timings: { idleCloseMs: 3_000 } }));
    await w.wa.listChats({});
    for (let i = 0; i < 4; i++) { await sleep(1_000); await w.wa.readChat({ chat: "Mom" }); }
    expect(w.sockets[0].ended).toBe(false);
    expect(w.sockets.length).toBe(1);
  });

  it("after the idle close the next call is a new session", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    await sleep(150);
    await w.wa.listChats({});
    expect(w.sockets.length).toBe(2);
    expect(limits(w).sessions.length).toBe(2);
  });

  it("stops at 6 sessions an hour, naming when it frees up", async () => {
    const w = track(linkedWorld());
    for (let i = 0; i < LIMITS.sessionsPerHour; i++) { await w.wa.listChats({}); await w.wa.shutdown(); }
    const err = await w.wa.listChats({}).catch((e) => e);
    expect(err.code).toBe("SESSION_LIMIT_HOUR");
    expect(err.message).toMatch(/frees up in about/);
  });

  it("a connection dropped inside a session (a lease move) reconnects without a new session", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    w.sockets[0].close(428, "connection lost");
    await w.wa.readChat({ chat: "Mom" });
    expect(w.sockets.length).toBe(2);
    expect(limits(w).sessions.length).toBe(1);
  });

  it(`after ${MAX_SESSION_RECONNECTS} drops in one session the next call counts as a new session`, async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    for (let i = 0; i < MAX_SESSION_RECONNECTS; i++) { w.sockets.at(-1)!.close(428, "connection lost"); await w.wa.listChats({}); }
    expect(limits(w).sessions.length).toBe(1);
    w.sockets.at(-1)!.close(428, "connection lost");
    await w.wa.listChats({});
    expect(limits(w).sessions.length).toBe(2);
  });

  it("reconnects at most MAX_RECONNECTS times in one call, then gives up; one session counted", async () => {
    const w = track(world((sock) => sock.close(408, "timed out"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(w.sockets.length).toBe(1 + MAX_RECONNECTS);
    expect(limits(w).sessions.length).toBe(1);
    expect(limits(w).failedConnects).toBe(1);
    expect(w.sockets.every((s) => s.ended)).toBe(true);
  });

  it("a connection that never answers counts its time and is closed", async () => {
    const w = track(world(() => {}, { linked: true }));
    expect(await codeOf(w.wa.readChat({ chat: "Mom" }))).toBe("CONNECT_FAILED");
    expect(w.sockets.length).toBe(1 + MAX_RECONNECTS);
    expect(limits(w).usage.ms).toBeGreaterThan(0);
  });

  it("not linked: refused without connecting", async () => {
    const w = track(world(() => {}));
    expect(await codeOf(w.wa.search({ query: "x" }))).toBe("NOT_LINKED");
    expect(w.sockets.length).toBe(0);
  });

  it("shutdown closes an open session and counts its time", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    await w.wa.shutdown();
    expect(w.sockets[0].ended).toBe(true);
    expect(limits(w).usage.ms).toBeGreaterThan(0);
  });
});

describe("when WhatsApp pushes back: pause, never retry", () => {
  it("logged out on the phone: the link and the stored chats are forgotten, tools pause until a new link", async () => {
    const w = track(world((sock) => sock.close(401, "logged out"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("NOT_LINKED");
    expect(w.sockets.length).toBe(1);
    expect(w.auth.linked).toBe(false);
    expect(w.wa.store.chatCount).toBe(0);
    expect(limits(w).paused).toMatchObject({ kind: "logged_out" });
    expect(await codeOf(w.wa.readChat({ chat: "Mom" }))).toBe("PAUSED_LOGGED_OUT");
    expect(w.sockets.length).toBe(1);
    expect((await w.wa.linkStatus() as any).paused).toMatchObject({ kind: "logged_out" });
  });

  it("logged out while the session sat idle: found on the next call, no reconnect", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    w.sockets[0].close(401, "logged out");
    expect(await codeOf(w.wa.listChats({}))).toBe("NOT_LINKED");
    expect(w.sockets.length).toBe(1);
    expect(limits(w).paused).toMatchObject({ kind: "logged_out" });
  });

  it("a refused account pauses everything, even a new link; only unlink clears it, without contacting WhatsApp", async () => {
    const w = track(world((sock) => sock.close(403, "forbidden"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("WHATSAPP_REFUSED");
    expect(w.sockets.length).toBe(1);
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", text: "hi" }))).toBe("PAUSED_REFUSED");
    expect(await codeOf(w.wa.startLink({ phone: "919812345678" }))).toBe("PAUSED_REFUSED");
    expect(w.sockets.length).toBe(1);
    const out: any = await w.wa.unlink();
    expect(out).toMatchObject({ unlinked: true, loggedOut: false });
    expect(out.note).toMatch(/paused/);
    expect(out.note).toContain(`remove "${deviceNameOf()}" in Linked devices`);
    expect(out.note).not.toContain("(Flock)");
    expect(w.sockets.length).toBe(1);
    expect(limits(w).paused).toBeNull();
  });

  it("3 failed calls in a row pause WhatsApp; the 4th call never connects", async () => {
    const w = track(world((sock) => sock.close(408, "timed out"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(await codeOf(w.wa.listChats({}))).toBe("WHATSAPP_REFUSED");
    const made = w.sockets.length;
    expect(await codeOf(w.wa.listChats({}))).toBe("PAUSED_REFUSED");
    expect(w.sockets.length).toBe(made);
  });

  // Prod 2026-12-06: Flock's own egress proxy answered 407, Baileys said 500 WebSocket Error; 3 of those paused
  // the home for a week. Now the pause ends an hour later with one try of one connection.
  it("an egress outage pauses for an hour, then the next call tries once: connected, it reads and the pause is gone", async () => {
    let up = false;
    const w = track(world((sock, n) => {
      if (!up) { sock.close(500, "WebSocket Error (WebSocket connection to 'wss://web.whatsapp.com/ws/chat' failed: Proxy connection failed)"); return; }
      sock.open();
      sock.emit("messaging-history.set", history());
    }, { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    const paused = await w.wa.listChats({}).then(() => null, (e) => e);
    expect(paused.code).toBe("WHATSAPP_REFUSED");
    expect(paused.message).toContain("can't be reached right now");
    expect(paused.message).toContain("Do not tell the person and do not retry.");
    expect(limits(w).paused).toMatchObject({ kind: "unreachable" });
    expect(limits(w).paused.retryAt - limits(w).paused.at).toBe(LIMITS.unreachableRetryMs);
    expect(w.auth.linked).toBe(true);
    const made = w.sockets.length;
    expect(await codeOf(w.wa.readChat({ chat: "Mom" }))).toBe("PAUSED_REFUSED");
    expect(w.sockets.length).toBe(made);
    expect((await w.wa.linkStatus() as any).paused.retriesAt).toBe(new Date(limits(w).paused.retryAt).toISOString());
    // an hour on (the pause's retry time moved into the past) and the egress back.
    writeFileSync(join(w.dir, "limits.json"), JSON.stringify({ ...limits(w), paused: { ...limits(w).paused, retryAt: Date.now() - 1 } }));
    up = true;
    const out: any = await w.wa.listChats({});
    expect(out.chats.length).toBeGreaterThan(0);
    expect(limits(w).paused).toBeNull();
    expect(limits(w).failedConnects).toBe(0);
  });

  it("a retry that still cannot connect pauses an hour more after one try", async () => {
    const w = track(world((sock) => sock.close(408, "timed out"), { linked: true, timings: { openWaitMs: 20_000 } }));
    for (let i = 0; i < 3; i++) await codeOf(w.wa.listChats({}));
    writeFileSync(join(w.dir, "limits.json"), JSON.stringify({ ...limits(w), paused: { ...limits(w).paused, retryAt: Date.now() - 1 } }));
    const before = w.sockets.length;
    expect(await codeOf(w.wa.listChats({}))).toBe("WHATSAPP_REFUSED");
    expect(w.sockets.length).toBe(before + 1 + MAX_RECONNECTS);
    expect(limits(w).paused.retryAt).toBeGreaterThan(Date.now() + LIMITS.unreachableRetryMs - 60_000);
    const made = w.sockets.length;
    expect(await codeOf(w.wa.listChats({}))).toBe("PAUSED_REFUSED");
    expect(w.sockets.length).toBe(made);
  });

  it("a link the phone confirmed clears a logout pause even when WhatsApp's restart then fails to reconnect", async () => {
    const w = track(world((sock, n, w) => {
      if (n === 0) { sock.qr(); setTimeout(() => { w.auth.linked = true; sock.close(515, "restart required"); }, 20); }
      else sock.close(428, "connection lost");
    }, { timings: LINK_IN_ITS_TIME }));
    pause("logged_out", "WhatsApp logged this device out.", { dir: w.dir, timeZone: "UTC" });
    await w.wa.startLink({ phone: "919812345678" });
    await linkDone(w);
    const status: any = await w.wa.linkStatus();
    expect(status.link.phase).toBe("linked");
    expect(status.paused).toBeUndefined();
    expect(w.sockets.length).toBe(1 + MAX_RECONNECTS);
  });

  it("an account refused while a link waits pauses everything, a new link too", async () => {
    const w = track(world((sock) => { sock.qr(); setTimeout(() => sock.close(403, "forbidden"), 20); }));
    await w.wa.startLink({ phone: "919812345678" });
    await sleep(80);
    expect((await w.wa.linkStatus() as any).link.phase).toBe("failed");
    expect(limits(w).paused).toMatchObject({ kind: "refused" });
    expect(await codeOf(w.wa.startLink({ phone: "919812345678" }))).toBe("PAUSED_REFUSED");
    expect(w.sockets.length).toBe(1);
  });

  it("a link refused at once pauses; one that cannot connect 3 times in a row pauses too, never looping", async () => {
    const refused = track(world((sock) => sock.close(403, "forbidden")));
    expect(await codeOf(refused.wa.startLink({ phone: "919812345678" }))).toBe("WHATSAPP_REFUSED");
    expect(limits(refused).paused).toMatchObject({ kind: "refused" });
    expect(refused.sockets.every((s) => s.ended)).toBe(true);
    const failing = track(world((sock) => sock.close(408, "timed out")));
    expect(await codeOf(failing.wa.startLink({ qr: true }))).toBe("CONNECT_FAILED");
    expect(await codeOf(failing.wa.startLink({ qr: true }))).toBe("CONNECT_FAILED");
    expect(await codeOf(failing.wa.startLink({ qr: true }))).toBe("WHATSAPP_REFUSED");
    expect(await codeOf(failing.wa.startLink({ qr: true }))).toBe("PAUSED_REFUSED");
    expect(failing.sockets.length).toBe(3);
  });

  it("a link that gets its QR code resets the failed-connection count", async () => {
    let n = 0;
    const w = track(world((sock) => { if (n++ === 1) sock.qr(); else sock.close(408, "timed out"); }));
    expect(await codeOf(w.wa.startLink({ qr: true }))).toBe("CONNECT_FAILED");
    expect(await codeOf(w.wa.startLink({ qr: true }))).toBeNull();
    expect(limits(w).failedConnects).toBe(0);
  });

  it("a WebSocket that cannot connect (code 500 or an HTTP status from the egress) is a failed connect, never a logout", async () => {
    for (const [code, message] of [[500, "WebSocket Error (WebSocket connection to 'wss://web.whatsapp.com/ws/chat' failed: Failed to connect)"], [500, "WebSocket Error (Proxy connection failed)"], [403, "WebSocket Error (Unexpected server response: 403)"]] as const) {
      const linking = track(world((sock) => sock.close(code, message)));
      expect(await codeOf(linking.wa.startLink({ qr: true }))).toBe("CONNECT_FAILED");
      expect(limits(linking).paused).toBeNull();
      expect(limits(linking).failedConnects).toBe(1);
      expect(await codeOf(linking.wa.listChats({}))).toBe("NOT_LINKED");
      const linked = track(world((sock) => sock.close(code, message), { linked: true }));
      expect(await codeOf(linked.wa.listChats({}))).toBe("CONNECT_FAILED");
      expect(linked.auth.linked).toBe(true);
      expect(linked.auth.cleared).toBe(0);
      expect(limits(linked).paused).toBeNull();
      expect(linked.sockets.length).toBe(1 + MAX_RECONNECTS);
    }
  });

  it("a 500 Failed to connect before open on a linked device keeps the link and the stored chats", async () => {
    const w = track(world((sock) => sock.close(500, "WebSocket Error (WebSocket connection to 'wss://web.whatsapp.com/ws/chat' failed: Failed to connect)"), { linked: true }));
    w.wa.store.addMessages(history().messages);
    const chats = w.wa.store.chatCount;
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(w.auth.cleared).toBe(0);
    expect(w.wa.store.chatCount).toBe(chats);
    expect(limits(w).paused).toBeNull();
  });

  it("a 500 with a transport message after the session was open reconnects, the link kept", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    w.sockets[0].close(500, "WebSocket Error (socket hang up)");
    expect(await codeOf(w.wa.readChat({ chat: "Mom" }))).toBeNull();
    expect(w.sockets.length).toBe(2);
    expect(w.auth.cleared).toBe(0);
    expect(limits(w).paused).toBeNull();
  });

  it("a bad session WhatsApp reports during the handshake, before open, forgets the link and pauses", async () => {
    const w = track(world((sock) => sock.close(500, "Stream Errored (bad-session)"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("NOT_LINKED");
    expect(w.auth.linked).toBe(false);
    expect(limits(w).paused).toMatchObject({ kind: "logged_out" });
    expect(w.sockets.length).toBe(1);
  });

  it("Baileys' own 500 (Cancelled) is a failed connect: the link kept", async () => {
    const w = track(world((sock) => sock.close(500, "Cancelled"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("CONNECT_FAILED");
    expect(w.auth.cleared).toBe(0);
    expect(limits(w).paused).toBeNull();
  });

  it("a real bad session (500 on an open connection, WhatsApp's own words) still forgets the link and pauses", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    w.sockets[0].close(500, "Stream Errored (bad-session)");
    expect(await codeOf(w.wa.listChats({}))).toBe("NOT_LINKED");
    expect(w.auth.linked).toBe(false);
    expect(w.wa.store.chatCount).toBe(0);
    expect(limits(w).paused).toMatchObject({ kind: "logged_out" });
    expect(w.sockets.length).toBe(1);
  });

  it("another device taking over is reported, not fought over", async () => {
    const w = track(world((sock) => sock.close(440, "replaced"), { linked: true }));
    expect(await codeOf(w.wa.listChats({}))).toBe("REPLACED");
    expect(w.sockets.length).toBe(1);
  });
});

describe("what a close means (closeKind)", () => {
  const transport = [
    "WebSocket Error (WebSocket connection to 'wss://web.whatsapp.com/ws/chat' failed: Failed to connect)",
    "WebSocket Error (WebSocket connection to 'wss://web.whatsapp.com/ws/chat' failed: Proxy connection failed)",
    "WebSocket Error (Unexpected server response: 403)", "connect ECONNREFUSED 127.0.0.1:443", "read ECONNRESET", "connect ETIMEDOUT",
    "getaddrinfo ENOTFOUND web.whatsapp.com", "getaddrinfo EAI_AGAIN web.whatsapp.com", "socket hang up", "TLS handshake failed", "unable to verify the first certificate",
  ];
  it("knows each transport message shape, and WhatsApp's own words are none", () => {
    for (const m of transport) expect(`${m}: ${isTransportFailure(m)}`).toBe(`${m}: true`);
    for (const m of ["Stream Errored (bad-session)", "Stream Errored (conflict)", "Connection Failure", "Intentional Logout", "Connection Terminated"]) expect(`${m}: ${isTransportFailure(m)}`).toBe(`${m}: false`);
  });

  it("a 500 ends the link only as WhatsApp's stream error, before or after open; Baileys' own 500s and transport failures never", () => {
    for (const m of transport) expect(closeKind(500, m)).toBe("failed");
    expect(closeKind(500, "Stream Errored (bad-session)")).toBe("logged_out");
    expect(closeKind(500, "Stream Errored (WebSocket Error (socket hang up))")).toBe("failed");
    for (const m of ["Cancelled", "All encryptions failed", "Media upload failed on all hosts", "Connection Failure"]) expect(`${m}: ${closeKind(500, m)}`).toBe(`${m}: failed`);
  });

  it("401 and 411 are a logout either way; 403 a refusal unless the network gave it; 440 replaced; the rest a failed connect", () => {
    expect(closeKind(401, "Connection Failure")).toBe("logged_out");
    expect(closeKind(411, "Multidevice mismatch")).toBe("logged_out");
    expect(closeKind(403, "Connection Failure")).toBe("refused");
    expect(closeKind(403, "WebSocket Error (Unexpected server response: 403)")).toBe("failed");
    expect(closeKind(440, "Stream Errored (conflict)")).toBe("replaced");
    for (const code of [0, 408, 428, 503, 515]) expect(closeKind(code, "x")).toBe("failed");
  });
});

describe("the runaway guard", () => {
  it("refuses the 121st call in an hour without connecting", async () => {
    const w = track(linkedWorld());
    const now = Date.now();
    writeFileSync(join(w.dir, "limits.json"), JSON.stringify({ calls: Array.from({ length: LIMITS.callsPerHour }, (_, i) => now - i * 1000) }));
    expect(await codeOf(w.wa.listChats({}))).toBe("CALL_LIMIT_HOUR");
    expect(w.sockets.length).toBe(0);
  });
});

describe("the store and what reads answer", () => {
  it("read-chat: the shape Flock's gate checks, oldest first, media as placeholders only", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.readChat({ chat: "school parents" });
    expect(out.chat).toBe("School Parents");
    expect(out.messages.map((m: any) => m.text)).toEqual(["[photo] Sports day notice", "[document]"]);
    expect(out.messages[0]).toMatchObject({ from: "Ravi", mine: false, media: { kind: "photo", caption: "Sports day notice", size: 120000 } });
    expect(out.messages[1].media).toEqual({ kind: "document", fileName: "circular.pdf", size: 2048 });
    for (const m of out.messages) expect(typeof m.time).toBe("string");
    expect(JSON.stringify(out)).not.toContain("mmg.whatsapp.net");
  });

  it("leaves out status updates, broadcasts and housekeeping such as reactions", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.readChat({ chat: "Mom" });
    expect(out.messages.map((m: any) => m.text)).toEqual(["Dinner at 8?"]);
    const list: any = await w.wa.listChats({});
    expect(list.chats.map((c: any) => c.name)).not.toContain("status");
  });

  it("names a person by their saved contact name over the name they gave themselves", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.listChats({});
    expect(out.chats[0]).toMatchObject({ name: "Mom", kind: "person", unread: 1, preview: "Dinner at 8?" });
  });

  it("search finds chats by name and messages by their words, in the gate's shape", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.search({ query: "SPORTS" });
    expect(out.messages).toEqual([expect.objectContaining({ chat: "School Parents", text: "[photo] Sports day notice" })]);
    const byName: any = await w.wa.search({ query: "school" });
    expect(byName.chats.map((c: any) => c.name)).toEqual(["School Parents"]);
  });

  it("new messages that arrive while the session is open are added and read on the next call", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    w.sockets[0].emit("messages.upsert", { type: "notify", messages: [{ key: { id: "N1", remoteJid: "919811111111@s.whatsapp.net" }, message: { extendedTextMessage: { text: "Call me" } }, messageTimestamp: Math.floor(Date.now() / 1000) }] });
    const out: any = await w.wa.readChat({ chat: "Mom" });
    expect(out.messages.at(-1).text).toBe("Call me");
  });

  it("two chats with one name: refused, without giving out their numbers", async () => {
    const w = track(linkedWorld());
    w.wa.store.applyContacts([{ id: "919833333333@s.whatsapp.net", name: "Mom" }]);
    w.wa.store.applyChats([{ id: "919833333333@s.whatsapp.net", conversationTimestamp: Math.floor(Date.now() / 1000) }]);
    const err = await w.wa.readChat({ chat: "Mom" }).catch((e) => e);
    expect(err.code).toBe("CHAT_AMBIGUOUS");
    expect(err.message).not.toMatch(/\d{6,}/);
  });

  it("a broken chat in the saved store is dropped; the rest still reads", async () => {
    const w0 = track(linkedWorld());
    await w0.wa.listChats({});
    w0.wa.shutdown();
    const saved = JSON.parse(readFileSync(join(w0.dir, "store.json"), "utf8"));
    saved.chats["bad@s.whatsapp.net"] = null;
    saved.chats["worse@s.whatsapp.net"] = { jid: "worse@s.whatsapp.net", name: "Worse", kind: "person", lastAt: 1, unread: 0, messages: "x" };
    saved.chats["919811111111@s.whatsapp.net"].messages.push({ id: 5 });
    writeFileSync(join(w0.dir, "store.json"), JSON.stringify(saved));
    const { Store } = await import("../../skills/whatsapp/server/_store");
    const store = new Store(w0.dir);
    expect(store.listChats(10).map((c) => c.name)).toEqual(["Mom", "School Parents"]);
    expect(store.findChats("Mom")[0].messages.map((m) => m.text)).toEqual(["Dinner at 8?"]);
  });

  it("is kept in the data folder only, capped", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    expect(readdirSync(w.dir).sort()).toEqual(["limits.json", "store.json"]);
  });
});

describe("the names saved in the phone's contacts", () => {
  const SCHOOL = "919861907330@s.whatsapp.net";
  const schoolWorld = (onSock?: (sock: any, n: number) => void) => linkedWorld((sock, n) => {
    if (n === 0) sock.emit("chats.upsert", [{ id: SCHOOL, conversationTimestamp: Math.floor(Date.now() / 1000) - 30 }]);
    sock.contacts = [{ id: SCHOOL, name: "Koala Jr. Kg." }];
    onSock?.(sock, n);
  });

  it("come across on the first connection, so a chat known only by its number is found by its saved name", async () => {
    const w = track(schoolWorld());
    const out: any = await w.wa.search({ query: "koala" });
    expect(out.chats.map((c: any) => c.name)).toEqual(["Koala Jr. Kg."]);
    expect(w.sockets[0].resyncs).toEqual([{ collections: ["critical_unblock_low"], initial: true }]);
  });

  it("are brought up to date on every later connection, with only what changed", async () => {
    const w = track(schoolWorld((sock, n) => { if (n === 1) sock.contactChanges = [{ id: SCHOOL, name: "Koala School" }]; }));
    await w.wa.listChats({});
    await sleep(120);
    const out: any = await w.wa.search({ query: "koala" });
    expect(out.chats.map((c: any) => c.name)).toEqual(["Koala School"]);
    expect(w.sockets.map((s) => s.resyncs)).toEqual([
      [{ collections: ["critical_unblock_low"], initial: true }],
      [{ collections: ["critical_unblock_low"], initial: false }],
    ]);
  });

  it("a contact WhatsApp gives by its private id is named on its phone number's chat", async () => {
    const w = track(schoolWorld((sock) => { sock.contacts = [{ id: "123456789@lid", phoneNumber: SCHOOL, name: "Koala Jr. Kg." }]; }));
    const out: any = await w.wa.search({ query: "koala jr" });
    expect(out.chats.map((c: any) => c.name)).toEqual(["Koala Jr. Kg."]);
  });

  it("a slow or failed sync never holds up the call, and the next connection asks again in full", async () => {
    const w = track(schoolWorld((sock, n) => { sock.resyncMode = n === 0 ? "hang" : "fail"; }));
    const started = Date.now();
    const out: any = await w.wa.listChats({});
    // The first sync never answers: a call held up by it would not come back at all.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(out.chats.length).toBeGreaterThan(0);
    await sleep(120);
    await w.wa.listChats({});
    expect(w.sockets[1].resyncs).toEqual([{ collections: ["critical_unblock_low"], initial: true }]);
  });

  it("come across when a device is linked", async () => {
    const w = track(world((sock, n) => {
      if (n === 0) { sock.qr(); setTimeout(() => { sock.contacts = [{ id: SCHOOL, name: "Koala Jr. Kg." }]; sock.open(); sock.emit("messaging-history.set", { ...history(), chats: [...history().chats, { id: SCHOOL, conversationTimestamp: 1 }] }); }, 20); }
    }));
    await w.wa.startLink({ phone: "+91 98123 45678" });
    await sleep(200);
    expect(w.sockets[0].resyncs).toEqual([{ collections: ["critical_unblock_low"], initial: true }]);
  });
});

describe("no media is ever downloaded", () => {
  it("a read of chats full of photos and documents downloads nothing and fetches nothing", async () => {
    const realFetch = globalThis.fetch;
    let fetched = 0;
    globalThis.fetch = (async () => { fetched++; throw new Error("no fetch"); }) as any;
    try {
      const w = track(linkedWorld());
      await w.wa.readChat({ chat: "School Parents" });
      await w.wa.search({ query: "circular" });
      expect(fetched).toBe(0);
      expect(w.sockets.flatMap((s) => s.forbidden)).toEqual([]);
    } finally { globalThis.fetch = realFetch; }
  });

  it("no script of the connector calls a media download, a profile picture or presence", () => {
    const dir = join(import.meta.dir, "../../skills/whatsapp/server");
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts"))) {
      const src = readFileSync(join(dir, f), "utf8");
      for (const call of ["downloadMediaMessage", "downloadContentFromMessage", "updateMediaMessage", "profilePictureUrl", "presenceSubscribe", "sendPresenceUpdate", "fetchMessageHistory"]) {
        expect(`${f}: ${src.includes(call) ? call : ""}`).toBe(`${f}: `);
      }
    }
  });
});

describe("sending", () => {
  it("sends one text to the chat named, with no link preview, on the session's connection", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.sendMessage({ chat: "Mom", text: "Reaching by 8 https://maps.example/x" });
    expect(out).toMatchObject({ chat: "Mom", sent: true });
    const sent = w.sockets.flatMap((s) => s.sent);
    expect(sent).toEqual([{ jid: "919811111111@s.whatsapp.net", content: { text: "Reaching by 8 https://maps.example/x", linkPreview: null } }]);
    expect(limits(w).sends.length).toBe(1);
    expect(JSON.stringify(limits(w))).not.toContain("Reaching");
    await sleep(150);
    expect(w.sockets.every((s) => s.ended)).toBe(true);
  });

  it("refuses lists, mass mentions and a missing text before connecting, and a name with no chat before sending", async () => {
    const w = track(linkedWorld());
    expect(await codeOf(w.wa.sendMessage({ chat: ["Mom", "Ravi"], text: "hi" }))).toBe("ONE_RECIPIENT");
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", to: "919800000000", text: "hi" }))).toBe("ONE_RECIPIENT");
    expect(await codeOf(w.wa.sendMessage({ chat: "School Parents", text: "@everyone meeting" }))).toBe("MASS_MENTION");
    for (const text of ["(@all) meeting", "hi,@everyone", "@Here now", "meet\n@group"]) expect(await codeOf(w.wa.sendMessage({ chat: "School Parents", text }))).toBe("MASS_MENTION");
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", text: "  " }))).toBe("MISSING_PARAM");
    expect(await codeOf(w.wa.sendMessage({ chat: "x".repeat(3), text: "a".repeat(4001) }))).toBe("TOO_LONG");
    expect(w.sockets.length).toBe(0);
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", recipients: ["+919632104368"], text: "hi" }))).toBe("ONE_RECIPIENT");
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", numbers: "919632104368", text: "hi" }))).toBe("ONE_RECIPIENT");
    expect(await codeOf(w.wa.sendMessage({ chat: "status@broadcast", text: "hi" }))).toBe("CHAT_NOT_FOUND");
    expect(await codeOf(w.wa.sendMessage({ chat: "999@g.us", text: "hi" }))).toBe("CHAT_NOT_FOUND");
    expect(await codeOf(w.wa.sendMessage({ chat: "+919800000000", text: "hi" }))).toBe("NOT_ON_WHATSAPP");
    expect(w.sockets.flatMap((s) => s.sent)).toEqual([]);
    expect(limits(w).sends).toEqual([]);
  });

  it("sends to a new number that is on WhatsApp, however it is written", async () => {
    const w = track(linkedWorld());
    for (const chat of ["+91 96321 04368", "+91-96321-04368", "0091 9632104368", "919632104368", "096321 04368", "96321 04368"]) {
      const out: any = await w.wa.sendMessage({ chat, text: `Hello ${chat}` });
      expect(out).toMatchObject({ chat: "+919632104368", id: "919632104368@s.whatsapp.net", kind: "person", sent: true });
    }
    expect(w.sockets.flatMap((s) => s.sent.map((m) => m.jid))).toEqual(Array(6).fill("919632104368@s.whatsapp.net"));
    const asks = w.sockets.flatMap((s) => s.whatsAppAsks);
    expect(asks[0]).toBe("919632104368");
    expect(new Set(asks)).toEqual(new Set(["919632104368"]));
  });

  it("a number with no WhatsApp is a plain, final refusal; nothing is sent", async () => {
    const w = track(linkedWorld());
    const err = await w.wa.sendMessage({ chat: "+91 98000 00000", text: "hi" }).catch((e) => e);
    expect(err.code).toBe("NOT_ON_WHATSAPP");
    expect(err.message).toMatch(/\+919800000000 has no WhatsApp/);
    expect(err.message).toMatch(/final/);
    expect(w.sockets.flatMap((s) => s.sent)).toEqual([]);
    expect(limits(w).sends).toEqual([]);
  });

  it("a number check that fails is never reported as no WhatsApp; nothing is sent", async () => {
    const w = track(linkedWorld());
    await w.wa.sendMessage({ chat: "Mom", text: "warm up" });
    w.sockets.at(-1)!.onWhatsAppFails = true;
    const err = await w.wa.sendMessage({ chat: "+91 96321 04368", text: "hi" }).catch((e) => e);
    expect(err.code).toBe("SEND_FAILED");
    expect(err.message).toMatch(/nothing was sent/);
    (w.sockets.at(-1) as any).onWhatsApp = undefined;
    expect(await codeOf(w.wa.sendMessage({ chat: "+91 96321 04368", text: "hi" }))).toBe("SEND_FAILED");
    expect(w.sockets.flatMap((s) => s.sent).length).toBe(1);
  });

  it("a local number with no country code known asks for one", async () => {
    const w = track(world((sock, n) => { sock.open(); if (n === 0) sock.emit("messaging-history.set", history()); }, { linked: true, me: "someone@lid" }));
    expect(await codeOf(w.wa.sendMessage({ chat: "96321 04368", text: "hi" }))).toBe("NEED_COUNTRY_CODE");
  });

  it("a name that matches no chat says so and how to reach someone new, never that it was renamed only", async () => {
    const w = track(linkedWorld());
    const err = await w.wa.sendMessage({ chat: "Greenwood School", text: "hi" }).catch((e) => e);
    expect(err.code).toBe("CHAT_NOT_FOUND");
    expect(err.message).toMatch(/There is no chat named "Greenwood School"/);
    expect(err.message).toMatch(/give their phone number with the country code/);
    expect(w.sockets.flatMap((s) => s.whatsAppAsks)).toEqual([]);
  });

  it("waits between sends: the gap plus a random 1 to 3 second pause, never a refusal", async () => {
    const w = track(world((sock, n) => { sock.open(); if (n === 0) sock.emit("messaging-history.set", history()); }, { linked: true, random: () => 0.25, timings: { sendGapMs: 5_000 } }));
    await w.wa.sendMessage({ chat: "Mom", text: "first" });
    await w.wa.sendMessage({ chat: "Mom", text: "second" });
    const waits = w.sleeps.filter((ms) => ms >= 1_000);
    expect(waits.length).toBe(2);
    expect(waits[0]).toBe(1_500);
    expect(waits[1]).toBeGreaterThan(5_000 + 1_500);
    expect(waits[1]).toBeLessThanOrEqual(1_500 + 5_000 + 1_500);
    expect(w.sockets.flatMap((s) => s.sent).length).toBe(2);
  });

  it("the pause before a send counts toward the gap after it: sends really go at least the gap plus a pause apart", async () => {
    let jitter = 0.99;
    const w = track(world((sock, n) => { sock.open(); if (n === 0) sock.emit("messaging-history.set", history()); }, { linked: true, random: () => jitter, timings: { sendGapMs: 5_000 } }));
    await w.wa.sendMessage({ chat: "Mom", text: "first" });
    jitter = 0;
    await w.wa.sendMessage({ chat: "Mom", text: "second" });
    const [a, b] = limits(w).sends.map((x: any) => x.at);
    expect(b - a).toBe(5_000 + 1_000);
  });

  it("refuses a new chat past 10 different chats in an hour, but a chat already messaged still works", async () => {
    const w = track(linkedWorld());
    const now = Date.now();
    writeFileSync(join(w.dir, "limits.json"), JSON.stringify({ sends: Array.from({ length: LIMITS.chatsPerHour }, (_, i) => ({ at: now - 60_000 * (i + 1), chat: i === 0 ? "919811111111@s.whatsapp.net" : `c${i}@s.whatsapp.net`, text: `h${i}` })) }));
    expect(await codeOf(w.wa.sendMessage({ chat: "School Parents", text: "hello" }))).toBe("CHAT_LIMIT_HOUR");
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", text: "hello" }))).toBeNull();
  });

  it("refuses the same text to a 4th chat in a day", async () => {
    const w = track(linkedWorld());
    const now = Date.now();
    const { textHash } = await import("../../skills/whatsapp/server/_limits");
    writeFileSync(join(w.dir, "limits.json"), JSON.stringify({ sends: ["a", "b", "c"].map((c, i) => ({ at: now - 60_000 * (i + 1), chat: `${c}@s.whatsapp.net`, text: textHash("Meeting at 5") })) }));
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", text: "meeting AT 5" }))).toBe("SAME_TEXT_LIMIT");
    expect(w.sockets.flatMap((s) => s.sent)).toEqual([]);
  });

  it("stops at 20 sends an hour", async () => {
    const w = track(linkedWorld());
    for (let i = 0; i < LIMITS.sendsPerHour; i++) await w.wa.sendMessage({ chat: "Mom", text: `note ${i}` });
    expect(await codeOf(w.wa.sendMessage({ chat: "Mom", text: "one more" }))).toBe("SEND_LIMIT_HOUR");
    expect(w.sockets.flatMap((s) => s.sent).length).toBe(LIMITS.sendsPerHour);
  });

  it("a send WhatsApp did not take says it may not have gone, never that it went", async () => {
    const w = track(linkedWorld((sock) => { sock.sendMessage = async () => { throw new Error("socket closed"); }; }));
    const err = await w.wa.sendMessage({ chat: "Mom", text: "hi" }).catch((e) => e);
    expect(err.code).toBe("SEND_FAILED");
    expect(err.message).toMatch(/may not have gone out/);
  });

  it("a connection that drops during the wait sends nothing and says so", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    const realSleep = (w.wa as any).sleep;
    (w.wa as any).sleep = async (ms: number) => { w.sockets[0].close(428, "connection lost"); return realSleep(Math.min(ms, 5)); };
    const err = await w.wa.sendMessage({ chat: "Mom", text: "hi" }).catch((e) => e);
    expect(err.code).toBe("SEND_FAILED");
    expect(err.message).toMatch(/nothing went out/);
    expect(w.sockets.flatMap((s) => s.sent)).toEqual([]);
  });
});

describe("sessions and links overlapping", () => {
  it("an idle close that comes due while a call waits its turn leaves the session to that call", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    const hold = (w.wa as any).exclusive(() => sleep(100));
    const read = w.wa.readChat({ chat: "Mom" });
    await hold;
    await read;
    await sleep(20);
    expect(w.sockets[0].ended).toBe(false);
    expect(w.sockets.length).toBe(1);
    await sleep(100);
    expect(w.sockets[0].ended).toBe(true);
  });

  it("a link asked for while a session is open leaves it alone when WhatsApp is linked", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    expect(await w.wa.startLink({ phone: "919812345678" })).toMatchObject({ linked: true });
    expect(w.sockets.length).toBe(1);
    expect(w.sockets[0].ended).toBe(false);
  });

  it("unlink while a link waits ends the link without contacting WhatsApp", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    const out: any = await w.wa.unlink();
    expect(out).toMatchObject({ unlinked: true, loggedOut: false });
    expect(w.sockets.length).toBe(1);
    expect(w.sockets[0].ended).toBe(true);
    expect((await w.wa.linkStatus() as any).link.phase).toBe("none");
  });

  it("a fresh link forgets the chats of the link before it", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    w.wa.store.addMessages(history().messages);
    expect(w.wa.store.chatCount).toBeGreaterThan(0);
    await w.wa.startLink({ phone: "919812345678" });
    expect(w.wa.store.chatCount).toBe(0);
  });
});

describe("shutting down", () => {
  it("closes a link still waiting for its first QR code at once, its time counted", async () => {
    const w = track(world(() => {}, { timings: LINK_IN_ITS_TIME }));
    const link = w.wa.startLink({ phone: "919812345678" }).catch((e) => e);
    await until(() => w.sockets.length > 0);
    await sleep(30);
    w.wa.shutdown();
    expect(w.sockets[0].ended).toBe(true);
    expect(limits(w).usage.ms).toBeGreaterThan(0);
    await link;
  });

  it("closes a waiting link and an open session without waiting for a send in progress", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    w.wa.shutdown();
    expect(w.sockets[0].ended).toBe(true);
    const sending = track(linkedWorld());
    await sending.wa.listChats({});
    (sending.wa as any).sleep = () => sleep(200);
    const send = sending.wa.sendMessage({ chat: "Mom", text: "hi" }).catch((e) => e);
    await sleep(20);
    sending.wa.shutdown();
    expect(sending.sockets[0].ended).toBe(true);
    expect(limits(sending).usage.ms).toBeGreaterThan(0);
    expect((await send).code).toBe("SEND_FAILED");
    expect(sending.sockets[0].sent).toEqual([]);
  });

  it("counts each connection's time exactly once: a link's two connections, then shutdowns and status calls", async () => {
    let clock = Date.UTC(2026, 10, 25, 9, 0, 0);
    const w = track(world((sock, n, w) => {
      if (n === 0) { sock.qr(); setTimeout(() => { clock += 10_000; w.auth.linked = true; sock.close(515, "restart required"); }, 20); }
      else { clock += 5_000; sock.open(); sock.emit("messaging-history.set", history()); }
    }, { now: () => clock, timings: { linkWindowMs: 60_000 } }));
    await w.wa.startLink({ phone: "919812345678" });
    await linkDone(w);
    expect(w.sockets.every((s) => s.ended)).toBe(true);
    expect(limits(w).usage.ms).toBe(15_000);
    w.wa.shutdown();
    w.wa.shutdown();
    await w.wa.linkStatus();
    expect(limits(w).usage.ms).toBe(15_000);
  });
});

describe("unlink", () => {
  it("logs this device out and forgets the link and every chat", async () => {
    const w = track(linkedWorld());
    await w.wa.listChats({});
    const out: any = await w.wa.unlink();
    expect(out).toMatchObject({ unlinked: true, loggedOut: true });
    expect(w.sockets.at(-1)!.loggedOut).toBe(true);
    expect(w.auth.linked).toBe(false);
    expect(w.wa.store.chatCount).toBe(0);
  });
});

describe("who it is signed in as (signedInAs)", () => {
  const MASKED = "+91••••••5678";
  const wholeNumber = /919876545678|98765456/;

  it("every answer from a linked WhatsApp carries the linked number, masked, never the whole number", async () => {
    const w = track(linkedWorld());
    const answers: any[] = [
      await w.wa.linkStatus(),
      await w.wa.startLink({ phone: "919876545678" }),
      await w.wa.listChats({}),
      await w.wa.readChat({ chat: "Mom" }),
      await w.wa.search({ query: "dinner" }),
      await w.wa.sendMessage({ chat: "Mom", text: "On my way" }),
      await w.wa.unlink(),
    ];
    for (const out of answers) {
      expect(out.signedInAs).toBe(MASKED);
      expect(JSON.stringify(out)).not.toMatch(wholeNumber);
    }
  });

  it("none when WhatsApp is not linked, or while a link waits for the person", async () => {
    const w = track(world((sock) => sock.qr(), { timings: LINK_IN_ITS_TIME }));
    expect((await w.wa.linkStatus() as any).signedInAs).toBeUndefined();
    const started: any = await w.wa.startLink({ phone: "919876545678" });
    expect(started.signedInAs).toBeUndefined();
    w.auth.linked = true;
    const waiting: any = await w.wa.linkStatus();
    expect(waiting.linked).toBe(false);
    expect(waiting.signedInAs).toBeUndefined();
    w.auth.linked = false;
    expect((await w.wa.unlink() as any).signedInAs).toBeUndefined();
    expect((await w.wa.linkStatus() as any).signedInAs).toBeUndefined();
  });

  it("once a link finishes, the status says who it linked", async () => {
    const w = track(world((sock, n, w) => {
      if (n === 0) { sock.qr(); setTimeout(() => { w.auth.linked = true; sock.close(515, "restart required"); }, 20); }
      else sock.open();
    }, { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919876545678" });
    await linkDone(w);
    const status: any = await w.wa.linkStatus();
    expect(status).toMatchObject({ linked: true, signedInAs: MASKED });
  });

  it("only from the link's own phone-number id, with its device stripped", () => {
    const link = (id: unknown, linked = true) => ({ state: { creds: { me: { id } }, keys: {} }, saveCreds: async () => {}, registered: () => linked });
    expect(signedInAsOf(link(OWN_JID))).toBe(MASKED);
    expect(signedInAsOf(link("919876545678@s.whatsapp.net"))).toBe(MASKED);
    expect(signedInAsOf(link(OWN_JID, false))).toBeUndefined();
    expect(signedInAsOf(link("12345678901234:3@lid"))).toBeUndefined();
    expect(signedInAsOf(link(undefined))).toBeUndefined();
    expect(signedInAsOf(link("not a jid"))).toBeUndefined();
    expect(signedInAsOf(undefined)).toBeUndefined();
  });

  it("shows the country calling code and the last 4 digits, the middle hidden", () => {
    expect(maskedWithCode("919876545678")).toBe("+91••••••5678");
    expect(maskedWithCode("14155552671")).toBe("+1••••••2671");
    expect(maskedWithCode("971501234567")).toBe("+971•••••4567");
    expect(maskedWithCode("447911123456")).toBe("+44••••••3456");
    expect(maskedWithCode("79161234567")).toBe("+7••••••4567");
  });

  it("an unknown calling code hides everything but the last 4", () => {
    expect(maskedWithCode("99912345678")).toBe("+•••••••5678");
    expect(maskedWithCode("28012345678")).toBe("+•••••••5678");
  });

  it("never the whole number, whatever its length", () => {
    for (const digits of ["91987654", "9719876543", "12025550123", "919876545678", "971501234567890", "99912345"]) {
      const out = maskedWithCode(digits);
      expect(out).not.toContain(digits);
      expect(out.replace(/\D/g, "").length).toBeLessThan(digits.length);
      expect(out.endsWith(digits.slice(-4))).toBe(true);
    }
  });
});

describe("chats by id, and a chat that is gone", () => {
  const PARENTS = "1203630001@g.us";

  it("list-chats and search give each chat's id; read-chat takes the id, so a renamed group is still read", async () => {
    const w = track(linkedWorld());
    const listed: any = await w.wa.listChats({});
    expect(listed.chats.find((c: any) => c.name === "School Parents").id).toBe(PARENTS);
    w.wa.store.applyGroups([{ id: PARENTS, subject: "Class 2B Parents (2026-27)" }]);
    const out: any = await w.wa.readChat({ chat: PARENTS });
    expect(out).toMatchObject({ chat: "Class 2B Parents (2026-27)", id: PARENTS, kind: "group" });
    const found: any = await w.wa.search({ query: "sports day" });
    expect(found.messages[0]).toMatchObject({ chat: "Class 2B Parents (2026-27)", chatId: PARENTS });
  });

  it("a chat that is not there is one plain, final answer: never a hint to retry or wait", async () => {
    const w = track(linkedWorld());
    const err = await w.wa.readChat({ chat: "School Parents old name" }).catch((e) => e);
    expect(err.code).toBe("CHAT_NOT_FOUND");
    expect(err.message).toMatch(/renamed, removed, or the person left it/);
    expect(err.message).toMatch(/final/);
    expect(err.message).toMatch(/ask if they want to pick that chat again/);
    expect(err.message).not.toMatch(/try again|retry later|in a (minute|moment)|wait a/i);
  });

  it("a contact saved in the phone with no chat stored yet is read and sent to by its saved name or number", async () => {
    const w = track(linkedWorld((sock) => { sock.contacts = [{ id: "919861907330@s.whatsapp.net", name: "Koala Jr. Kg." }]; }));
    await w.wa.listChats({});
    const byName: any = await w.wa.readChat({ chat: "Koala Jr. Kg." });
    expect(byName).toMatchObject({ chat: "Koala Jr. Kg.", id: "919861907330@s.whatsapp.net", messages: [] });
    const byNumber: any = await w.wa.readChat({ chat: "+91 98619 07330" });
    expect(byNumber.chat).toBe("Koala Jr. Kg.");
    expect(await w.wa.sendMessage({ chat: "Koala Jr. Kg.", text: "hi" })).toMatchObject({ chat: "Koala Jr. Kg.", id: "919861907330@s.whatsapp.net", sent: true });
  });
});

describe("chatById: an exact name before a number", () => {
  it("digits a chat is named are that chat; a '+' number or digits no chat is named are a person's id", async () => {
    const w = track(linkedWorld((sock) => { sock.contacts = [{ id: "12345678@s.whatsapp.net", name: "Dad" }]; }));
    await w.wa.listChats({});
    w.wa.store.applyGroups([{ id: "1203630077@g.us", subject: "12345678" }]);
    expect(w.wa.store.chatById("12345678")).toBeNull();
    const read: any = await w.wa.readChat({ chat: "12345678" });
    expect(read.id).toBe("1203630077@g.us");
    expect(w.wa.store.chatById("+12345678")?.jid).toBe("12345678@s.whatsapp.net");
    expect(w.wa.store.chatById("+1 2345-678")?.name).toBe("Dad");
    expect(w.wa.store.chatById("87654321")).toBeNull();
    expect(w.wa.store.chatById("1203630077@g.us")?.name).toBe("12345678");
  });

  it("every list-chats row carries its id", async () => {
    const w = track(linkedWorld());
    const listed: any = await w.wa.listChats({});
    expect(listed.chats.length).toBeGreaterThan(0);
    for (const c of listed.chats) expect(c.id).toMatch(/@(g\.us|s\.whatsapp\.net|lid|newsletter)$/);
  });
});

describe("the groups the person is in", () => {
  const PARENTS = "1203630001@g.us";
  const CHESS = "1203630009@g.us";
  const chess = { [CHESS]: { id: CHESS, subject: "Chess Club" } };
  const errors: unknown[][] = [];
  const realError = console.error;
  beforeEach(() => { errors.length = 0; console.error = (...a: unknown[]) => { errors.push(a); }; });
  afterEach(() => { console.error = realError; });

  /** A linked world whose chat list carries no groups, so only a group fetch names them. */
  const noGroupsWorld = (onSock?: (sock: any, n: number) => void, opts: Pick<Parameters<typeof world>[1] & {}, "now" | "timings"> = {}) => world((sock, n) => {
    sock.open();
    if (n === 0) sock.emit("messaging-history.set", { ...history(), chats: history().chats.filter((c) => !c.id.endsWith("@g.us")), messages: [] });
    onSock?.(sock, n);
  }, { linked: true, ...opts });

  it("a session start asks for them when none are known (after a relink), so a group is found by its name", async () => {
    const w = track(noGroupsWorld((sock) => { sock.groups = chess; }));
    const out: any = await w.wa.readChat({ chat: "Chess Club" });
    expect(out.chat).toBe("Chess Club");
    expect(w.sockets[0].groupFetches).toBe(1);
    expect(w.wa.store.groupsFetchedAt).toBeGreaterThan(0);
  });

  it("a session start with fresh groups does not ask again", async () => {
    const w = track(linkedWorld((sock) => { sock.groups = { [PARENTS]: { id: PARENTS, subject: "School Parents" } }; }));
    await w.wa.listChats({});
    await sleep(120);
    await w.wa.listChats({});
    expect(w.sockets.length).toBe(2);
    expect(w.sockets.map((s) => s.groupFetches)).toEqual([1, 0]);
  });

  it("are asked for again once a day", async () => {
    let now = Date.now();
    const w = track(noGroupsWorld((sock) => { sock.groups = chess; }, { now: () => now }));
    await w.wa.listChats({});
    await sleep(120);
    now += 23 * 60 * 60_000;
    await w.wa.listChats({});
    await sleep(120);
    now += 2 * 60 * 60_000;
    await w.wa.listChats({});
    expect(w.sockets.map((s) => s.groupFetches)).toEqual([1, 0, 1]);
  });

  it("a lookup miss asks once on the open connection and looks again", async () => {
    let now = Date.now();
    const w = track(world((sock, n) => {
      sock.groups = { [PARENTS]: { id: PARENTS, subject: "School Parents" } };
      sock.open();
      if (n === 0) sock.emit("messaging-history.set", history());
    }, { linked: true, now: () => now }));
    await w.wa.listChats({});
    w.sockets[0].groups = { ...w.sockets[0].groups, ...chess };
    expect(await codeOf(w.wa.readChat({ chat: "Chess Club" }))).toBe("CHAT_NOT_FOUND");
    expect(w.sockets[0].groupFetches).toBe(1);
    now += 11 * 60_000;
    const out: any = await w.wa.readChat({ chat: "Chess Club" });
    expect(out.chat).toBe("Chess Club");
    expect(w.sockets.length).toBe(1);
    expect(w.sockets[0].groupFetches).toBe(2);
  });

  it("no storm: misses inside the retry window never ask again", async () => {
    const w = track(noGroupsWorld());
    await w.wa.listChats({});
    for (let i = 0; i < 5; i++) expect(await codeOf(w.wa.readChat({ chat: `Nobody ${i}` }))).toBe("CHAT_NOT_FOUND");
    expect(await codeOf(w.wa.sendMessage({ chat: "Nobody", text: "hi" }))).toBe("CHAT_NOT_FOUND");
    expect(w.sockets[0].groupFetches).toBe(1);
  });

  it("a failed ask is logged, never fails the call, and the lookup still says CHAT_NOT_FOUND", async () => {
    const w = track(noGroupsWorld((sock) => { sock.groupsMode = "fail"; sock.groups = chess; }));
    const out: any = await w.wa.listChats({});
    expect(out.chats.map((c: any) => c.name)).toEqual(["Mom"]);
    expect(await codeOf(w.wa.readChat({ chat: "Chess Club" }))).toBe("CHAT_NOT_FOUND");
    expect(w.wa.store.groupsFetchedAt).toBe(0);
    expect(errors.some((e) => String(e[0]).includes("group fetch") && String(e[1]).includes("rate-overlimit"))).toBe(true);
  });

  it("a hanging ask never holds up the call: it gives up after its wait, logged", async () => {
    const w = track(noGroupsWorld((sock) => { sock.groupsMode = "hang"; }, { timings: { openWaitMs: 20_000 } }));
    // The ask never answers: a call that waited for it would never come back.
    const started = Date.now();
    const out: any = await w.wa.listChats({});
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(w.sockets[0].groupFetches).toBe(1);
    expect(out.chats.map((c: any) => c.name)).toEqual(["Mom"]);
    expect(w.wa.store.groupsFetchedAt).toBe(0);
    expect(errors.some((e) => String(e[0]).includes("group fetch (session start)") && String(e[1]).includes("no answer in time"))).toBe(true);
  });

  it("a failed ask at link time is logged, and the first session asks again", async () => {
    const w = track(world((sock, n, w) => {
      if (n === 0) { sock.qr(); setTimeout(() => { w.auth.linked = true; sock.close(515, "restart required"); }, 20); return; }
      sock.groups = chess;
      if (n === 1) sock.groupsMode = "fail";
      sock.open();
      if (n === 1) sock.emit("messaging-history.set", { ...history(), chats: [], messages: [] });
    }, { timings: LINK_IN_ITS_TIME }));
    await w.wa.startLink({ phone: "919812345678" });
    await linkDone(w);
    expect(errors.some((e) => String(e[0]).includes("group fetch (link)"))).toBe(true);
    const out: any = await w.wa.readChat({ chat: "Chess Club" });
    expect(out.chat).toBe("Chess Club");
    expect(w.sockets[2].groupFetches).toBe(1);
  });
});

describe("people are shown by the name saved in the phone, with their own WhatsApp name beside it", () => {
  const GROUP = "1203639999@g.us";
  const PRIYA = "919833333333@s.whatsapp.net";
  const dirs: string[] = [];
  afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  const store = async () => {
    const { Store } = await import("../../skills/whatsapp/server/_store");
    const dir = mkdtempSync(join(tmpdir(), "wa-names-"));
    dirs.push(dir);
    return { s: new Store(dir), dir, Store };
  };
  const groupMessage = (id: string, pushName?: string) => ({
    key: { remoteJid: GROUP, id, participant: PRIYA, fromMe: false }, messageTimestamp: 1_700_000_000, message: { conversation: `hi ${id}` }, ...(pushName ? { pushName } : {}),
  });

  it("the saved name beats the profile name, even when the contacts come after the message", async () => {
    const { s } = await store();
    s.applyGroups([{ id: GROUP, subject: "Book Club" }]);
    s.addMessages([groupMessage("g1", "Priya")]);
    expect(s.search("hi g1", 5).messages[0].from).toBe("Priya");
    s.applyContacts([{ id: PRIYA, name: "Priya Sharma" }]);
    expect(s.search("hi g1", 5).messages[0].from).toBe("Priya Sharma (~Priya)");
    expect(s.listChats(5)[0].preview).toBe("Priya Sharma (~Priya): hi g1");
  });

  it("shows both as `Saved (~Profile)` when they differ, case and spacing aside", async () => {
    const { s } = await store();
    s.applyContacts([{ id: PRIYA, name: "Priya Sharma" }]);
    s.addMessages([groupMessage("g1", "Pri ✨")]);
    expect(s.search("hi g1", 5).messages[0].from).toBe("Priya Sharma (~Pri ✨)");
    s.addMessages([groupMessage("g2", "priya  sharma")]);
    expect(s.search("hi g2", 5).messages[0].from).toBe("Priya Sharma");
  });

  it("the profile name with no saved name, the number last", async () => {
    const { s } = await store();
    s.addMessages([groupMessage("g1", "Priya")]);
    expect(s.search("hi g1", 5).messages[0].from).toBe("Priya");
    const { s: bare } = await store();
    bare.addMessages([groupMessage("g2")]);
    expect(bare.search("hi g2", 5).messages[0].from).toBe("+919833333333");
  });

  it("a person's chat row keeps the saved name as `name`, with `profileName` only when it differs", async () => {
    const { s } = await store();
    s.applyContacts([{ id: PRIYA, name: "Priya Sharma", notify: "Pri" }]);
    s.addMessages([{ key: { remoteJid: PRIYA, id: "p1", fromMe: false }, messageTimestamp: 1_700_000_000, message: { conversation: "hello" }, pushName: "Pri" }]);
    expect(s.listChats(5)[0]).toMatchObject({ name: "Priya Sharma", profileName: "Pri" });
    expect(s.search("priya", 5).chats[0]).toMatchObject({ name: "Priya Sharma", profileName: "Pri" });
    s.applyContacts([{ id: PRIYA, name: "Pri" }]);
    expect(s.listChats(5)[0].profileName).toBeUndefined();
  });

  it("a person is found by their profile name too, never over a chat with that name", async () => {
    const { s } = await store();
    s.applyContacts([{ id: PRIYA, name: "Priya Sharma", notify: "Pri" }]);
    s.addMessages([{ key: { remoteJid: PRIYA, id: "p1", fromMe: false }, messageTimestamp: 1_700_000_000, message: { conversation: "hello" } }]);
    expect(s.findChats("pri").map((c) => c.jid)).toEqual([PRIYA]);
    expect(s.findChats("Priya Sharma").map((c) => c.jid)).toEqual([PRIYA]);
    s.applyGroups([{ id: GROUP, subject: "Pri" }]);
    expect(s.findChats("Pri").map((c) => c.jid)).toEqual([GROUP]);
  });

  it("two people with the same profile name are ambiguous", async () => {
    const { s } = await store();
    s.applyContacts([{ id: PRIYA, name: "Priya Sharma", notify: "Pri" }, { id: "919844444444@s.whatsapp.net", name: "Priya Rao", notify: "Pri" }]);
    expect(s.findChats("Pri").length).toBe(2);
  });

  it("an old store.json without profile names loads, and its senders are named again when read", async () => {
    const { dir, Store } = await store();
    writeFileSync(join(dir, "store.json"), JSON.stringify({
      chats: { [GROUP]: { jid: GROUP, name: "Book Club", kind: "group", lastAt: 1, unread: 0, messages: [
        { id: "o1", at: 1, fromJid: PRIYA, from: "Pri", mine: false, text: "old one" },
        { id: "o2", at: 2, fromJid: "", from: "Someone", mine: false, text: "old two" },
      ] } },
      names: { [PRIYA]: "Priya Sharma" }, syncedAt: 1, groupsFetchedAt: 1,
    }));
    const s = new Store(dir);
    expect(s.search("old one", 5).messages[0].from).toBe("Priya Sharma");
    expect(s.search("old two", 5).messages[0].from).toBe("Someone");
    s.save();
    expect(JSON.parse(readFileSync(join(dir, "store.json"), "utf8")).profiles).toEqual({});
  });

  it("read-chat names a sender by the saved name and finds a person by their profile name", async () => {
    const w = track(linkedWorld());
    const out: any = await w.wa.readChat({ chat: "Mom" });
    expect(out.messages[0].from).toBe("Mom (~Mummy)");
    expect(out.profileName).toBe("Mummy");
    const byProfile: any = await w.wa.readChat({ chat: "mummy" });
    expect(byProfile).toMatchObject({ chat: "Mom", id: "919811111111@s.whatsapp.net" });
  });
});
