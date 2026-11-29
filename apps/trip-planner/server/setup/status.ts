// What Flock's Butler reads each setup turn (agentInterface.setup.status): { done, focus }. `focus` is this turn's
// instruction in plain text: the known items to ask back, then the questions still open, all in one short message. Done
// only when every needed item is confirmed or skipped. The save that makes it done starts the app's own find for the whole
// trip (route/find.ts): there is no turn for Butler to fill the route.
import { eq, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { asks } from "../db/schema";
import { KEYS, NOTHING_IS_AN_ANSWER, QUESTIONS, filled, heardOf, needed, readItems, readView } from "./items";

export type SetupStatus = { done: boolean; focus: string };

const HEADER = "Trip Planner setup.";
export const ASK_IN_ONE = "Ask all of these in one short message";
/** The focus while what was asked waits for a reply (6b sims s4): nothing to ask again. */
export const WAITING = "Already asked in this chat, and nobody has replied since";
const AFTER_REPLY = "Their yes confirms what you asked back: setup_confirm { keys }. A correction, and every answer of theirs, is saved with set_brief (or set_route) without known. Something they want to leave: setup_skip { key }. Never confirm a known item yourself.";

export function setupStatus(kit: Pick<Kit, "db">): SetupStatus {
  return statusOf(kit).status;
}

/** The status, and the keys it asks (back and open) in order. */
function statusOf(kit: Pick<Kit, "db">): { status: SetupStatus; keys: string[] } {
  const v = readView(kit), items = readItems(kit);
  const back: string[] = [], open: string[] = [], keys: string[] = [];
  for (const key of KEYS) {
    if (!needed(key, v)) continue;
    const state = items[key]?.state;
    if (state === "skipped") continue;
    const heard = heardOf(key, v);
    const q = QUESTIONS.find((x) => x.key === key)!.question;
    const answered = filled(key, v) || (state === "confirmed" && NOTHING_IS_AN_ANSWER.includes(key));
    if (!answered) { open.push(`Still to ask: ${q}${heard ? ` (saved so far: ${heard}; ask only the part not saved)` : ""}`); keys.push(key); continue; }
    if (state === "confirmed") continue;
    // Known, or saved before this setup kept states: asked back, never closed on its own.
    back.push(`Ask back (known): ${key}: ${heard}`);
    keys.push(key);
  }
  if (back.length || open.length) return { status: { done: false, focus: [HEADER, ...back, ...open, ASK_IN_ONE, AFTER_REPLY].join("\n") }, keys };
  return { status: { done: true, focus: [HEADER, "Everything the trip needs is confirmed. Nothing to ask."].join("\n") }, keys: [] };
}

/** The asks row that holds what the setup last handed Butler to ask, and the setup's saved state then. */
const ASKED = "setup-asked";
/** What a family reply changes: every save of the setup (its items, the brief, a booking) writes one of these. */
function savedState(kit: Pick<Kit, "db">): string {
  const all = (t: string, cols: string) => kit.db.all(sql.raw(`SELECT ${cols} FROM ${t} ORDER BY id`));
  return JSON.stringify([all("setup_items", "key, state, heard, updated_at"), all("brief", "*"), all("bookings", "id, status, updated_at")]);
}

/**
 * The status as Butler is handed it each setup turn (6b sims s4). What it asks is remembered with the setup's saved state and
 * the turn it was for (Flock's x-flock-turn-id, ctx.turnId, the same for its read feeding a turn and Butler's calls in it):
 * another turn that finds the same asks and nothing saved since (no family member has replied: every reply Butler takes is a
 * save) is told they wait, with nothing to ask again. Any save opens them again; other asks are a new ask.
 */
export function serveStatus(kit: Pick<Kit, "db">, turnId?: string): SetupStatus {
  const { status, keys } = statusOf(kit);
  if (status.done) { kit.db.delete(asks).where(eq(asks.key, ASKED)).run(); return status; }
  // No turn id (an older Flock, a card press): the questions, always; nothing is remembered, so nothing is withheld.
  if (!turnId) return status;
  const state = JSON.stringify({ focus: status.focus, saved: savedState(kit) });
  const last = kit.db.select().from(asks).where(eq(asks.key, ASKED)).get() as { base: string } | undefined;
  const was = last ? (() => { try { return JSON.parse(last.base) as { state: string; turn: string }; } catch { return null; } })() : null;
  // The same turn (Flock's read for it, Butler's own call in it): the same asks. A later turn with nothing saved since: they
  // wait. Anything saved since, or other asks: a new ask for this turn.
  if (was && was.state === state && was.turn === turnId) return status;
  if (was && was.state === state) {
    return { done: false, focus: [HEADER, `${WAITING}: ${keys.join(", ")}. Do not ask them again now. When someone's reply answers them, save it (setup_confirm for a yes, set_brief or set_route for an answer, setup_skip to leave one), then call status.`].join("\n") };
  }
  kit.db.delete(asks).where(eq(asks.key, ASKED)).run();
  kit.db.insert(asks).values({ key: ASKED, asked_at: new Date().toISOString(), base: JSON.stringify({ state, turn: turnId }), updated_by: "app" } as any).run();
  return status;
}
