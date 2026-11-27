// The family's meals as categories (design 06, owner 27 Nov): the meals read names each meal the family eats as a combination
// of the catalog's categories (kinds), with the dishes they named in each and how often. Code checks the shape (at most two
// main categories with their bread or rice and sides; a longer list is that many meals; a staple alone is no shared meal) and
// turns each meal into a template. New words only add a meal or a dish: a saved meal changes only on a clear change request.
import type { Frequency } from "./db/constants";
import type { Weekday } from "./dates";
import { dishKey } from "./dishText";
import type { Db } from "./family";
import { catalogKind, catalogSub, matchDish, norm, isKindPart, type CatalogKind, type MealTemplate, type TemplatePart } from "./kinds";
import { HOUSE, listProfiles, type DietProfile } from "./profiles";
import { listRules, listSlots } from "./slotStore";

/** One category of a meal: a catalog kind (and sub-kind) or the family's own word, the dishes they named in it, their words. */
export type MealPart = { kind: string; sub: string | null; dishes: string[]; words: string };
/** One meal the family eats at a slot: its categories, and how often or on which days in their words (`often`). */
export type ReadMeal = { slot: string; parts: MealPart[]; frequency: Frequency | null; days: Weekday[] | null; often: string; quote: string };

/** At most this many main categories make one meal (owner: "dal and sabzi with roti"); more is that many meals. */
export const MAIN_MAX = 2;
/** The catalog's parts of a plate that go beside its mains: sides, drinks and sweets. */
const SIDE_PARTS = ["side", "drink", "sweet"];

type Role = "base" | "side" | "main";

/** The catalog kind a part is: its kind by name, else the kind its words or first dish name; null for the family's own. */
export function partKind(p: Pick<MealPart, "kind" | "dishes" | "words">): CatalogKind | null {
  const named = [p.kind, p.words, ...p.dishes].map((w) => matchDish(w)?.kind).find(Boolean);
  return catalogKind(p.kind) ?? (named ? catalogKind(named) : null);
}

/** A part's place on a plate: a base (bread or rice), a side (curd, salad, chutney, a drink), else a main. */
function roleOf(p: MealPart): Role {
  const k = partKind(p);
  if (!k) return "main";
  if (k.part === "staple") return "base";
  return SIDE_PARTS.includes(k.part) || k.staple ? "side" : "main";
}

const isWhole = (p: MealPart): boolean => partKind(p)?.part === "complete";

/** A meal as plates the planner can fill: at most MAIN_MAX mains with its bases and sides; a longer list is one meal per main,
 *  each with the bases and sides (a whole dish, pasta or a dosa, needs no bread or rice: it keeps the sides only). */
export function splitMeal(m: ReadMeal): ReadMeal[] {
  const mains = m.parts.filter((p) => roleOf(p) === "main");
  if (mains.length <= MAIN_MAX) return [m];
  return mains.map((main) => ({ ...m, parts: m.parts.filter((p) => p === main || roleOf(p) === "side" || (roleOf(p) === "base" && !isWhole(main))) }));
}

/** A meal of staples alone (rice, roti, curd): no shared meal, the staple goes with the family's other plates. */
export const stapleAlone = (m: ReadMeal): boolean => m.parts.every((p) => !!partKind(p)?.staple);

/** The meals of one slot as checked: split to the shape, a staple alone dropped at a shared meal (`shared`), the same meal
 *  twice one meal with both's dishes. `dropped`: what was left out, in words. */
export function checkMeals(meals: ReadMeal[], shared: boolean): { meals: ReadMeal[]; dropped: string[] } {
  const out: ReadMeal[] = [], dropped: string[] = [];
  for (const m of meals.flatMap(splitMeal)) {
    if (!m.parts.length) continue;
    if (shared && stapleAlone(m)) { dropped.push(`${m.slot} "${m.quote}": ${m.parts.map((p) => p.kind).join(", ")} alone is no meal`); continue; }
    const had = out.find((x) => mealKey(x) === mealKey(m));
    if (had) joinMeal(had, m); else out.push({ ...m, parts: m.parts.map((p) => ({ ...p, dishes: [...p.dishes] })) });
  }
  return { meals: out, dropped };
}

const partKey = (p: Pick<MealPart, "kind" | "sub" | "dishes" | "words">): string => { const k = partKind(p); return k ? norm(k.name) : `own:${norm(p.words || p.kind)}`; };
const mealKey = (m: ReadMeal): string => `${norm(m.slot)}|${m.parts.map(partKey).sort().join("+")}`;

/** The same meal said again: its dishes join the first's, its how-often wins when the first has none. */
function joinMeal(had: ReadMeal, m: ReadMeal): void {
  for (const p of m.parts) {
    const q = had.parts.find((x) => partKey(x) === partKey(p));
    if (q) q.dishes = [...q.dishes, ...p.dishes.filter((d) => !q.dishes.some((x) => dishKey(x) === dishKey(d)))];
  }
  if (!had.frequency && !had.days && (m.frequency || m.days)) Object.assign(had, { frequency: m.frequency, days: m.days, often: m.often, quote: m.quote });
}

/** The family's dish a part is filled first from: the saved name of a dish they named in it, when it is a named dish of the
 *  part's kind (never a category word, never a staple). Given by the caller, who knows each dish's place. */
export type DishOf = (kind: string, name: string) => string | null;

/** A meal as a template: each catalog category a kind part (its sub-kind when the catalog has more than one and the read named
 *  one; its first named dish of the kind, as saved), the family's own word a part of its dishes. */
export function templateOf(m: ReadMeal, dishOf: DishOf): MealTemplate {
  const parts = m.parts.map((p): TemplatePart => {
    const k = partKind(p);
    const words = p.words || p.dishes.join(" or ") || p.kind;
    if (!k) return { items: p.dishes.length ? p.dishes : [words] };
    const sub = k.subs.length > 1 ? catalogSub(k.name, p.sub) : null;
    const dish = k.staple ? null : p.dishes.map((d) => dishOf(k.name, d)).find(Boolean) ?? null;
    return { kind: k.name, ...(sub ? { sub } : {}), words: words.toLowerCase(), ...(dish ? { dish } : {}) };
  });
  return { parts, share: m.frequency, said: m.frequency || m.days ? m.quote || null : null, ...(m.days?.length ? { days: m.days } : {}) };
}

const tplPartKey = (p: TemplatePart): string => (isKindPart(p) ? `k:${norm(p.kind)}` : "items" in p ? `i:${p.items.map(dishKey).sort().join("|")}` : `l:${norm(p.from)}|${norm(p.kind ?? "")}`);
const tplKey = (t: MealTemplate): string => t.parts.map(tplPartKey).sort().join("+");

/** The saved meals with the new ones added (new words only add): a meal already saved keeps its parts, the new words joining
 *  its parts' and a how-often said now standing; any other is added after them. */
export function addTemplates(saved: readonly MealTemplate[], added: readonly MealTemplate[]): MealTemplate[] {
  const out = saved.map((t) => ({ ...t, parts: [...t.parts] }));
  for (const t of added) {
    const had = out.find((x) => tplKey(x) === tplKey(t));
    if (!had) { out.push(t); continue; }
    had.parts = had.parts.map((p) => {
      const q = t.parts.find((x) => tplPartKey(x) === tplPartKey(p));
      if (!q || !isKindPart(p) || !isKindPart(q) || !q.words || p.words?.split(" or ").includes(q.words)) return p;
      return { ...p, words: p.words ? `${p.words} or ${q.words}` : q.words };
    });
    if (t.share || t.days?.length) Object.assign(had, { share: t.share ?? null, said: t.said ?? null, ...(t.days?.length ? { days: t.days } : {}) });
  }
  return out;
}

// ── One common menu (owner 27 Nov): a person's own dishes only where their needs differ ──

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A profile whose needs keep the person off some of the common food: a diet other than the house's, a health need, an allergy. */
const differs = (p: DietProfile, house: DietProfile | null): boolean =>
  (!!p.diet && p.diet !== house?.diet) || !!p.health?.length || !!p.allergies?.length;

/** The people whose needs differ from the house's and for whom the family has not said how it is handled: no own meal or
 *  add-on of theirs, no swap for them, not cooked for apart. Each is one question: a different dish for them, or the common
 *  food adjusted. Everyone else eats the one common menu. */
export function undecidedPeople(db: Db): string[] {
  const profiles = listProfiles(db), house = profiles.find((p) => same(p.who, HOUSE)) ?? null;
  const ownMeal = (who: string) => listSlots(db).some((s) => s.kind !== "main" && s.usual_people.some((x) => same(x, who)));
  const swapFor = (who: string) => listRules(db).some((r) => r.what === "swap" && !!r.who && same(r.who, who));
  return profiles.filter((p) => !same(p.who, HOUSE) && differs(p, house) && !p.separate_plate && !ownMeal(p.who) && !swapFor(p.who)).map((p) => p.who);
}
