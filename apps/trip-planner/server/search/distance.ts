// Distances the app measures itself, so nobody states one the data did not give: from an option's own coordinates (the
// search data's) to the trip's anchor, in a straight line. Only when both points are known.
// The anchor, first that has a point: what the family wants to be near (brief `near`, "Varkala Beach"), else the nearest
// approved thing to do, else the centre of the trip's place. Points come from this app's geocode cache (`places`): the
// brief's save asks the geocoder for them (pinTrip), the reads here never wait on it.
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { places } from "../db/schema";
import { activities } from "./schema";
import { approvedSpots } from "./deep";
import { kmBetween, hasCoords, type Point, type Distance } from "./travel";

export type Anchor = Point & { label: string };
type BriefLike = { place?: string | null; near?: string | null } | null | undefined;
type Geocode = (q: string) => Promise<{ lat: number; lng: number } | null>;

/** A geocoded point further than this from the trip's centre is taken as a wrong match and not used. */
export const MAX_FROM_CENTRE_KM = 50;

/** What the geocoder is asked for the family's `near`: the place added unless it already names it ("Varkala Beach" stays). */
export function nearQuery(b: BriefLike): string | null {
  const near = b?.near?.trim(), place = b?.place?.trim();
  if (!near) return null;
  if (!place) return near;
  const town = place.split(",")[0].trim().toLowerCase();
  return near.toLowerCase().includes(town) ? near : `${near}, ${place}`;
}

/** The cached point for a query (the geocoder's key: trimmed, lower case), or null. Never asks the geocoder. */
export function cachedPoint(kit: Pick<Kit, "db">, query: string | null | undefined): Point | null {
  const key = (query ?? "").trim().toLowerCase();
  if (!key) return null;
  const row = kit.db.select().from(places).where(eq(places.query, key)).get() as { found: boolean | number; lat: number | null; lng: number | null } | undefined;
  return row && row.found && typeof row.lat === "number" && typeof row.lng === "number" ? { lat: row.lat, lng: row.lng } : null;
}

const nearCentre = (p: Point, centre: Point | null) => !centre || kmBetween(p, centre) <= MAX_FROM_CENTRE_KM;

/** The trip's anchors, in the order above: one `near` point, else every approved thing to do with a point, else the centre. */
export function anchorsOf(kit: Pick<Kit, "db">, b: BriefLike): Anchor[] {
  const centre = cachedPoint(kit, b?.place);
  const near = cachedPoint(kit, nearQuery(b));
  if (near && b?.near && nearCentre(near, centre)) return [{ ...near, label: b.near.trim() }];
  const spots = approvedSpots(kit).filter((s) => nearCentre(s, centre));
  if (spots.length) return spots.map((s) => ({ lat: s.lat, lng: s.lng, label: s.name }));
  return centre && b?.place ? [{ ...centre, label: `the centre of ${b.place.split(",")[0].trim()}` }] : [];
}

/** The straight-line km (to 0.1) from an option to its nearest anchor; null without the option's coordinates or an anchor. */
export function distanceOf(c: { lat?: number | null; lng?: number | null }, anchors: Anchor[]): Distance | null {
  if (!hasCoords(c) || !anchors.length) return null;
  let best: Distance | null = null;
  for (const a of anchors) {
    const km = Math.round(kmBetween(c, a) * 10) / 10;
    if (!best || km < best.distance_km) best = { distance_km: km, from: a.label };
  }
  return best;
}

export { distanceText } from "./travel";

/**
 * Asks the geocoder for the trip's points, so the distances above have them: the place, the family's `near`, and every
 * must-do or thing to do still without a pin (asked as "<name>, <place>"; a point too far from the centre is not kept).
 * Never throws; a lookup that fails is tried again on the next save.
 */
export async function pinTrip(kit: Pick<Kit, "db" | "emitChange">, geocode: Geocode | undefined, b: BriefLike): Promise<void> {
  if (!geocode || !b?.place) return;
  const ask = async (q: string | null) => { if (!q) return null; try { return await geocode(q); } catch { return null; } };
  const centre = await ask(b.place);
  await ask(nearQuery(b));
  const unpinned = kit.db.select().from(activities).where(and(isNull(activities.lat), sql`${activities.status} != 'rejected'`)).all() as { id: string; name: string; place: string | null }[];
  for (const a of unpinned) {
    const p = await ask(a.place ?? `${a.name}, ${b.place}`);
    if (!p || !nearCentre(p, centre)) continue;
    const now = kit.db.select().from(activities).where(eq(activities.id, a.id)).get() as { lat: number | null } | undefined;
    if (!now || now.lat != null) continue;
    kit.db.update(activities).set({ lat: p.lat, lng: p.lng, updated_at: new Date().toISOString(), updated_by: "app" }).where(eq(activities.id, a.id)).run();
    kit.emitChange("activities", a.id, "update", "app");
  }
}
