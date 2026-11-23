// Free coordinates from OpenStreetMap's Nominatim: at most one request a second, every answer (hit or miss) cached in `places`.
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { places, stops } from "./db/schema";

const URL_BASE = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=";
const USER_AGENT = "FlockTripPlanner/0.1"; // generic: never the person's name, email or trip details
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type Geocoder = { lookup(query: string): Promise<{ lat: number; lng: number } | null> };

export function createGeocoder(opts: { fetch?: typeof fetch; minGapMs?: number; db: Kit["db"] }): Geocoder {
  const doFetch = opts.fetch ?? fetch;
  const gap = opts.minGapMs ?? 1000;
  const db = opts.db;
  let chain: Promise<unknown> = Promise.resolve();
  let lastAt = 0;

  /** One network request, started at least `gap` ms after the previous one, however many callers are waiting. */
  const request = (url: string) => {
    const run = chain.then(async () => {
      const wait = lastAt + gap - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      lastAt = Date.now();
      return doFetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } });
    });
    chain = run.catch(() => undefined);
    return run;
  };

  return {
    async lookup(query) {
      const key = query.trim().toLowerCase();
      if (!key) return null;
      const cached = db.select().from(places).where(eq(places.query, key)).get();
      if (cached) {
        if (cached.found && cached.lat != null && cached.lng != null) return { lat: cached.lat, lng: cached.lng };
        if (cached.checked_at && Date.now() - Date.parse(cached.checked_at) < MISS_TTL_MS) return null;
      }
      const res = await request(URL_BASE + encodeURIComponent(key)); // a network error throws: nothing is cached
      if (!res.ok) throw new Error(`geocoder answered ${res.status}`);
      const body = (await res.json()) as { lat?: string; lon?: string }[];
      const first = Array.isArray(body) ? body[0] : undefined;
      const lat = first ? Number(first.lat) : NaN;
      const lng = first ? Number(first.lon) : NaN;
      const found = Number.isFinite(lat) && Number.isFinite(lng);
      const row = { query: key, lat: found ? lat : null, lng: found ? lng : null, found, checked_at: new Date().toISOString(), updated_by: "app" };
      if (cached) db.update(places).set(row).where(eq(places.id, cached.id)).run();
      else db.insert(places).values(row).run();
      return found ? { lat, lng } : null;
    },
  };
}

/** Pins every stop still at `coord = "none"`. A place that is not found falls back to the trip's town, approximate. Returns how many stops changed. */
export async function resolvePins(kit: Kit, geo: Geocoder, destination: string): Promise<number> {
  const todo = kit.db.select().from(stops).where(eq(stops.coord, "none")).all();
  let updated = 0;
  for (const s of todo) {
    try {
      let point = s.place ? await geo.lookup(s.place) : null;
      let coord: "exact" | "approximate" = "exact";
      if (!point && destination.trim()) { point = await geo.lookup(destination); coord = "approximate"; }
      if (!point) continue;
      const to = s.to_place ? await geo.lookup(s.to_place) : null;
      // The person may have pinned this stop while we were asking: only a stop still unpinned is written.
      const now = kit.db.select().from(stops).where(eq(stops.id, s.id)).get();
      if (!now || now.coord !== "none") continue;
      kit.db.update(stops).set({
        lat: point.lat, lng: point.lng, coord,
        ...(to ? { to_lat: to.lat, to_lng: to.lng } : {}),
        updated_by: "app", updated_at: new Date().toISOString(),
      }).where(eq(stops.id, s.id)).run();
      kit.emitChange("stops", s.id, "update", "app");
      updated++;
    } catch { /* network down or the geocoder refused: the stop stays "none" and is tried again next time */ }
  }
  return updated;
}
