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

/** A stay option on the map: a price pin (per night) for a finalist of the latest stay search. */
export interface PricePin { id: string; lat: number; lng: number; name: string; price: string; url: string | null; shortlisted: boolean }

/** The slice of GET /api/shortlist the map reads: the stay section's shown cards and the shortlist, and the trip's nights. */
export interface StayOptions {
  stay: { cards: OptionRow[]; shortlisted: OptionRow[] };
  trip: { nights: number };
}
type OptionRow = { id?: string; key?: string; kind: string; name: string | null; lat: number | null; lng: number | null;
  offers?: { price_total: number; price_per_night?: number; url: string }[] | null };

const rupees = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;

/** Price pins for the stay finalists that have a place: the shortlisted first, then the shown cards (one pin per option), each
 *  at its cheapest offer's per-night price (the total over the nights when no per-night price was given). None when there is
 *  no stay search with options. */
export function buildPricePins(opts: StayOptions | null | undefined): PricePin[] {
  if (!opts?.stay) return [];
  const nights = Math.max(1, opts.trip?.nights ?? 1);
  const pins: PricePin[] = [];
  const seen = new Set<string>();
  const add = (c: OptionRow, shortlisted: boolean) => {
    if (c.kind !== "stay" || c.lat == null || c.lng == null) return;
    const id = c.key ?? c.id ?? `${c.lat},${c.lng}`;
    if (seen.has(id)) return;
    const best = [...(c.offers ?? [])].sort((a, b) => a.price_total - b.price_total)[0];
    if (!best) return;
    seen.add(id);
    const perNight = best.price_per_night ?? best.price_total / nights;
    pins.push({ id, lat: c.lat, lng: c.lng, name: c.name ?? "Stay", price: rupees(perNight), url: best.url || null, shortlisted });
  };
  for (const c of opts.stay.shortlisted ?? []) add(c, true);
  for (const c of opts.stay.cards ?? []) add(c, false);
  return pins;
}

/** The bounds of the trip's pins and legs together with the price pins. */
export function withPricePins(model: MapModel, pins: PricePin[]): MapModel["bounds"] {
  const pts: [number, number][] = [...(model.bounds ?? []), ...pins.map((p): [number, number] => [p.lat, p.lng])];
  if (!pts.length) return null;
  const lats = pts.map((p) => p[0]), lngs = pts.map((p) => p[1]);
  return [[Math.min(...lats), Math.min(...lngs)], [Math.max(...lats), Math.max(...lngs)]];
}
