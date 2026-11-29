const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-12` (or a date-time starting with it) as `12 Dec`: day without a leading zero, English 3-letter month. */
export function dMon(date: string): string {
  const [, , m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(date) ?? [];
  if (!m) return date;
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m}`;
}

/** The `HH:MM` of a `YYYY-MM-DDTHH:MM` date-time. */
export const hhmm = (dateTime: string): string => dateTime.slice(11, 16);

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A day header: `2026-12-12` as `Saturday 12 Dec`. Read as a UTC date, so the viewer's time zone never shifts the weekday. */
export function weekdayDMon(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) return date;
  return `${WEEKDAYS[new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()]} ${dMon(date)}`;
}

/**
 * The trip's name, one rule for the Route page's header and the family calendar's "Part of the … trip" (owner 2026-11-29): the
 * destination setting when it names the trip, else its cities joined ("Budapest, Prague, Amsterdam, Paris"). A destination that
 * is only one of several stops (the first city the brief named) is not the trip's name.
 */
export function tripName(destination: string | null | undefined, cities: string[]): string {
  const names = cities.map((c) => c.trim()).filter(Boolean);
  const d = destination?.trim();
  const oneStop = !!d && names.length > 1 && names.some((c) => c.toLowerCase() === d.toLowerCase());
  return d && !oneStop ? d : names.join(", ");
}
