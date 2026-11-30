// Ease is about the moment (design 07): each meal's prep window from its date and time and who cooks then. A cook's visit
// makes its meals in one go (her morning: breakfast, the boxes and lunch); with no cook the family cooks, with less time on a
// working day. A box that leaves early makes the morning busy. The meals made in one go are checked together: their minutes
// against the window's. Pure: no database.
import { norm, type Prep } from "../kinds";
import { weekdayOf, type Weekday } from "../dates";
import type { Weekly } from "../planDays";
import type { Rule, Slot } from "../slotStore";
import { packedOn } from "../plates";
import { says } from "./factors";
import { mealWork, workDishOf } from "../blocks";
import type { CookTime } from "./profile";
import type { DishView, Meal, PrepWindow } from "./types";

/** A cook as the kitchen reads her (makePlan kitchenCooks): her visits and their meals (none: every meal), her days (none: every day). */
export type KitchenCook = { name: string | null; visits: { at?: string; meals?: string[] }[]; days: Weekday[] };
export type Kitchen = { cooks: KitchenCook[]; weekly: Weekly[] | null; slots: Slot[]; /** The family's packed plates (plates.ts packed rules). */ packed?: Rule[] };

/** A cook's visit when its length is not said. */
export const COOK_VISIT_MINUTES = 60;
/** The family's own time for a meal, on a working day and on a free one. */
export const FAMILY_MINUTES: Record<"working" | "free", Record<Meal, number>> = {
  working: { breakfast: 20, tiffin: 15, lunch: 30, snack: 15, dinner: 45 },
  free: { breakfast: 40, tiffin: 30, lunch: 60, snack: 30, dinner: 60 },
};
/** A meal with less time than this (its share of the window) is busy. */
export const BUSY_BELOW = 25;
/** A box leaving before this is an early one. */
export const EARLY_LEAVE = "09:00";
/** Minutes to make a dish by its place on the plate (its kind's estimate, also for a dish of no known kind: a main); a new
 *  dish takes longer, a leftover nothing; the family's own time for a dish stands over the estimate. */
const DISH_MINUTES = { staple: 15, complete: 25, main: 25, side: 5 } as const;
/** What a dish's night-before prep says of its cooking on the day: soaked beans and marinated meat cook long. */
const PREP_EXTRA: Partial<Record<Prep, number>> = { soak_overnight: 20, marinate: 15 };
const NEW_EXTRA = 10;
const WORKDAYS: Weekday[] = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const same = (a: string, b: string) => norm(a) === norm(b);

const estimate = (d: DishView): number => DISH_MINUTES[d.role] + (d.prep ? PREP_EXTRA[d.prep] ?? 0 : 0);
/** The family's time for a dish: the one said of its name's word or its kind ("pasta is 15 minutes" holds for every pasta). */
const saidMinutes = (d: DishView, times: CookTime[]): number | null => times.find((t) => says(t.dish, d))?.minutes ?? null;
export const dishMinutes = (d: DishView, times: CookTime[] = []): number => (d.made ? 0 : (saidMinutes(d, times) ?? estimate(d)) + (d.isNew ? NEW_EXTRA : 0));
/** A dish's work as the meal's sum reads it: its read work (none when made already, or when the family said its time), its
 *  usual minutes, and a new dish's extra. */
export const workDish = (d: DishView, times: CookTime[] = []) => (d.made ? workDishOf({ work: null }, 0, 0)
  : saidMinutes(d, times) !== null ? workDishOf({ work: null }, dishMinutes(d, times), 0) : workDishOf(d, estimate(d), d.isNew ? NEW_EXTRA : 0));
/** A meal's cooking minutes, the work its dishes share counted once (blocks.ts mealWork: a shared base, ingredient or utensil). */
export const mealMinutes = (ds: DishView[], times: CookTime[] = []): number => mealWork(ds.map((d) => workDish(d, times)));

const MEAL_WORDS: [RegExp, Meal][] = [[/breakfast|nashta/i, "breakfast"], [/tiffin|box|dabba/i, "tiffin"], [/lunch/i, "lunch"], [/snack/i, "snack"], [/dinner|supper/i, "dinner"]];
/** A slot's place in the day: a box is a tiffin; an add-on its main meal's; else its name, else its planning order. */
export function mealCategory(s: Slot, slots: Slot[]): Meal {
  if (s.kind === "addon" && s.addon_of) { const main = slots.find((x) => same(x.name, s.addon_of!)); if (main && main !== s) return mealCategory(main, slots); }
  const byName = s.kind === "custom" && /tiffin|box|dabba/i.test(s.name) ? "tiffin" : MEAL_WORDS.find(([re]) => re.test(s.name))?.[1];
  if (byName) return byName;
  if (s.kind === "custom") return s.order <= 45 ? "tiffin" : "snack";
  return s.order <= 10 ? "breakfast" : s.order <= 30 ? "lunch" : "dinner";
}

/** The meal names a meal is cooked as: an add-on with its main; a box with the morning's meals. */
function cookedAs(s: Slot, slots: Slot[]): string[] {
  const c = mealCategory(s, slots);
  if (c === "tiffin") return ["breakfast", "lunch"];
  return [s.kind === "addon" && s.addon_of ? s.addon_of : s.name, c];
}
const visitMakes = (v: KitchenCook["visits"][number], names: string[]) => !v.meals?.length || v.meals.some((m) => names.some((n) => same(m, n)));

/** A meal's window before the day is checked together: its minutes, the meals it is made with (`group`), and why. */
export type WindowBase = { minutes: number; group: string; reason: string; /** Who cooks it: the cook's name ("cook" unnamed), null the family. */ cook?: string | null };
export function windowBase(k: Kitchen, date: string, slot: Slot): WindowBase {
  const day = weekdayOf(date), names = cookedAs(slot, k.slots);
  for (const [ci, c] of k.cooks.entries()) {
    if (c.days.length && !c.days.includes(day)) continue;
    // A box goes with the first visit that makes a morning meal (breakfast before lunch).
    const vi = names.map((n) => c.visits.findIndex((v) => visitMakes(v, [n]))).find((i) => i >= 0) ?? -1;
    if (vi >= 0) return { minutes: COOK_VISIT_MINUTES, group: `cook:${ci}:${vi}`, reason: `${c.name ?? "the cook"}'s visit${c.visits[vi].at ? ` at ${c.visits[vi].at}` : ""}`, cook: c.name ?? "cook" };
  }
  const meal = mealCategory(slot, k.slots), working = workingDay(k.weekly, day);
  const group = meal === "breakfast" || meal === "tiffin" ? "family:morning" : `family:${meal}`;
  return { minutes: FAMILY_MINUTES[working ? "working" : "free"][meal], group, reason: `the family cooks${working ? " on a working day" : ""}`, cook: null };
}

/** Does someone go out to work or school that weekday (no patterns known: a weekday is a working day). */
export function workingDay(weekly: Weekly[] | null, day: Weekday): boolean {
  if (!weekly) return WORKDAYS.includes(day);
  return weekly.some((w) => w.weekdays.includes(day) && w.where !== "home" && !!w.where);
}
/** Does a box for these people leave early that weekday: one of them goes out before EARLY_LEAVE, or on a weekday at a time
 *  not known. */
export function earlyBox(weekly: Weekly[] | null, day: Weekday, people: string[]): boolean {
  const out = (weekly ?? []).filter((w) => w.weekdays.includes(day) && people.some((p) => same(p, w.person)) && w.where !== "home");
  if (out.some((w) => w.from && w.from <= EARLY_LEAVE)) return true;
  return !out.some((w) => w.from) && WORKDAYS.includes(day);
}

/** Does a box leave early from this meal on this date: a box meal's people, or the people whose plate of it is packed then. */
export function boxLeavesEarly(k: Kitchen, date: string, slot: Slot, people: string[]): boolean {
  const day = weekdayOf(date);
  if (mealCategory(slot, k.slots) === "tiffin") return earlyBox(k.weekly, day, people);
  const packed = packedOn(k.packed ?? [], date, slot.name).map((x) => x.who);
  return packed.length > 0 && earlyBox(k.weekly, day, packed);
}

/** One of a day's meals as the day is checked: its window base, its minutes to make, whether it is a box leaving early. */
export type DayMeal = { base: WindowBase; prep: number; earlyBox: boolean };
/** The day's windows checked together: each group's minutes against all its meals' prep, a group busy when a box leaves early
 *  in it or each of its meals has less than BUSY_BELOW minutes. */
export function dayWindows(day: DayMeal[]): PrepWindow[] {
  return day.map((x) => {
    const group = day.filter((y) => y.base.group === x.base.group);
    const prep = group.reduce((n, y) => n + y.prep, 0), early = group.some((y) => y.earlyBox);
    const tight = x.base.minutes / group.length < BUSY_BELOW;
    const reason = [x.base.reason, ...(group.length > 1 ? [`${group.length} meals in one go`] : []), ...(early ? ["a box leaves early"] : [])].join(", ");
    return { minutes: x.base.minutes, busy: early || tight, group: x.base.group, groupPrep: prep, reason, cook: x.base.cook ?? null };
  });
}
