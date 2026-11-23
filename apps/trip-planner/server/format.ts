const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `2026-12-12` (or a date-time starting with it) as `12 Dec`: day without a leading zero, English 3-letter month. */
export function dMon(date: string): string {
  const [, , m, d] = /^(\d{4})-(\d{2})-(\d{2})/.exec(date) ?? [];
  if (!m) return date;
  return `${Number(d)} ${MONTHS[Number(m) - 1] ?? m}`;
}

/** The `HH:MM` of a `YYYY-MM-DDTHH:MM` date-time. */
export const hhmm = (dateTime: string): string => dateTime.slice(11, 16);
