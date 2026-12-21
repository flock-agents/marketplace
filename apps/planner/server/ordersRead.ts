// The shops' past orders beside the reminder: how recent a read counts as read, whether one is running, and who listens for an
// import. The planner reads the shops itself (shopReads.ts).
import { eq } from "drizzle-orm";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { shop_reads } from "./db/schema";

/** Is the planner reading a shop's past orders right now (shopReads.ts)? While one is, the reminder leaves out its
 *  bought-a-while-ago asks: the newest orders may not be in yet (live 11 Dec: "banana, 44 days ago" for one bought 17 days back). */
export function readRunning(db: BunSQLiteDatabase<any>): boolean {
  return !!db.select({ id: shop_reads.id }).from(shop_reads).where(eq(shop_reads.state, "reading")).get();
}

/** An import this recent counts as read for the reminder. */
export const ORDERS_FRESH_MS = 12 * 60 * 60_000;

/** An import_order_history that went through: who, which shop and account, and the orders' refs (shopReads.ts waits on a
 *  browser batch job's import by these). */
export type ImportNote = { by: string; app: string; account?: string; refs: string[] };
const importListeners = new Set<(n: ImportNote) => void>();
export function onImport(fn: (n: ImportNote) => void): () => void { importListeners.add(fn); return () => { importListeners.delete(fn); }; }
export function noteImport(n: ImportNote): void { for (const fn of [...importListeners]) { try { fn(n); } catch { /* a listener never breaks an import */ } } }
