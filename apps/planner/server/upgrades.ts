// The data upgrades that run after the kit has opened the tables (preKit.ts runs the steps before it). Each runs once, behind
// its version on house.data_version, in order, inside one commit with the version set. Silent: logged only, nothing is said
// to the family (the two daily messages' upgrade only marks the line the next morning message says once).
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { house, item_events, items, orders, shop_reads } from "./db/schema";
import { todayStr } from "./dates";
import { findHouse, getHouse, houseView, type Db, type Emit } from "./family";
import { householdStore } from "./core/householdStore";
import { recomputeItem } from "./items";
import { dropOldLines, emitAll, type Change } from "./cart";
import { inPrepWindow, MORNING_TIME, PREP_TIME } from "./reminderAsks";

type Upgrade = { version: string; name: string; run: (tx: Db, today: string, changes: Change[]) => Record<string, number> };

/** The simple cart (5.6, docs/2026-12-14-simple-cart-spec.md section 4). */
function simpleCart(tx: Db, today: string, changes: Change[]): Record<string, number> {
  const before = changes.length;
  // 1. Old cart lines go: on an open cart, every line with no day or a day before today, and every line at qty 0.
  dropOldLines(tx, today, "app", { changes });
  const lines = changes.slice(before).filter((c) => c[0] === "order_lines").length;
  // 2. Purchases of an app order that was never paid go: only a paid order is bought now. A later history read records the
  //    real ones as paid.
  const unpaid = tx.select({ id: orders.id }).from(orders).where(ne(orders.status, "paid")).all().map((o) => o.id);
  const gone = unpaid.length ? tx.select({ id: item_events.id }).from(item_events)
    .where(and(eq(item_events.kind, "purchase"), isNotNull(item_events.order_id), inArray(item_events.order_id, unpaid))).all().map((e) => e.id) : [];
  if (gone.length) tx.delete(item_events).where(inArray(item_events.id, gone)).run();
  for (const id of gone) changes.push(["item_events", id, "delete", "app"]);
  // 3. The ask state is cleared: the unanswered counts and last ask keys, and the snooze of every item that was asked about
  //    (an answer or an unanswered ask set it).
  const asked = new Set(tx.select({ item_id: item_events.item_id }).from(item_events).where(inArray(item_events.kind, ["answer", "unanswered"])).all().map((e) => e.item_id));
  tx.update(items).set({ asks_unanswered: 0, last_ask_key: null }).run();
  if (asked.size) tx.update(items).set({ snoozed_until: null }).where(inArray(items.id, [...asked])).run();
  // 4. Every item is worked out again under the new rules (three paid purchases, the removals).
  const all = tx.select({ id: items.id }).from(items).all();
  for (const it of all) { recomputeItem(tx, it.id, today); changes.push(["items", it.id, "update", "app"]); }
  // 5. No unpaid order is spoken of any more.
  const notices = tx.select({ id: orders.id }).from(orders).where(eq(orders.unpaid_notice, "pending")).all().map((o) => o.id);
  if (notices.length) tx.update(orders).set({ unpaid_notice: "sent" }).where(inArray(orders.id, notices)).run();
  for (const id of notices) changes.push(["orders", id, "update", "app"]);
  return { lines, purchases: gone.length, snoozes: asked.size, items: all.length, notices: notices.length };
}

/** Refill reminders are off until the family says yes (5.6.1, refill.ts): a home that had connected a shop before keeps them on,
 *  as if it had said yes, and is never asked, so nobody loses a reminder silently. */
function refillKept(tx: Db): Record<string, number> {
  // A new home (no household row yet) has nothing to keep, and no row is made for it here.
  const h = findHouse(tx);
  if (!h) return { kept: 0 };
  const connected = houseView(h).connected_apps.length > 0 || !!tx.select({ id: shop_reads.id }).from(shop_reads).limit(1).get();
  const store = householdStore(tx, () => {});
  const cur = store.load();
  if (!connected || cur.setup.grocery?.refill !== undefined) return { kept: 0 };
  store.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery, refill: true, refillAskedAt: cur.setup.grocery?.refillAskedAt ?? new Date().toISOString() } } }, "app");
  return { kept: 1 };
}

/** The two daily messages (5.6.1-beta.7, owner 18 Dec): the 19:00 reminder becomes the morning message (tomorrow's meals and
 *  cart) and the 15:00 one stops; the evening has only the prep. Flock does the routines' part on the update: the 15:00 row goes
 *  (no longer declared), the evening-reminder row (the morning message's id now) moves from 19:00 to 9:00 unless the family had
 *  set its own time, which it keeps, and a new evening-prep row is made at 19:00 (app-routine-reconcile.ts). Here the house's
 *  times follow the same rule, read from the time the old reminder last ran at (evening_time): the morning message keeps a
 *  time of their own, else 9:00; the prep is at 19:00, unless their own time is inside 17:00 to 22:00, when it goes at that
 *  same time too (one message), asked of Flock on the prep routine's first run (prep_time_wanted, routines/reminders.ts
 *  movePrep). A home that had the old messages says the change once on its first morning message (moved_note), only when that
 *  message is really in the morning (before noon); a new home never does. */
function twoDailyMessages(tx: Db): Record<string, number> {
  // A new home has no old times to carry: its messages go at the usual times with no row made here.
  const h = findHouse(tx);
  if (!h) return { own: 0, together: 0, note: 0 };
  const old = h.evening_time ?? null;
  const own = !!old && old !== PREP_TIME;
  const morning = own ? old! : MORNING_TIME;
  const together = own && inPrepWindow(old!);
  const had = old != null || h.afternoon_time != null;
  const note = had && morning < "12:00";
  tx.update(house).set({ morning_time: morning, prep_time: together ? old : PREP_TIME, prep_time_wanted: together ? old : null,
    moved_note: note ? "due" : null }).where(eq(house.id, h.id)).run();
  return { own: own ? 1 : 0, together: together ? 1 : 0, note: note ? 1 : 0 };
}

/** Every upgrade, oldest first. Add a new one at the end; never change one that has shipped. */
export const UPGRADES: readonly Upgrade[] = [{ version: "5.6", name: "the simple cart", run: simpleCart },
  { version: "5.6.1", name: "refill reminders kept for connected homes", run: refillKept },
  // 5.6.1-beta.7; olderThan compares by numbers, so "5.6.1.1" comes after "5.6.1" and before any 5.6.2.
  { version: "5.6.1.1", name: "the two daily messages", run: twoDailyMessages }];

/** Is version a older than b ("4.6" < "5.6" < "5.10"). Null is older than any. */
export function olderThan(a: string | null, b: string): boolean {
  if (!a) return true;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** Run every upgrade this home has not had, in order, each in its own commit with its version set. Returns the lines logged. */
export function runUpgrades(db: Db, emit: Emit, now: Date = new Date(), log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): string[] {
  const out: string[] = [];
  for (const u of UPGRADES) {
    const had = findHouse(db);
    if (had && !olderThan(had.data_version ?? null, u.version)) continue;
    const changes: Change[] = [];
    const did = db.transaction((txRaw) => {
      const tx = txRaw as unknown as Db;
      const r = u.run(tx, todayStr(now), changes);
      // A home with no household row and nothing this upgrade changed is a new one: no row is made for it here (the row is
      // made at the newest version when first needed).
      if (!had && !changes.length) return null;
      const h = getHouse(tx);
      tx.update(house).set({ data_version: u.version }).where(eq(house.id, h.id)).run();
      changes.push(["house", h.id, "update", "app"]);
      return r;
    });
    if (!did) continue;
    emitAll(emit, changes);
    const line = `data ${u.version} (${u.name}): ${JSON.stringify(did)}`;
    out.push(line);
    log(line);
  }
  return out;
}
