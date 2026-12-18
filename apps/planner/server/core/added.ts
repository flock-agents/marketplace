// Dishes the family adds to one person's meal from the Week page (owner, 18 Dec, plates v2 decision 7): "+ Add to Ekta's dinner".
// An added dish is for that person, that date and that meal only, kept on their tree node (types.ts TreeNode.added), never in
// the plan: a re-plan cannot drop it, and the plan and score steps are told it is there (nutrition.ts addedNote, addedLine). It
// counts in that person's numbers (plateNumbers) and its ingredients go on the shopping list like a planned dish's (planUse, owner
// 18 Dec). Search lists the family's dishes, then the catalog's; a dish typed in that is neither has its numbers estimated by the
// numbers read every non-catalog dish takes (numbers.ts readNumbers), kept in the dish book like a planned dish's. Code looks up,
// converts by millilitres and stores; it never reads words.
import type { Hono } from "hono";
import { library, planner_household, slot_days } from "../db/schema";
import { PLANNER_MADE } from "../dishText";
import { refuse, writeRoutes, type Db } from "../family";
import type { Ask } from "./ask";
import { catalogDishNumbers, catalogNumbers, inCatalog, norm } from "./catalog";
import type { HouseholdStore, Stored } from "./householdStore";
import { memoryStore } from "./ingredients";
import { asMeasure, inUnit, servingsOf, stepOf, tracked, type AddedDish, type DishNumbers, type Measure, type Numbers, type NumbersBook } from "./nutrition";
import { portionPeople, readNumbers } from "./numbers";
import type { PlanStore } from "./planStore";
import { platesFor, presentAt } from "./presence";
import { householdFacts } from "./setup";
import { nodeStage, roundPortion, stagePortion } from "./stages";
import type { Household, TreeNode } from "./types";

/** One dish the add sheet lists: its measure, the person's usual count of it (their own portion, else their stage's share of the
 *  catalog's, else one), and its numbers per one measure (null: not read yet; picking it reads them). `family`: one of the
 *  family's dishes; `estimated`: a dish neither the family's nor the catalog's, its numbers the model's estimate. */
export type DishHit = { dish: string; unit: Measure | null; count: number; per: Numbers | null; family: boolean; estimated: boolean };

/** How many dishes each list of the search gives at most. */
export const SEARCH_MAX = 12;

/** A dish typed in that is neither the family's nor in the catalog: its numbers are an estimate. */
const estimatedDish = (db: Db, dish: string): boolean => !inCatalog(dish) && !familyRows(db).some((r) => norm(r.name) === norm(dish));
/** The family's own dishes (never a planner suggestion, one the planner made up, or one they disliked), each with its meal. */
const familyRows = (db: Db) => db.select({ name: library.name, slot: library.slot, origin: library.origin, suggested: library.suggested, disliked: library.disliked })
  .from(library).all().filter((r) => !r.suggested && r.origin !== PLANNER_MADE && !r.disliked);

/** The person's usual count of a dish in its measure: their own portion row (servingsOf), else their life stage's share of the
 *  catalog's portion, else one (two pieces count as one step each way from there). */
function usualCount(dish: string, n: DishNumbers | null, meal: string, date: string, person: TreeNode): number {
  const own = n ? servingsOf(dish, n, meal, person, person.needs ?? [], date) : null;
  if (own !== null && own > 0) return own;
  const c = catalogNumbers(dish), stage = nodeStage(person);
  const share = c && stage && n ? stagePortion(c.man, c.unit, stage, n.unit) : null;
  return share && share > 0 ? share : Math.max(1, stepOf(n?.unit ?? null));
}

/** Does the person have a plate at this cooked meal? (No plate: eaten out, away, or nothing planned.) */
function hasPlate(plans: PlanStore, h: Household, who: string, date: string, meal: string): boolean {
  const m = plans.list(date, date).find((x) => x.meal.trim().toLowerCase() === meal.trim().toLowerCase());
  if (!m || m.status !== "cook") return false;
  return platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree).some((p) => p.who === who);
}

/** What the family's added dishes use, by date and meal, in raw grams (owner, 18 Dec: an added dish's ingredients go on the shopping
 *  list like a planned dish's, scaled to the amount added): every household's added dishes at a meal not eaten out or skipped. */
export function addedUse(db: Db): { date: string; slot: string; item: string; amount: number; unit: "g" }[] {
  const off = new Set(db.select({ date: slot_days.date, slot: slot_days.slot, skip: slot_days.skip }).from(slot_days).all()
    .filter((r) => r.skip).map((r) => `${r.date}|${r.slot.trim().toLowerCase()}`));
  const out: { date: string; slot: string; item: string; amount: number; unit: "g" }[] = [];
  for (const h of db.select({ tree: planner_household.tree }).from(planner_household).all()) {
    let tree: TreeNode[];
    try { tree = JSON.parse(h.tree); } catch { continue; }
    if (!Array.isArray(tree)) continue;
    for (const n of tree) for (const a of n?.added ?? []) {
      if (off.has(`${a.date}|${a.meal.trim().toLowerCase()}`)) continue;
      for (const g of a.ingredients ?? []) if (g.grams > 0) out.push({ date: a.date, slot: a.meal, item: g.name, amount: g.grams * a.count, unit: "g" });
    }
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
  const numbersOf = (dish: string): DishNumbers | null => d.numbers?.of(dish) ?? null;
  const hit = (dish: string, person: TreeNode, meal: string, date: string, family: boolean): DishHit => {
    const n = numbersOf(dish);
    return { dish, unit: n?.unit ?? null, count: usualCount(dish, n, meal, date, person), per: n?.per ?? null, family, estimated: !family && !inCatalog(dish) };
  };

  // dishes ?who&meal&date&q: the add sheet's search (owner, 18 Dec). With nothing typed, the family's dishes of that meal; typed, the
  // family's dishes whose name has it, then the catalog's ("More dishes"). Simple and fast: names only, no model, no web.
  hono.get("/api/plan/dishes", (c) => {
    const who = str(c.req.query("who")), meal = str(c.req.query("meal")), date = str(c.req.query("date")), q = norm(str(c.req.query("q")));
    if (!who || !meal || !isDate(date)) return c.json({ ok: false, reason: "who, meal and date (YYYY-MM-DD) are required" }, 400);
    const person = tracked(d.households.load().household).find((p) => p.id === who);
    if (!person) return c.json({ ok: false, reason: "no person of the family by that id with tracking on" }, 400);
    const rows = familyRows(d.db);
    const seen = new Set<string>();
    const family = (q ? rows.filter((r) => norm(r.name).includes(q)) : rows.filter((r) => r.slot.trim().toLowerCase() === meal.toLowerCase()))
      .filter((r) => !seen.has(norm(r.name)) && !!seen.add(norm(r.name))).slice(0, SEARCH_MAX).map((r) => hit(r.name, person, meal, date, true));
    const more = q ? catalogDishNumbers().filter((x) => norm(x.dish).includes(q) && !seen.has(norm(x.dish)))
      .sort((a, b) => Number(!norm(a.dish).startsWith(q)) - Number(!norm(b.dish).startsWith(q)) || a.dish.localeCompare(b.dish))
      .slice(0, SEARCH_MAX).map((x) => hit(x.dish, person, meal, date, false)) : [];
    return c.json({ family, more });
  });

  /** The dish's numbers, read by the model when nothing has them yet (a typed dish), kept in the dish book like a planned dish's;
   *  with the person's usual count from that read. Null when the read could not be made. */
  const readFor = async (dish: string, person: TreeNode, stored: Stored, meal: string): Promise<{ n: DishNumbers; count: number | null } | null> => {
    const had = numbersOf(dish);
    if (had) return { n: had, count: null };
    if (!d.ask) return null;
    const facts = householdFacts(await d.household().catch(() => null));
    const me = portionPeople(stored.household, facts).find((p) => p.id === person.id);
    const r = await readNumbers(d.ask, [dish], undefined, me ? [{ ...me, dishes: [{ dish }] }] : [], d.numbers?.ingredients ?? { store: memoryStore() });
    const row = r.ok ? r.json.find((x) => norm(x.dish) === norm(dish)) : null;
    if (!row?.per) return null;
    d.numbers?.keep([{ dish, meal, unit: row.unit, per: row.per, ingredients: row.ingredients }]);
    const count = row.counts?.find((x) => x.who === person.id)?.count ?? null;
    return { n: numbersOf(dish) ?? { unit: row.unit, per: row.per, from: "model", ingredients: row.ingredients }, count: count && count > 0 ? roundPortion(count, row.unit) : null };
  };

  // added/estimate { who, dish, meal, date }: a dish's numbers for the add sheet's detail, read once when nothing has them (a typed
  // dish: "Numbers are an estimate"). Answers the dish as the search lists one.
  write("/api/plan/added/estimate", async (b) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const dish = str(b.dish) || refuse("dish is required");
    const meal = str(b.meal) || refuse("meal is required"), date = str(b.date);
    if (!isDate(date)) refuse("date must be YYYY-MM-DD");
    const stored = d.households.load();
    const person = personOf(stored, who);
    const got = await readFor(dish, person, stored, meal) ?? refuse("its numbers could not be read just now: try again in a moment");
    const base = hit(dish, person, meal, date, !estimatedDish(d.db, dish));
    return { body: { ok: true, dish: { ...base, unit: got.n.unit, per: got.n.per, ...(got.count ? { count: got.count } : {}) } } };
  });

  // added { who, date, meal, dish, count, unit?, by_name? }: a dish added to that person's meal, for that meal only. `unit`: the
  // measure it is served in (one its own converts to by millilitres; the dish's own unless given). Its numbers and grams are kept
  // per that unit. `by_name`: who added it, as the page names them (else the person). Refused for a meal they have no plate at.
  write("/api/plan/added", async (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const dish = str(b.dish) || refuse("dish is required");
    const meal = str(b.meal) || refuse("meal is required"), date = str(b.date);
    if (!isDate(date)) refuse("date must be YYYY-MM-DD");
    const count = b.count;
    if (typeof count !== "number" || !Number.isFinite(count) || count <= 0 || count > 50) refuse("count must be above 0 and at most 50");
    if (b.unit !== undefined && b.unit !== null && !asMeasure(b.unit)) refuse("unit must be a measure");
    const stored = d.households.load();
    const person = personOf(stored, who);
    if (!hasPlate(d.plans, stored.household, who, date, meal)) refuse(`${person.name} has no plate at ${meal} on ${date} (not cooked at home, or away)`);
    const got = await readFor(dish, person, stored, meal) ?? refuse("its numbers could not be read just now: try again in a moment");
    const unit: Measure = asMeasure(b.unit) ?? got.n.unit;
    const scaled = inUnit(got.n, unit) ?? refuse(`${dish} is counted in ${got.n.unit}: ${unit} does not convert`);
    const item: AddedDish = { id: crypto.randomUUID(), dish, date, meal, count: count as number, unit, per: scaled.per,
      ...(scaled.ingredients?.length ? { ingredients: scaled.ingredients } : {}), ...(estimatedDish(d.db, dish) ? { estimated: true as const } : {}),
      by: str(b.by_name) || person.name, at: d.now().toISOString() };
    // Saved from the store as it is now: the model read above may have taken a while.
    const now = d.households.load();
    const tree = now.household.tree.map((n) => (n.id === who ? { ...n, added: [...(n.added ?? []), item] } : n));
    d.households.save({ ...now, household: { ...now.household, tree } }, by);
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
    const added = count === 0 ? (person.added ?? []).filter((a) => a.id !== id) : (person.added ?? []).map((a) => (a.id === id ? { ...a, count: count as number } : a));
    const tree = stored.household.tree.map((n) => (n.id === who ? { ...n, added } : n));
    d.households.save({ ...stored, household: { ...stored.household, tree } }, by);
    return { body: { ok: true, who, ...(count === 0 ? { removed: id } : { added: added.find((a) => a.id === id) }), was } };
  });

  // added/restore { who, id, item }: an Undo. `item` is `was` as an answer gave it (back exactly as it was), or null (an add undone:
  // the dish taken off).
  write("/api/plan/added/restore", (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const id = str(b.id) || refuse("id is required: the added dish's id");
    const item = b.item as AddedDish | null | undefined;
    if (item !== null && (!item || typeof item !== "object" || item.id !== id || typeof item.count !== "number" || !(item.count > 0) || !asMeasure(item.unit)
      || typeof item.dish !== "string" || !isDate(String(item.date)) || typeof item.meal !== "string" || !item.per || typeof item.per !== "object"))
      refuse("item must be the added dish `was` gave, or null");
    const stored = d.households.load();
    const person = personOf(stored, who);
    // A step undone keeps its place on the card; an add undone takes it off; a removal undone puts it back at the end.
    const had = (person.added ?? []).some((a) => a.id === id);
    const added = !item ? (person.added ?? []).filter((a) => a.id !== id) : had ? (person.added ?? []).map((a) => (a.id === id ? item : a)) : [...(person.added ?? []), item];
    const tree = stored.household.tree.map((n) => (n.id === who ? { ...n, added } : n));
    d.households.save({ ...stored, household: { ...stored.household, tree } }, by);
    return { body: { ok: true, who, restored: item ?? null } };
  });
}

/** The search's answer. */
export type DishSearch = { family: DishHit[]; more: DishHit[] };
