// What Flock's Butler reads each setup turn (agentInterface.setup.status): { done, focus, act_now? }. `focus` is this turn's
// instruction in plain text: the known items to ask back, then the questions still open, all in one short message. Done
// only when every needed item is confirmed or skipped. Then, with something still to book and nothing looked for yet, the
// setup stays open one more turn with act_now, to fill the route (Flock never acts on act_now once done).
import { sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { KEYS, NOTHING_IS_AN_ANSWER, QUESTIONS, filled, heardOf, needed, readItems, readView, type TripView } from "./items";
import { holdsBooking, nothingToBook } from "../route/held";

export type SetupStatus = { done: boolean; focus: string; act_now?: true };

const HEADER = "Trip Planner setup.";
export const ASK_IN_ONE = "Ask all of these in one short message";
const AFTER_REPLY = "Their yes confirms what you asked back: setup_confirm { keys }. A correction, and every answer of theirs, is saved with set_brief (or set_route) without known. Something they want to leave: setup_skip { key }. Never confirm a known item yourself.";
export const FILL_NOW = "Everything the trip needs is confirmed. Fill the route now: for each row in row_dates, search it with Flock's search tool and send the options with add_candidates";

/** Something on the trip is still to book (a leg or a stay, or no route yet). */
const toBook = (v: TripView) => {
  const legs = v.rows.filter((r) => r.type === "leg"), stays = v.rows.filter((r) => r.type === "stop");
  return !legs.length || !stays.length || [...legs, ...stays].some((r) => !nothingToBook(r));
};
/** Options were looked for already: a search ran, an option came in, or a row's find answered or is under way. */
const lookedFor = (kit: Pick<Kit, "db">, v: TripView) => {
  const n = (t: string) => ((kit.db.all(sql.raw(`SELECT count(*) AS n FROM ${t}`)) as { n: number }[])[0]?.n ?? 0);
  return n("search_runs") > 0 || n("candidates") > 0 || v.rows.some((r) => r.none_found != null || (r.status !== "todo" && !holdsBooking(r)));
};

export function setupStatus(kit: Pick<Kit, "db">): SetupStatus {
  const v = readView(kit), items = readItems(kit);
  const back: string[] = [], open: string[] = [];
  for (const key of KEYS) {
    if (!needed(key, v)) continue;
    const state = items[key]?.state;
    if (state === "skipped") continue;
    const heard = heardOf(key, v);
    const q = QUESTIONS.find((x) => x.key === key)!.question;
    const answered = filled(key, v) || (state === "confirmed" && NOTHING_IS_AN_ANSWER.includes(key));
    if (!answered) { open.push(`Still to ask: ${q}${heard ? ` (saved so far: ${heard}; ask only the part not saved)` : ""}`); continue; }
    if (state === "confirmed") continue;
    // Known, or saved before this setup kept states: asked back, never closed on its own.
    back.push(`Ask back (known): ${key}: ${heard}`);
  }
  if (back.length || open.length) return { done: false, focus: [HEADER, ...back, ...open, ASK_IN_ONE, AFTER_REPLY].join("\n") };
  if (toBook(v) && !lookedFor(kit, v)) return { done: false, focus: [HEADER, FILL_NOW].join("\n"), act_now: true };
  return { done: true, focus: [HEADER, "Everything the trip needs is confirmed. Nothing to ask."].join("\n") };
}
