// "Read new mail automatically" on the app's own page (routes/reading.ts): GET / PUT /api/reading. Expectations from the
// owner's ask (24 Dec: "via their own chat or the /apps page email desk settings page") and Flock's route
// (/api/apps/:appId/email-reading: the copy's own person only, 403 for anyone else, on clears the pause):
//   - only the person the proxy vouched for reaches it: an agent, a shared viewer, nobody, or a request without the proxy's
//     viewer signature (X-Flock-Viewer-Ts / -Sig) is refused before Flock is asked;
//   - it passes the signature on to Flock unchanged, and Flock's answer is the page's: on / off, 403 (a forged signature
//     Flock refuses) passed on as 403;
//   - an unpaired copy or a Flock without the route says so (503), never pretends the switch moved.
import { describe, test, expect } from "bun:test";
import { join } from "path";
import { readingRoutes, type ReadingCall } from "../routes/reading";
import type { Result } from "@flock/app-sdk";

const SIGNED = { "x-flock-viewer-ts": "1766570000000", "x-flock-viewer-sig": "proxy-sig-ravi" };
const PERSON = { "x-flock-user": "ravi", "x-flock-role": "member", ...SIGNED };
const RAVI_SIG = { viewer: "ravi", ts: 1766570000000, sig: "proxy-sig-ravi" };

/** A Flock holding one person's flag, answering as its route does: only the proxy's real signature for the copy's person. */
function fakeFlock(owner = "ravi") {
  const calls: Array<{ method: string; viewerSig: unknown; on?: boolean }> = [];
  let on = true;
  const call: ReadingCall = async (method, viewerSig, next) => {
    calls.push({ method, viewerSig, ...(next === undefined ? {} : { on: next }) });
    if (viewerSig.viewer !== owner || viewerSig.sig !== `proxy-sig-${owner}`) return { ok: false, status: 403, reason: "platform 403" };
    if (method === "PUT") on = next!;
    return { ok: true, data: { on } };
  };
  return { calls, call };
}

const ask = async (call: ReadingCall, method: "GET" | "PUT", headers: Record<string, string>, body?: unknown) => {
  const r = await readingRoutes(call).request("/api/reading", {
    method, headers: { ...headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: r.status, body: await r.json() as any };
};

describe("the page's reading switch", () => {
  test("the person reads it, switches it off and back on, through Flock for themselves", async () => {
    const flock = fakeFlock();
    expect(await ask(flock.call, "GET", PERSON)).toEqual({ status: 200, body: { on: true } });
    expect(await ask(flock.call, "PUT", PERSON, { on: false })).toEqual({ status: 200, body: { on: false } });
    expect(await ask(flock.call, "GET", PERSON)).toEqual({ status: 200, body: { on: false } });
    expect(await ask(flock.call, "PUT", PERSON, { on: true })).toEqual({ status: 200, body: { on: true } });
    expect(flock.calls).toEqual([
      { method: "GET", viewerSig: RAVI_SIG }, { method: "PUT", viewerSig: RAVI_SIG, on: false },
      { method: "GET", viewerSig: RAVI_SIG }, { method: "PUT", viewerSig: RAVI_SIG, on: true },
    ]);
  });

  test("an agent, a shared viewer or nobody is refused, and Flock is not asked", async () => {
    const flock = fakeFlock();
    for (const headers of [
      { ...PERSON, "x-flock-agent": "pa-ravi" }, { "x-flock-user": "meena", "x-flock-role": "app_viewer" }, {} as Record<string, string>,
    ]) {
      expect((await ask(flock.call, "GET", headers)).status).toBe(403);
      expect((await ask(flock.call, "PUT", headers, { on: false })).status).toBe(403);
    }
    expect(flock.calls).toEqual([]);
  });

  test("a request straight to the app's port with the person's headers but no signature is refused, and Flock is not asked", async () => {
    const flock = fakeFlock();
    for (const headers of <Record<string, string>[]>[
      { "x-flock-user": "ravi", "x-flock-role": "member" },
      { "x-flock-user": "ravi", "x-flock-role": "member", "x-flock-viewer-sig": "x" },
      { "x-flock-user": "ravi", "x-flock-role": "member", "x-flock-viewer-ts": "1766570000000" },
    ]) {
      expect((await ask(flock.call, "GET", headers)).status).toBe(403);
      expect((await ask(flock.call, "PUT", headers, { on: true })).status).toBe(403);
    }
    expect(flock.calls).toEqual([]);
  });

  test("a forged signature Flock refuses is refused here too", async () => {
    const flock = fakeFlock();
    const forged = { ...PERSON, "x-flock-viewer-sig": "forged" };
    expect((await ask(flock.call, "PUT", forged, { on: true })).status).toBe(403);
    expect(flock.calls).toEqual([{ method: "PUT", viewerSig: { ...RAVI_SIG, sig: "forged" }, on: true }]);
  });

  test("another member Flock refuses is refused here too", async () => {
    const flock = fakeFlock("ravi");
    const meena = { "x-flock-user": "meena", "x-flock-role": "member", "x-flock-viewer-ts": "1766570000000", "x-flock-viewer-sig": "proxy-sig-meena" };
    expect((await ask(flock.call, "PUT", meena, { on: false })).status).toBe(403);
    expect(await ask(flock.call, "GET", PERSON)).toEqual({ status: 200, body: { on: true } });
  });

  test("an unpaired copy or an older Flock says it can't change it here", async () => {
    for (const r of [{ ok: false, skipped: true, reason: "not_configured" }, { ok: false, status: 404, reason: "platform 404" }] as Result<{ on?: unknown }>[]) {
      const res = await ask(async () => r, "PUT", PERSON, { on: false });
      expect(res.status).toBe(503);
      expect(res.body.error).toContain("stop reading my email");
    }
  });

  test("on must be true or false", async () => {
    const flock = fakeFlock();
    expect((await ask(flock.call, "PUT", PERSON, { on: "off" })).status).toBe(400);
    expect(flock.calls).toEqual([]);
  });
});

test("the page shows the switch in the owner's words, beside \"Only you can see this page.\"", async () => {
  const page = await Bun.file(join(import.meta.dir, "..", "..", "src", "pages", "EmailDeskPage.tsx")).text();
  expect(page).toContain('readingTitle: "Read new mail automatically"');
  expect(page).toContain('readingBody: "Reminders, updates and reply drafts from new mail. When off, I only read mail when you ask."');
  expect(page).toContain('subtitle: "Only you can see this page."');
  expect(page).toContain("<AutomaticReading />");
});
