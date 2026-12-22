// The data upgrades that run after the kit has opened the tables (preKit.ts runs the steps before it). Each runs once, behind
// its version on house.data_version, in order, inside one commit with the version set. Silent: logged only, nothing is said
// to the family (the two daily messages' upgrade only marks the line the next morning message says once).
import { and, eq, inArray, isNotNull, ne } from "drizzle-orm";
import { house, item_events, items, library, orders, planner_household, shop_reads, slot_days } from "./db/schema";
import { PLANNER_MADE } from "./dishText";
import { todayStr } from "./dates";
import { catalogNumbers, kindNamed } from "./core/catalog";
import { asMeasure, convert, ML, stepOf, type Measure } from "./core/nutrition";
import { nodeStage, roundPortion, stagePortion, type LifeStage } from "./core/stages";
import { dishKey as wordKey } from "./core/shapes";
import { findHouse, getHouse, houseView, type Db, type Emit } from "./family";
import { householdStore } from "./core/householdStore";
import { recomputeItem } from "./items";
import { dishNumbers, ingredientStore, keepReadNumbers } from "./dishBook";
import { dropOldLines, emitAll, type Change } from "./cart";
import type { Ask } from "./core/ask";
import { toReadWho, whoIsWho } from "./core/whoIsWho";
import { readNumbers } from "./core/numbers";
import { restaged } from "./core/stages";
import type { TreeNode } from "./core/types";
import { inPrepWindow, MORNING_TIME, PREP_TIME } from "./reminderAsks";

/** `ahead`: needs nothing a model step does, so it runs even while one before it is not done (runUpgrades), marking itself done. */
type Upgrade = { version: string; name: string; run: (tx: Db, today: string, changes: Change[]) => Record<string, number>; ahead?: true };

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
 *  dish book row's numbers (and grams) per unit scale by millilitres. Each person's portion row keeps the amount it meant (review
 *  C1, I1, M1): a row with no unit was read in the unit its food's numbers were in (an extra's own, never the dish's; the book's
 *  row as dishNumbers picked it, else the catalog's old unit). One in a bowl is said in the food's new measure, a katori 1:1, a big
 *  bowl at half the count on the ¼ grid, a tie down (stages.ts roundPortion); one in its food's own measure when the food is now
 *  in another (a cup of chaas, now a glass; Chocos, a cup, now a katori) the same way, on the new measure's step (review M4: the
 *  count shown is the count counted). A row in a measure of its own keeps it. Rows are never dropped, the
 *  family's included. It needs no model, so it may run ahead of a model step not done yet (runUpgrades); house.measures_at marks
 *  it done, so it never runs twice (a row the new measures wrote with no unit is never read as a bowl). */
function measuresByFood(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  // A new home (no household row, merged from stage 5.6.2): nothing to measure, and no row is made for it here.
  const h0 = findHouse(tx);
  if (!h0 || h0.measures_at) return { numbers: 0, rows: 0, homes: 0 };
  const VESSELS: readonly Measure[] = ["katori", "big bowl"];
  /** The measure the catalog gives a dish once its old unit is gone. */
  const fromBowl = (dish: string): Measure => { const c = catalogNumbers(dish)?.unit; return c && VESSELS.includes(c) ? c : "katori"; };
  const toGlass = (dish: string): boolean => catalogNumbers(dish)?.unit === "glass";
  /** The catalog's unit for a dish before 5.7.7 (scripts/measures-5.7.7.ts): every katori and big bowl was a bowl but Chocos, a
   *  cup; every glass was a cup. */
  const catalogBefore = (dish: string): string | null => {
    const c = catalogNumbers(dish)?.unit;
    return !c ? null : c === "glass" ? "cup" : VESSELS.includes(c) ? (wordKey(dish) === wordKey("Chocos") ? "cup" : "bowl") : c;
  };
  const OLD: Record<string, number> = { bowl: 150, cup: 200 };
  type Kept = { unit: string; from?: string; ingredients?: unknown };
  /** Each book row's numbers as they were before this step, by key (dishBook.ts numbersOfRow). */
  const was = new Map<string, Kept[]>();
  /** Each dish's unit after, by its book key, for the rows moved. */
  const moved = new Map<string, Measure>();
  let numbers = 0;
  for (const r of tx.select().from(library).all()) {
    let v: { unit?: string; per?: Record<string, number>; from?: string; ingredients?: { grams?: number }[] } | null;
    try { v = JSON.parse(r.nutrition ?? "null"); } catch { continue; }
    if (!v || typeof v !== "object" || !v.per || !v.unit) continue;
    const key = wordKey(r.name);
    was.set(key, [...(was.get(key) ?? []), { unit: v.unit, from: v.from, ingredients: v.ingredients }]);
    const to: Measure | null = v.unit === "bowl" ? fromBowl(r.name) : v.unit === "cup" && toGlass(r.name) ? "glass" : null;
    if (!to) continue;
    const f = ML[to]! / OLD[v.unit]!;
    const out = { ...v, unit: to, per: Object.fromEntries(Object.entries(v.per).map(([k, x]) => [k, typeof x === "number" ? x * f : x])),
      ...(Array.isArray(v.ingredients) ? { ingredients: v.ingredients.map((g) => (typeof g?.grams === "number" ? { ...g, grams: g.grams * f } : g)) } : {}) };
    tx.update(library).set({ nutrition: JSON.stringify(out) }).where(eq(library.id, r.id)).run();
    changes.push(["library", r.id, "update", "app"]);
    moved.set(key, to);
    numbers++;
  }
  /** The unit a food's numbers were in before this step, as dishBook.ts dishNumbers read them: the family's book row, else the
   *  first; the catalog's (as it was) when there is none or it is an old whole-dish guess; null when none knew the food. */
  const unitBefore = (food: string): string | null => {
    const all = was.get(wordKey(food)) ?? [];
    const kept = all.find((n) => n.from === "family") ?? all[0] ?? null;
    const stale = !!kept && kept.from === "model" && !kept.ingredients;
    return (!kept || stale ? catalogBefore(food) : null) ?? kept?.unit ?? null;
  };
  /** The unit a food's numbers are in now. */
  const unitNow = (food: string): string | null => dishNumbers(tx, food)?.unit ?? null;
  let rows = 0, homes = 0;
  type Row = { dish?: unknown; extra?: unknown; count?: unknown; unit?: unknown };
  for (const h of tx.select().from(planner_household).all()) {
    let tree: { portions?: Row[] }[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let here = 0;
    const out = tree.map((n) => {
      if (!Array.isArray(n?.portions)) return n;
      return { ...n, portions: n.portions.map((r) => {
        if (!r || typeof r.count !== "number") return r;
        // The food the count is of: the extra on a dish ("2 tsp of ghee on the dal"), else the dish.
        const food = typeof r.extra === "string" && r.extra.trim() ? r.extra : typeof r.dish === "string" ? r.dish : "";
        const before = typeof r.unit === "string" ? r.unit : food ? unitBefore(food) : null;
        if (before === "bowl") {
          const to = moved.get(wordKey(food)) ?? (food ? fromBowl(food) : "katori");
          here++;
          return { ...r, unit: to, count: to === "katori" ? r.count : roundPortion(r.count * (OLD.bowl! / ML[to]!), to) };
        }
        // In its food's own measure, and the food is in another one now (a cup of chaas, now a glass; Chocos, a cup, now a
        // katori): said in the new one on its step, as a bowl is (review M4: the count shown is the count counted).
        const now = food && before && before === unitBefore(food) ? asMeasure(unitNow(food)) : null, from = asMeasure(before);
        const n = now && from && now !== from ? convert(r.count, from, now) : null;
        if (n === null || !now) return r;
        here++;
        return { ...r, unit: now, count: roundPortion(n, now) };
      }) };
    });
    if (!here) continue;
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    rows += here; homes++;
  }
  tx.update(house).set({ measures_at: new Date().toISOString() }).where(eq(house.id, h0.id)).run();
  changes.push(["house", h0.id, "update", "app"]);
  return { numbers, rows, homes };
}

/** A man's big bowl (I2, owner 18 Dec, option B): a man's portion of every catalog dish kept in a big bowl (rice, biryani, pulao,
 *  khichdi, noodles, pasta) is 1 big bowl (300 ml), not half of one; the stage shares are as they were. Each model row for such a
 *  dish (no date, no extra) is sized again from the catalog's man by the row's stage (none kept: the person's stage now), in the
 *  measure the row is in; a person whose appetite the family described has the row cleared, sized again by the next numbers read
 *  from the new usual (as restaged does). The family's rows, a revise's one-meal rows, extras and a dish the catalog does not know
 *  are kept. Runs once, by its version (never ahead: a cleared row must not be cleared again). */
function manBigBowl(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let rows = 0, cleared = 0, homes = 0;
  type Row = { dish?: unknown; extra?: unknown; date?: unknown; count?: unknown; unit?: unknown; by?: unknown; stage?: unknown };
  for (const h of tx.select().from(planner_household).all()) {
    let tree: (TreeNode & { portions?: Row[] })[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    let here = 0;
    const out = tree.map((n) => {
      if (n?.kind !== "person" || !Array.isArray(n.portions)) return n;
      const portions = n.portions.flatMap((r): Row[] => {
        if (!r || r.by !== "model" || r.date || r.extra || typeof r.dish !== "string" || typeof r.count !== "number") return [r];
        const c = catalogNumbers(r.dish);
        if (!c || c.unit !== "big bowl" || !(c.man > 0)) return [r];
        const stage = (typeof r.stage === "string" ? (r.stage as LifeStage) : null) ?? nodeStage(n);
        if (!stage || stage === "infant") return [r];
        if (n.appetite) { here++; cleared++; return []; }
        const unit = asMeasure(r.unit) ?? asMeasure(dishNumbers(tx, r.dish)?.unit) ?? c.unit;
        const count = stagePortion(c.man, c.unit, stage, unit);
        if (count === null || (count === r.count && r.stage === stage)) return [r];
        here++; rows++;
        return [{ ...r, count, stage }];
      });
      return portions.length === n.portions.length && portions.every((r, i) => r === n.portions![i]) ? n : { ...n, portions };
    });
    if (!here) continue;
    tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    homes++;
  }
  return { rows, cleared, homes };
}

/** One snack slot and portions on their step (round 15; live run 14). (1) A slot for some people that was never planned (no
 *  slot-day row ever) beside another slot for exactly those people named the same with "for <names>" after it (the snack yes
 *  added "Evening snack for Ekta" while the same reply's read saved "Evening snack" for her: an empty row every day) goes; the slot
 *  kept takes its time when it has none. (2) A revise's one-meal model row off its dish's step (a 0.9 big bowl shown as 1) goes onto
 *  the step: the nearest, or one step under the person's usual row for the dish when the nearest is the usual and it was under. */
function oneSnackSlot(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let slots = 0, rows = 0, homes = 0;
  const planned = new Set(tx.select({ slot: slot_days.slot }).from(slot_days).all().map((r) => r.slot.trim().toLowerCase()));
  type Slot = { name?: unknown; for?: unknown; time?: unknown };
  type Row = { dish?: unknown; extra?: unknown; date?: unknown; meal?: unknown; count?: unknown; unit?: unknown; by?: unknown };
  for (const h of tx.select().from(planner_household).all()) {
    let routine: { meals?: Slot[] }, tree: (TreeNode & { portions?: Row[] })[];
    try { routine = JSON.parse(h.routine); tree = JSON.parse(h.tree); } catch { continue; }
    let here = 0;
    const meals = Array.isArray(routine?.meals) ? routine.meals : [];
    const lc = (x: unknown) => String(x ?? "").trim().toLowerCase();
    const forOf = (m: Slot) => (Array.isArray(m.for) ? [...m.for].map(String).sort().join(",") : "");
    const gone = new Set<Slot>();
    const kept = new Map<Slot, Slot>();
    for (const a of meals) for (const b of meals) {
      if (a === b || !forOf(a) || forOf(a) !== forOf(b) || !lc(b.name).startsWith(`${lc(a.name)} for `)) continue;
      const empty = [a, b].filter((m) => !planned.has(lc(m.name)));
      if (empty.length !== 1 || gone.has(empty[0]!)) continue;
      const drop = empty[0]!, keep = drop === a ? b : a;
      gone.add(drop);
      if (!keep.time && typeof drop.time === "string") kept.set(keep, { ...keep, time: drop.time });
    }
    const nextMeals = meals.filter((m) => !gone.has(m)).map((m) => kept.get(m) ?? m);
    slots += gone.size; here += gone.size;
    const nextTree = Array.isArray(tree) ? tree.map((n) => {
      if (n?.kind !== "person" || !Array.isArray(n.portions)) return n;
      let moved = false;
      const portions = n.portions.map((r) => {
        if (!r || r.by !== "model" || !r.date || r.extra || typeof r.dish !== "string" || typeof r.count !== "number") return r;
        const unit = asMeasure(r.unit) ?? asMeasure(dishNumbers(tx, r.dish)?.unit), step = stepOf(unit);
        if (Math.abs(Math.round(r.count / step) * step - r.count) < 1e-9) return r;
        const usual = n.portions!.find((x) => x && !x.date && !x.extra && typeof x.dish === "string" && wordKey(x.dish) === wordKey(r.dish as string) && typeof x.count === "number");
        let c = Math.round(r.count / step) * step;
        if (usual && Math.abs(c - (usual.count as number)) < 1e-9 && r.count < c) c -= step;
        c = Math.max(step, Math.round(c * 100) / 100);
        moved = true; rows++; here++;
        return { ...r, count: c };
      });
      return moved ? { ...n, portions } : n;
    }) : tree;
    if (!here) continue;
    tx.update(planner_household).set({ routine: JSON.stringify({ ...routine, meals: nextMeals }), tree: JSON.stringify(nextTree) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    homes++;
  }
  return { slots, rows, homes };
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

/** refillKept for a home that skipped 5.6.1 (it was on a 5.7 beta): never on a home already asked the refill question. */
function refillKeptOnce(tx: Db): Record<string, number> {
  const h = findHouse(tx);
  if (!h) return { kept: 0 };
  if (householdStore(tx, () => {}).load().setup.grocery?.refillAskedAt) return { kept: 0 };
  return refillKept(tx);
}

/** twoDailyMessages for a home that skipped 5.6.1.1 (it was on a 5.7 beta): a home that had it has a morning time already. */
function twoDailyMessagesOnce(tx: Db): Record<string, number> {
  const h = findHouse(tx);
  if (!h || h.morning_time != null) return { own: 0, together: 0, note: 0 };
  return twoDailyMessages(tx);
}

/** Open snack and dish offers cleared (review 2 M7 b): the snack offer and the found-dishes offer are gone since 5.7.0-beta.6/8, so a
 *  "yes" to one left open by a 5.7 beta would do nothing. Each goes: the dish offer and its record of dishes offered, the snack part
 *  of an open nutrition question (the question itself kept for its number part, else closed), and the snack part of what the last
 *  reply left unanswered. */
function offersCleared(tx: Db, _today: string, changes: Change[]): Record<string, number> {
  let homes = 0, offers = 0;
  type Ask = { number?: unknown[]; snack?: unknown[] } & Record<string, unknown>;
  for (const h of tx.select().from(planner_household).all()) {
    let setup: Record<string, unknown>;
    try { setup = JSON.parse(h.setup ?? "{}"); } catch { continue; }
    if (!setup || typeof setup !== "object") continue;
    let here = 0;
    const next: Record<string, unknown> = { ...setup };
    if (next.dishOffer) here++;
    if ("dishOffer" in next) delete next.dishOffer;
    if ("dishesOffered" in next) delete next.dishesOffered;
    const noSnack = (a: unknown): Ask | null | undefined => {
      if (!a || typeof a !== "object") return a as null | undefined;
      const x = a as Ask;
      if (!Array.isArray(x.snack)) return x;
      if (x.snack.length) here++;
      const { snack: _snack, ...rest } = x;
      return Array.isArray(rest.number) && rest.number.length ? rest : null;
    };
    if ("nutritionAsk" in next) next.nutritionAsk = noSnack(next.nutritionAsk);
    if ("nutritionLeft" in next) next.nutritionLeft = noSnack(next.nutritionLeft);
    if (JSON.stringify(next) === JSON.stringify(setup)) continue;
    tx.update(planner_household).set({ setup: JSON.stringify(next) }).where(eq(planner_household.id, h.id)).run();
    changes.push(["planner_household", h.id, "update", "app"]);
    homes++; offers += here;
  }
  return { offers, homes };
}

/** Every upgrade, oldest first. Add a new one at the end; never change one that has shipped. */
export const UPGRADES: readonly Upgrade[] = [{ version: "5.6", name: "the simple cart", run: simpleCart },
  { version: "5.6.1", name: "refill reminders kept for connected homes", run: refillKept },
  // 5.6.1-beta.7; olderThan compares by numbers, so "5.6.1.1" comes after "5.6.1" and before any 5.6.2.
  { version: "5.6.1.1", name: "the two daily messages", run: twoDailyMessages },
  { version: "5.7", name: "dishes the planner made up", run: plannerMade },
  { version: "5.7.1", name: "nutrition tracking for the family", run: familyTracking },
  { version: "5.7.2", name: "nutrition tracking for the family, again, and old kind portions", run: familyTrackingAgain },
  { version: "5.7.3", name: "ages from the notes", run: agesFromNotes },
  { version: "5.7.4", name: "dishes the planner made up, again", run: plannerMade },
  { version: "5.7.7", name: "measures by the type of food", run: measuresByFood, ahead: true },
  { version: "5.7.9", name: "a man's big bowl", run: manBigBowl },
  { version: "5.7.10", name: "one snack slot and portions on their step", run: oneSnackSlot },
  // Merged from stage (5.6.2): its 5.6.1 and 5.6.1.1 steps stay above at their shipped numbers, so a released 5.6.x home runs
  // them in order. A home on a 5.7 beta is past those numbers already, so each runs once more here, guarded so a home that had
  // it changes nothing.
  { version: "5.7.11", name: "refill reminders kept for connected homes, for homes on a 5.7 beta", run: refillKeptOnce },
  { version: "5.7.12", name: "the two daily messages, for homes on a 5.7 beta", run: twoDailyMessagesOnce },
  { version: "5.7.13", name: "open snack and dish offers cleared", run: offersCleared }];

/** An upgrade that needs a model call (it cannot run in the boot's commit): it runs after the boot (runModelUpgrades) and before a
 *  plan turn while it is due, and its version is set only when it is done; null from `run`: not done, tried again next time. The
 *  sync steps never pass a model step that is not done. */
/** `tries`: after this many failed runs the step is run once more as its last (`last`), which does what it can with no answer
 *  (review R4-6: never a model call on every boot and plan turn without end). None: tried again until it is done. */
type ModelUpgrade = { version: string; name: string; run: (ask: Ask, db: Db, changes: Change[], o: { last: boolean }) => Promise<Record<string, number> | null>; tries?: number };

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

/** Measures the numbers read gives (live run 10: 5.7.7 left Milk in a cup, as the old home's book kept a model's cup and the catalog
 *  had no Milk). Each dish whose numbers a model gave in a cup or the old bowl, the family never their own, is read again by the
 *  numbers read every such dish takes (core/numbers.ts readNumbers): a catalog dish from the catalog with no call (Milk, a glass now),
 *  the rest in one call, the measure the model gives it now. A dish whose measure changed keeps the new numbers, and every portion
 *  row of it in the old measure (its own unit, or none: the book's) is said in the new one, the same amount on the new one's step
 *  (as 5.7.7 does). A failed call moves nothing (tried again next time); a call that answered is done, a dish it left out staying as
 *  it is (review R4-6). Its last try (`last`) with the call failing still moves the catalog's dishes. Code converts by millilitres;
 *  it never reads words. */
async function measuresByModel(ask: Ask, db: Db, changes: Change[], o: { last: boolean } = { last: false }): Promise<Record<string, number> | null> {
  const OLD_ML: Record<string, number> = { bowl: 150, cup: ML.cup! };
  const old = new Map<string, { name: string; meal: string; unit: string }>();
  for (const r of db.select().from(library).all()) {
    const key = wordKey(r.name);
    if (old.has(key)) continue;
    const n = dishNumbers(db, r.name);
    if (n?.from === "model" && OLD_ML[n.unit as string]) old.set(key, { name: r.name, meal: r.slot, unit: n.unit });
  }
  if (!old.size) return { numbers: 0, rows: 0, homes: 0 };
  // The catalog's dishes with no call; the rest in one call, which failing moves nothing (but on the last try).
  const store = ingredientStore(db), names = [...old.values()].map((x) => x.name);
  const asked = names.filter((n) => !catalogNumbers(n)), known = names.filter((n) => catalogNumbers(n));
  const read = asked.length ? await readNumbers(ask, asked, undefined, [], { store }) : { ok: true as const, json: [] };
  if (!read.ok && !o.last) return null;
  const cat = known.length ? await readNumbers(ask, known, undefined, [], { store, catalog: catalogNumbers }) : { ok: true as const, json: [] };
  const rows = [...(read.ok ? read.json : []), ...(cat.ok ? cat.json : [])];
  // The dishes whose measure changed to one millilitres convert to, with the factor from the old one.
  const moved = new Map<string, { to: Measure; f: number; from: string }>();
  const keep: Parameters<typeof keepReadNumbers>[1][number][] = [];
  for (const x of rows) {
    const was = old.get(wordKey(x.dish)), to = asMeasure(x.unit);
    if (!was || !to || !x.per || to === was.unit || !ML[to]) continue;
    moved.set(wordKey(x.dish), { to, f: OLD_ML[was.unit]! / ML[to]!, from: was.unit });
    keep.push({ dish: was.name, meal: was.meal, unit: to, per: x.per, ingredients: x.ingredients });
  }
  if (!moved.size) return { numbers: 0, rows: 0, homes: 0 };
  return db.transaction((txRaw) => {
    const tx = txRaw as unknown as Db;
    keepReadNumbers(tx, keep, "app", (...c) => changes.push(c));
    let rows = 0, homes = 0;
    type Row = { dish?: unknown; extra?: unknown; count?: unknown; unit?: unknown };
    for (const h of tx.select().from(planner_household).all()) {
      let tree: { portions?: Row[] }[];
      try { tree = JSON.parse(h.tree); } catch { continue; }
      if (!Array.isArray(tree)) continue;
      let here = 0;
      const out = tree.map((n) => (!Array.isArray(n?.portions) ? n : { ...n, portions: n.portions.map((p) => {
        const food = typeof p?.extra === "string" && p.extra.trim() ? p.extra : typeof p?.dish === "string" ? p.dish : "";
        const m = food ? moved.get(wordKey(food)) : undefined;
        if (!m || typeof p.count !== "number" || (p.unit !== undefined && p.unit !== m.from)) return p;
        here++;
        return { ...p, unit: m.to, count: roundPortion(p.count * m.f, m.to) };
      }) }));
      if (!here) continue;
      tx.update(planner_household).set({ tree: JSON.stringify(out) }).where(eq(planner_household.id, h.id)).run();
      changes.push(["planner_household", h.id, "update", "app"]);
      rows += here; homes++;
    }
    return { numbers: moved.size, rows, homes };
  });
}

/** The upgrades that need the model, oldest first, in version order with UPGRADES. */
export const MODEL_UPGRADES: readonly ModelUpgrade[] = [{ version: "5.7.5", name: "who is who from the notes", run: whoFromNotes },
  // Live run 7: 5.7.5 left the owner's sex empty (the call did not know how people relate). Run again with the relations: it fills
  // only what is still missing.
  { version: "5.7.6", name: "who is who from the notes, again", run: whoFromNotes },
  { version: "5.7.8", name: "measures the numbers read gives", run: measuresByModel, tries: 3 }];

/** The model upgrade this home is due: the first not done, once every sync step before it is done (a home that has not had
 *  its sync steps, such as a test's, is never due). */
export function modelUpgradeDue(db: Db): ModelUpgrade | null {
  // A new home (no household row) has nothing to upgrade, and no row is made for it here.
  const h = findHouse(db);
  if (!h) return null;
  const v = h.data_version ?? null;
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
    // Its failed runs so far (house.model_tries): the last one it is allowed is run as its last.
    const tries = triesOf(db), failed = tries[m.version] ?? 0, last = m.tries !== undefined && failed >= m.tries - 1;
    if (ran.has(m.run)) did = {};
    else try { did = await m.run(ask, db, changes, { last }); } catch (e) { did = null; log(`data ${m.version} (${m.name}): ${e instanceof Error ? e.message : String(e)}`); }
    if (did) ran.add(m.run);
    if (!did && m.tries !== undefined) {
      if (last) did = { given_up: 1 };
      else { const h = getHouse(db); db.update(house).set({ model_tries: JSON.stringify({ ...tries, [m.version]: failed + 1 }) }).where(eq(house.id, h.id)).run(); changes.push(["house", h.id, "update", "app"]); }
    }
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

/** Each model upgrade's failed runs, by version (house.model_tries). */
function triesOf(db: Db): Record<string, number> {
  try { const t = JSON.parse(getHouse(db).model_tries ?? "{}"); return t && typeof t === "object" ? t : {}; } catch { return {}; }
}

/** Is version a older than b ("4.6" < "5.6" < "5.10"). Null is older than any. */
export function olderThan(a: string | null, b: string): boolean {
  if (!a) return true;
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}

/** The steps marked `ahead` after a model step not done yet, run now with the version left where it is (each marks itself done). */
function aheadOf(db: Db, emit: Emit, now: Date, log: (line: string) => void, waiting: string): string[] {
  const out: string[] = [];
  for (const u of UPGRADES) {
    if (!u.ahead || !olderThan(getHouse(db).data_version ?? null, u.version)) continue;
    const changes: Change[] = [];
    const did = db.transaction((txRaw) => u.run(txRaw as unknown as Db, todayStr(now), changes));
    // Nothing done (already run ahead): nothing to say.
    if (!changes.length) continue;
    emitAll(emit, changes);
    const line = `data ${u.version} (${u.name}), ahead of ${waiting}: ${JSON.stringify(did)}`;
    out.push(line);
    log(line);
  }
  return out;
}

/** Run every upgrade this home has not had, in order, each in its own commit with its version set. Returns the lines logged. */
export function runUpgrades(db: Db, emit: Emit, now: Date = new Date(), log: (line: string) => void = (l) => console.log(`[planner] ${l}`)): string[] {
  const out: string[] = [];
  for (const u of UPGRADES) {
    const had = findHouse(db);
    if (had && !olderThan(had.data_version ?? null, u.version)) continue;
    // A model step before this one not done yet: wait for it (runModelUpgrades). A step that needs no model's work (`ahead`) runs
    // now all the same, its version left where it is (it marks itself done and is not run again when the version reaches it).
    // A new home (no household row) has nothing a model step reads: nothing waits, and no row is made for it here.
    const waiting = had ? MODEL_UPGRADES.find((m) => olderThan(m.version, u.version) && olderThan(had.data_version ?? null, m.version)) : undefined;
    if (waiting) { out.push(...aheadOf(db, emit, now, log, waiting.version)); break; }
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
