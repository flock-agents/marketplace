// The app's fixed vocabulary and its one setting. No Drizzle or Bun import here: the pages read these too.

/** The main slots a household starts from (the setup writes them as `slots` rows). The slots table is the list a week is
 *  planned with; this one is only the default. */
export const SLOTS = ["Breakfast", "Lunch", "Dinner"] as const;

// ── The slot model (docs/slot-model-spec.md §2) ──

/** A slot: one of the main meals, a custom one (a child's tiffin, an evening snack), or an add-on to a main one for one
 *  person's different plate ("Papa's dinner"). */
export const SLOT_KINDS = ["main", "custom", "addon"] as const;
export type SlotKind = (typeof SLOT_KINDS)[number];
/** Planning order: Breakfast 10, a custom slot from breakfast (a tiffin) 20, Lunch 30, snacks 40, Dinner 50, add-ons 60 on. */
export const SLOT_ORDER = { Breakfast: 10, tiffin: 20, Lunch: 30, snack: 40, Dinner: 50, addon: 60 } as const;
/** A person's own meal in place of a main meal (a custom slot) sits this far after it in the day's order: its meal is that one. */
export const INSTEAD_STEP = 5;
/** A slot-day not cooked at home. */
/** A meal not cooked that day: eaten out, ordered in, or the leftovers of the meal before ("leftovers for Sunday morning"). */
export const SKIPS = ["eaten_out", "ordered_in", "leftovers"] as const;
/** A meal not cooked, in the family's words. */
export const SKIP_WORDS: Record<(typeof SKIPS)[number], string> = { eaten_out: "eating out", ordered_in: "ordering in", leftovers: "leftovers" };
export type Skip = (typeof SKIPS)[number];
/** planned: a suggestion the family was shown, never read as eaten; confirmed: the family said what was made (or a setup seed). */
export const SLOT_DAY_STATUSES = ["planned", "confirmed"] as const;
export type SlotDayStatus = (typeof SLOT_DAY_STATUSES)[number];
/** Where a library dish came from. */
export const LIBRARY_ORIGINS = ["setup_named", "family_added", "planner_suggested"] as const;
export type LibraryOrigin = (typeof LIBRARY_ORIGINS)[number];
/** What a rule is. Hard: always kept (veg, egg, no_eggs, avoid, only, swap, require, fasting, cap); a soft one has a
 *  frequency; note is words only, not checked. */
export const RULE_WHATS = ["veg", "egg", "no_eggs", "avoid", "only", "swap", "require", "fasting", "cap", "note"] as const;
export type RuleWhat = (typeof RULE_WHATS)[number];
/** How often a library dish or a soft rule comes: usually (4–5 a week), sometimes (2–3), rarely (at most 1), fortnightly
 *  (once every two weeks), monthly (once a month), or "<n>/week". daily (a dish only): the family said to have it every day
 *  ("salad every day"): a staple by their word, on every slot-day of its slot, exempt from the repeat window (owner, 23 Nov). */
export const FREQUENCY_WORDS = ["usually", "sometimes", "rarely", "daily", "fortnightly", "monthly"] as const;
export type Frequency = (typeof FREQUENCY_WORDS)[number] | `${number}/week`;
/** Staples of a slot: dishes in at least this share of the slot's last STAPLE_WINDOW history rows with dishes (owner, 23 Nov). */
export const STAPLE_SHARE = 0.6;
export const STAPLE_WINDOW = 14;
/** History counts for staples only once a slot has at least this many history rows with dishes (seed + confirmed; owner,
 *  23 Nov): below it, a slot's staples are only its `daily` dishes. */
export const STAPLE_MIN_ROWS = 3;
/** At most this many "looks like" examples a slot (seed and confirmed slot-days only). */
export const LOOKS_LIKE_MAX = 6;
/** An untried dish placed this many times with no "made it" answer is dropped. */
export const UNTRIED_MAX_OFFERS = 2;
/** The tags every library dish's contains is read for at setup, besides every tag a rule names (spec §4.1). */
export const BASE_TAGS = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"] as const;
/** The setup's day/count lint (spec §4.2): a dish's quote with one of these words (or a digit) and no frequency or days
 *  saved gets one re-read. Words only to spot a quote worth a second look; the model reads what they mean. */
export const LINT_DAY_WORDS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday", "mondays", "tuesdays", "wednesdays",
  "thursdays", "fridays", "saturdays", "sundays", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun", "weekend", "weekends",
  "weekday", "weekdays", "daily", "everyday", "day", "days", "night", "nights", "morning", "mornings", "evening", "evenings"] as const;
/** The frequency words a family says (J5): the saved ones, and their everyday forms. A quote with one and no frequency saved is
 *  linted like a day or count word: words only to spot it, the model reads what they mean. */
export const LINT_FREQUENCY_WORDS = [...FREQUENCY_WORDS, "mostly", "often", "generally", "normally", "typically", "regularly", "occasionally", "occasional",
  "seldom", "sometime", "everyday"] as const;
/** Words of a sentence that tell one day's meal (owner, 29 Nov: "yesterday lunch we had mixed veg sabji and roti, and for dinner
 *  we had pasta" is an example of one day, not what they have every day): when it was, or that it was had. */
export const ONE_DAY_WORDS = ["yesterday", "today", "tonight", "had", "ate", "made", "cooked"] as const;
export const LINT_COUNT_WORDS = ["once", "twice", "thrice", "one", "two", "three", "four", "five", "six", "seven"] as const;
/** Staples are counted from confirmed slot-days only (the setup seed is stored confirmed, so it counts); a planned slot-day
 *  never feeds a staple (owner, 23 Nov: the plan's own output must not feed back into it). Flip to let planned ones count. */
export const STAPLES_FROM_PLANNED = false;

// ── The weekly plan (make_plan, spec §5; decided defaults, tunable) ──

/** The days (inclusive range [min, max]) a week a dish or a soft rule comes, by how often. A daily dish comes on every
 *  slot-day of its slot. A dish with nothing said has no count: the rotation spreads it (kinds model, owner 25 Nov). */
export const FREQUENCY_DAYS: Record<(typeof FREQUENCY_WORDS)[number], [number, number]> = { usually: [4, 5], sometimes: [2, 3], rarely: [0, 1], daily: [7, 7],
  fortnightly: [0, 1], monthly: [0, 1] };
/** The days between two of a dish or meal said once every so many weeks (owner, 28 Nov: "once every two weeks" is not weekly). */
export const FREQUENCY_GAP: Partial<Record<(typeof FREQUENCY_WORDS)[number], number>> = { fortnightly: 14, monthly: 28 };
/** How many days of a 7-day week a meal's template comes when the family said it in words ("usually", "sometimes"): a part
 *  week has its share of these. "<n>/week" is exactly n. */
export const TEMPLATE_DAYS: Record<(typeof FREQUENCY_WORDS)[number], number> = { usually: 5, sometimes: 2, rarely: 1, daily: 7, fortnightly: 1, monthly: 1 };
/** At most this many dishes a contains read asks about in one call. */
export const CONTAINS_BATCH = 40;
/** make_plan from a date plans at most this many days (two weeks). */
export const PLAN_DAYS_MAX = 14;
/** A house whose first planned day is less than this many days ago is still setting up: its plans are said short, the how-to
 *  held for setup's end. */
export const SETUP_PLAN_DAYS = 7;
/** A tag that is a kind of another: a chicken dish has meat, a peanut dish has nuts. */
export const TAG_PARENT: Record<string, string> = { chicken: "meat", red_meat: "meat", mutton: "red_meat", beef: "red_meat", pork: "red_meat", prawn: "fish", peanut: "nuts" };
/** The main slots' span of the day, by their planning order: a weekly pattern with times (at the office 9 to 6) is away for a
 *  main slot only when it covers the whole span. A family eats breakfast before leaving (school at 7:30 still eats it) and
 *  dinner after coming home (back at 9 still eats it); weekday lunch goes by the family's word for it first. */
export const MAIN_SLOT_HOURS: Record<number, [string, string]> = { 10: ["06:00", "10:00"], 30: ["12:00", "14:30"], 50: ["19:00", "22:30"] };
/** The Family Calendar's app id, read for the week's stays and trips (get_events). */
export const CALENDAR_APP = "family-calendar";

/** The new-dishes-a-week choices: none, 1–2, 3–4, surprise me. */
export const NEW_DISHES_CHOICES = [0, 2, 4, 7] as const;

/** A person's age group: portions and the planning rules follow it. */
export const GROUPS = ["child", "adult", "elder"] as const;
/** A house rule: vegetarian (no meat, no eggs), eggs but no meat, no eggs, no meat, fasting, no onion and garlic, or the family's
 *  own (its note says it). A rule with no days holds every day ("mostly vegetarian"). The kinds the app checks a plan against
 *  (server/rules.ts): avoid (no dish with its items), only (who eats only its items), swap (who has `to` in place of its
 *  items), require (who eats one of its items at each of its slots) and cap (its items in at most per_week meals, or at most per_meal dishes a meal). */
export const RULE_KINDS = ["veg", "egg", "no_eggs", "no_meat", "fasting", "no_onion_garlic", "other", "avoid", "only", "swap", "require", "cap"] as const;
/** How each rule reads on the Family page: what the rule allows or forbids, never the opposite. */
export const RULE_LABELS: Record<(typeof RULE_KINDS)[number], string> = { veg: "Vegetarian", egg: "Eggs but no meat", no_eggs: "No eggs", no_meat: "No meat",
  fasting: "Fasting", no_onion_garlic: "No onion or garlic", other: "Other",
  avoid: "Never these", only: "Only these", swap: "Swap for", require: "Always one of these", cap: "At most a few times a week" };
/** Whether the cook tries new recipes (reels, the internet) or is better with a set menu of familiar dishes. */
export const COOK_NEW_RECIPES = ["open", "set_menu"] as const;
/** How often an item is bought, as set_regular (the older way to state an item's cycle) takes it. */
export const EVERY = ["day", "week", "weekdays"] as const;
/** A cart's life: one `open` cart per app is the one being filled; `ordering` while the agent places it; then `placed` (waiting
 *  for the person's payment), `paid` or `not_paid`; `cancelled` before it is placed. */
export const ORDER_STATUSES = ["open", "ordering", "placed", "paid", "not_paid", "cancelled"] as const;
/** Why a line is in a cart: an everyday item, a meal's ingredient, an item running low, one the family added, or one returned
 *  from an order nobody paid for. */
export const LINE_SOURCES = ["everyday", "meal", "low", "added", "returned"] as const;
export type LineSource = (typeof LINE_SOURCES)[number];
/** How often an item is bought: every day, every few days, or about monthly. */
export const ITEM_GROUPS = ["daily", "few_days", "monthly"] as const;

/** What an item event is: a purchase, the family's answer to a stock question, a question asked, or one that went unanswered. */
export const EVENT_KINDS = ["purchase", "answer", "ask", "unanswered"] as const;
/** How an event counts towards the estimate. */
export const EVENT_TAGS = ["counted", "early_buy", "your_answer", "one_off", "not_counted"] as const;
/** How an event's tag reads on the item page. */
export const TAG_TEXT: Record<(typeof EVENT_TAGS)[number], string> = { counted: "counted", early_buy: "early buy", your_answer: "your answer", one_off: "one-off, not counted", not_counted: "not counted" };

/** The shopping apps, by their Flock connection id. */
export const SHOP_APPS = ["zepto", "swiggy-instamart", "zomato-blinkit", "bigbasket", "amazon"] as const;
export type GroceryApp = (typeof SHOP_APPS)[number];
export const APP_NAMES: Record<GroceryApp, string> = { zepto: "Zepto", "swiggy-instamart": "Swiggy Instamart", "zomato-blinkit": "Blinkit", bigbasket: "BigBasket", amazon: "Amazon Fresh" };
const ALIASES: Record<string, GroceryApp> = {
  zepto: "zepto", "zepto-mcp": "zepto",
  swiggy: "swiggy-instamart", instamart: "swiggy-instamart", "swiggy instamart": "swiggy-instamart", "swiggy-instamart": "swiggy-instamart", "swiggy-instamart-mcp": "swiggy-instamart",
  blinkit: "zomato-blinkit", "zomato blinkit": "zomato-blinkit", "zomato-blinkit": "zomato-blinkit",
  bigbasket: "bigbasket", "big basket": "bigbasket",
  amazon: "amazon", "amazon fresh": "amazon", "amazon-fresh": "amazon",
};
/** An app however it is written ("Zepto", "swiggy instamart", "Blinkit"), as its id; null when it is none of ours. */
export const appOf = (v: unknown): GroceryApp | null => (typeof v === "string" ? ALIASES[v.trim().toLowerCase().replace(/\s+/g, " ")] ?? null : null);
/** Can the agent copy a cart into the app? Amazon has no cart tool: its cart is built when the family orders. */
export const CART_SYNC: Record<GroceryApp, boolean> = { zepto: true, "swiggy-instamart": true, "zomato-blinkit": true, bigbasket: true, amazon: false };


/** How often the family has a dish, or keeps a soft rule, in their words (owner, 23 Nov): usually (most days, most nights,
 *  daily), sometimes (sometimes, "when he's tired", now and then), rarely (once in a while, occasionally). */
export const OFTEN = ["usually", "sometimes", "rarely"] as const;
export type Often = (typeof OFTEN)[number];
/** The days a week a dish of the family's comes back at most, by how often they have it (owner, 23 Nov); a dish with nothing
 *  said comes back on MAIN_DAYS_MAX days (meals.ts). */
export const DISH_DAYS_MAX: Record<Often, number> = { usually: 5, sometimes: 2, rarely: 1 };
/** The meals a week a soft rule is kept at, by how often ("millets are good for him": 2 to 3 meals, not every meal). */
export const RULE_TIMES: Record<Often, [number, number]> = { usually: [4, 5], sometimes: [2, 3], rarely: [0, 1] };

/** How a dish went, as the family says it: good, okay, or didn't work. */
export const DISH_RATINGS = ["good", "okay", "didnt_work"] as const;
export type DishRating = (typeof DISH_RATINGS)[number];
/** How many of a dish's ratings are kept, newest first. */
export const RATINGS_KEPT = 5;

/** What the family said of a planned dish (plan_feedback): made it (said neither way), liked it, did not like it, swapped it
 *  for another, or never again. */
/** said: the family's words about the plan kept as they said them (a change asked, a wish, "not too oily"), A9. */
export const FEEDBACK_KINDS = ["made", "liked", "disliked", "swapped", "again_no", "said"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
/** The kinds that turn a dish down, and how many of them make it worth asking once whether to stop planning it. */
export const AGAINST_KINDS: readonly FeedbackKind[] = ["disliked", "swapped", "again_no"];
export const PROPOSE_AFTER = 2;

/** How far back an order history is read, in days. */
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
export const ESTIMATE = {
  cycles: 5, oneOffLow: 0.5, oneOffHigh: 2,
  snoozeDays: { daily: 1, few_days: 1, monthly: 5 }, askLeadDays: { daily: 0, few_days: 1, monthly: 3 },
  maxAsks: 5, unansweredLimit: 2, missesBeforeWait: 2, waitStep: 1.25, waitMax: 2,
  // A daily item goes on the cart by itself when due; one whose cycle was learned from purchases stops once it was last bought this long ago.
  dailyStaleDays: 14,
} as const;

/** The app's owner-facing settings: declared here with their checks, passed to mountKit, and repeated without the checks in
 *  flock.app.json "settings". */
export const SETTINGS = [
  { key: "grocery_app", type: "choice" as const, options: [...SHOP_APPS], default: "zepto", scope: "owner" as const, label: "Your main grocery app",
    check: (v: unknown) => (SHOP_APPS as readonly unknown[]).includes(v) ? null : `grocery_app must be one of: ${SHOP_APPS.join(", ")}` },
  { key: "fallback_app", type: "choice" as const, options: ["none", ...SHOP_APPS], default: "none", scope: "owner" as const, label: "When something isn't on your main app",
    check: (v: unknown) => v === "none" || (SHOP_APPS as readonly unknown[]).includes(v) ? null : `fallback_app must be one of: none, ${SHOP_APPS.join(", ")}` },
  { key: "order_without_asking", type: "boolean" as const, default: false, scope: "owner" as const, label: "Order without asking" },
  { key: "new_dishes_per_week", type: "integer" as const, default: 2, scope: "owner" as const, label: "New dishes a week",
    check: (v: unknown) => (NEW_DISHES_CHOICES as readonly unknown[]).includes(v) ? null : `new_dishes_per_week must be one of: ${NEW_DISHES_CHOICES.join(", ")}` },
];

/** Meal Planner 2.0's tables. The upgrade keeps them as they are (mountKit keepTables): never changed, dropped or shown. So no
 *  table of the app's may take one of these names (the slot model's ingredients table is `dish_ingredients`). */
export const OLD_TABLES = ["ingredients", "recipes", "recipe_ingredients", "meals", "meal_recipes", "diners", "diner_portions", "standing_consumption", "staples", "carts", "groceries", "prep_reminders", "shopping_prefs", "stock", "agent_jobs", "choice_log", "learned_prefs", "message_log"];
/** Who delivers a subscribed item when the family named nobody (the Pantry item's "Comes on subscription" with "from" left
 *  empty): set_subscription needs a source, and the pill then says just "Subscription". */
export const SUBSCRIPTION_UNNAMED = "outside the apps";

// ── Profiles (design 03, C1 to C5): the closed values of a person's or the household's food differences ──

/** A diet, and the tags it keeps off the plate (a `may` takes one back: veg with may egg eats eggs). */
export const DIETS = ["veg", "veg_egg", "non_veg", "jain", "satvik", "vegan"] as const;
export type Diet = (typeof DIETS)[number];
export const DIET_FORBIDS: Record<Diet, string[]> = {
  veg: ["meat", "fish", "egg"], veg_egg: ["meat", "fish"], non_veg: [], jain: ["meat", "fish", "egg", "onion_garlic", "root_veg"],
  satvik: ["meat", "fish", "egg", "onion_garlic"], vegan: ["meat", "fish", "egg", "dairy"],
};
/** Health needs, and the tags each should keep off the plate where something else fits (a should, never a block): a diabetic's
 *  rice-heavy dish comes after one that is not. */
export const HEALTH_SHOULD: Record<string, string[]> = { diabetic: ["white_rice"] };
/** Health needs, and the tags each keeps off the plate (a must); one with none is kept as a note for the plan. */
export const HEALTH: Record<string, string[]> = { diabetic: ["sugar"], lactose_free: ["dairy"], gluten_free: ["wheat"], low_salt: [], low_oil: [], renal: [], high_bp: [], pregnant: [], breastfeeding: [] };
/** What a goal or a health need with no tag means on that person's plate, said in the plan ("Evani: add ghee or paneer");
 *  `noDairy`: the same for someone who has no dairy. One not here is said in its own words. */
export const PLATE_HINTS: Record<string, { hint: string; noDairy?: string }> = {
  high_calorie: { hint: "add ghee or paneer", noDairy: "a bigger portion" }, high_protein: { hint: "extra protein", noDairy: "add dal or chana" },
  low_oil: { hint: "less oil" }, low_calorie: { hint: "less oil" }, low_salt: { hint: "less salt" }, high_bp: { hint: "less salt" }, low_carb: { hint: "less rice or roti, more sabzi" },
  weight_loss: { hint: "smaller portions of rice or roti" },
};
/** Flock's labels for someone it knows with no name yet (profiles.ts isUnnamedPlaceholder). */
export const FLOCK_LABELS = new Set(["spouse", "partner", "kid", "kids", "child", "children", "parent", "parents", "sibling", "siblings", "friend", "friends"]);
/** Those of them that name many people: a group, never one person's. */
export const MANY_LABELS = new Set(["kids", "children", "parents", "siblings", "friends"]);
/** The goals of eating light: what they keep down comes before what they add ("less oil, extra protein"), and their sides are
 *  light ones (score/factors.ts goalSidesOf). */
export const LIGHT_GOALS = ["low_calorie", "weight_loss", "low_carb"];
/** The needs a standing note says, by the words it says them in ("less spicy": spice): a note of one whose profile holds that
 *  need already (its spice, a health or a goal) is the profile's, said once. */
export const NOTE_NEEDS: { need: string; words: string[] }[] = [
  { need: "spice", words: ["spice", "spicy", "chilli", "chili", "mirchi", "teekha"] },
  { need: "low_salt", words: ["salt", "salty", "namak"] }, { need: "high_bp", words: ["salt", "salty", "namak"] },
  { need: "low_oil", words: ["oil", "oily"] }, { need: "high_protein", words: ["protein"] }, { need: "high_calorie", words: ["calorie", "calories"] },
];
/** Words of the family's that say nothing in a note ("less spicy obviously" is "less spicy"; a voice note's "uh"). */
export const NOTE_FILLER_WORDS = ["obviously", "basically", "actually", "really", "honestly", "literally", "uh", "uhh", "um", "umm", "hmm", "er", "erm"];
/** Endings of the family's that say nothing in a note ("more ghee and all that" is "more ghee"). */
export const NOTE_FILLER_TAILS = ["and all that", "and all", "and stuff", "and so on", "etc", "and things like those", "and things like that", "in general"];
/** How a family's sentence about what they do begins, which a note says without (owner, 29 Nov: "we generally put a little bit
 *  of extra ghee on her chapati" is "a little extra ghee on her chapati"): who does it, how often, what they do. */
export const NOTE_LEAD = { who: ["we", "i", "she", "he", "they"], often: ["generally", "usually", "mostly", "always", "normally", "also", "just", "often"],
  does: ["put", "add", "give", "make", "keep", "use", "do"] };
/** A family's longer way of saying an amount, said shorter in a note. */
export const NOTE_SHORTER: [string, string][] = [["a little bit of", "a little"], ["a little bit", "a little"], ["a bit of", "a little"]];
/** A note of more words than this is a sentence of the chat, never said as it is in the plan's "All week". */
export const NOTE_WORDS_MAX = 12;
export const ALLERGY_SEVERITIES = ["severe", "mild"] as const;
export type AllergySeverity = (typeof ALLERGY_SEVERITIES)[number];
export const SPICES = ["mild", "medium", "hot"] as const;
export const PORTION_FORMS = ["puree", "mashed", "soft", "cut_small"] as const;
/** How strongly a rule holds: must (never broken), should (kept unless nothing else fits), prefer (a ranking weight). */
export const STRENGTHS = ["must", "should", "prefer"] as const;
export type Strength = (typeof STRENGTHS)[number];
/** Where an update's words came from: the chat itself, or what the Butler knows from memory or the household facts (unconfirmed). */
export const SAID_SOURCES = ["chat", "voice", "memory", "household", "order_history", "guessed"] as const;
export type SaidSource = (typeof SAID_SOURCES)[number];

/** The app's own tables only its routes touch (mountKit privateTables): the household's score and its change log (design 07). */
export const PRIVATE_TABLES = ["score_profile", "score_log"];

// ── Fasts (vrat) ──

/** A fast's kind, decided by the read from the family's words: `total`, nothing to eat at its meals ("till evening",
 *  nirjala, "skips lunch"), so the person is off them; `food`, a vrat on fasting food (upvas, Navratri, Ekadashi), its foods
 *  named or the usual ones. */
export const FAST_KINDS = ["total", "food"] as const;
export type FastKind = (typeof FAST_KINDS)[number];

/** What a vrat is usually eaten with, allowed on any fast unless the family's rules forbid it (owner, 28 Nov): "only
 *  sabudana and fruit" still has sabudana khichdi, vada and kheer. No grain is here: a no-grains fast stays strict. */
export const VRAT_ACCOMPANIMENTS = ["potato", "sweet potato", "milk", "curd", "paneer", "ghee", "sugar", "jaggery", "honey", "peanuts", "makhana",
  "sendha namak", "cumin", "green chilli", "coconut", "fruit"] as const;
/** A fast's foods when the family named none ("Navratri vrat"): the usual vrat flours and grains-in-name. */
export const VRAT_FOODS = ["sabudana", "kuttu", "singhara", "rajgira", "sama rice"] as const;

/** Lines (plain words) that say the house has no cook any more (B2: never one about her days off, "when the cook is off").
 *  Words only to tell a passing mention of the cook from the end of one. */
const HELP_WORDS = ["cook", "maid", "bai"];
const each = (...parts: string[][]): string[] => parts.reduce<string[]>((acc, xs) => acc.flatMap((a) => xs.map((x) => `${a}${x}`)), [""]).map((x) => x.replace(/\s+/g, " ").trim());
export const COOK_GONE_PHRASES: readonly string[] = [
  ...each(["do not ", "dont ", "no longer ", "not ", "never "], ["have ", "keep ", "employ ", "get "], ["", "a ", "any ", "the ", "our "], HELP_WORDS),
  ...each(HELP_WORDS.map((h) => `${h} `), ["", "has ", "have "], ["left", "quit", "stopped coming", "is gone", "no longer comes", "doesnt come any more", "doesnt come anymore", "does not come any more", "does not come anymore"]),
  ...each(["let go ", "stopped ", "fired "], ["", "of "], ["", "the ", "our ", "a "], HELP_WORDS),
  ...each(["no "], HELP_WORDS.map((h) => `${h} `), ["any more", "anymore"]),
  ...each(["dont ", "do not ", "no longer "], ["need "], ["", "a ", "the "], ["cook", "maid"]),
];
