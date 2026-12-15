// The shared dish catalog (kinds.json), optional context only: the planner sees its dish names as ideas, and the pantry gets a
// planned dish's ingredient names when the catalog knows the dish. Planning never depends on it: the plan holds the dish names the
// model chose.
import catalogJson from "../kinds.json";
import { prepsOf, type PrepAhead } from "./types";

type JsonItem = { name: string; aka?: string[]; ingredients?: { name: string; main?: boolean }[]; tier?: string; prep?: string | string[] };
type JsonKind = { name: string; aka?: string[]; staple?: boolean; items: JsonItem[] };
const KINDS = (catalogJson as unknown as { kinds: JsonKind[] }).kinds;

/** A name as dishes are compared: lowercase letters and digits, single spaces. */
export const norm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();

const ITEMS = new Map<string, JsonItem>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!ITEMS.has(norm(n))) ITEMS.set(norm(n), it);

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
/** Whether the catalog knows a dish by this name (or aka). */
export const inCatalog = (dish: string): boolean => ITEMS.has(norm(dish));
const KIND_NAMES = new Set(KINDS.flatMap((k) => [k.name, ...(k.aka ?? [])]).map(norm));
const ITEM_KIND = new Map<string, string[]>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!ITEM_KIND.has(norm(n))) ITEM_KIND.set(norm(n), [k.name, ...(k.aka ?? [])].map(norm));
/** The catalog kinds a dish is of, by their names and akas: the kind of the item it is ("Aloo gobi": sabzi), and any kind named by
 *  a word of its name ("Corn chaat": chaat). For matching a planned dish to the kinds a family said they eat, never to the
 *  catalog alone. */
export const catalogKinds = (dish: string): string[] => {
  const w = norm(dish).split(" ").filter(Boolean);
  return [...new Set([...(ITEM_KIND.get(w.join(" ")) ?? []), ...w.flatMap((x) => (KIND_NAMES.has(x) ? [x] : KIND_NAMES.has(x.replace(/s$/, "")) ? [x.replace(/s$/, "")] : []))])];
};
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

/** Dish ideas by kind, one line a kind (rare ones left out), for the planner's prompt. */
export const IDEAS_TEXT = KINDS.map((k) => `${k.name}: ${k.items.filter((i) => i.tier !== "rare").map((i) => i.name).join("; ")}`).join("\n");

const KIND_BY_NAME = new Map<string, string>();
for (const k of KINDS) for (const n of [k.name, ...(k.aka ?? [])]) if (!KIND_BY_NAME.has(norm(n))) KIND_BY_NAME.set(norm(n), k.name);
const KIND_OF_ITEM = new Map<string, string>();
for (const k of KINDS) for (const it of k.items) for (const n of [it.name, ...(it.aka ?? [])]) if (!KIND_OF_ITEM.has(norm(n))) KIND_OF_ITEM.set(norm(n), k.name);

/** The kind whose name or aka is this word, else null. */
export const kindNamed = (word: string): string | null => KIND_BY_NAME.get(norm(word)) ?? null;
/** The kind holding the catalog item of this name (or aka), else null. */
export const kindOf = (dish: string): string | null => KIND_OF_ITEM.get(norm(dish)) ?? null;
