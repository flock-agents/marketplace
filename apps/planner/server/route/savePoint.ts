// The save point (route step 5): the ONE place the planned meals are written. Every write names its scope (route/scope.ts) and
// the meals its reply names; the save point writes in the caller's transaction, compares the meals before and after, and
// refuses the whole write (nothing saved, logged, a test failure) only for what breaks the data's integrity (owner, exp.5):
//   - a meal outside the scope changed;
//   - a changed meal is not named in the reply;
//   - a dish on someone's plate breaks their hard food rule (an allergy, an avoid, a fast, a diet).
// One dish twice on someone's plate, identical (the family's rice and their own rice), is tidied: one row kept, the family's,
// logged (savePoint.merged). Whether two different dishes on one plate make sense, a dish type planned as a dish, a meal below
// its bar with nothing said: the model's judgement and the score's, logged here (savePoint.found), never a refusal.
// Writes that change no meal's food (a name, history older than the plan keeps, a feedback mark) are upkeep: checked that no
// meal's dishes changed. Nothing else writes slot_days, slot_dishes or dish_ingredients (leakGuard.test.ts).
import { dishKey } from "../dishText";
import type { Db } from "../family";
import { slotDayKey } from "../planDays";
import { ruleImpact } from "../ruleImpact";
import { HISTORY_WEEKS, listSlotDays, seedSlotDays, slotDayById, type Change, type SlotDay, type SlotDayInput, type SlotDishInput } from "../slotStore";
import { doublePlatesOf, hardBreaksOf, kindOfDish, typesAsDishesOf, weekFor } from "./checks";
import { catalogDishId } from "../kinds";
import { inScope, keyOf, scopeOf, type MealRef, type Scope } from "./scope";
import * as raw from "./slotWrites";

/** A write of the planned meals: what is put (a slot-day's fields given, its dishes replaced when given) and dropped. */
export type PlanWrite = {
  scope: Scope;
  put?: (SlotDayInput & { date: string })[];
  drop?: MealRef[];
  /** The meals the reply names; "answer": the operation answers with the saved meals themselves (an agent's tool call). */
  said: ReadonlySet<string> | "answer";
  /** The changed meals below their bar, and those of them a note or a question says. */
  bars?: { below: ReadonlySet<string>; explained: ReadonlySet<string> };
  /** A silent data migration (owner: logs only): its scope is checked; what it finds wrong with a meal is logged, never refused
   *  (the family's meals as they had them are moved, nothing decided). */
  migration?: true;
};
export type SavedDiff = { changed: string[]; after: SlotDay[] };

export class SaveRefused extends Error {
  constructor(readonly scope: Scope, readonly problems: string[]) { super(`save refused (${scope.kind}: ${scope.why}): ${problems.join("; ")}`); }
}
/** The refusals since the last clear (tests assert none). */
const refused: SaveRefused[] = [];
export const saveRefusals = (): readonly SaveRefused[] => refused;
export const clearSaveRefusals = (): void => { refused.length = 0; };

/** A meal's food as saved: eaten out or not, its people, each dish with who it is for and not for. */
const stateOf = (d: SlotDay | undefined): string => (d ? JSON.stringify([d.skip ?? null, [...d.people].map((p) => p.toLowerCase()).sort(),
  d.dishes.map((x) => [dishKey(x.dish), [...x.for_people].sort(), [...x.not_for].sort()]).sort()]) : "none");
const byKey = (xs: SlotDay[]) => new Map(xs.filter((d) => !!d.date).map((d) => [slotDayKey(d.date!, d.slot), d]));
const dayOf = (tx: Db, m: MealRef) => listSlotDays(tx, { from: m.date, to: m.date, slot: m.slot })[0];

function refuse(scope: Scope, problems: string[]): never {
  const e = new SaveRefused(scope, problems);
  refused.push(e);
  ruleImpact({ stage: "save", rule: "savePoint.refused", quote: `${scope.kind}: ${scope.why}`, before: [...scope.meals].slice(0, 20), after: problems, effect: "dropped" });
  console.error(`[planner] ${e.message}`);
  throw e;
}

/** Write the meals of a plan or a change, checked (above). Throws SaveRefused: the caller's transaction then saves nothing. */
export function savePlan(tx: Db, w: PlanWrite, by: string, changes: Change[]): SavedDiff {
  const refs = [...(w.put ?? []), ...(w.drop ?? [])];
  const before = new Map(refs.map((m) => [keyOf(m), dayOf(tx, m)]));
  for (const m of w.drop ?? []) { const d = before.get(keyOf(m)); if (d) raw.dropSlotDay(tx, d.id, by, changes); }
  for (const d of w.put ?? []) raw.saveSlotDay(tx, d, by, changes);
  mergeDoubles(tx, (w.put ?? []).flatMap((m) => { const d = dayOf(tx, m); return d ? [d] : []; }), by, changes);
  const afterAll = byKey(refs.flatMap((m) => { const d = dayOf(tx, m); return d ? [d] : []; }));
  const changed = [...before.keys()].filter((k) => stateOf(before.get(k)) !== stateOf(afterAll.get(k)));
  const problems: string[] = [];
  for (const k of changed.filter((x) => !inScope(w.scope, x))) problems.push(`${k}: changed outside the write's scope`);
  if (w.said !== "answer") for (const k of changed.filter((x) => !(w.said as ReadonlySet<string>).has(x))) problems.push(`${k}: changed, not in the reply`);
  const now = changed.flatMap((k) => (afterAll.get(k) ? [afterAll.get(k)!] : []));
  const breaks = hardBreaksOf(tx, now);
  if (w.migration && breaks.length) ruleImpact({ stage: "save", rule: "savePoint.migrationFound", quote: w.scope.why, before: changed, after: breaks, effect: "added" });
  else problems.push(...breaks);
  const found = [...doublePlatesOf(tx, now), ...typesAsDishesOf(tx, now), ...changed.filter((x) => w.bars?.below.has(x) && !w.bars.explained.has(x)).map((k) => `${k}: below its bar, no note or question`)];
  if (found.length) ruleImpact({ stage: "save", rule: "savePoint.found", quote: `${w.scope.kind}: ${w.scope.why}`, before: changed.slice(0, 20), after: found, effect: "added" });
  if (problems.length) refuse(w.scope, problems);
  return { changed, after: now };
}

/** A dish row as written again, all it holds kept. */
const inputOf = (x: SlotDay["dishes"][number]): SlotDishInput => ({ dish: x.dish, new: x.new, feedback_asked: x.feedback_asked, note: x.note, not_for: x.not_for,
  for_people: x.for_people, ingredients: x.ingredients.map(({ item, amount, unit }) => ({ item, amount, unit })) });
/** One dish twice on someone's plate, identical (the same catalog dish: the family's Rice and their own Rice, "Steamed rice" and
 *  "Rice"), tidied into one: the family's row kept, the person taken off the other (a row left for no one goes). Logged. */
function mergeDoubles(tx: Db, days: SlotDay[], by: string, changes: Change[]): void {
  const live = days.filter((d) => d.dishes.length > 1 && !d.skip);
  if (!live.length) return;
  const w = weekFor(tx, live);
  for (const d of live) {
    const idOf = (n: string) => catalogDishId(n, { kind: kindOfDish(w, d.slot, n) });
    const ordered = [...d.dishes.filter((x) => !x.for_people.length), ...d.dishes.filter((x) => x.for_people.length)];
    const kept: SlotDishInput[] = [], merged: string[] = [];
    for (const x of ordered) {
      const twins = kept.filter((y) => idOf(y.dish) === idOf(x.dish));
      if (!twins.length) { kept.push(inputOf(x)); continue; }
      const eats = (y: SlotDishInput, p: string) => (y.for_people?.length ? y.for_people.includes(p) : d.people.includes(p) && !(y.not_for ?? []).includes(p));
      if (!x.for_people.length) { merged.push(x.dish); continue; }
      const left = x.for_people.filter((p) => !twins.some((t) => eats(t, p)));
      if (left.length < x.for_people.length) merged.push(`${x.dish} (${x.for_people.filter((p) => !left.includes(p)).join(", ")})`);
      if (left.length) kept.push({ ...inputOf(x), for_people: left });
    }
    if (!merged.length) continue;
    raw.replaceDishes(tx, d.id, kept, by, changes);
    ruleImpact({ stage: "save", rule: "savePoint.merged", quote: `${d.date} ${d.slot}`, before: d.dishes.map((x) => x.dish), after: merged, effect: "merged" });
  }
}

/** Upkeep: each slot-day `edit` gives a new version of (its food kept), written; refused if any meal's food changed. */
function upkeep(tx: Db, scope: Scope, days: SlotDay[], edit: (d: SlotDay) => void, renamed?: (d: SlotDay) => SlotDay): void {
  const was = new Map(days.map((d) => [d.id, stateOf(renamed ? renamed(d) : d)]));
  for (const d of days) edit(d);
  const problems = days.flatMap((d) => { const now = slotDayById(tx, d.id); return now && stateOf(now) !== was.get(d.id) ? [`${d.date} ${d.slot}: food changed by upkeep`] : []; });
  if (problems.length) refuse(scope, problems);
}

/** The planned days older than HISTORY_WEEKS before today, removed with their dishes (upkeep). Answers how many. */
export function pruneHistory(tx: Db, today: string, changes: Change[]): number {
  const d = new Date(`${today}T00:00:00`); d.setDate(d.getDate() - 7 * HISTORY_WEEKS - 1);
  const before = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const gone = listSlotDays(tx, { from: "0000-01-01", to: before });
  for (const x of gone) raw.dropSlotDay(tx, x.id, "app", changes);
  return gone.length;
}

/** A meal renamed (upkeep): its slot-days take the new name; one on a date the meal of that name has already goes. */
export function renameMealDays(tx: Db, from: string, to: string, by: string, changes: Change[]): void {
  const days = listSlotDays(tx, { slot: from });
  const clash = (d: SlotDay) => !!d.date && !!listSlotDays(tx, { from: d.date, to: d.date, slot: to })[0] && from.toLowerCase() !== to.toLowerCase();
  for (const d of days) (clash(d) ? raw.dropSlotDay(tx, d.id, by, changes) : raw.renameSlotDay(tx, d.id, to, by, changes));
  for (const d of seedSlotDays(tx, from)) raw.renameSlotDay(tx, d.id, to, by, changes);
}
/** A meal stopped (correction): its planned days from `today` on go; the answer says the meal is gone. */
export function dropMealDays(tx: Db, slot: string, today: string, by: string, changes: Change[]): number {
  const gone = listSlotDays(tx, { from: today, slot });
  if (gone.length) savePlan(tx, { scope: scopeOf("correction", gone.map((d) => ({ date: d.date!, slot: d.slot })), `${slot} stopped`), drop: gone.map((d) => ({ date: d.date!, slot: d.slot })), said: "answer" }, by, changes);
  return gone.length;
}
/** A dish renamed in a meal's seed examples (upkeep: the setup's examples, no planned day). */
export function renameSeedDish(tx: Db, slot: string, name: string, to: string, by: string, changes: Change[]): void {
  for (const d of seedSlotDays(tx, slot)) for (const x of d.dishes) if (dishKey(x.dish) === dishKey(name)) raw.setDishPeople(tx, x.id, { dish: to.trim() }, by, changes);
}
/** A person renamed in every planned meal (upkeep): who eats, who a dish is for or not for, and the dish notes' words. */
export function renamePersonInMeals(tx: Db, swap: (xs: string[]) => string[], has: (xs: string[]) => boolean, inNote: (note: string) => string | null, by: string, changes: Change[]): void {
  const scope = { kind: "upkeep" as const, meals: new Set<string>(), why: "a person renamed" };
  const days = [...listSlotDays(tx, {}), ...seedSlotDays(tx)].filter((d) => has(d.people) || d.dishes.some((x) => has(x.not_for) || has(x.for_people) || (x.note && inNote(x.note))));
  const renamed = (d: SlotDay): SlotDay => ({ ...d, people: swap(d.people), dishes: d.dishes.map((x) => ({ ...x, not_for: swap(x.not_for), for_people: swap(x.for_people) })) });
  upkeep(tx, scope, days, (d) => {
    if (has(d.people)) raw.setDayPeople(tx, d.id, swap(d.people), by, changes);
    for (const x of d.dishes) {
      const note = x.note ? inNote(x.note) : null;
      if (!has(x.not_for) && !has(x.for_people) && !note) continue;
      raw.setDishPeople(tx, x.id, { ...(has(x.not_for) ? { not_for: swap(x.not_for) } : {}), ...(has(x.for_people) ? { for_people: swap(x.for_people) } : {}), ...(note ? { note } : {}) }, by, changes);
    }
  }, renamed);
}
/** A placed dish's feedback mark (upkeep: asked about, answered). */
export function markFeedback(tx: Db, slotDishId: string, value: number, by: string, changes: Change[]): void { raw.setFeedbackMark(tx, slotDishId, value, by, changes); }
/** A meal's status or the family's own marks on it (made, edited, no new dishes), its food as it is (upkeep). */
export function markMeal(tx: Db, m: MealRef, set: Pick<SlotDayInput, "status" | "edited" | "new_dishes_allowed">, by: string, changes: Change[]): void {
  if (!dayOf(tx, m)) return;
  raw.saveSlotDay(tx, { date: m.date, slot: m.slot, ...set }, by, changes);
}
/** Test fixtures and testkit only (leakGuard.test.ts): a meal written as given, unchecked. */
export const fixtureWrite = { saveSlotDay: raw.saveSlotDay, deleteSlotDays: raw.deleteSlotDays, updateSlotDish: raw.updateSlotDish, setIngredients: raw.setIngredients, deleteSeedSlotDays: raw.deleteSeedSlotDays };
