// The app's group lines (Task 13; Flock's chat say contract, SDK 0.8.0): one exact line in the app's own chat (its group, else
// its person's chat with its agent) with platform.chat.say: no model call, plain on WhatsApp. The tell-person intent ran in an
// agent's own session and only ever reached the owner as a notification, so it is the fallback now: when chat.say is missing
// (an older SDK) or answers not ok, the line goes that way, logged.
import { TELL_PERSON_INTENT } from "./search/shortlist";

/** platform.chat.say as the app is given it: `{ ok: true, delivered } | { ok: false, code, message }`; never throws. */
export type ChatSay = (text: string) => Promise<unknown>;
export type LineDeps = { say?: ChatSay; intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown> };

/** Says one line in the app's chat; "now" and "after_turn" are both delivered (never retried). */
export async function sayLine(deps: LineDeps, text: string): Promise<void> {
  if (deps.say) {
    let r: any;
    try { r = await deps.say(text); } catch (e) { r = { ok: false, code: "error", message: e instanceof Error ? e.message : String(e) }; }
    if (r && r.ok === true) return;
    console.warn(`[chat-say] chat.say did not take the line (${r?.code ?? "no answer"}${r?.message ? `: ${r.message}` : ""}); telling through the agent instead`);
  } else console.warn("[chat-say] this Flock gives the app no chat.say; telling through the agent instead");
  try {
    const r = (await deps.intent?.(TELL_PERSON_INTENT, { text })) as any;
    if (r && r.ok === false) console.error("[chat-say] telling through the agent failed:", r.reason ?? r);
  } catch (e) { console.error("[chat-say] telling through the agent failed:", e); }
}
