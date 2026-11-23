// Deep look: the closer look at the shortlist's finalists. Pure over rows, it writes nothing.
// `deepLook` takes the candidates that passed the filters, orders them by rating (high first) then cheapest
// price, marks the top 15 `finalist` and the rest `dropped` with reason `not_top`, and returns the full list
// (finalists first, in rank order). For each stay finalist with a property token and fewer than 3 room photos
// or no recent reviews it calls `api.hotel` once, in parallel, and unions the photos and reviews into the row
// (lat/lng only when missing); a failed or thrown call leaves the row unchanged. It also sets
// `minutes_to_activities` (mean travel minutes to approved activities that have coordinates, else null).
// Flights and trains get no detail calls and no minutes. Persisting the result is the caller's job.
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import type { BriefView } from "./brief";
import { activities } from "./schema";
import type { CandidateRow } from "./types";
import type { SearchDeps } from "./routes";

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

async function enrich(c: CandidateRow, api: NonNullable<SearchDeps["api"]>, brief: BriefView): Promise<CandidateRow> {
  const roomPhotos = c.photos.filter((p) => p.room === true).length;
  if (c.kind !== "stay" || !c.property_token || (roomPhotos >= ROOM_PHOTOS_WANTED && c.recent_reviews.length > 0)) return c;
  try {
    const r = await api.hotel({
      property_token: c.property_token, check_in: brief.start_date ?? "", check_out: brief.end_date ?? "",
      adults: brief.adults ?? 2, children_ages: brief.children_ages ?? [],
    });
    if (!r.ok) return c;
    const photos = [...c.photos];
    for (const p of r.items.photos ?? []) if (!photos.some((x) => x.url === p.url)) photos.push(p);
    const recent_reviews = [...c.recent_reviews];
    for (const v of r.items.recent_reviews ?? []) if (!recent_reviews.some((x) => x.text === v.text)) recent_reviews.push(v);
    return {
      ...c, photos, recent_reviews,
      lat: c.lat ?? r.items.lat ?? null,
      lng: c.lng ?? r.items.lng ?? null,
    };
  } catch {
    return c;
  }
}

export async function deepLook(kit: Pick<Kit, "db">, deps: Pick<SearchDeps, "api">, passed: CandidateRow[], brief: BriefView): Promise<CandidateRow[]> {
  const ordered = [...passed].sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity) || cheapest(a) - cheapest(b));
  const top = ordered.slice(0, FINALISTS);
  const rest = ordered.slice(FINALISTS).map((c): CandidateRow => ({ ...c, state: "dropped", reason: "not_top" }));

  const api = deps.api;
  const looked = api ? await Promise.all(top.map((c) => enrich(c, api, brief))) : top;

  const spots = (kit.db.select().from(activities).where(eq(activities.status, "approved")).all() as any[]).filter(hasCoords) as Point[];
  const finalists = looked.map((c): CandidateRow => {
    let minutes: number | null = null;
    if (c.kind === "stay" && spots.length && hasCoords(c)) {
      minutes = Math.round(spots.reduce((s, a) => s + travelMinutes(c as Point, a), 0) / spots.length);
    }
    return { ...c, state: "finalist", minutes_to_activities: minutes };
  });
  return [...finalists, ...rest];
}
