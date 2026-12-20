// What stands in the way of a target still short after the last round (owner, 21 Dec): the planner's last round names it itself, in
// its left_out (plan.ts LeftOut: the family's rule in the way, and the change it would make if allowed: who, the meal, the days, the
// dish and what it replaces). Code only drops a change whose plate breaks a hard rule (check.ts checkPlan) and works out the day
// total each would reach; the still-short fact carries them as choices. Nothing changes until the family picks one, and a pick is
// a normal request. No model call words them.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { checkPlan } from "./check";
import { readUnknownNumbers } from "./loop";
import { dayNumbers, LABEL, plateNumbers, withMealPortions, type DishNumbers, type Gap, type NumbersBook, type NumbersRead } from "./nutrition";
import type { LeftOut } from "./plan";
import { platesFor, presentAt } from "./presence";
import { weekdayOf } from "../dates";
import { andList } from "../messages";
import type { Household, PlannedMeal } from "./types";
import type { HouseholdFacts } from "./setup";

/** The change on one meal: the dish onto the person's plate, in place of `instead` when given. */
function applied(m: PlannedMeal, h: Household, who: string, x: LeftOut): PlannedMeal {
  const plates = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree);
  const mine = plates.map((p) => (p.who !== who ? p : { ...p, dishes: [...p.dishes.filter((d) => !x.instead || norm(d) !== norm(x.instead)), ...(p.dishes.some((d) => norm(d) === norm(x.what)) ? [] : [x.what])] }));
  return { ...m, dishes: [...new Set([...m.dishes, x.what])], plates: mine };
}

const round = (v: number, kcal: boolean) => (kcal ? Math.round(v / 10) * 10 : Math.round(v));

/** The planner's changes in the way for each short person and target ("who|nutrient"), as plain lines with the day total code
 *  computed over the short days: "dinner kept light: Paneer tikka for Mom at Dinner on Mon 7 and Wed 9, in place of Salad (about
 *  52–58 g protein a day)". One for no short person and target, no such meal on its days, or a plate breaking a rule: dropped. */
export async function inTheWay(ask: Ask, i: { household: Household; plan: PlannedMeal[]; gaps: readonly Gap[]; numbers: NumbersBook; blockers: readonly LeftOut[];
  facts?: HouseholdFacts | null; log?: (l: string) => void }): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const log = i.log ?? (() => {});
  const groups = new Map<string, Gap[]>();
  for (const g of i.gaps) { const k = `${g.who}|${g.target.nutrient}`; groups.set(k, [...(groups.get(k) ?? []), g]); }
  if (!groups.size || !i.blockers.length) return out;
  const h = i.household;
  const name = (id: string) => h.tree.find((n) => n.id === id)?.name ?? id;
  const shortWho = [...new Set(i.gaps.map((g) => g.who))], shortKeys = [...new Set(i.gaps.map((g) => g.target.nutrient as string))];
  // A person named by id, by name or as listed ("wife (Ekta)"); a nutrient by its key or its word ("protein" for protein_g).
  const whoOf = (v = "") => shortWho.find((id) => [id, name(id), `${id} (${name(id)})`].some((x) => x.toLowerCase() === v.trim().toLowerCase())) ?? "";
  const keyOf = (v = "") => shortKeys.find((k) => k === v || k.split("_")[0] === v.toLowerCase() || LABEL[k as Gap["target"]["nutrient"]] === v.toLowerCase())
    ?? (shortKeys.length === 1 ? shortKeys[0]! : "");
  // Numbers held for this answer only: a dish named here reaches the dish book only when a plan puts it on a plate.
  const held = new Map<string, NumbersRead>();
  const book: NumbersBook = { of: (d) => { const x = held.get(norm(d)); return x ? { unit: x.unit, per: x.per, from: "model" } : i.numbers.of(d); }, keep: (read) => { for (const x of read) held.set(norm(x.dish), x); },
    ...(i.numbers.ingredients ? { ingredients: i.numbers.ingredients } : {}) };
  const numbersOf = (d: string): DishNumbers | null => book.of(d);
  for (const x of i.blockers.slice(0, 12)) {
    const who = whoOf(x.who), key = `${who}|${keyOf(x.nutrient)}`, gs = groups.get(key);
    if (!gs || !x.meal?.trim()) { log(`in the way: "${x.why}: ${x.what}" dropped, no short person and target or no meal named`); continue; }
    const k = gs[0]!.target.nutrient, kcal = k === "kcal";
    const short = gs.map((g) => g.date), days = x.days?.length ? x.days : short;
    const at = (m: PlannedMeal) => days.includes(m.date) && m.meal.trim().toLowerCase() === x.meal!.trim().toLowerCase() && m.status === "cook";
    const changed = i.plan.map((m) => (at(m) ? applied(m, h, who, x) : m));
    // Only the meals it changes: a plate that has the dish already is no day of the choice.
    const hits = changed.filter((m, n) => at(m) && JSON.stringify(m.plates) !== JSON.stringify(platesFor(i.plan[n]!, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree)));
    if (!hits.length) { log(`in the way: "${x.why}: ${x.what}" dropped, no ${x.meal} on its days it would change`); continue; }
    // A change whose plate breaks a rule code checks (a hard rule, a slot's list; a break the plan did not have) is never offered.
    const was = new Set(checkPlan(i.plan.filter(at), h, { locked: new Set() }).map((p) => `${p.key}|${p.text}`));
    const breaks = checkPlan(hits, h, { locked: new Set() }).filter((p) => !was.has(`${p.key}|${p.text}`));
    if (breaks.length) { log(`in the way: "${x.why}: ${x.what}" dropped, its plate breaks a rule (${breaks.map((p) => p.text).join("; ")})`); continue; }
    const got = await readUnknownNumbers(ask, h, hits, book, numbersOf, log, i.facts ?? null);
    const hh = withMealPortions(h, changed, { numbersOf });
    const withRows = got.added.size ? { ...hh, tree: hh.tree.map((n) => (got.added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...got.added.get(n.id)!] } : n)) } : hh;
    const totals = dayNumbers(plateNumbers(changed.filter((m) => short.includes(m.date)), withRows, numbersOf)).filter((d) => d.who === who && !d.partial).map((d) => round(d.numbers[k], kcal));
    const lo = Math.min(...totals), hi = Math.max(...totals);
    const on = andList(hits.map((m) => `${weekdayOf(m.date)} ${Number(m.date.slice(8))}`));
    const reach = totals.length ? ` (about ${lo === hi ? lo : `${lo}–${hi}`} ${LABEL[k]} a day)` : "";
    out.set(key, [...(out.get(key) ?? []), `${x.why.replace(/[\s.;:,]+$/, "")}: ${x.what} for ${name(who)} at ${hits[0]!.meal} on ${on}, ${x.instead ? `in place of ${x.instead}` : "added beside what they have"}${reach}`]);
  }
  log(`in the way: ${[...out].map(([k, v]) => `${k}: ${v.join("; ")}`).join(" | ") || "nothing named"}`);
  return out;
}
