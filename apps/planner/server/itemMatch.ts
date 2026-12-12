// One item per food, whichever shop it came from: an order's line is filed under the house's item for the same food,
// whatever the brand, variety, size or shop calls it (Yelakki and Robusta banana are banana; toor and moong dal stay
// apart). The app decides, never each agent: one agent's word and another's (imli, tamarind) end up one item. Known
// names cost nothing; only names the house has never seen go to one model call, and a failed call merges nothing.
import { and, eq } from "drizzle-orm";
import { item_events, items, products } from "./db/schema";
import { READ_MAX_TOKENS, type ModelCall } from "./model";
import { normItem } from "./products";
import type { Db } from "./family";

export type NameLine = { item: string; product?: string; product_id?: string };
type ItemRow = typeof items.$inferSelect;

/** The other names an item was sent by (normalised). */
export const akaOf = (i: Pick<ItemRow, "aka">): string[] => {
  try { const v = JSON.parse(i.aka ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; }
};

/** The item that has `given` as one of its other names, or null. */
export function itemByAka(db: Db, given: string): ItemRow | null {
  const key = normItem(given);
  return db.select().from(items).all().find((i) => akaOf(i).includes(key)) ?? null;
}

/** Remember `given` as another name of the item (never its own name, never twice). */
export function addAka(db: Db, item: ItemRow, ...given: string[]): void {
  const had = akaOf(item);
  const add = given.map(normItem).filter((k) => k && k !== item.item && !had.includes(k));
  if (add.length) db.update(items).set({ aka: JSON.stringify([...had, ...new Set(add)]) }).where(eq(items.id, item.id)).run();
}

export const MATCH_SYSTEM = [
  "You keep a family's grocery list: one item per food, whichever shop it was bought on.",
  "Given the items the house already has and some new item names (each with the names the shop gave the product), say which new name is the same food as a known item, or as another new name.",
  "The same food is one item whatever its brand, variety, size, pack, colour, grade or language: Yelakki and Robusta banana are banana; Tata and Rajdhani toor dal are toor dal; imli is tamarind; tori is ridge gourd; methi leaves are methi; red and green capsicum are capsicum (bell pepper).",
  "Different foods stay apart, even when the words are close: toor dal and moong dal; garam masala and chaat masala; green chilli and red chilli powder (fresh and powder are different); coconut and coconut oil; milk and curd; potato and sweet potato; Coke and Diet Coke.",
  "When unsure, they are different. List only the names that are the same; a new name that is new food is left out.",
  "A new name that is a brand or a product's name, not the food (Uncle Chipps, Bingo and Lays are chips; Amul Gold is milk; Aashirvaad is atta; Colgate is toothpaste), also gets its plain food name in plain, lower case. A product that is its own thing keeps its name and is left out of plain: Diet Coke, Sprite Zero, Maggi, peanut butter.",
  "Answer JSON only: {\"same\": [{\"name\": <a new name, as given>, \"as\": <a known item's name, or another new name, as given>}], \"plain\": [{\"name\": <a new name, as given>, \"food\": <its plain food name>}]}.",
].join("\n");

const SCHEMA = { type: "object", required: ["same", "plain"], properties: {
  same: { type: "array", items: { type: "object", required: ["name", "as"], properties: { name: { type: "string" }, as: { type: "string" } } } },
  plain: { type: "array", items: { type: "object", required: ["name", "food"], properties: { name: { type: "string" }, food: { type: "string" } } } } } };

/** Products a known item was bought as (for the model to see what the name means), at most `n`. */
function productNames(db: Db, it: ItemRow, n = 2): string[] {
  const seen = new Set<string>();
  for (const e of db.select({ product: item_events.product }).from(item_events).where(eq(item_events.item_id, it.id)).all())
    if (e.product && seen.size < n) seen.add(e.product);
  return [...seen];
}

/** Each sent name (normalised) and the name it is filed under: a known item's name, else (new food) its plain food name
 *  when it was sent by a brand, else the sent name (or another sent one's). `model` is asked once, only for names no rule
 *  placed. */
export async function matchItems(db: Db, app: string, lines: NameLine[], model: ModelCall, log: (l: string) => void = () => {}): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const all = db.select().from(items).all();
  const byKey = new Map(all.map((i) => [i.item, i] as const));
  // Each product name already bought, and the items it was bought under (a name under one item only places a line).
  const byProduct = new Map<string, Set<string>>();
  for (const e of db.select({ item_id: item_events.item_id, product: item_events.product }).from(item_events).where(eq(item_events.kind, "purchase")).all()) {
    if (!e.product) continue;
    const k = e.product.trim().toLowerCase();
    (byProduct.get(k) ?? byProduct.set(k, new Set()).get(k)!).add(e.item_id);
  }
  const byId = new Map(all.map((i) => [i.id, i] as const));
  const unknown = new Map<string, { name: string; products: Set<string> }>();
  for (const l of lines) {
    const key = normItem(l.item);
    if (out.has(key)) continue;
    const exact = byKey.get(key);
    if (exact) { out.set(key, exact.name); continue; }
    const aka = all.find((i) => akaOf(i).includes(key));
    if (aka) { out.set(key, aka.name); continue; }
    const pid = l.product_id ? db.select().from(products).where(and(eq(products.app, app), eq(products.product_id, l.product_id))).get() : null;
    const viaPid = pid ? byKey.get(pid.item) : undefined;
    if (viaPid) { out.set(key, viaPid.name); continue; }
    const under = l.product ? byProduct.get(l.product.trim().toLowerCase()) : undefined;
    if (under?.size === 1) { const it = byId.get([...under][0]); if (it) { out.set(key, it.name); continue; } }
    const u = unknown.get(key) ?? { name: l.item.trim(), products: new Set<string>() };
    if (l.product) u.products.add(l.product);
    unknown.set(key, u);
  }
  for (const [k, u] of unknown) out.set(k, u.name);
  if (!unknown.size) return out;

  const known = all.map((i) => ({ name: i.name, products: productNames(db, i) }));
  const fresh = [...unknown.values()].map((u) => ({ name: u.name, products: [...u.products].slice(0, 3) }));
  const res = await model({ system: MATCH_SYSTEM, user: JSON.stringify({ known, new: fresh }), schema: SCHEMA, tier: "balanced", task: "shopping",
    maxTokens: READ_MAX_TOKENS, purpose: "items: same food" });
  if (!res.ok) { log(`[planner] items: same food not read (${res.code}): names kept as sent`); return out; }
  const same = (res.json as { same?: unknown } | undefined)?.same;
  const plain = (res.json as { plain?: unknown } | undefined)?.plain;
  if (!Array.isArray(same)) return out;
  // A new name joins a known item, or another new name (followed to where that one went, never round in a circle).
  const to = new Map<string, string>();
  for (const s of same) {
    if (!s || typeof s !== "object") continue;
    const name = normItem(String((s as any).name ?? "")), as = normItem(String((s as any).as ?? ""));
    if (!unknown.has(name) || !as || as === name) continue;
    if (byKey.has(as) || unknown.has(as)) to.set(name, as);
  }
  const resolve = (k: string): string => {
    const seen = new Set<string>([k]);
    let at = k;
    while (to.has(at) && !seen.has(to.get(at)!)) { at = to.get(at)!; seen.add(at); }
    return at;
  };
  // A new name that is a brand ("uncle chipps") goes under its plain food name ("chips"): a known item of that name, else
  // a new one by it. A plain name longer than a short item name, or the same as the name sent, changes nothing.
  const food = new Map<string, string>();
  if (Array.isArray(plain)) for (const p of plain) {
    if (!p || typeof p !== "object") continue;
    const name = normItem(String((p as any).name ?? "")), f = normItem(String((p as any).food ?? ""));
    if (unknown.has(name) && f && f !== name && f.length <= 40) food.set(name, f);
  }
  for (const k of unknown.keys()) {
    const end = resolve(k);
    const f = food.get(end) ?? food.get(k);
    const to = end !== k ? (byKey.get(end)?.name ?? unknown.get(end)!.name) : null;
    const named = f ? (byKey.get(f) ?? all.find((i) => akaOf(i).includes(f)))?.name ?? f : null;
    if (!to && !named) continue;
    out.set(k, byKey.has(end) ? to! : named ?? to!);
    log(`[planner] items: "${unknown.get(k)!.name}" filed under "${out.get(k)}"`);
  }
  return out;
}
