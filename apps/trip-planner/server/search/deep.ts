// Deep look: the closer look at the shortlist's finalists. Pure over rows, it writes nothing.
// `deepLook` takes the candidates that passed the filters, orders them by rating (the number, else the tier's proxy:
// excellent 9, great 8) high first, then cheapest price, marks the top 15 `finalist` and the rest `dropped` with reason
// `not_top`, and returns the full list (finalists first, in rank order). It also sets `minutes_to_activities` (mean
// travel minutes to approved activities that have coordinates, else null). The seller-page numbers, photos and reviews
// come from the agent's look-closer job (gather.ts); `needsLook` says which finalists want one (no number, or under 3 photos). Flights and trains get
// no look and no minutes. Persisting the result is the caller's job.
import { and, eq, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { activities } from "./schema";
import type { CandidateRow } from "./types";
import { selectFinalists } from "./finalists";
import { travelMinutes, hasCoords, type Point, type Spot } from "./travel";

const PHOTOS_WANTED = 3;

export { travelMinutes } from "./travel";

/** Approved activities that have coordinates, with their names (the why line names the nearest). Sample rows are not the family's. */
export function approvedSpots(kit: Pick<Kit, "db">): Spot[] {
  return (kit.db.select().from(activities)
    .where(and(eq(activities.status, "approved"), sql`${activities.id} NOT IN (SELECT row_id FROM _samples WHERE table_name = 'activities')`)).all() as any[])
    .filter((a): boolean => hasCoords(a)).map((a) => ({ name: String(a.name), lat: a.lat as number, lng: a.lng as number }));
}

/** A stay finalist wants a look at its seller pages when it lacks a numeric rating or has fewer than three photos (any photos). */
export function needsLook(c: CandidateRow): boolean {
  if (c.kind !== "stay") return false;
  return c.rating == null || c.photos.length < PHOTOS_WANTED;
}

export async function deepLook(kit: Pick<Kit, "db">, passed: CandidateRow[]): Promise<CandidateRow[]> {
  const { top, rest } = selectFinalists(passed);

  const spots: Point[] = approvedSpots(kit);
  const finalists = top.map((c): CandidateRow => {
    let minutes: number | null = null;
    if (c.kind === "stay" && spots.length && hasCoords(c)) {
      minutes = Math.round(spots.reduce((s, a) => s + travelMinutes(c as Point, a), 0) / spots.length);
    }
    return { ...c, state: "finalist", minutes_to_activities: minutes };
  });
  return [...finalists, ...rest];
}
