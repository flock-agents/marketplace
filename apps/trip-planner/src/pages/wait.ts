/** Which button asked the agent for something. */
export type WaitAction = "ideas" | "swap" | "find" | "stays" | "more" | "book";

/** The same ten minutes the server gives the agent to answer a find or a book (ANSWER_DEADLINE_MIN in server/route/routes.ts). */
export const ANSWER_DEADLINE_MIN = 10;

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
