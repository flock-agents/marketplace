import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import { kitColumns } from "@flock/app-kit";

/** The trip's setup, one row per question key (where, when, who, from, stay, fare, musts, sites): state is known (saved
 *  from the calendar offer or Butler's memory, to be asked back), confirmed (the person's own words, or their yes) or
 *  skipped; heard is what was saved, in words. Private: written by set_brief, set_route, setup_confirm and setup_skip. */
export const setup_items = sqliteTable("setup_items", {
  ...kitColumns(),
  key: text("key").notNull().unique(),
  state: text("state").notNull(),
  heard: text("heard"),
});
