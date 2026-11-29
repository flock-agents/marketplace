// Free coordinates from OpenStreetMap's Nominatim: at most one request a second, every answer (hit or miss) cached in `places`.
import { and, eq, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { places, stops } from "./db/schema";

const URL_BASE = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&addressdetails=1&q=";
const USER_AGENT = "FlockTripPlanner/0.1"; // generic: never the person's name, email or trip details
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type Geocoder = {
  lookup(query: string): Promise<{ lat: number; lng: number } | null>;
  /** The place's country (ISO alpha-2, "HU"), "" when it has none, null when not found; asked once even for a place found earlier. */
  country?(query: string): Promise<string | null>;
};

export function createGeocoder(opts: { fetch?: typeof fetch; minGapMs?: number; db: Kit["db"] }): Geocoder {
  const doFetch = opts.fetch ?? fetch;
  const gap = opts.minGapMs ?? 1000;
  const db = opts.db;
  let chain: Promise<unknown> = Promise.resolve();
  let lastAt = 0;
  const inflight = new Map<string, Promise<{ lat: number; lng: number } | null>>();

  /** The cached answer: a point, null for a recent miss, undefined when it must be asked. */
  const fromCache = (key: string) => {
    const cached = db.select().from(places).where(eq(places.query, key)).get();
    if (!cached) return { answer: undefined, row: undefined };
    if (cached.found && cached.lat != null && cached.lng != null) return { answer: { lat: cached.lat, lng: cached.lng }, row: cached };
    if (cached.checked_at && Date.now() - Date.parse(cached.checked_at) < MISS_TTL_MS) return { answer: null, row: cached };
    return { answer: undefined, row: cached };
  };

  /** One lookup, run in turn: re-checks the cache after waiting (an earlier one may have just answered), then asks at least `gap` ms after the previous request. */
  const ask = async (key: string, again = false) => {
    const hit = fromCache(key);
    // `again`: a place found before countries were kept is asked once more for its country (task 24).
    if (hit.answer !== undefined && !(again && hit.row && (hit.row as { country?: string | null }).country == null)) return hit.answer;
    const wait = lastAt + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastAt = Date.now();
    const res = await doFetch(URL_BASE + encodeURIComponent(key), { headers: { "User-Agent": USER_AGENT, Accept: "application/json" } }); // a network error throws: nothing is cached
    if (!res.ok) throw new Error(`geocoder answered ${res.status}`);
    const body = (await res.json()) as { lat?: string; lon?: string; address?: { country_code?: string } }[];
    const first = Array.isArray(body) ? body[0] : undefined;
    const lat = first ? Number(first.lat) : NaN;
    const lng = first ? Number(first.lon) : NaN;
    const found = Number.isFinite(lat) && Number.isFinite(lng);
    const cc = first?.address?.country_code;
    const row = { query: key, lat: found ? lat : null, lng: found ? lng : null, found, country: found ? (typeof cc === "string" ? cc.toUpperCase() : "") : null, checked_at: new Date().toISOString(), updated_by: "app" };
    const old = fromCache(key).row;
    if (old) db.update(places).set(row).where(eq(places.id, old.id)).run();
    else db.insert(places).values(row).run();
    return found ? { lat, lng } : null;
  };

  const lookup = (query: string, again = false) => {
    const key = query.trim().toLowerCase();
    if (!key) return Promise.resolve(null);
    const running = inflight.get(key);
    if (running) return running;
    const run = chain.then(() => ask(key, again));
    chain = run.catch(() => undefined);
    const p = run.finally(() => inflight.delete(key));
    inflight.set(key, p);
    return p;
  };
  return {
    lookup: (q) => lookup(q),
    async country(query) {
      const key = query.trim().toLowerCase();
      if (!key) return null;
      const read = () => db.select().from(places).where(eq(places.query, key)).get() as { found?: boolean; country?: string | null } | undefined;
      let row = read();
      if (!row || (row.found && row.country == null)) { await lookup(query, true); row = read(); }
      return row?.found ? row.country ?? "" : null;
    },
  };
}

/** What to ask the geocoder for a place: a flight's bare 3-letter code ("BLR") is asked as that airport ("BLR airport"). */
export const queryFor = (kind: string, place: string) => (kind === "flight" && /^[A-Za-z]{3}$/.test(place.trim()) ? `${place.trim()} airport` : place);

/** Pins every stop still at `coord = "none"`, and fills the destination end of a pinned leg whose `to_place` has no point
 *  yet (its start pin, perhaps dragged by the person, is kept as it is). A place (either end of a leg) that is not found
 *  falls back to the trip's town, and the stop is then approximate. Returns how many stops changed. */
export async function resolvePins(kit: Kit, geo: Geocoder, destination: string): Promise<number> {
  const todo = kit.db.select().from(stops).where(or(eq(stops.coord, "none"), and(ne(stops.coord, "none"), isNotNull(stops.to_place), isNull(stops.to_lat)))).all();
  let updated = 0;
  for (const s of todo) {
    try {
      const town = async () => (destination.trim() ? geo.lookup(destination) : null);
      if (s.coord !== "none") {
        // Only the destination end is missing: never look the start up again.
        let to = await geo.lookup(queryFor(s.kind, s.to_place!));
        let coord = s.coord;
        if (!to) { to = await town(); coord = "approximate"; }
        if (!to) continue;
        const now = kit.db.select().from(stops).where(eq(stops.id, s.id)).get();
        if (!now || now.coord === "none" || now.to_place !== s.to_place || now.to_lat != null) continue;
        kit.db.update(stops).set({ to_lat: to.lat, to_lng: to.lng, coord, updated_by: "app", updated_at: new Date().toISOString() }).where(eq(stops.id, s.id)).run();
        kit.emitChange("stops", s.id, "update", "app");
        updated++;
        continue;
      }
      let point = s.place ? await geo.lookup(queryFor(s.kind, s.place)) : null;
      let coord: "exact" | "approximate" = "exact";
      if (!point) { point = await town(); coord = "approximate"; }
      if (!point) continue;
      let to = s.to_place ? await geo.lookup(queryFor(s.kind, s.to_place)) : null;
      if (s.to_place && !to) { to = await town(); if (to) coord = "approximate"; }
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
