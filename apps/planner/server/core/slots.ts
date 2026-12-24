// The slot-days of a range: each of the family's slots on each date it happens, in the day's order, with the days it is
// eaten out, ordered in or skipped. Code only looks up the model's own weekday lists and dates; it reads no words. A family with
// no slots read yet plans the three main meals every day.
import { SLOTS } from "../db/constants";
import { weekdayOf } from "../dates";
import { datesFrom } from "./calendar";
import type { RoutineMeal, SlotOff } from "./types";

export type SlotDay = { date: string; meal: string; off: SlotOff["how"] | null; /** Why it is off, in the family's words. */ reason?: string };

/** A slot named as a box: extra to the meals at home, so none that day is nothing eaten. */
export const BOX_NAME = /\b(box|tiffin|dabba)\b/i;

const onDay = (date: string, weekdays?: string[], dates?: string[]): boolean =>
  dates?.length ? dates.includes(date) : !weekdays?.length || weekdays.includes(weekdayOf(date));

/** Does this slot happen on this date. */
export const happens = (s: RoutineMeal, date: string): boolean => onDay(date, s.weekdays, s.dates) && !(s.except ?? []).includes(date);

/** How the slot is not cooked that day, when the family said so; null: it is cooked. */
export const offOn = (s: RoutineMeal, date: string): SlotOff["how"] | null => offAt(s, date)?.how ?? null;
/** The off entry that holds for the slot that day, with its reason. */
export const offAt = (s: RoutineMeal, date: string): SlotOff | null =>
  (s.off ?? []).find((o) => (o.dates?.length || o.weekdays?.length) && onDay(date, o.weekdays, o.dates) && !(o.from && date < o.from) && !(o.except ?? []).includes(date)) ?? null;

/** Default times of the main meals (minutes from midnight), right for most families: Breakfast 9:00, Lunch 13:00, Dinner 20:00.
 *  A time the family gave for a meal wins; these only stand in when none is saved. */
const MAIN_MEAL_AT: Readonly<Record<string, number>> = { breakfast: 9 * 60, lunch: 13 * 60, dinner: 20 * 60 };
/** When a meal with no readable time of its own is eaten, from a part of its name (owner, 10 Dec): "Yash breakfast box" at
 *  breakfast, "Lunch box" at lunch, "Evening snack" in the evening, "Bedtime milk" late; a name with no clear part ("School
 *  snack box", "Leo's tiffin") at breakfast, as a box is packed in the morning. The first part in this list wins. */
const NAME_PARTS: readonly (readonly [RegExp, number])[] = [
  [/\b(breakfast|morning)\b/, 9 * 60],
  [/\b(lunch|noon)\b/, 13 * 60],
  [/\bafternoon\b/, 16 * 60],
  [/\bevening\b/, 17 * 60],
  [/\b(dinner|supper)\b/, 20 * 60],
  [/\b(night|late|bedtime)\b/, 22 * 60 + 30],
];
const byName = (name: string): number => NAME_PARTS.find(([re]) => re.test(name.trim().toLowerCase()))?.[1] ?? 9 * 60;

/** "HH:MM" (24-hour) as minutes from midnight; null for anything else. */
function minutesOf(time?: string | null): number | null {
  const m = time?.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const [hours, minutes] = [Number(m[1]), Number(m[2])];
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** When a meal is eaten, in minutes from midnight (owner, 10 Dec: the first plan starts at the next meal still ahead): its slot's
 *  own time, else a main meal's default, else the time a part of its name says (`byName`). */
export function mealMinutes(meals: readonly RoutineMeal[], name: string): number {
  const k = name.trim().toLowerCase();
  const own = minutesOf(meals.find((s) => s.name.trim().toLowerCase() === k)?.time);
  if (own != null) return own;
  return MAIN_MEAL_AT[k] ?? byName(k);
}

/** A slot's place in the day: when it is eaten (`mealMinutes`). */
const placeOf = (s: RoutineMeal): number => minutesOf(s.time) ?? MAIN_MEAL_AT[s.name.trim().toLowerCase()] ?? byName(s.name);

/** The family's slots in the day's order (the saved order breaks ties); the three main meals when none is saved yet. */
export const slotsOf = (meals: readonly RoutineMeal[]): RoutineMeal[] =>
  meals.length ? [...meals].sort((a, b) => placeOf(a) - placeOf(b)) : SLOTS.map((name) => ({ name }));

const MAIN_MEALS = ["breakfast", "lunch", "dinner"] as const;

/** A meal's place in the day as a person reads it (owner, 6 Dec): Breakfast, Lunch, Dinner always in that order, whatever
 *  times are saved; any other meal right after the main meal before it by its own time (one before breakfast goes after
 *  breakfast: "Leo's tiffin" at 7:30), one with no readable time where a part of its name puts it (`byName`). Saved times only place
 *  the other meals; a main meal's own saved time (else its default) is where it stands for that. */
export function mealRank(meals: readonly RoutineMeal[]): (name: string) => number {
  const key = (name: string) => name.trim().toLowerCase();
  const saved = meals.map((s) => key(s.name));
  const anchors = MAIN_MEALS.map((n) => minutesOf(meals.find((s) => key(s.name) === n)?.time) ?? MAIN_MEAL_AT[n]);
  return (name: string) => {
    const k = key(name), main = (MAIN_MEALS as readonly string[]).indexOf(k);
    if (main >= 0) return main * 10_000;
    const at = saved.indexOf(k), t = (at >= 0 ? minutesOf(meals[at].time) : null) ?? byName(k);
    let after = 0;
    anchors.forEach((a, i) => { if (a <= t) after = i; });
    return after * 10_000 + 1 + t;
  };
}

/** The family's slots in the order a person reads them (`mealRank`), for the Week page's rows; the three main meals when none
 *  is saved yet. Planning keeps `slotsOf` (time order). */
export const slotsToRead = (meals: readonly RoutineMeal[]): RoutineMeal[] =>
  meals.length ? inSlotOrder(meals, meals, (s) => s.name) : SLOTS.map((name) => ({ name }));

/** A day's meals in the order a person reads them (`mealRank`): Breakfast, Lunch, Dinner, each other meal after the main meal
 *  before it; ties keep the order they came in. Used by the Week page and the reminders alike. */
export function inSlotOrder<T>(meals: readonly RoutineMeal[], items: readonly T[], slotOf: (x: T) => string): T[] {
  const rank = mealRank(meals);
  return [...items].sort((a, b) => rank(slotOf(a)) - rank(slotOf(b)));
}

/** Is there a slot-day: the slot happens that date, or the family said it is not cooked that date (an off day). A cook's
 *  Mon to Sat dinner "ordered in on Sundays" still has its Sunday dinner, ordered in; an `except` date has none. */
export const onDate = (s: RoutineMeal, date: string): boolean => happens(s, date) || (!!offOn(s, date) && !(s.except ?? []).includes(date));

/** The family's slots that have a day on `date`, in their saved order (the Week page shows only these, besides any meal saved). */
export const slotsOnDate = (meals: readonly RoutineMeal[], date: string): string[] => meals.filter((s) => onDate(s, date)).map((s) => s.name);

/** Every slot-day from `from` for `days` days, date by date in the family's slot order. */
export function slotDays(meals: readonly RoutineMeal[], from: string, days: number): SlotDay[] {
  const slots = slotsOf(meals).filter((s) => s.planned !== false); // an unplanned slot never gets a day
  return datesFrom(from, days).flatMap((date) => slots.filter((s) => onDate(s, date)).map((s) => {
    const off = offAt(s, date);
    return { date, meal: s.name, off: off?.how ?? null, ...(off?.reason ? { reason: off.reason } : {}) };
  }));
}
