// The slot-days of a range: each of the family's slots on each date it happens, in the day's order, with the days it is
// eaten out, ordered in or skipped. Code only looks up the model's own weekday lists and dates; it reads no words. A family with
// no slots read yet plans the three main meals every day.
import { SLOTS } from "../db/constants";
import { weekdayOf } from "../dates";
import { datesFrom } from "./calendar";
import type { RoutineMeal, SlotOff } from "./types";

export type SlotDay = { date: string; meal: string; off: SlotOff["how"] | null };

const onDay = (date: string, weekdays?: string[], dates?: string[]): boolean =>
  dates?.length ? dates.includes(date) : !weekdays?.length || weekdays.includes(weekdayOf(date));

/** Does this slot happen on this date. */
export const happens = (s: RoutineMeal, date: string): boolean => onDay(date, s.weekdays, s.dates) && !(s.except ?? []).includes(date);

/** How the slot is not cooked that day, when the family said so; null: it is cooked. */
export const offOn = (s: RoutineMeal, date: string): SlotOff["how"] | null =>
  (s.off ?? []).find((o) => (o.dates?.length || o.weekdays?.length) && onDay(date, o.weekdays, o.dates))?.how ?? null;

/** Default times of the main meals (minutes from midnight), right for most families: Breakfast 9:00, Lunch 13:00, Dinner 20:00.
 *  A time the family gave for a meal wins; these only stand in when none is saved. */
const MAIN_MEAL_AT: Readonly<Record<string, number>> = { breakfast: 9 * 60, lunch: 13 * 60, dinner: 20 * 60 };
/** A slot with no readable time goes after every timed one, in its saved order. */
const UNTIMED = 24 * 60;

/** "HH:MM" (24-hour) as minutes from midnight; null for anything else. */
function minutesOf(time?: string | null): number | null {
  const m = time?.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const [hours, minutes] = [Number(m[1]), Number(m[2])];
  return hours < 24 && minutes < 60 ? hours * 60 + minutes : null;
}

/** A slot's place in the day: its own time, else a main meal's default (the read gives every other slot a time). */
const placeOf = (s: RoutineMeal): number => minutesOf(s.time) ?? MAIN_MEAL_AT[s.name.trim().toLowerCase()] ?? UNTIMED;

/** The family's slots in the day's order (the saved order breaks ties); the three main meals when none is saved yet. */
export const slotsOf = (meals: readonly RoutineMeal[]): RoutineMeal[] =>
  meals.length ? [...meals].sort((a, b) => placeOf(a) - placeOf(b)) : SLOTS.map((name) => ({ name }));

/** A day's meals in the family's slot order (`slotsOf`), whatever order they were saved in; a meal under no saved slot's name
 *  goes after them, in its saved order. */
export function inSlotOrder<T>(meals: readonly RoutineMeal[], items: readonly T[], slotOf: (x: T) => string): T[] {
  const key = (name: string) => name.trim().toLowerCase();
  const rank = new Map(slotsOf(meals).map((s, i) => [key(s.name), i] as const));
  const at = (x: T) => rank.get(key(slotOf(x))) ?? rank.size;
  return [...items].sort((a, b) => at(a) - at(b));
}

/** Is there a slot-day: the slot happens that date, or the family said it is not cooked that date (an off day). A cook's
 *  Mon to Sat dinner "ordered in on Sundays" still has its Sunday dinner, ordered in; an `except` date has none. */
const onDate = (s: RoutineMeal, date: string): boolean => happens(s, date) || (!!offOn(s, date) && !(s.except ?? []).includes(date));

/** Every slot-day from `from` for `days` days, date by date in the family's slot order. */
export function slotDays(meals: readonly RoutineMeal[], from: string, days: number): SlotDay[] {
  const slots = slotsOf(meals);
  return datesFrom(from, days).flatMap((date) => slots.filter((s) => onDate(s, date)).map((s) => ({ date, meal: s.name, off: offOn(s, date) })));
}
