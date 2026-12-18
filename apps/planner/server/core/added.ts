// Dishes the family adds to one person's meal from the Week page (owner, 18 Dec, plates v2 decision 7): "+ Add to Ekta's dinner".
// An added dish is for that person, that date and that meal only, kept on their tree node (types.ts TreeNode.added), never in
// the plan: a re-plan cannot drop it, and the plan and score steps are told it is there (nutrition.ts addedNote, addedLine). It
// counts in that person's numbers (plateNumbers) and its ingredients go on the shopping list like a planned dish's (planUse, owner
// 18 Dec). Search lists the family's dishes, then the catalog's; a dish typed in that is neither has its numbers estimated by the
// numbers read every non-catalog dish takes (numbers.ts readNumbers), kept in the dish book like a planned dish's. Code looks up,
// converts by millilitres and stores; it never reads words.
import type { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { house, library } from "../db/schema";
import { getHouse, refuse, writeRoutes, type Db } from "../family";
import type { Ask } from "./ask";
import { catalogDishNumbers, catalogNamesOf, catalogNumbers, ingredientsOf, inCatalog, kindPartOf, norm } from "./catalog";
import { checkPlan } from "./check";
import { MIN_RICH_GRAMS } from "./suggest";
import { householdStore, type HouseholdStore, type Stored } from "./householdStore";
import { memoryStore } from "./ingredients";
import { asMeasure, inUnit, per100kcal, servingsOf, stepOf, tracked, type AddedDish, type DishNumbers, type Measure, type Nutrient, type Numbers, type NumbersBook } from "./nutrition";
import { portionPeople, readNumbers } from "./numbers";
import { planStore, type PlanStore } from "./planStore";
import { platesFor, presentAt } from "./presence";
import { householdFacts } from "./setup";
import { nodeStage, roundPortion, stagePortion } from "./stages";
import type { Household, PlannedMeal, TreeNode } from "./types";
import { addDays, todayStr } from "../dates";

/** One dish the add sheet lists: its measure, the person's usual count of it (their own portion, else their stage's share of the
 *  catalog's, else one), and its numbers per one measure (null: not read yet; picking it reads them). `family`: one of the
 *  family's dishes; `estimated`: a dish neither the family's nor the catalog's, its numbers the model's estimate. */
export type DishHit = { dish: string; unit: Measure | null; count: number; per: Numbers | null; family: boolean; estimated: boolean };

/** How many dishes each list of the search gives at most; with nothing typed, how many more dishes the catalog offers. */
export const SEARCH_MAX = 12;
export const MORE_EMPTY = 3;
/** How many typed dishes' numbers are kept besides those an added dish uses. */
export const TYPED_KEPT = 10;

/** The family's dishes (live run 10): every dish of their dish book, planner-made or not, and every dish on their plan, past or
 *  ahead; never a planner suggestion they have not kept or a dish they did not like. Each with how often it is on their plan at
 *  each meal (lowercase meal name) and the meals its book rows are at. A dish added to one meal is in neither (never the planner's). */
type FamilyDish = { name: string; book: Set<string>; planned: Map<string, number> };
/** How far back the plan is read for the family's dishes (review R4-7): eight weeks, and everything ahead. */
export const FAMILY_PLAN_DAYS = 56;
function familyDishes(db: Db, plans: PlanStore, from: string): Map<string, FamilyDish> {
  const rows = db.select({ name: library.name, slot: library.slot, suggested: library.suggested, disliked: library.disliked }).from(library).all();
  const off = new Set(rows.filter((r) => r.suggested === 1 || r.disliked).map((r) => norm(r.name)));
  const out = new Map<string, FamilyDish>();
  const at = (name: string): FamilyDish | null => {
    const k = norm(name);
    if (!k || off.has(k)) return null;
    if (!out.has(k)) out.set(k, { name: name.trim(), book: new Set(), planned: new Map() });
    return out.get(k)!;
  };
  for (const r of rows) at(r.name)?.book.add(r.slot.trim().toLowerCase());
  for (const m of plans.list(from, "9999-12-31")) {
    if (m.status !== "cook") continue;
    const meal = m.meal.trim().toLowerCase();
    for (const dish of new Set([...m.dishes, ...m.plates.flatMap((p) => p.dishes)])) {
      const f = at(dish);
      if (f) f.planned.set(meal, (f.planned.get(meal) ?? 0) + 1);
    }
  }
  return out;
}

/** What the database has written since a read (review R4-7): this connection's changes and any other connection's commit. Two
 *  reads with the same answer saw the same rows. */
function written(db: Db): string {
  const r = db.all<{ t: number; v: number }>(sql`select total_changes() as t, (select data_version from pragma_data_version) as v`)[0];
  return `${r?.t ?? ""}|${r?.v ?? ""}`;
}

/** How well a name matches what was typed (both as norm reads them): 0 the name itself, 1 one or more of its whole words, 2 the
 *  start of a word; null not at all (inside a word is no match). */
function matchRank(name: string, q: string): number | null {
  const n = norm(name);
  // A real match only (live run 11: "chai" found Lemon rasam by "elumichai"): the name, a whole word of it, or a word's start.
  if (!q || !` ${n}`.includes(` ${q}`)) return null;
  return n === q ? 0 : ` ${n} `.includes(` ${q} `) ? 1 : 2;
}
/** The names that match, best first (rank, then the shorter name, then by letter), before any cut (live run 10: "dal" cut at
 *  the first 12 by letter never reached Toor dal). `names`: every name a dish is known by (its own first). */
function ranked<T>(xs: readonly T[], names: (x: T) => string[], q: string): T[] {
  const best = (x: T) => Math.min(...names(x).map((n) => matchRank(n, q) ?? Infinity));
  return xs.map((x) => ({ x, r: best(x), name: names(x)[0] ?? "" })).filter((y) => y.r !== Infinity)
    .sort((a, b) => a.r - b.r || a.name.length - b.name.length || a.name.localeCompare(b.name)).map((y) => y.x);
}

/** A dish typed in, written as the dish book writes one (live run 10: "sattu drink" stayed lowercase): as the family's list or the
 *  catalog names it when it is one of theirs, else with a capital first letter. */
function dishName(typed: string, family: ReadonlyMap<string, FamilyDish>): string {
  const t = typed.trim().replace(/\s+/g, " ");
  const known = family.get(norm(t))?.name ?? catalogDishNumbers({ all: true }).find((x) => norm(x.dish) === norm(t))?.dish;
  return known ?? t.charAt(0).toUpperCase() + t.slice(1);
}

/** A dish typed in that is neither the family's nor in the catalog: its numbers are an estimate. */
const estimatedDish = (family: ReadonlyMap<string, FamilyDish>, dish: string): boolean => !inCatalog(dish) && !family.has(norm(dish));

/** The parts of a meal a dish added to a plate usually is (kinds.json `part`): a side, a drink or a snack. */
const SMALL_PARTS = new Set(["side", "drink", "snack"]);

/** The person's usual count of a dish in its measure: their own portion row (servingsOf), else their life stage's share of the
 *  catalog's portion, else one (two pieces count as one step each way from there). */
function usualCount(dish: string, n: DishNumbers | null, meal: string, date: string, person: TreeNode): number {
  const own = n ? servingsOf(dish, n, meal, person, person.needs ?? [], date) : null;
  if (own !== null && own > 0) return own;
  const c = catalogNumbers(dish), stage = nodeStage(person);
  const share = c && stage && n ? stagePortion(c.man, c.unit, stage, n.unit) : null;
  return share && share > 0 ? share : Math.max(1, stepOf(n?.unit ?? null));
}

/** How long an added dish is kept: the plan's history (cycle.ts HISTORY_DAYS), so one past it is never read again (review M5). */
export const ADDED_KEPT_DAYS = 14;

/** Does the person have a plate at this cooked meal, as their card shows it? (No plate: eaten out, away, or nothing planned.) */
function plateAt(plan: readonly PlannedMeal[], h: Household, who: string, date: string, meal: string): boolean {
  const m = plan.find((x) => x.date === date && x.meal.trim().toLowerCase() === meal.trim().toLowerCase());
  if (!m || m.status !== "cook") return false;
  return platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).some((p) => p.who === who);
}
const hasPlate = (plans: PlanStore, h: Household, who: string, date: string, meal: string): boolean => plateAt(plans.list(date, date), h, who, date, meal);

const finite = (v: unknown, min = 0): v is number => typeof v === "number" && Number.isFinite(v) && v >= min;
const NUMBER_KEYS = ["kcal", "protein_g", "carbs_g", "fat_g", "fibre_g"] as const;
/** An added dish's own fields as an add makes them (review I5): a count above 0 to 50, a measure, five numbers per it, raw grams
 *  by name, a date and a meal. */
function wellFormed(a: unknown): a is AddedDish {
  if (!a || typeof a !== "object") return false;
  const x = a as Partial<AddedDish>;
  return typeof x.id === "string" && !!x.id && typeof x.dish === "string" && !!x.dish.trim() && typeof x.date === "string" && isDate(x.date)
    && typeof x.meal === "string" && !!x.meal.trim() && finite(x.count) && x.count > 0 && x.count <= 50 && !!asMeasure(x.unit)
    && !!x.per && typeof x.per === "object" && NUMBER_KEYS.every((k) => finite((x.per as Record<string, unknown>)[k]))
    && (x.ingredients === undefined || (Array.isArray(x.ingredients) && x.ingredients.every((g) => !!g && typeof g === "object" && typeof g.name === "string" && !!g.name.trim() && finite(g.grams))))
    && (x.estimated === undefined || x.estimated === true) && typeof x.by === "string" && typeof x.at === "string";
}

/** What the family's added dishes use from `from` on, by date and meal, in raw grams (owner, 18 Dec: an added dish's ingredients
 *  go on the shopping list like a planned dish's, scaled to the amount added). Only a dish the person's card shows buys anything
 *  (review I4): its meal cooked at home, the person at it, tracking on. Anything not an added dish as an add makes one is skipped,
 *  never thrown on (review I5). Read once a run and given to items.ts planUse for every item (review M5). */
export function addedUse(db: Db, from?: string): { date: string; slot: string; item: string; amount: number; unit: "g" }[] {
  const h = householdStore(db, () => {}).load().household;
  const mine = tracked(h).flatMap((p) => (Array.isArray(p.added) ? p.added : []).filter((a) => wellFormed(a) && (!from || a.date >= from)).map((a) => ({ who: p.id, a })));
  if (!mine.length) return [];
  const dates = mine.map((x) => x.a.date).sort();
  const plan = planStore(db, () => {}).list(dates[0]!, dates.at(-1)!);
  const out: { date: string; slot: string; item: string; amount: number; unit: "g" }[] = [];
  for (const { who, a } of mine) {
    if (!plateAt(plan, h, who, a.date, a.meal)) continue;
    for (const g of a.ingredients ?? []) if (g.grams > 0) out.push({ date: a.date, slot: a.meal, item: g.name, amount: g.grams * a.count, unit: "g" });
  }
  return out;
}

export type AddedDeps = { db: Db; households: HouseholdStore; plans: PlanStore; numbers?: NumbersBook; ask?: Ask;
  household: () => Promise<unknown>; now: () => Date };

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export function mountAddedRoutes(hono: Hono<any>, d: AddedDeps) {
  const write = writeRoutes(hono);
  const personOf = (stored: Stored, who: string): TreeNode =>
    tracked(stored.household).find((p) => p.id === who) ?? refuse("a dish can be added only while nutrition tracking is on, for a person of the family");
  /** Numbers read for a dish typed in (live run 10): kept on the house by its key, apart from the dish book, so a dish added to one
   *  meal never becomes one the planner plans; read once. */
  const typedNumbers = (): Record<string, DishNumbers> => { try { return JSON.parse(getHouse(d.db).added_numbers ?? "{}") ?? {}; } catch { return {}; } };
  /** Kept: those an added dish of anyone's uses, and the last TYPED_KEPT read (review R4-7: never grows without end). */
  const keepTyped = (dish: string, n: DishNumbers) => {
    const h = getHouse(d.db), key = norm(dish);
    const used = new Set(d.households.load().household.tree.flatMap((p) => (Array.isArray(p.added) ? p.added : []).map((a) => norm(a?.dish ?? ""))));
    const rest = Object.entries(typedNumbers()).filter(([k]) => k !== key);
    const recent = new Set(rest.map(([k]) => k).filter((k) => !used.has(k)).slice(-(TYPED_KEPT - 1)));
    const kept = Object.fromEntries([...rest.filter(([k]) => used.has(k) || recent.has(k)), [key, n]]);
    d.db.update(house).set({ added_numbers: JSON.stringify(kept) }).where(eq(house.id, h.id)).run();
  };
  /** The family's dishes, read again only once something was written (review R4-7: not on every keystroke of the search). */
  let family: { key: string; dishes: Map<string, FamilyDish> } | null = null;
  const familyNow = (): Map<string, FamilyDish> => {
    const today = todayStr(d.now()), key = `${today}|${written(d.db)}`;
    if (family?.key !== key) family = { key, dishes: familyDishes(d.db, d.plans, addDays(today, -FAMILY_PLAN_DAYS)) };
    return family.dishes;
  };
  const numbersOf = (dish: string): DishNumbers | null => d.numbers?.of(dish) ?? typedNumbers()[norm(dish)] ?? null;
  /** The first date an added dish is kept from (review M5). */
  const kept = (): string => addDays(todayStr(d.now()), -ADDED_KEPT_DAYS);
  const hit = (dish: string, person: TreeNode, meal: string, date: string, family: boolean): DishHit => {
    const n = numbersOf(dish);
    return { dish, unit: n?.unit ?? null, count: usualCount(dish, n, meal, date, person), per: n?.per ?? null, family, estimated: !family && !inCatalog(dish) };
  };

  /** Whether the family's rules keep a dish off this person's plate at this meal (check.ts checkPlan, as the revise's list reads them). */
  const keptOff = (h: Household, who: string, date: string, meal: string) => (dish: string): boolean => {
    const m: PlannedMeal = { date, meal, status: "cook", dishes: [dish], plates: [{ who, dishes: [dish] }], cook: null, note: null };
    return checkPlan([m], h, { locked: new Set(), has: (x) => (x === dish ? ingredientsOf(x) : null) }).some((p) => p.exclude && (p.who === null || p.who === who));
  };

  // dishes ?who&meal&date&q: the add sheet's search (owner, 18 Dec). With nothing typed, the family's dishes of that meal (most often
  // on their plan there first), then a few small dishes the catalog has (a side, a drink, a snack; one of a kind), richest in what the
  // person aims for (else protein) and none their rules keep off; typed, the family's dishes and then the catalog's whose name (or other name)
  // has it, best match first. Simple and fast: names only, no model, no web.
  hono.get("/api/plan/dishes", (c) => {
    const who = str(c.req.query("who")), meal = str(c.req.query("meal")), date = str(c.req.query("date")), q = norm(str(c.req.query("q")));
    if (!who || !meal || !isDate(date)) return c.json({ ok: false, reason: "who, meal and date (YYYY-MM-DD) are required" }, 400);
    const h = d.households.load().household;
    const person = tracked(h).find((p) => p.id === who);
    if (!person) return c.json({ ok: false, reason: "no person of the family by that id with tracking on" }, 400);
    const all = familyNow();
    const m = meal.toLowerCase();
    // Typed: a family dish by its own name or another the catalog gives it (review R4-4: "buttermilk" finds their Chaas).
    const mine = q ? ranked([...all.values()], (f) => [f.name, ...catalogNamesOf(f.name)], q)
      : [...all.values()].filter((f) => f.book.has(m) || f.planned.has(m)).sort((a, b) => (b.planned.get(m) ?? 0) - (a.planned.get(m) ?? 0) || a.name.localeCompare(b.name));
    const family = mine.slice(0, SEARCH_MAX).map((f) => hit(f.name, person, meal, date, true));
    const theirs = (dish: string) => catalogNamesOf(dish).some((n) => all.has(norm(n)));
    let more: DishHit[];
    if (q) more = ranked(catalogDishNumbers({ all: true }).filter((x) => !theirs(x.dish)), (x) => catalogNamesOf(x.dish), q).slice(0, SEARCH_MAX).map((x) => hit(x.dish, person, meal, date, false));
    else {
      // A stated "at least" only (review R4-3: an "at most" is a limit, never a nutrient to seek), else protein.
      const k: Nutrient = person.targets?.find((t) => t.min != null && t.min > 0 && t.nutrient !== "kcal")?.nutrient ?? "protein_g";
      const off = keptOff(h, who, date, meal);
      const dense = (n: Numbers) => per100kcal(n, k) ?? n[k];
      const small = catalogDishNumbers().filter((x) => SMALL_PARTS.has(kindPartOf(x.kind) ?? "") && x.numbers.per[k] > 0 && !theirs(x.dish))
        .sort((a, b) => dense(b.numbers.per) - dense(a.numbers.per) || a.dish.localeCompare(b.dish));
      // One of a kind, and enough at the person's usual amount to move their day (suggest.ts MIN_RICH_GRAMS: never a chutney, dense
      // only for being tiny).
      more = [];
      const kinds = new Set<string>();
      for (const x of small) {
        if (more.length >= MORE_EMPTY) break;
        if (kinds.has(x.kind) || off(x.dish)) continue;
        const one = hit(x.dish, person, meal, date, false);
        if (k !== "kcal" && (one.per?.[k] ?? 0) * one.count < MIN_RICH_GRAMS) continue;
        kinds.add(x.kind);
        more.push(one);
      }
    }
    return c.json({ family, more });
  });

  /** The dish's numbers, read by the model when nothing has them yet (a typed dish), kept in the dish book like a planned dish's;
   *  with the person's usual count from that read. Null when the read could not be made. */
  const readFor = async (dish: string, person: TreeNode, stored: Stored): Promise<{ n: DishNumbers; count: number | null } | null> => {
    const had = numbersOf(dish);
    if (had) return { n: had, count: null };
    if (!d.ask) return null;
    const facts = householdFacts(await d.household().catch(() => null));
    const me = portionPeople(stored.household, facts).find((p) => p.id === person.id);
    const r = await readNumbers(d.ask, [dish], undefined, me ? [{ ...me, dishes: [{ dish }] }] : [], d.numbers?.ingredients ?? { store: memoryStore() });
    const row = r.ok ? r.json.find((x) => norm(x.dish) === norm(dish)) : null;
    if (!row?.per) return null;
    const n: DishNumbers = { unit: row.unit, per: row.per, from: "model", ...(row.ingredients ? { ingredients: row.ingredients } : {}) };
    keepTyped(dish, n);
    const count = row.counts?.find((x) => x.who === person.id)?.count ?? null;
    return { n, count: count && count > 0 ? roundPortion(count, row.unit) : null };
  };

  // added/estimate { who, dish, meal, date }: a dish's numbers for the add sheet's detail, read once when nothing has them (a typed
  // dish: "Numbers are an estimate"). Answers the dish as the search lists one.
  write("/api/plan/added/estimate", async (b) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const family = familyNow();
    const dish = dishName(str(b.dish) || refuse("dish is required"), family);
    const meal = str(b.meal) || refuse("meal is required"), date = str(b.date);
    if (!isDate(date)) refuse("date must be YYYY-MM-DD");
    const stored = d.households.load();
    const person = personOf(stored, who);
    const got = await readFor(dish, person, stored) ?? refuse("its numbers could not be read just now: try again in a moment");
    const base = hit(dish, person, meal, date, !estimatedDish(family, dish));
    return { body: { ok: true, dish: { ...base, unit: got.n.unit, per: got.n.per, ...(got.count ? { count: got.count } : {}) } } };
  });

  // added { who, date, meal, dish, count, unit?, by_name? }: a dish added to that person's meal, for that meal only. `unit`: the
  // measure it is served in (one its own converts to by millilitres; the dish's own unless given). Its numbers and grams are kept
  // per that unit. `by_name`: who added it, as the page names them (else the person). Refused for a meal they have no plate at.
  write("/api/plan/added", async (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const family = familyNow();
    const dish = dishName(str(b.dish) || refuse("dish is required"), family);
    const meal = str(b.meal) || refuse("meal is required"), date = str(b.date);
    if (!isDate(date)) refuse("date must be YYYY-MM-DD");
    const count = b.count;
    if (typeof count !== "number" || !Number.isFinite(count) || count <= 0 || count > 50) refuse("count must be above 0 and at most 50");
    if (b.unit !== undefined && b.unit !== null && !asMeasure(b.unit)) refuse("unit must be a measure");
    const stored = d.households.load();
    const person = personOf(stored, who);
    if (!hasPlate(d.plans, stored.household, who, date, meal)) refuse(`${person.name} has no plate at ${meal} on ${date} (not cooked at home, or away)`);
    const got = await readFor(dish, person, stored) ?? refuse("its numbers could not be read just now: try again in a moment");
    const unit: Measure = asMeasure(b.unit) ?? got.n.unit;
    const scaled = inUnit(got.n, unit) ?? refuse(`${dish} is counted in ${got.n.unit}: ${unit} does not convert`);
    const item: AddedDish = { id: crypto.randomUUID(), dish, date, meal, count: count as number, unit, per: scaled.per,
      ...(scaled.ingredients?.length ? { ingredients: scaled.ingredients } : {}), ...(estimatedDish(family, dish) ? { estimated: true as const } : {}),
      by: str(b.by_name) || person.name, at: d.now().toISOString() };
    // Onto their list as it is now (the model read above may have taken a while); the old ones go (review M5).
    d.households.setAdded(who, (list) => [...list, item], by, kept());
    return { body: { ok: true, who, added: item } };
  });

  // added/set { who, id, count }: a step of an added dish; 0 takes it off. The answer's `was`: the item as it was (for Undo).
  write("/api/plan/added/set", (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const id = str(b.id) || refuse("id is required: the added dish's id");
    const count = b.count;
    if (typeof count !== "number" || !Number.isFinite(count) || count < 0 || count > 50) refuse("count must be 0 (take it off) to 50");
    const stored = d.households.load();
    const person = personOf(stored, who);
    const was = (person.added ?? []).find((a) => a.id === id) ?? refuse("no added dish by that id for this person");
    const added = d.households.setAdded(who, (list) => (count === 0 ? list.filter((a) => a?.id !== id) : list.map((a) => (a?.id === id ? { ...a, count: count as number } : a))), by, kept()) ?? [];
    return { body: { ok: true, who, ...(count === 0 ? { removed: id } : { added: added.find((a) => a?.id === id) }), was } };
  });

  // added/restore { who, id, item }: an Undo. `item` is `was` as an answer gave it (back exactly as it was), or null (an add undone:
  // the dish taken off).
  write("/api/plan/added/restore", (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const id = str(b.id) || refuse("id is required: the added dish's id");
    const given = b.item;
    // Checked as an add is (review I5): an added dish's own fields, for this id, at a meal the person has a plate at.
    if (given !== null && !(wellFormed(given) && given.id === id)) refuse("item must be the added dish `was` gave, or null");
    const item = given as AddedDish | null;
    const stored = d.households.load();
    const person = personOf(stored, who);
    if (item && !hasPlate(d.plans, stored.household, who, item.date, item.meal)) refuse(`${person.name} has no plate at ${item.meal} on ${item.date}`);
    // A step undone keeps its place on the card; an add undone takes it off; a removal undone puts it back at the end.
    d.households.setAdded(who, (list) => (!item ? list.filter((a) => a?.id !== id) : list.some((a) => a?.id === id) ? list.map((a) => (a?.id === id ? item : a)) : [...list, item]), by, kept());
    return { body: { ok: true, who, restored: item ?? null } };
  });
}

/** The search's answer. */
export type DishSearch = { family: DishHit[]; more: DishHit[] };
