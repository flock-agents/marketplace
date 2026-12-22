import { sqliteTable, text, integer, real, uniqueIndex } from "drizzle-orm/sqlite-core";
import { kitColumns } from "@flock/app-kit";

// Meal Planner's tables (the slot model, docs/slot-model-spec.md §2). None shares a name with a 2.0 table (constants.ts OLD_TABLES): those stay beside these, untouched.
// Lists and small objects are JSON text; dates are "YYYY-MM-DD", times "HH:MM", a moment "YYYY-MM-DDTHH:MM", all local.

/** The household itself: one row. The rules, the slots, the meals eaten out and the meal examples are their own tables now
 *  (rules, slots, slot_days); the cook's limits are cap / note rules on the cook's days. */
export const house = sqliteTable("house", {
  ...kitColumns(),
  cook_name: text("cook_name"),
  cook_days: text("cook_days"),                                // JSON weekday[]
  cook_arrival: text("cook_arrival"),                          // "HH:MM", or for a cook who comes more than once JSON [{ at: "HH:MM", meals?: string[] }]
  cook_makes_well: text("cook_makes_well"),
  cook_wont_make: text("cook_wont_make"),                      // what the cook does not make well or will not make
  cook_time_limit: text("cook_time_limit"),                    // the cook's time, in the family's words ("leaves early: a dish or two in the morning")
  cook_new_recipes: text("cook_new_recipes"),                  // open (new recipes from reels and the internet) | set_menu (familiar dishes)
  cook_note: text("cook_note"),
  notes: text("notes"),
  profile_to_structure: text("profile_to_structure"),          // the 2.0 household.profile, waiting to be turned into rows
  intro_sent_at: text("intro_sent_at"),
  afternoon_time: text("afternoon_time"),                      // retired in 5.6.1-beta.7 (the 15:00 message is gone): kept, never written
  evening_time: text("evening_time"),                          // retired in 5.6.1-beta.7: the 19:00 reminder's time, read once by the upgrade (upgrades.ts twoDailyMessages)
  morning_time: text("morning_time"),                          // "HH:MM": when the morning message (tomorrow's meals and cart) runs, written by that routine and set_reminder_time
  prep_time: text("prep_time"),                                // "HH:MM": the same for the evening prep message
  prep_time_wanted: text("prep_time_wanted"),                  // "HH:MM": the prep message's time the upgrade asks Flock for on the prep routine's next run; null = none
  moved_note: text("moved_note"),                              // the upgrade's one-time line: "due", then the morning message's key that carried it; null = never
  time_asked_at: text("time_asked_at"),                        // the morning message that carried "Want a different time?" (its date:which key): asked once, never again
  cuisines: text("cuisines"),                                  // JSON string[]: the family's cuisine profile (kinds.json cuisines), shown in the read-back; null = not read yet
  plan_time: text("plan_time"),                                // "HH:MM": the same for the weekly plan
  connected_apps: text("connected_apps"),                      // JSON GroceryApp[]: the shopping apps the family has signed in to (the main app only once it is)
  connections: text("connections"),                            // JSON { app, person }[]: who in the family signed in to each app, by tree id (grocery.ts connectionsOf); an app in connected_apps no one is kept for is the owner's
  app_names: text("app_names"),                                // JSON { [app id]: name }: an app the planner does not know, as the family wrote it ("Example Greens"); null = none
  history_synced: text("history_synced"),                      // JSON { [app or "app:account"]: { [reader]: "YYYY-MM-DD" } }: how far each reader (a person's agent) read each app's order history, per shop account when named; a plain date is from before readers were kept apart
  regulars_moved_at: text("regulars_moved_at"),                // when the old everyday items (the retired regulars table's rows) became item cycles
  asks_confirmed: integer("asks_confirmed").default(0),        // retired in 5.6 (the stock questions are gone): kept, never read or written
  asks_still_have: integer("asks_still_have").default(0),      // retired in 5.6, as asks_confirmed
  sync_session_id: text("sync_session_id"),                    // the session the last sync-cart ask started: the next one reuses it
  meaning_model_at: text("meaning_model_at"),                  // when migrateMeaning moved this house to the one meaning model (the migration's marker)
  setup_state: text("setup_state"),                            // JSON: what apply_setup read beside the rows (the replies it read, who of the family cooks, weekday lunch, open asks), for a correction's diff
  setup_answered: text("setup_answered"),                      // JSON string[]: setup question ids answered with nothing to save (set_answered)
  update_state: text("update_state"),                          // JSON (update.ts): the chat ids read, the chat kept for the reader, updates held for a question, the last gaps
  setup_skipped: text("setup_skipped"),                        // JSON string[]: setup question ids the family skipped for now (set_answered skipped): asked once more after the first plan
  prep_habits: text("prep_habits"),                            // JSON PrepHabit[] (core/prep.ts): per prep item (batter, sprouts, curd...), made at home or bought, where it was heard and when; newest wins
  roles: text("roles"),                                        // JSON { decides: string[], shops: string[] } (roles.ts): who decides the meals and who buys the groceries, by name
  data_version: text("data_version"),                          // the data model's version (migrations.ts): null = 4.5 or older; each migration sets its own
  measures_at: text("measures_at"),                            // when upgrades.ts measuresByFood (5.7.7) moved the bowls: it may run ahead of a model step not done yet, and never twice
  model_tries: text("model_tries"),                            // JSON { [version]: failed runs } (upgrades.ts runModelUpgrades): a model step with `tries` gives up after that many
  added_numbers: text("added_numbers"),                        // JSON { [dish key]: DishNumbers } (core/added.ts): numbers read for a dish typed in the add sheet, kept apart from the dish book (live run 10: never the planner's dish)
});

/** One slot on one date: who it is for and the dishes made. A setup seed example (the family's past week) has no date and is
 *  `confirmed`. A `planned` row is a suggestion the family was shown, never read as eaten. Unique (date, slot). */
export const slot_days = sqliteTable("slot_days", {
  ...kitColumns(),
  date: text("date"),                                          // YYYY-MM-DD; null = a seed example from the setup
  slot: text("slot").notNull(),                                // slots.name
  people: text("people"),                                      // JSON string[]: who it is for that day (computed, editable)
  guests: text("guests"),                                      // JSON [{ count, rules?: string[] }]: unnamed guests for this meal only
  occasion: text("occasion"),                                  // "dinner party", in their words
  new_dishes_allowed: integer("new_dishes_allowed"),           // this slot-day's own count, in place of the setting
  skip: text("skip"),                                          // eaten_out | ordered_in | leftovers | null (constants.ts SKIPS)
  status: text("status").notNull().default("planned"),         // planned | confirmed (constants.ts SLOT_DAY_STATUSES)
  edited: integer("edited").default(0),                        // 1: the family changed it; a re-plan never overwrites it
  note: text("note"),
  plates: text("plates"),                                      // JSON Plate[] (core/types.ts): who gets which of the meal's dishes, packed or not
  scores: text("scores"),                                      // JSON: the plan scorer's last verdict on this meal, written before 5.8.0-beta.9 only (internal, never shown, never read)
  cook: text("cook"),                                          // who cooks this meal, as the plan said
  asked: text("asked"),                                        // JSON string[]: what the family asked for this meal in chat, oldest first, in their words; every later plan of it keeps them (core/loop.ts)
}, (t) => [uniqueIndex("slot_days_date_slot").on(t.date, t.slot)]);

/** The dishes made in a slot-day, in order. */
export const slot_dishes = sqliteTable("slot_dishes", {
  ...kitColumns(),
  slot_day_id: text("slot_day_id").notNull().references(() => slot_days.id),
  position: integer("position"),
  dish: text("dish").notNull(),                                // the dish's name (library key by dishKey)
  new: integer("new").default(0),                              // 1: a new suggestion of the planner's
  feedback_asked: integer("feedback_asked").default(0),        // 1: the next-day untried-dish question was sent for this placement; 2: the family answered it (record_feedback)
  note: text("note"),                                          // only when this dish needs a change for someone
  not_for: text("not_for"),                                    // JSON string[]: people at the slot-day a hard rule keeps it from (code's, never the model's); null/[] = everyone
  for_people: text("for_people"),                              // JSON string[]: a dish only for these people (a swap's item); null = the slot-day's people
  prep: text("prep"),                                          // what it needs ahead: comma list of soak_overnight | ferment_overnight | set_curd | marinate | sprout | dough (core/types.ts prepsOf; one value reads the same); null = nothing
});

/** What a planned dish needs bought, in the amount for this family. The SQL table is dish_ingredients: "ingredients" is a
 *  Meal Planner 2.0 table kept untouched on upgraded installs (constants.ts OLD_TABLES). */
export const ingredients = sqliteTable("dish_ingredients", {
  ...kitColumns(),
  slot_dish_id: text("slot_dish_id").notNull().references(() => slot_dishes.id),
  item: text("item").notNull(),
  amount: real("amount"),
  unit: text("unit"),
});

/** What the family buys, one row per item: the cycle the family stated (if any), what a purchase usually is and when it runs out (the cached estimate, from the whole house's paid purchases, else from the stated cycle). */
export const items = sqliteTable("items", {
  ...kitColumns(),
  item: text("item").notNull().unique(),                       // normalised
  name: text("name").notNull(),
  group: text("group"),                                        // constants.ts ITEM_GROUPS: retired in 5.6, kept, never read or written
  unit: text("unit"),                                          // g | ml | pc
  follows_plan: integer("follows_plan").default(0),
  subscription: text("subscription"),                          // the family's words, or null
  dont_ask: integer("dont_ask").default(0),
  snoozed_until: text("snoozed_until"),
  asks_unanswered: integer("asks_unanswered").default(0),      // retired in 5.6 (no stock questions): kept, never read or written
  last_ask_key: text("last_ask_key"),                          // retired in 5.6, as asks_unanswered
  misses_in_row: integer("misses_in_row").default(0),          // retired in 5.6
  wait_factor: real("wait_factor").default(1),                 // stays at 1 since 5.6
  stated_amount: real("stated_amount"),                        // what the family said they buy each time, in `unit` ("1 litre": 1000)
  stated_days: real("stated_days"),                            // and how often, in days ("every day": 1; "once a week": 7); used until the purchases show a cycle
  usual_amount: real("usual_amount"),                          // the cached derivation
  lasts_days: real("lasts_days"),
  product: text("product"),
  app: text("app"),
  last_bought: text("last_bought"),
  anchor_amount: real("anchor_amount"),
  run_out: text("run_out"),
  confident: integer("confident").default(0),                  // 1: two cycles from paid purchases (three purchases), or a stated cycle
  image: text("image"),                                        // the product's picture from the shopping app (an order's item, else the first cart line that had one); never made up
  aka: text("aka"),                                            // JSON string[]: other names it was sent by (normalised), "tamarind" for imli
});

/** What happened to an item: a paid purchase, a line the app put on the cart taken off ("we still have it"), or, from before
 *  5.6, an answer to a stock question, a question asked or one that went unanswered (read as nothing now). */
export const item_events = sqliteTable("item_events", {
  ...kitColumns(),
  item_id: text("item_id").notNull().references(() => items.id),
  date: text("date").notNull(),
  kind: text("kind").notNull(),                                // constants.ts EVENT_KINDS
  tag: text("tag"),                                            // constants.ts EVENT_TAGS
  app: text("app"),                                            // a GroceryApp, or "outside"
  product: text("product"),
  product_id: text("product_id"),
  amount: real("amount"),                                      // base unit
  count: integer("count"),
  price: real("price"),
  days: real("days"),                                          // an answer's "enough for N days"
  cycle_days: real("cycle_days"),
  order_ref: text("order_ref"),
  order_id: text("order_id"),
  account: text("account"),                                    // the shop account an imported purchase was bought on, when named
  note: text("note"),
  void: integer("void").default(0),
});

/** One cart on a shopping app: the open one is being filled; the rest follow the order through ordering, placed and paid. */
export const orders = sqliteTable("orders", {
  ...kitColumns(),
  app: text("app").notNull(),                                  // constants.ts SHOP_APPS
  status: text("status").notNull(),                            // constants.ts ORDER_STATUSES
  total: real("total"),
  delivery_gap: real("delivery_gap"),                          // rupees short of free delivery
  synced_at: text("synced_at"),
  sync_state: text("sync_state"),                              // in_step | pending | building_at_order
  sync_asked_at: text("sync_asked_at"),
  outside_lines: text("outside_lines"),                        // JSON [{ name, qty }]: already in the cart on the app
  ordering_at: text("ordering_at"),
  reminder_key: text("reminder_key"),                          // "<date>:<which>": the reminder that ordered it without asking
  placed_at: text("placed_at"),
  paid_at: text("paid_at"),
  app_order_ref: text("app_order_ref"),
  unpaid_notice: text("unpaid_notice"),                        // retired in 5.6 (an unpaid order is not spoken of): kept, never read or written
  note: text("note"),
});

export const order_lines = sqliteTable("order_lines", {
  ...kitColumns(),
  order_id: text("order_id").notNull().references(() => orders.id),
  item_id: text("item_id").references(() => items.id),
  item: text("item").notNull(),
  qty: integer("qty"),                                         // packs (a line at 0 is taken off)
  product_id: text("product_id"),
  name_on_app: text("name_on_app"),
  pack: text("pack"),
  price: real("price"),
  image: text("image"),
  source: text("source").notNull(),                            // constants.ts LINE_SOURCES
  for_note: text("for_note"),                                  // the line under the name: "Tue lunch, you said it's missing"
  for_date: text("for_date"),                                  // the delivery day it was first wanted for (the line is kept until ordered)
  meal_date: text("meal_date"),                                // a meal's need (source meal): the meal's day; the line goes once that meal is over
  rolled_from: text("rolled_from"),                            // the order not paid whose line this came back from
});

/** The product the family buys for an item on a grocery app, remembered once the agent has picked it. */
export const products = sqliteTable("products", {
  ...kitColumns(),
  item: text("item").notNull(),                                // normalised
  app: text("app").notNull(),
  product_id: text("product_id").notNull(),
  name_on_app: text("name_on_app").notNull(),
  pack: text("pack"),
  pack_amount: real("pack_amount"),
  pack_unit: text("pack_unit"),
  price: real("price"),
  image: text("image"),
});

/** The family's dishes, one row per dish and slot it is eaten at: how often, on which days, what it contains (for the rules),
 *  where it came from, whether the family has eaten it yet, and its video and how it went. Unique (key, slot). */
export const library = sqliteTable("library", {
  ...kitColumns(),
  key: text("key").notNull(),                                  // the dish's name, normalised (dishText.ts dishKey)
  slot: text("slot").notNull(),                                // slots.name: the slot it is eaten at
  name: text("name").notNull(),
  frequency: text("frequency"),                                // usually | sometimes | rarely | "<n>/week"; null = the default (2 days at most)
  days: text("days"),                                          // JSON weekday[]: only these days; null = any day
  said: text("said"),                                          // the family's own words for how often or which days ("rajma or chole twice a week"); null = none
  contains: text("contains"),                                  // JSON string[]: the tags it has (egg, meat, onion_garlic, white_rice, ...)
  nutrition: text("nutrition"),                                // JSON DishNumbers (core/nutrition.ts): its unit and numbers per unit; null = none
  contains_read: text("contains_read"),                        // JSON string[]: the tags read for it; a rule's tag not here is unknown
  origin: text("origin").notNull(),                            // family_added (the dish book makes it); planner_made (a read on a planned dish, not theirs yet); planner_suggested / suggestion_kept (found dishes, written 5.8.0-beta.5 to beta.8 only); setup_named on rows from before 5.0
  suggested: integer("suggested").default(0),                  // 1: a planner suggestion not yet kept: offered only as a new dish
  untried: integer("untried").default(0),                      // 1: the family hasn't eaten it yet
  offers: integer("offers").default(0),                        // times an untried dish was put on a plan; 2 with no "made it" drops it
  disliked: integer("disliked").default(0),                    // 1: made and not liked; never planned again
  prep: text("prep"),                                          // the planner's tag for a dish the catalog does not know: comma list of PREPS_AHEAD (core/types.ts prepsOf); null = not known (core/prepBook.ts)
  video_url: text("video_url"),                                // a YouTube video, an Instagram reel or any page: the link only
  video_title: text("video_title"),
  video_thumbnail: text("video_thumbnail"),
  rating: text("rating"),                                      // the latest: constants.ts DISH_RATINGS
  rating_note: text("rating_note"),                            // what went well or didn't, in the family's words ("too oily")
  rated_on: text("rated_on"),                                  // the day it was eaten
  rated_by: text("rated_by"),                                  // who said it, by name
  ratings: text("ratings"),                                    // JSON [{ rating, note, date, by }], newest first, a short history
  kind: text("kind"),                                          // the kind it is a variant of (a catalog kind, or the slot's own kind); null = not mapped yet
  sub: text("sub"),                                            // its catalog sub-kind ("Poriyal/Thoran"); null for an own kind or not mapped
  catalog_item: text("catalog_item"),                          // the catalog item it is (kinds.json), whose contents it can take; null = a dish only this family makes
  keeps: text("keeps"),                                        // JSON string[]: the goals the read said this dish keeps (high_protein...), for a dish no catalog data places
  provenance: text("provenance"),                              // JSON Said (profiles.ts): who named the dish, when, from where (`said` is the how-often words)
}, (t) => [uniqueIndex("library_key_slot").on(t.key, t.slot)]);

export const saved_recipes = sqliteTable("saved_recipes", {
  ...kitColumns(),
  name: text("name").notNull(),
  links: text("links"),                                        // JSON string[]
  source: text("source"),
  thumbnail: text("thumbnail"),
  notes: text("notes"),
  ingredients: text("ingredients"),                            // JSON [{ item, amount, unit }]
  tags: text("tags"),                                          // JSON string[]
  for_people: text("for_people"),                              // JSON string[]
});

/** The household's own layer of the dish catalog (householdCatalog.ts), over the shared kinds.json: a dish of theirs the
 *  catalog lacks, or their own recipe of a shared one (`base`). Plans, rule checks and shopping read the two merged. A dish that
 *  failed its checks is `pending`, used nowhere until confirmed. */
export const household_dishes = sqliteTable("household_dishes", {
  ...kitColumns(),
  key: text("key").notNull().unique(),                         // the dish's name, normalised (kinds.ts norm)
  name: text("name").notNull(),
  kind: text("kind"),                                          // a catalog kind's name
  sub: text("sub"),                                            // one of that kind's sub-kinds; null = none
  base: text("base"),                                          // the shared catalog item this is their own recipe of; null = a dish of their own
  tags: text("tags"),                                          // JSON string[]: what it contains (the catalog's tags)
  contents: text("contents"),                                  // JSON string[]: its main foods (an item's contains_main)
  ingredients: text("ingredients"),                            // JSON [{ name, main }]
  parts: text("parts"),                                        // JSON, reserved: its building blocks (batter, dough, masala), each premade or made at home, with lead time; null = none known
  status: text("status").notNull(),                            // active | pending (householdCatalog.ts DISH_STATUSES)
  reason: text("reason"),                                      // why it is pending, in code's words
  data: text("data"),                                          // JSON: fields this version does not know, kept through every read and write
  said: text("said"),                                          // JSON Said: who named it, when
});

/** What one ingredient holds per 100 g (core/ingredients.ts), one row per ingredient by its normalised English name: read once by
 *  the dish numbers and never asked again. Written only by the server. */
export const ingredient_values = sqliteTable("ingredient_values", {
  ...kitColumns(),
  name: text("name").notNull().unique(),                       // normalised (core/ingredients.ts ingredientKey)
  kcal: real("kcal").notNull(),                                // per 100 g, as the source gives it
  protein_g: real("protein_g").notNull(),
  carbs_g: real("carbs_g").notNull(),
  fat_g: real("fat_g").notNull(),
  fibre_g: real("fibre_g").notNull(),
  source: text("source").notNull(),                            // usda:<fdcId> | web:<url> | model (the numbers read's own estimate)
  food: text("food"),                                          // the USDA food's description or the page's title it was read from; null = none
  read_at: text("read_at").notNull(),                          // when it was saved (ISO moment)
});

/** The household model of the 5.0 core (core/householdStore.ts): one row, each part JSON. Written only by the cycle. */
export const planner_household = sqliteTable("planner_household", {
  ...kitColumns(),
  version: integer("version").notNull(),                       // the document's shape (householdStore.ts MODEL_VERSION)
  tree: text("tree").notNull(),                                // JSON TreeNode[], each with its needs
  routine: text("routine").notNull(),                          // JSON Routine
  weights: text("weights").notNull(),                          // JSON Weights
  bars: text("bars").notNull().default("{}"),                  // JSON Bars: the decision scorer's pass bars
  setup: text("setup").notNull(),                              // JSON SetupState
});

/** The planner's reads of a shop's past orders (shopReads.ts): one row per shop and account ("" for none). `how` is what Flock
 *  said of the shop in shop_connected (JSON: a connection's recipe, or a browser shop's site and profile); `agent` the paired
 *  agent the orders are read for (the read point is kept per reader). state: reading | done | stopped. */
export const shop_reads = sqliteTable("shop_reads", {
  ...kitColumns(),
  app: text("app").notNull(),
  account: text("account").notNull(),                          // the shop account's id, "" for none
  account_name: text("account_name"),
  name: text("name"),                                          // the shop's shown name, as Flock gave it
  skill: text("skill"),
  routine: text("routine"),
  agent: text("agent"),
  how: text("how"),                                            // JSON
  state: text("state").notNull(),
  started_at: text("started_at"),
  finished_at: text("finished_at"),
  pages: integer("pages"),
  listed: integer("listed"),
  imported: integer("imported"),
  stopped_reason: text("stopped_reason"),
});
