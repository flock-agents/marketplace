// The trip's name (task 24): the trip_name setting the agent sets (or the person in Settings), else tripName's natural fallback
// from the stops, their countries (kept by the geocoder in `places`) and the trip's month. One rule for the Route header, the
// calendar push and the agent.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import type { Kit } from "@flock/app-kit";
import { places } from "./db/schema";
import { tripName } from "./format";
import { tripSpan } from "./route/nights";
import { readBrief } from "./search/brief";
import { tripRoute } from "./route/ops";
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

const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A list of places is not a name: two or more commas, or three or more stop names in it (each as whole words: "Goa" is not in "Goan"). */
export function looksLikeAList(name: string, stops: string[]): boolean {
  const named = stops.filter((s) => s.trim() && new RegExp(`(?<![\\p{L}\\p{N}])${esc(s.trim())}(?![\\p{L}\\p{N}])`, "iu").test(name));
  return (name.match(/,/g)?.length ?? 0) >= 2 || named.length >= 3;
}

/** platform.app.rename (Flock 7abcb6cc1): the app's own Flock display name. `{ ok, name } | { ok: false, code, message }`. */
export type AppRename = (name: string) => Promise<unknown>;
const renamers = new WeakMap<object, AppRename>();
const renaming = new WeakMap<object, Set<Promise<void>>>();
/** The app's rename call (index.ts gives platform.app.rename; none on an older SDK). */
export function setAppRename(kit: object, fn: AppRename | undefined): void { if (fn) renamers.set(kit, fn); else renamers.delete(kit); }
/** Resolves once every Flock rename started so far has answered (tests). */
export async function renamesSettled(kit: object): Promise<void> { const p = renaming.get(kit); while (p?.size) await Promise.all([...p]); }

/** The trip's new name reaches Flock's display name too, in the background: refused (`name_taken`), an older Flock
 *  (`unavailable`) or a throw keeps the app's own name, logged; a save never waits on it or fails for it. */
export function renameInFlock(kit: object, name: string): void {
  const fn = renamers.get(kit);
  if (!fn) return;
  const set = renaming.get(kit) ?? new Set<Promise<void>>();
  renaming.set(kit, set);
  const p: Promise<void> = (async () => {
    try {
      const r = (await fn(name)) as { ok?: boolean; code?: string; message?: string } | null;
      if (!r || r.ok !== true) console.warn(`[trip-name] Flock kept the app's old name (${r?.code ?? "no answer"}${r?.message ? `: ${r.message}` : ""}); the trip is "${name}"`);
    } catch (e) { console.warn(`[trip-name] renaming the app in Flock failed: ${e instanceof Error ? e.message : String(e)}`); }
  })().finally(() => set.delete(p));
  set.add(p);
}

/** Who last wrote the trip_name setting ("learned" for the agent's set_trip_name, "agent:…" for an agent's settings call). */
const writerOf = (kit: Pick<Kit, "sqlite">, key: string): string | null => {
  try { return (kit.sqlite.query("SELECT updated_by FROM _settings WHERE key = ?").get(key) as { updated_by?: string } | null)?.updated_by ?? null; }
  catch { return null; }
};

/** POST /api/trip-name {name}: the agent names the trip (the person's own name in Settings wins: a pinned setting is kept). */
/** The name the app or Butler made itself from the trip's place and month, kept at the time it was made (review TP-8): only
 *  that name follows the trip; one the family chose never does, whatever its form. */
const AUTO_NAME = "trip-name-auto";
function setAutoName(kit: Pick<Kit, "sqlite">, name: string | null): void {
  kit.sqlite.run("DELETE FROM asks WHERE key = ?", [AUTO_NAME]);
  if (name) { const now = new Date().toISOString(); kit.sqlite.run("INSERT INTO asks (id, key, asked_at, base, created_at, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, 'app')", [crypto.randomUUID(), AUTO_NAME, now, JSON.stringify({ name }), now, now]); }
}
function autoName(kit: Pick<Kit, "sqlite">): string | null {
  const r = kit.sqlite.query("SELECT base FROM asks WHERE key = ?").get(AUTO_NAME) as { base?: string } | null;
  try { return r?.base ? (JSON.parse(r.base).name ?? null) : null; } catch { return null; }
}

export function tripNameRoutes(hono: Hono<any>, kit: Kit, rowsNow: () => { type: string; place: string | null }[], onRename?: () => void) {
  // A new name (the agent's, or the person's in Settings) or destination reaches the family calendar: every item once, unchanged
  // ones skipped by the push's own comparison (review I2).
  if (onRename) kit.ctx.events.subscribe((e) => { if (e.table === "_settings" && (e.id === "trip_name" || e.id === "destination")) onRename(); });
  hono.post("/api/trip-name", async (c) => {
    let body: { name?: unknown; auto?: unknown } = {};
    try { body = (await c.req.json()) as { name?: unknown; auto?: unknown }; } catch { /* empty */ }
    const name = typeof body.name === "string" ? body.name.trim().replace(/\s+/g, " ") : "";
    if (!name || name.length > 40 || name.split(" ").length > 5) return c.json({ ok: false, say: "Give the trip a short name, 2 to 5 words (\"Eurotrip in summer\", \"Christmas in Varkala\")." }, 400);
    if (looksLikeAList(name, stopPlaces(rowsNow()))) return c.json({ ok: false, say: "Give the trip a short name, not a list of its places (\"Europe in June\", \"Eurotrip in summer\")." }, 400);
    // The person's own name (written in Settings, pinned or not) is never overwritten: only an empty name, or one the agent or the
    // app's learning wrote, is replaced (review I1).
    const now = (kit.settings.get<string>("trip_name") ?? "").trim();
    const by = writerOf(kit, "trip_name");
    if (now && now !== name && by && by !== "learned" && !by.startsWith("agent:")) return c.json({ ok: false, say: `The person named this trip "${now}" in Settings; keep that name.` }, 409);
    const wrote = kit.settings.learn("trip_name", name);
    const after = (kit.settings.get<string>("trip_name") ?? "").trim();
    if (!(wrote || after === name)) return c.json({ ok: false, say: `The person named this trip "${after}" in Settings; keep that name.` }, 409);
    // Auto-made only when Butler says it made the name itself and it is the trip's "<place> in <month>" now.
    const parts = nameParts(kit, readBrief(kit), tripRoute(kit));
    setAutoName(kit, body.auto === true && parts.place && parts.month && name.toLowerCase() === `${parts.place} in ${parts.month}`.toLowerCase() ? name : null);
    renameInFlock(kit, name);
    return c.json({ ok: true, name });
  });
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (d: string | null | undefined) => { const m = d && /^\d{4}-(\d{2})/.exec(d); return m ? MONTHS[Number(m[1]) - 1] : null; };

/** What a trip's own name is made from: its place (the brief's, else its one stop) and its month (the route's start, else the
 *  brief's start date). */
export function nameParts(kit: Pick<Kit, "db">, brief: { place?: string | null; start_date?: string | null } | null, rows: RouteRow[]): { place: string | null; month: string | null } {
  const stops = stopPlaces(rows);
  const start = rows.find((r) => r.type === "start");
  return { place: brief?.place?.trim() || (stops.length === 1 ? stops[0] : null), month: monthName(start?.depart_at ?? start?.arrive_at) ?? monthName(brief?.start_date) };
}

/**
 * A save moved the trip's place or month (live 35895: "Europe in December", then "in February actually"). A name made from
 * them, "<place> in <month>" for the old values, follows: "Europe in February". Any other name, and one the person set in
 * Settings, is never changed. Written the way set_trip_name writes it (the trip_name setting): the Route header, the calendar
 * push and the agent read it.
 */
export function renameForChange(kit: Pick<Kit, "settings" | "sqlite">, before: { place: string | null; month: string | null }, after: { place: string | null; month: string | null }): string | null {
  if (before.place === after.place && before.month === after.month) return null;
  const now = (kit.settings.get<string>("trip_name") ?? "").trim();
  if (!now || !before.month) return null;
  // Only a name made by the app or Butler itself, as it was then; one the family chose never follows (review TP-8).
  if (autoName(kit) !== now) return null;
  const by = writerOf(kit, "trip_name");
  if (by && by !== "learned" && !by.startsWith("agent:")) return null;
  const m = /^(.+) in ([A-Za-z]+)$/.exec(now);
  if (!m || m[2].toLowerCase() !== before.month.toLowerCase()) return null;
  const where = m[1].trim();
  const placeChanged = !!after.place && !!before.place && before.place.toLowerCase() !== after.place.toLowerCase();
  // The name's place must be the trip's old place when the place moved: a name that only shares the month is the family's.
  if (placeChanged && where.toLowerCase() !== before.place!.toLowerCase()) return null;
  if (!placeChanged && before.place && where.toLowerCase() !== before.place.toLowerCase()) return null;
  const next = `${placeChanged ? after.place : where} in ${after.month ?? before.month}`;
  if (next === now) return null;
  kit.settings.learn("trip_name", next);
  setAutoName(kit, next);
  renameInFlock(kit, next);
  return next;
}
