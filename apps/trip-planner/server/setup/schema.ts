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

/** When each setup key was first asked (run 4 guard): the time a status or setup_now listing it, as an ask-back or a question
 *  still to ask, was returned to the agent. Saving a new value to ask back starts it again. A confirm or skip by the agent
 *  counts only in a turn the person's own message started after this time. Private: written by the setup routes. */
export const setup_asks = sqliteTable("setup_asks", {
  ...kitColumns(),
  key: text("key").notNull().unique(),
  asked_at: text("asked_at").notNull(),
});
