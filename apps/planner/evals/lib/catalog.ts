// The dish-kinds catalog as the evals read it: server/kinds.json imported as DATA (no server code), with the eval's own way of
// placing a dish name in it. Kinds are the catalog's by definition, so the data is shared with the app; the matching is not
// (a bug in the app's matchDish must not be graded by itself). Used by the scorers (no_new_kind, no_early_repeat, real_dish,
// templates) and by truth-setup.ts to load TRUTH's library with kinds.
import catalogJson from "../../server/kinds.json";

type CItem = { name: string; aka?: string[]; cuisines?: string[]; sub: string; suggest: boolean; regional?: boolean; contains: string[]; contains_main?: string[] };
type CSub = { name: string; aka: string[]; cuisines: string[] };
type CKind = { name: string; aka: string[]; cuisines: string[]; staple: boolean; part: string; diet: string; subs: CSub[]; items: CItem[] };
const CAT = catalogJson as unknown as { kinds: CKind[] };

/** Words as the catalog is matched: lowercase letters and digits, single spaces. */
export const cnorm = (s: string): string => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const singular = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
const key = (s: string) => cnorm(s).split(" ").map(singular).join(" ");

export const catalogKindNamed = (name: string): CKind | null => CAT.kinds.find((k) => cnorm(k.name) === cnorm(name)) ?? null;
/** A staple kind (Roti, Rice, Curd, Bhakri, Mudde): its item comes every time, never rotated. */
export const isStapleKind = (kind: string | null | undefined): boolean => !!kind && !!catalogKindNamed(kind)?.staple;
/** Kinds that are a meat, fish or egg dish. */
const PROTEIN = new Set(CAT.kinds.filter((k) => k.diet === "nonveg" || k.diet === "egg").map((k) => k.name));
/** The kinds whose own words are not a dish (owner, 25 Nov: "Sabzi", "Dal", "Curry", "Poriyal"): the coarse lunch and dinner
 *  kinds with sub-kinds (Dal, Rice curry, Sabzi, Gravy, Egg, Chicken, Mutton, Fish & seafood). A breakfast dish family
 *  ("Idli", "Upma"), a whole-plate kind ("Khichdi") and a staple ("Rice", "Roti") are dishes by their own word. */
const COARSE = new Set(CAT.kinds.filter((k) => k.part === "main" && k.subs.length > 1).map((k) => k.name));

export type KindHit = { kind: string; sub: string | null; item: string | null; by: "item" | "sub" | "kind" };
type Entry = { words: string; hit: KindHit };

const entries: Entry[] = [];
for (const k of CAT.kinds) {
  for (const w of [k.name, ...k.aka]) entries.push({ words: key(w), hit: { kind: k.name, sub: null, item: null, by: "kind" } });
  if (k.subs.length > 1) for (const sb of k.subs) for (const w of [...sb.name.split("/"), sb.name, ...sb.aka]) entries.push({ words: key(w), hit: { kind: k.name, sub: sb.name, item: null, by: "sub" } });
  for (const it of k.items) for (const w of [it.name, ...(it.aka ?? [])]) entries.push({ words: key(w), hit: { kind: k.name, sub: it.sub, item: it.name, by: "item" } });
}

/** One place for a set of hits: one kind (and one sub-kind / item where they agree), else null. */
function one(hits: KindHit[]): KindHit | null {
  if (new Set(hits.map((h) => h.kind)).size !== 1) return null;
  const subs = new Set(hits.map((h) => h.sub)), items = new Set(hits.map((h) => h.item));
  return { kind: hits[0].kind, sub: subs.size === 1 ? hits[0].sub : null, item: items.size === 1 ? hits[0].item : null, by: hits[0].by };
}

/** Where a dish name sits in the catalog. The whole name first (an item, then a sub-kind, then a kind, by name or other name);
 *  else the longest catalog names held in it as whole words ("Bhindi sabzi" → Sabzi, "Rui fish curry" → Fish & seafood).
 *  When those name more than one kind: a meat, fish or egg kind wins (the protein makes the dish: "Chicken rassa"), then a
 *  non-staple one (the dish, not its rice: "Kadhi chawal"), then items before sub-kinds before kinds. Still more than one
 *  kind: null (unmapped). */
export function kindOf(name: string): KindHit | null {
  // Words after "with", "stuffed with" or "inside" are a filling, never the dish's kind ("Paratha with egg" is a Paratha): the kind
  // is read from the words before them when those place, else from the whole name as before.
  const head = name.replace(/\s+(?:stuffed\s+)?with\s+.*$/i, "").replace(/\s+(?:stuffed\s+)?inside\b.*$/i, "").replace(/\s+stuffed$/i, "").trim();
  if (head && head !== name.trim()) { const hit = kindOf(head); if (hit) return hit; }
  const n = key(name);
  if (!n) return null;
  // The same words in another order ("Methi malai matar" for "Methi matar malai") are the same name.
  const bag = (w: string) => w.split(" ").sort().join(" ");
  for (const same of [(w: string) => w === n, (w: string) => bag(w) === bag(n)]) for (const lv of ["item", "sub", "kind"] as const) {
    const hit = one(entries.filter((e) => e.hit.by === lv && same(e.words)).map((e) => e.hit));
    if (hit) return hit;
  }
  const padded = ` ${n} `;
  const inside = entries.filter((e) => e.words && padded.includes(` ${e.words} `));
  const len = Math.max(0, ...inside.map((e) => e.words.split(" ").length));
  const all = inside.filter((e) => e.words.split(" ").length === len).map((e) => e.hit);
  if (!all.length) return null;
  // Narrowed first to a protein, then to non-staples; a narrowing that leaves no single place is dropped ("Dry sabji": "dry"
  // is a chicken and a mutton sub-kind's word, "sabji" the Sabzi kind's).
  const protein = all.filter((h) => PROTEIN.has(h.kind)), dish = all.filter((h) => !isStapleKind(h.kind));
  for (const hits of [protein, dish.filter((h) => protein.includes(h) || !protein.length), dish, all]) {
    if (!hits.length) continue;
    for (const lv of ["item", "sub", "kind"] as const) {
      const hit = one(hits.filter((h) => h.by === lv));
      // A name that holds an item is a variant of it, not the item: its kind and sub-kind only.
      if (hit) return { ...hit, item: null, by: lv === "kind" ? "kind" : "sub" };
    }
  }
  return null;
}

/** The items of a kind (one sub-kind of it, when given) a plan may fill a category part with: its `suggest` items that are not
 *  regional, with their contains. */
export const kindItems = (kind: string, sub?: string | null): { name: string; contains: string[] }[] =>
  (catalogKindNamed(kind)?.items ?? []).filter((it) => it.suggest && !it.regional && (!sub || cnorm(it.sub) === cnorm(sub))).map((it) => ({ name: it.name, contains: it.contains }));

/** The whole name is only a coarse kind's or one of its sub-kinds' words, and no item's: not a dish. */
export function isBareKindWord(name: string): boolean {
  const n = key(name);
  if (!n) return false;
  const exact = entries.filter((e) => e.words === n);
  return exact.length > 0 && !exact.some((e) => e.hit.by === "item") && exact.every((e) => COARSE.has(e.hit.kind));
}

/** The whole name is a kind's or sub-kind's own word (any kind: "Pasta", "Uthappam", "Sambar"), and no item's: a category
 *  word, never a named dish that only holds one ("Egg paratha roll", "Rasam rice"). */
export function isKindWord(name: string): boolean {
  const n = key(name);
  if (!n) return false;
  const exact = entries.filter((e) => e.words === n);
  return exact.length > 0 && !exact.some((e) => e.hit.by === "item");
}

/** The catalog's cuisine words. */
export const CUISINES: string[] = [...new Set(CAT.kinds.flatMap((k) => [...k.cuisines, ...k.subs.flatMap((s) => s.cuisines), ...k.items.flatMap((i) => i.cuisines ?? [])]))].sort();

/** The tags of a catalog item's MAIN ingredients (decided 21: a dish is not someone's only when a main ingredient breaks their
 *  rule; a leave-out-able one is a "make without" note). By the item's own name or other names only; null when the dish is not
 *  a catalog item (then nothing is known about which of its ingredients can be left out). */
export function mainTagsOf(name: string): string[] | null {
  const n = cnorm(name);
  for (const k of CAT.kinds) for (const it of k.items) if ([it.name, ...(it.aka ?? [])].some((w) => cnorm(w) === n)) return it.contains_main ?? null;
  return null;
}
