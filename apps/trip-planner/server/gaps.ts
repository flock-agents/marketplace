import { dMon } from "./format";
import type { stops } from "./db/schema";

export type StopRow = typeof stops.$inferSelect;
export type Gap = {
  kind: "no_transfer_from_arrival" | "no_stay" | "no_transfer_between_stays" | "no_way_back";
  day: string;
  after_stop_id?: string;
  say: string;
};

const isTravel = (s: StopRow) => s.kind === "flight" || s.kind === "train";
const arrivalDay = (s: StopRow) => s.end_day ?? s.day;
const addDay = (d: string) => { const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + 1); return t.toISOString().slice(0, 10); };

/** What is missing in the trip, from plain stop rows. Cancelled stops are ignored. Pure. */
export function findGaps(all: StopRow[]): Gap[] {
  const rows = all.filter((s) => s.status !== "cancelled");
  const travel = rows.filter(isTravel);
  const stays = rows.filter((s) => s.kind === "stay").sort((a, b) => a.day.localeCompare(b.day));
  const transits = rows.filter((s) => s.kind === "transit");
  const gaps: Gap[] = [];

  // Nights with no stay: from the first arrival (or first check-in) to the day before the last departure.
  const arrivals = travel.map(arrivalDay).sort();
  const start = arrivals[0] ?? stays[0]?.day;
  const endExclusive = travel.length ? travel.map((s) => s.day).sort().at(-1)! : stays.map((s) => s.end_day ?? s.day).sort().at(-1);
  if (start && endExclusive) {
    for (let night = start; night < endExclusive; night = addDay(night)) {
      if (!stays.some((s) => s.day <= night && night < (s.end_day ?? s.day))) gaps.push({ kind: "no_stay", day: night, say: `No stay booked for the night of ${dMon(night)}.` });
    }
  }

  // A transit on `day`, at or after `from` (a missing time counts).
  const transitOn = (day: string, from?: string | null) => transits.some((t) => t.day === day && (!from || !t.time || t.time >= from));

  for (const f of travel) {
    const day = arrivalDay(f);
    if (f.to_place && stays.some((s) => s.place === f.to_place)) continue;
    const stay = stays.find((s) => s.day === day);
    if (stay && !transitOn(day, f.end_time)) gaps.push({ kind: "no_transfer_from_arrival", day, after_stop_id: f.id, say: `No way from ${f.to_place ?? f.title} to ${stay.title} yet.` });
  }

  for (const a of stays) {
    if (!a.end_day) continue;
    const b = stays.find((s) => s !== a && s.day === a.end_day && s.place !== a.place);
    if (b && !transitOn(b.day)) gaps.push({ kind: "no_transfer_between_stays", day: b.day, after_stop_id: a.id, say: `No way from ${a.title} to ${b.title} yet.` });
  }

  const lastEnd = stays.map((s) => s.end_day ?? s.day).sort().at(-1);
  if (travel.length && lastEnd && !travel.some((s) => s.day >= lastEnd)) gaps.push({ kind: "no_way_back", day: lastEnd, say: `No way back booked after ${dMon(lastEnd)}.` });

  return gaps;
}
