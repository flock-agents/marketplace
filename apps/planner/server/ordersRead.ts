// Order history before the reminder (live 9 Dec: the 19:00 run went straight to get_reminder and no order was ever read).
// Each import_order_history is noted here, per agent and app; the first get_reminder of a run, when a connected app that
// can be read has no import by that agent in ORDERS_FRESH_MS, answers `read_orders_first` instead of the reminder. A second
// call for the same run builds it anyway, so a connector that cannot read orders never holds the reminder back. Kept in
// memory: after a restart the next reminder asks once more, which only costs one call.
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { isKnownApp, KNOWN_APPS, type GroceryApp } from "./db/constants";
import { shop_reads } from "./db/schema";

/** Is the planner reading a shop's past orders right now (shopReads.ts)? While one is, the reminder leaves out its
 *  bought-a-while-ago asks: the newest orders may not be in yet (live 11 Dec: "banana, 44 days ago" for one bought 17 days back). */
export function readRunning(db: BunSQLiteDatabase<any>): boolean {
  return !!db.select({ id: shop_reads.id }).from(shop_reads).where(eq(shop_reads.state, "reading")).get();
}

/** Apps whose past orders a connector can read (Amazon has no order history the agent reads: products.ts). */
export const READABLE: readonly GroceryApp[] = KNOWN_APPS.filter((a) => a !== "amazon");
/** Can this app's order history be read? Any app the planner does not know is (the Grocery shop skill reads it); Amazon is not. */
export const isReadable = (app: string): boolean => (isKnownApp(app) ? (READABLE as readonly string[]).includes(app) : true);
/** An import this recent counts as read for the reminder. */
export const ORDERS_FRESH_MS = 12 * 60 * 60_000;

const lastRead = new Map<string, number>();
const asked = new Set<string>();

/** import_order_history was given `app`'s orders by `by` (one account of it is enough). */
export function noteOrdersRead(by: string, app: string, at: number): void { lastRead.set(`${by}|${app}`, at); }

/** The connected apps `by` should read before this run's reminder, once per run (`run`: which, date and caller); [] after. */
export function ordersToReadFirst(by: string, run: string, connected: readonly string[], now: number): string[] {
  if (asked.has(run)) return [];
  const unread = connected.filter((a) => isReadable(a) && now - (lastRead.get(`${by}|${a}`) ?? -Infinity) > ORDERS_FRESH_MS);
  if (unread.length) asked.add(run);
  return unread;
}

/** An import_order_history that went through: who, which shop and account, and the orders' refs (shopReads.ts waits on a
 *  browser batch job's import by these). */
export type ImportNote = { by: string; app: string; account?: string; refs: string[] };
const importListeners = new Set<(n: ImportNote) => void>();
export function onImport(fn: (n: ImportNote) => void): () => void { importListeners.add(fn); return () => { importListeners.delete(fn); }; }
export function noteImport(n: ImportNote): void { for (const fn of [...importListeners]) { try { fn(n); } catch { /* a listener never breaks an import */ } } }

export function _resetOrdersReadForTesting(): void { lastRead.clear(); asked.clear(); }
