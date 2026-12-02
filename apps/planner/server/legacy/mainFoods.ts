// The main foods a dish is made of (owner, 28 Nov: "aloo paratha, aloo methi and aloo bhaji is potato three times in one
// day"): its catalog item's main ingredients, less what a plate's bread or rice is made of (atta, rice: every day, by design).
// A week keeps one protein food to its source's days (round 14: catalog data; owner, 28 Nov: "eggs a few times a week unless they said
// daily; paneer 2-3 times"), unless the family's own words have it more often. Read from the catalog's data only.
import { addDays } from "./dates";
import { CATALOG, catalogItem, catalogKind, isItemsPart, isKindPart, norm, proteinDays, proteinSourceOf, type CatalogItem, type MealTemplate, type TemplatePart } from "./kinds";
import { frequencyRange } from "./planChecks";

/** The most days of any 7 in a row one protein food comes, unless the family said more. */
export const FOOD_WEEK_DAYS = 3;
/** What the catalog's breads, rices and curd are made of: never a repeat. */
const STAPLE_FOODS = new Set(CATALOG.kinds.filter((k) => k.staple).flatMap((k) => k.items.flatMap((it) => it.ingredients.filter((x) => x.main).map((x) => x.name))));
const itemFoods = (it: CatalogItem) => it.ingredients.filter((x) => x.main && !STAPLE_FOODS.has(x.name)).map((x) => x.name);
const shared = (lists: string[][]) => (lists.length ? lists.reduce((a, b) => a.filter((x) => b.includes(x))) : []);

/** The main food every catalog item of a kind (one sub-kind when given) is made of: Egg egg, Gravy/Paneer paneer; none for a
 *  staple kind or a kind of many foods (Sabzi, Dal). */
export function kindFoods(kind: string, sub?: string | null): string[] {
  const k = catalogKind(kind);
  if (!k || k.staple) return [];
  return shared(k.items.filter((it) => !sub || norm(it.sub ?? "") === norm(sub)).map(itemFoods));
}

/** A dish's main foods by its catalog item (`item`, else its own name); a dish the catalog does not know: its kind's (`of`, the
 *  kind it was planned as: the family's "Omelet" of Egg is egg), else none. */
export function mainFoods(name: string, item?: string | null, of?: { kind: string | null; sub?: string | null }): string[] {
  const hit = catalogItem(item ?? name) ?? (item ? catalogItem(name) : null);
  if (hit) return hit.kind.staple ? [] : itemFoods(hit.item);
  return of?.kind ? kindFoods(of.kind, of.sub) : [];
}

/** A part's main foods: its named dish's, else its kind's; an {items} part's, the foods all its dishes share; a linked part's are
 *  the other meal's. */
const partFoods = (p: TemplatePart): string[] =>
  isKindPart(p) ? (p.dish ? mainFoods(p.dish, null, p) : kindFoods(p.kind, p.sub)) : isItemsPart(p) ? shared(p.items.map((n) => mainFoods(n))) : [];
/** The main foods a template's plate brings. */
export const templateFoods = (t: MealTemplate): string[] => [...new Set(t.parts.flatMap(partFoods))];

let proteinFoods: Set<string> | null = null;
/** The foods a week keeps to a few days: the protein ingredients whose source comes fewer than 7 days a week by the catalog's
 *  data (round 14: egg 4, paneer 2, rajma 2...; dal, curd and milk are everyday), each kept to its source's days (foodDays). */
export function weekFoods(): ReadonlySet<string> {
  if (proteinFoods) return proteinFoods;
  proteinFoods = new Set(Object.values(CATALOG.protein_sources ?? {}).filter((x) => x.days < 7).flatMap((x) => x.ingredients));
  return proteinFoods;
}
/** The most days of any 7 in a row a capped food comes: its protein source's days, else FOOD_WEEK_DAYS. */
export const foodDays = (food: string): number => { const src = proteinSourceOf(food); return src ? proteinDays(src) : FOOD_WEEK_DAYS; };

/** Does a plate come more days a week than FOOD_WEEK_DAYS by the family's words: daily, usually, "4/week", or kept to more days. */
const saidOften = (t: MealTemplate) => (frequencyRange(t.share ?? null)?.[1] ?? 0) > FOOD_WEEK_DAYS || (t.days?.length ?? 0) > FOOD_WEEK_DAYS;
/** The protein foods this home keeps to FOOD_WEEK_DAYS: weekFoods but those a plate of theirs has more often by their words. */
export function cappedFoods(templates: readonly MealTemplate[]): Set<string> {
  const often = new Set(templates.filter(saidOften).flatMap(templateFoods));
  return new Set([...weekFoods()].filter((f) => !often.has(f)));
}

/** Is a food's week full on a date: some 7 days in a row with that date already have it on FOOD_WEEK_DAYS other days (`dates`:
 *  the days it comes). */
export function weekFull(dates: ReadonlySet<string>, date: string, most: number = FOOD_WEEK_DAYS): boolean {
  const around = Array.from({ length: 13 }, (_, k) => k !== 6 && dates.has(addDays(date, k - 6)));
  return Array.from({ length: 7 }, (_, s) => around.slice(s, s + 7).filter(Boolean).length).some((n) => n >= most);
}
