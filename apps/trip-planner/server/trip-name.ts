// The trip's name (task 24): the trip_name setting the agent sets (or the person in Settings), else tripName's natural fallback
// from the stops, their countries (kept by the geocoder in `places`) and the trip's month. One rule for the Route header, the
// calendar push and the agent.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { places } from "./db/schema";
import { tripName } from "./format";
import { tripSpan } from "./route/nights";
import type { RouteRow } from "./route/types";

const stopPlaces = (rows: { type: string; place: string | null }[]) => rows.filter((r) => r.type === "stop" && r.place?.trim()).map((r) => r.place!.trim());
/** The country the geocoder keeps for a place ("" or null when it has none yet). */
const countryOf = (kit: Pick<Kit, "db">, place: string) => (kit.db.select({ c: places.country }).from(places).where(eq(places.query, place.trim().toLowerCase())).get() as { c?: string | null } | undefined)?.c ?? null;

/** The trip's name now, from what is stored (no lookups). */
export function tripTitleOf(kit: Pick<Kit, "db" | "settings">, rows: { type: string; place: string | null; seq?: number }[]): string {
  const sorted = [...rows].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  let start: string | null = null;
  try { start = tripSpan(sorted as RouteRow[]).from ?? null; } catch { start = null; }
  return tripName({
    name: kit.settings.get<string>("trip_name"), destination: kit.settings.get<string>("destination"),
    stops: stopPlaces(sorted).map((place) => ({ place, country: countryOf(kit, place) })), start,
  });
}

/** Asks the geocoder for each stop's country it does not keep yet (bounded wait), so the fallback can name the country or continent. */
export async function countriesSoon(rows: { type: string; place: string | null }[], country: ((q: string) => Promise<string | null>) | undefined, ms = 2500): Promise<void> {
  if (!country) return;
  const all = Promise.all(stopPlaces(rows).map((p) => country(p).catch(() => null)));
  await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
}

/** For tests and seeding: the countries of places, as the geocoder would keep them. */
export function setCountries(kit: Pick<Kit, "db">, byPlace: Record<string, string>) {
  for (const [place, cc] of Object.entries(byPlace)) {
    const query = place.trim().toLowerCase();
    const have = kit.db.select().from(places).where(eq(places.query, query)).get();
    if (have) kit.db.update(places).set({ country: cc, found: true } as any).where(eq(places.query, query)).run();
    else kit.db.insert(places).values({ query, lat: 0, lng: 0, found: true, country: cc, checked_at: new Date().toISOString(), updated_by: "app" } as any).run();
  }
}

/** A list of places is not a name: two or more commas, or three or more stop names in it. */
export function looksLikeAList(name: string, stops: string[]): boolean {
  const n = name.toLowerCase();
  return (name.match(/,/g)?.length ?? 0) >= 2 || stops.filter((s) => n.includes(s.toLowerCase())).length >= 3;
}

/** POST /api/trip-name {name}: the agent names the trip (the person's own name in Settings wins: a pinned setting is kept). */
export function tripNameRoutes(hono: Hono<any>, kit: Kit, rowsNow: () => { type: string; place: string | null }[]) {
  hono.post("/api/trip-name", async (c) => {
    let body: { name?: unknown } = {};
    try { body = (await c.req.json()) as { name?: unknown }; } catch { /* empty */ }
    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > 40 || name.split(" ").length > 6) return c.json({ ok: false, say: "Give the trip a short name, 2 to 5 words (\"Eurotrip in summer\", \"Christmas in Varkala\")." }, 400);
    if (looksLikeAList(name, stopPlaces(rowsNow()))) return c.json({ ok: false, say: "Give the trip a short name, not a list of its places (\"Europe in June\", \"Eurotrip in summer\")." }, 400);
    const wrote = kit.settings.learn("trip_name", name);
    const now = kit.settings.get<string>("trip_name") ?? "";
    return wrote || now === name ? c.json({ ok: true, name }) : c.json({ ok: false, say: `The person named this trip "${now}" in Settings; keep that name.` }, 409);
  });
}
