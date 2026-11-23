import { sqliteTable, text, integer, real } from "drizzle-orm/sqlite-core";
import { kitColumns } from "@flock/app-kit";

export * from "./constants";
export * from "../search/schema";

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
});

/** The geocode cache: every answer, hit or miss, so a place is asked once. */
export const places = sqliteTable("places", {
  ...kitColumns(),
  query: text("query").unique(),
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
  said: text("said"),                                 // the one line the person was sent for this check, if any
});
