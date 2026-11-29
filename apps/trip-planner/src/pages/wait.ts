/** Which button asked the agent for something. */
export type WaitAction = "ideas" | "swap" | "find" | "stays" | "more" | "book";

import { ANSWER_DEADLINE_MIN } from "../../server/route/deadline";
/** The same deadline the server gives the agent to answer a find or a book: one constant, shared. */
export { ANSWER_DEADLINE_MIN };

const WORDS: Record<WaitAction, string> = {
  ideas: "Finding ideas…", swap: "Swapping…", find: "Finding options…", stays: "Finding stays…", more: "Finding more…", book: "Booking…",
};
/** What a button reads while the agent works on what it asked. */
export const waitingWord = (action: WaitAction): string => WORDS[action];

/** True from the ask until the answer lands or the deadline passes (then the button is a button again). */
export function isWaiting(sentAt: string | null, answeredAt: string | null, now: Date): boolean {
  if (!sentAt || answeredAt) return false;
  return now.getTime() < Date.parse(sentAt) + ANSWER_DEADLINE_MIN * 60_000;
}

/** The keys the server records asks under (server/days/routes.ts, server/route/routes.ts), and when the page's button for one has been asked. */
export const askKey = {
  swap: (activityId: string) => `swap:${activityId}`,
  ideas: (stopId: string, w: { day: string; start: string; end: string }) => `ideas:${stopId}:${w.day}:${w.start}:${w.end}`,
  more: (rowId: string) => `more:${rowId}`,
  /** A Find more answered (or timed out) with nothing new: the page says "No more found." until the options change. */
  nomore: (rowId: string) => `nomore:${rowId}`,
};
/** Waiting from what the server sent: the ask for `key` is pending (the server drops it once answered or past the deadline; this checks the deadline too, for a page left open). */
export const waitingFor = (asks: Record<string, string> | undefined, key: string, now: Date): boolean => isWaiting(asks?.[key] ?? null, null, now);
