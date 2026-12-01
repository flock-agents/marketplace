// Round 17 replays: checks of a saved week beside the round 16 ones (zReplayR16.fixture.ts), each a list of what is wrong (empty:
// right). No household names here: a test names its own people and dishes.
import { people } from "./db/schema";
import type { Db, Emit } from "./family";
import type { ModelCall } from "./model";
import { plateOf } from "./replay.fixture";
import { savePlan } from "./route/savePoint";
import { keyOf as scopeKey, scopeOf } from "./route/scope";
import { commit, type SlotDay } from "./slotStore";
import { mealKey, type ReplayStep } from "./zReplayR16.fixture";

const keyOf = (d: SlotDay) => mealKey(d.date!, d.slot);
const inSpan = (span: { from: string; to: string }) => (d: SlotDay) => !!d.date && d.date >= span.from && d.date <= span.to && !d.skip;
const familyDishes = (d: SlotDay) => d.dishes.filter((x) => !x.for_people.length);
const isMain = (d: SlotDay) => /^(?:lunch|dinner)$/i.test(d.slot);

/** A dish no one at the meal eats: off for every person there ("X (not for A, B and C)" with A, B and C the whole table). */
export const dishForNobody = (week: SlotDay[]): string[] => week.filter((d) => d.date && !d.skip && d.people.length).flatMap((d) =>
  d.dishes.filter((x) => !x.for_people.length && d.people.every((p) => x.not_for.includes(p))).map((x) => `${keyOf(d)}: ${x.dish} (not for ${x.not_for.join(", ")})`));

/** A dish (matched by `dish`) at a lunch or dinner: on the family's plate (`familyOnly`) or anyone's. */
export const atMainMeals = (week: SlotDay[], dish: RegExp, familyOnly: boolean): string[] => week.filter((d) => d.date && !d.skip && isMain(d)).flatMap((d) =>
  (familyOnly ? familyDishes(d) : d.dishes).filter((x) => dish.test(x.dish)).map((x) => `${keyOf(d)}: ${x.dish}${x.for_people.length ? ` (${x.for_people.join("+")})` : ""}`));

/** A meal (`slot`) holding more than `max` dishes for everyone. */
export const tooManyDishes = (week: SlotDay[], slot: RegExp, max: number): string[] => week.filter((d) => d.date && !d.skip && slot.test(d.slot))
  .filter((d) => familyDishes(d).length > max).map((d) => `${keyOf(d)}: ${familyDishes(d).map((x) => x.dish).join(", ")}`);

/** A family dish at more than `max` of a span's meals (`slot`), by its name. */
export function sameDishAtMeals(week: SlotDay[], slot: RegExp, span: { from: string; to: string }, max: number): string[] {
  const at = new Map<string, string[]>();
  for (const d of week.filter((x) => inSpan(span)(x) && slot.test(x.slot))) for (const x of familyDishes(d)) {
    const n = x.dish.trim().toLowerCase();
    at.set(n, [...(at.get(n) ?? []), d.date!]);
  }
  return [...at].filter(([, days]) => days.length > max).map(([n, days]) => `${n}: ${days.length} times (${days.join(", ")})`);
}

/** Days in a row (within a span) on which a person's plate at a meal holds only dishes matched by `only` (toast and nothing else). */
export function onlyDaysInRow(week: SlotDay[], who: string, slot: RegExp, only: RegExp, span: { from: string; to: string }, max: number): string[] {
  const days = week.filter((d) => inSpan(span)(d) && slot.test(d.slot) && d.people.includes(who)).sort((a, b) => a.date!.localeCompare(b.date!));
  const runs: string[][] = [[]];
  for (const d of days) {
    const plate = plateOf(d, who);
    if (plate.length && plate.every((x) => only.test(x.dish))) runs[runs.length - 1].push(`${d.date} [${plate.map((x) => x.dish).join(", ")}]`);
    else runs.push([]);
  }
  return runs.filter((r) => r.length > max).map((r) => `${who}: ${r.join("; ")}`);
}

/** A message line or saved note of the week saying `words`. */
export const saysWords = (s: ReplayStep, week: SlotDay[], words: RegExp): string[] => [
  ...s.message.split("\n").filter((l) => words.test(l)).map((l) => `line "${l.trim()}"`),
  ...week.filter((d) => d.date).flatMap((d) => [d.note, ...d.dishes.map((x) => x.note)].filter((n): n is string => !!n && words.test(n)).map((n) => `${keyOf(d)} note: ${n}`))];

/** The people rows of a household. */
export const peopleRows = (db: Db) => db.select().from(people).all();

/** A judgement the run logged (rule-impact.jsonl "dishFrequency.judged" by dish name, "habits.judged" by habit key). */
export type Judged = { quote: string; times_per_week: number; meals: string[] };
const judgedOf = (judged: Judged[], name: string) => judged.find((j) => j.quote.toLowerCase() === name.toLowerCase());
/** The fake model with the run's own frequency judgements in front: a dish or habit the run judged is answered as it was; any
 *  other goes to the fake. */
export const asJudged = (dishes: Judged[], habits: Judged[]) => (fake: ModelCall): ModelCall => async (req) => {
  const p = req.purpose ?? "";
  const list = p.includes("how often dishes come") ? { field: "dishes", by: "dish", judged: dishes } : p.includes("how often habits come") ? { field: "habits", by: "key", judged: habits } : null;
  if (!list) return fake(req);
  const asked: Record<string, unknown>[] = JSON.parse(req.user)[list.field] ?? [];
  const known = asked.filter((x) => judgedOf(list.judged, String(x[list.by])));
  const rest = asked.filter((x) => !known.includes(x));
  const other = rest.length ? await fake({ ...req, user: JSON.stringify({ ...JSON.parse(req.user), [list.field]: rest }) }) : null;
  const more = other?.ok && Array.isArray((other.json as Record<string, unknown>)?.[list.field]) ? (other.json as Record<string, unknown[]>)[list.field] : [];
  const mine = known.map((x) => { const j = judgedOf(list.judged, String(x[list.by]))!; return { [list.by]: x[list.by], times_per_week: j.times_per_week, meals: j.meals, why: "as the run judged it" }; });
  return { ok: true, json: { [list.field]: [...mine, ...more] }, model: "fake" };
};

/** An `it` that keeps the named checks as open items (bun's todo, with why), every other check as it is: today's failures
 *  that the fake model cannot settle (a live run's choice) or that are not fixed yet, listed, never silently dropped. */
export function withOpen<T extends ((name: string, fn: () => Promise<void>, timeout?: number) => void) & { todo: (name: string) => void }>(it: T, open: Record<string, string>): T {
  const wrapped = ((name: string, fn: () => Promise<void>, timeout?: number) => (open[name] ? it.todo(`${name} (open: ${open[name]})`) : it(name, fn, timeout))) as T;
  return Object.assign(wrapped, { todo: it.todo });
}

/** A meal as the run showed it: its dishes for everyone, and a person's own dish there (`own`: dish by person). */
export type ShownMeal = { date: string; slot: string; dishes: string[]; own?: Record<string, string> };
/** Puts meals as the run showed them before a family message about them (the fake chooser plans other dishes), planned, never
 *  set by hand. */
export function asShown(db: Db, emit: Emit, meals: ShownMeal[]): void {
  const put = meals.map((m) => {
    const owners = Object.keys(m.own ?? {});
    return { date: m.date, slot: m.slot, edited: false, dishes: [...m.dishes.map((dish) => ({ dish, not_for: owners })),
      ...owners.map((who) => ({ dish: m.own![who], for_people: [who] }))] };
  });
  const refs = meals.map((m) => ({ date: m.date, slot: m.slot }));
  commit(db, emit, (tx, ch) => savePlan(tx, { scope: scopeOf("meal", refs, "the plan as the run showed it"), put, said: new Set(refs.map(scopeKey)) }, "app", ch));
}
