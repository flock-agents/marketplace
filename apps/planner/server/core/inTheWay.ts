// What the plan left out, for the Butler (owner, 21 Dec 2026: "left_out goes to the Butler as the planner wrote it, with code's
// numbers; the Butler phrases it"). Each entry is the planner's own (plan.ts LeftOut). For one that names a person, a nutrient and a
// meal (a change one of the family's rules keeps out), code adds that person's day totals over the days the change would alter,
// as they would be with it. Nothing is dropped, grouped or turned into choices; nothing changes unless the family asks.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { readUnknownNumbers } from "./loop";
import { dayNumbers, LABEL, plateNumbers, withMealPortions, type DishNumbers, type Nutrient, type NumbersBook, type NumbersRead } from "./nutrition";
import type { LeftOut } from "./plan";
import { platesFor, presentAt } from "./presence";
import type { Household, PlannedMeal } from "./types";
import type { HouseholdFacts } from "./setup";

/** A left-out entry as the Butler gets it: the planner's words, the person by name, and code's day totals when it has them. */
export type LeftOutFact = { what: string; why: string; who?: string; meal?: string; days?: string[]; instead?: string | null; day_totals?: string };

/** The change on one meal: the dish onto the person's plate, in place of `instead` when given. */
function applied(m: PlannedMeal, h: Household, who: string, x: LeftOut): PlannedMeal {
  const plates = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree);
  const mine = plates.map((p) => (p.who !== who ? p : { ...p, dishes: [...p.dishes.filter((d) => !x.instead || norm(d) !== norm(x.instead)), ...(p.dishes.some((d) => norm(d) === norm(x.what)) ? [] : [x.what])] }));
  return { ...m, dishes: [...new Set([...m.dishes, x.what])], plates: mine };
}

const round = (v: number, kcal: boolean) => (kcal ? Math.round(v / 10) * 10 : Math.round(v));
const NUTRIENTS = Object.keys(LABEL) as Nutrient[];

/** Each left-out entry, in the planner's order, with code's day totals where it names a person, a nutrient and a meal on the plan. */
export async function leftOutFacts(ask: Ask, i: { household: Household; plan: PlannedMeal[]; numbers?: NumbersBook; leftOut: readonly LeftOut[];
  facts?: HouseholdFacts | null; log?: (l: string) => void }): Promise<LeftOutFact[]> {
  const h = i.household, log = i.log ?? (() => {});
  const person = (v = "") => h.tree.find((n) => n.kind === "person" && [n.id, n.name, `${n.id} (${n.name})`].some((x) => x.toLowerCase() === v.trim().toLowerCase())) ?? null;
  const nutrientOf = (v = ""): Nutrient | null => NUTRIENTS.find((k) => k === v || k.split("_")[0] === v.toLowerCase() || LABEL[k] === v.toLowerCase()) ?? null;
  // Numbers held for this answer only: a dish named here reaches the dish book only when a plan puts it on a plate.
  const held = new Map<string, NumbersRead>();
  const base = i.numbers;
  const book: NumbersBook | null = base ? { of: (d) => { const x = held.get(norm(d)); return x ? { unit: x.unit, per: x.per, from: "model" } : base.of(d); },
    keep: (read) => { for (const x of read) held.set(norm(x.dish), x); }, ...(base.ingredients ? { ingredients: base.ingredients } : {}) } : null;
  const out: LeftOutFact[] = [];
  for (const x of i.leftOut) {
    const who = person(x.who), k = nutrientOf(x.nutrient);
    const fact: LeftOutFact = { what: x.what, why: x.why, ...(who ? { who: who.name } : x.who ? { who: x.who } : {}), ...(x.meal ? { meal: x.meal } : {}),
      ...(x.days?.length ? { days: x.days } : {}), ...(x.who && x.instead !== undefined ? { instead: x.instead } : {}) };
    out.push(fact);
    if (!book || !who || !k || !x.meal?.trim()) continue;
    const at = (m: PlannedMeal) => (!x.days?.length || x.days.includes(m.date)) && m.meal.trim().toLowerCase() === x.meal!.trim().toLowerCase() && m.status === "cook";
    const changed = i.plan.map((m) => (at(m) ? applied(m, h, who.id, x) : m));
    // Only the meals it changes: a plate that has the dish already is no day of it.
    const hits = changed.filter((m, n) => at(m) && JSON.stringify(m.plates) !== JSON.stringify(platesFor(i.plan[n]!, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)));
    if (!hits.length) continue;
    const numbersOf = (d: string): DishNumbers | null => book.of(d);
    const got = await readUnknownNumbers(ask, h, hits, book, numbersOf, log, i.facts ?? null);
    const hh = withMealPortions(h, changed, { numbersOf });
    const withRows = got.added.size ? { ...hh, tree: hh.tree.map((n) => (got.added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...got.added.get(n.id)!] } : n)) } : hh;
    const dates = hits.map((m) => m.date);
    const totals = dayNumbers(plateNumbers(changed.filter((m) => dates.includes(m.date)), withRows, numbersOf)).filter((d) => d.who === who.id && !d.partial).map((d) => round(d.numbers[k], k === "kcal"));
    if (!totals.length) continue;
    const lo = Math.min(...totals), hi = Math.max(...totals);
    fact.day_totals = `about ${lo === hi ? lo : `${lo}–${hi}`} ${LABEL[k]} a day for ${who.name} on those days, with it`;
  }
  if (out.length) log(`left out: ${out.map((x) => `${x.what} (${x.why})${x.day_totals ? `: ${x.day_totals}` : ""}`).join(" | ")}`);
  return out;
}
