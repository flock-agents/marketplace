import type { RouteRow } from "./types";
import { effectOf, stopDates } from "./nights";

/** Something already booked on the trip. `from`/`to` are YYYY-MM-DDTHH:MM (a stay: check-in and check-out). */
export type Booked = {
  id: string;
  kind: "stay" | "leg" | "activity";
  rowId: string | null;
  from: string;
  to: string;
  place: string;
  label: string;
};

export type Consequence =
  | { kind: "nights"; stopId: string; delta: number; chip: string }
  | {
      kind: "clash";
      booked: Booked;
      why: "stay_dates" | "missed_connection" | "short_connection" | "day_gone" | "overlaps_arrival";
      say: string;
    }
  | { kind: "stay_to_recheck"; stopId: string }
  | { kind: "past_end" }
  | { kind: "empties_stop"; stopId: string };

type Option = { depart_at: string; arrive_at: string; from_place: string; to_place: string };
type Clash = Extract<Consequence, { kind: "clash" }>;

/** Minimum connection times, in minutes. */
export const MIN_CONNECTION_SAME_STOP = 30;
export const MIN_CONNECTION_FLIGHT_TO_FLIGHT = 120;
export const MIN_CONNECTION_FLIGHT_AND_OTHER = 180;
/** Arriving at a booked stay after this on its check-in day is a warning. */
export const LATE_ARRIVAL = "22:00";

const day = (iso: string) => iso.slice(0, 10);
const clock = (iso: string) => (iso.length > 10 ? iso.slice(11, 16) : "00:00");
const minutes = (iso: string) => Date.parse(`${day(iso)}T${clock(iso)}:00Z`) / 60_000;

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Sun 3 Nov" */
const sayDay = (iso: string) => {
  const d = new Date(`${day(iso)}T00:00:00Z`);
  return `${DOW[d.getUTCDay()]} ${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
};

const minConnection = (a: RouteRow["mode"], b: RouteRow["mode"]) => {
  const flights = Number(a === "fly") + Number(b === "fly");
  return flights === 2 ? MIN_CONNECTION_FLIGHT_TO_FLIGHT : flights === 1 ? MIN_CONNECTION_FLIGHT_AND_OTHER : MIN_CONNECTION_SAME_STOP;
};

/**
 * Everything choosing `option` for a leg changes along the route, and everything already booked it
 * clashes with. Nights come from `effectOf`; the trip end never moves (`past_end` instead). Only the two
 * stops the leg touches change dates, so stays and activities are checked there; booked legs are checked
 * against this leg's times in route order (onward legs against the arrival, earlier legs against the departure).
 */
export function consequences(
  rows: RouteRow[],
  booked: Booked[],
  change: { legId: string; option: Option },
  tripEnd: string,
): Consequence[] {
  const { legId, option } = change;
  const list = [...rows].sort((a, b) => a.seq - b.seq);
  const i = list.findIndex((r) => r.id === legId);
  const effect = effectOf(list, legId, option, tripEnd);
  const leg = list[i];
  const stopBefore = list[i - 1]?.type === "stop" ? list[i - 1] : undefined;
  const stopAfter = list[i + 1]?.type === "stop" ? list[i + 1] : undefined;

  const startRow = list.find((r) => r.type === "start")!;
  const tripStart = day(startRow.depart_at ?? startRow.arrive_at ?? "");
  const dates = stopDates(list.map((r) => (r.id === legId ? { ...r, ...option } : r)), tripStart, tripEnd);

  const out: Consequence[] = [];
  const moved = [effect.before, effect.after].filter((m): m is { stopId: string; delta: number } => !!m);
  for (const m of moved) out.push({ kind: "nights", stopId: m.stopId, delta: m.delta, chip: effect.chip });
  const kept = stopAfter ?? stopBefore;
  if (!moved.length && kept) out.push({ kind: "nights", stopId: kept.id, delta: 0, chip: effect.chip });

  const seqOf = new Map(list.map((r) => [r.id, r.seq]));
  const rank = (b: Booked) => (b.rowId != null && seqOf.has(b.rowId) ? seqOf.get(b.rowId)! : Number.POSITIVE_INFINITY);
  const inRouteOrder = [...booked].sort((a, b) => rank(a) - rank(b) || minutes(a.from) - minutes(b.from));

  const clash = (b: Booked, why: Clash["why"], say: string): Clash => ({ kind: "clash", booked: b, why, say });
  const bookedAt = (b: Booked) => `${b.label} is booked ${sayDay(b.from)} ${clock(b.from)}`;

  for (const b of inRouteOrder) {
    if (b.kind === "leg") {
      const c = checkLeg(b);
      if (c) out.push(c);
      continue;
    }
    for (const side of ["after", "before"] as const) {
      const stop = side === "after" ? stopAfter : stopBefore;
      if (!stop || b.rowId !== stop.id) continue;
      const span = dates[stop.id];
      const c = b.kind === "stay" ? checkStay(b, side, span) : checkActivity(b, side, span);
      if (c) out.push(c);
    }
  }

  for (const m of moved) {
    const stop = list.find((r) => r.id === m.stopId)!;
    const stayBooked = stop.booking_id || booked.some((b) => b.kind === "stay" && b.rowId === stop.id);
    if (stop.chosen_id && !stayBooked) out.push({ kind: "stay_to_recheck", stopId: stop.id });
  }
  if (effect.emptiesStop) {
    for (const m of moved) if (dates[m.stopId].nights <= 0) out.push({ kind: "empties_stop", stopId: m.stopId });
  }
  if (effect.pastEnd) out.push({ kind: "past_end" });
  return out;

  function checkLeg(b: Booked): Clash | undefined {
    if (b.rowId === legId) {
      // The leg is booked: any other option travels without the booked ticket.
      const same = minutes(b.from) === minutes(option.depart_at) && minutes(b.to) === minutes(option.arrive_at);
      return same ? undefined : clash(b, "missed_connection", bookedAt(b));
    }
    const other = list.find((r) => r.id === b.rowId);
    const need = minConnection(leg.mode, other?.mode ?? null);
    const onward = other ? other.seq > leg.seq : minutes(b.from) >= minutes(option.depart_at);
    const gap = onward ? minutes(b.from) - minutes(option.arrive_at) : minutes(option.depart_at) - minutes(b.to);
    if (gap < 0) return clash(b, "missed_connection", bookedAt(b));
    if (gap < need) return clash(b, "short_connection", bookedAt(b));
    return undefined;
  }

  function checkStay(b: Booked, side: "before" | "after", span: { from: string; to: string }): Clash | undefined {
    if (side === "after") {
      if (day(b.from) !== span.from) return clash(b, "stay_dates", `${b.label} is booked from ${sayDay(b.from)}`);
      if (day(option.arrive_at) === day(b.from) && clock(option.arrive_at) > LATE_ARRIVAL) {
        return clash(b, "overlaps_arrival", `Arriving after ${LATE_ARRIVAL} at ${b.label} on ${sayDay(b.from)}`);
      }
      return undefined;
    }
    if (day(b.to) !== span.to) return clash(b, "stay_dates", `${b.label} is booked until ${sayDay(b.to)}`);
    return undefined;
  }

  function checkActivity(b: Booked, side: "before" | "after", span: { from: string; to: string }): Clash | undefined {
    const on = day(b.from);
    if (on < span.from || on > span.to) return clash(b, "day_gone", bookedAt(b));
    if (side === "after" && on === day(option.arrive_at) && minutes(b.from) < minutes(option.arrive_at)) {
      return clash(b, "overlaps_arrival", bookedAt(b));
    }
    if (side === "before" && on === day(option.depart_at) && minutes(b.to) > minutes(option.depart_at)) {
      return clash(b, "day_gone", bookedAt(b));
    }
    return undefined;
  }
}

/** The option card's chips: the nights chip first, then one chip per clash in route order. */
export function optionChips(cs: Consequence[]): string[] {
  const n = cs.find((c) => c.kind === "nights");
  const first = n?.kind === "nights" ? n.chip : cs.some((c) => c.kind === "past_end") ? "Past the trip end" : "Keeps the planned dates";
  return [first, ...cs.flatMap((c) => (c.kind === "clash" ? [c.say] : []))];
}
