// How a dish is made, as the cook's work (owner, round 16): its building blocks, its ingredients to prepare and the utensils it
// takes. The effort of a meal is the cook's real work, not a count of dishes: a preparation two dishes share (one dough, one
// batter, one pot of cooked rice, one dal base, one sauce) is made once and a near variant adds only its finishing step; an
// ingredient two dishes share is washed and cut once; a vessel or appliance already in use costs nothing more. So a dish adds
// what differs from what is already being made: few, shared ingredients in the same pan add little; a new appliance and many
// new ingredients add a lot.
// Each dish's work comes from the model's judgement of how it is made, judged once and kept (the house's dish_work); the family's own
// version (the household layer's `parts`) stands over it. Every read is checked before it is used: its base must be of the
// dish's own foods where the catalog knows them, and a read whose work comes to less than half the usual for its kind is not
// believed (a bad read never zeroes a dish's effort). No list of names decides anything: only the read, checked.
// Room left for the building-blocks model: a block may later say whether it is made at home or bought, and its lead time.
import { eq } from "drizzle-orm";
import { house as house_t } from "./db/schema";
import { getHouse, type Db } from "./family";
import { catalogIngredients, norm } from "./kinds";
import type { DishView } from "./score/types";
import type { Change } from "./slotStore";

/** A building block: a preparation made once and used by the dishes on it, its foods and its minutes. Later: `made` (home |
 *  bought), `lead_minutes`. */
export type Block = { name: string; foods: string[]; minutes: number | null };
/** How a dish is made: its base (the block it shares with others), its own finishing minutes beyond the base, the ingredients
 *  to prepare for it (wash, cut, grind, soak), the utensils and appliances it takes, its main steps. `from`: who said it;
 *  `checked`: its base's foods were found among the dish's own. */
export type DishWork = { base: Block | null; finish_minutes: number | null; ingredients: string[]; utensils: string[]; steps: { name: string; minutes: number }[];
  from: "read" | "family"; checked: boolean };

/** Minutes of preparing one ingredient (washing, cutting, grinding) and of one utensil or appliance (setting up, heating,
 *  washing up), each once a meal however many dishes use it. */
export const INGREDIENT_MINUTES = 3, UTENSIL_MINUTES = 5;
/** The least a dish read with a whole own process adds to a meal: never nothing. */
export const LEAST_MINUTES = 2;
/** A read whose work for a dish made alone comes under this share of the usual estimate for its kind is not believed. */
export const BELIEVED_SHARE = 0.5;
const MINUTES_MAX = 240;

export const BLOCKS_SCHEMA = { type: "object", required: ["dishes"], properties: { dishes: { type: "array", items: { type: "object", required: ["dish", "base", "ingredients", "utensils"],
  properties: { dish: { type: "string" },
    base: { type: ["object", "null"], properties: { name: { type: "string" }, foods: { type: "array", items: { type: "string" } }, minutes: { type: "number" } } },
    finish_minutes: { type: "number" }, ingredients: { type: "array", items: { type: "string" } }, utensils: { type: "array", items: { type: "string" } },
    steps: { type: "array", items: { type: "object", properties: { name: { type: "string" }, minutes: { type: "number" } } } } } } } } };
export const BLOCKS_SYSTEM = [
  "For each home dish given, say how a home cook makes it. Answer with JSON only: { dishes: [{ dish, base, finish_minutes, ingredients, utensils, steps }] }, every dish given, its name exactly as given.",
  "base: { name, foods, minutes }: the preparation it is made from that the cook could make once and use for other dishes too (a dough, a batter, cooked rice, a cooked dal, a sauce or gravy base); name short and plain, the same name for the same preparation across the dishes (and as in `known` when one there is it); foods: what it is made of; minutes: its hands-on cooking. null when nothing of it could be shared.",
  "finish_minutes: hands-on cooking the dish needs beyond its base (all of it when base is null), not counting washing and cutting.",
  "ingredients: the ingredients that need preparing for it (washing, cutting, grinding, soaking), plain words, the base's too; not salt, oil, water or dry spices.",
  "utensils: each vessel or appliance it is cooked in, plain words (tawa, pressure cooker, kadai, pan, pot, mixer, oven). steps: its main steps with rough minutes.",
  "`ingredients` gives what is known of some dishes' ingredients: context only; judge every dish, with or without it.",
].join("\n");

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strs = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => x.trim().toLowerCase()))] : []);
const mins = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(MINUTES_MAX, Math.round(v)) : null);

/** A dish's work as stored, read tolerantly (null: never read; a work not in shape: read, nothing known). */
export function workIn(v: unknown): DishWork | null {
  const x = Array.isArray(v) ? v[0] : v;
  if (v == null) return null;
  if (!isObj(x)) return { base: null, finish_minutes: null, ingredients: [], utensils: [], steps: [], from: "read", checked: false };
  const b = isObj(x.base) && typeof x.base.name === "string" && x.base.name.trim() ? { name: x.base.name.trim(), foods: strs(x.base.foods), minutes: mins(x.base.minutes) } : null;
  const steps = Array.isArray(x.steps) ? x.steps.filter(isObj).flatMap((s) => (typeof s.name === "string" && mins(s.minutes) !== null ? [{ name: s.name.trim(), minutes: mins(s.minutes)! }] : [])) : [];
  return { base: b, finish_minutes: mins(x.finish_minutes), ingredients: strs(x.ingredients), utensils: strs(x.utensils), steps, from: x.from === "family" ? "family" : "read", checked: x.checked === true };
}

/** Does a food sit among a dish's own (either word inside the other: "rice" and "idli rice"). */
const among = (food: string, foods: string[]) => { const f = norm(food); return foods.some((x) => { const y = norm(x); return !!f && !!y && (y.includes(f) || f.includes(y)); }); };
/** A dish's work as read, checked: a base none of whose foods is the dish's own (where the catalog knows them) is dropped; one
 *  all of whose foods are is `checked`. Its ingredients and utensils are kept as read (their minutes are believed below). */
export function checkedWork(dish: string, read: unknown): DishWork {
  const w = workIn(isObj(read) ? read : {})!;
  const own = (catalogIngredients(dish) ?? []).filter((i) => i.main).map((i) => i.name);
  if (w.base && own.length && w.base.foods.length && !w.base.foods.some((f) => among(f, own))) return { ...w, base: null, checked: false };
  return { ...w, checked: !!w.base && own.length > 0 && w.base.foods.length > 0 && w.base.foods.every((f) => among(f, own)) };
}

// ── Kept: each dish judged once, on the house's setup state (as the exceptions are), by its name's key ──

const stateOf = (db: Db): Record<string, unknown> => { try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s === "object" ? s : {}; } catch { return {}; } };
/** The dishes' work as judged before, by dish key. */
export function listDishWork(db: Db): Map<string, DishWork> {
  const v = stateOf(db).dish_work;
  return new Map(isObj(v) ? Object.entries(v).flatMap(([k, w]) => { const x = workIn(w); return x ? [[k, x] as const] : []; }) : []);
}
/** Dishes judged now, kept with the ones before (a dish judged again replaces its old judgement). */
export function saveDishWork(tx: Db, add: Map<string, DishWork>, by: string, changes: Change[]): void {
  if (!add.size) return;
  const h = getHouse(tx), state = stateOf(tx), had = isObj(state.dish_work) ? state.dish_work : {};
  tx.update(house_t).set({ setup_state: JSON.stringify({ ...state, dish_work: { ...had, ...Object.fromEntries(add) } }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house_t.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
}

// ── The family's own versions (the household layer's parts), over the read ──

let family = new Map<string, DishWork>();
/** The household's own dishes' work, by dish name: what each said of how it is made stands over the read. */
export function setFamilyParts(rows: { name: string; parts: unknown[] | null }[]): void {
  family = new Map(rows.flatMap((r) => { const w = r.parts?.length ? workIn(r.parts) : null; return w ? [[norm(r.name), { ...w, from: "family" as const }] as const] : []; }));
}
/** A dish's work: the family's own version, else the read's kept on its library row; null when none is known. */
export const workOf = (name: string, read: DishWork | null | undefined): DishWork | null => family.get(norm(name)) ?? read ?? null;

// ── The cook's work at a meal ──

/** A dish as the meal's work reads it: its work as known, and its minutes made alone by the usual estimate (`estimate`). */
export type WorkDish = { work: DishWork | null; estimate: number; extra: number };
/** Is a dish's read believed: it says something of its work, and made alone it comes to at least BELIEVED_SHARE of the usual. */
function believed(d: WorkDish): DishWork | null {
  const w = d.work;
  if (!w || (w.finish_minutes === null && !w.base?.minutes && !w.ingredients.length && !w.utensils.length)) return null;
  const alone = (w.base?.minutes ?? 0) + (w.finish_minutes ?? 0) + INGREDIENT_MINUTES * w.ingredients.length + UTENSIL_MINUTES * w.utensils.length;
  return alone >= BELIEVED_SHARE * d.estimate ? w : null;
}
/** A meal's minutes of work: each base made once (its dearest reading), each dish's own finishing, each ingredient prepared
 *  once and each utensil set up once across the dishes; a dish not read (or not believed) at its usual estimate, sharing
 *  nothing; a read dish never less than LEAST_MINUTES of its own. `extra`: a dish's own addition (a new dish takes longer). */
export function mealWork(ds: WorkDish[]): number {
  const bases = new Map<string, number>(), ingredients = new Set<string>(), utensils = new Set<string>();
  let total = 0;
  for (const d of ds) {
    const w = believed(d);
    if (!w) { total += d.estimate + d.extra; continue; }
    if (w.base) { const k = norm(w.base.name); bases.set(k, Math.max(bases.get(k) ?? 0, w.base.minutes ?? 0)); }
    total += Math.max(LEAST_MINUTES, w.finish_minutes ?? 0) + d.extra;
    for (const i of w.ingredients) ingredients.add(norm(i));
    for (const u of w.utensils) utensils.add(norm(u));
  }
  return total + [...bases.values()].reduce((n, m) => n + m, 0) + INGREDIENT_MINUTES * ingredients.size + UTENSIL_MINUTES * utensils.size;
}
/** Each dish's share of the meal's work it adds (0 to 1): the work with it less the work without it, against its work alone. */
export function addedShare(ds: WorkDish[]): number[] {
  const all = mealWork(ds);
  return ds.map((d, i) => { const alone = mealWork([d]); return alone ? Math.min(1, Math.max(0, (all - mealWork(ds.filter((_, j) => j !== i))) / alone)) : 0; });
}
/** A dish view's work, for the meal's sum. */
export const workDishOf = (d: Pick<DishView, "work">, estimate: number, extra: number): WorkDish => ({ work: d.work ?? null, estimate, extra });
