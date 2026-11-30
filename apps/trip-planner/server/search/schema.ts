import { sqliteTable, text, integer, real, unique } from "drizzle-orm/sqlite-core";
import { kitColumns } from "@flock/app-kit";

/** The trip brief, one row: what the family wants, as the searches read it. JSON arrays are stored as text. Private: written through POST /api/brief. */
export const brief = sqliteTable("brief", {
  ...kitColumns(),
  place: text("place"),
  start_date: text("start_date"),                       // YYYY-MM-DD
  end_date: text("end_date"),
  adults: integer("adults"),
  children_ages: text("children_ages"),                 // JSON int[]
  stay_budget_per_night: integer("stay_budget_per_night"),     // ₹, the most a night
  stay_budget_min_per_night: integer("stay_budget_min_per_night"), // ₹, the least a night when they gave a range ("10–15k")
  flight_budget_per_person: integer("flight_budget_per_person"), // ₹
  stay_kinds: text("stay_kinds"),
  train_classes: text("train_classes"),                 // JSON string[]: the train classes the family takes, best first                       // JSON ("hotel"|"homestay"|"airbnb"|"resort"|"other")[]
  stay_sites: text("stay_sites"),                       // JSON string[]
  travel_sites: text("travel_sites"),                   // JSON string[]
  must_haves: text("must_haves"),                       // JSON ("free_cancellation"|"kid_friendly"|"pool"|"breakfast"|"elder_friendly")[]
  must_dos: text("must_dos"),                           // JSON string[]
  from_place: text("from_place"),
  travel_modes: text("travel_modes"),                   // JSON ("flight"|"train")[]
  near: text("near"),                                   // what the family wants to be near ("Varkala Beach"): distances are measured from it
});

/** One search: gathering from sites and the search tool, then ranking, then done. */
export const search_runs = sqliteTable("search_runs", {
  ...kitColumns(),
  kind: text("kind").notNull(),                         // stay | travel
  row_id: text("row_id"),                               // the route row this run searches for; null = a trip-wide run
  for_dates: text("for_dates"),                         // that row's dates when the run started (candidates are filed under them)
  status: text("status").notNull().default("gathering"), // gathering | ranking | looking | done | failed
  pending_sites: text("pending_sites"),                 // JSON string[]: the booking sites, and "search" while the agent's search options are due
  missed_sites: text("missed_sites"),                   // JSON string[]
  deadline_at: text("deadline_at"),                     // ISO
  said: text("said"),
});

/** One option found by a run (a stay, a flight or a train); row_id is the route row it is for. */
export const candidates = sqliteTable("candidates", {
  ...kitColumns(),
  run_id: text("run_id"),
  row_id: text("row_id"),
  for_dates: text("for_dates"),                         // the row's dates the option was found for (leg: YYYY-MM-DD; stay: YYYY-MM-DD|nights)
  stale: integer("stale", { mode: "boolean" }).notNull().default(false), // found for dates the row no longer has
  kind: text("kind").notNull(),                         // stay | flight | train
  key: text("key"),                                     // dedupe key
  name: text("name"),
  lat: real("lat"),
  lng: real("lng"),
  rating: real("rating"),                               // out of 10
  rating_site: text("rating_site"),                     // the site the rating was kept from
  rating_tier: text("rating_tier"),                     // fair | good | great | excellent: the search API's word when it has no number
  property_token: text("property_token"),              // unused since search went Parallel-only (no details call)
  reviews: integer("reviews"),
  offers: text("offers"),                               // JSON Offer[]
  photos: text("photos"),                               // JSON string[] of https links (≤12); older rows may hold {url, room} objects
  recent_reviews: text("recent_reviews"),               // JSON {text, date}[]
  room: text("room"),                                   // the room the listing page offers (stay-details job), e.g. "Deluxe cottage, 1 king bed"
  highlights: text("highlights"),                       // JSON string[]: what the listing page lists (pool, breakfast, kid-friendly…)
  location: text("location"),                           // where the listing page says it is (area or address), for the Compare stays map
  loc_approx: integer("loc_approx", { mode: "boolean" }), // true: lat/lng found from `location` by the app's geocoder (the area, not the door)
  trip: text("trip"),                                   // JSON flight/train detail
  cancellation: text("cancellation"),
  state: text("state").notNull().default("new"),        // new | dropped | finalist | shown | shortlisted | rejected
  reason: text("reason"),
  labels: text("labels"),                               // JSON ("over_budget"|"few_reviews"|"photos_unchecked")[]
  minutes_to_activities: integer("minutes_to_activities"),
  scores: text("scores"),                               // JSON
  why: text("why"),
  rank: integer("rank"),
});

/** An option the family said no to; never shown again. */
export const rejections = sqliteTable("rejections", {
  ...kitColumns(),
  kind: text("kind").notNull(),
  key: text("key").notNull(),
}, (t) => [unique("rejections_kind_key").on(t.kind, t.key)]);

/** A thing to do on the trip: the family's own or one the agent suggests. Public: the pages edit it. */
export const activities = sqliteTable("activities", {
  ...kitColumns(),
  name: text("name").notNull(),
  place: text("place"),
  lat: real("lat"),
  lng: real("lng"),
  why: text("why"),
  photo: text("photo"),                                 // a photo link (https), loaded by the page through /api/photo
  photo_by: text("photo_by"),                           // "lookup": the app's Wikipedia lookup set the photo; "page": taken from the place's own page; null: the agent's (never re-judged)
  // The place search's own facts (0.10.0). Both nullable, so the schema push adds them to existing copies.
  page: text("page"),                                   // the place's own page (https), as the place search gave it; its preview picture is the photo (page-photo.ts)
  pin_by: text("pin_by"),                               // "search": lat/lng are the place search's own point for this place; null: geocoded from its place or name
  source: text("source"),                               // family | agent
  status: text("status").notNull().default("suggested"), // suggested | approved | kept | rejected
  // Where it sits in the days. All nullable, so the schema push adds them to existing copies.
  day: text("day"),                                     // YYYY-MM-DD
  start: text("start"),                                 // HH:MM
  end: text("end"),
  duration_min: integer("duration_min"),
  opening: text("opening"),                             // JSON: { mon: ["09:00","17:00"] | null, ... }; missing = unknown
  ticket: text("ticket"),                               // none | timed | sells_out
  booked: text("booked"),                               // "2 tickets · €45"
  booked_for: text("booked_for"),                       // "YYYY-MM-DD HH:MM" a booked thing was bought for, set when the person moves it; null while it is there
  offers: text("offers"),                               // JSON: [{ seller, price }] where it can be booked, as the agent found them
  booking_at: text("booking_at"),                       // ISO time the person asked for it to be booked; set while the agent is booking
  booking_seller: text("booking_seller"),
  booking_id: text("booking_id"),                       // the booking that holds it, once booked
  stop_id: text("stop_id"),                             // the route stop it belongs to (a travel day is in two cities); null: by its day
  best_time: text("best_time"),                         // morning | afternoon | evening | sunset | any: when it is best, as the agent found
});
