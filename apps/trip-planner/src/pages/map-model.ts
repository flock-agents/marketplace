import type { ItineraryDay } from "./shared";

export interface MapPin { n: number; stop_id: string; lat: number; lng: number; title: string; approximate: boolean }
export interface MapLeg { from: [number, number]; to: [number, number]; style: "air" | "rail" | "road" }
export interface MapModel { pins: MapPin[]; legs: MapLeg[]; bounds: [[number, number], [number, number]] | null }

const LEG_STYLE: Record<string, MapLeg["style"]> = { flight: "air", train: "rail", transit: "road" };

/** The pins, legs and bounds for the map: pins are numbered over the whole trip, then `day` (a date or "all") picks what shows. */
export function buildMapModel(days: ItineraryDay[], day: string | "all"): MapModel {
  const pins: MapPin[] = [];
  const legs: MapLeg[] = [];
  let n = 0;
  for (const d of days) {
    for (const s of d.stops) {
      if (s.status === "cancelled") continue;
      const shown = day === "all" || d.day === day;
      if (s.coord !== "none" && s.lat != null && s.lng != null) {
        n += 1;
        if (shown) pins.push({ n, stop_id: s.id, lat: s.lat, lng: s.lng, title: s.title, approximate: s.coord === "approximate" });
      }
      const style = LEG_STYLE[s.kind];
      if (shown && style && s.coord !== "none" && s.lat != null && s.lng != null && s.to_lat != null && s.to_lng != null) {
        legs.push({ from: [s.lat, s.lng], to: [s.to_lat, s.to_lng], style });
      }
    }
  }
  const pts: [number, number][] = [...pins.map((p): [number, number] => [p.lat, p.lng]), ...legs.flatMap((l) => [l.from, l.to])];
  if (!pts.length) return { pins, legs, bounds: null };
  const lats = pts.map((p) => p[0]), lngs = pts.map((p) => p[1]);
  return { pins, legs, bounds: [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]] };
}
