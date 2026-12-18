// The shared dish catalog (kinds.json), optional context only: the planner sees its dish names as ideas, and the pantry gets a
// planned dish's ingredient names when the catalog knows the dish. Planning never depends on it: the plan holds the dish names the
// model chose. Each catalog dish's numbers per unit and a man's usual portion are read once ahead of time
// (catalog-numbers.json, built by scripts/build-catalog-numbers.ts, from real recipes where catalog-recipes.json has them, else by
// the model): the numbers read takes them with no model call.
import catalogJson from "../kinds.json";
import numbersJson from "../catalog-numbers.json";
import { prepsOf, type PrepAhead } from "./types";
import type { Measure, Numbers } from "./nutrition";

type JsonItem = { name: string; aka?: string[]; ingredients?: { name: string; main?: boolean }[]; tier?: string; prep?: string | string[]; sub?: string };
type JsonKind = { name: string; aka?: string[]; staple?: boolean; ideas?: boolean; bare?: string; cuisines?: string[]; subs?: { name: string; cuisines?: string[] }[]; items: JsonItem[] };
const KINDS = (catalogJson as unknown as { kinds: JsonKind[] }).kinds;

/** A name as dishes are compared: lowercase letters and digits, single spaces. */
export const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const ITEMS = new Map<string, JsonItem>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!ITEMS.has(norm(n))) ITEMS.set(norm(n), it);

/** The regions a catalog dish is cooked in (its sub-kind's, else its kind's: kinds.json `cuisines`); [] for a dish it does not know. */
const CUISINES = new Map<string, string[]>();
for (const k of KINDS) for (const it of k.items) {
  const c = k.subs?.find((x) => x.name === it.sub)?.cuisines ?? k.cuisines ?? [];
  for (const n of [it.name, ...(it.aka ?? [])]) if (!CUISINES.has(norm(n))) CUISINES.set(norm(n), c);
}
export const cuisinesOf = (dish: string): string[] => CUISINES.get(norm(dish)) ?? [];

const STAPLES = new Set(KINDS.filter((k) => k.staple).flatMap((k) => [k.name, ...(k.aka ?? []), ...k.items.flatMap((it) => [it.name, ...(it.aka ?? [])])]).map(norm));
/** An everyday staple the catalog knows (roti, rice, curd and their kinds): it comes every day and is never a repeat. */
export const isStaple = (dish: string): boolean => STAPLES.has(norm(dish));

/** The ingredient names of a dish the catalog knows by this name; [] for one it does not. */
export const ingredientsOf = (dish: string): string[] => (ITEMS.get(norm(dish))?.ingredients ?? []).map((i) => i.name);

/** The main ingredients of a dish the catalog knows by this name ("Gajar matar": carrot, green peas); [] for one it does not. */
export const mainIngredientsOf = (dish: string): string[] => (ITEMS.get(norm(dish))?.ingredients ?? []).filter((i) => i.main).map((i) => i.name);

/** What a dish the catalog knows by this name (or aka) needs the night before (kinds.json `prep`: soak, ferment, set curd,
 *  marinate); null for a dish that needs nothing or one the catalog does not know. */
export const catalogPrep = (dish: string): PrepAhead[] => prepsOf(ITEMS.get(norm(dish))?.prep);
/** Every name of the catalog dish known by this name (or aka): its own first, then its other names; [] for one it does not know. */
export const catalogNamesOf = (dish: string): string[] => { const it = ITEMS.get(norm(dish)); return it ? [it.name, ...(it.aka ?? [])] : []; };
/** A catalog kind's part of a meal (kinds.json `part`: staple, main, side, complete, sweet, snack, drink); null for no such kind. */
export const kindPartOf = (kind: string): string | null => (KINDS.find((k) => k.name === kind) as { part?: string } | undefined)?.part ?? null;
/** Whether the catalog knows a dish by this name (or aka). */
export const inCatalog = (dish: string): boolean => ITEMS.has(norm(dish));

/** A catalog dish's numbers (catalog-numbers.json): its unit, where they are from (`recipes`: summed from real recipes,
 *  catalog-recipes.json, the audit trail; `model`: the numbers read, the dishes a later live recipe search reads), its numbers per
 *  unit, its main ingredients per unit in raw grams with where each one's values are from, and `man`: a man's usual count of units
 *  at one home meal (owner, 16 Dec: the one portion a dish holds; everyone else's is their stage's share of it, stages.ts). */
export type CatalogNumbers = { unit: Measure; source: "recipes" | "model"; per: Numbers; ingredients: { name: string; grams: number; source: string }[]; man: number };
const NUMBERS = (numbersJson as unknown as { dishes: Record<string, CatalogNumbers> }).dishes;
/** The numbers of the dish the catalog knows by this name (or aka); null for a dish it does not know or has no numbers for. */
/** The dish its kind's bare name means (kinds.json `bare`, else the kind's first dish): a plan's "Dosa" is "Plain dosa", its
 *  "Poha" "Kanda poha" (live run 5: a bare kind name missed the catalog's numbers). */
const BARE = new Map<string, JsonItem>();
for (const k of KINDS) { const it = k.items.find((i) => k.bare && norm(i.name) === norm(k.bare)) ?? k.items[0]; if (it) BARE.set(k.name, it); }
/** The catalog's numbers of a dish by its name or aka, else, a bare kind name, of the dish that name means. */
export const catalogNumbers = (dish: string): CatalogNumbers | null => {
  const k = kindNamed(dish);
  const it = ITEMS.get(norm(dish)) ?? (k ? BARE.get(k) : undefined);
  return (it && NUMBERS[it.name]) ?? null;
};
/** Every catalog dish with numbers, with its kind (for the revise's list of dishes rich in a nutrient). A recognised-only kind
 *  (`ideas: false`: Milk and tea) is left out unless `all`: its dishes are never offered, only read when the family names one. */
export const catalogDishNumbers = (o: { all?: boolean } = {}): { dish: string; kind: string; numbers: CatalogNumbers }[] =>
  KINDS.filter((k) => o.all || k.ideas !== false)
    .flatMap((k) => k.items.filter((it) => NUMBERS[it.name]).map((it) => ({ dish: it.name, kind: k.name, numbers: NUMBERS[it.name] })));
/** What a planned dish needs the night before: the catalog's word when it knows the dish (its "nothing" included), else what
 *  the plan step marked (`tagged`, plan.ts prep_ahead), else nothing. */
export const prepFor = (dish: string, tagged?: Readonly<Record<string, readonly PrepAhead[]>> | null): PrepAhead[] => {
  if (inCatalog(dish)) return catalogPrep(dish);
  return prepsOf(tagged ? Object.entries(tagged).find(([d]) => norm(d) === norm(dish))?.[1] : undefined);
};

/** What is soaked or marinated for a dish the catalog knows (its main ingredients, the tomato, coconut, potato, butter and
 *  cream it is cooked with left out): "rajma" for Rajma chawal, "chicken" for Chicken tikka; null when it does not know. */
const NOT_SOAKED = new Set(["tomato", "coconut", "potato", "butter", "cream", "curd", "onion"]);
export const prepWhat = (dish: string): string | null => {
  const mains = mainIngredientsOf(dish).filter((x) => !NOT_SOAKED.has(norm(x)));
  if (!mains.length) return null;
  return mains.length === 1 ? mains[0] : `${mains.slice(0, -1).join(", ")} and ${mains[mains.length - 1]}`;
};

/** Dish ideas by kind, one line a kind (rare ones and recognised-only kinds left out), for the planner's prompt. */
export const IDEAS_TEXT = KINDS.filter((k) => k.ideas !== false).map((k) => `${k.name}: ${k.items.filter((i) => i.tier !== "rare").map((i) => i.name).join("; ")}`).join("\n");

// A kind's alias that is also a food the catalog's dishes are made with ("paneer" on a kind of curry) names that food, never the
// whole kind: "don't give him paneer" keeps paneer off his plate, not every curry. A kind's own name still names the kind.
const FOODS = new Set(KINDS.flatMap((k) => k.items.flatMap((it) => (it.ingredients ?? []).map((i) => norm(i.name)))));
const KIND_BY_NAME = new Map<string, string>();
for (const k of KINDS) for (const n of [k.name, ...(k.aka ?? []).filter((a) => !FOODS.has(norm(a)))]) if (!KIND_BY_NAME.has(norm(n))) KIND_BY_NAME.set(norm(n), k.name);
const KIND_OF_ITEM = new Map<string, string>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!KIND_OF_ITEM.has(norm(n))) KIND_OF_ITEM.set(norm(n), k.name);

/** The kind whose name or aka is this word, else null. */
export const kindNamed = (word: string): string | null => KIND_BY_NAME.get(norm(word)) ?? null;
/** The kind holding the catalog item of this name (or aka), else null. */
export const kindOf = (dish: string): string | null => KIND_OF_ITEM.get(norm(dish)) ?? null;
