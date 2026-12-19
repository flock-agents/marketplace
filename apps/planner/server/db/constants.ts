// The app's fixed vocabulary and its one setting. No Drizzle or Bun import here: the pages read these too.

/** The newest data upgrade (upgrades.ts). A household row made fresh starts at it: its data is already in that shape. */
export const DATA_VERSION = "5.7.12";

/** The meals of a day when the family has named none yet (the setup always asks about these three). */
export const SLOTS = ["Breakfast", "Lunch", "Dinner"] as const;
/** A meal not cooked at home that day: eaten out, ordered in, the leftovers of the meal before, or no meal at all. */
export const SKIPS = ["eaten_out", "ordered_in", "leftovers", "skipped"] as const;
/** A meal not cooked, in the family's words. */
export const SKIP_WORDS: Record<(typeof SKIPS)[number], string> = { eaten_out: "eating out", ordered_in: "ordering in", leftovers: "leftovers", skipped: "no meal" };
export type Skip = (typeof SKIPS)[number];
/** planned: a suggestion the family was shown, never read as eaten; confirmed: the family said what was made. */
export const SLOT_DAY_STATUSES = ["planned", "confirmed"] as const;
export type SlotDayStatus = (typeof SLOT_DAY_STATUSES)[number];
/** make_plan from a date plans at most this many days (two weeks). */
export const PLAN_DAYS_MAX = 14;
/** The new-dishes-a-week choices: none, 1 to 2, 3 to 4, surprise me. */
export const NEW_DISHES_CHOICES = [0, 2, 4, 7] as const;

/** A cart's life: one `open` cart per app is the one being filled; `ordering` while the agent places it; then `placed` (waiting
 *  for the person's payment), `paid` or `not_paid`; `cancelled` before it is placed. Only a `paid` order's lines are purchases. */
export const ORDER_STATUSES = ["open", "ordering", "placed", "paid", "not_paid", "cancelled"] as const;
/** Why a line is in a cart: an everyday item, a meal's need, an item due by its cycle (the reminder's), or one the family added.
 *  `returned` (a line put back from an unpaid order) is from before 5.6: nothing writes it now, it stays so old rows still copy. */
export const LINE_SOURCES = ["everyday", "meal", "low", "added", "returned"] as const;
export type LineSource = (typeof LINE_SOURCES)[number];
/** The old groups of how often an item is bought (items.group): kept in the table, no longer read or written. */
export const ITEM_GROUPS = ["daily", "few_days", "monthly"] as const;

/** What an item event is: a paid purchase, or a line the app put on the cart that the family took off ("we still have it").
 *  `answer`, `ask` and `unanswered` are the old stock questions' (from before 5.6): nothing writes them now and they are read as
 *  nothing, but they stay so old rows still copy. */
export const EVENT_KINDS = ["purchase", "removed", "out", "answer", "ask", "unanswered"] as const;
/** How an event counts towards the estimate. */
export const EVENT_TAGS = ["counted", "early_buy", "your_answer", "one_off", "not_counted"] as const;
/** How an event's tag reads on the item page. */
export const TAG_TEXT: Record<(typeof EVENT_TAGS)[number], string> = { counted: "counted", early_buy: "early buy", your_answer: "your answer", one_off: "one-off, not counted", not_counted: "not counted" };

/** The five shopping apps the planner knows, by their Flock connection id. A family may name any other grocery app: it is kept
 *  under its cleaned id (`appOf`) and the name it was said in (the house's `app_names`). */
export const KNOWN_APPS = ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket", "amazon"] as const;
/** The old name of KNOWN_APPS. */
export const SHOP_APPS = KNOWN_APPS;
export type KnownApp = (typeof KNOWN_APPS)[number];
/** Any grocery app's id: a known one, or the cleaned id of one the family named. */
export type GroceryApp = string;
export const APP_NAMES: Record<string, string> = { zepto: "Zepto", "swiggy-instamart": "Swiggy Instamart", "zomato-blinkit": "Blinkit", bigbasket: "BigBasket", amazon: "Amazon Fresh" };
const ALIASES: Record<string, KnownApp> = {
  zepto: "zepto", "zepto-mcp": "zepto",
  swiggy: "swiggy-instamart", instamart: "swiggy-instamart", "swiggy instamart": "swiggy-instamart", "swiggy-instamart": "swiggy-instamart", "swiggy-instamart-mcp": "swiggy-instamart",
  blinkit: "zomato-blinkit", "zomato blinkit": "zomato-blinkit", "zomato-blinkit": "zomato-blinkit",
  bigbasket: "bigbasket", "big basket": "bigbasket",
  amazon: "amazon", "amazon fresh": "amazon", "amazon-fresh": "amazon",
};
/** A name with only its lowercase letters and digits: "6AM Basket", "6ambasket" and "6am-basket" are one app. */
const clean = (v: string): string => v.toLowerCase().replace(/[^a-z0-9]+/g, "");
/** The aliases and ids written the cleaned way ("Big-Basket" is "bigbasket"), so a known app is known however it is punctuated. */
const CLEANED: Record<string, KnownApp> = Object.fromEntries([...Object.entries(ALIASES), ...KNOWN_APPS.map((a) => [a, a] as const)].map(([k, id]) => [clean(k), id]));
/** Food-delivery and marketplace names that are no grocery app (bare "swiggy" and "amazon" are still aliases of known apps above). */
export const NOT_GROCERY: readonly string[] = ["zomato", "dominos", "eatsure", "magicpin", "uber eats"];
const NOT_GROCERY_CLEANED = NOT_GROCERY.map(clean);
/** Words that stand for "no app" (a fallback of "none"), never an app's id. */
const PLACEHOLDERS = ["none", "na", "nil", "no"];
/** One of the five known apps however it is written ("Zepto", "swiggy instamart", "Blinkit"), as its id; null otherwise. */
export const knownAppOf = (v: unknown): KnownApp | null => {
  if (typeof v !== "string") return null;
  return ALIASES[v.trim().toLowerCase().replace(/\s+/g, " ")] ?? CLEANED[clean(v)] ?? null;
};
/** An app however it is written, as its id: a known app's id, else the cleaned id of the name ("6AM Basket" is `6ambasket`). Null for
 *  nothing, a placeholder ("none", "n/a", "-") and a food-delivery name (NOT_GROCERY). */
export const appOf = (v: unknown): GroceryApp | null => {
  if (typeof v !== "string") return null;
  const known = knownAppOf(v);
  if (known) return known;
  const id = clean(v);
  return id && !PLACEHOLDERS.includes(id) && !NOT_GROCERY_CLEANED.includes(id) ? id : null;
};
export const isKnownApp = (id: unknown): id is KnownApp => (KNOWN_APPS as readonly unknown[]).includes(id);
/** The app's name: a known app's own, else as the family said it, else its id. */
export const appName = (id: GroceryApp, said?: string): string => (isKnownApp(id) ? APP_NAMES[id] : said?.trim() || id);
/** When a cart is copied to its shop: `evening`, at the 7 pm reminder (a shop reached through its MCP connector, Zepto and
 *  Instamart); `at_order`, only after the family says order, when the agent builds the shop's cart at checkout (a shop reached
 *  through a browser skill, and Amazon). */
export type CartCopy = "evening" | "at_order";
export const CART_COPY: Record<KnownApp, CartCopy> = { zepto: "evening", "swiggy-instamart": "evening", "zomato-blinkit": "at_order", bigbasket: "at_order", amazon: "at_order" };
/** When this app's cart is copied: an app the planner does not know is built at order time. */
export const cartCopy = (id: GroceryApp): CartCopy => (isKnownApp(id) ? CART_COPY[id] : "at_order");
/** Is this app's cart copied at the evening reminder (and after an edit on the Cart page)? */
export const copiesEvening = (id: GroceryApp): boolean => cartCopy(id) === "evening";

/** How a dish went, as the family rates it. */
export const DISH_RATINGS = ["good", "okay", "didnt_work"] as const;
export type DishRating = (typeof DISH_RATINGS)[number];
/** How many of a dish's ratings are kept, newest first. */
export const RATINGS_KEPT = 5;

/** How far back the order history is read. */
export const HISTORY_DAYS = 92;
/** A placed order still unpaid this long after is closed as not paid. */
export const UNPAID_AFTER_HOURS = 24;
/** An order left `ordering` this long is open again. */
export const ORDERING_STALE_MIN = 60;
/** A cart copied to its app this long ago is stale. */
export const CART_STALE_MIN = 30;
/** The app asks the agent to copy a cart this long after the last edit to it. */
export const SYNC_DEBOUNCE_SEC = 20;
/** An ask still unanswered after this long counts as lost. */
export const SYNC_ASK_COOLDOWN_MIN = 10;

/** The running-out estimate's tuning (spec section 6). */
export const ESTIMATE = { cycles: 5, oneOffLow: 0.5, oneOffHigh: 2 } as const;
/** An item is due for delivery day D when D is from `before` days before its run-out to `after` days after it; past that it
 *  drops out silently until its next paid purchase. */
export const DUE_WINDOW = { before: 1, after: 3 } as const;
/** The app puts an item on the cart by itself only when it lasts this many days or fewer (oil and masalas included). */
export const REMIND_MAX_CYCLE_DAYS = 30;
/** ... and only once it has this many paid purchases (two cycles), unless the family stated its cycle. */
export const REMIND_MIN_PURCHASES = 3;
/** A bought prep item (dosa batter, sprouts) or a follows-plan item is a need of its meal within these days (owner: "the cart
 *  always contains items needed for the next 3 days"). Taking one with no cycle yet off the cart covers these days. */
export const PREP_CART_DAYS = 3;

/** The app's owner-facing settings: declared here with their checks, passed to mountKit, and repeated without the checks in
 *  flock.app.json "settings". */
export const SETTINGS = [
  { key: "grocery_app", type: "string" as const, default: "zepto", scope: "owner" as const, label: "Your main grocery app", learnable: true,
    check: (v: unknown) => appOf(v) !== null ? null : "grocery_app must be a grocery app" },
  { key: "fallback_app", type: "string" as const, default: "none", scope: "owner" as const, label: "When something isn't on your main app",
    check: (v: unknown) => v === "none" || appOf(v) !== null ? null : "fallback_app must be a grocery app, or none" },
  { key: "order_without_asking", type: "boolean" as const, default: false, scope: "owner" as const, label: "Order without asking" },
  { key: "new_dishes_per_week", type: "integer" as const, default: 2, scope: "owner" as const, label: "New dishes a week", learnable: true,
    check: (v: unknown) => (NEW_DISHES_CHOICES as readonly unknown[]).includes(v) ? null : `new_dishes_per_week must be one of: ${NEW_DISHES_CHOICES.join(", ")}` },
];

/** Meal Planner 2.0's tables. The upgrade keeps them as they are (mountKit keepTables): never changed, dropped or shown. So no
 *  table of the app's may take one of these names (the slot model's ingredients table is `dish_ingredients`). */
export const OLD_TABLES = ["ingredients", "recipes", "recipe_ingredients", "meals", "meal_recipes", "diners", "diner_portions", "standing_consumption", "staples", "carts", "groceries", "prep_reminders", "shopping_prefs", "stock", "agent_jobs", "choice_log", "learned_prefs", "message_log",
  // The 4.x planning tables (5.0 is a fresh start, docs/v5-core.md): kept as they are on an upgraded install, never read.
  "people", "profiles", "stays", "cooks", "slots", "rules", "plan_feedback", "score_profile", "score_log", "regulars"];
/** Who delivers a subscribed item when the family named nobody (the Pantry item's "Comes on subscription" with "from" left
 *  empty): set_subscription needs a source, and the pill then says just "Subscription". */
export const SUBSCRIPTION_UNNAMED = "outside the apps";

/** The app's own tables only its routes touch (mountKit privateTables): the household model the cycle writes, and the ingredient values the dish numbers read. */
export const PRIVATE_TABLES = ["planner_household", "ingredient_values"];
