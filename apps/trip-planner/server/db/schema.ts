import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { kitColumns } from "@flock/app-kit";

export * from "./constants";
export * from "../search/schema";
export * from "../setup/schema";

/** One thing on the trip. Dates are YYYY-MM-DD, times HH:MM, local at the place. A flight: day/time = departure, end_day/end_time = arrival. A stay: day = check-in, end_day = check-out. */
export const stops = sqliteTable("stops", {
  ...kitColumns(),
  day: text("day").notNull(),
  time: text("time"),
  end_day: text("end_day"),
  end_time: text("end_time"),
  kind: text("kind").notNull(),                       // flight | train | transit | stay | activity | food
  title: text("title").notNull(),
  place: text("place"),
  to_place: text("to_place"),
  lat: real("lat"),
  lng: real("lng"),
  to_lat: real("to_lat"),
  to_lng: real("to_lng"),
  coord: text("coord").notNull().default("none"),     // exact | approximate | none
  number: text("number"),                             // flight or train number
  seat_status: text("seat_status"),                   // train: "CNF B2 34" or "WL 12"
  // status: planned | changed | cancelled (leading: the catalog generator keys trailing notes by column name, and activities.status is not this)
  status: text("status").notNull().default("planned"),
  booking_id: text("booking_id").references(() => bookings.id), // metadata only (foreign keys are off); the server sets it
  note: text("note"),
});

/** One booking: shared once per provider + reference (`key` = lower(provider) + ":" + upper(ref)). Private: written by the import route. */
export const bookings = sqliteTable("bookings", {
  ...kitColumns(),
  // kind: flight | train | stay | other (a leading comment: the catalog generator keys trailing notes by column name only)
  kind: text("kind").notNull().default("other"),
  provider: text("provider").notNull(),
  ref: text("ref").notNull(),
  key: text("key").notNull().unique(),
  // status: booked | changed | cancelled
  status: text("status").notNull().default("booked"),
  travellers: text("travellers"),                     // JSON string array; never passport or ID numbers
  // source: chat | email | pnr
  source: text("source").notNull().default("chat"),
  note: text("note"),
  changed_at: text("changed_at"),                     // the source's own time (a mail's, a calendar event's), ISO; empty when made in the app
});

/** The geocode cache: every answer, hit or miss, so a place is asked once. */
export const places = sqliteTable("places", {
  ...kitColumns(),
  query: text("query").unique(),
  country: text("country"),                           // the place's country, ISO 3166-1 alpha-2 ("HU"); "" when the geocoder gave none; null: not asked yet
  lat: real("lat"),
  lng: real("lng"),
  found: integer("found", { mode: "boolean" }).default(false),
  checked_at: text("checked_at"),
});

/** One status check of a booking or stop. */
export const status_checks = sqliteTable("status_checks", {
  ...kitColumns(),
  booking_id: text("booking_id"),
  stop_id: text("stop_id"),
  checked_at: text("checked_at"),
  // status: on_time | delayed | cancelled | rescheduled | unknown
  status: text("status"),
  depart_at: text("depart_at"),
  arrive_at: text("arrive_at"),
  gate: text("gate"),
  seat_status: text("seat_status"),
  changed: integer("changed", { mode: "boolean" }).default(false),
  said: text("said"),                                 // what changed and was handed to the agent for this check ("time,gate"), if anything
});

/** The trip's route as one ordered list: start, then leg / stop pairs, then end. Private: written by the route routes (operations set_route, change_route). Columns: status is todo | searching | options | book | booking | done | later | clash | no_answer; prefs is JSON { near?: string; parking?: boolean }, a stop's own stay preferences; chosen_id is the chosen candidate. The start row carries the trip start in depart_at, the end row the trip end in arrive_at. */
export const route_rows = sqliteTable("route_rows", {
  ...kitColumns(),
  seq: integer("seq").notNull(),
  type: text("type").notNull(),
  place: text("place"),
  nights: integer("nights"),
  depart_at: text("depart_at"),
  arrive_at: text("arrive_at"),
  mode: text("mode"),
  status: text("status").notNull().default("todo"),
  chosen_id: text("chosen_id"),
  booking_id: text("booking_id"),
  prefs: text("prefs"),
  deadline_at: text("deadline_at"),                   // ISO: when the agent's answer to find or book is due
  held_dates: text("held_dates"),                     // "from|to": the dates a stay was booked (or sent to be booked) for
  none_found: text("none_found"),                     // the agent's find found nothing: its note why ("" with none); null otherwise
  photo: text("photo"),                               // a stop's landmark photo link (https); the page loads it through /api/photo
  photo_by: text("photo_by"),                         // "lookup" when the app's Wikipedia lookup set the photo; null: the agent's (never re-judged)
  none_found_for: text("none_found_for"),             // the row's dates that note was for (as for_dates): it holds only while they are the row's dates
});

/** What changed on the route and who changed it, for the agent to read on its next turn. actor is person | agent; what is JSON { op, ... }. Private: written by the route routes. */
export const change_log = sqliteTable("change_log", {
  ...kitColumns(),
  at: text("at").notNull(),
  actor: text("actor").notNull(),
  what: text("what").notNull(),
});

/** Asks the person sent the agent that it has not answered yet (Ideas, Find more): so a button keeps its loader after a reload. Private: written by the days and route routes. key names the item (swap:<activity>, ideas:<day>:<start>:<end>, more:<row>, or news:<id>, news not handed to the agent yet, news.ts); base is what the item looked like at the ask (JSON): the ask is answered once it looks different. */
export const asks = sqliteTable("asks", {
  ...kitColumns(),
  key: text("key").notNull(),
  asked_at: text("asked_at").notNull(),
  base: text("base").notNull(),
});

/** The family calendar outbox: one row per item the trip sends to Family Calendar (calendar-push.ts). Private: written by the
 *  server after each booking change. item is the ImportItem JSON; sent_hash what was last sent and taken (null: waiting);
 *  last_error why the last try did not land; changed_at the item's own changed_at. */
export const calendar_pushes = sqliteTable("calendar_pushes", {
  ...kitColumns(),
  ref: text("ref").notNull().unique(),
  item: text("item").notNull(),
  sent_hash: text("sent_hash"),
  last_error: text("last_error"),
  changed_at: text("changed_at").notNull(),
});

/** The event store outbox (events-put.ts, 0.12.0): one row per trip item written to Flock's central event store. key is the
 *  item's own ref (as calendar_pushes.ref); item the JSON of what is to be said ({ op: put | cancel, ref, event });
 *  sent_ref the ref the store knows it by (the key); event_id the store's id for it; sent_hash
 *  what was last said and taken (null: waiting); last_error why the last try did not land; stop_ids the timeline stops it
 *  stands for (JSON), so the Bookings page finds their live status. */
export const event_puts = sqliteTable("event_puts", {
  ...kitColumns(),
  key: text("key").notNull().unique(),
  item: text("item").notNull(),
  sent_ref: text("sent_ref"),
  event_id: text("event_id"),
  sent_hash: text("sent_hash"),
  last_error: text("last_error"),
  stop_ids: text("stop_ids"),
});
