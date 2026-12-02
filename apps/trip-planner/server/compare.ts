// The Compare stays page (owner 2026-11-30: "a full page with the photos of the room, reviews, link to view that hotel, which
// site, etc for proper comparison"): every stay option of each stop side by side, with its photos, rating, reviews, the site it
// is on and its link. Options found by a find carry one photo and no reviews; "Get photos & reviews" wakes the agent's
// stay-details job, which reads each listing page and sends what it says back with add_stay_details.
import type { Hono } from "hono";
import type { Kit } from "@flock/app-kit";
import { and, eq, isNotNull, ne, sql } from "drizzle-orm";
import { candidates } from "./search/schema";
import { route_rows } from "./db/schema";
import { routeView } from "./route/ops";
import { currentDates, stopDates, tripSpan } from "./route/nights";
import { cleanPhotos, cleanReviews, loadsAsGiven, normaliseRating, unionPhotos } from "./search/intake";
import { sellerSite } from "./search/sdk-adapter";
import { MUST_HAVE_WORDS, NOT_LISTED } from "./search/filters";
import { MISS } from "./route/find";
import { dropAsk, pendingAsks, recordAsk } from "./asks";
import { who } from "./route/routes";

export const STAY_DETAILS_INTENT = "stay-details";
export const detailsKey = (rowId: string) => `details:${rowId}`;

/** How each booking site is named on the page. */
const SITE_LABELS: Record<string, string> = {
  booking: "Booking.com", airbnb: "Airbnb", agoda: "Agoda", makemytrip: "MakeMyTrip", goibibo: "Goibibo", expedia: "Expedia",
  hotels: "Hotels.com", tripadvisor: "Tripadvisor", cleartrip: "Cleartrip", yatra: "Yatra", easemytrip: "EaseMyTrip", vrbo: "Vrbo",
  smartbuy: "HDFC SmartBuy", google: "Google Hotels", direct: "Hotel's own site",
};
export function siteLabel(site: string | null | undefined, url?: string | null): string {
  const s = (site ?? "").trim().toLowerCase();
  if (SITE_LABELS[s]) return SITE_LABELS[s];
  if (url) { try { const h = new URL(url).hostname.replace(/^www\./, ""); return h; } catch { /* not a link */ } }
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Seller";
}

const parse = <T>(s: unknown, fallback: T): T => { try { return s == null ? fallback : JSON.parse(String(s)); } catch { return fallback; } };
const str = (x: unknown): string | null => (typeof x === "string" && x.trim() ? x.trim() : null);
const num = (x: unknown): number | null => (typeof x === "number" && Number.isFinite(x) ? x : null);

export interface CompareOption {
  id: string; name: string; chosen: boolean; /** On the stop's shortlist (the row's heart). */ saved: boolean;
  site: string; site_label: string; url: string | null;
  price_total: number | null; price_per_night: number | null; currency: string | null;
  cancellation: string | null;
  rating: number | null; rating_site: string | null; reviews: number | null; rating_tier: string | null;
  photos: string[]; recent_reviews: { text: string; date?: string }[];
  room: string | null; highlights: string[];
  lat: number | null; lng: number | null; location: string | null; loc_approx: boolean;
  misses: string[]; not_listed: string[]; why: string | null;
  other_sites: { site: string; site_label: string; price_total: number | null; url: string | null }[];
}
export interface CompareStop { row_id: string; place: string | null; check_in: string | null; check_out: string | null; nights: number | null; status: string; options: CompareOption[] }

/** True when one of the listing's highlights names the must-have ("Outdoor swimming pool" offers "Pool"). */
const offersIt = (highlights: string[], word: string): boolean => {
  const w = word.trim().toLowerCase();
  return !!w && highlights.some((h) => h.toLowerCase().split(/[^a-z0-9]+/).join(" ").includes(w));
};

/** Each stop's stay options for its dates now (not stale), in the app's ranked order. */
export function compareView(kit: Kit): CompareStop[] {
  const rows = routeView(kit);
  const { from, to } = tripSpan(rows);
  const spans = from && to ? stopDates(rows, from, to) : {};
  const all = kit.db.select().from(candidates)
    .where(and(isNotNull(candidates.row_id), ne(candidates.state, "dropped"), eq(candidates.kind, "stay")))
    .orderBy(sql`rank IS NULL`, sql`rank`, sql`rowid`).all() as any[];
  return rows.filter((r) => r.type === "stop").map((r): CompareStop => {
    const dates = currentDates(rows, r);
    const span = spans[r.id];
    const options = all.filter((c) => c.row_id === r.id && !c.stale && c.for_dates === dates).map((c): CompareOption => {
      const offers = parse<any[]>(c.offers, []).filter((o) => o && typeof o === "object");
      const best = [...offers].sort((a, b) => (num(a.price_total) ?? Infinity) - (num(b.price_total) ?? Infinity))[0] ?? {};
      const labels = parse<unknown[]>(c.labels, []).map(String);
      const highlights = parse<unknown[]>(c.highlights, []).map(String).filter(Boolean).slice(0, 10);
      // Once the listing page has been read, its own facts stand: the search step's line about the stay (a guess from its
      // name and tier) is not shown beside them.
      const read = highlights.length > 0 || !!str(c.room);
      return {
        id: c.id, name: c.name ?? "Stay", chosen: r.chosen_id === c.id, saved: c.state === "shortlisted",
        site: str(best.site) ?? "", site_label: siteLabel(best.site, best.url), url: str(best.url),
        price_total: num(best.price_total), price_per_night: num(best.price_per_night) ?? (num(best.price_total) != null && span?.nights ? Math.round(best.price_total / span.nights) : null),
        currency: str(best.currency),
        cancellation: str(best.cancellation) ?? str(c.cancellation),
        rating: num(c.rating), rating_site: str(c.rating_site), reviews: num(c.reviews), rating_tier: str(c.rating_tier),
        photos: cleanPhotos(parse(c.photos, [])).filter(loadsAsGiven), recent_reviews: cleanReviews(parse(c.recent_reviews, [])),
        room: str(c.room), highlights,
        lat: num(c.lat), lng: num(c.lng), location: str(c.location), loc_approx: !!c.loc_approx,
        misses: labels.filter((l) => l.startsWith(MISS)).map((l) => l.slice(MISS.length)),
        not_listed: labels.filter((l) => l.startsWith(NOT_LISTED)).map((l) => MUST_HAVE_WORDS[l.slice(NOT_LISTED.length)] ?? l.slice(NOT_LISTED.length).replace(/_/g, " "))
          .filter((word) => !offersIt(highlights, word)),
        why: read ? null : str(c.why),
        other_sites: offers.filter((o) => o !== best).map((o) => ({ site: str(o.site) ?? "", site_label: siteLabel(o.site, o.url), price_total: num(o.price_total), url: str(o.url) })),
      };
    });
    return { row_id: r.id, place: r.place, check_in: span?.from ?? null, check_out: span?.to ?? null, nights: span?.nights ?? r.nights ?? null, status: r.status, options };
  }).filter((s) => s.options.length || s.status === "options");
}

/** An option the listing page has not been read for yet: fewer than 3 photos, or no reviews. */
const wantsDetails = (o: CompareOption) => o.photos.length < 3 || (!o.recent_reviews.length && o.rating == null);
/** An option with no point on the map yet. */
const wantsLocation = (o: CompareOption) => o.lat == null || o.lng == null;

/** A point the page can pin: real numbers, on the globe, never the 0,0 a blank map field reads as. */
export function cleanPoint(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const a = typeof lat === "string" ? Number(lat) : lat, b = typeof lng === "string" ? Number(lng) : lng;
  if (typeof a !== "number" || typeof b !== "number" || !Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
  return { lat: Math.round(a * 1e6) / 1e6, lng: Math.round(b * 1e6) / 1e6 };
}

/** What the agent's stay-details job sends: merged into the row's own options (photos and reviews unioned, the rating kept
 *  from the read with the most reviews). Items for options not on this row are skipped. A photo address that will not load
 *  as written (loadsAsGiven) is left out and counted, so the agent is told. */
export async function addStayDetails(kit: Kit, rowId: string, items: unknown[], by: string,
  geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>): Promise<{ updated: number; skipped: number; located: number; photos_left_out: number }> {
  let updated = 0, skipped = 0, located = 0, photos_left_out = 0;
  for (const raw of items) {
    const x = raw && typeof raw === "object" ? raw as Record<string, any> : null;
    const c = x && typeof x.id === "string" ? kit.db.select().from(candidates).where(and(eq(candidates.id, x.id), eq(candidates.row_id, rowId))).get() as any : null;
    if (!x || !c) { skipped++; continue; }
    const site = str(x.site) ?? parse<any[]>(c.offers, [])[0]?.site ?? "";
    const set: Record<string, unknown> = {};
    const ten = normaliseRating(x.rating, x.rating_scale, site);
    const n = num(x.reviews);
    const reviews = n != null && n >= 0 ? Math.round(n) : null;
    if (ten !== undefined && ten > 0 && (c.rating == null || (reviews ?? 0) >= (c.reviews ?? 0))) Object.assign(set, { rating: ten, rating_site: sellerSite(site), reviews });
    else if (reviews != null && c.reviews == null) set.reviews = reviews;
    const sent = cleanPhotos(x.photos);
    const loadable = sent.filter(loadsAsGiven);
    photos_left_out += sent.length - loadable.length;
    set.photos = JSON.stringify(unionPhotos(parse(c.photos, []), loadable));
    const had = cleanReviews(parse(c.recent_reviews, []));
    for (const v of cleanReviews(x.recent_reviews)) if (!had.some((r) => r.text === v.text)) had.push(v);
    set.recent_reviews = JSON.stringify(had.slice(0, 8));
    if (str(x.cancellation)) set.cancellation = str(x.cancellation);
    if (str(x.room)) set.room = str(x.room)!.slice(0, 200);
    if (Array.isArray(x.highlights)) {
      const h = x.highlights.map((v: unknown) => (typeof v === "string" ? v.trim().slice(0, 60) : "")).filter(Boolean);
      if (h.length) set.highlights = JSON.stringify([...new Set(h)].slice(0, 10));
    }
    // Where it is: the page's own coordinates; else the area or address it names, found by the app's geocoder (approximate).
    const place = str(x.location) ?? str(x.address);
    if (place) set.location = place.slice(0, 200);
    const pt = cleanPoint(x.lat, x.lng);
    if (pt) { Object.assign(set, pt, { loc_approx: false }); located++; }
    else if (place && geocode && (c.lat == null || c.loc_approx)) {
      const g = await geocode(place).catch(() => null);
      const gp = g ? cleanPoint(g.lat, g.lng) : null;
      if (gp) { Object.assign(set, gp, { loc_approx: true }); located++; }
    }
    kit.db.update(candidates).set({ ...set, updated_at: new Date().toISOString(), updated_by: by } as any).where(eq(candidates.id, c.id)).run();
    kit.emitChange("candidates", c.id, "update", by);
    updated++;
  }
  return { updated, skipped, located, photos_left_out };
}

export interface CompareDeps {
  intent?: (name: string, payload: Record<string, unknown>) => Promise<unknown>; now?: () => Date;
  /** The app's geocoder: an area or address the listing names, when the page gives no coordinates. */
  geocode?: (q: string) => Promise<{ lat: number; lng: number } | null>;
}

export function compareRoutes(hono: Hono<any>, kit: Kit, deps: CompareDeps = {}) {
  const now = () => (deps.now ?? (() => new Date()))();
  const readJson = async (c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, any> | null> => {
    try { const b = await c.req.json(); return b && typeof b === "object" ? b as Record<string, any> : null; } catch { return null; }
  };

  hono.get("/api/compare", (c) => {
    const stops = compareView(kit);
    const asks = pendingAsks(kit, now(), () => 1, ["details:"]);
    return c.json({ currency: (kit.settings.get<string>("currency") || "INR").trim().toUpperCase(), asks, stops });
  });

  // The page's "Get photos & reviews" (or, with want: "location", "Find them on the map"): one stay-details job for the row's
  // options still missing them (all of them with all: true).
  hono.post("/api/compare/:row/details", async (c) => {
    const body = (await readJson(c)) ?? {};
    const stop = compareView(kit).find((s) => s.row_id === c.req.param("row"));
    if (!stop) return c.json({ ok: false, say: "There is no such stay on the route." }, 404);
    // One stay's own "Fetch reviews": that listing alone, read before or not.
    const one = typeof body.id === "string" ? stop.options.find((o) => o.id === body.id && o.url) : undefined;
    if (typeof body.id === "string" && !one) return c.json({ ok: false, say: "There is no such stay to read." }, 404);
    // One read at a time for a row: a second ask while the first is out would wake a second agent job on the same listings.
    if (detailsKey(stop.row_id) in pendingAsks(kit, now(), () => 1, ["details:"])) {
      return c.json({ ok: false, say: "These listings are already being read; the photos and reviews will show here." }, 409);
    }
    const location = body.want === "location";
    const want = one ? [one] : stop.options.filter((o) => o.url && (body.all === true || (location ? wantsLocation(o) : wantsDetails(o))));
    if (!want.length) return c.json({ ok: false, say: location ? "Every option is already on the map." : "Every option already has its photos and reviews." }, 409);
    if (!deps.intent) return c.json({ ok: false, say: "The agent can't be reached from here." }, 503);
    const payload = {
      row_id: stop.row_id, place: stop.place, check_in: stop.check_in, check_out: stop.check_out,
      // What this job is for: the listings' locations only, or their photos and reviews (and location) in full.
      want: location ? ["location"] : ["photos", "reviews", "location"],
      items: want.map((o) => ({ id: o.id, name: o.name, site: o.site, url: o.url, has_photos: o.photos.length, has_reviews: o.recent_reviews.length, has_location: !wantsLocation(o) })),
    };
    try {
      const r = (await deps.intent(STAY_DETAILS_INTENT, payload)) as { ok?: unknown } | null;
      if (r && r.ok === false) return c.json({ ok: false, say: "The agent didn't answer; try again." }, 502);
    } catch { return c.json({ ok: false, say: "The agent didn't answer; try again." }, 502); }
    recordAsk(kit, detailsKey(stop.row_id), 1, now(), who((n) => c.req.header(n)).by);
    return c.json({ ok: true, asked: want.length });
  });

  // The row's heart: a stay kept on the stop's shortlist (candidates.state "shortlisted"), shown under the stop on the Route
  // page; taken off, it is an option like the others again.
  hono.post("/api/compare/:row/save", async (c) => {
    const body = (await readJson(c)) ?? {};
    const rowId = c.req.param("row");
    const o = compareView(kit).find((s) => s.row_id === rowId)?.options.find((x) => x.id === body.id);
    if (!o) return c.json({ ok: false, say: "There is no such stay on the route." }, 404);
    const saved = body.saved !== false;
    if (o.saved !== saved) {
      kit.db.update(candidates).set({ state: saved ? "shortlisted" : "shown", updated_at: now().toISOString(), updated_by: who((n) => c.req.header(n)).by } as any).where(eq(candidates.id, o.id)).run();
      kit.emitChange("candidates", o.id, "update", who((n) => c.req.header(n)).by);
    }
    return c.json({ ok: true, saved });
  });

  // add_stay_details: the job's answer for one row.
  hono.post("/api/compare/:row/details-in", async (c) => {
    const body = await readJson(c);
    const rowId = c.req.param("row");
    if (!body || !Array.isArray(body.items)) return c.json({ ok: false, say: "Send {row_id, items: [{id, site, rating?, rating_scale?, reviews?, recent_reviews?, photos?, room?, highlights?, cancellation?, lat?, lng?, location?}], done} as JSON." }, 400);
    if (!kit.db.select({ id: route_rows.id }).from(route_rows).where(eq(route_rows.id, rowId)).get()) return c.json({ ok: false, say: "There is no such row on the route." }, 404);
    const res = await addStayDetails(kit, rowId, body.items, who((n) => c.req.header(n)).by, deps.geocode);
    if (body.done === true) dropAsk(kit, detailsKey(rowId));
    const say = res.photos_left_out
      ? `${res.photos_left_out} photo ${res.photos_left_out === 1 ? "link was" : "links were"} left out: a Booking.com photo loads only with its address exactly as the page gives it (the whole src, with what follows "?"). Never change the size in a photo's address.`
      : undefined;
    return c.json({ ok: true, ...res, ...(say ? { say } : {}) });
  });
}
