// What an ingredient holds per 100 g (owner, 16 Dec): the numbers read (numbers.ts) names each dish's main ingredients in raw
// grams, and code turns them into the dish's numbers. An ingredient's values come, in order, from the app's ingredient table (a
// known one costs nothing), the two bundled food tables, USDA FoodData Central and the Indian Nutrient Databank's ingredients
// (IFCT 2017 first: indb-foods.tsv; code finds the closest few of each by their words, one small model call picks the same food
// from either or none), a web search the model reads the values from, and last the model's own estimate. Each is saved once with
// where it came from. Code finds, sums and stores; the model judges which food is the same and reads the values.
import usdaText from "./usda-foods.tsv" with { type: "text" };
import indbText from "./indb-foods.tsv" with { type: "text" };
import type { Ask } from "./ask";
import { norm, type CatalogNumbers } from "./catalog";
import { NUTRIENTS, type Numbers } from "./nutrition";
import type { WebSearch } from "../model";

/** One ingredient's values per 100 g, and where they came from: `usda:<fdcId>`, `indb:<food code>`, `web:<url>` or `model`.
 *  `food`: the table's description or the page's title it was read from, when there is one. `at`: when it was saved. */
export type IngredientValue = { name: string; per: Numbers; source: string; food?: string | null; at: string };
/** The app's ingredient table (dishBook.ts ingredientStore), by normalised name. */
export type IngredientStore = { get: (names: readonly string[]) => Map<string, IngredientValue>; put: (rows: readonly IngredientValue[]) => void };
/** What the numbers read needs to turn ingredients into numbers: the table, Flock's web search (none on an older Flock), the time;
 *  and `catalog`, the numbers of a dish the catalog knows (catalog.ts catalogNumbers: read with no call; none: every dish read). */
export type IngredientSource = { store: IngredientStore; search?: WebSearch; now?: () => Date; log?: (line: string) => void;
  catalog?: (dish: string) => CatalogNumbers | null };
/** One ingredient of one unit of a dish, in raw grams, with where its values came from once known. */
export type IngredientGrams = { name: string; grams: number; source?: string };

/** An ingredient's name as the table keeps it. */
export const ingredientKey = (name: string): string => norm(name);

export type UsdaFood = { id: number; desc: string; per: Numbers; words: string[]; head: string[] };
/** An INDB ingredient (indb-foods.tsv): its food code (IFCT 2017's, or INDB's own for a CoFID row), where its values are from
 *  (`ifct2017` or `cofid`), and the other names it goes by (`also`, and in `words`, so "toor dal" finds "Red gram, dal").
 *  `noFibre`: the table gives no fibre value (a CoFID row; its fibre_g is 0 here, unknown, never taken as 0: ingredientValues). */
export type IndbFood = { id: string; desc: string; per: Numbers; words: string[]; head: string[]; origin: string; also: string[]; noFibre?: true };
type SearchFood = { id: number | string; desc: string; words: string[]; head: string[] };

const STOP = new Set(["and", "or", "with", "without", "of", "in", "the", "a", "to", "for", "from", "ns", "nfs"]);
/** A word's plain form, so "peas" finds "pea" and "tomatoes" "tomato". */
const stem = (w: string): string => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 4 && w.endsWith("oes") ? w.slice(0, -2)
  : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const wordsOf = (s: string): string[] => norm(s).split(" ").filter((w) => w && !STOP.has(w) && !/^\d+$/.test(w)).map(stem);

let foods: UsdaFood[] | null = null;
/** The bundled USDA foods (usda-foods.tsv, built by scripts/build-usda.ts), read once. */
export function usdaFoods(): UsdaFood[] {
  if (foods) return foods;
  foods = [];
  for (const line of usdaText.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [id, desc, ...v] = line.split("\t");
    const n = v.map(Number);
    if (n.length < 5 || n.some((x) => !Number.isFinite(x))) continue;
    foods.push({ id: Number(id), desc, per: Object.fromEntries(NUTRIENTS.map((k, i) => [k, n[i]])) as Numbers, words: wordsOf(desc), head: wordsOf(desc.split(",")[0]) });
  }
  return foods;
}

let indb: IndbFood[] | null = null;
/** The bundled INDB ingredients (indb-foods.tsv, built by scripts/build-indb.ts), read once. */
export function indbFoods(): IndbFood[] {
  if (indb) return indb;
  indb = [];
  for (const line of indbText.split("\n")) {
    if (!line || line.startsWith("#")) continue;
    const [id, desc, k, p, c, f, fb, origin, also] = line.split("\t");
    const n = [k, p, c, f, fb || "0"].map(Number);
    if (n.some((x) => !Number.isFinite(x))) continue;
    const names = (also ?? "").split(";").map((a) => a.trim()).filter(Boolean);
    indb.push({ id, desc, origin, also: names, per: Object.fromEntries(NUTRIENTS.map((key, i) => [key, n[i]])) as Numbers, words: wordsOf(`${desc} ${names.join(" ")}`),
      head: wordsOf(desc.split(",")[0]), ...(fb ? {} : { noFibre: true as const }) });
  }
  return indb;
}

const RAW = new Set(["raw"]);
const PREPARED = new Set(["cooked", "boiled", "canned", "fried", "roasted", "baked", "stewed", "braised", "grilled", "prepared"]);
const MIXED = ["restaurant", "fast food", "babyfood", "baby food", "infant formula", "school lunch"];
/** Foundation Foods ids are past the SR Legacy range: their values are the newer analyses. */
const FOUNDATION_FROM = 300_000;

/** The closest few USDA foods to an ingredient's name, best first, by code alone: the share of its words a food's description
 *  has (two words written as one count too: "pigeon peas" finds "Pigeonpeas"), its words at the description's head, a raw or dry
 *  food over a prepared one, a short description over a long one, a plain food over a restaurant's or a baby food. No match: none. */
export function usdaSearch(name: string, n = 10, all: readonly UsdaFood[] = usdaFoods()): UsdaFood[] {
  return foodSearch(name, n, all);
}
/** The closest few INDB ingredients to a name, best first, the same way (their other names count as their words). */
export const indbSearch = (name: string, n = 6, all: readonly IndbFood[] = indbFoods()): IndbFood[] => foodSearch(name, n, all);

// Every word of a table's foods, once a table (the spelling step below).
const VOCAB = new WeakMap<readonly SearchFood[], Set<string>>();
const vocabOf = (all: readonly SearchFood[]): Set<string> => {
  let v = VOCAB.get(all);
  if (!v) { v = new Set(all.flatMap((f) => f.words)); VOCAB.set(all, v); }
  return v;
};
/** One letter added, dropped or changed (live run 5: "yoghurt" never found USDA's "yogurt", so it went to the web). */
const oneEditApart = (a: string, b: string): boolean => {
  if (Math.abs(a.length - b.length) > 1 || a === b) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
};
/** A word of the name no food of the table has, spelt a letter apart from one or more that some food has (5 letters or more):
 *  read as those. A word some food has is read only as itself. */
const spellings = (q: readonly string[], all: readonly SearchFood[]): string[][] => {
  const vocab = vocabOf(all);
  return q.map((w) => (w.length < 5 || vocab.has(w) ? [w] : [w, ...[...vocab].filter((v) => v.length >= 4 && oneEditApart(w, v))]));
};

function foodSearch<T extends SearchFood>(name: string, n: number, all: readonly T[]): T[] {
  const spelt = wordsOf(name).length ? spellings(wordsOf(name), all) : [];
  const q = spelt.map((ws) => ws.find((w) => vocabOf(all).has(w)) ?? ws[0]);
  if (!q.length) return [];
  const raw = norm(name).split(" ").filter((w) => w && !STOP.has(w));
  const joined = raw.slice(1).map((w, i) => stem(`${raw[i]}${w}`));
  const scored: { f: T; s: number }[] = [];
  for (const f of all) {
    const has = new Set(f.words);
    const hit = spelt.map((ws) => ws.some((w) => has.has(w)));
    joined.forEach((j, i) => { if (has.has(j)) { hit[i] = true; hit[i + 1] = true; } });
    const matched = hit.filter(Boolean).length;
    if (!matched) continue;
    const head = new Set(f.head);
    let s = (matched / q.length) * 10;
    if (q.some((w) => head.has(w)) || joined.some((j) => head.has(j))) s += 3;
    if (q.includes(f.words[0]) || joined.includes(f.words[0])) s += 2;
    if (f.words.some((w) => RAW.has(w))) s += 1.5;
    if (f.words.some((w) => PREPARED.has(w))) s -= 1;
    const low = f.desc.toLowerCase();
    if (MIXED.some((m) => low.startsWith(m))) s -= 3;
    if (typeof f.id === "number" && f.id >= FOUNDATION_FROM) s += 0.5;
    // A word of the head the name lacks is another food ("Milk shakes"); one after it is a kind or a state ("Milk, whole").
    s -= f.head.filter((w) => !q.includes(w) && !joined.includes(w)).length + 0.1 * f.words.slice(f.head.length).filter((w) => !q.includes(w)).length;
    scored.push({ f, s });
  }
  return scored.sort((a, b) => b.s - a.s || a.f.desc.length - b.f.desc.length).slice(0, n).map((x) => x.f);
}

/** A table kept in memory (tests, the evals, and a planner with no database). */
export function memoryStore(seed: readonly IngredientValue[] = []): IngredientStore & { rows: Map<string, IngredientValue> } {
  const rows = new Map(seed.map((r) => [ingredientKey(r.name), { ...r, name: ingredientKey(r.name) }]));
  return { rows, get: (names) => new Map(names.map(ingredientKey).filter((k) => rows.has(k)).map((k) => [k, rows.get(k)!])),
    put: (xs) => { for (const r of xs) rows.set(ingredientKey(r.name), { ...r, name: ingredientKey(r.name) }); } };
}

const valuesOf = (x: Record<string, unknown> | null | undefined): Numbers | null => {
  const v = NUTRIENTS.map((k) => x?.[k]);
  return v.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) ? (Object.fromEntries(NUTRIENTS.map((k, i) => [k, v[i]])) as Numbers) : null;
};
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
const VALUE_PROPS = Object.fromEntries(NUTRIENTS.map((k) => [k, { type: "number" }]));

export const PICK_SYSTEM = `You match recipe ingredients to foods in two food tables, for a meal planner: USDA FoodData Central, and
India's (IFCT 2017 and the foods the Indian Nutrient Databank adds). Each candidate shows its table.
Each ingredient's grams are weighed raw: dry grains, flours and pulses, raw vegetables, fruit, meat and fish, dairy and fats as bought.
For each ingredient, pick the candidate from either table that is the same food in that state, by its id: the closest in kind and
state (a split, husked dal is not the whole seed; a dried pulse is the dried seed, never the fresh vegetable of the same name;
goat or mutton is domestic goat or lamb meat, never game meat or offal; soya chunks are defatted soy flour, not whole soybeans;
black chickpeas (kala chana) are whole Bengal gram, not black gram; maize flour is the whole grain milled, not corn starch). An India-table candidate's "also" are the names it goes by in Indian kitchens. A
plain name is the food as a home kitchen of the cuisine buys it: in an Indian kitchen plain "wheat flour" or "atta" is whole wheat
flour (atta); only "maida", "refined flour" or "all-purpose flour" is the refined one. A candidate marked "no fibre value" has no
fibre value: pick another candidate that is the same food in that state when there is one; when you pick it, also give fibre_g,
your best estimate of its fibre per 100 g. Answer "none" when no candidate is the same food: a different food,
even a close one, is none. With none, also give your own best estimate of the ingredient's values
per 100 g: ${NUTRIENTS.join(", ")} (kcal; grams for the rest). Answer every ingredient, by the name given.`;
export const PICK_SCHEMA = { type: "object", properties: { ingredients: { type: "array", items: { type: "object", properties: {
  name: { type: "string" }, pick: { type: "string" }, ...VALUE_PROPS }, required: ["name", "pick"] } } }, required: ["ingredients"] };

export const WEB_SYSTEM = `You read nutrition values from web search results, for a meal planner.
For each food, find a result that states its values per 100 g (raw, or as bought) and answer that result's url and the values it
gives: ${NUTRIENTS.join(", ")} (kcal; grams for the rest). Only values a result states: a food no result gives values for has url "none".`;
export const WEB_SCHEMA = { type: "object", properties: { foods: { type: "array", items: { type: "object", properties: {
  name: { type: "string" }, url: { type: "string" }, ...VALUE_PROPS }, required: ["name", "url"] } } }, required: ["foods"] };

/** The most foods one web search asks about. */
const SEARCH_BATCH = 5;

/** Each ingredient's values per 100 g, by normalised name: the table's first; the rest in one pick call over their closest foods
 *  of both bundled tables (USDA, INDB), then a web search for the ones no USDA food is (one read call a search), then the pick call's own estimate. One the pick
 *  answer leaves out goes on like a none; a none with no estimate gets one more call for it. All found are saved once. An
 *  ingredient none of these gives (a failed call) is left out, so its dish has no numbers yet. */
export async function ingredientValues(ask: Ask, names: readonly string[], src: IngredientSource): Promise<Map<string, IngredientValue>> {
  const log = src.log ?? (() => {});
  const first = new Map<string, string>();
  for (const n of names) { const k = ingredientKey(n); if (k && !first.has(k)) first.set(k, n.trim()); }
  const keys = [...first.entries()];
  const out = src.store.get(keys.map(([k]) => k));
  const unknown = keys.filter(([k]) => !out.has(k));
  if (!unknown.length) return out;
  const at = (src.now ?? (() => new Date()))().toISOString();
  const cands = new Map(unknown.map(([k, n]) => [k, candidatesFor(n)]));
  const r = await ask<{ ingredients?: Record<string, unknown>[] }>("ingredients", { system: PICK_SYSTEM, schema: PICK_SCHEMA,
    user: `Ingredients (JSON):\n${JSON.stringify(unknown.map(([k, n]) => ({ name: n, candidates: cands.get(k)!.map((c) => ({ id: c.id, food: c.food, table: c.table,
      ...(c.also?.length ? { also: c.also.join("; ") } : {}), ...(c.noFibre ? { note: "no fibre value" } : {}) })) })))}` });
  if (!r.ok) { log(`ingredients: not matched (${r.code}) for ${unknown.map(([, n]) => n).join(", ")}`); return out; }
  const found: IngredientValue[] = [];
  const none: { key: string; name: string; estimate: Numbers | null }[] = [];
  for (const x of Array.isArray(r.json?.ingredients) ? r.json.ingredients : []) {
    const k = ingredientKey(String(x?.name ?? ""));
    const name = unknown.find(([u]) => u === k)?.[1];
    if (!name || found.some((f) => f.name === k) || none.some((y) => y.key === k)) continue;
    const pick = String(x.pick ?? "").trim();
    const f = cands.get(k)!.find((c) => c.id === pick) ?? cands.get(k)!.find((c) => c.id.endsWith(`:${pick}`));
    // A food the table gives no fibre for takes the pick's estimate of it, else its closest USDA food's (the first USDA
    // candidate), never a silent 0.
    const fibre = f?.noFibre ? num(x.fibre_g) : null, u = f?.noFibre && fibre === null ? cands.get(k)!.find((c) => c.table === "USDA") : undefined;
    if (f?.noFibre && fibre === null && !u) log(`ingredients: ${name}: ${f.food} has no fibre value and no USDA food is near it: fibre counted as 0`);
    if (f) found.push({ name: k, per: fibre !== null ? { ...f.per, fibre_g: fibre } : u ? { ...f.per, fibre_g: u.per.fibre_g } : f.per, source: f.id,
      food: fibre !== null ? `${f.food} (fibre: estimate)` : u ? `${f.food} (fibre: ${u.food})` : f.food, at });
    else none.push({ key: k, name, estimate: valuesOf(x) });
  }
  // One the answer left out goes on as a none: one ingredient never costs its dish the numbers.
  for (const [k, name] of unknown) if (!found.some((f) => f.name === k) && !none.some((y) => y.key === k)) none.push({ key: k, name, estimate: null });
  if (none.length && src.search) {
    for (let i = 0; i < none.length; i += SEARCH_BATCH) {
      const part = none.slice(i, i + SEARCH_BATCH);
      const s = await src.search({ objective: "Nutrition values per 100 g of these foods", search_queries: part.map((x) => `${x.name} nutrition facts per 100 g`), num: 8 })
        .catch((e) => ({ ok: false as const, code: "unavailable", message: String(e) }));
      const results = s.ok ? s.results.slice(0, 12) : [];
      if (!s.ok) log(`ingredients: no web search (${s.code})`);
      if (!results.length) continue;
      const w = await ask<{ foods?: Record<string, unknown>[] }>("ingredient_web", { system: WEB_SYSTEM, schema: WEB_SCHEMA,
        user: `Foods (JSON):\n${JSON.stringify(part.map((x) => x.name))}\n\nWeb search results:\n${results.map((x) => `- ${x.url} | ${x.title}: ${x.snippet}`).join("\n")}` });
      if (!w.ok) { log(`ingredients: web results not read (${w.code})`); continue; }
      for (const x of Array.isArray(w.json?.foods) ? w.json.foods : []) {
        const k = ingredientKey(String(x?.name ?? ""));
        const hit = results.find((y) => y.url === String(x?.url ?? "").trim());
        const per = valuesOf(x);
        if (!part.some((y) => y.key === k) || !hit || !per || found.some((f) => f.name === k)) continue;
        found.push({ name: k, per, source: `web:${hit.url}`, food: hit.title, at });
      }
    }
  }
  // A none still without values and with no estimate (left out of the answer, or answered with none): the same call again with no
  // candidates, for the model's own estimate.
  const guess = none.filter((x) => !x.estimate && !found.some((f) => f.name === x.key));
  if (guess.length) {
    const g = await ask<{ ingredients?: Record<string, unknown>[] }>("ingredients", { system: PICK_SYSTEM, schema: PICK_SCHEMA,
      user: `Ingredients (JSON):\n${JSON.stringify(guess.map((x) => ({ name: x.name, candidates: [] })))}` });
    if (!g.ok) log(`ingredients: no estimate (${g.code}) for ${guess.map((x) => x.name).join(", ")}`);
    else for (const x of Array.isArray(g.json?.ingredients) ? g.json.ingredients : []) {
      const y = guess.find((z) => z.key === ingredientKey(String(x?.name ?? "")));
      if (y && !y.estimate) y.estimate = valuesOf(x);
    }
  }
  for (const x of none) if (x.estimate && !found.some((f) => f.name === x.key)) found.push({ name: x.key, per: x.estimate, source: "model", at });
  if (found.length) src.store.put(found);
  for (const f of found) out.set(f.name, f);
  const missed = unknown.filter(([k]) => !out.has(k)).map(([, n]) => n);
  log(`ingredients: ${found.map((f) => `${f.name} (${f.source})`).join(", ") || "none"} saved${missed.length ? `; not found: ${missed.join(", ")}` : ""}`);
  return out;
}

/** An ingredient's candidates: its closest USDA foods, then its closest INDB ones, each id carrying its table (`usda:<fdcId>`,
 *  `indb:<code>`, the source it is saved with); an INDB one with the names it goes by and whether it has no fibre value. */
type Candidate = { id: string; food: string; table: string; per: Numbers; also?: string[]; noFibre?: true };
const TABLE: Record<string, string> = { ifct2017: "India (IFCT 2017)", cofid: "India (INDB, from UK CoFID)" };
export const candidatesFor = (name: string): Candidate[] => [
  ...usdaSearch(name).map((f) => ({ id: `usda:${f.id}`, food: f.desc, table: "USDA", per: f.per })),
  ...indbSearch(name).map((f) => ({ id: `indb:${f.id}`, food: f.desc, table: TABLE[f.origin] ?? "India", per: f.per, ...(f.also.length ? { also: f.also } : {}), ...(f.noFibre ? { noFibre: f.noFibre } : {}) })),
];

const r1 = (x: number) => Math.round(x * 10) / 10;
/** One unit of a dish in numbers: each ingredient's grams / 100 × its values, summed (rounded to 0.1). Null when any ingredient
 *  has no values yet: never a dish counted short of one of its ingredients. */
export function dishPer(ings: readonly IngredientGrams[], values: ReadonlyMap<string, IngredientValue>): Numbers | null {
  const sum = Object.fromEntries(NUTRIENTS.map((k) => [k, 0])) as Numbers;
  for (const g of ings) {
    const v = values.get(ingredientKey(g.name));
    if (!v) return null;
    for (const k of NUTRIENTS) sum[k] += (g.grams / 100) * v.per[k];
  }
  return Object.fromEntries(NUTRIENTS.map((k) => [k, r1(sum[k])])) as Numbers;
}
