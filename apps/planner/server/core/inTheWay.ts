// What stands in the way of a target still short after the last round (owner, 21 Dec): the planner's last round names it itself, in
// its left_out (plan.ts LeftOut: the family's rule in the way, and the change it would make if allowed: who, the meal, the days, the
// dish and what it replaces). Code only drops a change whose plate breaks a hard rule (check.ts checkPlan) and works out the day
// totals each would reach over the days it changes, and with more than one, the day totals with all of them together over the short
// days (fix round 31). The still-short fact carries them as facts; how to put them to the family is the Butler's own. Nothing
// changes unless the family asks, and an ask is a normal request. No model call words them.
import type { Ask } from "./ask";
import { norm } from "./catalog";
import { checkPlan } from "./check";
import { readUnknownNumbers } from "./loop";
import { dayNumbers, LABEL, plateNumbers, withMealPortions, type DishNumbers, type Gap, type NumbersBook, type NumbersRead, type Portion } from "./nutrition";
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

/** The planner's changes in the way for each short person and target ("who|nutrient"), as plain lines with the day totals code
 *  computed over the days that change alters: "dinner kept light: Paneer tikka for Mom at Dinner on Mon 7 and Wed 9, in place of
 *  Salad (about 52–58 g protein a day)". One for no short person and target, no such meal on its days, or a plate breaking a rule:
 *  dropped. With more than one kept for a person and target, one more line: the day totals with all of them applied together, over
 *  the short days ("All of these together: about 33–42 g protein a day"). */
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
  /** Day totals of one person and nutrient on a plan, over some dates, rounded as said (whole days only). */
  const totalsOn = (plan: PlannedMeal[], rows: Map<string, Portion[]>, who: string, k: Gap["target"]["nutrient"], dates: readonly string[]): number[] => {
    const hh = withMealPortions(h, plan, { numbersOf });
    const withRows = rows.size ? { ...hh, tree: hh.tree.map((n) => (rows.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...rows.get(n.id)!] } : n)) } : hh;
    return dayNumbers(plateNumbers(plan.filter((m) => dates.includes(m.date)), withRows, numbersOf)).filter((d) => d.who === who && !d.partial).map((d) => round(d.numbers[k], k === "kcal"));
  };
  const reachOf = (totals: number[], k: Gap["target"]["nutrient"]) => {
    const lo = Math.min(...totals), hi = Math.max(...totals);
    return totals.length ? `about ${lo === hi ? lo : `${lo}–${hi}`} ${LABEL[k]} a day` : "";
  };
  /** Each person and target's changes kept, in order, with the default portions read for them: for the all-together line. */
  const kept = new Map<string, { x: LeftOut; at: (m: PlannedMeal) => boolean; added: Map<string, Portion[]> }[]>();
  for (const x of i.blockers.slice(0, 12)) {
    const who = whoOf(x.who), key = `${who}|${keyOf(x.nutrient)}`, gs = groups.get(key);
    if (!gs || !x.meal?.trim()) { log(`in the way: "${x.why}: ${x.what}" dropped, no short person and target or no meal named`); continue; }
    const k = gs[0]!.target.nutrient;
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
    // Only the days this change alters (eval 6: a day it leaves as it is set the low end of its range).
    const reach = reachOf(totalsOn(changed, got.added, who, k, hits.map((m) => m.date)), k);
    const on = andList(hits.map((m) => `${weekdayOf(m.date)} ${Number(m.date.slice(8))}`));
    out.set(key, [...(out.get(key) ?? []), `${x.why.replace(/[\s.;:,]+$/, "")}: ${x.what} for ${name(who)} at ${hits[0]!.meal} on ${on}, ${x.instead ? `in place of ${x.instead}` : "added beside what they have"}${reach ? ` (${reach})` : ""}`]);
    kept.set(key, [...(kept.get(key) ?? []), { x, at, added: got.added }]);
  }
  // More than one change for a person and target: the day totals with all of them applied together, over the short days.
  for (const [key, xs] of kept) {
    if (xs.length < 2) continue;
    const [who] = key.split("|") as [string], gs = groups.get(key)!, k = gs[0]!.target.nutrient;
    const together = i.plan.map((m) => xs.reduce((acc, c) => (c.at(m) ? applied(acc, h, who, c.x) : acc), m));
    const rows = new Map<string, Portion[]>();
    for (const c of xs) for (const [id, rs] of c.added) rows.set(id, [...(rows.get(id) ?? []), ...rs.filter((r) => !(rows.get(id) ?? []).some((y) => norm(y.dish) === norm(r.dish)))]);
    const reach = reachOf(totalsOn(together, rows, who, k, gs.map((g) => g.date)), k);
    if (reach) out.set(key, [...out.get(key)!, `All of these together: ${reach}`]);
  }
  log(`in the way: ${[...out].map(([k, v]) => `${k}: ${v.join("; ")}`).join(" | ") || "nothing named"}`);
  return out;
}
