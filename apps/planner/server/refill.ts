// Refill reminders (owner, 17 Dec): what is due by its buying cycle goes on tomorrow's cart (and shows as Due on the Pantry, and is
// ordered by "Order without asking") only once the family said yes to them. The question is the planner's own: "This is what your
// home buys regularly: ... Do you want me to remind you when things might be running out?", once per home. When a read of a shop's
// past orders ends with something to show, the question is only kept as due: it goes with the next morning message (reminder.ts),
// never on its own in the middle of a chat. A read with nothing to show, or one that failed or stopped, makes nothing due. Their
// answer is set_refill_reminders. When a read ends, the house's main app also becomes the app it orders from most. The plan's own
// needs (source meal), its cart and ordering on demand never wait on any of this.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { item_events } from "./db/schema";
import { appOf, type GroceryApp } from "./db/constants";
import { refuse, shoppingApps, writeRoutes, type Db } from "./family";
import { boughtList } from "./items";
import { andList } from "./messages";
import { householdStore, type HouseholdStore, type Stored } from "./core/householdStore";

/** Are refill reminders on: only after their yes (setup.grocery.refill; a home that connected a shop before 5.6.1 is set on by
 *  its upgrade, upgrades.ts). */
export const refillOn = (stored: Stored): boolean => stored.setup.grocery?.refill === true;
export const refillOnIn = (db: Db): boolean => refillOn(householdStore(db, () => {}).load());

/** The planner's question, word for word, from what the house buys regularly (items.ts boughtList). */
export const refillAsk = (items: readonly string[]): string =>
  `This is what your home buys regularly: ${andList([...items])}. Do you want me to remind you when things might be running out?`;

/** The question when it is due on the morning message `key` (reminder.ts), else null: a read made it due and it has not gone, or
 *  it went with this same message, built again. Never once they answered. */
export function refillQuestion(db: Db, stored: Stored, key: string): string | null {
  const g = stored.setup.grocery;
  if (!g || g.refill !== undefined) return null;
  const due = g.refillAskedAt ? g.refillAskedIn === key : g.refillAskDue === true;
  const items = due ? boughtList(db) : [];
  return items.length ? refillAsk(items) : null;
}
/** The question went with the morning message `key`: asked once, whatever is read later. */
export const refillAsked = (stored: Stored, key: string, at: string): Stored =>
  ({ ...stored, setup: { ...stored.setup, grocery: { ...stored.setup.grocery, refillAskDue: false, refillAskedAt: at, refillAskedIn: key } } });

/** What set_refill_reminders answers, said word for word. */
export const REFILL_ON_SAID = "Okay, I'll remind you when things might be running out.";
export const REFILL_OFF_SAID = "Okay, no refill reminders. Just ask whenever you want to order.";

/** The app the house's past orders came from most (distinct orders per app, a connected app only); null when none, or a tie. */
export function mostOrderedApp(db: Db): GroceryApp | null {
  const connected = shoppingApps(db).connected;
  const orders = new Map<string, Set<string>>();
  for (const e of db.select().from(item_events).where(eq(item_events.kind, "purchase")).all()) {
    const app = appOf(e.app);
    if (e.void || !app || !connected.includes(app)) continue;
    orders.set(app, (orders.get(app) ?? new Set()).add(e.order_ref ?? e.order_id ?? e.date));
  }
  const ranked = [...orders].map(([app, o]) => ({ app, n: o.size })).sort((a, b) => b.n - a.n);
  return ranked[0] && ranked[0].n !== ranked[1]?.n ? ranked[0].app as GroceryApp : null;
}

export type AfterReadDeps = { db: Db; households: HouseholdStore;
  /** The kit's settings.learn: the main app as learned, never over one the owner pinned. */ learn: (key: string, value: unknown) => void;
  log?: (line: string) => void };

/** When a shop's read ends (shopReads.ts readDone): done, the main app becomes the one ordered from most, and the refill question
 *  is due once per home when there is something to show; stopped, nothing. */
export function afterRead(d: AfterReadDeps) {
  return (r: { state: "done" | "stopped" }): void => {
    if (r.state !== "done") return;
    const top = mostOrderedApp(d.db);
    if (top && top !== shoppingApps(d.db).main) { try { d.learn("grocery_app", top); } catch (e) { d.log?.(`main app not learned: ${e instanceof Error ? e.message : String(e)}`); } }
    const stored = d.households.load();
    const g = stored.setup.grocery ?? {};
    if (g.refillAskDue || g.refillAskedAt || g.refill !== undefined || !boughtList(d.db).length) return;
    d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...g, refillAskDue: true } } }, "app");
  };
}

/** set_refill_reminders { on }: their answer to the refill question, or whenever they ask to have them on or off. */
export function mountRefillRoutes(hono: Hono<any>, households: HouseholdStore) {
  writeRoutes(hono)("/api/refill-reminders", async (b, by) => {
    if (typeof b.on !== "boolean") refuse("on must be true (a yes to refill reminders) or false (a no)");
    const cur = households.load();
    households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery, refill: b.on as boolean,
      refillAskedAt: cur.setup.grocery?.refillAskedAt ?? new Date().toISOString() } } }, by);
    return { body: { ok: true, on: b.on, said: b.on ? REFILL_ON_SAID : REFILL_OFF_SAID } };
  });
}

