// The data upgrades that run after the kit has opened the tables (preKit.ts runs the steps before it). Each runs once, behind
// its version on house.data_version, in order, inside one commit with the version set. Silent: logged only, nothing is said
// to the family.
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { house, item_events, items, library, orders, planner_household } from "./db/schema";
import { PLANNER_MADE } from "./dishText";
import { todayStr } from "./dates";
import { kindNamed } from "./core/catalog";
import { dishKey as wordKey } from "./core/shapes";
import { getHouse, type Db, type Emit } from "./family";
import { recomputeItem } from "./items";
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
 *  (review I1). A row a planner read wrote is the planner's until the family keeps it (the rule since 5.7: dishBook.ts writes
 *  such a row `planner_made`; rating it makes it theirs). The marker is that no family write is on it: no rating, video or
 *  "not again", no how often or which days, no contents or numbers of theirs. Live run 6: the old marker was the plan step's
 *  new_to_family word (slot_dishes.new), given to one of three made-up soups only. Those rows become `planner_made`; any other
 *  row stays. */
function plannerMade(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  const fromFamily = (v: string | null) => { try { return (JSON.parse(v ?? "null") as { from?: string } | null)?.from === "family"; } catch { return false; } };
  const rows = tx.select().from(library).where(eq(library.origin, "family_added")).all()
    .filter((r) => r.rating === null && r.ratings === null && !r.video_url && !r.disliked && r.frequency === null && r.days === null && r.said === null
      && !fromFamily(r.contains_read) && !fromFamily(r.nutrition));
  for (const r of rows) { tx.update(library).set({ origin: PLANNER_MADE }).where(eq(library.id, r.id)).run(); changes.push(["library", r.id, "update", "app"]); }
  return { rows: rows.length };
}

/** Nutrition tracking is one switch for the family (owner, 16 Dec): a household where anyone was tracked has the switch on (on
 *  its household node, added when the tree has none), one where tracking was only ever turned off has it off; every person's own
 *  tracking field goes. Their targets, wishes and portions
 *  are kept as they are. */
function familyTracking(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let on = 0, rows = 0;
  for (const r of tx.select().from(planner_household).all()) {
    let tree: { kind?: string; nutrition?: { on?: boolean } }[];
    try { tree = JSON.parse(r.tree); } catch { continue; }
    if (!Array.isArray(tree) || !tree.some((n) => n?.kind === "person" && n.nutrition)) continue;
    const was = tree.some((n) => n?.kind === "person" && n.nutrition?.on === true);
    const people = tree.map((n) => { if (n?.kind !== "person" || !n.nutrition) return n; const { nutrition: _gone, ...rest } = n; return rest; });
    // Off is kept as off (review M2): a switch never set reads as "never tracked", and turning it on then re-checks every meal.
    const out = people.some((n) => n?.kind === "household")
      ? people.map((n) => (n?.kind === "household" ? { ...n, nutrition: { on: was } } : n))
      : [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [], nutrition: { on: was } }, ...people];
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, r.id)).run();
    changes.push(["planner_household", r.id, "update", "app"]);
    rows++;
    if (was) on++;
  }
  return { rows, on };
}

/** Old kind rows (before round 6: `{kind: "bread", meal: "Dinner", count: 3, by: "family"}`, no dish) named for the catalog kind they
 *  were said about, so a family's stated count keeps meaning what it meant: that many of every dish of that kind at that meal
 *  (servingsOf). The kind is the catalog's kind of that name, else of a word the family said ("I eat 3 rotis at dinner": Roti).
 *  A row already named, a model row, or one no catalog kind fits is left as it is (it counts for nothing). Safe to run twice. */
function oldKindRows(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let named = 0, rows = 0;
  type Row = { dish?: unknown; kind?: unknown; by?: unknown; said?: { quote?: unknown } };
  const nameOf = (r: Row): string | null => {
    if (typeof r.kind !== "string" || kindNamed(r.kind) === r.kind) return null;
    const quote = typeof r.said?.quote === "string" ? r.said.quote : "";
    for (const w of [r.kind.replace(/_/g, " "), ...quote.split(/\s+/)]) { const k = kindNamed(w) ?? kindNamed(wordKey(w)); if (k) return k; }
    return null;
  };
  for (const h of tx.select().from(planner_household).all()) {
    let tree: { portions?: Row[] }[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let here = 0;
    const out = tree.map((n) => {
      if (!Array.isArray(n?.portions)) return n;
      return { ...n, portions: n.portions.map((r) => {
        if (r?.dish || r?.by !== "family") return r;
        const k = nameOf(r);
        if (!k) return r;
        here++;
        return { ...r, kind: k };
      }) };
    });
    if (!here) continue;
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    rows++; named += here;
  }
  return { rows, named };
}

/** 5.7.1 was first "who first named each dish" (since removed) and then reused for the family switch (live run 5): a home that
 *  ran the first never had the second. Both steps check what they find, so a home that had them runs nothing new. */
function familyTrackingAgain(tx: Db, today: string, changes: Change[]): Record<string, number> {
  const a = familyTracking(tx, today, changes), b = oldKindRows(tx, today, changes);
  return { tracking: a.rows, on: a.on, kindRows: b.named };
}

/** "N years old" (or "yrs"), as the read wrote a person's age in their about line before it kept the number too. */
const YEARS_OLD = /\b(\d{1,3})[\s-]*(?:years?|yrs?)[\s-]*old\b/i;
/** A person's age only in their notes (live run 6: "4 years old" in about, so code never knew Anay was a child): the first plain
 *  "N years old" in their own about lines becomes their age. A person with an age kept, or none said that way, is left as is. */
function agesFromNotes(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let people = 0;
  for (const h of tx.select().from(planner_household).all()) {
    let tree: { kind?: string; about?: unknown; age?: unknown }[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let here = 0;
    const out = tree.map((n) => {
      if (n?.kind !== "person" || typeof n.age === "number" || !Array.isArray(n.about)) return n;
      const m = n.about.map((a) => YEARS_OLD.exec(String(a))).find((x) => x);
      if (!m) return n;
      here++;
      return { ...n, age: Number(m[1]) };
    });
    if (!here) continue;
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    people += here;
  }
  return { people };
}

/** Every upgrade, oldest first. Add a new one at the end; never change one that has shipped. */
export const UPGRADES: readonly Upgrade[] = [{ version: "5.6", name: "the simple cart", run: simpleCart },
  { version: "5.7", name: "dishes the planner made up", run: plannerMade },
  { version: "5.7.1", name: "nutrition tracking for the family", run: familyTracking },
  { version: "5.7.2", name: "nutrition tracking for the family, again, and old kind portions", run: familyTrackingAgain },
  { version: "5.7.3", name: "ages from the notes", run: agesFromNotes },
  { version: "5.7.4", name: "dishes the planner made up, again", run: plannerMade }];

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
