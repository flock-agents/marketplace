// What a dish contains, for the hard "no X" check (owner, 9 Dec: "I thought we are maintaining a catalog with dish & ingredient
// list."). The first that knows wins: the family's own words about the dish (kept on its library row with their quote), the
// catalog's ingredients (kinds.json), then a model's list, read once for a dish neither knows, in one batched call a plan run
// (loop.ts), and kept on the dish's row (dishBook.ts). A "no X" breaks a plate when the dish's name has X, or what it contains
// does: an ingredient word, or a food group from code's small fixed list. No link is ever fetched.
import type { Ask, Asked } from "./ask";
import { norm } from "./catalog";

/** A plain word of a dish or need, singular ("eggs" to "egg", "tomatoes" to "tomato", "berries" to "berry"); a hyphenated word
 *  ("egg-free") stays one word. */
export const word = (w: string): string => w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && w.endsWith("oes") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
export const words = (t: string): string[] => t.toLowerCase().replace(/[^a-z0-9\s-]+/g, " ").split(/\s+/).filter(Boolean).map(word);

/** Whether a dish's name (or an ingredient's) has these words in a row, not as "X-free", "no X", "without X" or "X free / less". */
export const dishHas = (dish: string, food: readonly string[]): boolean => {
  const w = words(dish);
  for (let i = 0; i + food.length <= w.length; i++) {
    if (!food.every((f, j) => w[i + j] === f)) continue;
    const before = w[i - 1], after = w[i + food.length];
    if (before === "no" || before === "without" || before === "sans" || after === "free" || after === "less" || after === "substitute") continue;
    return true;
  }
  return false;
};

/** The food groups code owns, each with the words that put a dish in it (an ingredient word or the group's own). Small on
 *  purpose: no synonyms engine. A "no X" whose X is a group word or a member word matches. */
const FISH = ["fish", "pomfret", "rohu", "hilsa", "bombil", "salmon", "tuna", "mackerel", "sardine", "surmai", "bangda", "seer", "katla", "tilapia", "anchovy"];
export const FOOD_GROUPS: Readonly<Record<string, readonly string[]>> = {
  egg: ["egg", "omelette", "anda"],
  meat: ["meat", "chicken", "mutton", "lamb", "goat", "pork", "beef", "bacon", "ham", "sausage", "keema", "salami"],
  chicken: ["chicken"],
  mutton: ["mutton", "lamb", "goat"],
  pork: ["pork", "bacon", "ham"],
  beef: ["beef"],
  fish: FISH,
  seafood: [...FISH, "seafood", "prawn", "shrimp", "crab", "lobster", "squid", "clam", "mussel", "oyster"],
  // A hard "no nuts" errs toward keeping food off the plate: peanuts count as nuts; "no peanuts" stays peanut only.
  nuts: ["nut", "cashew", "kaju", "almond", "badam", "walnut", "pistachio", "pista", "hazelnut", "pecan", "macadamia", "dry fruit", "peanut", "groundnut"],
  peanut: ["peanut", "groundnut"],
  dairy: ["dairy", "milk", "curd", "dahi", "yogurt", "yoghurt", "paneer", "cheese", "butter", "ghee", "cream", "buttermilk", "khoa", "khoya", "malai", "chhena", "lassi"],
  gluten: ["gluten", "wheat", "atta", "maida", "sooji", "semolina", "bread", "pav", "bun", "noodle", "pasta", "macaroni", "vermicelli", "semiya", "breadcrumb", "barley", "dalia", "seitan"],
  onion: ["onion", "shallot"],
  garlic: ["garlic"],
  mushroom: ["mushroom"],
};
/** Ingredients whose word looks like a member but is not in the group (coconut milk is no dairy, rice noodles no gluten). */
const NOT_IN: Readonly<Record<string, readonly string[]>> = {
  dairy: ["coconut milk", "almond milk", "soy milk", "oat milk", "peanut butter", "cocoa butter", "coconut cream"],
  gluten: ["rice noodle", "rice vermicelli", "rice semiya", "gluten free"],
};
export const GROUP_NAMES = Object.keys(FOOD_GROUPS);

/** Food words code knows: the food groups and their members, and common ingredients and foods families keep off (singular, as
 *  `words` gives them). What a family's words name outside it is never taken for a food (suggest.ts search, cycle.ts
 *  contentsInWords). */
export const KNOWN_FOODS: ReadonlySet<string> = new Set([...Object.keys(FOOD_GROUPS), ...Object.values(FOOD_GROUPS).flat(),
  "sugar", "jaggery", "honey", "salt", "potato", "aloo", "brinjal", "baingan", "eggplant", "tomato", "rice", "soy", "soya", "tofu", "sesame", "coconut",
  "corn", "maize", "chilli", "chili", "spice", "spicy", "oil", "fried", "sweet", "dessert", "banana", "mango", "jackfruit", "pumpkin", "cauliflower",
  "cabbage", "pea", "rajma", "chana", "chickpea", "dal", "lentil", "bean", "carrot", "beetroot", "radish", "okra", "bhindi", "spinach", "palak", "maida",
  "fruit", "caffeine", "coffee", "tea", "chocolate", "alcohol", "wine", "beer", "mustard", "fenugreek", "methi", "yeast", "vinegar", "sprout", "root",
  "vegetable", "besan", "gram flour", "oat", "millet", "ragi", "jowar", "bajra", "quinoa", "flax", "chia", "seed", "raisin",
  "date", "capsicum", "ginger", "lemon", "tamarind", "cumin", "drumstick", "moong", "toor", "urad", "masoor", "egg white", "jaggery",
  "cashew nut", "nut", "soy chunk", "soya chunk", "red meat", "white rice", "refined flour", "processed food", "junk food", "fried food", "deep fried"].map((w) => words(w).join(" ")));


/** The food groups these contents put a dish in. */
export function groupsOf(entries: readonly string[]): string[] {
  return GROUP_NAMES.filter((g) => entries.some((e) => !(NOT_IN[g] ?? []).some((x) => dishHas(e, words(x)))
    && FOOD_GROUPS[g].some((m) => dishHas(e, words(m)))));
}

/** Whether what a dish contains has a "no X" food (as forbiddenBy reads it: words, singular): an ingredient word, or a food group
 *  ("nut" from "no nuts" matches cashews through the nuts group). */
export const containsFood = (entries: readonly string[], food: readonly string[]): boolean =>
  [...entries, ...groupsOf(entries)].some((e) => dishHas(e, food));

/** Where what a dish contains is kept, and read from: the dish book (dishBook.ts contentsBook). `of`: what is known (the
 *  family's words, else the catalog's, else a model's), null for a dish none knows; `keep`: a model's lists, at the meal planned. */
export type ContentsBook = { of: (dish: string) => string[] | null; keep: (read: ContentsRead[]) => void };
/** `theirs`: the dish is in the family's own words (loop.ts familyWorded), so a row made for it is theirs (round 4). */
export type ContentsRead = { dish: string; meal: string; contains: string[]; theirs?: boolean };

export const CONTENTS_SYSTEM = `You say what Indian home dishes contain, for a meal planner that keeps foods off the plates of people who
can't eat them (an allergy, a diet, a fast). For each dish name given, answer:
- ingredients: its main ingredients as the dish is usually cooked in an Indian home, short plain English names, singular ("rice",
  "egg", "onion", "cashew", "ghee"), at most 12. What its name says it has ("Egg Satti Soru": egg) is always there.
- groups: which of these food groups it has as usually cooked, also as a small part (cashews on top, ghee in the tadka, egg in
  the batter): ${GROUP_NAMES.join(", ")}. Only groups from this list; one that only some cooks add is left out.
Answer every dish given, by the name given. A name you do not know: your best reading of what the name says.`;

export const CONTENTS_SCHEMA = { type: "object", properties: { dishes: { type: "array", items: { type: "object", properties: {
  dish: { type: "string" }, ingredients: { type: "array", items: { type: "string" } }, groups: { type: "array", items: { type: "string", enum: GROUP_NAMES } } },
  required: ["dish", "ingredients", "groups"] } } }, required: ["dishes"] };

/** One batched call: what these dishes contain, by the names asked (a name the model sent back that was not asked is left out). */
export async function readContents(ask: Ask, dishes: readonly string[]): Promise<Asked<{ dish: string; contains: string[] }[]>> {
  const r = await ask<{ dishes?: { dish?: unknown; ingredients?: unknown; groups?: unknown }[] }>("contents",
    { system: CONTENTS_SYSTEM, user: `Dishes (JSON):\n${JSON.stringify(dishes)}`, schema: CONTENTS_SCHEMA });
  if (!r.ok) return r;
  const byName = new Map(dishes.map((d) => [norm(d), d]));
  const out = new Map<string, string[]>();
  for (const x of Array.isArray(r.json?.dishes) ? r.json.dishes : []) {
    const dish = byName.get(norm(String(x?.dish ?? "")));
    if (!dish || out.has(dish)) continue;
    const list = (v: unknown) => (Array.isArray(v) ? v : []).map((s) => String(s ?? "").trim().toLowerCase()).filter(Boolean);
    out.set(dish, [...new Set([...list(x.ingredients), ...list(x.groups).filter((g) => g in FOOD_GROUPS)])]);
  }
  return { ok: true, json: [...out].map(([dish, contains]) => ({ dish, contains })) };
}

/** Words that only point at a dish ("our dal", "the dal"), never part of its name. */
// Pointer and filler words a dish is said with ("the lemon one", "the moong wala please"): never part of its name.
const POINTERS = new Set(["our", "the", "my", "your", "his", "her", "their", "this", "that", "a", "one", "wala", "wali", "wale", "please", "pls", "plz", "just", "kind", "type", "dish"]);
export type DishSaid = { dish: string } | { none: true } | { several: string[] };
/** The family's dish a correction names (owner, 15 Dec: "our dal has paneer" is about the plan's "Moong dal"): a dish of that
 *  very name; else those whose name holds every word said (`synonyms`: a staple's general word matches its other words too,
 *  "dal" in "Moong daal"), the plan's dishes first, then the dish book's. Exactly one: it. None, or several on the first list
 *  with any: nothing is kept (the caller says so). */
export function dishSaid(said: string, planned: readonly string[], book: readonly string[], synonyms: (w: string) => readonly string[] = (w) => [w]): DishSaid {
  const asSaid = words(said).filter((w) => !POINTERS.has(w));
  if (!asSaid.length) return { none: true };
  const key = (d: string) => words(d).join(" ");
  const uniq = (xs: readonly string[]) => [...new Map(xs.filter((x) => x.trim()).map((x) => [key(x), x.trim()])).values()];
  // The plan the family sees comes first: its dish of that very name, then its one dish holding the words ("our dal" is the
  // plan's Moong dal even when the book keeps an old generic "Dal" row), then the book the same way.
  const fits = (d: string) => asSaid.every((w) => synonyms(w).some((s) => dishHas(d, words(s))));
  for (const list of [uniq(planned), uniq(book)]) {
    const exact = list.find((d) => key(d) === asSaid.join(" "));
    if (exact) return { dish: exact };
    const found = list.filter(fits);
    if (found.length === 1) return { dish: found[0] };
    if (found.length > 1) return { several: found };
  }
  return { none: true };
}
