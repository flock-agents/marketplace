// Which meals are not planned, and who is at them, on dates the family names (owner, 24 Dec: "marking a meal as not to be planned
// is just a flag on the meal"; "eating out, vacation, etc is just a reason"). Saved exactly as given, with no model call and no
// re-plan: whether a meal needs planning again is the Butler's call, from what these answer.
//   - A meal not planned: an off entry on its slot (slots.ts offAt), which every later plan keeps to however far ahead it is, and
//     the flag on its row where that day is planned already. Never a row on a day with none: the top-up plans only days with no row.
//   - Who eats: a person's dated `stays` (home for it, whatever their usual day) or `away`.
import { SLOTS } from "../db/constants";
import { refuse } from "../family";
import { addDays, weekdayLong, weekdayOf } from "../dates";
import { datesFrom } from "./calendar";
import { ingredientsOf } from "./catalog";
import { keptOffPlate } from "./check";
import type { HouseholdStore } from "./householdStore";
import type { PlanStore, StoredMeal } from "./planStore";
import { homeFor, lineage, presentAt } from "./presence";
import { offAt, onDate } from "./slots";
import type { DatedPresence, Household, Plate, RoutineMeal, SlotOff } from "./types";

type Deps = { plans: PlanStore; households: HouseholdStore };
/** The furthest a stretch may reach. */
export const MAX_DAYS = 366;
const low = (x: string) => x.trim().toLowerCase();
const same = (a: string, b: string) => low(a) === low(b);

export type MealRef = { date: string; day: string; meal: string; dishes?: string };
const ref = (m: Pick<StoredMeal, "date" | "meal">, dishes: readonly string[] = []): MealRef =>
  ({ date: m.date, day: weekdayLong(m.date), meal: m.meal, ...(dishes.length ? { dishes: dishes.join(", ") } : {}) });

/** The family's slots; the three main meals when none is saved, as planning takes them (slots.ts slotsOf). */
const slotsIn = (h: Household): RoutineMeal[] => (h.routine.meals.length ? h.routine.meals : SLOTS.map((name) => ({ name })));
/** The meals named, as the family's slots are called (none: every meal). A name that is no meal of theirs is refused with theirs. */
export function mealNames(h: Household, meals: readonly string[]): string[] {
  const all = slotsIn(h).filter((s) => s.planned !== false).map((s) => s.name);
  if (!meals.length) return all;
  return [...new Set(meals.map((m) => all.find((x) => same(x, m)) ?? refuse(`${m} is not one of the family's meals: ${all.join(", ")}`)))];
}

const datesOf = (from: string, to: string): string[] => {
  const n = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (n < 1) refuse("to must not be before from");
  return n > MAX_DAYS ? refuse(`to must be within ${MAX_DAYS} days of from`) : datesFrom(from, n);
};

export type Days = { from: string; /** The last day; none: only `from`, or with weekdays, from then on. */ to?: string | null; /** "Mon".."Sun": only these days. */ weekdays?: string[] };

/** A slot's off entries with these days put back in the plan. */
function onAgain(off: readonly SlotOff[], dates: ReadonlySet<string>, standing: ReadonlySet<string>): SlotOff[] {
  return off.flatMap((o): SlotOff[] => {
    if (o.dates?.length) { const left = o.dates.filter((x) => !dates.has(x) && !standing.has(weekdayOf(x))); return left.length ? [{ ...o, dates: left }] : []; }
    if (!o.weekdays?.length) return [o];
    const weekdays = o.weekdays.filter((w) => !standing.has(w));
    if (!weekdays.length) return [];
    const except = [...new Set([...(o.except ?? []), ...[...dates].filter((x) => weekdays.includes(weekdayOf(x)))])].sort();
    return [{ ...o, weekdays, ...(except.length ? { except } : {}) }];
  });
}

/** Mark meals as not planned (`how`, with a reason in the family's words), or put them back (`how` null). A meal's dishes are kept
 *  while it is off, so putting it back brings them back. */
export function setPlanned(d: Deps, a: Days & { meals: string[]; how: SlotOff["how"] | null; reason?: string | null }, today: string, by: string): { off: MealRef[]; back: MealRef[]; no_dishes: MealRef[] } {
  const stored = d.households.load(), h = stored.household;
  const weekdays = a.weekdays ?? [];
  const open = weekdays.length > 0 && !a.to;
  const dates = open ? [] : datesOf(a.from, a.to ?? a.from).filter((x) => !weekdays.length || weekdays.includes(weekdayOf(x)));
  if (!open && !dates.length) refuse("none of those weekdays falls between from and to");
  const reason = a.reason?.trim() || null;
  const names = new Set(a.meals.map(low));
  const known = slotsIn(h);
  // Before the setup has any meal of theirs, the default three are not theirs to save: only the row is marked.
  const saved = h.routine.meals.length > 0 || !!stored.setup.firstPlan;
  const meals = known.map((s): RoutineMeal => {
    if (!names.has(low(s.name))) return s;
    // What is past no longer matters to any plan.
    const had = (s.off ?? []).flatMap((o): SlotOff[] => { if (!o.dates?.length) return [o]; const left = o.dates.filter((x) => x >= today); return left.length ? [{ ...o, dates: left }] : []; });
    const { off: _off, ...rest } = s;
    const kept = onAgain(had, new Set(dates), new Set(open ? weekdays : []));
    // Only days the meal happens on: a school box is not "not planned" on a Sunday, there is none.
    const mine = dates.filter((x) => onDate(s, x)), days = weekdays.filter((w) => datesFrom(a.from, 7).some((x) => weekdayOf(x) === w && onDate(s, x)));
    const entry: SlotOff[] = a.how === null || !(open ? days : mine).length ? [] : [{ ...(open ? { weekdays: days, ...(a.from > today ? { from: a.from } : {}) } : { dates: mine }), how: a.how, ...(reason ? { reason } : {}) }];
    // The new days first: the entry found first is the one that holds.
    const off = [...entry, ...kept];
    return off.length ? { ...rest, off } : rest;
  });
  const household = { ...h, routine: { ...h.routine, meals } };
  if (saved && JSON.stringify(meals) !== JSON.stringify(known)) d.households.save({ ...stored, household }, by);

  const last = open ? addDays(a.from, MAX_DAYS) : dates.at(-1)!;
  const rows = d.plans.list(a.from, last);
  const on = (date: string) => (open ? weekdays.includes(weekdayOf(date)) : dates.includes(date));
  const out = { off: [] as MealRef[], back: [] as MealRef[], no_dishes: [] as MealRef[] };
  for (const m of rows.filter((m) => names.has(low(m.meal)) && on(m.date))) {
    if (a.how === null && m.status === "cook") { if (!m.dishes.length) out.no_dishes.push(ref(m)); continue; }
    d.plans.setOff(m.date, m.meal, a.how, reason, by);
    if (a.how !== null) { out.off.push(ref(m, m.dishes)); continue; }
    const now = joinHome(d, household, d.plans.list(m.date, m.date).find((x) => x.meal === m.meal)!, by).meal;
    (now.dishes.length ? out.back : out.no_dishes).push(ref(now, now.dishes));
  }
  // A meal with no row: the flag is a row on a day planned already, as the plan itself would save it, and for a meal that has no
  // slot to keep it (an extra meal of the plan's).
  const planned = new Set(rows.map((m) => m.date));
  if (a.how !== null) for (const date of open ? [...planned].filter(on) : dates) for (const name of a.meals) {
    if (rows.some((m) => m.date === date && same(m.meal, name))) continue;
    const slot = saved ? meals.find((s) => same(s.name, name)) : undefined;
    if (!slot || (planned.has(date) && offAt(slot, date))) d.plans.setOff(date, slot?.name ?? name, a.how, reason, by);
  }
  return out;
}

/** A person home for a meal they are usually not at (homeFor) and with no plate there: given the meal's shared dishes, less what
 *  their rules keep off it; a packed plate is one at the table. Never a new dish. */
function joinHome(d: Deps, h: Household, m: StoredMeal, by: string): { meal: StoredMeal; cannot: { who: string; dishes: string[] }[] } {
  const cannot: { who: string; dishes: string[] }[] = [];
  if (m.status !== "cook" || !m.plates.length) return { meal: m, cannot };
  let plates: Plate[] = m.plates;
  for (const e of presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals)) {
    if (!homeFor(h.tree, e.who, m.date, m.meal)) continue;
    const line = lineage(h.tree, e.who).map((n) => n.id);
    const own = plates.find((p) => line.includes(p.who) && p.dishes.length);
    if (own) {
      if (own.packed && own.who === e.who) plates = plates.map((p) => { if (p !== own) return p; const { packed: _p, ...rest } = p; return rest; });
      continue;
    }
    const full = plates.filter((p) => p.dishes.length);
    const shared = m.dishes.filter((x) => full.filter((p) => p.dishes.some((y) => same(x, y))).length >= Math.min(2, full.length));
    const off = keptOffPlate(h, e.who, m.date, m.meal, ingredientsOf);
    const menu = shared.length ? shared : m.dishes, no = menu.filter(off);
    if (no.length) cannot.push({ who: e.who, dishes: no });
    plates = [...plates.filter((p) => p.who !== e.who), { who: e.who, dishes: menu.filter((x) => !off(x)) }];
  }
  if (plates === m.plates) return { meal: m, cannot };
  d.plans.setPlates(m.date, m.meal, plates, by);
  return { meal: { ...m, plates }, cannot };
}

/** Dated spans with these dates (at these meals) taken out; `all`: every meal's name, for a span that covers them all. */
export function without(spans: readonly DatedPresence[] | undefined, from: string, to: string, meals: readonly string[], all: readonly string[]): DatedPresence[] {
  return (spans ?? []).flatMap((s): DatedPresence[] => {
    const theirs = s.meals?.length ? s.meals : null;
    if (s.to < from || to < s.from || (meals.length && theirs && !theirs.some((m) => meals.some((x) => same(x, m))))) return [s];
    const left = meals.length ? (theirs ?? all).filter((m) => !meals.some((x) => same(x, m))) : [];
    return [...(s.from < from ? [{ ...s, to: addDays(from, -1) }] : []),
      ...(left.length ? [{ ...s, from: s.from > from ? s.from : from, to: s.to < to ? s.to : to, meals: left }] : []),
      ...(to < s.to ? [{ ...s, from: addDays(to, 1) }] : [])];
  });
}

/** One person (or a group of the family) eats these meals at home on these dates, or does not. Only that is saved: planned meals
 *  keep their dishes. `meals`: the planned ones it touches; `cannot_have`: the dishes there their rules keep off their plate;
 *  `no_dishes`: they are home for it and nothing is cooked. */
export function setEating(d: Deps, a: { who: string; meals: string[]; from: string; to?: string | null; eating: boolean }, by: string): { who: string; meals: MealRef[]; cannot_have: (MealRef & { who: string })[]; no_dishes: MealRef[] } {
  const stored = d.households.load(), h = stored.household;
  const people = h.tree.filter((n) => n.kind !== "household");
  const node = people.find((n) => same(n.id, a.who) || same(n.name, a.who))
    ?? refuse(`who must be one person or group of the family (${people.map((n) => n.name).join(", ")}); for everyone, use skip_meals`);
  const to = a.to ?? a.from;
  datesOf(a.from, to);
  const all = slotsIn(h).map((s) => s.name);
  const span: DatedPresence = { from: a.from, to, ...(a.meals.length ? { meals: a.meals } : {}) };
  const cut = (x: DatedPresence[] | undefined) => without(x, a.from, to, a.meals, all);
  const tree = h.tree.map((n) => {
    if (!lineage(h.tree, n.id).some((x) => x.id === node.id)) return n;
    // The group's own people follow it: what was said of one of them on those dates gives way.
    const { stays: _s, away: _a, ...rest } = n.presence;
    const stays = [...cut(n.presence.stays), ...(a.eating ? [span] : [])], away = [...cut(n.presence.away), ...(a.eating ? [] : [span])];
    return { ...n, presence: { ...rest, ...(stays.length ? { stays } : {}), ...(away.length ? { away } : {}) } };
  });
  const household = { ...h, tree };
  d.households.save({ ...stored, household }, by);
  const name = (id: string) => tree.find((n) => n.id === id)?.name ?? id;
  const out = { who: node.name, meals: [] as MealRef[], cannot_have: [] as (MealRef & { who: string })[], no_dishes: [] as MealRef[] };
  for (const m of d.plans.list(a.from, to)) {
    if (a.meals.length && !a.meals.some((x) => same(x, m.meal))) continue;
    const at = presentAt(tree, household.routine.where, m.date, m.meal, household.routine.meals).some((e) => lineage(tree, e.who).some((n) => n.id === node.id));
    if (at !== a.eating) continue;
    if (m.status !== "cook" || !m.dishes.length) { if (a.eating) out.no_dishes.push(ref(m)); continue; }
    if (a.eating) for (const c of joinHome(d, household, m, by).cannot) out.cannot_have.push({ ...ref(m, c.dishes), who: name(c.who) });
    out.meals.push(ref(m, m.dishes));
  }
  return out;
}
