// What the update operation keeps between calls (house.update_state), read by the status too: the chat ids already read, the
// chat lines kept for the setup reader, updates held for a question (a must, or temporary or for good), the last good gaps
// (asked from when a read fails), musts said only in words, and the plan feedback rounds.
import { eq } from "drizzle-orm";
import { house } from "./db/schema";
import type { Db } from "./family";
import type { SaidSource } from "./db/constants";

export type ChatLine = { id: string; who: string; text: string };
export type Held = { id: string; lines: string[]; ask: string; why: "must" | "unclear"; by?: string | null; source?: string };
export type Gap = { id: string; ask: string; why: string; topic?: "people" | "meals" | "cooking" | "other" };
/** A line from a read that failed, kept to be read first next time. */
export type UnreadLine = { key: string; q: boolean; who: string | null; text: string; source: SaidSource; confirmed: boolean };
export type UpdateState = { read?: string[]; chat?: ChatLine[]; held?: Held[]; gaps?: Gap[]; musts_open?: string[]; feedback_rounds?: number; unread?: UnreadLine[];
  /** A setup question answered with nothing to save, by id: the family's words for it ("the cook handles everything"). */ answered_words?: Record<string, string> };

/** The chat lines kept for the reader: the newest this many. */
export const CHAT_KEPT = 300;

export function updateState(h: { update_state: string | null }): UpdateState {
  try { const v = JSON.parse(h.update_state ?? "null"); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
}
export function saveUpdateState(db: Db, id: string, s: UpdateState, by: string): void {
  const kept: UpdateState = { ...s, chat: (s.chat ?? []).slice(-CHAT_KEPT), read: (s.read ?? []).slice(-5 * CHAT_KEPT) };
  db.update(house).set({ update_state: JSON.stringify(kept), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, id)).run();
}
/** The state changed as it is now, read and written in one step: a pass that ran beside another (a feedback and an update
 *  sent at once) changes only what it read, never undoing the other's (live run 27 Nov: a visit held for its question was
 *  lost that way). */
export function patchUpdateState(db: Db, id: string, patch: (now: UpdateState) => UpdateState, by: string): void {
  const row = db.select({ update_state: house.update_state }).from(house).where(eq(house.id, id)).get();
  saveUpdateState(db, id, patch(updateState(row ?? { update_state: null })), by);
}
