import { useCallback, useEffect, useState } from "react";
import { kitFetch, subscribeEvents } from "../flock/ui";

import { dMon, weekdayDMon } from "../../server/format";

export { dMon, weekdayDMon };

export interface Stop {
  id: string; day: string; time: string | null; end_day: string | null; end_time: string | null;
  kind: string; title: string; place: string | null; to_place: string | null;
  number: string | null; seat_status: string | null; status: string; booking_id: string | null; note: string | null;
  lat: number | null; lng: number | null; to_lat: number | null; to_lng: number | null; coord: string;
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
  const load = useCallback(async () => {
    try { setData(await kitFetch<T>(path)); setError(null); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn't load"); }
    finally { setLoading(false); }
  }, [path]);
  const watch = tables.join(",");
  useEffect(() => {
    void load();
    const names = watch.split(",");
    return subscribeEvents((e) => { if (names.includes(e.table)) void load(); }, () => void load());
  }, [load, watch]);
  return { data, error, loading, refetch: load };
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
