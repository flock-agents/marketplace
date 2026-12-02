// What comes with every meal of a slot (design 06), worked out the eval's own way from the slot's meals, so Eval 2 can tell a
// staple (exempt from rotation, never a dish of its own on a plate) from a dish that should rotate. The setup saves no past
// week any more: a slot's meals are all there is.
import { catalogKindNamed } from "./catalog";
import type { SavedPart } from "./result";
import type { TruthPart } from "./truth";

type Meal = { parts: readonly (TruthPart | SavedPart)[] };

/** The staple kinds of a slot's meals, lowercased: each catalog staple kind they name (roti, rice, curd), as the app derives
 *  them (server/kinds.ts mealKinds). A side on every plate (a chutney, a salad) still rotates. A linked part's kind is the
 *  other meal's, not this one's. */
export function stapleKinds(meals: readonly Meal[]): Set<string> {
  return new Set(meals.flatMap((m) => m.parts.flatMap((p) => ("kind" in p && !("from" in p) && catalogKindNamed(p.kind)?.staple ? [p.kind.toLowerCase()] : []))));
}

/** The mean number of parts of a slot's meals (the shape a plan is compared with, tracked only); null with none. */
export function meanParts(meals: readonly Meal[]): number | null {
  return meals.length ? meals.reduce((a, m) => a + m.parts.length, 0) / meals.length : null;
}
