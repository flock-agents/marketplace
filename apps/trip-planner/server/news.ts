// What the app worked out itself and the family may want to know (options found, a search done, a booking a mail changed):
// facts for the agent, never words to send (owner 2026-12-21). The agent is woken through the trip-watch routine, whose reply
// goes to the trip's own chat, and decides whether, what and how to say it. News waits in `asks` (`news:<id>`) until a wake
// was taken; the daily trip-watch run hands over any a failed wake left.
import { asc, inArray, like } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { ROUTINE_OFF_CODE } from "@flock/app-sdk";
import { asks } from "./db/schema";
import { recordAsk } from "./asks";
import { WATCH_ROUTINE } from "./watch";

export type News = { kind: "options" | "search_done" | "booking" } & Record<string, unknown>;
/** Hands news to the agent, all of one call in one wake. Never throws. */
export type TellNews = (...news: News[]) => Promise<void>;
type Wake = (routineId: string, message: string, data?: unknown) => Promise<{ ok: boolean; reason?: string; code?: string }>;

export const NEWS_MESSAGE = `News on this trip that the app worked out itself is in \`news\`, each with when it happened (\`at\`): options now on the trip (\`options\`: the first few for each part of the route), a search that finished (\`search_done\`), or a booking that a mail added, moved or cancelled (\`booking\`). It is for the people on the trip, who have not heard it. Your reply here is posted in the trip's chat. Whether to say anything, what and how is yours to decide, in your own words; names, dates, times and prices stay exactly as given. Nothing worth saying: reply exactly NOTHING_NEW.`;

const PREFIX = "news:";

export function newsDesk(kit: Kit, wake: Wake, now: () => Date = () => new Date()): { tell: TellNews; flush: () => Promise<void> } {
  const waiting = () => kit.db.select().from(asks).where(like(asks.key, `${PREFIX}%`)).orderBy(asc(asks.asked_at)).all() as { id: string; asked_at: string; base: string }[];
  const drop = (rows: { id: string }[]) => { kit.db.delete(asks).where(inArray(asks.id, rows.map((r) => r.id))).run(); };

  const handOver = async (): Promise<void> => {
    const rows = waiting();
    if (!rows.length) return;
    const r = await wake(WATCH_ROUTINE, NEWS_MESSAGE, { news: rows.map((x) => ({ at: x.asked_at, ...JSON.parse(x.base) })) });
    // A routine the owner turned off: they want none of it, so nothing is kept for later.
    if (r.ok || r.code === ROUTINE_OFF_CODE) return drop(rows);
    console.warn(`[news] the agent was not woken (${r.reason ?? "no answer"}); ${rows.length} piece(s) wait for the next run`);
  };

  // One hand-over at a time, so news is never handed over twice.
  let last: Promise<void> = Promise.resolve();
  const flush = () => (last = last.then(handOver).catch((e: Error) => console.warn("[news] handing over failed:", e.message)));
  return {
    flush,
    tell: (...news) => { for (const n of news) recordAsk(kit, `${PREFIX}${crypto.randomUUID()}`, n, now()); return flush(); },
  };
}
