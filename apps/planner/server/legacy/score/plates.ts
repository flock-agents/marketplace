// What a complete plate is (design 07 "A complete plate is learned"): the household's learned plates for each meal and each
// person who differs, what a plate lacks by one, how full a plate is by its home's usual plate (learned, else the catalog's for
// their cuisine), and the question asked once for each lunch or dinner of one whole dish not settled ("Is pasta the whole
// dinner, or do you have something with it?"). Pure: reads only what it is given.
import { dishKey } from "../dishText";
import { catalogItem, catalogKind, cuisinePlates, isItemsPart, isLinkedPart, matchDish, type TemplatePart } from "../kinds";
import type { LibraryDish, Slot, SlotDay } from "../slotStore";
import type { MealGap } from "./flags";
import type { PlateShape } from "./profile";
import type { DishView, EaterView, Meal, MealView, Measure } from "./types";
import { roleOfKind } from "./views";
import { mealCategory } from "./window";
import { ruleImpact } from "../ruleImpact";

type PlateDish = Pick<DishView, "kind" | "role"> & { name?: string };
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The plate that holds for a person at a meal: their own before the house's, one of a kind on their plate before the meal's
 *  own. None: only the usual rule (a main and their staple, or a dish that is a meal by itself). */
export function shapeFor(shapes: PlateShape[], meal: Meal, who: string, plate: PlateDish[]): PlateShape | null {
  const rank = (s: PlateShape) => (s.who ? 0 : 2) + (s.kind ? 0 : 1);
  return shapes.filter((s) => s.meal === meal && (!s.who || same(s.who, who)) && (!s.kind || plate.some((d) => !!d.kind && same(d.kind, s.kind!))) && !onOtherStaple(s, plate))
    .sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** Is the plate another of the home's ways of having the meal: the house's plate names its rice or bread ("lunch comes with
 *  roti and sabzi") and the plate is on another one (rice and dal: a whole plate in a North Indian home, dal is its main).
 *  Then the house's plate says nothing of it, nor of a whole dish that is the meal by itself; a person's own plate ("Nana has
 *  his phulkas") always holds for them. */
function onOtherStaple(s: PlateShape, plate: PlateDish[]): boolean {
  const staples = s.needs.filter((n) => roleOfKind(n) === "staple");
  // A whole dish that is the meal by itself (pav bhaji, idli with sambar: manual test 30 Nov, "Arun: no dal") is another
  // way of having it too: the roti-sabzi plate's dal is that plate's.
  if (s.who) return false;
  if (!s.kind && plate.some((d) => d.role === "complete") && !staples.some((n) => plate.some((d) => keeps(n, d)))) {
    if (shapeLacks(s, plate)) ruleImpact({ stage: "score", rule: "plates.wholeDishPlate", quote: plate.map((d) => d.kind).join(", "), before: shapeLacks(s, plate), after: null, effect: "dropped" });
    return true;
  }
  return staples.length > 0 && plate.some((d) => d.role === "staple") && !staples.some((n) => plate.some((d) => keeps(n, d)));
}

/** Does a dish keep a need: a main (a dish that is a meal by itself is one), rice or bread, a side, or a dish of that kind. */
function keeps(need: string, d: PlateDish): boolean {
  if (need === "main") return d.role === "main" || d.role === "complete";
  if (need === "staple" || need === "side") return d.role === need;
  // A dish of the catalog keeps its own kind too, whatever kind it was saved under (G3: bisi bele bath read as a khichdi).
  const own = d.name ? catalogItem(d.name)?.kind.name : undefined;
  return (!!d.kind && same(d.kind, need)) || (!!own && same(own, need));
}
const NEED_SAID: Record<string, string> = { main: "no main dish", staple: "no rice or bread they can eat", side: "nothing on the side" };

/** What a plate lacks of what a learned plate needs, in words; nothing: null. */
export function shapeLacks(shape: PlateShape, plate: PlateDish[]): string | null {
  const missing = shape.needs.filter((n) => !plate.some((d) => keeps(n, d)));
  return missing.length ? missing.map((n) => NEED_SAID[n] ?? `no ${n.toLowerCase()}`).join(", ") : null;
}

/** How full a person's plate is, 0 to 10: the share of what their home's plate needs that it has (the learned plate's needs,
 *  else the closest of their cuisine's usual ways); neither known: null. */
export function plateFullness(m: Pick<MealView, "meal" | "cuisines" | "ways">, e: Pick<EaterView, "name" | "plate">, plates: PlateShape[]): Measure {
  const shape = shapeFor(plates, m.meal, e.name, e.plate);
  // The plate learned for them, else this meal's own plates or the usual ones of their cuisine, whichever it keeps best.
  const ways = shape ? [shape.needs] : [...(m.ways ?? []), ...cuisinePlates(m.meal, m.cuisines)];
  if (!ways.length) return null;
  const lacking = (w: string[]) => w.filter((n) => !e.plate.some((d) => keeps(n, d)));
  const share = (w: string[]) => (w.length ? 1 - lacking(w).length / w.length : 1);
  const best = [...ways].sort((a, b) => share(b) - share(a))[0];
  const lacks = lacking(best).map((n) => NEED_SAID[n] ?? `no ${n.toLowerCase()}`);
  return { value: Math.round(100 * share(best)) / 10, reason: `${e.name}: ${lacks.length ? lacks.join(", ") : "the usual plate"}` };
}

// ── The question ──

/** A meal as the family described it or the plan has it, for everyone: its meal, its dishes with their kinds. */
export type PlateSeen = { meal: Meal; dishes: { name: string; kind: string | null }[] };
const PLATE_GAP = "plate:";
/** A question's id, its meal and its one dish's kind ("plate:dinner|Pasta"): answered or skipped, that one is never asked again
 *  (set_answered). */
const idOf = (s: PlateSeen) => plateIdOf(s.meal, s.dishes[0].kind ?? "");
/** The id of the question about a meal's plate of a kind ("plate:dinner|Pasta"): the one key it is asked once by, whoever asks
 *  it (the setup's question, or a plan's about what goes with it). */
export const plateIdOf = (meal: Meal, kind: string): string => `${PLATE_GAP}${meal}|${kind}`;
/** The meals where one whole dish may or may not be all of it (a breakfast of poha is). */
const ASKED_AT: readonly Meal[] = ["lunch", "dinner"];

/** Is it a question's id: a lunch or dinner and a catalog kind. */
export function isPlateGapId(id: string): boolean {
  if (!id.startsWith(PLATE_GAP)) return false;
  const [meal, kind] = id.slice(PLATE_GAP.length).split("|");
  return ASKED_AT.includes(meal as Meal) && !!kind && catalogKind(kind)?.name === kind;
}

/** Is a meal of one whole dish left open by the house's plates: none of its kind there, and the meal's own (if any) not kept. */
function open(s: PlateSeen, shapes: PlateShape[]): boolean {
  const plate = s.dishes.map((d) => ({ kind: d.kind, role: roleOfKind(d.kind) }));
  if (!ASKED_AT.includes(s.meal) || plate.length !== 1 || plate[0].role !== "complete") return false;
  const shape = shapeFor(shapes.filter((x) => !x.who), s.meal, "", plate);
  return !shape?.kind && (!shape || !!shapeLacks(shape, plate));
}

/** The question about a complete plate, for the first open meal not asked before (`closed`: ids answered or skipped); none: null. */
export function plateGap(seen: PlateSeen[], shapes: PlateShape[], closed: string[]): MealGap | null {
  const s = seen.find((x) => open(x, shapes) && !closed.includes(idOf(x)));
  if (!s) return null;
  const dish = s.dishes[0].name;
  return { id: idOf(s), ask: `Is ${dish.toLowerCase()} the whole ${s.meal}, or do you have something with it?`, why: `${dish} alone at ${s.meal}: a full plate or not`,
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
