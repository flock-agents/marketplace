import type { RouteRow } from "./types";

type StopSpan = { from: string; to: string; nights: number };

const DAY = 86_400_000;
const day = (iso: string) => iso.slice(0, 10);
const ms = (d: string) => Date.parse(`${day(d)}T00:00:00Z`);
export const addDays = (d: string, n: number) => new Date(ms(d) + n * DAY).toISOString().slice(0, 10);
const diffDays = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);

const ordered = <R extends RouteRow>(rows: R[]): R[] => [...rows].sort((a, b) => a.seq - b.seq);

/**
 * Each stop's dates. Planned nights are pinned: the plan lays the stops end to end from the trip start.
 * A chosen leg moves only the two stops it touches (the stop before ends on its departure date, the
 * stop after starts on its arrival date). Slack never passes further and the trip end never moves.
 */
export function stopDates(rows: RouteRow[], tripStart: string, _tripEnd: string): Record<string, StopSpan> {
  const list = ordered(rows);
  const out: Record<string, StopSpan> = {};
  let planned = day(tripStart);
  list.forEach((row, i) => {
    if (row.type !== "stop") return;
    const plannedFrom = planned;
    const plannedTo = addDays(plannedFrom, row.nights ?? 0);
    planned = plannedTo;
    const prev = list[i - 1];
    const next = list[i + 1];
    const from = prev?.type === "leg" && prev.arrive_at ? day(prev.arrive_at) : plannedFrom;
    const to = next?.type === "leg" && next.depart_at ? day(next.depart_at) : plannedTo;
    out[row.id] = { from, to, nights: Math.max(0, diffDays(from, to)) };
  });
  return out;
}

const nightsWord = (n: number) => `${n} night${n === 1 ? "" : "s"}`;

/**
 * What choosing `option` for a leg would change, worked out before it is chosen.
 * The trip start comes from the start row (its depart_at, else arrive_at); the baseline is the
 * route with this leg unchosen, so a delta is against the plan, whatever the leg holds now.
 */
export function effectOf(
  rows: RouteRow[],
  legId: string,
  option: { depart_at: string; arrive_at: string },
  tripEnd: string,
): {
  before?: { stopId: string; delta: number };
  after?: { stopId: string; delta: number };
  emptiesStop: boolean;
  pastEnd: boolean;
  chip: string;
} {
  const list = ordered(rows);
  const i = list.findIndex((r) => r.id === legId);
  if (i < 0 || list[i].type !== "leg") throw new Error(`not a leg: ${legId}`);
  const startRow = list.find((r) => r.type === "start");
  const tripStart = day(startRow?.depart_at ?? startRow?.arrive_at ?? "");
  if (!tripStart) throw new Error("the start row has no date");

  const withLeg = (patch: Partial<RouteRow>) => list.map((r, k) => (k === i ? { ...r, ...patch } : r));
  const base = stopDates(withLeg({ depart_at: null, arrive_at: null }), tripStart, tripEnd);
  const next = stopDates(withLeg(option), tripStart, tripEnd);

  const prevRow = list[i - 1];
  const nextRow = list[i + 1];
  const stopBefore = prevRow?.type === "stop" ? prevRow : undefined;
  const stopAfter = nextRow?.type === "stop" ? nextRow : undefined;
  const change = (s?: RouteRow) => {
    if (!s) return undefined;
    const delta = next[s.id].nights - base[s.id].nights;
    return delta === 0 ? undefined : { stopId: s.id, delta };
  };
  const before = change(stopBefore);
  const after = change(stopAfter);

  const emptiesStop = [before && stopBefore, after && stopAfter].some((s) => s && next[s.id].nights <= 0);
  const end = day(tripEnd);
  const pastEnd = day(option.arrive_at) > end || day(option.depart_at) > end ||
    [stopBefore, stopAfter].some((s) => s && next[s.id].to > end && base[s.id].to <= end);

  let chip: string;
  if (pastEnd) chip = "Past the trip end";
  else if (!before && !after) {
    const s = stopAfter ?? stopBefore;
    chip = s ? `${s.place} keeps ${nightsWord(next[s.id].nights)}` : "Keeps the planned dates";
  } else {
    const parts: string[] = [];
    if (before && stopBefore) parts.push(`${stopBefore.place} ${before.delta > 0 ? "+" : "-"}${nightsWord(Math.abs(before.delta))}`);
    if (after && stopAfter) {
      const n = next[stopAfter.id].nights;
      parts.push(`${stopAfter.place} ${n === 0 ? "0 nights" : n}`);
    }
    chip = parts.join(", ");
  }
  return { ...(before && { before }), ...(after && { after }), emptiesStop, pastEnd, chip };
}

export const tripSpan = (rows: RouteRow[]) => {
  const start = rows.find((r) => r.type === "start"), end = rows.find((r) => r.type === "end");
  return { from: start?.depart_at ?? start?.arrive_at ?? null, to: end?.arrive_at ?? end?.depart_at ?? null };
};

/**
 * The trip's dates as the family travels them, for the header and the start and end rows: the first leg's departure and the
 * last leg's arrival when those legs have them (a chosen or booked leg: its own times, else its booking's), else the first
 * stay's check-in and the last stay's check-out. A night train out on 25 Dec and a train back arriving 30 Dec read 25-30 Dec,
 * whatever the stays' dates.
 */
export function travelSpan(rows: (RouteRow & { booked?: { from?: string; to?: string } })[], stops: Record<string, { from: string; to: string }>): { from: string | null; to: string | null } {
  const list = ordered(rows);
  const legs = list.filter((r) => r.type === "leg");
  const spans = list.filter((r) => r.type === "stop").map((r) => stops[r.id]).filter(Boolean);
  const first = legs[0], last = legs[legs.length - 1];
  const dated = (s?: string | null) => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? day(s) : null);
  const from = dated(first?.depart_at) ?? dated(first?.booked?.from) ?? spans[0]?.from ?? null;
  const to = dated(last?.arrive_at) ?? dated(last?.booked?.to) ?? spans[spans.length - 1]?.to ?? null;
  return { from, to };
}

/** The dates a row's options must be for: a leg, its travel day; a stay, its check-in and nights ("2026-10-31|2"). */
export function currentDates(rows: RouteRow[], row: RouteRow): string {
  const { from, to } = tripSpan(rows);
  if (!from || !to) return "";
  if (row.type === "stop") { const d = stopDates(rows, from, to)[row.id]; return d ? `${d.from}|${d.nights}` : ""; }
  // A leg's own times are left out: its travel day is the plan's, whatever it holds now.
  const plain = rows.map((r) => (r.id === row.id ? { ...r, depart_at: null, arrive_at: null } : r));
  const prev = plain[plain.findIndex((r) => r.id === row.id) - 1];
  if (!prev) return "";
  if (prev.type === "start") return from.slice(0, 10);
  return stopDates(plain, from, to)[prev.id]?.to ?? "";
}

