// The household's own layer of the dish catalog (owner, round 15): the shared catalog (kinds.json) sits underneath, their own
// dishes and their own recipe of a shared dish on top, and plans, rule checks and shopping read the two merged (kinds.ts
// catalogItem, matchDish). A dish the catalog lacks is added, never dropped or guessed around, from the model's read of its
// facts, checked first: a real dish (never a dish type), a kind and sub-kind the catalog has, not one the catalog or the
// household has already (by its normalised name; a near spelling is a close call, held for a check), and contents that fit
// what the family said. One that fails stays pending, used nowhere until confirmed.
// A dish's building blocks (`parts`, blocks.ts DishPart: its base, its finishing minutes; later premade or made at home, with a
// lead time) are the family's own word on how it is made, over the read's; any field this version does not know is kept in
// `data` through every read and write.
import { asc, eq } from "drizzle-orm";
import { household_dishes } from "./db/schema";
import type { Db } from "./family";
import { CATALOG, catalogItem, catalogKind, norm, setHouseholdLayer, type CatalogIngredient, type HouseholdItem } from "./kinds";
import { isDishType } from "./dishType";
import { ruleImpact } from "./ruleImpact";
import { setFamilyParts } from "./blocks";
import type { Change } from "./slotStore";

export const DISH_STATUSES = ["active", "pending"] as const;
export type DishStatus = (typeof DISH_STATUSES)[number];
/** Why a dish waits: each check it failed. */
export type PendingReason = "dish_type" | "unknown_kind" | "unknown_sub" | "close_to" | "contents";

/** A household dish as stored and read. `data`: the fields this version does not know, kept as they came. */
export type HouseholdDish = HouseholdItem & { id: string; key: string; parts: unknown[] | null; status: DishStatus; reason: string | null; said: unknown; data: Record<string, unknown> };
/** The model's read of a dish's facts, and what the family said of it. */
export type DishFactsRead = { name: string; kind: string; sub?: string | null; base?: string | null; tags?: string[]; contents?: string[]; ingredients?: CatalogIngredient[];
  parts?: unknown[] | null; said?: unknown; [key: string]: unknown };
/** What the family said a dish has or has not ("no onion in it"), as tags. */
export type FamilySaid = { has?: string[]; without?: string[] };

const KNOWN = new Set(["name", "kind", "sub", "base", "tags", "contents", "ingredients", "parts", "said"]);
const arr = <T>(s: string | null): T[] => { try { const v = s ? JSON.parse(s) : []; return Array.isArray(v) ? v : []; } catch { return []; } };
const obj = (s: string | null): Record<string, unknown> => { try { const v = s ? JSON.parse(s) : {}; return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; } };

function rowOf(r: typeof household_dishes.$inferSelect): HouseholdDish {
  return { id: r.id, key: r.key, name: r.name, kind: r.kind ?? "", sub: r.sub ?? null, base: r.base ?? null, tags: arr(r.tags), contents: arr(r.contents), ingredients: arr(r.ingredients),
    parts: r.parts ? arr(r.parts) : null, status: (r.status as DishStatus) ?? "pending", reason: r.reason ?? null, said: r.said ? obj(r.said) : null, data: obj(r.data) };
}
export function listHouseholdDishes(db: Db): HouseholdDish[] {
  return db.select().from(household_dishes).orderBy(asc(household_dishes.created_at)).all().map(rowOf);
}

/** Load the household's active dishes over the shared catalog: what every read of the catalog sees from now. */
export function useHouseholdCatalog(db: Db): void {
  const active = listHouseholdDishes(db).filter((d) => d.status === "active");
  setHouseholdLayer(active.map(({ name, kind, sub, base, tags, contents, ingredients }) => ({ name, kind, sub, base, tags, contents, ingredients })));
  // Their own version of how a dish is made (its building blocks) stands over the read's (blocks.ts).
  setFamilyParts(active.map((d) => ({ name: d.name, parts: d.parts })));
}

/** Two names a letter or two apart (a spelling variant: "Thepala" and "Thepla"): a close call. */
function close(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 2 || Math.min(a.length, b.length) < 5) return false;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length] <= 2;
}
const sharedNames = (): string[] => CATALOG.kinds.flatMap((k) => k.items.flatMap((i) => [i.name, ...(i.aka ?? [])]));

/** The checks a dish's read must pass before it is used (each failed one, in order). `existing`: the household's dishes now. */
export function checkDish(f: DishFactsRead, existing: HouseholdDish[], said: FamilySaid = {}): { reasons: { why: PendingReason; detail: string }[]; same: string | null } {
  const reasons: { why: PendingReason; detail: string }[] = [];
  const key = norm(f.name);
  const own = existing.find((d) => d.key === key);
  const shared = !f.base ? catalogItem(f.name) : null;
  if (own || shared) return { reasons, same: own?.name ?? shared!.item.name };
  if (isDishType(f.name)) reasons.push({ why: "dish_type", detail: `${f.name} is a kind of dish` });
  const k = catalogKind(f.base ? catalogItem(f.base)?.kind.name ?? f.kind : f.kind);
  if (!k) reasons.push({ why: "unknown_kind", detail: f.kind });
  else if (f.sub && !k.subs.some((s) => norm(s.name) === norm(f.sub!) || s.name.split("/").some((n) => norm(n) === norm(f.sub!)))) reasons.push({ why: "unknown_sub", detail: `${f.sub} of ${k.name}` });
  // Their recipe of a shared dish is that dish by name: its own names are no near spelling.
  const baseItem = f.base ? catalogItem(f.base)?.item : null;
  const ofBase = new Set(baseItem ? [baseItem.name, ...(baseItem.aka ?? [])].map(norm) : []);
  const near = [...sharedNames(), ...existing.map((d) => d.name)].find((n) => !ofBase.has(norm(n)) && close(norm(n), key));
  if (near) reasons.push({ why: "close_to", detail: near });
  const tags = new Set(f.tags ?? []);
  const missing = (said.has ?? []).filter((t) => !tags.has(t)), against = (said.without ?? []).filter((t) => tags.has(t));
  if (missing.length || against.length) reasons.push({ why: "contents", detail: [...missing.map((t) => `said to have ${t}`), ...against.map((t) => `said to be without ${t}`)].join("; ") });
  return { reasons, same: null };
}

/** Add a dish the catalog lacks to the household's layer, checked first (checkDish): active when every check passes, else
 *  pending with why. One the catalog or the household has already is that dish (nothing added). Unknown fields are kept. */
export function addHouseholdDish(tx: Db, f: DishFactsRead, by: string, changes: Change[], said: FamilySaid = {}): { dish: HouseholdDish | null; same: string | null } {
  const existing = listHouseholdDishes(tx);
  const { reasons, same } = checkDish(f, existing, said);
  if (same) return { dish: existing.find((d) => d.name === same) ?? null, same };
  const data = Object.fromEntries(Object.entries(f).filter(([k]) => !KNOWN.has(k)));
  const k = catalogKind(f.kind);
  const row = tx.insert(household_dishes).values({ key: norm(f.name), name: f.name.trim(), kind: k?.name ?? f.kind, sub: f.sub ?? null, base: f.base ?? null,
    tags: JSON.stringify(f.tags ?? []), contents: JSON.stringify(f.contents ?? []), ingredients: JSON.stringify(f.ingredients ?? []), parts: f.parts ? JSON.stringify(f.parts) : null,
    status: reasons.length ? "pending" : "active", reason: reasons.length ? reasons.map((r) => `${r.why}: ${r.detail}`).join("; ") : null,
    data: Object.keys(data).length ? JSON.stringify(data) : null, said: f.said === undefined ? null : JSON.stringify(f.said), updated_by: by }).returning().get();
  changes.push(["household_dishes", row.id, "insert", by]);
  if (reasons.length) ruleImpact({ stage: "read", rule: "householdCatalog.pending", quote: f.name, before: f, after: reasons, effect: "changed" });
  return { dish: rowOf(row), same: null };
}

/** A pending dish confirmed (the family or the model's check said it is right): used from now. */
export function confirmHouseholdDish(tx: Db, id: string, by: string, changes: Change[]): HouseholdDish | null {
  const row = tx.update(household_dishes).set({ status: "active", reason: null, updated_at: new Date().toISOString(), updated_by: by }).where(eq(household_dishes.id, id)).returning().get();
  if (!row) return null;
  changes.push(["household_dishes", row.id, "update", by]);
  return rowOf(row);
}

/** Change a household dish's facts: only the fields given; unknown ones merge into `data`, the ones it had stay. */
export function updateHouseholdDish(tx: Db, id: string, f: Partial<DishFactsRead>, by: string, changes: Change[]): HouseholdDish | null {
  const had = tx.select().from(household_dishes).where(eq(household_dishes.id, id)).get();
  if (!had) return null;
  const data = { ...obj(had.data), ...Object.fromEntries(Object.entries(f).filter(([k]) => !KNOWN.has(k))) };
  const set = { ...(f.kind !== undefined ? { kind: f.kind } : {}), ...(f.sub !== undefined ? { sub: f.sub } : {}), ...(f.base !== undefined ? { base: f.base } : {}),
    ...(f.tags ? { tags: JSON.stringify(f.tags) } : {}), ...(f.contents ? { contents: JSON.stringify(f.contents) } : {}), ...(f.ingredients ? { ingredients: JSON.stringify(f.ingredients) } : {}),
    ...(f.parts !== undefined ? { parts: f.parts ? JSON.stringify(f.parts) : null } : {}), data: Object.keys(data).length ? JSON.stringify(data) : null };
  const row = tx.update(household_dishes).set({ ...set, updated_at: new Date().toISOString(), updated_by: by }).where(eq(household_dishes.id, id)).returning().get();
  changes.push(["household_dishes", row!.id, "update", by]);
  return rowOf(row!);
}
