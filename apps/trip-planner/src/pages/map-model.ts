import type { RouteMode } from "../../server/route/types";
import type { ViewRow } from "./route-model";

export type Point = { lat: number; lng: number };
/** A place on the map: a stop with its route number, or where the trip starts or ends. */
export interface MapPin { id: string; kind: "stop" | "end"; n?: number; title: string; lat: number; lng: number }
/** A leg as a line between its two places: solid once chosen, dashed while still to choose; `origin` when it leaves from or
 *  returns to the start or end place (drawn dotted, running off the map toward it). */
export interface MapLine { id: string; from: [number, number]; to: [number, number]; chosen: boolean; origin: boolean; mode?: RouteMode }
export interface RouteMap { pins: MapPin[]; lines: MapLine[]; missing: string[]; bounds: [[number, number], [number, number]] | null }

const CHOSEN = new Set(["book", "booking", "done", "clash"]);
/** The family's own place, not a place on a map (the server never looks it up either): never listed as missing. */
const NOT_A_PLACE = /^\s*(home|house)\s*$/i;

/**
 * The route on a map: stops numbered as on the Route tab, the start and end place (once when they are the same place), and
 * each leg as a line between its places. Points come only from `coords` (the geocoder's answers); a place without one is
 * not drawn but named in `missing`, once, in route order.
 */
export function buildRouteMap(rows: ViewRow[], coords: Record<string, Point | null | undefined>): RouteMap {
  const at = (place: string | null | undefined): Point | null => (place ? coords[place.trim()] ?? null : null);
  const pins: MapPin[] = [];
  const lines: MapLine[] = [];
  const missing: string[] = [];
  const miss = (place: string | null | undefined) => { const p = place?.trim(); if (p && !NOT_A_PLACE.test(p) && !missing.includes(p)) missing.push(p); };
  let n = 0;
  rows.forEach((r, i) => {
    if (r.type === "leg") {
      const a = at(rows[i - 1]?.place), b = at(rows[i + 1]?.place);
      const origin = rows[i - 1]?.type === "start" || rows[i + 1]?.type === "end";
      if (a && b) lines.push({ id: r.id, from: [a.lat, a.lng], to: [b.lat, b.lng], chosen: CHOSEN.has(r.status), origin, ...(CHOSEN.has(r.status) && r.mode && { mode: r.mode }) });
      return;
    }
    const num = r.type === "stop" ? ++n : undefined;
    const p = at(r.place);
    if (!p) { miss(r.place); return; }
    // The trip back to where it started is the same place: one pin.
    if (r.type !== "stop" && pins.some((x) => x.kind === "end" && x.title === r.place)) return;
    pins.push({ id: r.id, kind: r.type === "stop" ? "stop" : "end", ...(num && { n: num }), title: r.place ?? "", lat: p.lat, lng: p.lng });
  });
  const pts = [...pins.map((p): [number, number] => [p.lat, p.lng]), ...lines.flatMap((l) => [l.from, l.to])];
  if (!pts.length) return { pins, lines, missing, bounds: null };
  const lats = pts.map((p) => p[0]), lngs = pts.map((p) => p[1]);
  return { pins, lines, missing, bounds: [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]] };
}

/** The words under the map for the places it cannot show yet. */
export const missingLine = (missing: string[]): string | null => (missing.length ? `Not on the map yet: ${missing.join(", ")}.` : null);

/** The Route row a tapped pin opens: a stop's own row (the same openId as tapping the row); the start or end opens nothing. */
export const pinOpens = (pin: MapPin): string | null => (pin.kind === "stop" ? pin.id : null);

/** Where the map looks (owner 2026-11-28): the destination and the places visited, on every screen. The stops' bounds, never
 *  the start or end place (its pin stays on the map, its legs run off the edge toward it); one place at a city zoom. */
export type MapFocus = { bounds: [[number, number], [number, number]] } | { centre: [number, number]; zoom: number } | null;
export const CITY_ZOOM = 11;
export function mapFocus(model: RouteMap): MapFocus {
  const stops = model.pins.filter((p) => p.kind === "stop");
  const pts = stops.length ? stops : model.pins;
  if (!pts.length) return null;
  const lats = pts.map((p) => p.lat), lngs = pts.map((p) => p.lng);
  const sw: [number, number] = [Math.min(...lats), Math.min(...lngs)], ne: [number, number] = [Math.max(...lats), Math.max(...lngs)];
  if (sw[0] === ne[0] && sw[1] === ne[1]) return { centre: sw, zoom: CITY_ZOOM };
  return { bounds: [sw, ne] };
}
