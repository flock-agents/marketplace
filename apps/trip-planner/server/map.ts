// Where the route's places are, for the Map tab: only what the geocoder found (the `places` cache), never a guess.
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { eq } from "drizzle-orm";
import { places, route_rows } from "./db/schema";
import type { Geocoder } from "./geo";
import { activities } from "./search/schema";

export type Point = { lat: number; lng: number };

/** Words that stand for the family's own place, not a place on a map ("Home" until the start is named). */
const NOT_A_PLACE = /^\s*(home|house)\s*$/i;

/** The places on the route a map can show: the start, each stop and the end, once each, in route order. */
export function routePlaces(kit: Kit): string[] {
  const rows = kit.db.select().from(route_rows).all().sort((a, b) => a.seq - b.seq);
  const out: string[] = [];
  for (const r of rows) {
    const p = r.type !== "leg" ? r.place?.trim() : "";
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

/** A place's point from the cache, or null when it was not found (or not asked yet). */
const cached = (kit: Kit, place: string): Point | null => {
  const row = kit.db.select().from(places).where(eq(places.query, place.trim().toLowerCase())).get();
  return row?.found && row.lat != null && row.lng != null ? { lat: row.lat, lng: row.lng } : null;
};

/** The city places a map can show as small points: activities on the list with a point, each with the stop it belongs to. */
export function mapSpots(kit: Kit): { name: string; lat: number; lng: number; stopId: string }[] {
  return (kit.db.select().from(activities).all() as any[])
    .filter((a) => a.status !== "rejected" && a.stop_id && typeof a.lat === "number" && typeof a.lng === "number")
    .map((a) => ({ name: String(a.name), lat: a.lat as number, lng: a.lng as number, stopId: String(a.stop_id) }));
}

/** GET /api/map: each route place's point or null (and the city places, `spots`). A place not in the cache is looked up in the background; when it is
 *  found the page hears a change on `places` and reads again. A place the geocoder could not find stays null (the page lists
 *  it under the map), and the geocoder's own miss cache keeps it from being asked again for a week. */
export function mapRoutes(hono: Hono<any>, kit: Kit, geo: Geocoder | null) {
  hono.get("/api/map", (c) => {
    const coords: Record<string, Point | null> = {};
    for (const place of routePlaces(kit)) {
      const point = NOT_A_PLACE.test(place) ? null : cached(kit, place);
      coords[place] = point;
      if (point || !geo || NOT_A_PLACE.test(place)) continue;
      void geo.lookup(place).then((found) => {
        if (!found) return;
        const row = kit.db.select({ id: places.id }).from(places).where(eq(places.query, place.trim().toLowerCase())).get();
        if (row) kit.emitChange("places", row.id, "update", "app");
      }).catch(() => { /* network down: asked again on the next read */ });
    }
    return c.json({ coords, spots: mapSpots(kit) });
  });
}
