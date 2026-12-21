// What the app worked out itself and the family may want to know (options found, a search done, a booking a mail changed):
// facts for the agent, never words to send (owner 2026-12-21). The agent is woken through a routine of its own, trip-news,
// whose reply goes to the trip's own chat, and decides whether, what and how to say it. News waits in `asks` (`news:<id>`)
// until a wake was taken: one that failed, or the routine off or paused, keeps it for the next news or the daily run.
import { asc, inArray, like } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { asks } from "./db/schema";
import { recordAsk } from "./asks";
import { localNow } from "./watch";

export type News = { kind: "options" | "search_done" | "booking" } & { /** A booking's last day, "YYYY-MM-DD". */ last_day?: string } & Record<string, unknown>;
/** Hands news to the agent, all of one call in one wake. Never throws. */
export type TellNews = (...news: News[]) => Promise<void>;
type Row = { id: string; asked_at: string; base: string };
type Wake = (routineId: string, message: string, data?: unknown) => Promise<{ ok: boolean; reason?: string; code?: string }>;

export const NEWS_ROUTINE = "trip-news";
/** The most a wake's data may hold: Flock counts the characters of its JSON, two spaces of indent. */
export const WAKE_DATA_MAX = 20_000;
const DAY_MS = 24 * 60 * 60_000;
const KEEP_FOUND_MS = 2 * DAY_MS;

export const NEWS_MESSAGE = `News on this trip that the app worked out itself is in \`news\`, each with when it happened (\`at\`, the trip's local time): options now on the trip (\`options\`: the first few for each part of the route), a search that finished (\`search_done\`), or a booking that a mail added, moved or cancelled (\`booking\`; \`no_longer_fits_the_route\`: its new times clash with the plan). It is for the people on the trip, who have not heard it. Some of it may be old: say only what still matters; get_route shows the trip as it is now. Your reply here is posted in the trip's chat. Whether to say anything, what and how is yours to decide, in your own words; names, dates, times and prices stay exactly as given. Nothing worth saying: reply exactly NOTHING_NEW.`;

const PREFIX = "news:";

export function newsDesk(kit: Kit, wake: Wake, now: () => Date = () => new Date()): { tell: TellNews; flush: () => Promise<void> } {
  const waiting = () => kit.db.select().from(asks).where(like(asks.key, `${PREFIX}%`)).orderBy(asc(asks.asked_at)).all() as Row[];
  const drop = (rows: { id: string }[]) => { kit.db.delete(asks).where(inArray(asks.id, rows.map((r) => r.id))).run(); };

  const local = (iso: string) => localNow(kit.settings.get<string>("timezone") ?? "Asia/Kolkata", new Date(iso)).replace("T", " ");
  const dataOf = (rows: Row[]) => ({ news: rows.map((x) => ({ at: local(x.asked_at), ...JSON.parse(x.base) })) });
  const sizeOf = (rows: Row[]) => JSON.stringify(dataOf(rows), null, 2).length;
  const isBooking = (x: Row) => (JSON.parse(x.base) as News).kind === "booking";
  /** Too old to matter: a booking whose last day has passed (cancelled or moved: the day after too, so one that changed on its
   *  day of travel still goes with the next morning's run), options or a search from more than two days ago (they are on the
   *  trip's pages). */
  const outdated = (x: Row): boolean => {
    const n = JSON.parse(x.base) as News;
    if (n.kind === "booking") {
      const since = new Date(now().getTime() - (n.what === "added" ? 0 : DAY_MS));
      return typeof n.last_day === "string" && n.last_day < local(since.toISOString()).slice(0, 10);
    }
    return Date.parse(x.asked_at) < now().getTime() - KEEP_FOUND_MS;
  };

  /** Drops what is too old or larger than any wake (logged by id and size, never its text), then hands over what fits in one
   *  wake, bookings first, then the oldest; the rest go with the next news or the daily run. */
  const handOver = async (): Promise<void> => {
    drop(waiting().filter(outdated));
    const tooLarge = waiting().filter((x) => sizeOf([x]) > WAKE_DATA_MAX);
    for (const x of tooLarge) console.warn(`[news] ${x.id} is larger than a wake holds, left out: ${sizeOf([x])} characters`);
    drop(tooLarge);
    const rows = waiting().sort((a, b) => Number(isBooking(b)) - Number(isBooking(a)))
      .reduce<Row[]>((taken, x) => (sizeOf([...taken, x]) <= WAKE_DATA_MAX ? [...taken, x] : taken), []);
    if (!rows.length) return;
    const r = await wake(NEWS_ROUTINE, NEWS_MESSAGE, dataOf(rows));
    if (r.ok) return drop(rows);
    console.warn(`[news] the agent was not woken (${r.reason ?? "no answer"}); the news waits`);
  };

  // One hand-over at a time, so news is never handed over twice.
  let last: Promise<void> = Promise.resolve();
  const flush = () => (last = last.then(handOver).catch((e: Error) => console.warn("[news] handing over failed:", e.message)));
  return {
    flush,
    tell: (...news) => { for (const n of news) recordAsk(kit, `${PREFIX}${crypto.randomUUID()}`, n, now()); return flush(); },
  };
}
