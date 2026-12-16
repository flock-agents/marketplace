import { isNull, sql } from "drizzle-orm";
import type { BeforeWrite, Kit } from "@flock/app-kit";
import { transactions } from "./db/schema";
import { DIRECTIONS, type Direction } from "./db/constants";

/**
 * Spent or received: people never type a minus sign. A transaction's amount is stored signed (spent is negative, the
 * totals and budgets read it so), and its `direction` says which way the money went. Every write through the kit's
 * `/api/_data/transactions` routes passes here (the kit's `beforeWrite`) and gets an amount whose sign matches its direction:
 * - a direction in the write wins: the amount (the write's, else the row's) takes its sign;
 * - else a negative amount in the write is money spent (agents and imports write signed amounts, as before);
 * - else the row template's direction ("Money spent", "Money received"), else the row's own, else the stored sign;
 * - a positive amount with nothing else to go by is money received.
 */
/** A transaction write's body, as the kit's routes take it. */
export type Write = Record<string, unknown>;
const isDirection = (v: unknown): v is Direction => typeof v === "string" && (DIRECTIONS as readonly string[]).includes(v);
const signedFor = (d: Direction, amount: number) => (d === "Spent" ? -Math.abs(amount) : Math.abs(amount));
const directionOfAmount = (amount: number): Direction | null => (amount < 0 ? "Spent" : amount > 0 ? "Received" : null);

/** The write as stored: `known` is the template's or the row's direction, `stored` the row's amount (an edit). */
export function signWrite(write: Write, known: Direction | null, stored: number | null): Write {
  const amount = typeof write.amount === "number" ? write.amount : null;
  const direction = isDirection(write.direction) ? write.direction
    : amount !== null && amount < 0 ? "Spent"
    : known ?? (amount !== null ? directionOfAmount(amount) : stored !== null ? directionOfAmount(stored) : null);
  if (!direction) return write;
  const base = amount ?? stored;
  return { ...write, direction, ...(base !== null ? { amount: signedFor(direction, base) } : {}) };
}

/** The kit's `beforeWrite` for this app: a transaction write gets the sign its direction says before the kit stores it. On a
 *  create the row template's direction is what is known; on an edit the stored row's, and only a write that names the
 *  amount or the direction changes either. */
export const signTransactions: BeforeWrite = (table, write, ctx) => {
  if (table !== "transactions") return write;
  if (ctx.op === "insert") return signWrite(write, isDirection(ctx.template?.direction) ? ctx.template!.direction as Direction : null, null);
  if (!("amount" in write) && !("direction" in write)) return write;
  const stored = ctx.stored;
  return signWrite(write, isDirection(stored?.direction) ? stored!.direction as Direction : null, typeof stored?.amount === "number" ? stored.amount : null);
};

/** Rows written before `direction` existed (or around these routes) get it from their sign, once, at start. Amounts are
 *  never changed; a zero amount stays without one. */
export function fillDirections(k: Kit) {
  k.db.update(transactions)
    .set({ direction: sql`CASE WHEN ${transactions.amount} < 0 THEN 'Spent' ELSE 'Received' END` })
    .where(sql`${isNull(transactions.direction)} AND ${transactions.amount} != 0`).run();
}
