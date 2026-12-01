// The slot-days of a range: each of the family's slots on each date it happens, in the family's slot order, with the days it is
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

export const slotsOf = (meals: readonly RoutineMeal[]): RoutineMeal[] => (meals.length ? [...meals] : SLOTS.map((name) => ({ name })));

/** Every slot-day from `from` for `days` days, date by date in the family's slot order. */
export function slotDays(meals: readonly RoutineMeal[], from: string, days: number): SlotDay[] {
  const slots = slotsOf(meals);
  return datesFrom(from, days).flatMap((date) => slots.filter((s) => happens(s, date)).map((s) => ({ date, meal: s.name, off: offOn(s, date) })));
}
