import type { Hono, Context } from "hono";
import { eq, isNull, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { transactions } from "./db/schema";
import { DIRECTIONS, type Direction } from "./db/constants";

/**
 * Spent or received: people never type a minus sign. A transaction's amount is stored signed (spent is negative, the
 * totals and budgets read it so), and its `direction` says which way the money went. Every write through the kit's
 * `/api/_data/transactions` routes passes here first and gets an amount whose sign matches its direction:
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

async function bodyOf(c: Context): Promise<Record<string, unknown> | null> {
  try { const v = await c.req.raw.clone().json(); return v && typeof v === "object" && !Array.isArray(v) ? v : null; } catch { return null; }
}
function replaceBody(c: Context, body: Record<string, unknown>) {
  const raw = c.req.raw;
  c.req.raw = new Request(raw.url, { method: raw.method, headers: raw.headers, body: JSON.stringify(body) });
}

/** Mounted before the kit, so its routes read the signed write. `kit()` is the mounted kit (null until it is). */
export function mountDirection(hono: Hono, kit: () => Kit | null) {
  hono.post("/api/_data/transactions", async (c, next) => {
    const k = kit(); const body = await bodyOf(c);
    if (!k || !body) return next();
    const tpl = typeof body._template === "string" ? k.ctx.blocks?.fromTemplate("transactions", body._template, null)?.values.direction : undefined;
    replaceBody(c, signWrite(body, isDirection(tpl) ? tpl : null, null));
    return next();
  });
  hono.patch("/api/_data/transactions/:id", async (c, next) => {
    const k = kit(); const body = await bodyOf(c);
    if (!k || !body || (!("amount" in body) && !("direction" in body))) return next();
    const row = k.db.select({ amount: transactions.amount, direction: transactions.direction }).from(transactions).where(eq(transactions.id, c.req.param("id"))).get();
    if (!row) return next();
    replaceBody(c, signWrite(body, isDirection(row.direction) ? row.direction : null, row.amount));
    return next();
  });
}

/** Rows written before `direction` existed (or around these routes) get it from their sign, once, at start. Amounts are
 *  never changed; a zero amount stays without one. */
export function fillDirections(k: Kit) {
  k.db.update(transactions)
    .set({ direction: sql`CASE WHEN ${transactions.amount} < 0 THEN 'Spent' ELSE 'Received' END` })
    .where(sql`${isNull(transactions.direction)} AND ${transactions.amount} != 0`).run();
}
