// Disabled (5.0): the 4.6 code that worked out what a said date meant. "next Friday" said on a Monday became this Friday in an
// eval; the read model now writes ISO dates itself. Kept as reference only (server/legacy/README.md).
import { addDays, weekdayOf, WEEKDAYS, type Weekday } from "../dates";

/** The date of a start said by its weekday, from today (N2: "next Friday" on Monday 30 Nov is Friday 4 Dec): "coming" is the
 *  next such day after today, "following" the one a week after it. */
export function startDate(today: string, day: Weekday, week: "coming" | "following" = "coming"): string {
  const ahead = ((WEEKDAYS.indexOf(day) - WEEKDAYS.indexOf(weekdayOf(today)) + 7) % 7) || 7;
  return addDays(today, ahead + (week === "following" ? 7 : 0));
}
/** A read's dates of a stay or a dated rule: its starts and for_days worked out from today, else its own from and to. */
export function saidDates(x: { from?: unknown; to?: unknown; until?: unknown; starts?: unknown; for_days?: unknown }, today: string): { from: string; to: string } {
  const st = x.starts as { day?: unknown; week?: unknown } | undefined;
  const day = WEEKDAYS.find((d) => d === st?.day);
  const n = typeof x.for_days === "number" && x.for_days >= 1 ? Math.round(x.for_days) : null;
  const given = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const from = day ? startDate(today, day, st?.week === "following" ? "following" : "coming") : given(x.from);
  const to = n && from ? addDays(from, n - 1) : given(x.to) || given(x.until) || from;
  return { from, to };
}

