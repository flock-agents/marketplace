// The family's meals as categories (design 06, owner 27 Nov): the meals read names each meal the family eats as a combination
// of the catalog's categories (kinds), with the dishes they named in each and how often. Whether words are one plate of many
// parts (a thali, "rice, sambar, rasam, poriyal, curd") or a list of options is the read's judgement; code only guards against
// options glued onto one plate (two dishes that are each a meal by themselves) and a staple alone at a shared meal, and turns
// each meal into a template. New words only add a meal or a dish: a saved meal changes only on a clear change request.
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

/** A meal as plates the planner can fill. A plate of many parts stays whole (a thali: dal, kadhi, rotli, rice, farsan). Only
 *  options glued onto one plate are split: two or more dishes that are each a meal by themselves (pasta, dosa, noodles) are
 *  one meal each with the sides, and what is left (its curries with their bread or rice) is one more meal when it has a main. */
export function splitMeal(m: ReadMeal): ReadMeal[] {
  const wholes = m.parts.filter(isWhole);
  if (wholes.length < 2) return [m];
  const sides = m.parts.filter((p) => roleOf(p) === "side");
  const rest = m.parts.filter((p) => !isWhole(p));
  const restMeal = rest.some((p) => roleOf(p) === "main") ? [rest] : [];
  const firstOf = (ps: MealPart[]) => m.parts.indexOf(ps[0]);
  return [...wholes.map((w) => [w, ...sides]), ...restMeal].sort((a, b) => firstOf(a) - firstOf(b)).map((parts) => ({ ...m, parts }));
}

/** A meal of staples alone (rice, roti, curd): no shared meal, the staple goes with the family's other plates. */
export const stapleAlone = (m: ReadMeal): boolean => m.parts.every((p) => !!partKind(p)?.staple);

/** A staple alone said with how often ("rice maybe once a week") as the meal it is: the staple with the plain main its plain
 *  plate has it with (kinds.ts plainPlates: rice with dal). Null when it has no how-often, or no plain plate has the staple. */
function withPlainMain(m: ReadMeal, plates: string[][]): ReadMeal | null {
  if (!m.frequency && !m.days?.length) return null;
  const has = (plate: string[]) => m.parts.some((p) => plate.some((k) => norm(k) === norm(partKind(p)?.name ?? p.kind)));
  const main = plates.find(has)?.find((k) => !catalogKind(k)?.staple);
  return main ? { ...m, parts: [...m.parts, { kind: main, sub: null, dishes: [], words: "" }] } : null;
}

/** The meals of one slot as checked: split to the shape; at a shared meal (`shared`: its plain plates, kinds.ts plainPlates;
 *  null at one person's own) a staple alone said with how often is the plate of it with the plain main, one said without is
 *  dropped. `dropped`: what was left out, in words. The same meal said twice is one meal when saved (addTemplates). */
export function checkMeals(meals: ReadMeal[], shared: string[][] | null): { meals: ReadMeal[]; dropped: string[] } {
  const out: ReadMeal[] = [], dropped: string[] = [];
  for (const m of meals.flatMap(splitMeal)) {
    const meal = shared && stapleAlone(m) ? withPlainMain(m, shared) : m;
    if (!meal) dropped.push(`${m.slot} "${m.quote}": ${m.parts.map((p) => p.kind).join(", ")} alone is no meal`);
    else if (meal.parts.length) out.push(meal);
  }
  return { meals: out, dropped };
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

const tplPartKey = (p: TemplatePart): string => (isKindPart(p) ? `k:${norm(p.kind)}|${norm(p.sub ?? "")}|${p.dish ? dishKey(p.dish) : ""}` : "items" in p ? `i:${p.items.map(dishKey).sort().join("|")}` : `l:${norm(p.from)}|${norm(p.kind ?? "")}`);
const tplKey = (t: MealTemplate): string => t.parts.map(tplPartKey).sort().join("+");

/** A part's words with a new reply's joined: each option once ("uttapam or dosa" said again stays "uttapam or dosa"). */
const orWords = (had: string | undefined, more: string): string =>
  [...new Set([had ?? "", more].flatMap((w) => w.split(" or ")).map((w) => w.trim()).filter(Boolean))].join(" or ");

/** The saved meals with the new ones added (new words only add): a meal already saved (the same categories, sub-kinds and named dishes)
 *  keeps its parts, the new words joining its parts' and a how-often said now standing; any other is added after them. */
export function addTemplates(saved: readonly MealTemplate[], added: readonly MealTemplate[]): MealTemplate[] {
  const out = saved.map((t) => ({ ...t, parts: [...t.parts] }));
  for (const t of added) {
    const had = out.find((x) => tplKey(x) === tplKey(t));
    if (!had) { out.push(t); continue; }
    had.parts = had.parts.map((p) => {
      const q = t.parts.find((x) => tplPartKey(x) === tplPartKey(p));
      return q && isKindPart(p) && isKindPart(q) && q.words ? { ...p, words: orWords(p.words, q.words) } : p;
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
