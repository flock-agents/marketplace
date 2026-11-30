import type { RouteMode } from "../../server/route/types";
import type { ApiLine } from "./days-model";
import type { TimelineItem } from "./route-model";
import { photoSrc } from "./photo";
import { nightsWord, range, type StopSpans, type ViewRow } from "./route-model";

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

/** What the map reads from the server: each place's point, and the city's places (activities with a point) by stop. */
export interface MapPlaces { coords: Record<string, Point | null | undefined>; spots: { name: string; lat: number; lng: number; stopId: string }[] }
export interface RouteMapModel {
  pins: { n: number; rowId: string; lat: number; lng: number; name: string; sub: string }[];
  legs: { from: [number, number]; to: [number, number]; style: "solid" | "dashed" | "dotted-off" }[];
  points: { lat: number; lng: number; name: string }[];
  bounds: [[number, number], [number, number]] | null;
}
/** The small points are drawn only when the map is zoomed in this far, so a whole-route view stays clear. */
export const SPOT_ZOOM = 11;
const SPOTS_PER_CITY = 8;

/**
 * The route map as the mockup draws it: the stops numbered in route order with their nights and dates, each leg as a line
 * (solid once chosen, dashed while open, dotted-off when it runs to or from home), and each city's places as small points
 * (at most 8). The bounds fit the stops only: home stays outside them, its legs run off the edge toward it.
 */
export function routeMapModel(rows: ViewRow[], spans: StopSpans, places: MapPlaces): RouteMapModel {
  const at = (place: string | null | undefined): Point | null => (place ? places.coords[place.trim()] ?? null : null);
  const pins: RouteMapModel["pins"] = [], legs: RouteMapModel["legs"] = [], points: RouteMapModel["points"] = [];
  let n = 0;
  rows.forEach((r, i) => {
    if (r.type === "leg") {
      const a = at(rows[i - 1]?.place), b = at(rows[i + 1]?.place);
      if (!a || !b) return;
      const home = rows[i - 1]?.type === "start" || rows[i + 1]?.type === "end";
      legs.push({ from: [a.lat, a.lng], to: [b.lat, b.lng], style: home ? "dotted-off" : CHOSEN.has(r.status) ? "solid" : "dashed" });
      return;
    }
    if (r.type !== "stop") return;
    n++;
    const p = at(r.place);
    if (!p) return;
    const s = spans[r.id];
    pins.push({ n, rowId: r.id, lat: p.lat, lng: p.lng, name: r.place ?? "", sub: s ? `${nightsWord(s.nights)} · ${range(s.from, s.to)}` : r.nights != null ? nightsWord(r.nights) : "" });
    for (const x of places.spots.filter((x) => x.stopId === r.id).slice(0, SPOTS_PER_CITY)) points.push({ lat: x.lat, lng: x.lng, name: x.name });
  });
  if (!pins.length) return { pins, legs, points, bounds: null };
  const lats = pins.map((p) => p.lat), lngs = pins.map((p) => p.lng);
  return { pins, legs, points, bounds: [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]] };
}

/** One colour a day, cycled by the day's index (day 6 takes the first again). */
export const DAY_COLORS = ["var(--ua)", "var(--info)", "var(--ok)", "var(--risk)", "var(--ink-3)"];
export interface DayMapModel {
  stay: Point | null;
  points: { n: number; id: string; name: string; lat: number; lng: number; day: number; color: string }[];
  lines: { from: Point; to: Point; color: string }[];
}

/**
 * A city's days on a map: each day's places numbered in its order (numbering runs on across days, with no gap for a place
 * that has no point), coloured by day, and a line joining a day's places in order from the stay. `places` is each activity's
 * point by id; the stay is the stop's chosen one. Only activities are places: travel, free time and day headings are not.
 */
export function dayMapModel(stop: { stay: Point | null }, days: { lines: ApiLine[] }[], places: Record<string, Point | null | undefined>): DayMapModel {
  const points: DayMapModel["points"] = [], lines: DayMapModel["lines"] = [];
  let n = 0;
  days.forEach((d, day) => {
    const color = DAY_COLORS[day % DAY_COLORS.length];
    let prev: Point | null = stop.stay;
    for (const l of d.lines) {
      if (l.type !== "activity") continue;
      const p = places[l.id];
      if (!p) continue;
      points.push({ n: ++n, id: l.id, name: l.title, lat: p.lat, lng: p.lng, day, color });
      if (prev) lines.push({ from: prev, to: { lat: p.lat, lng: p.lng }, color });
      prev = { lat: p.lat, lng: p.lng };
    }
  });
  return { stay: stop.stay, points, lines };
}

// ---- A pin's card over the map (owner 2026-11-29): hover shows it, click goes to the list ----

/** The card a pin shows over the map: the same image, title and subtitle as its card in the list. */
export interface PinCard { id: string; title: string; subtitle: string; image: string | null }

/** A city pin's card on the Route map: that city's list card; none for anything but a city. */
export function routePinCard(items: TimelineItem[], rowId: string): PinCard | null {
  const it = items.find((i) => i.id === rowId && i.kind === "city");
  return it ? { id: it.id, title: it.card.title, subtitle: it.card.subtitle, image: it.card.image ?? null } : null;
}

/** A place pin's card on a city's day map: its photo, title and time; none for anything but a place. */
export function dayPinCard(lines: ApiLine[], id: string): PinCard | null {
  const l = lines.find((x) => x.id === id);
  if (!l || l.type !== "activity") return null;
  return { id: l.id, title: l.title, subtitle: l.end ? `${l.time} → ${l.end}` : l.time, image: photoSrc(l.image) };
}

const EDGE = 8, GAP = 22, LIFT = 24;
/** Where a pin's card sits in the map's box (px from its top left): right of the pin, its top a little above the pin's (so it
 *  covers the pin's own name label), flipped to the left when it would pass the right edge, and kept inside the map. */
export function pinCardAt(pin: { x: number; y: number }, map: { w: number; h: number }, card: { w: number; h: number }): { left: number; top: number } {
  let left = pin.x + GAP;
  if (left + card.w > map.w - EDGE) left = pin.x - GAP - card.w;
  left = Math.max(EDGE, Math.min(left, map.w - EDGE - card.w));
  if (card.w > map.w - 2 * EDGE) left = EDGE;
  const top = Math.max(EDGE, Math.min(pin.y - LIFT, map.h - EDGE - card.h));
  return { left, top };
}
