// The morning message's once-only lines (owner, 9 Dec; moved to the morning 18 Dec): the message's time asked once, the grocery
// connect offer once for a home that never connected an app, and, for a home from before the two daily messages, the line
// that says they changed. The planner's own words, put on the morning message (reminder.ts).
import type { GroceryApp } from "./db/constants";
import type { Connection } from "./core/grocery";
import type { Stored } from "./core/householdStore";
import { groceryToCome } from "./core/setup";

/** A message's time as it is said: 19:00 is "7 pm", 19:30 "7:30 pm", 09:00 "9 am". Anything unreadable is `usual`, the
 *  morning message's own time unless another is given. */
export function sayTime(hhmm: string | null | undefined, usual = "9 am"): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return usual;
  const h = Number(m[1]), mins = m[2];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mins === "00" ? "" : `:${mins}`} ${h < 12 ? "am" : "pm"}`;
}

export const timeAskLine = (hhmm: string | null | undefined): string =>
  `I send this every day at ${sayTime(hhmm)}. Want a different time? Just tell me the time.`;

export const CONNECT_LINE = "Want me to connect your grocery app? Then I can tell you every morning what is running low.";

/** The two daily messages' usual times, and the hours the prep message may move within (owner, 18 Dec: 17:00 to 22:00, both
 *  included). */
export const MORNING_TIME = "09:00", PREP_TIME = "19:00", PREP_EARLIEST = "17:00", PREP_LATEST = "22:00";
export const inPrepWindow = (hhmm: string): boolean => hhmm >= PREP_EARLIEST && hhmm <= PREP_LATEST;
/** A prep time outside the evening, said back as it is refused. */
export const PREP_WINDOW_SAID = "I can send the prep reminder only in the evening, between 5 pm and 10 pm. Tell me a time in that range.";

/** The one line, once, on the first morning message of a home from before the two daily messages (upgrades.ts
 *  twoDailyMessages); never for a new home. */
export const MOVED_LINE = "From today I send tomorrow's meals in the morning, and only the prep reminder in the evening.";

/** The connect line is due when no app is connected, it has not been said (setup.grocery.reofferedAt), the planner's own grocery
 *  question after the first plan never went (askedAt: asked once, nothing more about groceries until they write; owner, 17
 *  Dec), and the home's first connect offer is not still to come: the setup is done and its grocery question can no longer
 *  come (setup.ts groceryToCome: the 9 am message may still carry it, or the reply to their OK), or the offer (connectLater)
 *  was closed. `key` is this reminder's own, kept as reofferedAt when the line goes, so the same reminder built again still
 *  says it. `today`: the message's run day. */
export function connectLineDue(stored: Stored, shop: { connected: GroceryApp[]; connections: Connection[] }, key: string, today: string): boolean {
  const { setup } = stored;
  const used = setup.grocery?.reofferedAt ?? null;
  if (used !== null && used !== key) return false;
  if (shop.connected.length || shop.connections.length || setup.grocery?.askedAt) return false;
  return (!!setup.doneAt && !groceryToCome(setup, today)) || [...setup.answered, ...setup.skipped].includes("connectLater");
}
