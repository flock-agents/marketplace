// Deep look: the closer look at the shortlist's finalists. Pure over rows, it writes nothing.
// `deepLook` takes the candidates that passed the filters, orders them by rating (the number, else the tier's proxy:
// excellent 9, great 8) high first, then cheapest price, marks the top 15 `finalist` and the rest `dropped` with reason
// `not_top`, and returns the full list (finalists first, in rank order). It also sets `minutes_to_activities` (mean
// travel minutes to approved activities that have coordinates, else null). The seller-page numbers, photos and reviews
// come from the agent's look-closer job (gather.ts); `needsLook` says which finalists want one. Flights and trains get
// no look and no minutes. Persisting the result is the caller's job.
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities } from "./schema";
import type { CandidateRow } from "./types";
import { ratingForOrder } from "./rank";

const FINALISTS = 15;
const ROOM_PHOTOS_WANTED = 3;
const KMH = 30;
const DETOUR = 1.4;

type Point = { lat: number; lng: number };

/** Minutes by road between two points: straight-line km x 1.4 detour at 30 km/h. */
export function travelMinutes(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  const km = 2 * 6371 * Math.asin(Math.sqrt(h));
  return Math.round((km * DETOUR) / KMH * 60);
}

const cheapest = (c: CandidateRow) => c.offers.length ? Math.min(...c.offers.map((o) => o.price_total)) : Infinity;
const hasCoords = (p: { lat?: number | null; lng?: number | null }): p is Point => typeof p.lat === "number" && typeof p.lng === "number";

/** A stay finalist wants a look at its seller pages when it lacks a numeric rating, three room photos or recent reviews. */
export function needsLook(c: CandidateRow): boolean {
  if (c.kind !== "stay") return false;
  const roomPhotos = c.photos.filter((p) => p.room === true).length;
  return c.rating == null || roomPhotos < ROOM_PHOTOS_WANTED || c.recent_reviews.length === 0;
}

export async function deepLook(kit: Pick<Kit, "db">, passed: CandidateRow[]): Promise<CandidateRow[]> {
  const ordered = [...passed].sort((a, b) => (ratingForOrder(b) ?? -Infinity) - (ratingForOrder(a) ?? -Infinity) || cheapest(a) - cheapest(b));
  const top = ordered.slice(0, FINALISTS);
  const rest = ordered.slice(FINALISTS).map((c): CandidateRow => ({ ...c, state: "dropped", reason: "not_top" }));

  const spots = (kit.db.select().from(activities).where(eq(activities.status, "approved")).all() as any[]).filter(hasCoords) as Point[];
  const finalists = top.map((c): CandidateRow => {
    let minutes: number | null = null;
    if (c.kind === "stay" && spots.length && hasCoords(c)) {
      minutes = Math.round(spots.reduce((s, a) => s + travelMinutes(c as Point, a), 0) / spots.length);
    }
    return { ...c, state: "finalist", minutes_to_activities: minutes };
  });
  return [...finalists, ...rest];
}
