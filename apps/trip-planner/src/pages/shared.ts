import { useCallback, useEffect, useRef, useState } from "react";
import { kitFetch, subscribeEvents } from "../flock/ui";
import { latestOnly } from "./latest";

import { dMon, weekdayDMon } from "../../server/format";

export { dMon, weekdayDMon };

export interface Stop {
  id: string; day: string; time: string | null; end_day: string | null; end_time: string | null;
  kind: string; title: string; place: string | null; to_place: string | null;
  number: string | null; seat_status: string | null; status: string; booking_id: string | null; note: string | null;
  lat: number | null; lng: number | null; to_lat: number | null; to_lng: number | null; coord: string;
  /** A row of the sample trip (until the first real booking clears them). */
  _sample?: true;
  /** Its live status from Flock's event store, once Flock's prep checks it (0.12.0): absent before, or on an older Flock. */
  live?: { state?: string; departs_at?: string; arrives_at?: string; gate?: string; terminal?: string; platform?: string; seat?: string; at?: string };
}
export interface Gap { kind: string; day: string; after_stop_id?: string; say: string }
export interface ItineraryDay { day: string; stops: Stop[]; gaps: Gap[] }
export interface Itinerary { days: ItineraryDay[] }
export interface Booking {
  id: string; kind: string; provider: string; ref: string; status: string; travellers: string[]; source: string; note: string | null; stops: Stop[];
}

/** Stop kinds: the icon for the row. */
export const KIND_ICON: Record<string, string> = {
  flight: "plane", train: "train-front", transit: "car", stay: "bed-double", activity: "sun", food: "utensils",
};
/** A stop's status as a pill: planned shows nothing. */
export const STOP_TONES = { changed: "warning", cancelled: "danger" } as const;
export const STOP_LABELS = { changed: "Changed", cancelled: "Cancelled" };
/** Keyed by the words shown: PropertyChips shows the value as given. */
export const BOOKING_TONES = { Booked: "success", Changed: "warning", Cancelled: "danger" } as const;
export const BOOKING_LABELS = { booked: "Booked", changed: "Changed", cancelled: "Cancelled" };

/** Reads one of the app's own routes and reads it again when any of `tables` changes (the kit's live events) or the feed reconnects. */
export function useApi<T>(path: string, tables: string[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Reads can overlap (two live events in a row): only the newest one's answer is shown, never a slower older one.
  const take = useRef(latestOnly()).current;
  const load = useCallback(() => take(() => kitFetch<T>(path),
    (v) => { setData(v); setError(null); },
    (e) => setError(e instanceof Error ? e.message : "Couldn't load"),
    () => setLoading(false)), [path, take]);
  const watch = tables.join(",");
  useEffect(() => {
    void load();
    const names = watch.split(",");
    return subscribeEvents((e) => { if (names.includes(e.table)) void load(); }, () => void load());
  }, [load, watch]);
  return { data, error, loading, refetch: load };
}

/** A stop's live status in a few words, from the event store's checks: "Delayed · leaves 09:40 · Gate B12"; "" with none. */
export function liveLine(s: Stop): string {
  const l = s.live;
  if (!l) return "";
  const state = l.state ? l.state.charAt(0).toUpperCase() + l.state.slice(1).replace(/_/g, " ") : "";
  // The time as the place reads it: a UTC time ("…Z") is not the clock at the airport, so it is left out.
  const leaves = l.departs_at && /T\d{2}:\d{2}/.test(l.departs_at) && !/Z$/i.test(l.departs_at) ? `leaves ${l.departs_at.slice(11, 16)}` : "";
  return [state, leaves, l.terminal ? `Terminal ${l.terminal}` : "", l.gate ? `Gate ${l.gate}` : "", l.platform ? `Platform ${l.platform}` : ""].filter(Boolean).join(" · ");
}

/** When a stop happens, in one short line: `07:05 → 08:30`, `07:05 → 13 Dec 08:30`, or a stay's `Check-in 14:00 · until 21 Dec`. */
export function when(s: Stop): string {
  if (s.kind === "stay") return [s.time ? `Check-in ${s.time}` : "Check-in", s.end_day ? `until ${dMon(s.end_day)}` : ""].filter(Boolean).join(" · ");
  const end = s.end_time ? (s.end_day && s.end_day !== s.day ? `${dMon(s.end_day)} ${s.end_time}` : s.end_time) : "";
  return [s.time ?? "", end].filter(Boolean).join(" → ");
}
/** Where a stop is: `BLR → COK`, or its place. A travel title already names the route, so only the place shows for others. */
export function where(s: Stop): string | null {
  if (s.to_place && (s.kind === "flight" || s.kind === "train" || s.kind === "transit")) return s.title.includes("→") ? null : `${s.place} → ${s.to_place}`;
  return s.place && s.place !== s.title ? s.place : null;
}
