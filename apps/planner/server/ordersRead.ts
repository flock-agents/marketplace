// Order history before the reminder (live 9 Dec: the 19:00 run went straight to get_reminder and no order was ever read).
// Each import_order_history is noted here, per agent and app; the first get_reminder of a run, when a connected app that
// can be read has no import by that agent in ORDERS_FRESH_MS, answers `read_orders_first` instead of the reminder. A second
// call for the same run builds it anyway, so a connector that cannot read orders never holds the reminder back. Kept in
// memory: after a restart the next reminder asks once more, which only costs one call.
import { KNOWN_APPS, type GroceryApp } from "./db/constants";

/** Apps whose past orders a connector can read (Amazon has no order history the agent reads: products.ts). */
export const READABLE: readonly GroceryApp[] = KNOWN_APPS.filter((a) => a !== "amazon");
/** An import this recent counts as read for the reminder. */
export const ORDERS_FRESH_MS = 12 * 60 * 60_000;

const lastRead = new Map<string, number>();
const asked = new Set<string>();

/** import_order_history was given `app`'s orders by `by` (one account of it is enough). */
export function noteOrdersRead(by: string, app: string, at: number): void { lastRead.set(`${by}|${app}`, at); }

/** The connected apps `by` should read before this run's reminder, once per run (`run`: which, date and caller); [] after. */
export function ordersToReadFirst(by: string, run: string, connected: readonly string[], now: number): string[] {
  if (asked.has(run)) return [];
  const unread = connected.filter((a) => (READABLE as readonly string[]).includes(a) && now - (lastRead.get(`${by}|${a}`) ?? -Infinity) > ORDERS_FRESH_MS);
  if (unread.length) asked.add(run);
  return unread;
}

export function _resetOrdersReadForTesting(): void { lastRead.clear(); asked.clear(); }
