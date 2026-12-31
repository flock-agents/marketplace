export const LATEST = 23 * 60 + 50;
export const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export const DAY_MIN = 24 * 60;
/** The clock time of a minute from a day's start, past midnight too: 1500 is 01:00. For an end; a start uses fromMin. */
export const clockOf = (m: number) => `${String(Math.floor((m % DAY_MIN) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** HH:MM, never past 23:50: anything after midnight belongs to the next day. */
export const fromMin = (m: number) => clockOf(Math.max(0, Math.min(LATEST, Math.round(m))));
/** When a thing is over, in minutes from its day's start: past 24:00 when its end time is earlier than its start (20:00 to
 *  01:00). A thing with no end lasts `duration_min`, else 90 minutes. Never shown: the card shows its own end. */
export const endMin = (x: { start?: string | null; end?: string | null; duration_min?: number | null }): number => {
  const s = toMin(x.start!);
  if (!x.end) return s + (x.duration_min ?? 90);
  const e = toMin(x.end);
  return e < s ? e + DAY_MIN : e;
};
export const runsPastMidnight = (x: Parameters<typeof endMin>[0]): boolean => endMin(x) >= DAY_MIN;
/** A day's opening hours in minutes from that day's start; a closing time not after the opening is the next morning's. */
export const openSpan = ([open, close]: readonly [string, string]): [number, number] => {
  const o = toMin(open), c = toMin(close);
  return [o, c <= o ? c + DAY_MIN : c];
};
