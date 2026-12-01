// A dish type is never a dish (owner, round 15): "Sabzi", "Usual sabji", "Dal", "Curry", "Salad", "Fruit", "Bread", "Rice
// dish", "Snack" name what kind of dish goes on the plate, never one to cook. Which words are a type is the catalog's data (its
// kinds, sub-kinds, items, ingredients, regional words and meals) with the household's own layer over it, never a word list:
//   - a catalog item (shared or the household's) is a dish;
//   - a kind's word alone (or its own sub-kind's, named as the kind: "Sabzi", "Dal") is a type, unless the kind is a dish
//     complete in itself (Poha, Upma, Pasta: the catalog's `part`), the word means one dish (its bare dish: "dosa" is Plain
//     dosa) or is a staple's (Rice, Roti: the everyday item); a sub-kind of its own name ("Sambar", "Kadhi", "Fish fry") is
//     the family's dish of it;
//   - a regional word alone ("curry") is a type, read in the family's context;
//   - a meal's name alone ("snack") is a type;
//   - one ingredient alone ("bread") is a food, never a dish to cook, unless the family keeps it as a dish of theirs (their
//     library row: "dry fruits" in a box);
//   - a kind's word with words the catalog does not know and no food of its own ("usual sabji", "rice dish") is only a hint
//     (typeHint): the model decides (checkTypeHints), since a family's own "shepu sabzi" looks the same to the catalog;
//   - a saved name of foods alone that the catalog knows as no dish ("aloo", "beans" saved as a lunch's sabzi; "dry fruits" in
//     a box) is a hint too: the model decides from the meal and the kind it was saved under (a kind of dish of that food, or
//     a food eaten as it is);
//   - a meal's plate words the model judged a kind ("aloo" on the lunch's sabzi) name a type there (typesOf).
// The plan fills a type with a real dish (the family's own of that kind, else the catalog's); the 4.6 migration moves a saved
// type row onto its meal's plates as their words (migrateTypeRows), so it is filled, never planned.
import { tierOf } from "./modelTiers";
import { CATALOG, catalogItem, catalogKind, bareDish, isKindPart, isItemsPart, layerVersion, matchDish, norm, regionalWordOf, type KindPart, type MealTemplate, type TemplatePart } from "./kinds";
import { listLibrary, listSlots, removeLibrary, upsertSlot, type Change, type LibraryDish, type Slot } from "./slotStore";
import { dishKey } from "./dishText";
import type { ModelRequest, ModelResult } from "./model";
import { addHouseholdDish } from "./householdCatalog";
import type { Db } from "./family";
import { ruleImpact } from "./ruleImpact";

/** Where a type sits in the catalog: its kind and sub-kind; null for a meal's name ("snack"), which has none. */
export type TypePlace = { kind: string; sub: string | null } | null;

type Vocab = { version: number; food: Set<string>; ingredients: Set<string>; meals: Set<string> };
let vocab: Vocab | null = null;
/** The catalog's words: the foods its items are named with (beside kind and sub-kind words), its ingredients, its meals. */
function vocabOf(): Vocab {
  if (vocab && vocab.version === layerVersion()) return vocab;
  const kindWords = new Set(CATALOG.kinds.flatMap((k) => [k.name, ...k.aka, ...k.subs.flatMap((s) => [...s.name.split("/"), ...s.aka])]).flatMap((w) => norm(w).split(" ")));
  const items = CATALOG.kinds.flatMap((k) => k.items.flatMap((i) => [i.name, ...(i.aka ?? [])]));
  const food = new Set(items.flatMap((n) => norm(n).split(" ")).filter((w) => w && !kindWords.has(w)));
  const ingredients = new Set(Object.keys(CATALOG.ingredients ?? {}).map(norm));
  for (const i of ingredients) for (const w of i.split(" ")) food.add(w);
  const meals = new Set([...CATALOG.kinds.flatMap((k) => k.meals), ...(CATALOG.plates ?? []).map((p) => p.meal)].map(norm));
  vocab = { version: layerVersion(), food, ingredients, meals };
  return vocab;
}
const singular = (w: string) => (w.endsWith("s") && w.length > 3 ? w.slice(0, -1) : w);

/** Does a kind or sub-kind word name a type: the kind's own word (or its one sub-kind's), not complete in itself, with no bare
 *  dish. A staple's word is a type only beside words that make it one ("rice dish"): `staple` says so. */
function typeWord(m: { kind: string; sub: string | null; by: string }): boolean {
  const k = catalogKind(m.kind);
  if (!k || k.part === "complete" || bareDish(m.kind, m.by === "sub" ? m.sub : null)) return false;
  return m.by === "kind" || k.subs.length <= 1 || (!!m.sub && norm(m.sub) === norm(k.name));
}

/** A kind's word in a name, as the catalog places it (a kind, sub-kind or regional word, one word or two together). */
function typeWordIn(words: string[], anyKind = false): { at: number; len: number; place: TypePlace; staple: boolean } | null {
  for (const len of [2, 1]) for (let at = 0; at + len <= words.length; at++) {
    const w = words.slice(at, at + len).join(" ");
    if (regionalWordOf(w)) return { at, len, place: null, staple: false };
    const m = matchDish(w);
    if (!m || m.by === "item") continue;
    const staple = !!catalogKind(m.kind)?.staple;
    if (!staple && !anyKind && !typeWord(m)) continue;
    return { at, len, place: { kind: m.kind, sub: m.sub }, staple };
  }
  return null;
}

/** Is a planned name a dish type, not a dish (the catalog's data decides; see the head of this file). `own`: the family keeps
 *  it as a dish of theirs (a library row they named). */
export function isDishType(name: string, own = false): boolean {
  return typeOf(name, own) !== undefined;
}
/** A type's place (undefined: a dish). */
export function typeOf(name: string, own = false): TypePlace | undefined {
  const n = norm(name);
  if (!n || catalogItem(name)) return undefined;
  const v = vocabOf();
  if (regionalWordOf(name)) return null;
  const m = matchDish(name);
  if (m) {
    if (m.by === "item") return undefined;
    if (catalogKind(m.kind)?.staple || !typeWord(m)) return undefined;
    return { kind: m.kind, sub: m.by === "sub" ? m.sub : null };
  }
  if (v.meals.has(n) || v.meals.has(singular(n))) return null;
  if (v.ingredients.has(n) || v.ingredients.has(singular(n))) return own ? undefined : null;
  return undefined;
}

/** A name that may be a type, for the model to decide (owner, round 15: a word match is a hint, never the decision): a kind's
 *  word beside words the catalog does not know and no food of its own ("usual sabji", "rice dish", "chilla type things"; but
 *  also a family's own "shepu sabzi"). Its place, or undefined when it is no such name. */
export function typeHint(name: string): TypePlace | undefined {
  const n = norm(name);
  if (!n || typeOf(name, true) !== undefined || catalogItem(name) || matchDish(name)) return undefined;
  const v = vocabOf();
  const words = n.split(" ");
  const t = typeWordIn(words, true);
  // Foods alone, no dish the catalog knows ("aloo", "beans"): the model decides from the meal and kind it was saved under.
  if (!t) return words.every((w) => v.food.has(w) || v.food.has(singular(w))) ? null : undefined;
  const rest = words.filter((_, i) => i < t.at || i >= t.at + t.len);
  // A word of food beside it ("methi sabzi", "curd rice", "rasam rice": another dish's word) makes it a dish; only words the
  // catalog does not know make it a type. A food of its own with such words is a dish ("boiled chicken"); a staple's word is
  // not ("rice dish").
  const typeWord1 = (w: string) => { const x = typeWordIn([w]); return !!x && !x.staple; };
  const foodWord = (w: string) => v.food.has(w) || v.food.has(singular(w)) || (!!matchDish(w) && !typeWord1(w)) || (!!typeWordIn([w])?.staple);
  if (!rest.length || rest.some(foodWord)) return undefined;
  const said = words.slice(t.at, t.at + t.len).join(" ");
  if (!t.staple && (v.ingredients.has(said) || v.ingredients.has(singular(said)))) return undefined;
  return t.place;
}

/** A plate part that names a type as a dish ("Usual sabji" as its dish, or among its items) made that type with the family's
 *  words. Parts that name none are as they were. */
function partsWithType(parts: TemplatePart[], name: string, place: NonNullable<TypePlace>): { parts: TemplatePart[]; changed: boolean } {
  const word = name.trim().toLowerCase();
  let changed = false;
  const out = parts.flatMap((p): TemplatePart[] => {
    if (isKindPart(p) && p.dish && norm(p.dish) === norm(name)) { changed = true; const { dish: _d, ...rest } = p; return [{ ...rest, words: rest.words ?? word }]; }
    if (isItemsPart(p) && p.items.some((x) => norm(x) === norm(name))) {
      changed = true;
      const items = p.items.filter((x) => norm(x) !== norm(name));
      const kindPart: KindPart = { kind: place.kind, ...(place.sub && catalogKind(place.kind)!.subs.length > 1 ? { sub: place.sub } : {}), words: word };
      return [...(items.length ? [{ ...p, items }] : []), kindPart];
    }
    return [p];
  });
  return { parts: out, changed };
}

/** What migrateTypeRows did, for its log line. */
export type TypeLog = { rows: number; held: number; parts: number; kept: string[] };

/** A saved dish row that is a type ("Usual sabji") becomes its meal's plates' words for that kind (each part of its kind, and
 *  each part that named it as a dish), with its days and how often on those plates; the row leaves the library once a plate
 *  holds it. One no plate can hold stays, never planned as a dish (fillWeek skips types). Idempotent; silent (logs only). */
export function migrateTypeRows(tx: Db, by: string, changes: Change[], kinds: ReadonlySet<string> = new Set()): TypeLog {
  const log: TypeLog = { rows: 0, held: 0, parts: 0, kept: [] };
  const slots = listSlots(tx, { all: true });
  const isType = (x: LibraryDish) => !x.catalog_item && (isDishType(x.name, true) || (kinds.has(x.key) && typeHint(x.name) !== undefined));
  for (const r of listLibrary(tx).filter(isType)) {
    log.rows++;
    const slot = slots.find((s) => norm(s.name) === norm(r.slot));
    const place = typeOf(r.name, true) ?? typeHint(r.name) ?? null;
    const kind = place?.kind ?? (r.kind && catalogKind(r.kind) ? r.kind : null);
    if (!slot || !kind) { log.kept.push(`${r.slot}: ${r.name}`); continue; }
    const where = { kind, sub: place?.sub ?? r.sub ?? null };
    let held = false;
    const templates: MealTemplate[] = (slot.templates ?? []).map((t) => {
      const named = partsWithType(t.parts, r.name, where);
      const word = r.name.trim().toLowerCase();
      const parts = named.parts.map((p) => {
        if (!isKindPart(p) || norm(p.kind) !== norm(kind) || (where.sub && p.sub && norm(p.sub) !== norm(where.sub))) return p;
        held = true;
        return (p.words ?? "").split(" or ").includes(word) ? p : { ...p, words: p.words ? `${p.words} or ${word}` : word };
      });
      if (!named.changed && parts.every((p, i) => p === t.parts[i])) return t;
      held = true;
      return { ...t, parts, ...(r.days?.length && !t.days?.length ? { days: r.days } : {}), ...(r.frequency && !t.share ? { share: r.frequency } : {}), ...(r.said && !t.said ? { said: r.said } : {}) };
    });
    if (!held) { log.kept.push(`${r.slot}: ${r.name}`); continue; }
    upsertSlot(tx, { name: slot.name, templates }, by, changes);
    slot.templates = templates;
    removeLibrary(tx, r.name, r.slot, by, changes);
    log.held++;
  }
  // A plate that names a type as a dish with no row of it (a dish of a plate part, or among its items) has it as that type.
  for (const slot of slots) {
    let changed = false;
    const templates = (slot.templates ?? []).map((t) => {
      const named = t.parts.flatMap((p) => (isItemsPart(p) ? p.items : isKindPart(p) && p.dish ? [p.dish] : [])).filter((n) => isDishType(n) && !!typeOf(n));
      let parts = t.parts;
      for (const n of named) { const r = partsWithType(parts, n, typeOf(n)!); if (r.changed) { parts = r.parts; changed = true; log.parts++; } }
      return parts === t.parts ? t : { ...t, parts };
    });
    if (changed) upsertSlot(tx, { name: slot.name, templates }, by, changes);
  }
  if (log.rows || log.parts) ruleImpact({ stage: "boot", rule: "dishType.migrateRows", quote: "4.5 -> 4.6", before: { rows: log.rows, parts: log.parts }, after: log, effect: "changed" });
  return log;
}

/** Is a library row one the plan may name as a dish: never a type. */
export const plannable = (r: Pick<LibraryDish, "name" | "catalog_item">): boolean => !!r.catalog_item || !isDishType(r.name, true);

// ── The model decides a hint ──

export const TYPE_CHECK_SYSTEM = `A family's meal planner saved these names as dishes they eat, each with the meal and the kind of dish it was saved
under. For each, say whether it names one real dish they cook or eat as it is ("dish": "shepu sabzi", "bisi bele bath", "rasam rice", "dry
fruits" in a box) or only what kind of dish goes on the plate, with no dish named ("kind": "usual sabji", "rice dish", "chilla type
things", "some curry"; a vegetable or food alone where a cooked dish of the kind goes, "aloo" saved as a lunch's sabzi: some sabzi of
it). A regional or family name you do not know is a dish. Answer JSON only.`;
export const TYPE_CHECK_SCHEMA = { type: "object", properties: { names: { type: "array", items: { type: "object", properties: { name: { type: "string" }, is: { type: "string", enum: ["dish", "kind"] } }, required: ["name", "is"] } } }, required: ["names"] };

/** The library rows only a hint calls a type, asked of the model once: a kind becomes its meal's plates' words (migrateTypeRows);
 *  a dish goes in the household's catalog layer as theirs, so it is never asked again. Each answer against the hint is logged. */
export async function checkTypeHints(rows: LibraryDish[], ask: (req: ModelRequest) => Promise<ModelResult>, apply: (kinds: Set<string>, dishes: LibraryDish[]) => void): Promise<ModelResult | null> {
  const hinted = rows.filter((r) => !r.catalog_item && typeHint(r.name) !== undefined);
  if (!hinted.length) return null;
  const r = await ask({ tier: tierOf("meal plan: dish or kind of dish"), task: "plan", purpose: "meal plan: dish or kind of dish", system: TYPE_CHECK_SYSTEM, schema: TYPE_CHECK_SCHEMA, maxTokens: 800,
    user: JSON.stringify({ names: [...new Map(hinted.map((x) => [norm(x.name), { name: x.name, meal: x.slot, kind: x.kind ?? null }])).values()] }) });
  if (!r.ok) return r;
  const said = new Map<string, string>(((r.json as { names?: { name?: unknown; is?: unknown }[] } | undefined)?.names ?? [])
    .filter((x) => typeof x.name === "string" && typeof x.is === "string").map((x) => [norm(x.name as string), x.is as string]));
  const kinds = new Set<string>(), dishes: LibraryDish[] = [];
  for (const row of hinted) {
    const is = said.get(norm(row.name));
    // Every decision logged; where the model and the hint disagree, it says so.
    ruleImpact({ stage: "plan", rule: is === "dish" ? "dishType.hint.disagreed" : "dishType.hint", quote: row.name, before: "hint: a kind of dish", after: `model: ${is ?? "no answer (kept as a dish)"}`,
      effect: is === "kind" ? "changed" : "added" });
    if (is === "kind") kinds.add(row.key);
    else if (is === "dish") dishes.push(row);
  }
  apply(kinds, dishes);
  return null;
}

/** A row the model called a dish, kept as the household's own dish (so the hint is settled): its kind and sub-kind as saved. */
export function keepAsDish(tx: Db, row: LibraryDish, by: string, changes: Change[]): void {
  const place = typeHint(row.name);
  addHouseholdDish(tx, { name: row.name, kind: row.kind ?? place?.kind ?? "", sub: row.sub ?? null, tags: row.contains }, by, changes);
}

/** The names that are dish types for a household: the catalog's (isDishType, a dish of theirs kept), and the words its meals'
 *  plates keep for a kind (a saved name the model judged a kind: "aloo" on the lunch's sabzi) that are no dish of theirs and no
 *  catalog dish. The plan gives each a real dish of its kind; the save point refuses one left (route/checks.ts). */
export function typesOf(slots: Pick<Slot, "templates">[], library: Pick<LibraryDish, "key" | "suggested">[]): { isType: (name: string) => boolean } {
  const words = new Set(slots.flatMap((s) => (s.templates ?? []).flatMap((t) => t.parts.flatMap((p) => (isKindPart(p) && !p.dish && p.words ? p.words.split(/\bor\b|,/).map(norm).filter(Boolean) : [])))));
  const own = (n: string) => library.some((r) => r.key === dishKey(n) && !r.suggested);
  return { isType: (n) => isDishType(n, own(n)) || (words.has(norm(n)) && !catalogItem(n) && !own(n)) };
}
