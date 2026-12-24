// The person's voice editor (Task 2.9, ruling R6): `GET /api/voice` reads the person's voice for each of their mailboxes,
// `PUT /api/voice` edits, forgets or restores one row (written as 'owner-edit', which no re-learn overwrites), or learns a
// mailbox again; `GET /api/voice/events` tells the open page when a mailbox's voice state changes. The page that uses them is the app's own page (src/pages/EmailDeskPage.tsx, served by Flock from dist/).
// Ported from Flock's Voice tab (wiki/voice-page.ts, routes/wiki.ts) and its re-crawl route (email-desk/routes/voice-crawl.ts).
//
// WHO REACHES IT. The voice is the person's own word on how they write and is trusted text in every draft, so these routes
// take the copy's own PERSON only: a request the proxy marks as an agent's (X-Flock-Agent), as nobody's (no X-Flock-User), or
// as a viewer the copy was shared with (X-Flock-Role "app_viewer", or no role at all) is refused. The proxy strips any
// incoming x-flock-* header, but the app listens on loopback, so anything on the machine can reach its port with those
// headers: each request must also carry the proxy's viewer signature, which Flock checks names the copy's person
// (routes/viewer.ts ownPerson). Without it, or for anyone else, 403.
// Agents read the voice through reply_context, never here.
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { PlatformContext } from "@flock/app-sdk";
import { EDITABLE_DIMENSIONS, editVoiceRow, forgetVoiceRow, restoreVoiceRow, voiceAccounts, voicePageFor, type VoicePageAccount } from "../voice/store";
import { beginVoiceCrawl, voiceLearningUntil, voiceStateFor, type VoiceState } from "../voice/crawl";
import { onVoiceChange } from "../voice/changes";
import { ownPerson } from "./viewer";

/** The stream's keep-alive, as the kit's data stream sends it: an idle stream is not dropped (and the page not reloaded). */
export const PING_MS = 8_000;

/** The table name the page's change events carry (the kit's change event shape, which the page's connectEvents reads). */
export const VOICE_CHANGES = "voice";

export interface VoiceAccountView extends VoicePageAccount {
  accountId: string;
  email: string | null;
  state: VoiceState;
  /** While learning: when it is due to be done (ISO). */
  learningUntil?: string;
}

const NOT_YOURS = "Only you can see or change your voice here.";

/** The roles Flock's proxy gives a signed-in person of this Flock (apps.ts sanitizeRequestHeaders: X-Flock-Role). The gate
 *  (app-gate.ts) lets such a person into an app paired with someone's assistant only when it is their own. "app_viewer" is
 *  someone the copy was SHARED with: they are let in by the share, never the copy's person. */
const PERSON_ROLES: ReadonlySet<string> = new Set(["owner", "admin", "member"]);

/** The person, as Flock's proxy vouched for them; null for an agent, a shared viewer, or nobody. */
export function person(c: Context): string | null {
  if (c.req.header("x-flock-agent")) return null;
  const role = (c.req.header("x-flock-role") ?? "").trim();
  if (!PERSON_ROLES.has(role)) return null;
  const user = c.req.header("x-flock-user");
  return user && user.trim() ? user.trim() : null;
}

/** The person's Gmail mailboxes (connectors.accounts), plus any mailbox the store holds a voice for. */
async function mailboxes(platform: PlatformContext): Promise<Array<{ accountId: string; email: string | null }>> {
  const out = new Map<string, string | null>();
  try {
    const r = await platform.connectors.accounts?.("gmail");
    if (r?.ok) for (const a of r.data?.accounts ?? []) out.set(a.accountId, a.email ?? null);
  } catch { /* the stored ones still show */ }
  for (const id of voiceAccounts()) if (!out.has(id)) out.set(id, null);
  return [...out.entries()].map(([accountId, email]) => ({ accountId, email }));
}

export function voiceView(accountId: string, email: string | null): VoiceAccountView {
  const state = voiceStateFor(accountId);
  const until = voiceLearningUntil(accountId);
  return {
    accountId, email, state,
    ...(until !== null ? { learningUntil: new Date(until).toISOString() } : {}),
    ...voicePageFor(accountId),
  };
}

/** `holdBusy`: holds the app busy until the returned release (a relearn's crawl runs on after the response). */
export function voiceRoutes(platform: PlatformContext, holdBusy: () => () => void = () => () => {}): Hono {
  const app = new Hono();

  app.get("/api/voice", async (c) => {
    const own = await ownPerson(c, NOT_YOURS);
    if ("refusal" in own) return own.refusal;
    const accounts = (await mailboxes(platform)).map((m) => voiceView(m.accountId, m.email));
    return c.json({ accounts });
  });

  // The page's push: `ready` once open, then a `change` each time a mailbox's voice state changes (a crawl began or ended).
  // A ping every PING_MS keeps it open for as long as the page holds it (a keep-alive inside the request, not a check).
  app.get("/api/voice/events", async (c) => {
    const own = await ownPerson(c, NOT_YOURS);
    if ("refusal" in own) return own.refusal;
    return streamSSE(c, async (stream) => {
      const closed = new Promise<void>((resolve) => { stream.onAbort(resolve); if (stream.aborted) resolve(); });
      const stop = onVoiceChange((accountId) => {
        const change = { table: VOICE_CHANGES, op: "update", id: accountId, by: "app", at: new Date().toISOString() };
        void stream.writeSSE({ event: "change", data: JSON.stringify(change) }).catch(() => undefined);
      });
      let open = true;
      void closed.then(() => { open = false; });
      try {
        await stream.writeSSE({ event: "ready", data: "{}" });
        while (open) {
          await Promise.race([closed, stream.sleep(PING_MS)]);
          if (open) await stream.writeSSE({ event: "ping", data: "" });
        }
      } finally {
        stop();
      }
    });
  });

  app.put("/api/voice", async (c) => {
    const own = await ownPerson(c, NOT_YOURS);
    if ("refusal" in own) return own.refusal;
    let body: Record<string, unknown> = {};
    try { body = await c.req.json(); } catch { /* answered below */ }
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const action = typeof body.action === "string" ? body.action : "edit";
    const known = await mailboxes(platform);
    const mailbox = known.find((m) => m.accountId === accountId);
    if (!mailbox) return c.json({ error: "That mailbox is not one of yours." }, 400);

    if (action === "relearn") {
      // The crawl runs on after the answer: the app stays busy (never frozen by a sleeping Flock) until it ends.
      const release = holdBusy();
      const begun = await beginVoiceCrawl(platform, accountId, { force: true, interactive: true });
      if (begun.started) void begun.done.finally(release);
      else release();
      if (!begun.started) {
        const why = begun.reason === "running" ? "Your voice is already being learned for this mailbox."
          : begun.reason === "busy" ? "Your mailbox is busy right now. Try again in a few minutes."
          : "Your voice could not be learned right now. Try again later.";
        return c.json({ error: why, reason: begun.reason }, 409);
      }
      return c.json({ ok: true, account: voiceView(accountId, mailbox.email) });
    }

    const dimension = typeof body.dimension === "string" ? body.dimension : "";
    if (!EDITABLE_DIMENSIONS.has(dimension)) return c.json({ error: "That part of your voice can't be changed here." }, 400);
    const part = body.part === "phrases" || body.part === "abbreviations" ? body.part : undefined;
    if (action === "edit") {
      const value = typeof body.value === "string" ? body.value.trim() : "";
      if (!value) return c.json({ error: "Write something, or use Forget." }, 400);
      if (value.length > 1000) return c.json({ error: "That is too long. Keep it under 1000 characters." }, 400);
      editVoiceRow(accountId, dimension, value, part);
    } else if (action === "forget") {
      forgetVoiceRow(accountId, dimension);
    } else if (action === "restore") {
      restoreVoiceRow(accountId, dimension);
    } else {
      return c.json({ error: "Unknown change." }, 400);
    }
    return c.json({ ok: true, account: voiceView(accountId, mailbox.email) });
  });

  return app;
}
