// Dishes the family adds to one person's meal from the Week page (owner, 18 Dec, plates v2 decision 7): "+ Add to Ekta's dinner".
// An added dish is for that person, that date and that meal only, kept on their tree node (types.ts TreeNode.added), never in
// the plan: a re-plan cannot drop it, and the plan and score steps are told it is there (nutrition.ts addedNote, addedLine). It
// counts in that person's numbers (plateNumbers) and its ingredients go on the shopping list like a planned dish's (planUse, owner
// 18 Dec). Search lists the family's dishes, then the catalog's; a dish typed in that is neither has its numbers estimated by the
// numbers read every non-catalog dish takes (numbers.ts readNumbers), kept in the dish book like a planned dish's. Code looks up,
// converts by millilitres and stores; it never reads words.
import type { Hono } from "hono";
import { library } from "../db/schema";
import { PLANNER_MADE } from "../dishText";
import { refuse, writeRoutes, type Db } from "../family";
import type { Ask } from "./ask";
import { catalogDishNumbers, catalogNumbers, inCatalog, norm } from "./catalog";
import { householdStore, type HouseholdStore, type Stored } from "./householdStore";
import { memoryStore } from "./ingredients";
import { asMeasure, inUnit, servingsOf, stepOf, tracked, type AddedDish, type DishNumbers, type Measure, type Numbers, type NumbersBook } from "./nutrition";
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
  const numbersOf = (dish: string): DishNumbers | null => d.numbers?.of(dish) ?? null;
  /** The first date an added dish is kept from (review M5). */
  const kept = (): string => addDays(todayStr(d.now()), -ADDED_KEPT_DAYS);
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
