// Which meals a family has, from what they say (owner, 29 Dec; live 28 Dec: "And protein packed dinner" was kept as a wish for
// Dinner, no Dinner was on the family's meals, and none was ever planned). Two rules:
// - everyone has Breakfast, Lunch and Dinner once the first plan is made, except one they asked to leave out or eat elsewhere;
// - a wish for a meal the family does not have yet ("something light for evening snack") adds that meal. In the setup the read
//   writes that meal itself (read.ts); here is the same for the fields the Butler sends (planner_tell, planner_update_plan), which
//   no model reads. Adding a meal plans nothing: the Butler asks for that with planner_update_plan (owner, 21 and 30 Dec).
import type { Household, RoutineMeal } from "./types";

const MAIN = ["Breakfast", "Lunch", "Dinner"];
const low = (s: unknown) => String(s ?? "").trim().toLowerCase();
const wordsOf = (s: string) => low(s).split(/[^a-z0-9]+/).filter(Boolean).map((w) => w.replace(/s$/, ""));
const isMain = (name: string) => MAIN.some((m) => low(m) === low(name));
const idOf = (name: string) => low(name).replace(/[^a-z0-9]+/g, "-");

/** The slot a name means: the same name, else, for a meal other than the main three, one whose words hold it ("snack" is the
 *  Evening snack; "lunch box" is Lunch). */
export function slotFor(meals: readonly RoutineMeal[], name: string): RoutineMeal | undefined {
  const same = meals.find((m) => low(m.name) === low(name) || low(m.id) === low(name));
  if (same || isMain(name)) return same;
  const w = wordsOf(name);
  return meals.find((m) => { const h = wordsOf(m.name); return h.length > 0 && (w.every((x) => h.includes(x)) || h.every((x) => w.includes(x))); });
}

/** When a meal other than the main three is eaten, when nobody said. */
const timeOf = (name: string): string => (/morning|brunch|school|recess/i.test(name) ? "11:00" : /bed|night/i.test(name) ? "21:00" : "17:00");
/** "meals" or "every meal" name no one meal. */
const NO_MEAL = /^(all|any|every|each)?\s*(meals?|food|day)?$/i;

/** The names of the meals `now` has and `had` did not: new ones, ones for more dates, ones that became every day. */
export const mealsAdded = (had: readonly RoutineMeal[], now: readonly RoutineMeal[]): string[] => now.filter((m) => {
  const before = had.find((x) => low(x.name) === low(m.name));
  return !before || (!!before.dates?.length && (!m.dates?.length || m.dates.some((x) => !before.dates!.includes(x))));
}).map((m) => m.name);

/** The left-out meals ("breakfast") a wish asks for after all: they are planned again. */
export const wishedBack = (left: readonly string[], meals: readonly string[]): string[] =>
  left.filter((l) => meals.some((m) => low(m) === low(l)));

export type Wish = { meals: string[]; /** A person's own wish: their node id; null: the family's. */ person: string | null; /** Only these dates; none: every day. */ dates?: string[] };

/** The meals with one more for every meal a wish names that is not there. A person's own snack is for them alone, and another
 *  person's wish for it brings them to it; a main meal is always the family's. `added`: the names of the new ones. */
export function withWishedMeals(meals: RoutineMeal[], wishes: readonly Wish[]): { meals: RoutineMeal[]; added: string[] } {
  let out = meals;
  const added: string[] = [];
  for (const w of wishes) {
    for (const raw of w.meals) {
      const name = raw.trim();
      if (NO_MEAL.test(name)) continue;
      const had = slotFor(out, name);
      if (had) {
        // It was for some dates only: these dates join them, and an every-day wish makes it every day.
        if (had.dates?.length) {
          // Whose it is widens the same way: the family's wish makes it everyone's, another person's brings them to it.
          const { dates: on, for: whose, ...bare } = had;
          const rest: RoutineMeal = whose?.length && w.person ? { ...bare, for: [...new Set([...whose, w.person])] } : bare;
          const next: RoutineMeal = w.dates?.length ? { ...rest, dates: [...new Set([...on!, ...w.dates])].sort() } : rest;
          out = out.map((m) => (m === had ? next : m));
          if (!w.dates?.length || w.dates.some((x) => !on!.includes(x))) added.push(had.name);
          continue;
        }
        if (had.for?.length && !(w.person && had.for.includes(w.person)) && !w.dates) {
          const { for: who, ...rest } = had;
          out = out.map((m) => (m === had ? (w.person ? { ...rest, for: [...who!, w.person] } : rest) : m));
        }
        continue;
      }
      added.push(name.charAt(0).toUpperCase() + name.slice(1));
      out = [...out, { id: idOf(name), name: added[added.length - 1]!, weekdays: [], off: [],
        ...(w.dates?.length ? { dates: w.dates } : {}), ...(isMain(name) ? {} : { time: timeOf(name), ...(w.person ? { for: [w.person] } : {}) }) }];
    }
  }
  return { meals: out, added };
}

/** The household with Breakfast, Lunch and Dinner, but for the ones they left out (`skipped`, "breakfast") or nobody has at home
 *  (someone's place for that meal is "out", and no slot was made for it). The same household when none is missing. */
export function withMainMeals(h: Household, skipped: readonly string[]): Household {
  const left = new Set(skipped.map(low));
  const missing = MAIN.filter((m) => !slotFor(h.routine.meals, m) && !left.has(low(m)) && !h.routine.where.some((w) => low(w.meal) === low(m) && w.where === "out"));
  return missing.length ? { ...h, routine: { ...h.routine, meals: [...h.routine.meals, ...missing.map((name) => ({ id: idOf(name), name, weekdays: [], off: [] }))] } } : h;
}
