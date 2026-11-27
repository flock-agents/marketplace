// What a complete plate is (design 07 "A complete plate is learned"): the household's learned plates for each meal and each
// person who differs, what a plate lacks by one, and the one question asked when a lunch or dinner of one whole dish is not
// settled ("Is pasta the whole dinner, or do you have something with it?"). Pure: reads only what it is given.
import { dishKey } from "../dishText";
import { isItemsPart, isLinkedPart, matchDish, type TemplatePart } from "../kinds";
import type { LibraryDish, Slot, SlotDay } from "../slotStore";
import type { MealGap } from "./flags";
import type { PlateShape } from "./profile";
import type { DishView, Meal } from "./types";
import { roleOfKind } from "./views";
import { mealCategory } from "./window";

type PlateDish = Pick<DishView, "kind" | "role">;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The plate that holds for a person at a meal: their own before the house's, one of a kind on their plate before the meal's
 *  own. None: only the usual rule (a main and their staple, or a dish that is a meal by itself). */
export function shapeFor(shapes: PlateShape[], meal: Meal, who: string, plate: PlateDish[]): PlateShape | null {
  const rank = (s: PlateShape) => (s.who ? 0 : 2) + (s.kind ? 0 : 1);
  return shapes.filter((s) => s.meal === meal && (!s.who || same(s.who, who)) && (!s.kind || plate.some((d) => !!d.kind && same(d.kind, s.kind!))))
    .sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Does a dish keep a need: a main (a dish that is a meal by itself is one), rice or bread, a side, or a dish of that kind. */
function keeps(need: string, d: PlateDish): boolean {
  if (need === "main") return d.role === "main" || d.role === "complete";
  if (need === "staple" || need === "side") return d.role === need;
  return !!d.kind && same(d.kind, need);
}
const NEED_SAID: Record<string, string> = { main: "no main dish", staple: "no rice or bread they can eat", side: "nothing on the side" };

/** What a plate lacks of what a learned plate needs, in words; nothing: null. */
export function shapeLacks(shape: PlateShape, plate: PlateDish[]): string | null {
  const missing = shape.needs.filter((n) => !plate.some((d) => keeps(n, d)));
  return missing.length ? missing.map((n) => NEED_SAID[n] ?? `no ${n.toLowerCase()}`).join(", ") : null;
}

// ── The question ──

/** A meal as the family described it or the plan has it, for everyone: its meal, its dishes with their kinds. */
export type PlateSeen = { meal: Meal; dishes: { name: string; kind: string | null }[] };
/** The question's id, the same every time: answered or skipped, it is never asked again (set_answered). */
export const PLATE_GAP_ID = "plate";
/** The meals where one whole dish may or may not be all of it (a breakfast of poha is). */
const ASKED_AT: readonly Meal[] = ["lunch", "dinner"];

/** Is a meal of one whole dish left open by the house's plates: none of its kind there, and the meal's own (if any) not kept. */
function open(s: PlateSeen, shapes: PlateShape[]): boolean {
  const plate = s.dishes.map((d) => ({ kind: d.kind, role: roleOfKind(d.kind) }));
  if (!ASKED_AT.includes(s.meal) || plate.length !== 1 || plate[0].role !== "complete") return false;
  const shape = shapeFor(shapes.filter((x) => !x.who), s.meal, "", plate);
  return !shape?.kind && (!shape || !!shapeLacks(shape, plate));
}

/** The one question about a complete plate, for the first such open meal; none: null. */
export function plateGap(seen: PlateSeen[], shapes: PlateShape[]): MealGap | null {
  const s = seen.find((x) => open(x, shapes));
  if (!s) return null;
  const dish = s.dishes[0].name;
  return { id: PLATE_GAP_ID, ask: `Is ${dish.toLowerCase()} the whole ${s.meal}, or do you have something with it?`, why: `${dish} alone at ${s.meal}: a full plate or not`,
    topic: "meals" };
}

/** A template part's dishes: a kind in the family's words, their own dishes, another meal's dish. */
function partDishes(p: TemplatePart): PlateSeen["dishes"] {
  if (isItemsPart(p)) return p.items.map((name) => ({ name, kind: matchDish(name)?.kind ?? null }));
  if (isLinkedPart(p)) return [{ name: p.kind ?? p.from, kind: p.kind ?? null }];
  return [{ name: p.dish ?? p.words ?? p.kind, kind: p.kind }];
}
/** The meals as the family described them: each way a meal is plated (its templates); an add-on is part of its meal. */
export function describedPlates(slots: Slot[]): PlateSeen[] {
  return slots.filter((s) => s.kind !== "addon").flatMap((s) => (s.templates ?? []).map((t) => ({ meal: mealCategory(s, slots), dishes: t.parts.flatMap(partDishes) })));
}
/** The meals as planned: each slot-day's dishes for everyone, with their kinds (the library's at that meal, else the catalog's). */
export function plannedPlates(days: SlotDay[], slots: Slot[], library: LibraryDish[]): PlateSeen[] {
  return days.flatMap((d) => {
    const slot = slots.find((s) => same(s.name, d.slot));
    if (!slot || slot.kind === "addon" || d.skip || !d.dishes.length) return [];
    const kindOf = (name: string) => library.find((x) => x.key === dishKey(name) && same(x.slot, d.slot))?.kind ?? matchDish(name)?.kind ?? null;
    return [{ meal: mealCategory(slot, slots), dishes: d.dishes.filter((x) => !x.for_people.length).map((x) => ({ name: x.dish, kind: kindOf(x.dish) })) }];
  });
}
