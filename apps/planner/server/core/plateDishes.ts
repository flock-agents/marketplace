// Each person's plate dish by dish, for the Week page's person tabs (owner, 16 Dec; mockup "Week page — person tabs"): every
// dish on their plate at a home meal with their portion (servingsOf, the same count the plate's numbers add up), the dish's
// measure and that portion's numbers, and the dishes of their own in place of the meal's. Pure: code looks up and multiplies,
// it never reads words. The plate's own totals stay plateNumbers' (they also count extras on a dish).
import { platesFor, presentAt } from "./presence";
import { addedAt, servingsOf, tracked, type DishNumbers, type Measure, type Numbers } from "./nutrition";
import { dishKey } from "./shapes";
import type { Household, PlannedMeal } from "./types";

/** One dish on a person's plate: their count of its measure (null: no portion yet) and that portion's numbers (null: not counted,
 *  as plateNumbers lists it in `unknown`). `unit` null: the dish's numbers are not read yet. */
export type PlateDish = { dish: string; count: number | null; unit: Measure | null; numbers: Numbers | null;
  /** A dish the family added to this meal for them (owner, 18 Dec): its id (to step or remove it), who added it, and whether its
   *  numbers are an estimate. Listed after the meal's dishes. */
  added?: { id: string; by: string; estimated: boolean } };
/** A dish of their own on the plate in place of one of the meal's ("vegetable pulao instead of the soup"); `instead` null when the
 *  meal lost no dish for it (an extra dish of theirs). */
export type OwnDish = { dish: string; instead: string | null };
export type PlateDishes = { dishes: PlateDish[]; own: OwnDish[]; packed: boolean };

/** The key plateDishes answers by: the person, the date and the meal, as a plate names them. */
export const plateKey = (who: string, date: string, meal: string): string => `${who}|${date}|${meal.trim().toLowerCase()}`;

const times = (per: Numbers, n: number): Numbers =>
  Object.fromEntries(Object.entries(per).map(([k, v]) => [k, v * n])) as Numbers;

/** Each tracked person's plate at each cooked meal, dish by dish: the plates plateNumbers adds up, in the same order, with the same
 *  counts (a revise round's change of one meal's portion too). */
export function plateDishes(plan: readonly PlannedMeal[], h: Household, numbersOf: (dish: string) => DishNumbers | null): Map<string, PlateDishes> {
  const people = new Map(tracked(h).map((p) => [p.id, p]));
  const out = new Map<string, PlateDishes>();
  for (const m of plan) {
    if (m.status !== "cook") continue;
    for (const plate of platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)) {
      const person = people.get(plate.who);
      if (!person) continue;
      const dishes = plate.dishes.map((dish): PlateDish => {
        const n = numbersOf(dish);
        const count = servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date);
        return { dish, count, unit: n?.unit ?? null, numbers: n && count !== null ? times(n.per, count) : null };
      });
      for (const a of addedAt(person, m.date, m.meal))
        dishes.push({ dish: a.dish, count: a.count, unit: a.unit, numbers: times(a.per, a.count), added: { id: a.id, by: a.by, estimated: !!a.estimated } });
      const mealKeys = new Set(m.dishes.map(dishKey)), plateKeys = new Set(plate.dishes.map(dishKey));
      const left = m.dishes.filter((x) => !plateKeys.has(dishKey(x)));
      // "Instead of" only when one dish of the meal is left out for one of their own: never paired by list order (review M7).
      const mine = plate.dishes.filter((x) => !mealKeys.has(dishKey(x)));
      const own = mine.map((dish): OwnDish => ({ dish, instead: mine.length === 1 && left.length === 1 ? left[0]! : null }));
      out.set(plateKey(plate.who, m.date, m.meal), { dishes, own, packed: !!plate.packed });
    }
  }
  return out;
}
