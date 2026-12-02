// The calendar the model reads: dates with their weekday names, so it can write explicit ISO dates itself. Code never works
// out what a phrase like "next Friday" means.
import { addDays, dayName, weekdayOf } from "../dates";

/** How many days the read step sees ahead (and today). */
export const CALENDAR_DAYS = 21;

/** The dates from `from`, `days` of them, in order. */
export const datesFrom = (from: string, days: number): string[] => Array.from({ length: days }, (_, i) => addDays(from, i));

/** "2026-12-04 Friday" lines from today, today marked. */
export function calendarText(today: string, days = CALENDAR_DAYS): string {
  return datesFrom(today, days).map((d) => `${d} ${dayName(weekdayOf(d))}${d === today ? " (today)" : ""}`).join("\n");
}
