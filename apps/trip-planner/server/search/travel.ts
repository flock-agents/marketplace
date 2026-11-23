// Minutes by road between two points, pure (no kit or drizzle): shared by deep.ts and rank.ts (and so the eval).
const KMH = 30;
const DETOUR = 1.4;

export type Point = { lat: number; lng: number };
/** An approved activity with coordinates, as the why line names it. */
export type Spot = Point & { name: string };

/** Minutes by road between two points: straight-line km x 1.4 detour at 30 km/h. */
export function travelMinutes(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(h));
  return Math.round((km * DETOUR) / KMH * 60);
}

export const hasCoords = (p: { lat?: number | null; lng?: number | null }): p is Point => typeof p.lat === "number" && typeof p.lng === "number";

/** The nearest spot to a point and the minutes to it; null without coordinates or spots. */
export function nearestSpot(p: { lat?: number | null; lng?: number | null }, spots: Spot[]): { name: string; minutes: number } | null {
  if (!hasCoords(p) || !spots.length) return null;
  let best: { name: string; minutes: number } | null = null;
  for (const s of spots) {
    const m = travelMinutes(p, s);
    if (!best || m < best.minutes) best = { name: s.name, minutes: m };
  }
  return best;
}
