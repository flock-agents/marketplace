// The evening reminder's two once-only lines (owner, 9 Dec): the reminder time asked once, and the grocery connect offer
// once for a home that never connected an app. The planner's own words, appended to the reminder's last message (reminder.ts).
import type { GroceryApp } from "./db/constants";
import type { Connection } from "./core/grocery";
import type { Stored } from "./core/householdStore";

/** The reminder's time as it is said: 19:00 is "7 pm", 19:30 "7:30 pm". Anything unreadable is the usual "7 pm". */
export function sayTime(hhmm: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return "7 pm";
  const h = Number(m[1]), mins = m[2];
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}${mins === "00" ? "" : `:${mins}`} ${h < 12 ? "am" : "pm"}`;
}

export const timeAskLine = (hhmm: string | null | undefined): string =>
  `I send this every day at ${sayTime(hhmm)}. Want a different time? Just tell me the time.`;

export const CONNECT_LINE = "Want me to connect your grocery app? Then I can tell you every evening what is running low.";

/** The connect line is due when no app is connected and the one "connect once more" (setup.grocery.reofferedAt, shared with the
 *  first-plan re-offer) has not been used, and the home's first connect offer is not still to come: the setup is done, or the
 *  offer (connectLater) was already closed. `key` is this reminder's own, kept as reofferedAt when the line goes, so the same
 *  reminder built again still says it. */
export function connectLineDue(stored: Stored, shop: { connected: GroceryApp[]; connections: Connection[] }, key: string): boolean {
  const { setup } = stored;
  const used = setup.grocery?.reofferedAt ?? null;
  if (used !== null && used !== key) return false;
  if (shop.connected.length || shop.connections.length) return false;
  return !!setup.doneAt || [...setup.answered, ...setup.skipped].includes("connectLater");
}
