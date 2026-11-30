// What Flock's Butler reads each setup turn (agentInterface.setup.status): { done, focus }. `focus` is this turn's
// instruction in plain text: the known items to ask back, then the questions still open, all in one short message. Done
// only when every needed item is confirmed or skipped. The save that makes it done starts the app's own find for the whole
// trip (route/find.ts): there is no turn for Butler to fill the route.
import type { Kit } from "@flock/app-kit";
import { type Key, KEYS, NOTHING_IS_AN_ANSWER, QUESTIONS, filled, heardOf, needed, readItems, readView } from "./items";

export type SetupStatus = { done: boolean; focus: string; /** The keys this focus asks (ask-backs and questions still open). */ asked?: Key[] };

const HEADER = "Trip Planner setup.";
export const ASK_IN_ONE = "Ask all of these in one short message";
const AFTER_REPLY = "Their yes confirms what you asked back: setup_confirm { keys }. A correction, and every answer of theirs, is saved with set_brief (or set_route) without known. Something they want to leave: setup_skip { key } (never where, when or who). Never confirm or skip an item yourself: only from their own reply.";

export function setupStatus(kit: Pick<Kit, "db">): SetupStatus {
  const v = readView(kit), items = readItems(kit);
  const back: string[] = [], open: string[] = [], asked: Key[] = [];
  for (const key of KEYS) {
    if (!needed(key, v)) continue;
    const state = items[key]?.state;
    if (state === "skipped") continue;
    const heard = heardOf(key, v);
    const q = QUESTIONS.find((x) => x.key === key)!.question;
    const answered = filled(key, v) || (state === "confirmed" && NOTHING_IS_AN_ANSWER.includes(key));
    if (!answered) { asked.push(key); open.push(`Still to ask: ${q}${heard ? ` (saved so far: ${heard}; ask only the part not saved)` : ""}`); continue; }
    if (state === "confirmed") continue;
    // Known, or saved before this setup kept states: asked back, never closed on its own.
    asked.push(key);
    back.push(`Ask back (known): ${key}: ${heard}${key === "when" && v.pending ? " (the route still runs on its old dates: after their yes, send set_route with these dates and nights that fit them)" : ""}`);
  }
  if (back.length || open.length) return { done: false, focus: [HEADER, ...back, ...open, ASK_IN_ONE, AFTER_REPLY].join("\n"), asked };
  return { done: true, focus: [HEADER, "Everything the trip needs is confirmed. Nothing to ask."].join("\n") };
}
