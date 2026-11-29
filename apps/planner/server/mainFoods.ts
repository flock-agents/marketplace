// The main foods a dish is made of (owner, 28 Nov: "aloo paratha, aloo methi and aloo bhaji is potato three times in one
// day"): its catalog item's main ingredients, less what a plate's bread or rice is made of (atta, rice: every day, by design).
// A week keeps one protein food (egg, paneer, chicken) to a few days (owner, 28 Nov: "eggs a few times a week unless they said
// daily; paneer 2-3 times"), unless the family's own words have it more often. Read from the catalog's data only.
import { addDays } from "./dates";
import { CATALOG, catalogItem, catalogKind, isItemsPart, isKindPart, norm, type CatalogItem, type MealTemplate, type TemplatePart } from "./kinds";
import { frequencyRange } from "./planChecks";
import { keepsGoal, REGULARS } from "./score/factors";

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
/** The foods a week keeps to FOOD_WEEK_DAYS: what every item of a protein kind or sub-kind (one that keeps high_protein: Egg,
 *  Gravy/Paneer, Chicken) is made of; never a staple's (curd) nor an everyday food's that comes more often (dal, REGULARS). */
export function weekFoods(): ReadonlySet<string> {
  if (proteinFoods) return proteinFoods;
  const often = REGULARS.filter((r) => 7 / r.every > FOOD_WEEK_DAYS).map((r) => norm(r.kind));
  const places = CATALOG.kinds.filter((k) => !often.includes(norm(k.name))).flatMap((k) => [{ kind: k.name, sub: null as string | null }, ...k.subs.map((s) => ({ kind: k.name, sub: s.name }))]);
  proteinFoods = new Set(places.filter((x) => keepsGoal("high_protein", { name: x.sub ?? x.kind, kind: x.kind })).flatMap((x) => kindFoods(x.kind, x.sub)));
  return proteinFoods;
}

/** Does a plate come more days a week than FOOD_WEEK_DAYS by the family's words: daily, usually, "4/week", or kept to more days. */
const saidOften = (t: MealTemplate) => (frequencyRange(t.share ?? null)?.[1] ?? 0) > FOOD_WEEK_DAYS || (t.days?.length ?? 0) > FOOD_WEEK_DAYS;
/** The protein foods this home keeps to FOOD_WEEK_DAYS: weekFoods but those a plate of theirs has more often by their words. */
export function cappedFoods(templates: readonly MealTemplate[]): Set<string> {
  const often = new Set(templates.filter(saidOften).flatMap(templateFoods));
  return new Set([...weekFoods()].filter((f) => !often.has(f)));
}

/** Is a food's week full on a date: some 7 days in a row with that date already have it on FOOD_WEEK_DAYS other days (`dates`:
 *  the days it comes). */
export function weekFull(dates: ReadonlySet<string>, date: string): boolean {
  const around = Array.from({ length: 13 }, (_, k) => k !== 6 && dates.has(addDays(date, k - 6)));
  return Array.from({ length: 7 }, (_, s) => around.slice(s, s + 7).filter(Boolean).length).some((n) => n >= FOOD_WEEK_DAYS);
}
