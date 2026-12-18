// The data upgrades that run after the kit has opened the tables (preKit.ts runs the steps before it). Each runs once, behind
// its version on house.data_version, in order, inside one commit with the version set. Silent: logged only, nothing is said
// to the family.
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { house, item_events, items, library, orders, planner_household } from "./db/schema";
import { PLANNER_MADE } from "./dishText";
import { todayStr } from "./dates";
import { catalogNumbers, kindNamed } from "./core/catalog";
import { ML, type Measure } from "./core/nutrition";
import { roundPortion } from "./core/stages";
import { dishKey as wordKey } from "./core/shapes";
import { getHouse, type Db, type Emit } from "./family";
import { recomputeItem } from "./items";
import { dropOldLines, emitAll, type Change } from "./cart";
import type { Ask } from "./core/ask";
import { toReadWho, whoIsWho } from "./core/whoIsWho";
import { restaged } from "./core/stages";
import type { TreeNode } from "./core/types";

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

/** The measures by the type of food (5.7.7, owner 18 Dec): the old 150 ml "bowl" is gone. Each dish kept in a bowl takes the
 *  catalog's measure for it when that is a katori or a big bowl, else a katori; a catalog drink kept in a cup takes its glass. A
 *  dish book row's numbers (and grams) per unit scale by millilitres. Each person's portion row in a bowl (or with no unit, for a
 *  dish whose numbers were in a bowl) is said in the dish's new measure: a katori 1:1, a big bowl at half the count on the ¼ grid, a
 *  tie down (stages.ts roundPortion); a row with no unit for a dish moved from a cup to a glass keeps its cups, as "cup" (the same
 *  amount). Rows are never dropped, the family's included. Safe to run twice: nothing is in a bowl after it. */
function measuresByFood(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  const VESSELS: readonly Measure[] = ["katori", "big bowl"];
  /** The measure the catalog gives a dish once its old unit is gone. */
  const fromBowl = (dish: string): Measure => { const c = catalogNumbers(dish)?.unit; return c && VESSELS.includes(c) ? c : "katori"; };
  const toGlass = (dish: string): boolean => catalogNumbers(dish)?.unit === "glass";
  const OLD: Record<string, number> = { bowl: 150, cup: 200 };
  /** Each dish's unit before and after, by its book key, for the rows with no unit. */
  const moved = new Map<string, { from: string; to: Measure }>();
  let numbers = 0;
  for (const r of tx.select().from(library).all()) {
    let v: { unit?: string; per?: Record<string, number>; ingredients?: { grams?: number }[] } | null;
    try { v = JSON.parse(r.nutrition ?? "null"); } catch { continue; }
    if (!v || typeof v !== "object" || !v.per) continue;
    const to: Measure | null = v.unit === "bowl" ? fromBowl(r.name) : v.unit === "cup" && toGlass(r.name) ? "glass" : null;
    if (!to) continue;
    const f = ML[to]! / OLD[v.unit!]!;
    const out = { ...v, unit: to, per: Object.fromEntries(Object.entries(v.per).map(([k, x]) => [k, typeof x === "number" ? x * f : x])),
      ...(Array.isArray(v.ingredients) ? { ingredients: v.ingredients.map((g) => (typeof g?.grams === "number" ? { ...g, grams: g.grams * f } : g)) } : {}) };
    tx.update(library).set({ nutrition: JSON.stringify(out) }).where(eq(library.id, r.id)).run();
    changes.push(["library", r.id, "update", "app"]);
    moved.set(wordKey(r.name), { from: v.unit!, to });
    numbers++;
  }
  /** A dish's unit before this step, for a row with no unit: its book's, else the catalog's as it was. */
  const before = (dish: string): string | null => {
    const m = moved.get(wordKey(dish));
    if (m) return m.from;
    const c = catalogNumbers(dish)?.unit;
    return !c ? null : c === "glass" ? "cup" : VESSELS.includes(c) && dish.trim().toLowerCase() !== "chocos" ? "bowl" : c;
  };
  let rows = 0, homes = 0;
  type Row = { dish?: unknown; count?: unknown; unit?: unknown };
  for (const h of tx.select().from(planner_household).all()) {
    let tree: { portions?: Row[] }[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let here = 0;
    const out = tree.map((n) => {
      if (!Array.isArray(n?.portions)) return n;
      return { ...n, portions: n.portions.map((r) => {
        if (!r || typeof r.count !== "number") return r;
        const dish = typeof r.dish === "string" ? r.dish : "";
        const was = typeof r.unit === "string" ? r.unit : dish ? before(dish) : null;
        if (was === "cup" && r.unit === undefined && dish && (moved.get(wordKey(dish))?.to === "glass" || toGlass(dish))) { here++; return { ...r, unit: "cup" }; }
        if (was !== "bowl") return r;
        const to = moved.get(wordKey(dish))?.to ?? (dish ? fromBowl(dish) : "katori");
        here++;
        return { ...r, unit: to, count: to === "katori" ? r.count : roundPortion(r.count * (OLD.bowl! / ML[to]!), to) };
      }) };
    });
    if (!here) continue;
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    rows += here; homes++;
  }
  return { numbers, rows, homes };
}

/** Every upgrade, oldest first. Add a new one at the end; never change one that has shipped. */
export const UPGRADES: readonly Upgrade[] = [{ version: "5.6", name: "the simple cart", run: simpleCart },
  { version: "5.7", name: "dishes the planner made up", run: plannerMade },
  { version: "5.7.1", name: "nutrition tracking for the family", run: familyTracking },
  { version: "5.7.2", name: "nutrition tracking for the family, again, and old kind portions", run: familyTrackingAgain },
  { version: "5.7.3", name: "ages from the notes", run: agesFromNotes },
  { version: "5.7.4", name: "dishes the planner made up, again", run: plannerMade },
  { version: "5.7.7", name: "measures by the type of food", run: measuresByFood }];

/** An upgrade that needs a model call (it cannot run in the boot's commit): it runs after the boot (runModelUpgrades) and before a
 *  plan turn while it is due, and its version is set only when it is done; null from `run`: not done, tried again next time. The
 *  sync steps never pass a model step that is not done. */
type ModelUpgrade = { version: string; name: string; run: (ask: Ask, db: Db, changes: Change[]) => Promise<Record<string, number> | null> };

/** Who is who from the notes (owner, 16 Dec: portions by life stage and sex): in a home set up before the read kept a person's age
 *  and sex, one small model call over each person's saved notes and relation (core/whoIsWho.ts) fills them where missing, with
 *  whether someone with no age is clearly an adult and their appetite words. The model judges, code stores. A failed call fills
 *  nothing (portions as before). */
async function whoFromNotes(ask: Ask, db: Db, changes: Change[]): Promise<Record<string, number> | null> {
  let people = 0;
  for (const h of db.select().from(planner_household).all()) {
    let tree: TreeNode[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let meals: string[] = [];
    try { const r = JSON.parse(h.routine) as { meals?: { name?: unknown }[] }; meals = (r.meals ?? []).map((m) => String(m?.name ?? "")).filter(Boolean); } catch { /* none */ }
    const fills = await whoIsWho(ask, toReadWho(tree), tree, meals);
    if (!fills) return null;
    if (!fills.size) continue;
    // Written over the tree as it is now (a turn may have saved it meanwhile): each field only where it is still missing.
    const here = db.transaction((txRaw) => {
      const tx = txRaw as unknown as Db;
      const row = tx.select().from(planner_household).where(eq(planner_household.id, h.id)).get();
      let now: TreeNode[];
      try { now = JSON.parse(row?.tree ?? "[]"); } catch { return 0; }
      let n = 0;
      const out = now.map((p) => {
        const f = fills.get(p.id);
        if (!f || p.kind !== "person") return p;
        const add = Object.fromEntries(Object.entries(f.fill).filter(([k]) => (p as Record<string, unknown>)[k] === undefined));
        // A count the family stated (portions leftover A): a family row, only where they have none for that dish at that meal.
        const sameMeal = (a?: string | null, b?: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
        const rows = f.counts.filter((c, i) => !(p.portions ?? []).some((r) => r.by === "family" && !r.extra && !!r.dish && wordKey(r.dish) === wordKey(c.dish) && sameMeal(r.meal, c.meal))
          && f.counts.findIndex((x) => wordKey(x.dish) === wordKey(c.dish) && sameMeal(x.meal, c.meal)) === i);
        if (!Object.keys(add).length && !rows.length) return p;
        n++;
        return { ...p, ...add, ...(rows.length ? { portions: [...(p.portions ?? []), ...rows] } : {}) };
      });
      // A stage this step changed sizes that person's model rows again (portions leftover B): never a family row.
      if (n) tx.update(planner_household).set({ tree: JSON.stringify(restaged(now, out)) }).where(eq(planner_household.id, h.id)).run();
      return n;
    });
    if (here) { changes.push(["planner_household", h.id, "update", "app"]); people += here; }
  }
  return { people };
}

/** The upgrades that need the model, oldest first, in version order with UPGRADES. */
export const MODEL_UPGRADES: readonly ModelUpgrade[] = [{ version: "5.7.5", name: "who is who from the notes", run: whoFromNotes },
  // Live run 7: 5.7.5 left the owner's sex empty (the call did not know how people relate). Run again with the relations: it fills
  // only what is still missing.
  { version: "5.7.6", name: "who is who from the notes, again", run: whoFromNotes }];

/** The model upgrade this home is due: the first not done, once every sync step before it is done (a home that has not had
 *  its sync steps, such as a test's, is never due). */
export function modelUpgradeDue(db: Db): ModelUpgrade | null {
  const v = getHouse(db).data_version ?? null;
  const m = MODEL_UPGRADES.find((u) => olderThan(v, u.version));
  if (!m) return null;
  const before = UPGRADES.filter((u) => olderThan(u.version, m.version));
  return before.every((u) => !olderThan(v, u.version)) ? m : null;
}

/** Run each model upgrade this home is due, in order, then the sync steps after it; a failed one stops here (tried again on the
 *  next call: the next boot, or the next plan turn). */
export async function runModelUpgrades(db: Db, emit: Emit, ask: Ask, now: Date = new Date(), log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): Promise<string[]> {
  const out: string[] = [];
  // A step run again under a later version ("again") is done with no call when it already ran in this pass.
  const ran = new Set<ModelUpgrade["run"]>();
  for (let m = modelUpgradeDue(db); m; m = modelUpgradeDue(db)) {
    const changes: Change[] = [];
    let did: Record<string, number> | null;
    if (ran.has(m.run)) did = {};
    else try { did = await m.run(ask, db, changes); } catch (e) { did = null; log(`data ${m.version} (${m.name}): ${e instanceof Error ? e.message : String(e)}`); }
    if (did) ran.add(m.run);
    if (!did) { const line = `data ${m.version} (${m.name}): not done, tried again next time`; out.push(line); log(line); emitAll(emit, changes); return out; }
    const version = m.version;
    db.transaction((txRaw) => {
      const tx = txRaw as unknown as Db, h = getHouse(tx);
      tx.update(house).set({ data_version: version }).where(eq(house.id, h.id)).run();
      changes.push(["house", h.id, "update", "app"]);
    });
    emitAll(emit, changes);
    const line = `data ${m.version} (${m.name}): ${JSON.stringify(did)}`;
    out.push(line);
    log(line);
    out.push(...runUpgrades(db, emit, now, log));
  }
  return out;
}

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
    // A model step before this one not done yet: wait for it (runModelUpgrades).
    if (MODEL_UPGRADES.some((m) => olderThan(m.version, u.version) && olderThan(getHouse(db).data_version ?? null, m.version))) break;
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
