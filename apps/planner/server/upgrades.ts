// The data upgrades that run after the kit has opened the tables (preKit.ts runs the steps before it). Each runs once, behind
// its version on house.data_version, in order, inside one commit with the version set. Silent: logged only, nothing is said
// to the family.
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { house, item_events, items, library, orders, planner_household, slot_dishes } from "./db/schema";
import { dishKey, PLANNER_MADE } from "./dishText";
import { todayStr } from "./dates";
import { getHouse, type Db, type Emit } from "./family";
import { recomputeItem } from "./items";
import { familyWorded } from "./core/loop";
import { ASSISTANT } from "./core/householdStore";
import type { Household } from "./core/types";
import { dropOldLines, emitAll, type Change } from "./cart";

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

/** Dish book rows the planner made up before 5.7 were kept as the family's (`family_added`), so they never counted as new again
 *  (review I1). The marker: the dish was saved new when planned (slot_dishes.new, the plan step's own word), and the family has
 *  not kept it since (no rating, no contents or numbers of theirs). Those rows become `planner_made`; any other row stays. */
function plannerMade(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  const fresh = new Set(tx.select({ dish: slot_dishes.dish }).from(slot_dishes).where(eq(slot_dishes.new, 1)).all().map((r) => dishKey(r.dish)));
  const fromFamily = (v: string | null) => { try { return (JSON.parse(v ?? "null") as { from?: string } | null)?.from === "family"; } catch { return false; } };
  const rows = tx.select().from(library).where(eq(library.origin, "family_added")).all()
    .filter((r) => fresh.has(r.key) && r.rating === null && !fromFamily(r.contains_read) && !fromFamily(r.nutrition));
  for (const r of rows) { tx.update(library).set({ origin: PLANNER_MADE }).where(eq(library.id, r.id)).run(); changes.push(["library", r.id, "update", "app"]); }
  return { rows: rows.length };
}

/** The family's own words as the planner keeps them (round 4): their tree, routine and the lines they said in the chat kept with
 *  the household (never the Butler's), for familyWorded. Null when no household is kept or it does not read. */
function householdWords(tx: Db): ((dish: string) => boolean) | null {
  const row = tx.select().from(planner_household).get();
  if (!row) return null;
  try {
    const h = { tree: JSON.parse(row.tree), routine: JSON.parse(row.routine) } as Household;
    const chat = ((JSON.parse(row.setup) as { chat?: { who?: string; text?: string }[] }).chat ?? []).filter((l) => l.who !== ASSISTANT).map((l) => String(l.text ?? ""));
    return familyWorded(h, chat, []);
  } catch { return null; }
}

/** Dish book rows before round 4 (5.7.1, live 15 Dec): a model's numbers or contents read of a dish with no row made one as the
 *  planner's (`planner_made`), also for a dish the family had named themselves ("Dhokla", "Poha"). Such a row whose dish is in the
 *  family's own words as kept (their tree, routine and recent chat lines) becomes `family_added`.
 *  Not done (ruling, round 4): the older `family_added` rows a read made before 5.7 (the "Soy chunk … soup" variants) stay as
 *  they are. Nothing on a row tells them from a dish the family named at setup (both are written by "app" with no quote or
 *  provenance), the plans that held them are rewritten (so "never planned" is not known), and only the last chat lines are kept
 *  (so "never said" is not known either). */
function dishOrigins(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  const worded = householdWords(tx);
  if (!worded) return { theirs: 0 };
  const theirs = tx.select().from(library).where(eq(library.origin, PLANNER_MADE)).all().filter((r) => worded(r.name));
  for (const r of theirs) { tx.update(library).set({ origin: "family_added" }).where(eq(library.id, r.id)).run(); changes.push(["library", r.id, "update", "app"]); }
  return { theirs: theirs.length };
}

/** Every upgrade, oldest first. Add a new one at the end; never change one that has shipped. */
export const UPGRADES: readonly Upgrade[] = [{ version: "5.6", name: "the simple cart", run: simpleCart },
  { version: "5.7", name: "dishes the planner made up", run: plannerMade },
  { version: "5.7.1", name: "who first named each dish", run: dishOrigins }];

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
    if (!olderThan(getHouse(db).data_version ?? null, u.version)) continue;
    const changes: Change[] = [];
    const did = db.transaction((txRaw) => {
      const tx = txRaw as unknown as Db;
      const r = u.run(tx, todayStr(now), changes);
      const h = getHouse(tx);
      tx.update(house).set({ data_version: u.version }).where(eq(house.id, h.id)).run();
      changes.push(["house", h.id, "update", "app"]);
      return r;
    });
    emitAll(emit, changes);
    const line = `data ${u.version} (${u.name}): ${JSON.stringify(did)}`;
    out.push(line);
    log(line);
  }
  return out;
}
