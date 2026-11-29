// apply_setup { household, transcript } v2, on the slot model (docs/slot-model-spec.md §4). The model reads words, code stores
// and checks. Flock sends every household fact it holds (household.people with nicknames, household.weekly, household.dated,
// household.speaker) and the planner part of the interview as Q:/A: lines. Five reads run at once (the home: slots, the cook,
// who of the family cooks, shopping; the food rules; the dishes: a library per slot; how often: the words that say how often or
// on which days the family has a dish, for the few dishes that have them; the meals, on best: each meal as its categories with
// the dishes named in each, design 06), then a "contains" read of every dish for every tag a rule names and the base tags.
//
// Code checks structure only (§4.2), never what a word means: a quote must be in the family's replies or facts; a hard rule
// never carries a frequency; names must be people at home (unknown: the read-back asks); slot names must resolve to a slot; a
// dish's days or count must be backed by its quote (the lint: a quote with a day word or a number and nothing saved gets one
// re-read); which tags were read is recorded (contains_read). Writes go in a fixed order (§4.3) in one transaction; the
// read-back (§4.4) is built from the rows. A later call with more replies is a correction (§4.5): the reads run again, and
// only what the new replies said (by quote, or by naming the slot, dish or person) is applied; the read-back says only that.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { house, people as peopleTable } from "./db/schema";
import { APP_NAMES, appOf, BASE_TAGS, COOK_GONE_PHRASES, FAST_KINDS, FREQUENCY_WORDS, GROUPS, LINT_COUNT_WORDS, LINT_DAY_WORDS, LINT_FREQUENCY_WORDS, RULE_WHATS, SKIPS, SLOT_ORDER, SLOTS, INSTEAD_STEP,
  type Frequency, type GroceryApp, type RuleWhat, type Skip, type SlotKind } from "./db/constants";
import { WEEKDAYS, clockText, type Weekday } from "./dates";
import { dishKey, plainWords } from "./dishText";
import { cookVisits, daysSaid, getHouse, houseView, isObject, LONG_DAY, refuse, writeRoutes, type Db, type Emit } from "./family";
import { addRule, commit, getLibraryDish, listLibrary, listRules, listSlots, removeLibrary, removeRule, renameDish,
  listSlotDays, upsertLibrary, upsertSlot, type Change, type LibraryDish, type Rule, type RuleInput, type Slot } from "./slotStore";
import { bareDish, bareWord, CATALOG, catalogItem, catalogKind, catalogSub, countedWords, matchDish, norm, plainPlates, plannerTags, regionalDish, regionalIn, regionalMeaning, regionalWordOf, suggestMeals, type CatalogKind, type RegionalMeaning, type RegionalWord, type MealTemplate,
  isKindPart, isLinkedPart, type LinkedPart, type TemplatePart } from "./kinds";
import type { FastKind } from "./db/constants";
import { foodWordsIn, resolveGives, resolveTargets, targetsOf, targetText, type RuleTarget } from "./targets";
import { READ_MAX_TOKENS, type ModelCall, type ModelResult, type ModelTask } from "./model";
import { isAllergyRule } from "./allergy";
import { isHouseWord, isOnePersonLabel, isUnnamedPlaceholder, renamePerson } from "./profiles";
import { noteText, portionNote } from "./notes";
import { replacedMeal } from "./planDays";
import { exactCatalogItem } from "./planChecks";
import { askedIn } from "./setupQuestions";
import { aboutThePlan, saysNoFood, scopedToMeal, whileHere } from "./ruleScope";
import { ruleImpact } from "./ruleImpact";
import { askKey, asksIn, closeAsks, recordAsks, type AskKind, type NewAsk, type OpenAsk } from "./updateState";
import { addTemplates, asSaid, asSide, checkMeals, correctedAway, partKind, planDayOnly, sideOn, templateOf, wholePlates, withCompanions, withOwnParts, type ReadMeal, type Said } from "./mealRead";

/** The catalog as the kinds read sees it: one line per kind, its meals and its sub-kinds. */
export const catalogLines = (): string[] =>
  CATALOG.kinds.map((k) => `${k.name} [${k.meals.join(", ")}]${k.subs.length > 1 ? `: ${k.subs.map((s) => s.name).join(", ")}` : ""}`);

// ── The prompts: one made-up example family for every part (never a test family: the name guard checks) ──

const STR = { type: "string" }, STRS = { type: "array", items: STR };
const DAYS = { type: "array", items: { type: "string", enum: [...WEEKDAYS] } };

const COMMON = `You read an Indian family's setup chat with their meal planner and write down ONE PART of their household for the planner, as JSON. Code saves what you write; you only read. Other readers write the other parts at the same time: write only the part asked for here.

You get:
- household: facts the family gave earlier. household.people is everyone who eats at home; a person may have nicknames (what someone in the family calls them; "by" is who). Always write a person by their name exactly as in household.people[].name, never a nickname or a family word: when the speaker says "Amma" and Lalitha has the nickname "Amma", write "Lalitha". A relation with no name ("spouse", "kid", "parents") is no person: write the person the replies name for it, never the word. household.speaker is the person writing the A lines: their "I", "me", "my" is that person. household.weekly: who is away from home on which weekdays (office, school, college), with their weekday lunch when known.
- transcript: the planner's questions (Q:) and the family's replies (A1:, A2:, ... numbered), in order. Only A lines and household facts are the family's words. A Q: line is the app talking: never take a rule, a dish or a time from a question's examples or from the app's own read-back.

Read it all first, then write. A later reply wins over an earlier one ("actually she comes at 8:30" changes the time); when a later reply changes something, quote the later reply. "Looks right" / "no changes" adds nothing; off-topic lines add nothing.
quote: the family's exact words a thing comes from, copied character for character from one A line or household fact (a short span). Never from a Q: line, never your own words. No quote, no entry.
Days are Mon, Tue, Wed, Thu, Fri, Sat, Sun. Answer at once, compactly: no prose, and leave out any field that is empty or null.`;

const EXAMPLE = `Example (another family, not this one). household: speaker "Rahul"; people Rahul (adult), Kavya (adult, wife; nickname "Kavu" by Rahul), Tara (8, daughter), Lalitha (72, Kavya's mother; nicknames "Amma" by Kavya, "Paati" by Tara); help: cook Savita Mon-Fri 8am; weekly: Rahul office Mon-Fri (lunch not known), Tara school Mon-Fri (lunch "carries").
Q: Savita cooks Breakfast and Lunch at 8am. Is that right? A1: yes, and she comes back at 5 for dinner
Q: Is food cooked at home on weekends? A2: Saturday Kavu cooks everything. Sunday we go to my in-laws for lunch, dinner we order from Zomato. We all have a snack at 5
A3: oh and Savita comes at 8:30 actually
Q: Any food rules? A4: we're eggetarian, eggs fine but no meat. Amma is pure veg, no eggs, and she doesn't eat onion or garlic; she fasts on Saturdays till sunset, only fruit. Brown rice is better for her, and less oil.
Q: Does anyone eat differently at dinner? A5: Paati has just two phulkas at night, no rice. Tara has the same as us, just less spicy
Q: Tara's tiffin? A6: Mon-Fri, sandwiches or poha, school says no peanuts.
Q: What did you have for lunch last week? A7: Most days rice, rasam or dal, a poriyal, curd. Pulao twice, puri on Sundays. Lemon rice every Friday. Salad every day.
Q: And breakfast? A8: usually idli or dosa, upma once, bread toast on busy days. Kavu has ragi dosa too. Paati has her own ragi porridge.
Q: Which grocery app? A9: Blinkit. Milk comes from Country Delight every morning`;
const NOT_THE_EXAMPLE = "That family is only an example: write what THIS family said, nothing from the example.";

/** The words that join dishes on a plate and are no part of any dish's name (J11). */
const PLATE_CONNECTORS = ["and", "a", "with", "aur"];
/** The dishes (two or more, from `among`) whose names, in order, are all the words of `name` once connectors are dropped: the
 *  name is a plate said as one dish (J11). Null when any word is left over or fewer than two dishes make it. */
export function platesOf(name: string, among: string[]): string[] | null {
  const words = plainWords(name).split(" ").filter((w) => w && !PLATE_CONNECTORS.includes(w));
  const cands = among.map((n) => ({ n, w: plainWords(n).split(" ").filter((w) => w && !PLATE_CONNECTORS.includes(w)) })).filter((c) => c.w.length);
  const cover = (i: number): string[] | null => {
    if (i === words.length) return [];
    for (const c of cands) if (c.w.every((w, j) => words[i + j] === w)) { const rest = cover(i + c.w.length); if (rest) return [c.n, ...rest]; }
    return null;
  };
  const parts = words.length >= 2 ? cover(0) : null;
  return parts && uniq(parts.map(dishKey)).length >= 2 ? parts : null;
}
/** Whether a name is only a list of three or more distinct catalog kind names ("Dal roti sabzi"): never an own kind (J11). Two kinds
 *  ("Curd rice", "Sabzi pulao") are real dishes. */
export const isKindList = (name: string): boolean => {
  if (matchDish(name)) return false;
  const kinds = CATALOG.kinds.map((k) => plainWords(k.name).split(" ").filter(Boolean)).sort((a, b) => b.length - a.length);
  const words = plainWords(name).split(" ").filter((w) => w && !PLATE_CONNECTORS.includes(w));
  const seen = new Set<string>();
  for (let i = 0; i < words.length;) {
    const k = kinds.find((w) => w.every((x, j) => words[i + j] === x));
    if (!k) return false;
    i += k.length; seen.add(k.join(" "));
  }
  return seen.size >= 3;
};

/** What a meal eaten in place of a main meal has of that meal (H3): all of it as made, one part of it, or nothing. */
const HOME_MEALS = ["as_made", "a_part", "none"] as const;
const HOME_SCHEMA = {
  type: "object", required: ["slots"],
  properties: {
    slots: { type: "array", items: { type: "object", required: ["name", "kind"], properties: {
      name: STR, kind: { type: "string", enum: ["main", "custom", "addon"] }, addon_of: STR, after: { type: "string", enum: [...SLOTS] },
      usual_people: STRS, days: DAYS, skip_days: { type: "array", items: { type: "object", required: ["day", "skip"], properties: { day: STR, skip: { type: "string", enum: [...SKIPS] } } } },
      instead_of: { type: "string", enum: [...SLOTS, "none"] }, home_meal: { type: "string", enum: [...HOME_MEALS] }, home_part: STR, extras: { type: "boolean" }, quote: STR } } },
    cook: { anyOf: [{ type: "null" }, { type: "object", properties: {
      name: STR, days: DAYS, visits: { type: "array", items: { type: "object", required: ["meals"], properties: { at: STR, meals: STRS } } }, limits_words: STR, quote: STR } }] },
    family_cooks: { type: "array", items: { type: "object", required: ["person", "days"], properties: { person: STR, days: DAYS, quote: STR } } },
    apps: { type: "object", properties: { main: STR, fallback: STR } },
    subscriptions: { type: "array", items: { type: "object", required: ["item"], properties: { item: STR, source: STR, note: STR } } },
    weekday_lunch: { type: "array", items: { type: "object", required: ["person", "lunch"], properties: { person: STR, lunch: { type: "string", enum: ["away", "carries", "home"] }, quote: STR } } },
    lunch_unclear: STRS,
    names: { type: "array", items: { type: "object", required: ["name", "household_person"], properties: { name: STR, household_person: STR, quote: STR } } },
  },
};
/** A re-read (§2 of task 15 round 3): the same user payload with what the last answer left out, in words. */
const MISSING_LINE = "A list `missing` names what your last answer left out: write it.";
const HOME_PART = `Write this part: the meals (slots), the cook, who of the family cooks, shopping.
- slots: every meal planned at home. Always Breakfast, Lunch and Dinner (kind "main"), each with skip_days when the family said that meal is eaten out, ordered in, or the leftovers of the meal before on a weekday every week ({ day, skip: eaten_out | ordered_in | leftovers }; "leftovers for Sunday morning" is Breakfast skip_days [{ Sun, leftovers }]; "Sunday lunch we eat out" is Lunch skip_days [{ Sun, eaten_out }] only: Sunday's other meals are still cooked) and a quote for that. Said for some of the family ("I order in for myself on Saturdays"), it is that meal's skip all the same when the others at home have their own meal in its place that day (instead, below): their own meal is still cooked.
  kind "custom": a meal the family names besides those: a child's school tiffin, lunch box or snack box ("<child>'s tiffin", or the family's word for a box two children share; usual_people [those children], days the school days), an evening snack ("Evening snack"). after: the main meal it comes after (an evening snack: Lunch). Each box the family names is its own slot: a breakfast box and a lunch box are two slots, also for one child. usual_people: the people the family names for it; a meal said without names is everyone's: usual_people empty. days: the weekdays it is eaten, empty for every day.
  A box or tiffin the family names its own food for, food that is not the home meal ("snack box: sandwiches or pasta", "lunch box: pulao, curd rice"), is always a custom slot, also when it is told in an answer about lunch: its people are the ones it is said of (a box told in answer to a question about the children is the children's). Someone who carries the home meal ("takes roti sabzi from home", "carries his lunch") has no slot: Lunch is cooked for them.
  kind "addon": one person's own plate at a main meal: the family names a dish made for that person at that meal, in place of or beside the shared dishes ("her own ragi porridge", "his own soup", a child's different dinner; also only on some days or an occasion: "when the little one is tired we give him curd rice" is "<their name>'s dinner"; "grandpa's thursday fast, at night something light like upma or khichdi" is "Grandpa's dinner", days [Thu]): name "<person>'s <meal>" ("Lalitha's breakfast"), addon_of the main meal, usual_people [that person]. It holds only the difference; the person still eats the main meal's shared dishes. Someone who has a dish the others have too ("Kavu has ragi dosa too", "same as us, less spicy") has no add-on; nor has bread or rice of their own alone ("father has two phulkas, no rice at night", "bajra roti for her"): that is their portion of the shared meal, the rules read writes it.
  instead_of: the main meal such a meal is eaten in place of, when the person does not eat that meal at all, only their own, at its time or another ("she eats at six, on her own", "he doesn't eat our dinner", "she doesn't sit with us at night", "the baby has his own food every night"): that meal is theirs alone and the main meal is cooked for the others. Left out when they also eat the shared dishes. A custom meal named for a main meal's box ("breakfast box", "lunch box", "dinner box") always says it: instead_of that meal, or "none" when the family says they also eat that meal.
  A box a child eats in place of a meal is kind "custom", instead_of that meal, its days the school days: a school tiffin or lunch box is instead_of Lunch, unless the family calls it a breakfast box (instead_of Breakfast); a box packed with the home meal's own dish is such a box too. A snack box the child has besides a lunch at home has no instead_of.
  home_meal: on a custom meal with instead_of, always: what it has of the main meal it is in place of, from the family's words. "as_made": that meal as it is cooked at home, the whole plate ("the same as ours", "whatever is cooked that morning"). "a_part": one part of that meal with food of its own; home_part: the family's words for that part ("dal", "the curry"). "none": only food of its own, nothing of that meal.
  extras: true on an add-on that is food the person has beside the home meal, the home meal still theirs ("I take 4 eggs and some salad with my lunch": "<person>'s lunch box", addon_of Lunch, extras true, days the days they carry it). Left out otherwise. An extras add-on's carrying days are its own days, never weekday_lunch: the days the family says they carry it, else their weekdays away (household.weekly). A box that is the home meal as made with something more of its own ("for breakfast he takes whatever we make, with a fruit and soaked almonds") is such an extras add-on of that meal ("<person>'s breakfast box", addon_of Breakfast, extras true), never a meal in place of it; with nothing more ("he just takes what we make") it is no slot at all.
  A dish made for someone only on the days they don't like the family's dish ("when he doesn't like what we made, like upma, we make him pancakes") is no add-on: the rules read writes it as a swap.
  quote: the family's words that name a custom or add-on meal (one the family never named is no slot).
- cook: the paid cook, or null. name: only the name the family gives her (never "cook" or another role word); left out when none is said. days. visits: each time they come, with the meals that visit makes; at: "HH:MM" 24-hour only when a clock time is said, left out for "morning" or "twice a day". limits_words: the cook's time or skill limits in the family's words. quote: the family's latest words about the cook's days or times.
- family_cooks: on days the cook does not come, who of the family cooks ({ person, days, quote }), only when said.
- apps: the grocery app (main) and the one used when something is missing (fallback), as the family names them.
- subscriptions: what comes on a subscription: { item, source, note }.
- weekday_lunch: for someone away on weekdays (household.weekly), where they have lunch when the replies say it: away (eats out or at work), carries (takes lunch from home), home. Only from the family's words.
- lunch_unclear: the people away on weekdays whose weekday lunch neither household.weekly nor the replies tell.
- names: household.people may list someone by a role in place of a name ("spouse", "kid", "parents"): each name the replies use for that person ("Kavu goes to office" said of the speaker's spouse, the one child named, "my dad" for "parents"), { name, household_person: the entry as listed, quote }. Only when the words make it clear; the other parts then write the name. A name in a garbled line, said of no one (a voice note's stray word), is none.
Food rules and dishes are not this part: other readers write them.
${MISSING_LINE}`;
const HOME_EXAMPLE = `gives slots [{ Breakfast, main }, { Lunch, main, skip_days [{ Sun, eaten_out }], quote "Sunday we go to my in-laws for lunch" }, { Dinner, main, skip_days [{ Sun, ordered_in }], quote "dinner we order from Zomato" }, { "Tara's tiffin", custom, instead_of Lunch, home_meal none, usual_people [Tara], days Mon..Fri, quote "Mon-Fri, sandwiches or poha" }, { "Evening snack", custom, after Lunch, quote "We all have a snack at 5" (said for everyone: no usual_people) }, { "Lalitha's breakfast", addon, addon_of Breakfast, usual_people [Lalitha], quote "Paati has her own ragi porridge" }] (no add-on for Kavya: her ragi dosa is shared; none for Tara: same dinner), cook { name "Savita", days Mon..Fri, visits [{ at "08:30", meals [Breakfast, Lunch] }, { at "17:00", meals [Dinner] }], quote "Savita comes at 8:30 actually" }, family_cooks [{ person "Kavya", days [Sat], quote "Saturday Kavu cooks everything" }] (who cooks on Sunday was not said: left out), apps { main "Blinkit" }, subscriptions [{ milk, Country Delight, every morning }], lunch_unclear ["Rahul"] (at the office on weekdays, his lunch never said; Tara has her tiffin).
And "Q: The children's lunch, or their school tiffin? A: Snack box Monday to Friday: sandwiches, pasta or chivda, and fruit. Lunch at home after school, same as ours." with "Q: Rahul's lunch? A: He takes roti sabzi from home" gives the slot { "Snack box", custom, after Breakfast, usual_people [Tara], days Mon..Fri, quote "Snack box Monday to Friday" } (the children's box: Tara is the child; no instead_of: lunch is at home) and weekday_lunch [{ person "Rahul", lunch carries, quote "He takes roti sabzi from home" }], no slot for Rahul: he carries the home lunch.`;

const RULES_SCHEMA = {
  type: "object", required: ["rules"],
  properties: {
    rules: { type: "array", items: { type: "object", required: ["hard", "what", "quote"], properties: {
      hard: { type: "boolean" }, what: { type: "string", enum: [...RULE_WHATS] }, who: STR, slots: STRS, days: DAYS, items: STRS, to: STR,
      frequency: STR, per_meal: { type: "number" }, fast: { type: "string", enum: [...FAST_KINDS] }, fasting_food: STRS, when_present: STRS, quote: STR } } },
    unplaced: { type: "array", items: { type: "object", required: ["text", "quote"], properties: { text: STR, quote: STR } } },
    stopped: { type: "array", items: { type: "object", required: ["items", "quote"], properties: { who: STR, items: STRS, quote: STR } } },
  },
};
const RULES_PART = `Write this part: the family's food rules, one per thing they said: what must or must not be eaten. What someone usually eats is no rule (another reader writes dishes).
Rules are said in any reply, the meals' answers too ("same dinner, just less spicy for her").
- what is one of: veg { who? } (vegetarian: no meat or fish; eggs are their own rule) | egg { who? } (eats eggs, no meat or fish) | no_eggs { who? } (no eggs: "pure veg, no eggs" is two rules, veg and no_eggs; so is vegetarian said with no eggs in the same sentence or reply: "she's vegetarian and won't touch eggs", "pure veg") | avoid { items, who?, days?, slots? } (no dish with these) | only { who, items, slots? } | swap { who, items, to } (who has "to" in place of items) | require { items, slots, who? } (one of items at those meals) | fasting { who, days, slots, fast, fasting_food? } (fast "total": they eat nothing at those meals ("till evening", "nothing till dinner", nirjala, "skips lunch"; "till sunset" is slots [Breakfast, Lunch]); fast "food": a vrat or upvas on fasting food (Navratri, Ekadashi, "only fruit"), fasting_food the foods they named, left out when none were; unclear: "fasts till <time>" is total, a festival or vrat is food; what they eat after a total fast ("then a light dinner") is a soft note at that meal) | cap { per_meal, slots?, days? } (at most per_meal dishes to cook in a meal: a cook's time limit; a cook short of time with a number of dishes is cap { per_meal: the larger number said, slots: that visit's meals }, "3-4 dishes in the morning" is per_meal 4 with slots the morning visit's meals and days the cook's days; a number said of one meal of the visit counts that meal alone: "she does breakfast and maybe two lunch dishes" is per_meal 2, slots [Lunch]; never a dish she won't make) | note { who? } (anything else, kept in the family's words: "less oil", "less spicy for the child", "high protein").
- An egg exception to a vegetarian house ("vegetarian, eggs okay for Tara") is veg for the house, egg for each person named, and no_eggs for every other person at home, one rule each.
- hard: true for what holds at every meal: allergies, vegetarian, eggs, no eggs, avoid, only, fasts, caps, "no sugar", "never". A note is never hard. false for a wish said loosely ("X is good for her", "better", "more fruit", "try to", "sometimes"; never a swap tied to another dish being made, below): give it frequency: usually (most days) | sometimes (a few times a week; any "good for" / "better" / "try to") | rarely | "<n>/week" when they gave a number. A hard rule never has a frequency. "No sugar" / "no sweets" is always hard avoid ["sugar"]. "Less X" is a note, never avoid.
- items: tags, lower case with underscores: a plain food or a dish kind ("mushroom", "chicken", "paneer", "rice", "roti") or one of egg, meat, fish, onion_garlic, nuts, peanut, sugar, white_rice, dairy, root_veg, millet. "No nuts" is nuts (peanuts too); peanut only when peanuts alone are named. "No rice at night" is avoid ["rice"] at slots ["Dinner"]: every rice; white_rice only when white rice alone is named. Meat on some days only ("chicken only on weekends") is avoid ["meat", "fish"] on the other days, one rule for each person it is said of (left out when said of the whole house).
- who: one person's name (household.people), left out for the whole house. days left out for every day; slots are meal names (Breakfast, Lunch, Dinner, "<child>'s tiffin", "Evening snack", "<person>'s <meal>"), left out for every meal.
- A "he" or "she" is the person the replies name for that same food. Words saying the others eat it give nobody else the rule, and there is never a rule against a food the replies say that person eats.
- One person's own portion of a bread or rice the others have too ("two phulkas at night") is a soft note for them at that meal. A staple named for one person at a meal that differs from the others' (their bread or rice where the rest have another) is a hard swap for that person at that meal, from the others' staple to theirs; the others' staple is the meal's own, no rule for them. "Lalitha has ragi mudde, not the rice, at lunch" is { hard, swap, who "Lalitha", items ["rice"], to "ragi mudde", slots ["Lunch"] }.
- A swap tied to another dish being made (the person has their own dish on the days that dish is made) is hard: items [that dish], to their dish, slots [that dish's meal]. A frequency word said with it tells how often that dish comes, never a soft swap. "Tara gets jeera rice whenever there is puliyogare" is { hard, swap, who "Tara", items ["puliyogare"], to "jeera rice", slots ["Lunch"] }.
- An allergy is a hard avoid for that person, quoting the words that say allergy. When the family says the whole kitchen goes without it ("everything at home is without it", "we don't use it at all"), add a hard avoid with no who, quoting those words; "only his food" or "he has his own food" adds nothing.
- when_present: a rule that holds only while someone is at home with them, often a visitor ("no eggs when my parents are here", "no onion when Paati stays"): the names of those people as the family calls them (["Amma", "Appa"]); left out for a rule that always holds.
- How often they have a dish or meal ("rice maybe once a week", "pasta once in two weeks") is no rule: another reader writes it. A person's small extra on their own plate ("a little extra ghee on her chapati") is a soft note for them with no frequency, never a dish to plan. "No need to plan anything special" adds nothing. "One sabzi is enough at lunch" is { hard, cap, per_meal 1, items ["sabzi"], slots [Lunch] }: one of that food at that meal, never a cook's limit.
- unplaced: a food wish that is no rule and no dish, cook or shopping matter: { text, quote }. Usually none.
- stopped: a rule the family now says no longer holds ("we eat eggs again", "she can have nuts now", "no need to keep onion off"): { who?, items, quote }. A new rule beside an old one ("no eggs from next friday" beside "no eggs when my parents are here") stops nothing.
${MISSING_LINE}`;
/** The swaps read (owner, 29 Nov: "rules missing is a crime"): one person's own food in place of the family's, read on its own,
 *  one reply at a time (its question and that reply). In the whole rules read a swap said inside a long reply about the meals
 *  (eval h19: the father's own bread at dinner, the child's own breakfast on the days of one dish) was left out in most reads,
 *  and read on the whole chat still in half; one reply at a time it is read nearly every time. */
const SWAPS_SCHEMA = {
  type: "object", required: ["swaps"],
  properties: { swaps: { type: "array", items: { type: "object", required: ["who", "items", "to", "quote"], properties: {
    who: STR, items: STRS, to: STR, slots: STRS, days: DAYS, quote: STR } } } },
};
const SWAPS_PART = `Write this part: only the swaps, each food one person at home has in place of the family's. Another reader writes every other food rule, and the dishes are another reader's.
A swap is { who, items, to, slots?, days?, quote }: who has "to" in place of items, at those meals. There are three:
- Their own bread or rice where the others at that meal have another, told alone or as each person's bread in turn: items the others' staple as a tag (roti, rice, dosa), to theirs, slots that meal.
- Their own dish on the days another dish is made: a dish named for them only for the days the family has some dish ("whenever there is X", "on days we cook X", "if it is X"), said with "too" or "as well" or not: items [that dish], to their dish, slots [that dish's meal]. The planner then gives them theirs on those days.
- Something else made for them when they do not like the family's dish: items the dishes they named, to what they get, slots the meals they named.
No swap: how many of the meal's own bread or rice someone takes; a dish they have that the others have too; their own dish every day beside the family's (another reader's); a wish ("better for her"); a food they never eat (another rule).
who: one name from household.people; a "he" or "she" is the person the replies name for that same food. items: tags, lower case with underscores ("roti", "rice", "pongal", "karela"). to: their food in the family's words. slots: meal names (Breakfast, Lunch, Dinner, "<child>'s tiffin", "<person>'s <meal>"), left out for every meal; days left out for every day.
${MISSING_LINE}`;
const SWAPS_EXAMPLE = `gives swaps [] (Paati's phulkas are the dinner's own bread, her ragi porridge is her own every day: no swap).
And "A: at night Paati takes two thepla, Kavu takes two phulkas and I take three" gives swaps [{ who "Lalitha", items ["roti"], to "thepla", slots ["Dinner"], quote "Paati takes two thepla" }]: nothing for Kavya or Rahul.
And "A: Lalitha has ragi mudde, not the rice, at lunch." gives [{ who "Lalitha", items ["rice"], to "ragi mudde", slots ["Lunch"], quote "Lalitha has ragi mudde, not the rice, at lunch" }].
And "A: Tara takes her breakfast to school, what we cook at home. Some days if we cook pongal, she takes a cheese toast as well. Other days it is idli or dosa like us." gives [{ who "Tara", items ["pongal"], to "cheese toast", slots ["Breakfast"], quote "Some days if we cook pongal, she takes a cheese toast as well" }]: on pongal days she has her toast.
And "A: some days when Tara doesn't like the dinner we made (lauki, karela) we make her a dosa or curd rice" gives [{ who "Tara", items ["lauki", "karela"], to "dosa or curd rice", slots ["Dinner"], quote "when Tara doesn't like the dinner we made (lauki, karela) we make her a dosa or curd rice" }].`;
const RULES_EXAMPLE = `gives rules [{ hard, egg, quote "eggs fine but no meat" }, { hard, veg, who "Lalitha", quote "Amma is pure veg" }, { hard, no_eggs, who "Lalitha", quote "Amma is pure veg, no eggs" }, { hard, avoid, who "Lalitha", items ["onion_garlic"], quote "she doesn't eat onion or garlic" }, { hard, fasting, who "Lalitha", days [Sat], slots [Breakfast, Lunch], fast "food", fasting_food ["fruit"], quote "fasts on Saturdays till sunset, only fruit" }, { hard, fasting, who "Appa", days [Thu], slots [Breakfast, Lunch], fast "total", quote "Appa fasts on Thursdays till evening, then a light dinner" }, { soft, note, who "Appa", days [Thu], slots [Dinner], quote "then a light dinner" }, { hard, fasting, who "Lalitha", fast "food", quote "Navratri vrat" }, { soft, swap, who "Lalitha", items ["white_rice"], to "brown rice", frequency "sometimes", quote "Brown rice is better for her" }, { soft, note, who "Lalitha", quote "less oil" }, { hard, avoid, who "Lalitha", items ["rice"], slots ["Dinner"], quote "no rice" }, { soft, note, who "Lalitha", slots ["Dinner"], quote "Paati has just two phulkas at night" }, { hard, avoid, items ["peanut"], slots ["Tara's tiffin"], quote "no peanuts" }, { soft, note, who "Tara", quote "just less spicy" }].
And "A: Kavu is vegetarian. She won't touch eggs either." gives [{ hard, veg, who "Kavya", quote "Kavu is vegetarian" }, { hard, no_eggs, who "Kavya", quote "She won't touch eggs either" }]: both, every time.
And "A: Vegetarian. Eggs okay for Tara and Rahul." gives [{ hard, veg, quote "Vegetarian" }, { hard, egg, who "Tara", quote "Eggs okay for Tara and Rahul" }, { hard, egg, who "Rahul", quote "Eggs okay for Tara and Rahul" }, { hard, no_eggs, who "Kavya", quote "Eggs okay for Tara and Rahul" }, { hard, no_eggs, who "Lalitha", quote "Eggs okay for Tara and Rahul" }] (Kavya and Lalitha are not named for eggs: no eggs for them).
And "A: Tara is allergic to sesame" with "Q: Do you cook everything without sesame, or only Tara's food? A: We don't use sesame at home at all" gives [{ hard, avoid, who "Tara", items ["sesame"], quote "Tara is allergic to sesame" }, { hard, avoid, items ["sesame"], quote "We don't use sesame at home at all" } (the whole house: no who)]; had they said "only her food", only the first.`;

/** Short rows, the fewest tokens per item: the dishes are the longest answer. */
const DISHES_SCHEMA = { type: "object", required: ["library"], properties: {
  library: { type: "array", items: { type: "array", items: STR } },
  links: { type: "array", items: { type: "array", items: STR } } } };
const DISHES_PART = `Write this part: the family's own dishes, from their answers (the past week's meals, a child's tiffin, what someone has for a meal). No everyday tea or coffee; a drink someone has as part of a meal is a dish of that meal ("a glass of milk at night" for one person's dinner, buttermilk with lunch). What comes on a subscription or delivery (milk from a dairy every morning) is shopping, never a dish. How often they have each is not this part: another reader writes it.
- library: each dish the family eats, one row per dish and meal: [name, slot, quote].
  name: plain ("Idli", "Rajma chawal"); keep a quantity in the name when said with it ("4 eggs"). A meal told as its parts ("rice, dal, a dry sabzi, curd") is each part a dish; "sambar or dal" is two dishes.
  slot: the meal it is eaten at. A reply is about the meal its question asks for: a breakfast answer is Breakfast, also when said of a child. A line about the family's food in general that names no meal ("mostly roti sabzi, rice once a week, uttapam or dosa every week", "we eat North Indian") answers no one meal, even right after a meal's question: write its dishes only at a meal its own words make sure, else leave them out. A child's tiffin ("<child>'s tiffin", or the family's word for the box) holds only what the family says goes in the tiffin or box. One person's own plate "<person>'s <meal>" ONLY when the family's sentence names that person and a dish made for them at that meal (their own dish, "for Amma", "instead of", or one only they have most days: "Appa has ragi dosa or oats most days" is Appa's breakfast). A dish someone has that the others have too ("too", "also") stays on the shared meal.
  quote: the family's words naming the dish.
- links: a box or meal that has the home meal's own dish: [slot, from_meal, kind_words, quote]. from_meal: the meal whose dish it has (Breakfast, Lunch, Dinner); kind_words: the family's words for the part it takes ("sabzi"), or "" when it has that whole meal as it is made.
- A box with the home meal's dish names a link, not a dish: the home meal's dish is no dish of the box's, its other dishes are.
- A box that has a home meal as it is made is a link to that meal with kind_words "", never its dishes; a box dish named with a part of a home meal is the box's own dish and a link of that part: the part's words are never in its dish name.
- A filling or stuffing said with a dish makes a dish of its own, named by the filling and the dish, one row for each filling at the meal it is said for: "kozhukattai stuffed with jaggery or with sesame" is Jaggery kozhukattai, Sesame kozhukattai.
- A dish someone has in place of another (their own dish on the days another is made, or their own staple where the others have another) is their rule's (a swap), never a dish of the meal.
- A meal the person has beside the home meal is their add-on's ("<person>'s lunch box": what they take with the home lunch), never the shared meal's.
${MISSING_LINE} A list \`meals\`, when given, is the family's meals as read: a dish said for one of them is written at that meal, never at another.`;
const DISHES_EXAMPLE = `gives library [["Sandwich", "Tara's tiffin", "sandwiches or poha"], ["Poha", "Tara's tiffin", "sandwiches or poha"], ["Rice", "Lunch", "Most days rice"], ["Rasam", "Lunch", "rasam or dal"], ["Dal", "Lunch", "rasam or dal"], ["Poriyal", "Lunch", "a poriyal"], ["Curd", "Lunch", "curd"], ["Pulao", "Lunch", "Pulao twice"], ["Puri", "Lunch", "puri on Sundays"], ["Lemon rice", "Lunch", "Lemon rice every Friday"], ["Salad", "Lunch", "Salad every day"], ["Idli", "Breakfast", "usually idli or dosa"], ["Dosa", "Breakfast", "usually idli or dosa"], ["Upma", "Breakfast", "upma once"], ["Bread toast", "Breakfast", "bread toast on busy days"], ["Ragi dosa", "Breakfast", "Kavu has ragi dosa too"] (the others have it too: shared), ["Ragi porridge", "Lalitha's breakfast", "Paati has her own ragi porridge"]].
And "Kavu and I carry chapati sabzi to office, Paati has rice, dal and curd at home" (one lunch, cooked once, for different people) gives library [["Chapati", "Lunch", "chapati sabzi"], ["Sabzi", "Lunch", "chapati sabzi"], ["Rice", "Lunch", "rice, dal and curd"], ["Dal", "Lunch", "rice, dal and curd"], ["Curd", "Lunch", "rice, dal and curd"]].
And "Tara's tiffin takes whatever dal is in our lunch, with two phulkas. Rahul adds a bowl of sprouts to the home lunch he carries." gives library [["Phulka", "Tara's tiffin", "with two phulkas"], ["Sprouts", "Rahul's lunch box", "a bowl of sprouts"]], links [["Tara's tiffin", "Lunch", "dal", "whatever dal is in our lunch"]]: the dal is the home lunch's, no dish of the tiffin.
And "Rahul takes his dinner to the night shift on Tuesdays, whatever is cooked that night, as it is." gives links [["Rahul's dinner box", "Dinner", "", "whatever is cooked that night, as it is"]] and no library row for the box: it is the dinner, whatever that is each night.`;

const OFTEN_SCHEMA = { type: "object", required: ["often"], properties: { often: { type: "array", items: { type: "array", items: STR } } } };
const OFTEN_PART = `Write this part: how often the family has a dish, or the weekdays they have it, for every dish whose own words say so. Another reader lists the dishes: leave out a dish with no such words.
- often: one row per such dish and meal: [name, slot, quote, often, frequency, days].
  name, slot: the dish ("Lemon rice") and the meal it is eaten at (Breakfast, Lunch, Dinner, "<child>'s tiffin", "<person>'s <meal>"). quote: the family's words naming the dish.
  often: the family's exact words, copied from the same sentence, that say how often or on which weekdays they have THIS one dish ("twice", "on Sundays", "every Friday", "most nights", "every day"; "sometimes appam", "bread toast on busy days", "pasta if it's late", "khichdi when someone is unwell" are about that one dish: sometimes). A variant said with a frequency word (a filling, topping or side the dish has only "sometimes") is its own dish with those words, one row per variant; the plain dish has none. A dish told in any reply has its row, at the meal it is eaten. A count or weekdays said over two dishes, the one or the other ("chole or kadhi twice a week") or one eaten with the other ("puri with aloo on Sundays"), are both dishes': a row for each, with the same often and quote. Other words said over a list or a whole meal are about none of its dishes alone, so give no row for them: "usually idli or dosa", "sometimes pesarattu or upma", "most days rice, dal and a sabzi", "sambar or rasam with rice most days", "that's our usual", "mostly", "on weekdays it's poha or upma". The meal's own days (a tiffin's school days, the days the cook comes) are no dish's days. A count of the dish itself ("two phulkas") is not how often. A dish joined to a list with its own words, at any meal and for anyone ("upma or poha, and an apple every day", "his own dinner of roti or rice, and buttermilk every night"), has them: the apple and the buttermilk every day, the others none.
  frequency: from often: daily (every day), usually (most days, most nights), sometimes (sometimes, "when she's unwell", "on busy days", now and then), rarely (once in a while), fortnightly (once every two weeks), monthly (once a month), "<n>/week" for a count ("twice": "2/week", "once": "1/week"), else "". A count said over the one or the other of two dishes is shared between them, rounded up: "chole or kadhi twice a week" is "1/week" each, "once" over the two is "1/week" each, "four times a week" over the two is "2/week" each. Two dishes eaten together as one meal each keep the whole count ("chapati and a kurma twice a week": "2/week" each).
  A dish said with weekdays and a frequency word keeps both: its frequency and its days, often the words that say them.
  days: from often: the weekdays the dish is tied to every week ("every Friday": "Fri"; "puri at the weekend": "Sat, Sun"; "on Sunday mornings": "Sun"), else "". Days said over two dishes are each one's days. A list of what was eaten on which day last week is no days. A dish told only as one day's meal ("yesterday we had omelet") has no row. How often said of a dish later ("we rarely have pasta, maybe once in two weeks") is that dish's row, with those words.`;
const OFTEN_EXAMPLE = `gives often [["Pulao", "Lunch", "Pulao twice", "twice", "2/week", ""], ["Puri", "Lunch", "puri on Sundays", "on Sundays", "", "Sun"], ["Lemon rice", "Lunch", "Lemon rice every Friday", "every Friday", "", "Fri"], ["Salad", "Lunch", "Salad every day", "every day", "daily", ""], ["Upma", "Breakfast", "upma once", "once", "1/week", ""], ["Bread toast", "Breakfast", "bread toast on busy days", "on busy days", "sometimes", ""]]]. No row for rice, rasam, dal, poriyal or curd ("Most days" is said of the whole plate), none for idli or dosa ("usually" is said of the list, and is no count or day), none for the tiffin's dishes (Mon-Fri are the tiffin's days), none for the phulkas ("two" is how many).
And "Dinner is roti, dal and a sabzi most nights, chole or kadhi twice a week. Puttu with kadala curry on Sunday mornings." gives often [["Chole", "Dinner", "chole or kadhi twice a week", "twice a week", "1/week", ""], ["Kadhi", "Dinner", "chole or kadhi twice a week", "twice a week", "1/week", ""], ["Puttu", "Breakfast", "Puttu with kadala curry on Sunday mornings", "on Sunday mornings", "", "Sun"], ["Kadala curry", "Breakfast", "Puttu with kadala curry on Sunday mornings", "on Sunday mornings", "", "Sun"]]: twice between chole and kadhi is once each; both Sunday dishes keep Sun. No row for roti, dal or sabzi ("most nights" is said of the whole plate).
And "Uttapam, now and then with onion on top" gives often [["Onion uttapam", "Breakfast", "now and then with onion on top", "now and then", "sometimes", ""]]: the variant has the words, the plain uttapam none.
And "Kheer some Sundays" gives often [["Kheer", "Lunch", "Kheer some Sundays", "some Sundays", "sometimes", "Sun"]]: both the frequency and the day.`;

/** The meals read (design 06): each meal as its categories, the dishes named in each, and how often. */
const MEALS_SCHEMA = { type: "object", required: ["meals"], properties: { meals: { type: "array", items: { type: "object", required: ["slot", "plate", "quote"], properties: {
  slot: STR, plate: { type: "array", items: { type: "object", required: ["kind"], properties: { kind: STR, sub: STR, dishes: STRS, words: STR } } },
  often: STR, frequency: STR, days: DAYS, quote: STR } } } } };
const MEALS_PART = `Write this part: the meals the family eats, each as the categories of food on its plate. First the kinds of food at each meal, then the dishes they named in each.
- meals: one row per complete meal they eat at a slot (Breakfast, Lunch, Dinner, "<person>'s <meal>" for one person's own plate, a box with food of its own): { slot, plate, often, frequency, days, quote }.
  plate: the categories of that one meal, each { kind, sub, dishes, words }: kind and sub copied exactly from the catalog below; dishes: the family's own dishes in it, as they named them ("Dosa", "Uttapam"); words: their words for it.
- A list of single dishes for a meal is a list of options: one row each ("idli, poha or upma" is three breakfasts). Options of one category are one row with those dishes ("dosa or uttapam": Dosa with dishes Dosa, Uttapam).
- "X and Y", "X with Y" or "X Y" inside one meal is one plate ("roti and sabzi", "chapati with dal"); a meal told as its parts ("rice, sambar, a poriyal, curd") is one plate of all of them. "Roti with dal or sabzi" is two plates, each with the roti. A curry or dal said alone in a list of options goes on the plate of the bread or rice it is eaten with, never on every plate.
- A category word ("some sabzi", "egg dishes", "upma type things") is that category with no dishes, its words kept: never a dish, never a question.
- One plate or options: judge it from their words. A plate they describe keeps all its parts, however many: "full thali: dal, kadhi or shaak, rotli, rice" is [Dal, Kadhi, Roti, Rice] and [Dal, Sabzi, Roti, Rice]; "rice, sambar, rasam, poriyal, curd" is one plate of all five. Words that list options split, one row each: "paratha, roti sabzi, dal, pasta or dosa" is [Paratha], [Roti, Sabzi, Dal], [Pasta], [Dosa]. Two dishes that are each a meal by themselves (dosa, poha, pasta, khichdi) are never one plate. A part had only on some days is a row of its own with those days ("farsan on weekends": the thali with the farsan, days Sat, Sun).
- One day's meal ("yesterday lunch we had mixed veg sabji and roti", "for dinner we had pasta") is an example of that day, never how often: a row of its own with no often, and never its dish on a usual plate. "Usually / mostly / generally roti and sabzi" is the meal's shape: its categories, no dish of them. A part said to come every day or most days with a plate ("dal almost every day whenever we have roti and sabzi") is on that plate only, never on a dish that is a meal by itself (no dal with pasta). A side said of one dish ("garlic bread with pasta") is a part of that dish's plate only, never a meal of its own. "One sabzi is enough at lunch" is the plate's one sabzi, no other main beside it.
- often: the family's words for how often they have THIS meal ("usually", "sometimes", "twice a week", "on Sundays"); frequency from them: daily, usually, sometimes, rarely, fortnightly ("once every two weeks"), monthly ("once a month"), "<n>/week" ("every week", "once a week": "1/week"; "twice a week": "2/week"), else "". "Usually A, sometimes B" is A usually, B sometimes; a word said over a list is each of its meals'. days: the weekdays it is tied to, else [].
- Rice or roti alone is no meal of the family's: it goes on the plates it is eaten with. Said with how often of its own ("rice maybe once a week"), it is a meal of its own at one meal: the rice or roti with what it is eaten with ([Rice, Dal]), with that frequency.
- One common menu: a person's own row only for what is made for them and not the others ("Paati has her own ragi porridge"); what someone has that the others have too is the family's.
- A meal said of one person, on some days or an occasion, is that person's own row ("<person>'s <meal>", its days when said), never a meal of the family's: "when the little one is tired we give him curd rice" is the little one's dinner ("<their name>'s dinner") of curd rice, sometimes; "grandpa's thursday fast, at night something light like upma or khichdi" is Grandpa's dinner on Thursdays, upma or khichdi.
- A box or tiffin with the family's meal ("same as ours", "the usual") has no row: it takes that meal. A row for a box only when its own food is told.
- quote: the family's words for that meal.
- Each reply is read for what it adds: "we also have X" adds X's meals; it changes no other meal.
The catalog (kind [the meals it is had at]: its sub-kinds):
${catalogLines().join("\n")}
${MISSING_LINE}`;
const MEALS_EXAMPLE = `gives meals [{ Breakfast, plate [{ Idli, dishes [Idli], words "idli" }, { Chutney, words "chutney" }], frequency usually, often "usually", quote "usually idli with chutney or dosa" }, { Breakfast, plate [{ Dosa, dishes [Dosa], words "dosa" }], frequency usually, often "usually", quote "usually idli with chutney or dosa" }, { Breakfast, plate [{ Upma, dishes [Upma] }], frequency "1/week", often "once", quote "upma once" }, { Breakfast, plate [{ Toast, dishes [Bread toast] }], frequency sometimes, often "on busy days", quote "bread toast on busy days" }, { Lunch, plate [{ Rice }, { Rice curry, sub Rasam, dishes [Rasam] }, { Sabzi, sub "Poriyal/Thoran", words "a poriyal" }, { Curd }], frequency usually, often "Most days", quote "Most days rice, rasam or dal, a poriyal, curd" }, { Lunch, plate [{ Rice }, { Dal, words "dal" }, { Sabzi, sub "Poriyal/Thoran", words "a poriyal" }, { Curd }], frequency usually, often "Most days", quote "Most days rice, rasam or dal, a poriyal, curd" }, { Lunch, plate [{ Pulao, dishes [Pulao] }], frequency "2/week", often "twice", quote "Pulao twice" }, { "Lalitha's breakfast", plate [{ Porridge, dishes [Ragi porridge] }], quote "Paati has her own ragi porridge" }, { "Tara's tiffin", plate [{ Sandwich, dishes [Sandwich] }], quote "sandwiches or poha" }, { "Tara's tiffin", plate [{ Poha, dishes [Poha] }], quote "sandwiches or poha" }] (Kavu's ragi dosa is the family's: the others have it too).
And "Dinner is mostly phulka and a sabzi, and khichdi, pav bhaji or some egg dish now and then" gives [{ Dinner, plate [{ Roti, dishes [Phulka] }, { Sabzi, words "a sabzi" }], frequency usually, often "mostly" }, { Dinner, plate [{ Khichdi, dishes [Khichdi] }], frequency sometimes, often "now and then" }, { Dinner, plate [{ Pav meal, sub "Pav bhaji", dishes [Pav bhaji] }], frequency sometimes }, { Dinner, plate [{ Egg, words "some egg dish" }], frequency sometimes }] (a category word: no dishes). And "mostly chapati and sabzi, rice once a week, idli or dosa every week" (no meal named) gives [{ Lunch, plate [{ Roti, dishes [Chapati] }, { Sabzi, words "sabzi" }], frequency usually, often "mostly" }, { Dinner, the same plate, frequency usually }, { Lunch, plate [{ Rice }, { Dal }], frequency "1/week", often "once a week" }, { Breakfast, plate [{ Idli, dishes [Idli] }], frequency "1/week", often "every week" }, { Breakfast, plate [{ Dosa, dishes [Dosa] }], frequency "1/week", often "every week" }]: each keeps its own how often. Then "we also have methi thepla in the morning" adds [{ Breakfast, plate [{ Thepla, dishes [Methi thepla] }] }] and changes no other meal.`;

const systemOf = (part: string, example: string) => `${COMMON}\n\n${part}\n\n${EXAMPLE}\n${example}\n${NOT_THE_EXAMPLE}`;

/** The five readers. `need`: the setup fails without this part; the dishes, how often and the meals may come back empty (said,
 *  not saved). The meals read reads on best (owner 27 Nov: performance first): it decides each meal's plate.
 *  `tier`: the dishes read copies the family's words out, so it reads on fast (no reasoning): on balanced its reasoning ran into
 *  the token cap and cut the JSON off, twice in some setups (eval 2026-11-25: 3–11 s on fast vs 18–146 s, 94% vs 78% overall). */
export const SETUP_PARTS = [
  { id: "home", tier: "balanced", task: "setup", purpose: "setup: the home", system: systemOf(HOME_PART, HOME_EXAMPLE), schema: HOME_SCHEMA, maxTokens: READ_MAX_TOKENS, need: true },
  { id: "rules", tier: "balanced", task: "setup", purpose: "setup: the food rules", system: systemOf(RULES_PART, RULES_EXAMPLE), schema: RULES_SCHEMA, maxTokens: READ_MAX_TOKENS, need: true },
  { id: "dishes", tier: "balanced", task: "setup", purpose: "setup: the dishes", system: systemOf(DISHES_PART, DISHES_EXAMPLE), schema: DISHES_SCHEMA, maxTokens: READ_MAX_TOKENS, need: false },
  { id: "often", tier: "balanced", task: "setup", purpose: "setup: how often each dish", system: systemOf(OFTEN_PART, OFTEN_EXAMPLE), schema: OFTEN_SCHEMA, maxTokens: READ_MAX_TOKENS, need: false },
  { id: "meals", tier: "best", task: "setup", purpose: "setup: the meals", system: systemOf(MEALS_PART, MEALS_EXAMPLE), schema: MEALS_SCHEMA, maxTokens: READ_MAX_TOKENS, need: false },
] as const;

/** The swaps read, one call per new reply (beside the five reads): see SWAPS_PART. Not needed: a failed call adds nothing. */
export const SWAPS_READ = { tier: "balanced", task: "setup", purpose: "setup: each person's swaps", system: systemOf(SWAPS_PART, SWAPS_EXAMPLE), schema: SWAPS_SCHEMA, maxTokens: READ_MAX_TOKENS } as const;
/** A reply too short to say a swap ("Zepto", "yes") is not read for one. */
const SWAP_REPLY_MIN_WORDS = 6;
/** The swaps read's transcripts: each reply not read before, with the question it answers, numbered A1 as the read expects. */
export function swapChunks(transcript: string[], before: Set<string> = new Set()): string[] {
  return transcript.flatMap((l, i) => {
    if (!/^A\d*:/i.test(l)) return [];
    const reply = l.replace(/^A\d*:\s*/i, ""), words = plainWords(reply);
    if (!words || before.has(words) || words.split(" ").length < SWAP_REPLY_MIN_WORDS) return [];
    const q = transcript.slice(0, i).reverse().find((x) => /^Q:/i.test(x));
    return [[...(q ? [q] : []), `A1: ${reply}`].join("\n")];
  });
}
/** The rules read's answer with the swaps read's laid on it: a swap the rules read left out is added (hard: each of the three
 *  shapes holds every time); one it read as a note in the same words takes that note's place, and so does a hard one or a
 *  dislike it read for the same person and foods (the swaps read gives its meals). A soft swap of the rules read (a wish,
 *  "better for her") stays. Structure only: by person, foods (their targets) and words. */
export function withSwaps(rules: unknown, swaps: unknown[]): unknown {
  const r = isObject(rules) ? rules : {}, list = arr(r.rules).filter(isObject) as Record<string, unknown>[];
  const lc = (x: unknown) => str(x).toLowerCase().trim();
  const keys = (items: unknown) => uniq(arr(items).map((w) => JSON.stringify(resolveTargets(str(w)))));
  // One swap: the same foods, or one said in the same words (the reads may name its foods a little apart).
  const sameFoods = (a: unknown, b: unknown) => { const x = keys(a), y = keys(b); return x.length === y.length && x.every((k) => y.includes(k)); };
  const sameWords = (a: unknown, b: unknown) => { const x = plainWords(str(a)), y = plainWords(str(b)); return !!x && !!y && (x.includes(y) || y.includes(x)); };
  const out = [...list];
  for (const s of swaps.flatMap((j) => arr(isObject(j) ? j.swaps : null)).filter(isObject) as Record<string, unknown>[]) {
    if (!str(s.who) || !arr(s.items).length || !str(s.to) || !str(s.quote)) continue;
    const swap = { hard: true, what: "swap", who: s.who, items: s.items, to: s.to, ...(arr(s.slots).length ? { slots: s.slots } : {}), ...(arr(s.days).length ? { days: s.days } : {}), quote: s.quote };
    const mine = (x: Record<string, unknown>) => lc(x.who) === lc(s.who);
    const one = (x: Record<string, unknown>) => mine(x) && x.what === "swap" && (sameFoods(x.items, s.items) || sameWords(x.quote, s.quote));
    if (out.some((x) => one(x) && x.from_swaps)) continue;
    const had = out.findIndex(one);
    if (had >= 0) {
      const x = out[had];
      if (x.hard === true || saysDislike(str(x.quote))) out.splice(had, 1, { ...swap, from_swaps: true });
      continue;
    }
    const note = out.findIndex((x) => mine(x) && x.what === "note" && sameWords(x.quote, s.quote));
    if (note >= 0) out.splice(note, 1, { ...swap, from_swaps: true });
    else out.push({ ...swap, from_swaps: true });
  }
  return { ...r, rules: out.map(({ from_swaps: _f, ...x }) => x) };
}

export const CONTAINS_SYSTEM = `For each dish, say for each tag whether the dish as usually cooked in an Indian home has it: true or false, for every tag asked, for every dish. Answer as { "<dish name as given>": { "<tag>": true | false } }.
Tags: egg (egg in any form) · meat (chicken, mutton or any meat) · fish (fish or seafood) · onion_garlic (onion or garlic) · nuts (any nut, peanuts too) · peanut (peanuts) · sugar (added sugar, jaggery or honey, or a sweet dish) · white_rice (white rice, or a batter, flour or flakes of it: idli, dosa, poha) · dairy (milk, curd, paneer, ghee, butter, cream) · any other tag: its plain meaning ("millet": made of a millet; "root_veg": potato, carrot, beetroot, radish, yam).
Example: dishes ["Masala dosa", "Fruit salad"], tags ["onion_garlic", "white_rice", "sugar"] gives { "Masala dosa": { "onion_garlic": true, "white_rice": true, "sugar": false }, "Fruit salad": { "onion_garlic": false, "white_rice": false, "sugar": false } }.`;
export const CONTAINS_SCHEMA = { type: "object", additionalProperties: { type: "object", additionalProperties: { type: "boolean" } } };

export const LINT_SYSTEM = `Each dish below comes with the family's words naming it (quote) and their whole reply (line). Read from the line only how often the family has THIS one dish, or the weekdays they have it every week. Answer { "dishes": [{ "name", "often", "frequency", "days" }] }, one entry per dish:
often: the exact words of the line that say it, about this dish, else "". A count or weekdays said over this dish and one other, the one or the other ("chole or kadhi twice a week") or one eaten with the other ("puri with aloo on Sundays"), are this dish's too. Words about another dish of the line, or other words said over a list or a whole meal ("usually idli or dosa", "most days rice, dal and a sabzi", "that's our usual", a tiffin's "Mon-Fri"), are not this dish's: "". A dish joined to a list with its own words ("upma or poha, and an apple every day") has them: the apple every day. A count of something else ("two phulkas") or a list of last week's days is neither.
frequency (from often only): daily (every day) | usually (most days) | sometimes | rarely | fortnightly (once every two weeks) | monthly (once a month) | "<n>/week" for a count ("twice": "2/week"); a count said over the one or the other of two dishes is shared, rounded up ("chole or kadhi twice a week": "1/week"), while two eaten together each keep it ("chapati and a kurma twice a week": "2/week"), else "". days (from often only): weekdays (Mon..Sun) the dish is tied to every week ("on Fridays", "on Sunday mornings": ["Sun"]), else [].`;
const LINT_SCHEMA = { type: "object", required: ["dishes"], properties: { dishes: { type: "array", items: { type: "object", required: ["name"],
  properties: { name: STR, often: STR, frequency: STR, days: DAYS } } } } };

/** The kinds read (fast, one call): where each dish code could not place sits in the dish-kinds catalog. */
export const KINDS_SYSTEM = `Each dish below is one an Indian family named for a meal (breakfast, lunch, dinner; tiffin: a school or office box; snack), with their words for it (words). Place each in the dish-kinds catalog given: one line per kind, "Kind [the meals it is usually had at]: its sub-kinds". Answer { "dishes": [{ "name", "meal", "kind", "sub", "own", "named", "parts" }] }, one entry per dish, name and meal as given.
- kind, sub: the catalog kind the dish is one of, and its sub-kind, copied exactly from the catalog. A vegetable said alone is that vegetable's dry sabzi: kind Sabzi (said with gravy or as a curry: Gravy). A dish no kind holds goes under a nearby kind only when it plays the same part on the plate (a millet flatbread at breakfast with the breakfast flatbreads; savoury oats with Porridge). Otherwise own: true, with no kind or sub: a dish only this family has (a plain boiled or steamed thing had as a meal is its own).
- named: "category" when the family's words mean any dish of a kind or sub-kind ("any dry veg", "a different dosa each time", "some dal or other"); "dish" when they name one dish. A dish's name said alone is a dish.
- parts: for a dish that is rice mixed with a curry or with curd, its two parts as [{ "kind", "sub" }]: the rice and the other. Else leave it out.
- known: a dish that comes with known (its kind and sub-kind, already found) needs only named; copy its kind and sub.
- regional: some words mean different dishes by region; each comes with its meaning in each region. For a dish named with one, read the family's region from their other dishes (family_dishes) and their words, and place it as that region's meaning; a dish named with the word and a vegetable ("carrot curry") is that vegetable's dish of the meaning's kind. Nothing tells the region: the dish's own words decide (said with gravy: Gravy; dry or fried: Sabzi).
Example (another family, not this one): dishes [{ "name": "Tondli", "meal": "lunch", "words": "rice, dal and tondli" }, { "name": "Parwal", "meal": "dinner", "words": "parwal with gravy" }, { "name": "Dry veg", "meal": "dinner", "words": "roti with any dry veg" }, { "name": "Dahi chawal", "meal": "lunch", "words": "dahi chawal when it's hot" }, { "name": "Sambar sadam", "meal": "lunch", "words": "sambar sadam" }, { "name": "Masala oats", "meal": "breakfast", "words": "masala oats" }, { "name": "Steamed sweet potato", "meal": "breakfast", "words": "steamed sweet potato" }, { "name": "Upma", "meal": "lunch", "known": "Upma", "words": "upma when we're rushed" }, { "name": "Dosa", "meal": "lunch", "known": "Dosa", "words": "a different dosa every Saturday" }] gives [{ "Tondli", lunch, kind "Sabzi", sub "Sabzi", named "dish" }, { "Parwal", dinner, kind "Gravy", sub "Curry", named "dish" }, { "Dry veg", dinner, kind "Sabzi", sub "Sabzi", named "category" }, { "Dahi chawal", lunch, kind "Curd", sub "Curd", named "dish", parts [{ "Rice" }, { "Curd" }] }, { "Sambar sadam", lunch, kind "Rice curry", sub "Sambar", named "dish", parts [{ "Rice" }, { "Rice curry", "Sambar" }] }, { "Masala oats", breakfast, kind "Porridge", named "dish" }, { "Steamed sweet potato", breakfast, own true, named "dish" }, { "Upma", lunch, kind "Upma", named "dish" }, { "Dosa", lunch, kind "Dosa", named "category" }]. Another family: family_dishes ["Rice", "Mor kuzhambu", "Curry", "Pachadi", "Carrot curry"], regional curry and pachadi, dishes [{ "name": "Pachadi", "meal": "lunch", "words": "rice with mor kuzhambu, a curry and pachadi, the curd one" }, { "name": "Carrot curry", "meal": "lunch", "words": "curry is mostly carrot curry" }] gives [{ "Pachadi", lunch, kind "Raita", named "category" }, { "Carrot curry", lunch, kind "Sabzi", sub "Poriyal/Thoran", named "dish" }] (mor kuzhambu and the curd pachadi tell a Tamil kitchen).`;
const KINDS_SCHEMA = { type: "object", required: ["dishes"], properties: { dishes: { type: "array", items: { type: "object", required: ["name"], properties: {
  name: STR, meal: STR, kind: STR, sub: STR, own: { type: "boolean" }, named: { type: "string", enum: ["dish", "category"] },
  parts: { type: "array", items: { type: "object", required: ["kind"], properties: { kind: STR, sub: STR } } } } } } } };

/** Every prompt the setup sends, for the checks on model-facing text. */
export const SETUP_SYSTEM = [...SETUP_PARTS.map((p) => p.system), CONTAINS_SYSTEM, LINT_SYSTEM, KINDS_SYSTEM].join("\n\n");

/** The question when no dish of theirs could be read: the plan needs their own dishes to start from. */
/** Did no reader place a food of theirs, now or before: no dish, no meal with a part, no meal saved with a plate. */
export const noDishesRead = (read: Pick<SetupRead, "library" | "meals">, saved: Pick<Saved, "library" | "state">): boolean =>
  !read.library.length && !read.meals.some((m) => m.parts.length) && !saved.library.length && !Object.values(saved.state?.meals ?? {}).some(Boolean);
/** Do the family's lines speak of their meals (a meal's name: "for lunch we generally have..."), so a dish read that placed
 *  nothing missed them. A headache ("ordering groceries on time ... soaking dal") is no meals told: the rounds ask them. */
export const talksOfMeals = (lines: readonly string[]): boolean => lines.some((l) => /\b(?:breakfast|lunch|dinner|tiffin|lunch box|snack)\b/.test(plainWords(l)));
export const DISHES_ASK = "I couldn't read your dishes from that. What do you usually have for breakfast, lunch and dinner? A few dishes for each is enough.";

/** The whole setup's wall clock: under Flock's wait for the op (3 min). A second try starts only with RETRY_FLOOR_MS left. */
export const SETUP_BUDGET_MS = 150_000;
const RETRY_FLOOR_MS = 30_000;
/** The model calls end this long before the budget: the saving after them is inside it too. */
const SAVE_MARGIN_MS = 2_000;
/** The how-often lint's own time at most. */
const LINT_MS = 30_000;
/** The time kept for the contains read (a safety read) after the lint (a second look), which never eats it (J2): the fast contains
 *  call took 2-24 s in the evals. With less left than this, the lint is skipped. */
export const CONTAINS_RESERVE_MS = 25_000;
/** The often read's own time at most (H5): a runaway (eval h18 rep 2: 136 s of reasoning) fails by then and the lint re-reads in
 *  its place, never eating the time the needed reads share. */
export const OFTEN_MS = 60_000;
/** The kinds read's own time: at most KINDS_MS, and done KINDS_MARGIN_MS before the setup's budget ends. */
export const KINDS_MS = 45_000;
const KINDS_MARGIN_MS = 3_000;
/** The kinds read's second ask (a fast call of about 2 s, for only the dishes the first answer left out) runs while this much of
 *  the setup's time is left (H4), not RETRY_FLOOR_MS. */
export const KINDS_RETRY_MS = 8_000;
/** At most this many dishes in one contains call. */
export const CONTAINS_BATCH = 40;
const RETRY_CODES: string[] = ["invalid_output", "unavailable", "timeout"];

// ── Lenient reading of the model's JSON ──

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const strs = (v: unknown): string[] => (typeof v === "string" ? v.split(/\s*[,;]\s*/) : arr(v)).map(str).filter(Boolean);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];

/** A weekday as the model wrote it ("Mon", "monday", "FRI"), or null. Format only: the model was asked for Mon..Sun. */
const weekdayOf = (v: string): Weekday | null => {
  const w = v.trim().slice(0, 3).toLowerCase();
  return WEEKDAYS.find((d) => d.toLowerCase() === w) ?? null;
};
/** Weekdays from the model's list or string; a range written "Mon-Fri" is its days. */
export function daysOf(v: unknown): Weekday[] {
  const out = new Set<Weekday>();
  for (const part of strs(v).flatMap((x) => x.replace(/\s*[-–]\s*/g, "-").split(/\s+/))) {
    const ends = part.split("-").map(weekdayOf);
    if (ends.length === 2 && ends[0] && ends[1]) {
      for (let i = WEEKDAYS.indexOf(ends[0]); ; i = (i + 1) % 7) { out.add(WEEKDAYS[i]); if (WEEKDAYS[i] === ends[1]) break; }
    } else if (ends.length === 1 && ends[0]) out.add(ends[0]);
  }
  return WEEKDAYS.filter((d) => out.has(d));
}
/** A time as "HH:MM" from how the model wrote it: "7", "7am", "7:30", "6pm", "18:00". */
export function clockOf(v: unknown): string | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(str(v));
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] ?? 0), ap = (m[3] ?? "").toLowerCase();
  if (ap.startsWith("p") && h < 12) h += 12;
  if (ap.startsWith("a") && h === 12) h = 0;
  return h < 24 && min < 60 ? `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}` : null;
}
/** The read's count words in a weekly frequency ("once a week", "twice weekly"). Format only: it was asked for "<n>/week". */
const WEEK_COUNTS: Record<string, number> = { once: 1, twice: 2, thrice: 3 };
/** A frequency as stored: daily | usually | sometimes | rarely | "<n>/week" (1–7), or null. A count a week as the read may
 *  write it is that "<n>/week": "2", "2x", "2 times a week", "twice a week"; a week with no count ("weekly", "every week") once. */
export function frequencyOf(v: unknown): Frequency | null {
  const t = str(v).toLowerCase();
  if ((FREQUENCY_WORDS as readonly string[]).includes(t)) return t as Frequency;
  if (/^(?:once\s+)?(?:every|each|in|a)\s+(?:two|2)\s+weeks?$|^(?:once\s+)?(?:a|every)\s+fortnight$|^bi-?weekly$/.test(t)) return "fortnightly";
  if (/^(?:once\s+)?(?:a|every|each|per)\s+month$/.test(t)) return "monthly";
  const m = /^(\d+|once|twice|thrice)?\s*(?:times?\s*)?(\/\s*w(?:ee)?k|(?:(?:per|a|every|each)\s+)?week(?:ly)?|x)?$/.exec(t);
  if (!m || (!m[1] && (!m[2] || m[2] === "x"))) return null;
  const n = m[1] ? WEEK_COUNTS[m[1]] ?? Number(m[1]) : 1;
  return n >= 1 && n <= 7 ? `${n}/week` as Frequency : null;
}
/** A rule's tag as stored: lower case, underscores, no "@". */
export const tagOf = (v: string): string => v.trim().toLowerCase().replace(/^@/, "").replace(/[\s-]+/g, "_");

export type ReadSlot = { name: string; kind: SlotKind; addon_of: string | null; after: string | null; usual_people: string[]; days: Weekday[];
  skip_days: { day: Weekday; skip: Skip }[]; quote: string;
  /** The read: the main meal the person eats this one of theirs in place of (they do not eat that meal at all). After the
   *  checks, a main meal's name (the slot is custom, at its place; the main meal is cooked for the others), else null. */
  instead_of?: string | null;
  /** The home read's own "none" for instead_of (J10): the family also eats the main meal the box is named for. A field, never an omission. */
  also_eats?: boolean;
  /** An add-on of food the person has beside the home meal (§5.4: "4 boiled eggs and salad" with the carried lunch). */
  extras?: boolean;
  /** A meal in place of a main meal (H3): what it has of that meal; `home_part` the family's words for the part ("dal"). */
  home_meal?: (typeof HOME_MEALS)[number]; home_part?: string };
/** A box or meal that has another meal's dish (§5.4): `words` the family's words for the part it takes ("sabzi"), "" the whole plate. */
export type ReadLink = { slot: string; from: string; words: string; quote: string };
/** One time the cook comes: its clock time when said, the meals it makes when said; never neither (spec §6.3, §9.3: "morning"
 *  is no clock time, and the visit is still hers with its meals). */
export type Visit = { at?: string; meals?: string[] };
/** The paid cook: `name` null when the family never named her (a role is never a name: "your cook"). */
export type Cook = { name: string | null; days: Weekday[]; visits: Visit[]; limits_words: string | null; quote: string };
export type FamilyCook = { person: string; days: Weekday[]; quote: string };
export type WeekdayLunch = { person: string; lunch: "away" | "carries" | "home"; quote: string };
/** `often`: the family's words saying how often or on which days they have this dish (none: ""); frequency and days stand only
 *  on them. `said`: the family's phrase they sit in ("rajma or chole twice a week"), kept for the plan call. */
export type ReadDish = { name: string; slot: string; frequency: Frequency | null; days: Weekday[] | null; quote: string; often: string; said?: string;
  /** Set by the checks: the family sentence (index) that backs `often`; `shared`: its words were dropped as a whole list's. */
  oftenAt?: number; shared?: boolean;
  /** The how-often row's own quote: the clause the family said the words in (the dishes read's quote may be the whole sentence). */
  oftenQuote?: string };
export type ReadRule = RuleInput;
/** What the four reads give, merged; after the checks, every name and slot is known. */
export type SetupRead = { slots: ReadSlot[]; cook: Cook | null; family_cooks: FamilyCook[]; apps: { main: string | null; fallback: string | null };
  subscriptions: { item: string; source: string; note?: string }[]; weekday_lunch: WeekdayLunch[]; lunch_unclear: string[];
  rules: ReadRule[]; unplaced: { text: string; quote: string }[]; library: ReadDish[]; meals: ReadMeal[]; links: ReadLink[];
  /** The rules the family said no longer hold, by their items (and person): only these end a saved rule not read again. */
  stopped?: { who: string | null; items: string[]; quote: string }[];
  /** Set by the checks: each box that takes the family's meal (no box of its own: design 06), its people and the words of it. */
  followed?: { slot: string; people: string[]; quotes: string[] }[] };

/** The answers as one read: every list a list, every field its type, nothing thrown away for being a little off. */
export function readOf(home: unknown, rules: unknown, dishes: unknown, often: unknown = null, meals: unknown = null): SetupRead {
  const h = isObject(home) ? home : {}, r = isObject(rules) ? rules : {}, d = isObject(dishes) ? dishes : {}, o = isObject(often) ? often : {}, m = isObject(meals) ? meals : {};
  // A cook is kept without a name (D10: "your cook" by contract) when the read says anything of her: a name, days, a visit, or
  // her limits (laid on the cook household.help lists, H16; with none listed, checkRead keeps no cook of limits alone).
  const cook = isObject(h.cook) && (str(h.cook.name) || daysOf(h.cook.days).length || arr(h.cook.visits).length || str(h.cook.limits_words)) ? h.cook : null;
  const kind = (v: unknown): SlotKind => (v === "addon" || v === "custom" || v === "main" ? v : "custom");
  return {
    slots: arr(h.slots).filter(isObject).filter((s) => str(s.name)).map((s) => ({ name: str(s.name), kind: kind(s.kind), addon_of: str(s.addon_of) || null,
      after: str(s.after) || null, usual_people: strs(s.usual_people), days: daysOf(s.days),
      skip_days: arr(s.skip_days).filter(isObject).flatMap((x) => {
        const skip = str(x.skip) as Skip;
        return (SKIPS as readonly string[]).includes(skip) ? daysOf(x.day).map((day) => ({ day, skip })) : [];
      }), quote: str(s.quote), ...(str(s.instead_of) ? { instead_of: str(s.instead_of) } : {}), ...(s.extras === true ? { extras: true } : {}),
      ...((HOME_MEALS as readonly string[]).includes(str(s.home_meal)) ? { home_meal: str(s.home_meal) as ReadSlot["home_meal"] } : {}),
      ...(str(s.home_part) ? { home_part: str(s.home_part) } : {}) })),
    cook: cook ? { name: str(cook.name) || null, days: daysOf(cook.days), limits_words: str(cook.limits_words) || null, quote: str(cook.quote),
      visits: arr(cook.visits).flatMap((v): Visit[] => {
        // Free text in the clock slot ("morning") is no time: the visit keeps its meals, never a made-up time.
        const at = clockOf(isObject(v) ? v.at : v), meals = isObject(v) ? strs(v.meals) : [];
        return at || meals.length ? [{ ...(at ? { at } : {}), ...(meals.length ? { meals } : {}) }] : [];
      }) } : null,
    family_cooks: arr(h.family_cooks).filter(isObject).filter((x) => str(x.person)).map((x) => ({ person: str(x.person), days: daysOf(x.days), quote: str(x.quote) })),
    apps: { main: isObject(h.apps) ? str(h.apps.main) || null : null, fallback: isObject(h.apps) ? str(h.apps.fallback) || null : null },
    subscriptions: arr(h.subscriptions).filter(isObject).filter((s) => str(s.item)).map((s) => ({ item: str(s.item), source: str(s.source), ...(str(s.note) ? { note: str(s.note) } : {}) })),
    weekday_lunch: arr(h.weekday_lunch).filter(isObject).flatMap((x) => {
      const lunch = str(x.lunch) as WeekdayLunch["lunch"];
      return str(x.person) && ["away", "carries", "home"].includes(lunch) ? [{ person: str(x.person), lunch, quote: str(x.quote) }] : [];
    }),
    lunch_unclear: strs(h.lunch_unclear),
    rules: arr(r.rules).filter(isObject).map((x): ReadRule => {
      const what = (RULE_WHATS as readonly string[]).includes(str(x.what)) ? str(x.what) as RuleWhat : "note";
      const list = (v: unknown) => (strs(v).length ? strs(v) : null);
      const n = typeof x.per_meal === "number" ? Math.round(x.per_meal) : Number(str(x.per_meal)) || null;
      return { hard: x.hard === true || x.hard === "true", what, quote: str(x.quote), who: str(x.who) || null, slots: list(x.slots),
        days: daysOf(x.days).length ? daysOf(x.days) : null, items: list(x.items)?.map(tagOf) ?? null, to: str(x.to) || null,
        frequency: frequencyOf(x.frequency), per_meal: n && n > 0 ? n : null, fasting_food: Array.isArray(x.fasting_food) ? strs(x.fasting_food) : null,
        ...((FAST_KINDS as readonly unknown[]).includes(x.fast) ? { fast: x.fast as FastKind } : {}),
        ...(list(x.when_present) ? { when_present: list(x.when_present) } : {}) };
    }),
    unplaced: arr(r.unplaced).filter(isObject).filter((u) => str(u.text)).map((u) => ({ text: str(u.text), quote: str(u.quote) || str(u.text) })),
    stopped: arr(r.stopped).filter(isObject).map((x) => ({ who: str(x.who) || null, items: strs(x.items), quote: str(x.quote) })).filter((x) => x.items.length && x.quote),
    library: withOften(arr(d.library).flatMap((row): ReadDish[] => {
      const [name, slot, quote] = Array.isArray(row) ? row : isObject(row) ? [row.name, row.slot, row.quote] : [];
      return str(name) && str(slot) ? [{ name: str(name), slot: str(slot), frequency: null, days: null, quote: str(quote), often: "" }] : [];
    }), arr(o.often).flatMap((row): ReadDish[] => {
      const [name, slot, quote, words, frequency, days] = Array.isArray(row) ? row : isObject(row) ? [row.name, row.slot, row.quote, row.often, row.frequency, row.days] : [];
      const ds = daysOf(days);
      return str(name) && str(slot) ? [{ name: str(name), slot: str(slot), frequency: frequencyOf(frequency), days: ds.length ? ds : null, quote: str(quote), often: str(words) }] : [];
    })),
    meals: arr(m.meals).filter(isObject).flatMap((x): ReadMeal[] => {
      const parts = arr(x.plate).filter(isObject).filter((p) => str(p.kind)).map((p) => ({ kind: str(p.kind), sub: str(p.sub) || null, dishes: strs(p.dishes), words: str(p.words) }));
      const ds = daysOf(x.days);
      return str(x.slot) && parts.length ? [{ slot: str(x.slot), parts, frequency: frequencyOf(x.frequency), days: ds.length ? ds : null, often: str(x.often), quote: str(x.quote) }] : [];
    }),
    links: arr(d.links).flatMap((row): ReadLink[] => {
      const [slot, from, words, quote] = Array.isArray(row) ? row : isObject(row) ? [row.slot, row.from, row.words, row.quote] : [];
      return str(slot) && str(from) ? [{ slot: str(slot), from: str(from), words: str(words), quote: str(quote) }] : [];
    }),
  };
}

/** The how-often read laid on the dishes read: the rows of the same dish and meal take its words (the dishes read may list one
 *  dish twice at a meal, once per sentence naming it: both), else the one row of that dish; a dish the dishes read does not
 *  list is left out (its name may be another's). By name and meal as written. */
function withOften(library: ReadDish[], often: ReadDish[]): ReadDish[] {
  const out = library.map((d) => ({ ...d }));
  // The same name, else a name one holds as whole words ("Cornflakes" in "Cornflakes with milk"; "Parathas" for "Paratha").
  const words = (n: string) => ` ${plainWords(n).replace(/\b(\w{4,})s\b/g, "$1")} `;
  const holds = (a: string, b: string) => words(a).includes(words(b)) || words(b).includes(words(a));
  const pick = (xs: ReadDish[], f: ReadDish) => { const at = xs.filter((x) => same(x.slot, f.slot)); return at.length ? at : xs.length === 1 ? xs : []; };
  for (const f of often) {
    const exact = out.filter((d) => dishKey(d.name) === dishKey(f.name));
    for (const d of exact.length ? pick(exact, f) : pick(out.filter((x) => holds(x.name, f.name)), f)) {
      // The words column left empty with a day or count given: the clause the family said it in is the words (backHowOften then
      // checks them in the family's sentence as always). The row's own quote tells one clause's dishes from another's (dropShared).
      const often = f.often || (f.frequency || f.days ? f.quote : "");
      Object.assign(d, { frequency: f.frequency, days: f.days, often, oftenQuote: f.quote, said: saidOf(often, [f.quote, d.quote]) });
    }
  }
  return out;
}
/** The family's phrase a dish's how-often words sit in: the first of `quotes` that holds them ("rajma or chole twice a week"),
 *  else the words alone. */
export const saidOf = (often: string, quotes: string[]): string => quotes.find((q) => q && wordsIn(plainWords(q), often))?.trim() || often;

// ── What the family said: the quote check ──

export { plainWords };

/** The family's replies (A lines), as written. */
export const repliesOf = (transcript: string[]): string[] => transcript.filter((l) => /^A\d*:/i.test(l)).map((l) => l.replace(/^A\d*:\s*/i, ""));
/** Every line the family said, in plain words: the replies and every text value of the household facts. */
export function familyLines(transcript: string[], household: unknown): string[] {
  return rawFamilyLines(transcript, household).map(plainWords).filter(Boolean);
}
/** The family's lines cut at sentence ends (. ! ? ;), in plain words: where a dish's how-often words must sit with it. */
export const familySentences = (transcript: string[], household: unknown): string[] =>
  rawFamilyLines(transcript, household).flatMap((l) => l.split(/[.!?;]+/)).map(plainWords).filter(Boolean);
function rawFamilyLines(transcript: string[], household: unknown): string[] {
  const out = repliesOf(transcript);
  const walk = (v: unknown): void => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (isObject(v)) Object.values(v).forEach(walk);
  };
  walk(household);
  return out;
}
/** Is a quote the family's own words: inside one of their lines (normalised substring). */
export function saidByFamily(quote: string, lines: string[]): boolean {
  const q = plainWords(quote);
  return q.length >= 3 && lines.some((l) => ` ${l} `.includes(` ${q} `) || (q.length >= 6 && l.includes(q)));
}
/** Does one of the lines name `name` (a slot, a dish, a person, a tag), as whole words, a plural "s" allowed. */
export function namedIn(name: string, lines: string[]): boolean {
  const n = plainWords(name.replace(/_/g, " "));
  return !!n && lines.some((l) => ` ${l} `.includes(` ${n} `) || ` ${l} `.includes(` ${n}s `));
}

/** Does a line name `name` at this meal: one that names it and this meal, or it and no other meal ("palak dal" said of dinner
 *  never names lunch's dal). A meal whose words are in this one's name ("lunch" in "my lunch box") is no other meal. */
export function namedAtMeal(name: string, meal: string, meals: string[], lines: string[]): boolean {
  const others = meals.filter((m) => !same(m, meal) && !namedIn(m, [plainWords(meal)]));
  const otherMeal = (l: string) => others.some((m) => namedIn(m, [l]));
  return lines.some((l) => namedIn(name, [l]) && (namedIn(meal, [l]) || !otherMeal(l)));
}

/** The transcript as lines "Q: …" / "A: …": a string of lines, a list of lines, or a list of { q, a }. A setup chat as the Butler
 *  sends it ("Butler: …", "Ankita: …", newest last) becomes the same: a line of the Butler's (its name, `butler`, or Butler,
 *  Assistant, Flock) is a Q line, anyone else's an A line, and a line with no speaker goes on the line before it. */
export function transcriptLines(v: unknown, who: { butler?: string; people?: string[] } = {}): string[] {
  const raw = typeof v === "string" ? v.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    : arr(v).flatMap((x) => (typeof x === "string" ? x.split(/\r?\n/).map((l) => l.trim()) : isObject(x)
      ? [...(str(x.q) ? [`Q: ${str(x.q)}`] : []), ...(str(x.a) ? [`A: ${str(x.a)}`] : [])] : [])).filter(Boolean);
  if (raw.every((l) => /^[QA]\d*:/i.test(l))) return raw;
  const butlers = new Set(["butler", "assistant", "flock", "q", ...(who.butler?.trim() ? [who.butler.trim().toLowerCase()] : [])]);
  // A label is a speaker when it is someone at home (their name or first name) or a word for the person; with no names known,
  // any short label but a meal's or a day's ("Breakfast: idli" inside a reply stays the reply's).
  const names = new Set((who.people ?? []).flatMap((n) => [n, n.split(/\s+/)[0]]).map((n) => n.trim().toLowerCase()).filter(Boolean));
  // A meal's, a box's or a day's name (the app's own slots and weekdays) labels part of a reply, never a speaker.
  const notSpeaker = (k: string) => (SLOTS as readonly string[]).some((x) => same(x, k)) || BOX_WORDS.some((w) => k.split(/\s+/).includes(w)) || daysOf([k]).length > 0;
  const speaker = (label: string): "Q" | "A" | null => {
    const k = label.trim().toLowerCase();
    if (butlers.has(k)) return "Q";
    if (names.has(k) || ["me", "person", "family", "user", "owner", "a"].includes(k)) return "A";
    return !names.size && !notSpeaker(k) && /^[\p{Lu}][\p{L}.'-]*(?: [\p{Lu}][\p{L}.'-]*)?$/u.test(label.trim()) ? "A" : null;
  };
  const out: string[] = [];
  for (const line of raw) {
    const l = line.replace(/^\[[^\]]{1,40}\]\s*/, "");
    if (/^[QA]\d*:/i.test(l)) { out.push(l); continue; }
    const m = /^([^:\n]{1,40}?):\s+(.+)$/.exec(l);
    const by = m ? speaker(m[1]) : null;
    if (m && by) { out.push(`${by}: ${m[2].trim()}`); continue; }
    // A line no one said (an agent's own summary before any speaker) is no reply: never read as the family's (#29).
    if (out.length) out[out.length - 1] = `${out[out.length - 1]} ${l}`;
  }
  return out.length ? out : raw;
}

// ── The household facts ──

export type HPerson = { name: string; group: string; age?: number; relationship?: string; nicknames: string[] };
export type WeeklyEntry = { person: string; where: string; weekdays: Weekday[]; lunch: "away" | "carries" | "home" | null };
/** A cook the household facts list (household.help, role "cook"): one entry per visit, with its days, time and meals as sent. */
export type HelpCook = { name: string | null; days: Weekday[]; at: string | null; meals: string[] };
export type Household = { people: HPerson[]; weekly: WeeklyEntry[] | null; speaker: string; cooks?: HelpCook[] };

const fact = (h: unknown, key: string): unknown => (isObject(h) ? h[`household.${key}`] ?? h[key] : undefined);
/** The facts Flock sent, in the planner's shape. `weekly` that is not a list is unknown (null). */
export function householdOf(h: unknown): Household {
  const people = arr(fact(h, "people")).filter(isObject).filter((p) => str(p.name)).map((p): HPerson => ({ name: str(p.name), group: str(p.group).toLowerCase(),
    ...(typeof p.age === "number" ? { age: p.age } : {}), ...(str(p.relation ?? p.relationship) ? { relationship: str(p.relation ?? p.relationship) } : {}),
    nicknames: arr(p.nicknames).map((n) => (isObject(n) ? str(n.name) : str(n))).filter(Boolean) }));
  const w = fact(h, "weekly");
  const weekly = Array.isArray(w) ? w.filter(isObject).filter((x) => str(x.person)).map((x): WeeklyEntry => {
    const lunch = str(x.lunch);
    return { person: str(x.person), where: str(x.where) || "home", weekdays: daysOf(x.weekdays),
      lunch: lunch === "away" || lunch === "carries" || lunch === "home" ? lunch : null };
  }) : null;
  // The speaker is a person (§5.5, contract §10): the one Flock marks "self", else the name it sends.
  const self = people.filter((p) => same(p.relationship ?? "", "self"));
  // The cook's visits as the facts list them ("Mon-Sat", "daily"; "8am", "morning": a clock time only when one is sent).
  const cooks = arr(fact(h, "help")).filter(isObject).filter((x) => same(str(x.role), "cook")).map((x): HelpCook => {
    const days = /\b(?:daily|every ?day|all week)\b/i.test(strs(x.days).join(" ")) ? [...WEEKDAYS] : daysOf(x.days);
    return { name: str(x.name) || null, days, at: strs(x.times).map(clockOf).find((t): t is string => !!t) ?? null, meals: strs(x.meals) };
  });
  return { people, weekly, speaker: self.length === 1 ? self[0].name : str(fact(h, "speaker")), ...(cooks.length ? { cooks } : {}) };
}

// ── People: the waitlist's placeholders and the names said in the chat (spec 2026-11-29 B3) ──

/** The words a waitlist puts in place of a name ("spouse", "kid", "parents"), by the role they stand for. */
const ROLE_WORDS: Record<string, string[]> = {
  spouse: ["spouse", "wife", "husband", "partner", "hubby", "missus"],
  child: ["kid", "kids", "child", "children", "son", "daughter", "baby", "boy", "girl", "toddler"],
  parent: ["parents", "parent", "father", "mother", "dad", "daddy", "mom", "mum", "mummy", "papa", "pappa", "amma", "appa", "maa", "baba", "in laws", "inlaws",
    "father in law", "mother in law", "sasur", "saas"],
  grandparent: ["grandparents", "grandparent", "grandfather", "grandmother", "grandpa", "grandma", "nani", "nana", "dadi", "dada", "thatha", "paati", "ajji"],
  sibling: ["brother", "sister", "sibling", "siblings", "bhai", "didi"],
  friend: ["friend", "friends"],
};
/** Flock's facts without its unnamed placeholders: the people the family has named (a placeholder already named reads by its
 *  name: withNamed). */
export function withoutPlaceholders(facts: unknown): unknown {
  if (!isObject(facts)) return facts;
  const out: Record<string, unknown> = { ...facts };
  for (const key of ["household.people", "people"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).filter((p) => !isObject(p) || !isUnnamedPlaceholder(str(p.name)));
  return out;
}
/** The one named person saved of a placeholder's role (the wife for "spouse", the one child for "kid"), else null. */
function namedOfRole(rows: { name: string; relationship: string | null; group: string | null; active: number | null }[], role: string): string | null {
  const fit = rows.filter((x) => x.active !== 0 && !isPlaceholder(x) && (roleOf(x.relationship) === role || (role === "child" && x.group === "child")));
  return fit.length === 1 ? fit[0].name : null;
}
/** The role a word names ("dad" is a parent), or null when it is a name. */
export function roleOf(word: string | null | undefined): string | null {
  const w = plainWords(word ?? "").replace(/^(?:my|our|the) /, "");
  return Object.entries(ROLE_WORDS).find(([, ws]) => ws.includes(w))?.[0] ?? null;
}
/** Is a saved person a placeholder the waitlist sent in place of a name: their name is a role word. */
export const isPlaceholder = (p: { name: string }): boolean => roleOf(p.name) !== null;

/** How far apart two names are in letters (edits). */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Two spellings of one name, as a voice transcript writes it ("Agasti", "Agastya"; "Ivani", "Evaani"): alike at the start
 *  (sameStart), five or more letters each, at most two letters apart. */
export function sameNameSpelt(a: string, b: string): boolean {
  const x = plainWords(a), y = plainWords(b);
  if (x === y) return true;
  if (x.length < 5 || y.length < 5 || !sameStart(x, y) || x.includes(" ") || y.includes(" ")) return false;
  return editDistance(x, y) <= 2;
}
/** Two spellings start alike: the same first three letters, or a first vowel heard otherwise and the same sound after it
 *  ("Ivani", "Evani", "Evaani": manual test 30 Nov, one daughter spelt three ways), ending alike. */
const VOWELS = "aeiou";
const sameStart = (x: string, y: string): boolean => x.slice(0, 3) === y.slice(0, 3)
  || (VOWELS.includes(x[0]) && VOWELS.includes(y[0]) && x.replace(/(.)\1/g, "$1").slice(1, 3) === y.replace(/(.)\1/g, "$1").slice(1, 3) && x.at(-1) === y.at(-1));
/** How many times a name is said in these lines, as a word. */
const timesSaid = (name: string, lines: string[]): number => lines.reduce((n, l) => n + (` ${plainWords(l)} `.split(` ${plainWords(name)} `).length - 1), 0);

/** Who a name the reads wrote is, among the saved people. `to` the person's saved name; `rename` set when a saved person
 *  takes this name (a placeholder, or a spelling the chat says more often); `ask` when no one and nothing places it (a name
 *  from a garbled line: "Who is Ekam?", never saved). New: a name the read places itself (a relationship, a visitor, an age). */
export type Placed = { to: string; rename?: { from: string } } | { ask: string } | { new: true } | { none: true };
export function placePerson(db: Db, p: { name: string; household_person?: string | null; relationship?: string | null; group?: string | null; age?: number | null;
  label?: string | null; home?: string | null }, lines: string[] = []): Placed {
  const name = p.name.trim();
  const rows = db.select().from(peopleTable).all().filter((x) => x.active !== 0);
  const exact = rows.find((x) => same(x.name, name) || (!!x.label && same(x.label, name)));
  if (exact) return { to: exact.name };
  // The name a household person is said by first ("Shiva" is Shiva Shankar).
  const first = rows.filter((x) => !isPlaceholder(x) && (same(x.name.split(/\s+/)[0], name) || same(name.split(/\s+/)[0], x.name)));
  if (first.length === 1) { if (!same(first[0].name, name)) ruleImpact({ stage: "people", rule: "setup.placePerson.firstName", quote: name, before: name, after: first[0].name, effect: "merged" }); return { to: first[0].name }; }
  const holders = rows.filter(isPlaceholder);
  // The placeholder the read says this name is ("Ankita" is the spouse), else the one of the role the read or the word gives.
  const said = p.household_person ? holders.find((x) => same(x.name, p.household_person!)) : undefined;
  const role = (said && roleOf(said.name)) || roleOf(p.relationship) || roleOf(name) || roleOf(p.label) || (p.group === "child" || (typeof p.age === "number" && p.age < 18) ? "child" : null);
  const ofRole = role ? holders.filter((x) => roleOf(x.name) === role || roleOf(x.relationship) === role) : [];
  const holder = said ?? (ofRole.length === 1 ? ofRole[0] : null);
  if (holder && !same(name, holder.name)) ruleImpact({ stage: "people", rule: "setup.placePerson.placeholder", quote: name, before: holder.name, after: name, effect: "renamed" });
  if (holder) return same(name, holder.name) ? { to: holder.name } : { to: name, rename: { from: holder.name } };
  // Flock's label with no placeholder saved for it ("kid"): the one named person of that role, else no one (never a person "kid").
  if (isOnePersonLabel(name)) { const one = role ? namedOfRole(rows, role) : null;
    ruleImpact({ stage: "people", rule: "setup.placePerson.label", quote: name, before: name, after: one, effect: one ? "merged" : "dropped" }); return one ? { to: one } : { none: true }; }
  // Another spelling of a saved name: the same person, under the spelling the chat says more often.
  const spelt = rows.filter((x) => !isPlaceholder(x) && sameNameSpelt(x.name, name));
  if (spelt.length === 1) ruleImpact({ stage: "people", rule: "setup.sameNameSpelt", quote: name, before: name, after: spelt[0].name, effect: "merged" });
  if (spelt.length === 1) return timesSaid(name, lines) > timesSaid(spelt[0].name, lines) ? { to: name, rename: { from: spelt[0].name } } : { to: spelt[0].name };
  if (role || p.relationship || p.label || p.home === "visits" || typeof p.age === "number") return { new: true };
  return { ask: whoAsk(name) };
}

/** A saved person takes the name the chat uses for them (B3: a waitlist placeholder, or another spelling): renamed everywhere,
 *  one person (profiles.ts renamePerson), and a placeholder's role word kept as their relationship ("spouse" is Ankita's). */
export function renamePlaceholder(tx: Db, from: string, to: string, by: string, changes: Change[]): boolean {
  const src = tx.select().from(peopleTable).all().find((x) => same(x.name, from));
  const r = renamePerson(tx, from, to, by, changes);
  if (!r) return false;
  // Flock's facts keep the placeholder's word: the name it took is kept beside them, so the facts read by it (withNamed).
  if (roleOf(from)) {
    const h = getHouse(tx);
    let state: Record<string, unknown> = {};
    try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
    const named = isObject(state.named) ? state.named as Record<string, string> : {};
    if (named[from] !== r.to) {
      tx.update(house).set({ setup_state: JSON.stringify({ ...state, named: { ...named, [from]: r.to } }) }).where(eq(house.id, h.id)).run();
      changes.push(["house", h.id, "update", by]);
    }
  }
  // An unnamed placeholder sat at no meal; named, they are someone at home (a read that says they visit says so itself).
  if (src && isUnnamedPlaceholder(from) && src.usually_home === 0) {
    const row = tx.select().from(peopleTable).all().find((x) => same(x.name, r.to));
    if (row) { tx.update(peopleTable).set({ usually_home: 1 }).where(eq(peopleTable.id, row.id)).run(); changes.push(["people", row.id, "update", by]); }
  }
  if (!src || src.relationship || !roleOf(from)) return true;
  const row = tx.select().from(peopleTable).all().find((x) => same(x.name, r.to));
  if (!row || row.relationship) return true;
  tx.update(peopleTable).set({ relationship: src.name, updated_at: new Date().toISOString(), updated_by: by }).where(eq(peopleTable.id, row.id)).run();
  changes.push(["people", row.id, "update", by]);
  return true;
}

/** The placeholders saved before an unnamed one was known for what it is (a staging Home kept "spouse", "kid", "parents",
 *  "siblings" and "friends" at every meal): one whose named person is clear is that person (renamed into them: one person, their
 *  profile and rules joined); any other sits at no meal until named. Silent (owner, 29 Nov: a cleanup tells the family
 *  nothing). The placeholders folded or set aside. */
export function foldPlaceholders(tx: Db, by: string, changes: Change[]): string[] {
  const rows = tx.select().from(peopleTable).all();
  const left = rows.filter((p) => p.active !== 0 && p.usually_home !== 0 && !p.label && isUnnamedPlaceholder(p.name));
  for (const p of left) {
    const role = roleOf(p.name), to = role ? namedOfRole(tx.select().from(peopleTable).all(), role) : null;
    if (to && renamePlaceholder(tx, p.name, to, by, changes)) continue;
    tx.update(peopleTable).set({ usually_home: 0, updated_at: new Date().toISOString(), updated_by: by }).where(eq(peopleTable.id, p.id)).run();
    changes.push(["people", p.id, "update", by]);
  }
  return left.map((p) => p.name);
}

/** Which waitlist placeholder each name the setup read is (B3): the home read's `names` (a name for an entry listed by its
 *  role), and a role word the reads use for someone ("dad" for "parents", the one placeholder of that role). Two spellings of
 *  one name ("Agasti", "Agastya") are one: the one the replies say more often. By placeholder. */
export function placeholderNames(names: unknown, household: Household, read: Pick<SetupRead, "slots" | "rules" | "weekday_lunch" | "family_cooks">, transcript: string[]): Record<string, string> {
  const holders = household.people.filter((p) => roleOf(p.name) !== null);
  if (!holders.length) return {};
  const replies = repliesOf(transcript);
  const known = (n: string) => household.people.some((p) => !isPlaceholder(p) && (same(p.name, n) || p.nicknames.some((x) => same(x, n))));
  const out: Record<string, string> = {};
  const put = (holder: string, name: string) => {
    const had = out[holder];
    if (!had) { out[holder] = name; return; }
    if (sameNameSpelt(had, name) && timesSaid(name, replies) > timesSaid(had, replies)) out[holder] = name;
  };
  // First a role word the reads use for someone the waitlist lists by another word of that role ("dad" for "parents"):
  // the family's own word for them, surer than a name the home read matched to a role.
  const used = [...read.slots.flatMap((s) => s.usual_people), ...read.rules.flatMap((r) => (r.who ? [r.who] : [])), ...read.weekday_lunch.map((w) => w.person), ...read.family_cooks.map((f) => f.person)];
  for (const n of uniq(used.map((u) => u.trim()).filter(Boolean))) {
    const role = roleOf(n);
    if (!role || household.people.some((p) => same(p.name, n))) continue;
    const ofRole = holders.filter((h) => (roleOf(h.name) === role || roleOf(h.relationship) === role) && !out[h.name]);
    if (ofRole.length === 1) out[ofRole[0].name] = n.replace(/^(?:my|our|the) /i, "");
  }
  for (const x of arr(names).filter(isObject)) {
    const name = str(x.name), holder = holders.find((h) => same(h.name, str(x.household_person)));
    if (!name || !holder || (out[holder.name] && !sameNameSpelt(out[holder.name], name)) || known(name) || roleOf(name) || isHouseWord(name)) continue;
    if (!saidByFamily(name, replies.map(plainWords))) continue;
    put(holder.name, name);
  }
  return out;
}
/** Flock's facts with each placeholder read by its name (B3): the placeholder kept as the person's nickname. */
export function withMapped(facts: unknown, naming: Record<string, string>): unknown {
  if (!isObject(facts) || !Object.keys(naming).length) return facts;
  const to = (n: string) => Object.entries(naming).find(([k]) => same(k, n))?.[1] ?? n;
  const out: Record<string, unknown> = { ...facts };
  for (const key of ["household.people", "people"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).filter(isObject).map((p) => {
    const name = str(p.name), now = to(name);
    return now === name ? p : { ...p, name: now, nicknames: [...arr(p.nicknames), name] };
  });
  for (const key of ["household.weekly", "weekly"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).map((w) => (isObject(w) ? { ...w, person: to(str(w.person)) } : w));
  for (const key of ["household.speaker", "speaker"]) if (typeof facts[key] === "string") out[key] = to(facts[key] as string);
  return out;
}
/** A read with each placeholder written as its name (B3): the people of its meals, rules and lunches, and the meals named for
 *  them ("kid's tiffin" is "Agastya's tiffin"). */
export function renameInRead(read: SetupRead, naming: Record<string, string>): SetupRead {
  const pairs = Object.entries(naming);
  if (!pairs.length) return read;
  const person = (n: string) => pairs.find(([k]) => same(k, n))?.[1] ?? n;
  const slot = (n: string) => { for (const [k, v] of pairs) { const m = new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(['’]s\\b.*)$`, "i").exec(n); if (m) return `${v}${m[1]}`; } return n; };
  return { ...read,
    slots: read.slots.map((s) => ({ ...s, name: slot(s.name), usual_people: s.usual_people.map(person), ...(s.addon_of ? { addon_of: s.addon_of } : {}) })),
    rules: read.rules.map((r) => ({ ...r, who: r.who ? person(r.who) : r.who, slots: r.slots ? r.slots.map(slot) : r.slots })),
    library: read.library.map((d) => ({ ...d, slot: slot(d.slot) })), meals: read.meals.map((m) => ({ ...m, slot: slot(m.slot) })),
    links: read.links.map((l) => ({ ...l, slot: slot(l.slot), from: slot(l.from) })),
    weekday_lunch: read.weekday_lunch.map((w) => ({ ...w, person: person(w.person) })), family_cooks: read.family_cooks.map((f) => ({ ...f, person: person(f.person) })),
    lunch_unclear: read.lunch_unclear.map(person),
    ...(read.cook ? { cook: read.cook } : {}) };
}

/** The names a read wrote that are another spelling of one person at home (personOf), by the spelling. */
export function respelt(read: Pick<SetupRead, "slots" | "rules" | "weekday_lunch" | "family_cooks">, household: Household): Record<string, string> {
  const owners = read.slots.flatMap((s) => { const m = /^(.+?)['’]s\s/.exec(s.name); return m ? [m[1]] : []; });
  const used = [...owners, ...read.slots.flatMap((s) => s.usual_people), ...read.rules.flatMap((r) => (r.who ? [r.who] : [])), ...read.weekday_lunch.map((w) => w.person), ...read.family_cooks.map((f) => f.person)];
  const out: Record<string, string> = {};
  for (const n of uniq(used.map((u) => u.trim()).filter(Boolean))) {
    if (household.people.some((p) => same(p.name, n)) || isHouseWord(n)) continue;
    const p = personOf(n, household.people);
    if (p && !same(p, n)) out[n] = p;
  }
  return out;
}
/** The names the planner gave Flock's placeholders (profiles.ts renamePerson), by the placeholder. */
export function namedPeople(db: Db): Record<string, string> {
  try { const s = JSON.parse(getHouse(db).setup_state ?? "{}"); return s && typeof s.named === "object" && s.named ? s.named : {}; } catch { return {}; }
}
/** Flock's household facts with each placeholder the planner has named read by that name (its relation, group and age kept);
 *  their weekly entries and the speaker too. */
export function withNamed(facts: unknown, db: Db): unknown {
  const named = namedPeople(db);
  if (!Object.keys(named).length || !isObject(facts)) return facts;
  const to = (n: string) => Object.entries(named).find(([k]) => same(k, n))?.[1] ?? n;
  const out: Record<string, unknown> = { ...facts };
  for (const key of ["household.people", "people"]) if (Array.isArray(facts[key])) {
    const ps = (facts[key] as unknown[]).filter(isObject).map((p) => ({ ...p, name: to(str(p.name)) }));
    out[key] = ps.filter((p, i) => ps.findIndex((x) => same(str(x.name), str(p.name))) === i);
  }
  for (const key of ["household.weekly", "weekly"]) if (Array.isArray(facts[key])) out[key] = (facts[key] as unknown[]).map((w) => (isObject(w) ? { ...w, person: to(str(w.person)) } : w));
  for (const key of ["household.speaker", "speaker"]) if (typeof facts[key] === "string") out[key] = to(facts[key] as string);
  return out;
}

/** Flock's household facts with the planner's own people at home added (name, group, age, relationship), none twice by name:
 *  the reader then knows everyone the family named to the planner, not only the people Flock's facts list (a run dropped a
 *  child's needs as "Evani is not someone at home" and kept asking "Who is Kritika?"). Visitors stay with their stays. */
export function withPlannerPeople(facts0: unknown, db: Db): unknown {
  const facts = withNamed(facts0, db);
  const listed = arr(fact(facts, "people")).filter(isObject);
  const has = (name: string) => listed.some((p) => same(str(p.name), name) || arr(p.nicknames).some((n) => same(isObject(n) ? str(n.name) : str(n), name)));
  const own = db.select().from(peopleTable).all().filter((p) => p.active !== 0 && p.usually_home !== 0 && !isHouseWord(p.name) && !has(p.name))
    .map((p) => ({ name: p.name, ...(p.group ? { group: p.group } : {}), ...(typeof p.age === "number" ? { age: p.age } : {}), ...(p.relationship ? { relationship: p.relationship } : {}) }));
  if (!own.length) return facts;
  const base = isObject(facts) ? facts : {};
  const key = isObject(facts) && !("household.people" in facts) && "people" in facts ? "people" : "household.people";
  return { ...base, [key]: [...listed, ...own] };
}

/** The setup's questions as kept (updateState.ts): each with its kind and a key that names what it is about, so the same
 *  question in other words ("a tiffin", "a box", "a lunch box" for one child) is one question, asked once. */
export function setupAsk(text: string): NewAsk {
  const m = (re: RegExp) => re.exec(text);
  let x: RegExpExecArray | null;
  const ask = (kind: AskKind, subject: string): NewAsk => ({ key: askKey(kind, subject), text, kind });
  if ((x = m(WHO_ASK))) return ask("who", x[1]);
  // A box with no meal word ("a tiffin", "a box") is the school box a lunch box is: one question; a breakfast box is its own.
  if ((x = m(/^Does (.+?) carry an? (.+?) to .+?, and what goes in it\?$/))) return ask("box", `${x[1]} ${/^(breakfast|dinner|snack) box$/.exec(x[2])?.[1] ?? ""}`);
  if ((x = m(/^Who carries the (.+?), and what goes in it\?$/))) return ask("box", `who ${x[1]}`);
  if ((x = m(/^Which days does (.+?) take the (.+?) from home\?$/))) return ask("box", `days ${x[1]} ${x[2]}`);
  if ((x = m(/^Does (.+?) also eat the family's (.+?) on .+?, or only the .+\?$/))) return ask("box", `also ${x[1]} ${x[2]}`);
  if ((x = m(/^What do you mean by "(.+?)" at (.+?): one dish you make/))) return ask("word", `${x[2]} ${x[1]}`);
  if ((x = m(/^Do you cook everything without (.+?), or only (.+?)'s food\?$/))) return ask("allergy", `${x[2]} ${x[1]}`);
  if ((x = m(/^What does (.+?) eat on (.+?)\?$/))) return ask("fast", `${x[1]} ${x[2]}`);
  if ((x = m(/^(?:Does|Do) (.+?) take lunch from home to .+\?$/))) return ask("fallback", `lunch ${x[1]}`);
  if (text === DISHES_ASK) return ask("fallback", "dishes");
  return ask("fallback", text);
}
/** The kinds of question the setup finds afresh from the whole chat on every read: one it no longer finds was answered. */
const REFOUND_KINDS: readonly AskKind[] = ["who", "box", "allergy", "fast"];

/** The question the read-back asks about a name it does not know, and the names a list of asks asks about. */
/** The one confirm for a name the family used that matches no one known (owner, 30 Nov: to keep one person once): who they are
 *  and how the name is spelt; never a relation guessed. Its answer saves the person, or merges them into one already known. */
export const whoAsk = (name: string): string => `Just to check: who is ${name} to you, and is that the right spelling?`;
export const WHO_ASK = /^Just to check: who is (.+) to you, and is that the right spelling\?$/;
export const whoAsked = (asks: string[]): string[] => asks.flatMap((a) => { const m = WHO_ASK.exec(a); return m ? [m[1]] : []; });

/** The person a name the model wrote is: the name itself, one of their nicknames, or their first name when only one person
 *  has it. Data only (the household's names and nicknames): no word is given a meaning here. */
export function personOf(word: string, people: HPerson[]): string | null {
  const w = word.trim();
  if (!w) return null;
  const hit = people.find((p) => same(p.name, w)) ?? null;
  if (hit) return hit.name;
  const nick = people.filter((p) => p.nicknames.some((n) => same(n, w)));
  if (nick.length === 1) return nick[0].name;
  const first = people.filter((p) => same(p.name.split(/\s+/)[0], w) || same(w.split(/\s+/)[0], p.name));
  if (first.length === 1) return first[0].name;
  if (first.length > 1) return null;
  // Another spelling of one name, as a voice transcript writes it ("Agasti" for Agastya): the one person it can be.
  const spelt = people.filter((p) => [p.name, ...p.nicknames].some((n) => sameNameSpelt(n, w)));
  return spelt.length === 1 ? spelt[0].name : null;
}

/** A slot name as written resolved to one of `slots`: the same name, else the one slot a word of it names alone ("tiffin" is
 *  "Kabir's tiffin"; "Kavya's breakfast" with no such slot is "Breakfast"). Null when none or several. */
export function resolveSlot(word: string, slots: string[]): string | null {
  const hit = slots.find((s) => same(s, word));
  if (hit) return hit;
  const words = (s: string) => plainWords(s.replace(/['’]s\b/gi, "")).split(" ").filter(Boolean);
  // "<person>'s <meal>" is that meal: the person's own slot of it when there is one, else the main meal; never another slot of
  // theirs (eval h4: "Karan's breakfast" went to "Karan's tiffin" once "Sarojini's breakfast" made "breakfast" name two slots).
  const ws = words(word), last = ws[ws.length - 1], meal = SLOTS.find((m) => m.toLowerCase() === last);
  if (meal && ws.length > 1) {
    const own = slots.filter((s) => !same(s, meal) && words(s).includes(last) && ws.slice(0, -1).some((w) => words(s).includes(w)));
    return own.length === 1 ? own[0] : slots.find((s) => same(s, meal)) ?? null;
  }
  // A word naming a main meal ("lunch box") never lands on a slot named for another meal ("Agastya's breakfast box"): with
  // no slot of its own the row is asked about, never moved (eval h18: the lunch box's dishes went to the breakfast box).
  const meals = SLOTS.map((m) => m.toLowerCase()).filter((m) => ws.includes(m));
  // A packed meal ("lunch box") is only ever a packed meal: never the main meal it is named for, nor a person's own plate.
  const isBox = (s: string) => words(s).some((w) => BOX_WORDS.includes(w)), box = isBox(word);
  const other = (s: string) => (meals.length > 0 && words(s).some((w) => SLOTS.some((m) => m.toLowerCase() === w) && !meals.includes(w)))
    || (box && !isBox(s));
  const named = new Set<string>();
  for (const w of ws) {
    const has = slots.filter((s) => words(s).includes(w) && !other(s));
    if (has.length === 1) named.add(has[0]);
  }
  if (named.size) return named.size === 1 ? [...named][0] : null;
  // A packed meal by another name ("school tiffin" for the "Snack box", "dabba" for "Nila's lunch box"): the one slot that is a
  // packed meal.
  if (box) {
    const boxes = slots.filter((s) => isBox(s) && !other(s));
    if (boxes.length === 1) return boxes[0];
  }
  return null;
}
/** The words a family names a packed meal by. */
const BOX_WORDS = ["tiffin", "box", "lunchbox", "dabba", "tiffinbox"];

// ── The checks (§4.2): structure only ──

const DAY_TOKENS = new Set<string>(LINT_DAY_WORDS), COUNT_TOKENS = new Set<string>(LINT_COUNT_WORDS), FREQUENCY_TOKENS = new Set<string>(LINT_FREQUENCY_WORDS);
const hasFrequencyWord = (q: string) => plainWords(q).split(" ").some((w) => FREQUENCY_TOKENS.has(w));
const hasDayWord = (q: string) => plainWords(q).split(" ").some((w) => DAY_TOKENS.has(w));
const hasCount = (q: string) => /\d/.test(q) || plainWords(q).split(" ").some((w) => COUNT_TOKENS.has(w));
/** The how-often lint (J5): a quote with a day word, a number or a frequency word. */
export const quoteHasHowOften = (q: string): boolean => hasDayWord(q) || hasCount(q) || hasFrequencyWord(q);

/** Words inside a line, whole words (both in plain words). */
const wordsIn = (line: string, words: string): boolean => { const w = plainWords(words); return !!w && ` ${line} `.includes(` ${w} `); };
/** A dish's how-often words checked (§4.2): they are said in one sentence of the family's together with the dish (its quote or its name);
 *  days need a day word in them, a count a number, "daily" a day word; days that are the dish's meal's own days say nothing of
 *  the dish. What is not backed is dropped (logged in `dropped`). Structure only: which words mean what is the model's read. */
export function backHowOften(d: ReadDish, said: string[], slotDays: Weekday[], dropped: string[]): void {
  if (!d.frequency && !d.days) return;
  const what = () => JSON.stringify({ frequency: d.frequency, days: d.days });
  // The sentence with the dish's own quote first, else one naming it: "luchi with alur dom on Sunday" is not "luchi on Sunday".
  const withQuote = d.often ? said.findIndex((l) => wordsIn(l, d.often) && wordsIn(l, d.quote)) : -1;
  const at = withQuote >= 0 ? withQuote : d.often ? said.findIndex((l) => wordsIn(l, d.often) && namedIn(d.name, [l])) : -1;
  d.oftenAt = at >= 0 ? at : undefined;
  if (at < 0) { dropped.push(`how often for ${d.name} ${what()}: ${d.often ? `"${d.often}" is not said with it` : "no words of the family say it"}`); d.frequency = null; d.days = null; return; }
  if (d.days && !hasDayWord(d.often) && !hasDayWord(d.oftenQuote || d.quote)) { dropped.push(`days for ${d.name} (${d.days.join(", ")}): no day in "${d.often}"`); d.days = null; }
  if (d.days && slotDays.length && d.days.length === slotDays.length && d.days.every((x) => slotDays.includes(x))) { dropped.push(`days for ${d.name}: the meal's own days`); d.days = null; }
  if (d.frequency === "daily" && !hasDayWord(d.often)) { dropped.push(`daily for ${d.name}: "${d.often}" says no day`); d.frequency = null; }
  if (d.frequency?.endsWith("/week") && !hasCount(d.often)) { dropped.push(`${d.frequency} for ${d.name}: no count in "${d.often}"`); d.frequency = null; }
}

/** How many dishes may share one how-often phrase of one sentence before it is the whole list's, not each dish's: "rice, dal,
 *  a sabzi and curd most days" says what the meal is, not that each dish comes most days (the meal keeps that shape). */
export const SHARED_OFTEN_MIN = 3;
/** Drop how often from the dishes that share one sentence's how-often words with SHARED_OFTEN_MIN or more others (structure:
 *  the same words at the same place, given to many dishes). */
export function dropShared(library: ReadDish[], dropped: string[]): void {
  const groups = new Map<string, ReadDish[]>();
  for (const d of library) if ((d.frequency || d.days) && d.oftenAt !== undefined) {
    const k = `${d.oftenAt}|${plainWords(d.often)}|${plainWords(d.oftenQuote ?? "")}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  // Counted by dish, not by row: "paratha on Sunday" read at three meals is one dish's days.
  for (const g of groups.values()) if (new Set(g.map((d) => dishKey(d.name))).size >= SHARED_OFTEN_MIN) {
    dropped.push(`how often for ${g.map((d) => d.name).join(", ")}: "${g[0].often}" is said of the whole list`);
    for (const d of g) Object.assign(d, { frequency: null, days: null, shared: true });
  }
}

/** The whats a rule is always hard in; swap, require and note may be soft (with a frequency). */
const HARD_ONLY: RuleWhat[] = ["veg", "egg", "no_eggs", "avoid", "only", "fasting", "cap"];
/** The fields a checked rule needs besides its what, each with what it says in words; without one, it is kept as a note (not
 *  checked) and re-read once (H6). */
type RuleField = "items" | "who" | "to" | "per_meal" | "days";
const NEEDS: Partial<Record<RuleWhat, RuleField[]>> = {
  avoid: ["items"], only: ["items", "who"], swap: ["items", "to"], require: ["items"], cap: ["per_meal"], fasting: ["who", "days"],
};
const FIELD_WORDS: Record<RuleField, string> = { items: "the foods it is about", who: "whom it is for", to: "what they have instead",
  per_meal: "how many dishes", days: "which days" };
/** The fields a rule of its what needs and does not have. */
/** Words saying someone does not like or eat a food ("he doesn't like upma", "she hates karela", "won't eat cabbage"). */
export const saysDislike = (quote: string): boolean =>
  /\b(?:doesnt|does not|dont|do not|didnt|wont|will not|never|not) (?:like|eat|want|enjoy|touch)\b|\bdislikes?\b|\bhates?\b|\bnot fond of\b|\bfussy\b|\bpicky\b/.test(plainWords(quote));
/** Words naming a fast by the moon or the month, which falls on no fixed weekday. */
export const saysMonthlyFast = (quote: string): boolean =>
  /\b(?:ekadashi|ekadasi|ekadeshi|amavasya|amavasai|purnima|poornima|pournami|pournima|sankashti|sankatahara|pradosh(?:am)?|chaturthi|shivratri|full moon|new moon|twice a month|once a month|every month|a month|monthly|fortnight(?:ly)?|every two weeks)\b/.test(plainWords(quote));
/** The family's weekday words (the lint's day words up to "daily": the days by name, weekend, weekday). */
const WEEKDAY_TOKENS = new Set<string>(LINT_DAY_WORDS.slice(0, LINT_DAY_WORDS.indexOf("daily")));
const namesWeekday = (quote: string): boolean => plainWords(quote).split(" ").some((w) => WEEKDAY_TOKENS.has(w));
/** The people at home a quote names: by name, first name or nickname, or another spelling of one (a voice note's "Agasti"). */
export function peopleIn(quote: string, people: HPerson[]): string[] {
  const words = plainWords(quote).split(" ").filter((w) => w.length >= 4);
  return people.filter((p) => [p.name, p.name.split(/\s+/)[0], ...p.nicknames].some((n) => namedIn(n, [quote])
    || words.some((w) => sameNameSpelt(n, w)))).map((p) => p.name);
}
/** Words without a count before them ("two parathas": "parathas"). */
export const withoutCount = (words: string): string => {
  const [first, ...rest] = words.trim().split(/\s+/);
  return rest.length && (COUNT_TOKENS.has(first.toLowerCase()) || /^\d+$/.test(first)) ? rest.join(" ") : words.trim();
};
/** A swap whose "to" is no more than the food it is in place of ("roti" to "two rotis"). */
export const sameFoodSwap = (items: string[], to: string): boolean => {
  const from = items.map((w) => JSON.stringify(resolveTargets(w))), got = JSON.stringify(resolveTargets(to));
  return from.length === 1 && from[0] === got;
};
export const missingOf = (r: ReadRule): RuleField[] => (NEEDS[r.what] ?? []).filter((f) => {
  const v = r[f];
  return Array.isArray(v) ? !v.length : !v;
});
/** A rule kept as a note for a field it lacks (H6): its quote, its what as read, and the fields left out. */
export type Incomplete = { quote: string; what: RuleWhat; missing: RuleField[];
  /** A soft note that names a food and a how-often (J4): the foods it names, and how often it said. */ foods?: string[]; frequency?: string };
/** The re-read's words for an incomplete rule: "the swap 'millets are good for her' has no 'to' (what they have instead)". */
export const incompleteLine = (x: Incomplete): string => x.foods?.length
  ? `the note '${x.quote}' names ${x.foods.join(" and ")} and '${x.frequency}': is it a rule to plan it (require) or to swap something for it?`
  : `the ${x.what} '${x.quote}' has no ${x.missing.map((f) => `'${f}' (${FIELD_WORDS[f]})`).join(" and no ")}`;
/** A rule's identity: two notes are two rules by their words (H6: "less salt" and "less oil" for one person are both kept); a
 *  food is what it names, however spelt ("eggs", "egg", "egg dishes" are one food). */
export const ruleKey = (r: Pick<ReadRule, "what" | "who" | "items" | "slots" | "days" | "to" | "when_present"> & { quote?: string }): string =>
  JSON.stringify([r.what, r.who?.toLowerCase() ?? null, uniq((r.items ?? []).map((w) => JSON.stringify(resolveTargets(w)))).sort(), [...(r.slots ?? [])].map((s) => s.toLowerCase()).sort(), [...(r.days ?? [])].sort(), r.to?.toLowerCase() ?? null,
    ...(r.what === "note" ? [plainWords(r.quote ?? "")] : []), ...(r.when_present?.length ? [r.when_present.map((p) => p.toLowerCase()).sort()] : [])]);

/** Words that say no eggs: "no eggs", "doesn't eat eggs", "won't touch anda", "without egg", "eggless", "pure veg". Only to
 *  back a no_eggs rule the reader left out beside a person's vegetarian rule. */
export function saysNoEggs(line: string): boolean {
  const l = plainWords(line);
  return /\bpure (?:veg|vegetarian)\b|\beggless\b/.test(l)
    || /\b(?:no|not|without|never|nor|doesnt|dont|wont|cant|avoids?)(?: (?:eat|eats|eating|have|has|take|takes|touch|touches|even|any|like|likes))* (?:eggs?|anda|ande|andaa)\b/.test(l)
    // "no fish, meat, eggs, onion or garlic": eggs in the list after the no.
    || /\b(?:no|not|without|never)(?: (?:fish|meat|chicken|mutton|seafood|prawns?|beef|pork|non veg|nonveg|onions?|garlic|or|and|nor|any))+ (?:eggs?|anda|ande)\b(?! (?:are|is) (?:fine|ok|okay|allowed))/.test(l);
}

export type Checked = { read: SetupRead; dropped: string[]; asks: string[]; noted: string[]; lint: ReadDish[]; slotDays: Map<string, Weekday[]>;
  /** The rules kept as notes for a field they lack (H6): re-read once. */ incomplete: Incomplete[];
  /** The drops a measured rule recorded itself (ruleImpact). */ ruled: string[] };

/** Whether a note's words are the cook's own limit or words about the cook (its words hold the cook's limit, or the other way round). */
function aboutTheCook(quote: string, cook: SetupRead["cook"]): boolean {
  const norm = (t: string | null | undefined) => (t ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const q = norm(quote);
  if (!q || !cook) return false;
  return [cook.limits_words, cook.quote].map(norm).some((c) => c.length >= 8 && (q.includes(c) || c.includes(q)));
}

/** The read made safe to store: what the family did not say is dropped, unknown names are asked, slots resolved. */
export function checkRead(read: SetupRead, ctx: { household: Household; said: string[]; sentences?: string[]; oftenFailed?: boolean }): Checked {
  const dropped: string[] = [], asks: string[] = [], noted: string[] = [], lint: ReadDish[] = [], incomplete: Incomplete[] = [], ruledOut: string[] = [];
  /** A drop by one of the rules measured on its own (ruleImpact): said once by its id, never again as a generic drop. */
  const ruled = (rule: string, quote: string, before: unknown, line: string) => { dropped.push(line); ruledOut.push(line); ruleImpact({ stage: "setup", rule, quote, before, after: null, effect: "dropped" }); };
  const people = ctx.household.people, said = ctx.said;
  // A household word ("the family", "everyone") is the whole house: never a person to ask about; a relation's word ("kid") is
  // no name to ask about either (owner, 29 Nov).
  const ask = (name: string) => {
    if (isUnnamedPlaceholder(name)) return;
    const a = whoAsk(name); if (!isHouseWord(name) && !asks.includes(a)) asks.push(a);
  };
  const known = (names: string[]): string[] => names.flatMap((n) => { const p = personOf(n, people); if (!p) ask(n); return p ? [p] : []; });

  // Slots: the three main ones always; a custom or add-on one only when the family named it.
  const slots: ReadSlot[] = [];
  for (const s of read.slots) {
    const main = SLOTS.find((m) => same(m, s.name));
    if (slots.some((x) => same(x.name, s.name))) continue;
    if (main) {
      // A main meal's people left out only because they are away on weekdays (school, office: household.weekly) are its
      // people still: the weekly absences take them off those days, never the weekend's (eval h6: no children at Sunday lunch).
      let usual = uniq(known(s.usual_people));
      const out = people.map((p) => p.name).filter((p) => !usual.includes(p));
      const weekdaysOnly = (p: string) => (ctx.household.weekly ?? []).some((w) => w.person === p && w.where !== "home" && w.weekdays.length > 0 && w.weekdays.every((d) => WEEKDAYS.indexOf(d) < 5));
      if (usual.length && out.length && out.every(weekdaysOnly)) usual = [];
      slots.push({ ...s, name: main, kind: "main", addon_of: null, after: null, usual_people: usual }); continue;
    }
    if (!saidByFamily(s.quote, said)) { dropped.push(`the ${s.name} ("${s.quote}"): not something the family said`); continue; }
    // A box of someone not known yet waits for who they are (the one confirm), never a box of no one (manual test, 30 Nov).
    const owner = /^(.+?)['’]s\s/.exec(s.name)?.[1];
    if (owner && !isHouseWord(owner) && !personOf(owner, people)) { ask(owner); ruled("setup.boxOfUnknown", s.quote, s.name, `the ${s.name}: ${owner} is not someone known yet`); continue; }
    const usual = uniq(known(s.usual_people));
    let kind: SlotKind = s.kind === "addon" ? "addon" : "custom";
    const addon_of = kind === "addon" ? SLOTS.find((m) => same(m, s.addon_of ?? "")) ?? null : null;
    if (kind === "addon" && !addon_of) kind = "custom";
    if (kind === "addon" && !usual.length) { dropped.push(`the ${s.name}: nobody at home it is for`); continue; }
    // A person's own meal in place of a main meal (class 3: "she eats before sunset, on her own"): a meal of theirs alone, not
    // beside the family's (an add-on's people eat the main meal too, and it goes where the main meal goes, out or ordered in).
    // The meal it is eaten in place of is the read's own field, never the meal it comes after (eval h1/h18: a school box
    // "after Breakfast" is in place of Lunch); a box with people and none keeps its place from `after`.
    const instead_of = s.instead_of && usual.length ? SLOTS.find((m) => same(m, s.instead_of!)) ?? null : null;
    if (instead_of) { slots.push({ ...s, kind: "custom", addon_of: null, after: instead_of, usual_people: usual, instead_of }); continue; }
    slots.push({ ...s, kind, addon_of, after: SLOTS.find((m) => same(m, s.after ?? "")) ?? null, usual_people: usual, instead_of: null,
      ...(same(s.instead_of ?? "", "none") && kind === "custom" ? { also_eats: true } : {}) });
  }
  for (const m of SLOTS) if (!slots.some((s) => s.name === m))
    slots.push({ name: m, kind: "main", addon_of: null, after: null, usual_people: [], days: [], skip_days: [], quote: "" });
  // Design 06: a box or tiffin in place of a main meal with no food of its own told takes the family's meal ("the usual for
  // both"): it is no meal of its own, its people keep the family's meal, and a lunch box is their lunch carried from home.
  const ownFood = (name: string) => [...read.library, ...read.meals].some((x) => same(resolveSlot(x.slot, slots.map((y) => y.name)) ?? "", name));
  const following = slots.filter((x) => x.instead_of && isBoxName(x.name) && !ownFood(x.name));
  const followed = following.map((x) => ({ slot: x.name, people: x.usual_people,
    quotes: [x.quote, ...read.links.filter((l) => same(resolveSlot(l.slot, slots.map((y) => y.name)) ?? "", x.name)).map((l) => l.quote)].filter(Boolean) }));
  for (const x of following) {
    dropped.push(`the ${x.name}: no food of its own told, it takes the family's ${x.instead_of!.toLowerCase()}`);
    slots.splice(slots.indexOf(x), 1);
  }
  // B7 (spec 2026-11-29): a box that is the family's meal as made with extras of its own ("whatever breakfast we make, and one
  // fruit and soaked almonds with it") is no meal in place of that one: its people eat the family's meal, and the extras are an
  // add-on beside it, theirs. A swap's dish saved at the box is no extra (it is the person's rule).
  const names0 = slots.map((y) => y.name), swapKeys = swapItems(read.rules.filter((r) => r.hard) as Rule[]).flatMap((w) => w.keys);
  const extrasOf = (name: string) => read.library.filter((d) => same(resolveSlot(d.slot, names0) ?? "", name) && !swapKeys.includes(dishKey(d.name)));
  // The family's own words for the whole plate (a link of the dishes read, quoted), not the home read's field alone.
  const wholeMeal = (x: ReadSlot) => read.links.some((l) => same(resolveSlot(l.slot, names0) ?? "", x.name) && same(l.from, x.instead_of ?? "") && !l.words.trim());
  const extrasBoxes = slots.filter((x) => x.kind === "custom" && x.instead_of && isBoxName(x.name) && wholeMeal(x) && extrasOf(x.name).length);
  for (const x of extrasBoxes) {
    dropped.push(`the ${x.name}: the family's ${x.instead_of!.toLowerCase()} with ${extrasOf(x.name).map((d) => d.name.toLowerCase()).join(" and ")} beside it, an add-on`);
    const { home_meal: _h, home_part: _p, ...rest } = x;
    slots.splice(slots.indexOf(x), 1, { ...rest, kind: "addon", addon_of: x.instead_of!, after: null, instead_of: null, extras: true });
  }
  const carried = following.filter((x) => x.instead_of === "Lunch").flatMap((x) => x.usual_people.map((person) => ({ person, lunch: "carries" as const, quote: x.quote })));
  // The main meal of a person who has their own in its place is cooked for the others (its people said plainly in the read-back,
  // so the family can correct it); its change stands on the family's words for that meal of theirs.
  // A box on some days only (a school box, Mon–Fri) takes its people off the meal on its days alone: the plan does that day by
  // day (planDays), so the meal keeps them for the other days (§5.4).
  for (const s of slots.filter((x) => x.instead_of && (!x.days.length || x.days.length === 7))) {
    const main = slots.find((x) => x.name === s.instead_of)!;
    const others = (main.usual_people.length ? main.usual_people : people.map((p) => p.name)).filter((p) => !s.usual_people.includes(p));
    if (!others.length) continue;
    main.usual_people = others;
    if (!main.quote) main.quote = s.quote;
  }
  // Weekday lunch as the replies say it, by the household's names.
  const said_lunch = read.weekday_lunch.flatMap((w) => { const p = personOf(w.person, people); return p ? [{ ...w, person: p }] : []; });
  const weekday_lunch = [...said_lunch, ...carried.filter((c) => !said_lunch.some((w) => w.person === c.person))];
  // An extras add-on of Lunch read with no days (D6: "I take 4 boiled eggs and some salad with it", carried to work) goes with
  // the lunch its people carry: on their carrying days, never every day. A person's weekday lunch: the replies' word, else
  // household.weekly's; their days: their weekly entries', else Mon–Fri (as the plan reads a lunch said with no weekly entry:
  // planDays withLunchSaid). Left as read when anyone of its people does not carry lunch.
  // Days at home are no carrying days (as planDays and lunchLine read household.weekly); each entry's own lunch counts, the
  // replies' word winning over every entry of that person (withLunchSaid).
  const weeklyOf = (p: string) => (ctx.household.weekly ?? []).filter((w) => w.person === p && w.where !== "home" && w.weekdays.length);
  const carryDays = (p: string): Weekday[] | null => {
    const said = weekday_lunch.find((w) => w.person === p)?.lunch ?? null, ws = weeklyOf(p);
    if (!ws.length) return said === "carries" ? ["Mon", "Tue", "Wed", "Thu", "Fri"] : null;
    const days = uniq(ws.filter((w) => (said ?? w.lunch) === "carries").flatMap((w) => w.weekdays));
    return days.length ? days : null;
  };
  for (const s of slots) if (s.kind === "addon" && s.extras && s.addon_of === "Lunch" && !s.days.length && s.usual_people.length) {
    const each = s.usual_people.map(carryDays);
    if (each.every((d): d is Weekday[] => !!d)) s.days = WEEKDAYS.filter((d) => each.some((x) => x.includes(d)));
  }
  const slotNames = slots.map((s) => s.name);
  // The days each meal is cooked at home: its days less the days it is eaten out or ordered in ("weekday lunch is ..." where
  // weekend lunch is out names the meal's days, not the dish's).
  const slotDays = new Map(slots.map((s) => [s.name, (s.days.length ? s.days : [...WEEKDAYS]).filter((d) => !(s.skip_days ?? []).some((x) => x.day === d))]));
  const slotOf = (w: string) => resolveSlot(w, slotNames);

  // H16: a read with no cook (none, or one with no days and no visits) where household.help lists one: that cook, her days and
  // a visit per entry, with the read's name, limits and words laid on. Help lists a cook, so a cook is saved. With
  // none listed, a cook the read gives only limits of is no cook (as before H16), and a note about her stays the family's.
  const help = ctx.household.cooks ?? [];
  const thin = !read.cook || (!read.cook.days.length && !read.cook.visits.length);
  const cook0: Cook | null = thin && help.length
    ? { name: read.cook?.name ?? help.find((c) => c.name)?.name ?? null, days: WEEKDAYS.filter((d) => help.some((c) => c.days.includes(d))),
      visits: help.flatMap((c): Visit[] => (c.at || c.meals.length ? [{ ...(c.at ? { at: c.at } : {}), ...(c.meals.length ? { meals: c.meals } : {}) }] : [])),
      limits_words: read.cook?.limits_words ?? null, quote: read.cook?.quote ?? "" }
    : read.cook && (read.cook.name || !thin) ? read.cook : null;
  // Rules.
  const rules: ReadRule[] = [];
  for (const r0 of read.rules.flatMap((r) => forBoxPeople(r, following))) {
    let r: ReadRule = { ...r0 };
    const what = `${r.what}${r.who ? ` for ${r.who}` : ""}${r.items?.length ? ` ${r.items.join(", ")}` : ""} ("${r.quote}")`;
    if (!saidByFamily(r.quote, said)) { dropped.push(`${what}: not something the family said`); continue; }
    // A complaint about the plan is the feedback's to act on, never a standing rule; an avoid of no food says nothing (round 10).
    if (aboutThePlan(r.quote)) { ruled("ruleScope.aboutThePlan", r.quote, what, `${what}: about the plan, not a standing rule`); continue; }
    if (saysNoFood(r)) { ruled("ruleScope.saysNoFood", r.quote, what, `${what}: no food said`); continue; }
    if (r.who && isHouseWord(r.who)) r = { ...r, who: null };
    if (r.who) {
      const p = personOf(r.who, people);
      if (!p) { ask(r.who); dropped.push(`${what}: ${r.who} is not someone at home`); continue; }
      r.who = p;
    }
    // The people it waits for: a person at home by their saved name, a visitor by the family's word.
    if (r.when_present?.length) r.when_present = uniq(r.when_present.map((w) => personOf(w, people) ?? w));
    // The meal it is about, as their sentence says (ruleScope.ts): "lemon rice is lunch, not dinner" is flavoured rice off dinner,
    // never lemon rice off every meal; "at dinner ... no rice" is his dinner's.
    const q = plainWords(r.quote);
    const sentence = (ctx.sentences ?? said).find((x) => !!q && plainWords(x).includes(q)) ?? null;
    const scoped = scopedToMeal(r, sentence);
    if (scoped !== r && scoped.slots?.every((w) => !!slotOf(w))) {
      ruleImpact({ stage: "setup", rule: "ruleScope.scopedToMeal", quote: r.quote, before: { items: r.items, slots: r.slots ?? null }, after: { items: scoped.items, slots: scoped.slots }, effect: "rescoped" });
      r = scoped;
    }
    // Kept off the whole table while they are there, when their words say so (ruleScope whileHere), beside their own rule.
    const house = whileHere(r, sentence);
    if (house && !rules.some((x) => ruleKey(x) === ruleKey(house))) {
      rules.push(house);
      ruleImpact({ stage: "setup", rule: "ruleScope.whileHere", quote: r.quote, before: { who: r.who }, after: { who: null, when_present: house.when_present }, effect: "added" });
    }
    if (r.slots) {
      // A rule said of a box that takes the family's meal holds at that meal.
      const found = r.slots.map((w) => slotOf(w) ?? following.find((x) => same(x.name, w))?.instead_of ?? null);
      if (found.some((s) => !s)) {
        noted.push(`"${r.quote}": not saved, there is no meal called ${r.slots.filter((_, i) => !found[i]).join(", ")}`);
        continue;
      }
      r.slots = uniq(found as string[]);
      // Days that are just its meals' own days (a tiffin's school days) say nothing more: every day of those meals.
      const own = uniq(r.slots.flatMap((n) => slots.find((x) => x.name === n)?.days ?? []));
      if (r.days && own.length && r.slots.every((n) => slots.find((x) => x.name === n)?.days.length) && r.days.length === own.length && r.days.every((d) => own.includes(d))) r.days = null;
    }
    // A fast by the moon or the month ("Ekadashi", "twice a month") falls on no weekday: never a weekly fast on its days (the
    // eval's noted Ekadashi saved Mon–Sun); kept as a note in their words, no days. One that names its weekdays keeps them.
    if (r.what === "fasting" && r.days?.length && saysMonthlyFast(r.quote) && !namesWeekday(r.quote)) {
      dropped.push(`${what}: a fast by the moon or the month is on no weekday, kept as a note`);
      r = { ...r, what: "note", days: null, fast: null, fasting_food: null };
    }
    // A swap said in words that name other people at home and not its person ("my dad takes two parathas. Ankita takes two
    // rotis" read for the child too): theirs, not this person's.
    if (r.what === "swap" && r.who) {
      const named = peopleIn(r.quote, people);
      if (named.length && !named.includes(r.who)) { dropped.push(`${what}: its words name ${named.join(", ")}, not ${r.who}`); continue; }
    }
    // A swap's food without its count ("two parathas" is parathas: how many is their portion), so it is typed as that food.
    if (r.what === "swap" && r.to) r.to = withoutCount(r.to);
    // B6: a swap for a dish someone does not like holds each time that dish is made: hard ("some days" is how often it comes).
    if (r.what === "swap" && !r.hard && saysDislike(r.quote)) r.hard = true;
    // "One sabji is good enough" at a meal is how many of that food a plate has, never a cook's limit: a cap of that food
    // (owner, 29 Nov). A cap that is the cook's says no food.
    if (r.what === "cap" && !r.items?.length && !aboutTheCook(r.quote, cook0)) { const foods = foodWordsIn(r.quote); if (foods.length) r.items = foods.map(tagOf); }
    if (HARD_ONLY.includes(r.what)) r.hard = true;
    if (r.what === "note") r.hard = false;
    if (r.hard && r.frequency) { dropped.push(`how often for ${what}: a hard rule holds every time`); r.frequency = null; }
    if (r.what !== "fasting") { r.fasting_food = null; r.fast = null; }
    if (r.what !== "cap") r.per_meal = null;
    const missing = missingOf(r);
    if (missing.length) {
      dropped.push(`${what}: not complete for a ${r.what} rule (no ${missing.join(", ")}), kept as a note`);
      if (!incomplete.some((x) => x.quote === r.quote && x.what === r.what)) incomplete.push({ quote: r.quote, what: r.what, missing });
      r = { ...r, what: "note", items: null, to: null, per_meal: null, fasting_food: null };
    }
    // A swap to the same food ("Ankita takes two rotis" read as roti to "two rotis"): how much of the meal's own food someone
    // takes, no rule.
    if (r.what === "swap" && r.to && r.items?.length && sameFoodSwap(r.items, r.to)) { dropped.push(`${what}: "${r.to}" is the same food, no swap`); continue; }
    // A note that is only the cook's limit again ("Yes, she has two hours, so 3 to 4 dishes in all"): the cook keeps it, not
    // the family's notes (onboarding run 24 showed it under "All week" in the plan).
    if (r.what === "note" && !r.who && aboutTheCook(r.quote, cook0)) { dropped.push(`${what}: the cook's limit, kept with the cook`); continue; }
    if (rules.some((x) => ruleKey(x) === ruleKey(r))) continue;
    // B6 (spec 2026-11-29): a note about a dish someone does not like ("on some days when he doesn't like what we made, like
    // upma, we make something else for him") is their own dish on those days: a swap, re-read once as one; never a how-often
    // to plan the dish they dislike ("Should I plan upma for Agastya 2–3 times a week?").
    if (r.what === "note" && saysDislike(r.quote)) {
      if (r.frequency) { dropped.push(`how often for ${what}: a dislike's "${r.frequency}" is how often they swap, not how often to plan the dish`); r = { ...r, frequency: null }; }
      if (r.who && !incomplete.some((x) => x.quote === r.quote)) incomplete.push({ quote: r.quote, what: "swap", missing: ["items", "to"] });
    }
    // J4: a soft note with a how-often whose words name a food the catalog places is a rule the reader wrote down as a note: re-read.
    // One person's portion on their plate ("a little extra ghee on her chapati") is no dish to plan: never asked (owner, 29 Nov).
    if (r.what === "note" && !r.hard && r.frequency && !incomplete.some((x) => x.quote === r.quote) && !(r.who && portionNote(r.quote))) {
      const foods = foodWordsIn(r.quote);
      if (foods.length) incomplete.push({ quote: r.quote, what: "note", missing: [], foods, frequency: r.frequency });
    }
    // A portion note that counts an item ("Ankita takes, uh, two rotis") keeps the item it counts, as one (roti), with its
    // person: the plan says it only where that item is on their plate (makePlan countedItems). Only a food the catalog knows.
    if (r.what === "note" && !r.hard && !r.frequency && !r.items?.length) {
      const counted = countedWords(r.quote).filter((w) => !!matchDish(w));
      if (counted.length) r = { ...r, items: counted };
    }
    rules.push(r);
  }
  // Each rule's targets typed once, here (§5.2, targets.ts): its words still kept (items, to) for the Family page's text.
  const typed = (r: ReadRule): ReadRule => {
    const targets = targetsOf({ what: r.what, items: r.items ?? null, targets: null });
    return { ...r, targets: targets.length ? targets : null, gives: r.what === "swap" && r.hard && r.to ? resolveGives(r.to) : null };
  };

  // Eggs for some people in a vegetarian house ("Vegetarian. Eggs okay for Vivaan and Varun"): the others eat none, else the
  // exception says nothing. The reader is asked for their no_eggs rules; any it left out are added here (eval h13: egg
  // paratha went to the two not named). Structure only: a house veg rule, no house egg rule, egg rules for named people.
  const eggFor = rules.filter((r) => r.what === "egg" && r.who);
  if (eggFor.length && rules.some((r) => r.what === "veg" && !r.who) && !rules.some((r) => (r.what === "egg" || r.what === "no_eggs") && !r.who)) {
    for (const p of people) if (!rules.some((r) => (r.what === "egg" || r.what === "no_eggs") && r.who === p.name)) {
      rules.push({ hard: true, what: "no_eggs", who: p.name, quote: eggFor[0].quote, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null, fasting_food: null });
    }
  }

  // A person's vegetarian rule with their no-eggs words beside it ("<person> is vegetarian and won't touch eggs"): their
  // no_eggs rule, when the reader left it out (eval h8: read once in three). Backed by the veg rule's own words, or a reply
  // that names that person and nobody else at home and says no eggs; an egg rule of theirs wins.
  const names = (p: HPerson) => [p.name, ...p.nicknames];
  for (const v of rules.filter((r) => r.what === "veg" && r.who)) {
    if (rules.some((r) => r.who === v.who && (r.what === "no_eggs" || r.what === "egg"))) continue;
    const me = people.find((p) => p.name === v.who);
    if (!me) continue;
    const others = people.filter((p) => p !== me).flatMap(names);
    // Sentence by sentence first ("Baba is diabetic. Ma is vegetarian, no fish, meat, eggs" is two people's), then whole replies.
    const own = (ls: string[]) => ls.filter((l) => names(me).some((n) => namedIn(n, [l])) && !others.some((n) => namedIn(n, [l])));
    const line = [v.quote, ...own(ctx.sentences ?? []), ...own(said)].find(saysNoEggs);
    if (line) rules.push({ hard: true, what: "no_eggs", who: v.who, quote: line, slots: null, days: null, items: null, to: null, frequency: null, per_meal: null, fasting_food: null });
  }

  // The library: a dish on a slot that exists, said by the family; its days or count backed by its quote.
  const library: ReadDish[] = [];
  for (const d0 of read.library) {
    const slot = slotOf(d0.slot);
    if (!slot) { dropped.push(`${d0.name} at ${d0.slot}: no such meal`); continue; }
    const d: ReadDish = { ...d0, slot };
    const quoted = saidByFamily(d.quote, said);
    if (!quoted && !namedIn(d.name, said)) { dropped.push(`${d.name} ("${d.quote}"): not something the family said`); continue; }
    backHowOften(d, ctx.sentences ?? said, slotDays.get(slot) ?? [], dropped);
    const had = library.find((x) => dishKey(x.name) === dishKey(d.name) && x.slot === d.slot);
    if (had) {
      had.frequency ??= d.frequency;
      if (d.days) had.days = WEEKDAYS.filter((x) => had.days?.includes(x) || d.days!.includes(x));
      if ((d.frequency || d.days) && d.said && d.said !== had.said) had.said = had.said && (had.frequency || had.days) ? `${had.said}; ${d.said}` : d.said;
      if (!had.often && d.often) Object.assign(had, { often: d.often, oftenAt: d.oftenAt, oftenQuote: d.oftenQuote });
      continue;
    }
    library.push(d);
  }
  dropShared(library, dropped);
  // With the often read failed (H5), no dish has its how-often words: every dish named in a family sentence with a day or count
  // word is linted, not only one whose own quote has one ("if we make egg curry" beside "on Saturdays we make egg curry sometimes").
  const daySentences = ctx.oftenFailed ? (ctx.sentences ?? said).filter(quoteHasHowOften) : [];
  // A frequency word (J5) in the sentence that names a dish is spotted with the often read answered too: "usually X ... or sometimes Y".
  const frequencySentences = (ctx.sentences ?? said).filter(hasFrequencyWord);
  for (const d of library) {
    if (d.frequency || d.days || d.shared) continue;
    // A dish read without its words: the family's sentence that names it ("Sunday dinner ... something simple like pasta").
    if (!d.quote?.trim()) d.quote = said.find((l) => namedIn(d.name, [l]) && quoteHasHowOften(l)) ?? d.quote;
    if (d.quote && quoteHasHowOften(d.quote) && saidByFamily(d.quote, said)) lint.push(d);
    else if (namedIn(d.name, daySentences) || namedIn(d.name, frequencySentences)) lint.push(d);
  }

  // The meals (design 06): each at a meal that exists, said by the family; each dish named in one is in the library too.
  // Each meal as the family's sentences hold it (owner, 29 Nov): one day's dish never a usual plate's, a meal by itself with only
  // what was said with it, a side said of one dish on that dish's plates.
  const asTold: Said = { sentences: ctx.sentences ?? said, howOften: quoteHasHowOften };
  let meals: ReadMeal[] = [];
  for (const m of read.meals) {
    const slot = slotOf(m.slot);
    if (!slot) { dropped.push(`the ${m.slot} meal "${m.quote}": no such meal`); continue; }
    if (!saidByFamily(m.quote, said)) { dropped.push(`the ${slot} meal "${m.quote}": not the family's words`); continue; }
    const kept = withOwnParts(asSaid({ ...m, slot }, asTold), asTold);
    if (JSON.stringify(kept.parts) !== JSON.stringify(m.parts) || kept.oneDay) dropped.push(`the ${slot} meal "${m.quote}": as said, ${kept.parts.map((p) => p.dishes.join(" or ") || p.kind).join(" + ")}${kept.oneDay ? ", one day's" : ""}`);
    meals.push(kept);
    for (const name of m.parts.flatMap((x) => x.dishes)) if (!library.some((x) => dishKey(x.name) === dishKey(name) && x.slot === slot))
      library.push({ name, slot, frequency: null, days: null, quote: m.quote, often: "" });
  }
  meals = meals.map((m) => { const s = slots.find((x) => x.name === m.slot)!;
    return asSide(m, s.kind === "main" ? s.name.toLowerCase() : s.kind === "addon" ? (s.addon_of ?? s.name).toLowerCase() : "snack", library.filter((d) => d.slot === m.slot).map((d) => d.name), asTold); });

  // A note of the whole house that only says how often they have a meal's food ("rice maybe once a week is good enough", "we
  // rarely have pasta, maybe once in two weeks"): that meal's how often, said on it, no note of its own (owner, 29 Nov).
  const mealFood = (f: string) => meals.some((m) => m.parts.some((p) => [p.kind, p.words, ...p.dishes].some((w) => namedIn(f, [plainWords(w)]))));
  for (const r of [...rules]) {
    if (r.what !== "note" || r.who || r.hard || !quoteHasHowOften(r.quote)) continue;
    const foods = foodWordsIn(r.quote);
    if (!foods.length || !foods.every(mealFood)) continue;
    dropped.push(`note "${r.quote}": the how often of a meal, said on it`);
    rules.splice(rules.indexOf(r), 1);
    for (const x of incomplete.filter((y) => y.quote === r.quote)) incomplete.splice(incomplete.indexOf(x), 1);
  }

  // A person's add-on of bread or rice alone is their portion on the shared plate, no meal of their own (owner, 28 Nov).
  for (const f of stapleAddons(slots, library, meals)) {
    dropped.push(`the ${f.slot}: only bread or rice, kept as ${f.rule.what === "swap" ? "a swap" : "a note"} at ${f.rule.slots![0]}`);
    slots.splice(slots.findIndex((x) => x.name === f.slot), 1);
    for (const d of library.filter((x) => x.slot === f.slot)) library.splice(library.indexOf(d), 1);
    for (const m of meals.filter((x) => x.slot === f.slot)) meals.splice(meals.indexOf(m), 1);
    for (const r of rules) if (r.slots?.includes(f.slot)) r.slots = uniq(r.slots.map((x) => (x === f.slot ? f.rule.slots![0] : x)));
    if (!rules.some((r) => ruleKey(r) === ruleKey(f.rule))) rules.push(f.rule);
  }

  // J11: a name that is only the plate of two or more other dishes of the same meal ("Curry bread salad" beside Bread, Curry and
  // Salad) is a plate said as one dish: it leaves the library. Only the names are read (never a dish's meaning).
  for (const d of [...library]) {
    const others = uniq(library.filter((x) => x !== d && x.slot === d.slot).map((x) => x.name)).filter((n) => dishKey(n) !== dishKey(d.name));
    const parts = platesOf(d.name, others);
    if (!parts) continue;
    library.splice(library.indexOf(d), 1);
    dropped.push(`${d.name} at ${d.slot}: only the plate of ${parts.join(", ")}, not a dish`);
  }

  // Class 6: a person with their own meal in place of a main meal eats nothing of the family's there. A dish or plate of that
  // meal said in a sentence of the family's that names only them ("<child> has khichdi or dal rice every night") is their own
  // meal's, never the family's (structure: whom the sentence names).
  const insteadSlots = slots.filter((x) => x.instead_of);
  if (insteadSlots.length) {
    const lines = ctx.sentences ?? said;
    const ownOf = (slot: string, quote: string): string | null => {
      const mine = insteadSlots.find((x) => x.instead_of === slot);
      const line = mine && quote ? lines.find((l) => saidByFamily(quote, [l])) : undefined;
      if (!mine || !line) return null;
      const who = people.filter((p) => names(p).some((n) => namedIn(n, [line]))).map((p) => p.name);
      return who.length && who.every((p) => mine.usual_people.includes(p)) ? mine.name : null;
    };
    for (const d of [...library]) {
      const to = ownOf(d.slot, d.quote);
      if (!to) continue;
      const there = library.find((x) => x !== d && dishKey(x.name) === dishKey(d.name) && x.slot === to);
      if (there) { there.frequency ??= d.frequency; there.days ??= d.days; library.splice(library.indexOf(d), 1); } else d.slot = to;
    }
    for (const m of meals) m.slot = ownOf(m.slot, m.quote) ?? m.slot;
  }

  // H12: a require of one person at a meal, said in the very sentence of a dish of their own extras add-on of that meal ("I take
  // 4 boiled eggs with my lunch"), is that dish told again, no rule: the add-on already gives it. Structure only: whose add-on,
  // of which meal, and whether the rule's words lie in that dish's sentence.
  const lines = ctx.sentences ?? said;
  const sentenceOf = (quote: string) => { const q = plainWords(quote); return q ? [q, ...lines.filter((l) => saidByFamily(quote, [l]))] : []; };
  const addonDish = (r: ReadRule, meal: string): ReadDish | undefined => {
    const mine = slots.filter((x) => x.kind === "addon" && x.extras && x.addon_of === meal && x.usual_people.includes(r.who!)).map((x) => x.name);
    return library.find((d) => mine.includes(d.slot) && saidByFamily(r.quote, sentenceOf(d.quote)));
  };
  for (const r of [...rules]) {
    if (r.what !== "require" || !r.who || !r.slots?.length) continue;
    const dishes = r.slots.map((m) => addonDish(r, m));
    if (dishes.some((d) => !d)) continue;
    dropped.push(`require ${r.items?.join(", ")} for ${r.who} ("${r.quote}"): ${dishes.map((d) => `${d!.name} of ${d!.slot}`).join(", ")} told again, no rule`);
    rules.splice(rules.indexOf(r), 1);
  }

  // The cook, who of the family cooks, lunch.
  const cook = cook0 ? { ...cook0, visits: cook0.visits.flatMap((v): Visit[] => {
    const meals = v.meals ? uniq(v.meals.map(slotOf).filter((m): m is string => !!m)) : [];
    return v.at || meals.length ? [{ ...(v.at ? { at: v.at } : {}), ...(meals.length ? { meals } : {}) }] : [];
  }) } : null;
  const family_cooks = read.family_cooks.flatMap((f) => { const p = personOf(f.person, people); if (!p) ask(f.person); return p && f.days.length ? [{ ...f, person: p }] : []; });
  const lunchKnown = (p: string) => weekday_lunch.some((w) => w.person === p) || !!ctx.household.weekly?.find((w) => w.person === p)?.lunch;
  const lunch_unclear = uniq(read.lunch_unclear.map((n) => personOf(n, people)).filter((p): p is string => !!p && !lunchKnown(p)));
  const unplaced = read.unplaced.filter((u) => saidByFamily(u.quote, said));
  for (const u of read.unplaced) if (!unplaced.includes(u)) dropped.push(`"${u.text}": not something the family said`);

  // Links: a box's link to another meal of the house, said by the family.
  const links: ReadLink[] = [];
  for (const l of read.links) {
    const slot = slotOf(l.slot), from = slotOf(l.from);
    if (!slot || !from || slot === from) { dropped.push(`the link of ${l.slot} to ${l.from}: no such meal`); continue; }
    if (!saidByFamily(l.quote, said)) { dropped.push(`the link of ${slot} to ${from} ("${l.quote}"): not something the family said`); continue; }
    if (links.some((x) => x.slot === slot && x.from === from && same(x.words, l.words))) continue;
    // An extras add-on is beside its meal: the meal's whole plate is no part of it (B7).
    if (!l.words.trim() && slots.some((x) => x.name === slot && x.kind === "addon" && x.addon_of === from)) continue;
    links.push({ ...l, slot, from });
  }
  // A box's link from its own field (H3): the meal it is in place of, as made or one part of it, when the dishes read gave none.
  for (const s of slots) if (s.instead_of && !links.some((l) => l.slot === s.name && l.from === s.instead_of)) {
    if (s.home_meal === "as_made") links.push({ slot: s.name, from: s.instead_of, words: "", quote: s.quote });
    else if (s.home_meal === "a_part" && s.home_part?.trim()) links.push({ slot: s.name, from: s.instead_of, words: s.home_part.trim(), quote: s.quote });
  }

  // Each meal in the shape of a plate (mealRead.ts): at a shared meal a staple alone is a plate with its plain main, or none.
  const shaped = slots.flatMap((x) => {
    const c = checkMeals(meals.filter((m) => m.slot === x.name), x.kind === "main" ? plainPlates(x.name.toLowerCase()) : null);
    dropped.push(...c.dropped);
    return c.meals;
  });
  return { read: { ...read, slots, rules: rules.map(typed), library, meals: shaped, cook, family_cooks, weekday_lunch, lunch_unclear, unplaced, links, followed }, dropped, asks, noted, lint, slotDays, incomplete, ruled: ruledOut };
}

/** The catalog kinds of a meal's food as read: its meals' parts and its library dishes (null for a word the catalog lacks). */
const foodKinds = (slot: string, library: ReadDish[], meals: ReadMeal[]) => [
  ...meals.filter((m) => m.slot === slot).flatMap((m) => m.parts.map((p) => partKind(p))),
  ...library.filter((d) => d.slot === slot).map((d) => catalogKind(matchDish(d.name)?.kind ?? "") ?? null)];

/** A person's add-ons at a shared meal that hold only bread or rice ("Appa has two phulkas at night"): no meal of their own but
 *  their portion on the shared plate. A staple the shared plates have (phulka beside chapati: both Roti) is a soft note for
 *  them at that meal, in their words; a bread or rice the shared plates lack (ragi mudde where the others have rice) is a hard
 *  swap from the shared one to theirs. An add-on of another dish (her own ragi porridge), or of food beside the meal (extras),
 *  stays. Structure only: the catalog's kinds. */
export function stapleAddons(slots: ReadSlot[], library: ReadDish[], meals: ReadMeal[]): { slot: string; rule: ReadRule }[] {
  return slots.flatMap((s): { slot: string; rule: ReadRule }[] => {
    if (s.kind !== "addon" || s.extras || !s.addon_of || s.usual_people.length !== 1) return [];
    const own = foodKinds(s.name, library, meals);
    if (!own.length || !own.every((k) => k?.staple)) return [];
    const shared = foodKinds(s.addon_of, library, meals).filter((k): k is CatalogKind => !!k?.staple);
    const missing = own.filter((k) => !shared.some((x) => x.name === k!.name));
    const quote = meals.find((m) => m.slot === s.name)?.quote || library.find((d) => d.slot === s.name)?.quote || s.quote;
    const base = { who: s.usual_people[0], slots: [s.addon_of], days: null, frequency: null, per_meal: null, fasting_food: null, quote };
    if (!missing.length) return [{ slot: s.name, rule: { ...base, hard: false, what: "note", items: null, to: null } }];
    const from = uniq(shared.filter((k) => k.part === "staple" && !own.some((x) => x!.name === k.name)).map((k) => k.name.toLowerCase()));
    const to = library.find((d) => d.slot === s.name)?.name ?? meals.find((m) => m.slot === s.name)?.parts.flatMap((p) => p.dishes)[0] ?? missing[0]!.name;
    return from.length ? [{ slot: s.name, rule: { ...base, hard: true, what: "swap", items: from, to } }] : [];
  });
}

/** A rule said of a box that takes the family's meal (design 06: no slot of its own) as the box's people's: one rule each, on
 *  the box's days, so moved to that meal it never holds for everyone there ("the school is nut-free" is the child's, not the
 *  family's lunch). Any other rule as it is. */
export function forBoxPeople(r: ReadRule, boxes: Pick<ReadSlot, "name" | "usual_people" | "days">[]): ReadRule[] {
  const box = boxes.find((x) => r.slots?.some((w) => same(w, x.name)));
  if (!box || r.who || !box.usual_people.length) return [r];
  const days = r.days ?? (box.days.length && box.days.length < 7 ? box.days : null);
  return box.usual_people.map((who) => ({ ...r, who, days }));
}

/** What the home read left out (H1), found over the checked read: `missing` in words for the re-read; `ask` the read-back's
 *  question when the re-read still leaves it out; `slot` a slot not to save then. */
export type HomeViolation = { missing: string; ask?: string; slot?: string };
const isChild = (p: HPerson) => p.group === "child" || (p.age !== undefined && p.age < 18);
/** The meal words a box is named by ("breakfast box"). */
const BOX_MEALS = ["breakfast", "lunch", "dinner", "snack"];
/** The words that make a sentence the speaker's own (household.speaker). */
const FIRST_PERSON = ["i", "my", "me", "mine", "im", "ive", "id"];
/** Words that put another person in a sentence: a child word, or a third-person pronoun ("I pack a lunch box for the kid"). */
const OTHER_PERSON = ["kid", "kids", "son", "sons", "daughter", "daughters", "child", "children", "boy", "boys", "girl", "girls", "him", "her", "his", "he", "she"];
const isBoxName = (name: string) => plainWords(name.replace(/['’]s\b/gi, "")).split(" ").some((w) => BOX_WORDS.includes(w));
/** The home read checked (H1), structure only:
 *  (i) each family sentence holding a box word names a box that resolves, among its person's meals, to a custom slot. The box
 *  is the box word with the meal word before it ("breakfast box", "lunch box"), else the word alone ("tiffin": any box of the
 *  person's); its person the one the sentence names, else the speaker for a sentence in the first person ("I", "my") that
 *  holds no other person (no child word, no "he"/"she"/"her"), else the child the question before it names, else the one
 *  child at home. A grown-up's box is no slot of its own (they carry the home lunch, or an extras add-on: (ii)).
 *  (ii) each extras add-on of Lunch with no days has, for every person on it, a household.weekly or a weekday_lunch entry.
 *  (iii) each meal in place of a main meal says what it has of that meal (home_meal, H3; a part with its words). Left out, it is
 *  re-read, never asked by itself: the box's dishes may still fill it (writeKinds asks when nothing does). */
export function homeViolations(read: SetupRead, ctx: { household: Household; sentences: string[]; transcript?: string[] }): HomeViolation[] {
  const out: HomeViolation[] = [], people = ctx.household.people;
  const add = (v: HomeViolation) => { if (!out.some((x) => x.missing === v.missing)) out.push(v); };
  const named = (line: string) => people.filter((p) => [p.name, ...p.nicknames].some((n) => namedIn(n, [line])));
  // Each sentence with the question it answers, when the transcript is given; the household facts' with none.
  const lines: { s: string; q: string | null }[] = [];
  let q: string | null = null;
  for (const l of ctx.transcript ?? []) {
    if (/^Q:/i.test(l)) { q = plainWords(l.replace(/^Q:\s*/i, "")); continue; }
    if (!/^A\d*:/i.test(l)) continue;
    for (const s of l.replace(/^A\d*:\s*/i, "").split(/[.!?;]+/).map(plainWords).filter(Boolean)) lines.push({ s, q });
  }
  for (const s of ctx.sentences) if (!lines.some((x) => x.s === s)) lines.push({ s, q: null });
  const children = people.filter(isChild), speaker = people.find((p) => same(p.name, ctx.household.speaker)) ?? null;
  for (const { s, q } of lines) {
    const ws = s.split(" ");
    ws.forEach((w, i) => {
      if (!BOX_WORDS.includes(w)) return;
      const box = w === "lunchbox" ? "lunch box" : w === "tiffinbox" ? "tiffin" : w === "box" && BOX_MEALS.includes(ws[i - 1]) ? `${ws[i - 1]} box` : w;
      const inLine = named(s), kids = inLine.filter(isChild), inQ = q ? named(q).filter(isChild) : [];
      // Said in the first person with no one named ("I carry my lunch box"): the speaker's box, never the only child's.
      // A first-person sentence about a child ("my son carries a breakfast box") is the child's: the person comes as for any other.
      const firstPerson = !inLine.length && ws.some((x) => FIRST_PERSON.includes(x)) && !ws.some((x) => OTHER_PERSON.includes(x));
      const person = inLine.length === 1 ? inLine[0] : kids.length === 1 ? kids[0] : inLine.length ? null
        : firstPerson ? speaker : inQ.length === 1 ? inQ[0] : children.length === 1 ? children[0] : null;
      if (firstPerson && !person) return;
      if (person && !isChild(person)) return;
      // A box that takes the family's meal (design 06) is that meal: no box of its own to find.
      if (read.followed?.some((x) => !person || x.people.includes(person.name))) return;
      const mine = read.slots.filter((x) => !person || !x.usual_people.length || x.usual_people.includes(person.name));
      // A box word with no meal word ("her box", "a tiffin") is any box of theirs: one they have is the box said.
      if (!box.includes(" ") && mine.some((x) => x.kind === "custom" && (person ? x.usual_people.includes(person.name) : isBoxName(x.name)))) return;
      const hit = resolveSlot(box, mine.map((x) => x.name));
      if (hit && mine.find((x) => x.name === hit)?.kind === "custom") return;
      const where = ctx.household.weekly?.find((x) => person && x.person === person.name && x.where !== "home")?.where ?? "school";
      add(person ? { missing: `${box} (${person.name})`, ask: `Does ${person.name} carry a ${box} to ${placeText(where)}, and what goes in it?` }
        : { missing: box, ask: `Who carries the ${box}, and what goes in it?` });
    });
  }
  for (const x of read.slots) if (x.kind === "addon" && x.extras && x.addon_of === "Lunch" && !x.days.length) for (const p of x.usual_people) {
    if ((ctx.household.weekly ?? []).some((w) => w.person === p) || read.weekday_lunch.some((w) => w.person === p)) continue;
    const what = x.name.replace(/^.*?['’]s\s+/, "") || "lunch";
    add({ missing: `the days of ${x.name}: the days ${p} carries it (its days)`, ask: `Which days does ${p} take the ${what} from home?`, slot: x.name });
  }
  // (iv) a custom meal of people, named for a main meal's box, says what it is in place of (J10): the meal, or the family's "none".
  for (const x of read.slots) if (x.kind === "custom" && !x.instead_of && !x.also_eats && x.usual_people.length) {
    const ws = plainWords(x.name.replace(/['’]s\b/gi, "")).split(" "), i = ws.findIndex((w, j) => w === "box" && BOX_MEALS.includes(ws[j - 1]) && ws[j - 1] !== "snack");
    const meal = i > 0 ? SLOTS.find((m) => same(m, ws[i - 1])) : ws.includes("lunchbox") ? "Lunch" : null;
    if (!meal) continue;
    const days = !x.days.length || x.days.length === 7 ? "every day" : x.days.join(",") === WEEKDAYS.slice(0, 5).join(",") ? "Mon-Fri" : x.days.join(", ");
    add({ missing: `instead_of of ${x.name}: the meal it is eaten in place of, or none when they also eat the family's ${meal.toLowerCase()}`,
      ask: `Does ${x.usual_people.join(" and ")} also eat the family's ${meal.toLowerCase()} on ${days}, or only the ${x.name}?` });
  }
  for (const x of read.slots) if (x.kind === "custom" && x.instead_of && (!x.home_meal || (x.home_meal === "a_part" && !x.home_part?.trim())))
    add({ missing: `home_meal of ${x.name}: the family's ${x.instead_of.toLowerCase()} as made, a part of it (home_part), or none` });
  return out;
}

/** The home re-read laid on the first read (H1, fix round 1): its slots replace the same-named ones field by field where it gives
 *  them and add new ones; the first read's slots, skip days, cook and weekday lunch it leaves out are kept, its cook and weekday
 *  lunch winning only where it gives them. Nothing the first read had right is lost. */
export function mergeHome(first: SetupRead, again: Pick<SetupRead, "slots" | "cook" | "weekday_lunch">): SetupRead {
  const given = (v: unknown) => v !== null && v !== undefined && v !== "" && !(Array.isArray(v) && !v.length);
  const over = <T extends object>(a: T, b: T): T => ({ ...a, ...Object.fromEntries(Object.entries(b).filter(([, v]) => given(v))) }) as T;
  const slots = first.slots.map((s) => { const b = again.slots.find((x) => same(x.name, s.name)); return b ? over(s, b) : s; });
  for (const b of again.slots) if (!slots.some((s) => same(s.name, b.name))) slots.push(b);
  const cook = first.cook && again.cook ? over(first.cook, again.cook) : again.cook ?? first.cook;
  const weekday_lunch = [...first.weekday_lunch.filter((w) => !again.weekday_lunch.some((x) => same(x.person, w.person))), ...again.weekday_lunch];
  return { ...first, slots, cook, weekday_lunch };
}

/** The meals in place of a main meal (H3) that the read gives no link and no dish of their own: none, or only a hard swap's item
 *  for its people (at the box or the meal it replaces). Structure only, by the rules' keys. */
export function emptyBoxes(read: Pick<SetupRead, "slots" | "links" | "library" | "rules">): string[] {
  const swaps = swapItems(read.rules as Rule[]);
  return read.slots.filter((s) => s.kind === "custom" && s.instead_of && !read.links.some((l) => l.slot === s.name)).filter((s) => {
    const keys = swaps.filter((w) => (!w.who || s.usual_people.includes(w.who)) && w.slots.some((x) => same(x, s.name) || same(x, s.instead_of!))).flatMap((w) => w.keys);
    return read.library.filter((d) => d.slot === s.name).every((d) => keys.includes(dishKey(d.name)));
  }).map((s) => s.name);
}

/** Does a quote cite a sentence: one holds the other (both in plain words). */
const cites = (quote: string, sentence: string): boolean => saidByFamily(quote, [sentence]) || saidByFamily(sentence, [plainWords(quote)]);
/** The family's sentences that name food (a box word, or a word or two-word phrase the catalog places) and that no read library,
 *  meal, link or rule row writes down (H15): each one is re-read once from the dishes, by its words, then asked (J6); never guessed.
 *  A row writes a sentence down only when a quote of it cites the sentence and its name or kind covers one of the sentence's placed
 *  food words (J6): a row's quote that runs across two sentences writes down only the food it names. */
export function uncited(read: Pick<SetupRead, "library" | "meals" | "links" | "rules"> & Partial<Pick<SetupRead, "slots" | "followed">>, sentences: string[]): string[] {
  // Each row's quote with the words that name it: a dish's name, a meal's categories and dishes, a link's words, a rule's items.
  const rows: { quote: string; names: string[] }[] = [
    ...read.library.map((x) => ({ quote: x.quote, names: [x.name] })), ...read.meals.map((x) => ({ quote: x.quote, names: x.parts.flatMap((p) => [p.kind, p.words, ...p.dishes]) })),
    ...read.links.map((x) => ({ quote: x.quote, names: [x.words, x.from] })), ...read.rules.map((x) => ({ quote: x.quote, names: x.items ?? [] })),
  ].filter((x) => x.quote);
  // A sentence with a box word and no food word is about the box: a saved custom slot's quote cites it too.
  const boxQuotes = [...(read.slots ?? []).filter((x) => x.kind === "custom" && x.quote).map((x) => x.quote), ...(read.followed ?? []).flatMap((x) => x.quotes)];
  // The placed food words of a sentence: a word, or a two-word phrase, the catalog places.
  const foodOf = (ws: string[]) => ws.flatMap((w, i) => [...(matchDish(w) ? [w] : []), ...(i > 0 && matchDish(`${ws[i - 1]} ${w}`) ? [`${ws[i - 1]} ${w}`] : [])]);
  const stem = (w: string) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  const covers = (names: string[], food: string[]) => names.some((n) => {
    const nw = plainWords(n).split(" ").map(stem), kind = matchDish(n)?.kind;
    return food.some((f) => plainWords(f).split(" ").every((w) => nw.includes(stem(w))) || (!!kind && matchDish(f)?.kind === kind));
  });
  return uniq(sentences.map(plainWords).filter((s) => {
    const ws = s.split(" "), box = ws.some((w) => BOX_WORDS.includes(w)), food = foodOf(ws), dish = food.length > 0;
    if (!s || !(box || dish)) return false;
    if (rows.some((x) => cites(x.quote, s) && (!dish || covers(x.names, food)))) return false;
    return dish || !boxQuotes.some((q) => cites(q, s));
  }));
}
/** The re-read's rows that write down an uncited sentence (H15) or fill a box read empty (H3); mergeDishes lays them on the read. */
function rowsFor(again: SetupRead, opts: { sentences: string[]; boxes: string[]; meals: string[] }): Pick<SetupRead, "library" | "links"> {
  const wanted = (x: { slot: string; quote: string }) => opts.boxes.includes(resolveSlot(x.slot, opts.meals) ?? "") || opts.sentences.some((s) => cites(x.quote, s));
  return { library: again.library.filter(wanted), links: again.links.filter(wanted) };
}
/** A dishes re-read laid on the read (fix round 1): its rows replace the same dish at the same meal (a link: the slot's link, so a slot never has two) and add the rest; a first-read row it leaves out is kept (the re-read is asked
 *  only for what was missing). A dish it puts at a box in place of a meal leaves that meal when the first row's quote sits in a
 *  family sentence with a box word (fix 3: the first read took the box's dish for the meal's); a dish said of both the meal and
 *  the box stays in both (fix round 2). Meals by the checked slots; `sentences` the family's, in plain words. */
export function mergeDishes(read: SetupRead, again: Pick<SetupRead, "library" | "links">, opts: { slots: ReadSlot[]; sentences: string[] }):
  Pick<SetupRead, "library" | "links"> {
  const names = opts.slots.map((x) => x.name), at = (slot: string) => resolveSlot(slot, names) ?? slot;
  const sameSlot = (a: string, b: string) => same(at(a), at(b));
  const replaced = (slot: string) => opts.slots.find((x) => x.kind === "custom" && x.instead_of && sameSlot(x.name, slot))?.instead_of ?? null;
  const boxSentences = opts.sentences.filter((s) => plainWords(s).split(" ").some((w) => BOX_WORDS.includes(w)));
  const saidOfBox = (d: ReadDish) => !!d.quote && boxSentences.some((s) => cites(d.quote, s));
  const gone = (d: ReadDish) => again.library.some((x) => dishKey(x.name) === dishKey(d.name)
    && (sameSlot(x.slot, d.slot) || (!!replaced(x.slot) && sameSlot(replaced(x.slot)!, d.slot) && saidOfBox(d))));
  return {
    library: [...read.library.filter((d) => !gone(d)), ...again.library],
    links: [...read.links.filter((l) => !again.links.some((x) => sameSlot(x.slot, l.slot))),
      ...again.links.filter((l, i) => !again.links.slice(i + 1).some((x) => sameSlot(x.slot, l.slot)))],
  };
}

// ── Model calls ──

/** A model call that answers by `ms` or is a timeout (the call itself is not stopped: the SDK takes no signal). */
async function withDeadline(call: Promise<ModelResult>, ms: number): Promise<ModelResult> {
  if (ms <= 0) return { ok: false, code: "timeout", message: "no time left for the setup" };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<ModelResult>((resolve) => { timer = setTimeout(() => resolve({ ok: false, code: "timeout", message: `no answer in ${Math.round(ms / 1000)} s` }), ms); });
  try { return await Promise.race([call, late]); } finally { clearTimeout(timer); }
}
/** One call, tried once more on a failure worth retrying while RETRY_FLOOR_MS is left. */
async function askOnce(model: ModelCall, req: Parameters<ModelCall>[0], until: number, log: (l: string) => void, ok: (r: ModelResult) => ModelResult = (r) => r): Promise<ModelResult> {
  const ask = async () => ok(await withDeadline(model(req), until - Date.now()));
  let r = await ask();
  if (!r.ok && RETRY_CODES.includes(r.code) && until - Date.now() >= RETRY_FLOOR_MS) {
    log(`${req.purpose}: model ${r.code}: ${r.message.slice(0, 300)}; asking once more`);
    r = await ask();
  }
  return r;
}

/** The lint's one re-read of the dishes whose quote has a day word or a number and nothing saved. */
async function lintReread(model: ModelCall, dishes: ReadDish[], replies: string[], until: number, log: (l: string) => void,
  check: { said: string[]; slotDays: Map<string, Weekday[]>; dropped: string[]; library: ReadDish[] }): Promise<void> {
  if (!dishes.length) return;
  // `until` is the lint's own end, the contains read's reserve already off it (J2): with no time left, it is skipped, and its
  // dishes are the dropped lines of a failed lint.
  const skipped = until - Date.now() <= 0;
  // The line the lint reads: the reply holding the quote; a quote with no day or count word (linted because the often read failed,
  // H5) is shown the family's sentence that names the dish with one.
  const reply = (d: ReadDish) => replies.find((l) => plainWords(l).includes(plainWords(d.quote)));
  const words = dishes.map((d) => ({ name: d.name, slot: d.slot, quote: d.quote,
    line: (quoteHasHowOften(d.quote ?? "") ? reply(d) : check.said.find((l) => namedIn(d.name, [l]) && quoteHasHowOften(l)) ?? reply(d)) ?? d.quote }));
  // Its own deadline (LINT_MS): a second look, never what holds the setup to its budget's end (eval h1, h4: 48–60 s, then out of tokens).
  const r: ModelResult = skipped ? { ok: false, code: "timeout", message: "no time left beside the contains read, skipped" }
    : await withDeadline(model({ tier: "balanced", task: "setup", purpose: "setup: how often (lint)", system: LINT_SYSTEM, user: JSON.stringify({ dishes: words }), schema: LINT_SCHEMA, maxTokens: READ_MAX_TOKENS }), Math.min(until - Date.now(), LINT_MS));
  // A linted dish the lint gives no how-often (a failed lint, left out, or nothing read) is a dropped line (H5), never a quiet miss.
  const line = (d: ReadDish) => words.find((w) => w.name === d.name && w.slot === d.slot)?.line ?? d.quote;
  const none = (why: string, d: ReadDish) => check.dropped.push(`how often for ${d.name}: ${why} in "${line(d)}"`);
  if (!r.ok) { log(`lint: model ${r.code}: ${r.message.slice(0, 200)}`); for (const d of dishes) none(`the lint re-read failed (${r.code})`, d); return; }
  const done = new Set<ReadDish>(), read = new Set<ReadDish>();
  for (const x of arr(isObject(r.json) ? r.json.dishes : null).filter(isObject)) {
    // One dish at two meals is asked twice, in order: each answer is the next of that name.
    const d = dishes.find((y) => same(y.name, str(x.name)) && !done.has(y));
    if (!d) continue;
    done.add(d);
    const f = frequencyOf(x.frequency), days = daysOf(x.days);
    if (!f && !days.length) continue;
    read.add(d);
    const text = words.find((w) => w.name === d.name && w.slot === d.slot)?.line ?? "";
    Object.assign(d, { frequency: f, days: days.length ? days : null, often: str(x.often), said: saidOf(str(x.often), [d.quote, ...text.split(/[.!?;,]+/), ...text.split(/[.!?;]+/)]) });
    backHowOften(d, check.said, check.slotDays.get(d.slot) ?? [], check.dropped);
    if (d.frequency || d.days) log(`lint: ${d.name} re-read as ${d.frequency ?? ""} ${(d.days ?? []).join(",")} ("${d.often}")`.trim());
  }
  // A dish the answer gave how-often words is backed by backHowOften, which drops with its own line; the rest are dropped here.
  for (const d of dishes) if (!read.has(d)) none("the lint read none", d);
  dropShared(check.library, check.dropped);
}

/** The contains read (fast, ≤CONTAINS_BATCH dishes a call, the calls at once): for each dish, the tags asked that it has and
 *  has not. A dish or tag the answer leaves out stays unread (unknown: the plan fails closed on it). */
export async function containsRead(model: ModelCall, ask: Map<string, { name: string; tags: Set<string> }>, until: number, log: (l: string) => void,
  task: ModelTask = "setup"): Promise<Map<string, Record<string, boolean>>> {
  const out = new Map<string, Record<string, boolean>>();
  const items = [...ask.values()];
  const batches: (typeof items)[] = [];
  for (let i = 0; i < items.length; i += CONTAINS_BATCH) batches.push(items.slice(i, i + CONTAINS_BATCH));
  await Promise.all(batches.map(async (b, i) => {
    const tags = [...new Set(b.flatMap((d) => [...d.tags]))].sort();
    const r = await askOnce(model, { tier: "balanced", task, purpose: `${task === "setup" ? "setup" : "meal plan"}: contains ${i + 1}/${batches.length}`, system: CONTAINS_SYSTEM,
      user: JSON.stringify({ dishes: b.map((d) => d.name), tags }), schema: CONTAINS_SCHEMA, maxTokens: READ_MAX_TOKENS }, until, log);
    if (!r.ok || !isObject(r.json)) { log(`contains ${i + 1}: ${r.ok ? "no answer" : `${r.code}: ${r.message.slice(0, 200)}`}`); return; }
    const byKey = new Map(Object.entries(r.json).map(([k, v]) => [dishKey(k), v]));
    for (const d of b) {
      const v = byKey.get(dishKey(d.name));
      if (!isObject(v)) continue;
      const read: Record<string, boolean> = {};
      for (const t of d.tags) if (typeof v[t] === "boolean") read[t] = v[t] as boolean;
      out.set(dishKey(d.name), read);
    }
  }));
  return out;
}

// ── What is saved, and the diff (§4.5) ──

/** What apply_setup keeps beside the rows, on the house (house.setup_state). */
export type SetupState = { replies: string[]; family_cooks: FamilyCook[]; weekday_lunch: WeekdayLunch[]; lunch_unclear: string[]; noted: string[];
  /** The questions for the family, each kept once by its key (updateState.ts OpenAsk): asked at the setup's confirm step. */ asks: OpenAsk[];
  /** Each dish's place in the catalog as read ("<meal>|<dish key>"), so a correction asks the kinds read only of new dishes. */
  places?: Record<string, Place>;
  /** Each meal's plates in the family's words, as last read back ("rice, sambar, a poriyal and curd; or ..."). */
  meals?: Record<string, string>;
  /** The boxes' links to another meal (§5.4), as read: setup's memory for correction rounds. */
  links?: ReadLink[];
  /** The setup questions (flock.app.json setup[] ids) the setup chat asked and got a reply to (setupQuestions.ts askedIn): kept
   *  for diagnostics only; a question is done when what it fills is saved, or set_answered says so (setupStatus.ts). */
  asked?: string[];
  /** The names the waitlist's placeholders took in the chat ("kid" is Agastya: renamePlaceholder), by the placeholder. */
  named?: Record<string, string> };
export type Saved = { slots: ReadSlot[]; rules: (Rule)[]; library: LibraryDish[]; cook: Cook | null; state: SetupState | null };

/** What the planner holds now, in the read's shape. */
export function savedOf(db: Db): Saved {
  const h = getHouse(db), view = houseView(h);
  let state: SetupState | null = null;
  try { state = h.setup_state ? JSON.parse(h.setup_state) : null; } catch { state = null; }
  const slots = listSlots(db);
  return {
    slots: slots.map((s) => ({ name: s.name, kind: s.kind, addon_of: s.addon_of, after: null, usual_people: s.usual_people, days: s.days, skip_days: s.skip_days, quote: "",
      instead_of: replacedMeal(s, slots)?.name ?? null, ...(s.extras ? { extras: true } : {}) })),
    rules: listRules(db),
    library: listLibrary(db).filter((d) => d.origin !== "planner_suggested"),
    // A cook without a name is saved with her days (cook_days set, never null for a cook): that is the cook being there.
    cook: h.cook_name || h.cook_days ? { name: h.cook_name, days: view.cook_days, visits: cookVisits(h.cook_arrival), limits_words: h.cook_time_limit, quote: "" } : null,
    state,
  };
}

/** The writes a read makes, and what they change in words. */
export type Ops = {
  slots: ReadSlot[]; removeSlots: string[]; rules: ReadRule[]; removeRules: string[]; library: ReadDish[]; removeLibrary: { name: string; slot: string }[];
  /** Meals whose plates are built again though no library row of theirs changed: a category word dropped, a box's link changed. */
  rebuild?: string[];
  /** The meals the new replies told (all of them on a first setup): added to their slots' saved meals. */ meals: ReadMeal[];
  cook?: Cook | null; apps?: { main: GroceryApp; fallback: GroceryApp | null }; subscriptions: SetupRead["subscriptions"];
  state: Omit<SetupState, "replies">; changed: string[]; discarded: string[];
};

/** Is a saved slot `a` as the read `b` has it; a box the read says is in place of a meal is so only when saved in that meal's place. */
const slotSame = (a: ReadSlot, b: ReadSlot) => a.kind === b.kind && (a.addon_of ?? null) === (b.addon_of ?? null) && (!b.instead_of || a.instead_of === b.instead_of)
  && JSON.stringify([...a.usual_people].sort()) === JSON.stringify([...b.usual_people].sort()) && a.days.join() === b.days.join()
  && JSON.stringify(a.skip_days) === JSON.stringify(b.skip_days) && !!a.extras === !!b.extras;
const ruleSame = (a: ReadRule, b: ReadRule) => ruleKey(a) === ruleKey(b) && !!a.hard === !!b.hard && (a.frequency ?? null) === (b.frequency ?? null)
  && (a.per_meal ?? null) === (b.per_meal ?? null) && JSON.stringify(a.fasting_food ?? null) === JSON.stringify(b.fasting_food ?? null)
  && (a.fast ?? null) === (b.fast ?? null);
const cookSame = (a: Cook | null, b: Cook | null) => JSON.stringify(a && [a.name, a.days, a.visits, a.limits_words ?? null]) === JSON.stringify(b && [b.name, b.days, b.visits, b.limits_words ?? null]);

/** The writes from a checked read. `fresh`: the lines (plain) whose words may change what is saved: every family line on a
 *  first setup (`all`), only the new replies on a correction. On a correction an item is applied only when its quote is in a
 *  new reply, or a new reply names it (by name, slot or person); every other difference is discarded and logged. */
export function diffSetup(saved: Saved, next: SetupRead, fresh: string[], all: boolean): Ops {
  const inNew = (quote: string) => all || saidByFamily(quote, fresh);
  const named = (name: string) => all || namedIn(name, fresh);
  const namedAt = (name: string, slot: string) => all || namedAtMeal(name, slot, saved.slots.map((x) => x.name), fresh);
  const ops: Ops = { slots: [], removeSlots: [], rules: [], removeRules: [], library: [], removeLibrary: [], meals: [], subscriptions: [],
    state: { family_cooks: saved.state?.family_cooks ?? [], weekday_lunch: saved.state?.weekday_lunch ?? [], lunch_unclear: next.lunch_unclear,
      noted: saved.state?.noted ?? [], asks: asksIn(saved.state?.asks), places: saved.state?.places, meals: saved.state?.meals, links: saved.state?.links,
      asked: saved.state?.asked, ...(saved.state?.named ? { named: saved.state.named } : {}) },
    changed: [], discarded: [] };

  for (const s of next.slots) {
    const had = saved.slots.find((x) => same(x.name, s.name));
    if (had && slotSame(had, s)) continue;
    if (inNew(s.quote) || named(s.name)) { ops.slots.push(s); if (!all) ops.changed.push(had ? `${s.name}: now ${slotText(s)}.` : `Added ${s.name}: ${slotText(s)}.`); }
    else ops.discarded.push(`slot ${s.name}`);
  }
  for (const s of saved.slots) if (s.kind !== "main" && !next.slots.some((x) => same(x.name, s.name))) {
    // A box now read as the family's meal (no food of its own: design 06, B7) is no meal of its own any more.
    const follows = (next.followed ?? []).some((f) => same(f.slot, s.name));
    if (!all && (named(s.name) || follows)) { ops.removeSlots.push(s.name); ops.changed.push(`Removed ${s.name}.`); }
    else if (!all) ops.discarded.push(`slot ${s.name} not read`);
  }

  const applied: ReadRule[] = [];
  for (const r of next.rules) {
    const had = saved.rules.find((x) => ruleKey(x) === ruleKey(r));
    if (had && ruleSame(had, r)) continue;
    // A fast's food, said in answer to the read-back's question ("Sabudana khichdi and fruit"): the food named is enough.
    const foodSaid = !!had && r.what === "fasting" && !had.fasting_food?.length && !!r.fasting_food?.some((x) => named(x));
    if (inNew(r.quote) || foodSaid) { ops.rules.push(r); applied.push(r); if (had) ops.removeRules.push(had.id); if (!all) ops.changed.push(`${had ? "Changed" : "Added"}: ${ruleLine(r)}.`); }
    else ops.discarded.push(`rule ${ruleKey(r)}`);
  }
  // A saved rule not read again ends only when the family asks (owner, 28 Nov: new words only add): a rule said in its place,
  // the same kind for the same person over the same meals, days and visitors; or one they say no longer holds (`stopped`, in
  // their new words). Live run 27 Nov: "no eggs from next friday" took away "no eggs while my parents are here".
  const sameHold = (a: ReadRule, b: ReadRule) => JSON.stringify([a.slots ?? [], a.days ?? [], (a.when_present ?? []).map((w) => w.toLowerCase()).sort()])
    === JSON.stringify([b.slots ?? [], b.days ?? [], (b.when_present ?? []).map((w) => w.toLowerCase()).sort()]);
  const stopped = (next.stopped ?? []).filter((x) => inNew(x.quote));
  if (!all) for (const r of saved.rules) {
    // A rule a profile means is the profile's (profiles.ts rederive), never the reader's to end.
    if (r.source || next.rules.some((x) => ruleKey(x) === ruleKey(r)) || ops.removeRules.includes(r.id)) continue;
    const replaced = applied.some((x) => (x.who ?? null) === (r.who ?? null) && x.what === r.what && sameHold(x, r));
    const ended = stopped.some((x) => (x.who ?? null) === (r.who ?? null) && x.items.some((i) => [...(r.items ?? []), ...(r.to ? [r.to] : [])].some((y) => same(y, i))));
    if (replaced || ended) { ops.removeRules.push(r.id); ops.changed.push(`Removed: ${ruleLine(r)}.`); }
    else ops.discarded.push(`rule ${ruleKey(r)} not read`);
  }

  for (const d of next.library) {
    const had = saved.library.find((x) => x.key === dishKey(d.name) && same(x.slot, d.slot));
    if (had && (had.frequency ?? null) === d.frequency && JSON.stringify(had.days ?? null) === JSON.stringify(d.days ?? null)) continue;
    if (inNew(d.quote) || named(d.name)) { ops.library.push(d); if (!all) ops.changed.push(`${had ? "Changed" : "Added"}: ${dishLine(d)}.`); }
    else ops.discarded.push(`dish ${d.name} at ${d.slot}`);
  }
  if (!all) for (const d of saved.library) {
    if (next.library.some((x) => dishKey(x.name) === d.key && same(x.slot, d.slot))) continue;
    if (namedAt(d.name, d.slot)) { ops.removeLibrary.push({ name: d.name, slot: d.slot }); ops.changed.push(`Removed: ${d.name} at ${mealWord(d.slot)}.`); }
  }

  houseAllergies(ops, saved, all);

  // Links: a first setup takes them all; a correction replaces a box's links when a new reply says them or names the box.
  const links = next.links.filter((l) => inNew(l.quote) || named(l.slot));
  if (all) ops.state.links = next.links;
  else if (links.length) {
    const was = ops.state.links ?? [];
    ops.state.links = [...was.filter((l) => !links.some((x) => x.slot === l.slot)), ...links];
    const key = (ls: ReadLink[], slot: string) => JSON.stringify(ls.filter((l) => l.slot === slot).map((l) => [l.from, plainWords(l.words)]).sort());
    for (const slot of uniq(links.map((l) => l.slot))) if (key(was, slot) !== key(ops.state.links, slot)) ops.rebuild = uniq([...(ops.rebuild ?? []), slot]);
  }

  // An extras add-on (B7) is beside its meal: a whole-plate link of that meal kept from before it was read so goes.
  const addonOf = (slot: string) => next.slots.find((x) => same(x.name, slot) && x.kind === "addon")?.addon_of ?? null;
  const beside = (l: ReadLink) => !l.words.trim() && same(addonOf(l.slot) ?? "", l.from);
  if (ops.state.links?.some(beside)) {
    ops.rebuild = uniq([...(ops.rebuild ?? []), ...ops.state.links.filter(beside).map((l) => l.slot)]);
    ops.state.links = ops.state.links.filter((l) => !beside(l));
  }

  ops.meals = all ? next.meals : next.meals.filter((m) => inNew(m.quote));

  if (!cookSame(saved.cook, next.cook)) {
    // A saved cook ends only when a new reply says she is gone ("we don't have a cook any more"); a passing word about her
    // ("when the cook is off, Ankita cooks": live run 29 Nov saved "No cook.") keeps her.
    const cookSaid = next.cook ? inNew(next.cook.quote) || (!!next.cook.name && named(next.cook.name))
      : !!saved.cook && fresh.some(saysCookGone);
    if (cookSaid || all) { ops.cook = next.cook; if (!all) ops.changed.push(next.cook ? `${cookLine(next.cook)}` : `No cook.`); }
    else ops.discarded.push("cook");
  }
  const fc = next.family_cooks.filter((f) => inNew(f.quote) || named(f.person));
  if (all) ops.state.family_cooks = next.family_cooks;
  else if (fc.length) {
    ops.state.family_cooks = [...ops.state.family_cooks.filter((f) => !fc.some((x) => x.person === f.person)), ...fc];
    for (const f of fc) ops.changed.push(`${f.person} cooks ${daysSaid(f.days)}.`);
  }
  const wl = next.weekday_lunch.filter((w) => inNew(w.quote) || named(w.person));
  ops.state.weekday_lunch = all ? next.weekday_lunch : [...ops.state.weekday_lunch.filter((w) => !wl.some((x) => x.person === w.person)), ...wl];
  const notes = next.unplaced.filter((u) => inNew(u.quote)).map((u) => u.text);
  ops.state.noted = all ? notes : uniq([...ops.state.noted, ...notes]);

  const main = appOf(next.apps.main ?? ""), fallback = appOf(next.apps.fallback ?? "");
  if (main && (all || named(APP_NAMES[main]))) ops.apps = { main, fallback: fallback && fallback !== main ? fallback : null };
  ops.subscriptions = next.subscriptions.filter((s) => all || named(s.item));
  return ops;
}

/** A line (plain words) saying the house has no cook any more: never one about her days off ("when the cook is off"). */
export const saysCookGone = (line: string): boolean => {
  const words = ` ${plainWords(line)} `;
  return COOK_GONE_PHRASES.some((p) => words.includes(` ${p} `));
};

/** A house-wide hard avoid, on every meal and day: what "everything at home is without peanuts" reads as. */
const houseWide = (r: ReadRule): boolean => !r.who && r.hard && r.what === "avoid" && !!r.items?.length && !r.slots?.length && !r.days?.length;
const allergyOf = (r: ReadRule): boolean => !!r.who && isAllergyRule({ hard: r.hard, what: r.what, items: r.items ?? null, quote: r.quote });

/** An allergy the whole kitchen goes without (the read-back asked "Do you cook everything without peanuts, or only Ishaan's
 *  food?" and the family said everything; or they said so to begin with): one house rule, hard, in place of the person's
 *  allergy rule it covers (every item of it), keeping the allergy's own words as its quote so it is still read as an allergy
 *  (isAllergyRule). Structure only: which words mean the whole house is the rules reader's read. */
export function houseAllergies(ops: Ops, saved: Saved, all: boolean): void {
  for (const h of ops.rules.filter(houseWide)) {
    const covers = (p: ReadRule) => allergyOf(p) && p.items!.every((i) => h.items!.includes(i));
    const fromNext = ops.rules.filter((p) => p !== h && covers(p));
    const fromSaved = saved.rules.filter((p) => covers(p) && !ops.removeRules.includes(p.id));
    if (!fromNext.length && !fromSaved.length) continue;
    ops.rules = ops.rules.filter((p) => !fromNext.includes(p));
    for (const p of fromSaved) { ops.removeRules.push(p.id); if (!all) ops.changed.push(`Removed: ${ruleLine(p)} (now for everyone).`); }
    if (!isAllergyRule({ hard: h.hard, what: h.what, items: h.items ?? null, quote: h.quote })) h.quote = (fromNext[0] ?? fromSaved[0]).quote;
  }
}

// ── Writing (§4.3): people → slots → rules → library → cook, in one transaction; then apps and subscriptions ──

export const orderOf = (s: Pick<ReadSlot, "kind" | "name" | "instead_of" | "after">, i: number): number => s.kind === "main" ? SLOT_ORDER[s.name as (typeof SLOTS)[number]]
  : s.kind === "addon" ? SLOT_ORDER.addon + i : s.instead_of ? SLOT_ORDER[s.instead_of as (typeof SLOTS)[number]] + INSTEAD_STEP
  : s.after === "Breakfast" ? SLOT_ORDER.tiffin : s.after === "Dinner" ? SLOT_ORDER.Dinner + INSTEAD_STEP : SLOT_ORDER.snack;
export const groupOf = (p: HPerson): string => (GROUPS as readonly string[]).includes(p.group) ? p.group
  : p.age !== undefined ? (p.age < 18 ? "child" : p.age >= 60 ? "elder" : "adult") : "adult";

function writeOps(tx: Db, ops: Ops, opts: { first: boolean; household: Household; replies: string[] }, by: string, changes: Change[]): void {
  const now = new Date().toISOString();
  // People (names only): the household's, as Flock holds them.
  if (opts.first) for (const p of opts.household.people.filter((x) => !isHouseWord(x.name))) {
    const had = tx.select().from(peopleTable).all().find((x) => same(x.name, p.name));
    const set = { group: groupOf(p), active: 1, ...(p.relationship ? { relationship: p.relationship } : {}), ...(p.age !== undefined ? { note: `age ${p.age}` } : {}),
      ...(isUnnamedPlaceholder(p.name) ? { usually_home: 0 } : {}) };
    const row = had ? tx.update(peopleTable).set({ ...set, updated_at: now, updated_by: by }).where(eq(peopleTable.id, had.id)).returning().get()
      : tx.insert(peopleTable).values({ ...set, name: p.name, updated_by: by }).returning().get();
    changes.push(["people", row.id, had ? "update" : "insert", by]);
  }
  // A first setup replaces what an earlier setup saved (its own dishes) and a rule it reads again; what the family
  // saved before it through the other operations (a rule, a meal, set while the Butler was still asking) stays: merged, never
  // overwritten.
  if (opts.first) {
    for (const r of listRules(tx)) if (ops.rules.some((x) => ruleKey(x) === ruleKey(r))) removeRule(tx, r.id, by, changes);
    for (const d of listLibrary(tx).filter((x) => x.origin === "setup_named")) removeLibrary(tx, d.name, d.slot, by, changes);
  }
  let addon = listSlots(tx, { all: true }).filter((s) => s.kind === "addon").length;
  for (const s of ops.slots) {
    const had = listSlots(tx, { all: true }).find((x) => same(x.name, s.name));
    // A new meal takes its place in the day; a box read in place of a meal takes that meal's, also when saved before at another
    // (a school tiffin first read as a snack: Shiva's run, 27 Nov), so the plan reads it as that meal.
    const order = !had ? orderOf(s, s.kind === "addon" ? addon++ : 0) : s.instead_of ? orderOf(s, 0) : null;
    upsertSlot(tx, { name: s.name, kind: s.kind, addon_of: s.addon_of, usual_people: s.usual_people, days: s.days, skip_days: s.skip_days, active: true, extras: !!s.extras,
      ...(order === null ? {} : { order }) }, by, changes);
  }
  for (const name of ops.removeSlots) upsertSlot(tx, { name, active: false }, by, changes);
  for (const id of ops.removeRules) removeRule(tx, id, by, changes);
  for (const r of ops.rules) addRule(tx, r, by, changes);
  for (const d of ops.removeLibrary) removeLibrary(tx, d.name, d.slot, by, changes);
  for (const d of ops.library) upsertLibrary(tx, { name: d.name, slot: d.slot, frequency: d.frequency, days: d.days,
    said: d.frequency || d.days ? d.said || d.often || null : null,
    ...(listLibrary(tx, { names: [d.name], slot: d.slot }).length ? {} : { origin: "setup_named" as const, untried: false }) }, by, changes);
  const h = getHouse(tx);
  const set: Partial<typeof house.$inferInsert> = {};
  if (ops.cook !== undefined) {
    const c = ops.cook;
    Object.assign(set, { cook_name: c?.name ?? null, cook_days: c ? JSON.stringify(c.days) : null, cook_time_limit: c?.limits_words ?? null,
      // Earliest first when every visit has its time; visits without one stay in the order said.
      cook_arrival: !c || !c.visits.length ? null : c.visits.length === 1 && !c.visits[0].meals && c.visits[0].at ? c.visits[0].at
        : JSON.stringify(c.visits.every((v) => v.at) ? [...c.visits].sort((a, b) => a.at!.localeCompare(b.at!)) : c.visits) });
  }
  const state: SetupState = { replies: opts.replies, ...ops.state };
  tx.update(house).set({ ...set, setup_state: JSON.stringify(state), updated_at: now, updated_by: by }).where(eq(house.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
  // Settings defaults (new_dishes_per_week): its default holds until the family sets it; nothing to write.
}

// ── The read-back (§4.4), in plain words ──

const andWords = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const mealWord = (slot: string) => ((SLOTS as readonly string[]).includes(slot) ? slot.toLowerCase() : slot);
const tagWords = (t: string) => t.replace(/_/g, " ");
const daysPart = (days: readonly string[] | null | undefined) => (days?.length && days.length < 7 ? ` ${daysSaid(days)}` : "");

/** How often, in words. */
/** How often a template kept to days comes on them, in the family's sense: "sometimes on Saturdays", "most Saturdays", "now
 *  and then on Saturdays", "once a week, Mon and Thu". */
export const keptOften = (f: Frequency, days: readonly string[]): string => {
  const on = daysSaid(days);
  return f === "sometimes" ? `sometimes ${on}` : f === "usually" ? (on.startsWith("on ") ? `most ${on.slice(3)}` : `most weeks, ${on}`)
    : f === "rarely" ? `now and then ${on}` : `${frequencyText(f)}, ${on}`;
};
export function frequencyText(f: Frequency | null | undefined): string {
  if (!f) return "";
  if (f === "daily") return "every day";
  if (f === "usually") return "most days";
  // Words of theirs, never a count they did not say (owner, 29 Nov).
  if (f === "sometimes") return "sometimes";
  if (f === "rarely") return "now and then";
  if (f === "fortnightly") return "once every two weeks";
  if (f === "monthly") return "once a month";
  const n = Number(f.split("/")[0]);
  return n === 1 ? "once a week" : n === 2 ? "twice a week" : `${n} times a week`;
}
/** A slot in words: its days and who it is for. */
export function slotText(s: Pick<ReadSlot, "kind" | "addon_of" | "usual_people" | "days">): string {
  const days = s.days.length && s.days.length < 7 ? daysSaid(s.days) : "every day";
  const who = s.usual_people.length ? ` for ${andWords(s.usual_people)}` : " for everyone";
  return `${days}${who}${s.kind === "addon" && s.addon_of ? `, beside ${s.addon_of.toLowerCase()}` : ""}`;
}
/** The morning, midday or evening visit a cook's cap is on, by its meals. */
const visitLabel = (slots: readonly string[]): string | null => {
  const has = (m: string) => slots.some((x) => same(x, m));
  return has("Breakfast") ? "morning" : has("Lunch") ? "midday" : has("Dinner") ? "evening" : null;
};
/** One rule in words, without its person: built from its typed targets when it has them (§6.4: "no egg, no salad", "Pancakes
 *  when it's upma"), else from its words. */
export function ruleSaid(r: Pick<Rule, "what" | "items" | "to" | "slots" | "days" | "frequency" | "per_meal" | "fasting_food" | "quote"> & Partial<Pick<Rule, "targets" | "gives" | "when_present" | "fast">>): string {
  const said = ruleSaidAlways(r);
  return r.when_present?.length ? `${said} while ${andWords(r.when_present)} ${r.when_present.length > 1 ? "are" : "is"} here` : said;
}
function ruleSaidAlways(r: Parameters<typeof ruleSaid>[0]): string {
  const targets = r.targets?.length ? r.targets : null;
  const said = (t: RuleTarget) => targetText(t).toLowerCase();
  const items = targets ? andWords(targets.map(said)) : andWords((r.items ?? []).map(tagWords));
  const at = `${r.slots?.length ? ` at ${andWords(r.slots.map(mealWord))}` : ""}${daysPart(r.days)}`;
  const often = r.frequency ? `, ${frequencyText(r.frequency)}` : "";
  switch (r.what) {
    case "veg": return `vegetarian${at}`;
    case "egg": return `eggs but no meat${at}`;
    case "no_eggs": return `no eggs${at}`;
    case "avoid": return targets ? `${targets.map((t) => `no ${said(t)}`).join(", ")}${at}` : `no ${items}${at}`;
    case "only": return `only ${items}${at}`;
    case "swap": return r.gives && targets ? `${targetText(r.gives)} when it's ${targets.map(said).join(" or ")}${at}${often}` : `${r.to} in place of ${items}${at}${often}`;
    case "require": return `${items}${at}${often}`;
    case "fasting": return `fasts${daysPart(r.days)}${r.slots?.length ? ` at ${andWords(r.slots.map(mealWord))}` : ""}${r.fast === "total" ? " (nothing to eat)" : r.fasting_food?.length ? ` (${andWords(r.fasting_food)} allowed)` : ""}`;
    case "cap": {
      if (r.items?.length) return `${r.per_meal === 1 ? "one" : `at most ${r.per_meal}`} ${andWords(r.items.map((i) => itemWord(i, r.quote)))}${at}`;
      const v = r.slots?.length ? visitLabel(r.slots) : null; return v ? `at most ${r.per_meal} dishes in the ${v} visit` : `at most ${r.per_meal} dishes a meal${at}`; }
    default: return `${noteText(r.quote)}${often}`;
  }
}
const ruleLine = (r: ReadRule) => `${r.who ?? "Everyone"}: ${ruleSaid({ ...r, items: r.items ?? null, to: r.to ?? null, slots: r.slots ?? null, days: r.days ?? null,
  frequency: r.frequency ?? null, per_meal: r.per_meal ?? null, fasting_food: r.fasting_food ?? null })}`;
const dishLine = (d: ReadDish) => `${d.name} at ${mealWord(d.slot)}${d.frequency ? `, ${frequencyText(d.frequency)}` : ""}${d.days ? `, ${daysSaid(d.days)}` : ""}`;
export function cookLine(c: Pick<Cook, "name" | "days" | "visits" | "limits_words">): string {
  const visits = c.visits.map((v) => [v.meals?.length ? andWords(v.meals.map(mealWord)) : "", v.at ? `at ${clockText(v.at)}` : ""].filter(Boolean).join(" "));
  // Visits said by their meals alone are told apart by a comma: "breakfast and lunch, and dinner".
  const said = visits.length > 1 && c.visits.some((v) => !v.at) ? `${visits.slice(0, -1).join(", ")}, and ${visits[visits.length - 1]}` : andWords(visits);
  // A role is never a name (spec §6.3): a cook the family never named is "your cook".
  return `${c.name ?? "Your cook"} cooks ${daysSaid(c.days)}${visits.length ? `: ${said}` : ""}${c.limits_words ? ` (${c.limits_words})` : ""}.`;
}
const placeText = (w: string) => (w === "office" ? "the office" : w);

/** The weekday lunch line: who has weekday lunch at home, and where the others are (household.weekly, the replies winning). */
export function lunchLine(people: string[], weekly: WeeklyEntry[] | null, said: WeekdayLunch[], lunchFor: string[]): string | null {
  if (!weekly && !said.length) return null;
  const home: string[] = [], away = new Map<string, { carries: boolean; place: string; people: string[] }>();
  for (const p of people) {
    if (lunchFor.length && !lunchFor.includes(p)) continue;
    const w = weekly?.find((x) => x.person === p && x.where !== "home" && x.weekdays.some((d) => WEEKDAYS.indexOf(d) < 5));
    const lunch = said.find((x) => x.person === p)?.lunch ?? w?.lunch ?? (w ? "away" : "home");
    if (lunch === "home") { home.push(p); continue; }
    const place = placeText(w?.where ?? "work"), key = `${lunch}|${place}`;
    const g = away.get(key) ?? { carries: lunch === "carries", place, people: [] };
    g.people.push(p);
    away.set(key, g);
  }
  const parts = [...away.values()].map((g) => {
    const many = g.people.length > 1, who = andWords(g.people);
    return g.carries ? `${who} ${many ? "take" : "takes"} lunch to ${g.place}` : many ? `${who} are at ${g.place}` : `${who}'s at ${g.place}`;
  });
  return `Weekday lunch is for ${home.length ? andWords(home) : "nobody at home"}${parts.length ? `; ${parts.join("; ")}` : ""}.`;
}

/** A count a week the family said of one of these foods in one sentence ("millets, maybe like twice a week": "2/week"), else null. */
export function weeklyCountIn(sentences: readonly string[], foods: readonly string[]): Frequency | null {
  const fs = foods.map(plainWords).filter(Boolean);
  for (const s of sentences.map(plainWords)) {
    if (!fs.some((f) => ` ${s} `.includes(` ${f} `) || ` ${s} `.includes(` ${f.replace(/s$/, "")} `))) continue;
    const m = /\b(\d+|once|twice|thrice)\s*(?:times?\s*)?(?:a|per|every|each)\s+week\b/.exec(s);
    if (m) return frequencyOf(`${m[1]} a week`);
  }
  return null;
}
/** The read-back's question for a soft note naming a food and a how often (J4): their words, and how often to plan it, asked
 *  open: "You said "sometimes rajma": how often should I plan rajma for the family?" */
export const howOftenAsk = (quote: string, foods: readonly string[], who: string | null): string =>
  `You said "${noteText(quote)}": how often should I plan ${andWords([...foods])} for ${who ?? "the family"}?`;

/** The read-back's question for a fast with no food said: "What does Gowri Shankar eat on his Tuesday fast?" */
export const fastingAsk = (who: string, days: readonly string[] | null): string =>
  `What does ${who} eat on ${days?.length && days.length < 7 ? `the ${andWords(days.map((d) => LONG_DAY[d as keyof typeof LONG_DAY] ?? d))} fast` : "a fasting day"}?`;

/** The family's word for a rule's item, from the rule's own words ("peanuts" for the tag peanut), else the tag in words. */
export function itemWord(tag: string, quote: string): string {
  const t = plainWords(tagWords(tag));
  return (t && new RegExp(`(?:^| )(${t}(?:e?s)?)(?= |$)`).exec(plainWords(quote))?.[1]) || tagWords(tag);
}
/** The read-back's question for an allergy kept on one person (owner, 25 Nov): "Do you cook everything without peanuts, or
 *  only Ishaan's food?" The answer comes back as a correction: "everything" makes it one house rule (houseAllergies). */
export const allergyAsk = (r: Pick<Rule, "who" | "items" | "quote">): string =>
  `Do you cook everything without ${andWords((r.items ?? []).map((i) => itemWord(i, r.quote)))}, or only ${r.who}'s food?`;
/** A read-back question the family has answered: it is a Q line of the transcript, with a reply after it. */
export function answeredIn(question: string, transcript: string[]): boolean {
  const q = plainWords(question);
  const at = transcript.findIndex((l) => /^Q:/i.test(l) && plainWords(l.replace(/^Q:\s*/i, "")).includes(q));
  return at >= 0 && transcript.slice(at + 1).some((l) => /^A\d*:/i.test(l));
}

/** The main meal a slot is someone's own meal in place of: a custom slot of named people just after a main meal (its order) whose
 *  people are not among that meal's. */
export function insteadOf(s: Pick<Slot, "kind" | "order" | "usual_people">, slots: Pick<Slot, "name" | "kind" | "order" | "usual_people">[]) {
  if (s.kind !== "custom" || !s.usual_people.length) return null;
  const main = slots.find((m) => m.kind === "main" && m.order + INSTEAD_STEP === s.order);
  return main && main.usual_people.length && !s.usual_people.some((p) => main.usual_people.some((q) => same(p, q))) ? main : null;
}

/** Words saying the one person at home eats alone ("it's just me"): who eats was said. */
const ALONE = /\b(?:just|only) (?:me|myself|i)\b|\b(?:by myself|on my own|live alone|eat alone)\b/;
/** The slots as the planner starts them: Breakfast, Lunch and Dinner for everyone, every day. */
const defaultSlots = (slots: Slot[]): boolean => slots.length === SLOTS.length
  && slots.every((s) => s.kind === "main" && (SLOTS as readonly string[]).includes(s.name) && !s.usual_people.length && !s.days.length && !s.skip_days.length);

/** The setup read back from the rows, split: `facts` are only what the family said or confirmed (people, the cook, slots,
 *  weekday lunch, meals out, rules, their meals, the kitchen, every-day dishes, "Noted, not checked"); never a default the
 *  planner starts with (the owner alone at home, the family cooking every day, Breakfast, Lunch and Dinner). `asks` are the
 *  questions, the last one the lunch question or "Anything to change?". */
export function readBackParts(db: Db, household: Household, extra: { noted: string[]; asks: string[] }): { facts: string[]; asks: string[] } {
  const saved = savedOf(db);
  const state = saved.state;
  const fam = db.select().from(peopleTable).where(eq(peopleTable.active, 1)).all().map((p) => p.name);
  const slots = listSlots(db);
  const lines: string[] = [];
  const whoEatsSaid = fam.length > 1 || slots.some((s) => s.usual_people.length) || (state?.replies ?? []).some((l) => ALONE.test(plainWords(l)));
  if (fam.length && whoEatsSaid) lines.push(`At home: ${andWords(fam)}.`);
  // Who cooks: the cook, the family members said, and the family on the other days (only beside a cook or a member said).
  const cookParts: string[] = [];
  if (saved.cook) cookParts.push(cookLine(saved.cook).replace(/\.$/, ""));
  const covered = new Set<string>(saved.cook?.days ?? []);
  for (const f of state?.family_cooks ?? []) { cookParts.push(`${f.person} cooks ${daysSaid(f.days)}`); f.days.forEach((d) => covered.add(d)); }
  const rest = WEEKDAYS.filter((d) => !covered.has(d));
  if (covered.size && rest.length) cookParts.push(`the family cooks ${rest.length === 1 ? `on ${LONG_DAY[rest[0]]}` : daysSaid(rest)}`);
  if (cookParts.length) lines.push(`${cookParts.join("; ")}.`);
  // The family's own dishes per meal, so a meal read wrong or left out (run 28: the adults' dinner never asked) is seen here.
  // Each meal as its plates, in the family's own words (the kinds model), so a plate read wrong is seen here; a meal not read
  // that way yet lists its dishes.
  const mealLines = slots.map((s) => [s.name, state?.meals?.[s.name] || saved.library.filter((d) => same(d.slot, s.name)).map((d) => d.name).join(", ")] as const)
    .filter(([, l]) => l);
  // Slots: said when they are not the planner's own three, or the family described every one of them.
  const extraSlots = slots.filter((s) => s.kind !== "main").map((s) => s.kind === "addon"
    ? `${s.name} for ${andWords(s.usual_people)} at ${mealWord(s.addon_of ?? "")}` : `${s.name}${daysPart(s.days)}${s.usual_people.length ? ` for ${andWords(s.usual_people)}` : ""}`);
  if (slots.length && (!defaultSlots(slots) || mealLines.length === slots.length))
    lines.push(`Each day: ${andWords(slots.filter((s) => s.kind === "main").map((s) => s.name))}${extraSlots.length ? `, plus ${andWords(extraSlots)}` : ""}.`);
  // A person's own meal in place of the family's, said plainly so a family can correct it.
  for (const s of slots) {
    const main = insteadOf(s, slots);
    if (main) lines.push(`${andWords(s.usual_people)} ${s.usual_people.length > 1 ? "have" : "has"} a separate ${mealWord(main.name)} (${s.name}), not the family's; ${main.name} is for ${andWords(main.usual_people)}.`);
  }
  const lunch = lunchLine(fam, household.weekly, state?.weekday_lunch ?? [], slots.find((s) => s.name === "Lunch")?.usual_people ?? []);
  if (lunch) lines.push(lunch);
  // Meals eaten out or ordered in.
  const out: string[] = [];
  for (const s of slots) for (const sk of s.skip_days) out.push(`${LONG_DAY[sk.day]} ${mealWord(s.name)} is ${sk.skip === "eaten_out" ? "eaten out" : sk.skip === "leftovers" ? "the leftovers" : "ordered in"}`);
  if (out.length) lines.push(`${out.join("; ")}.`);
  // Rules, per person; notes are "noted, not checked".
  const rules = saved.rules.filter((r) => r.what !== "note");
  const by = new Map<string, string[]>();
  for (const r of rules) { const k = r.who ?? "Everyone"; by.set(k, [...(by.get(k) ?? []), ruleSaid(r)]); }
  if (by.size) lines.push(`Food rules:\n${[...by].map(([who, rs]) => `- ${who}: ${rs.join("; ")}`).join("\n")}`);
  if (mealLines.length) lines.push(`Your usual meals:\n${mealLines.map(([slot, l]) => `- ${slot}: ${l}`).join("\n")}`);
  const kitchen = kitchenLine(houseView(getHouse(db)).cuisines ?? []);
  if (kitchen) lines.push(kitchen);
  const daily = saved.library.filter((d) => d.frequency === "daily").map((d) => `${d.name.toLowerCase()} at ${mealWord(d.slot)}`);
  if (daily.length) lines.push(`Every day: ${andWords(daily)}.`);
  const noted = uniq([...saved.rules.filter((r) => r.what === "note").map((r) => `${r.who ? `${r.who}: ` : ""}${ruleSaid(r)}`), ...(state?.noted ?? []), ...extra.noted]);
  if (noted.length) lines.push(`Noted, not checked:\n${noted.map((n) => `- ${n}`).join("\n")}`);
  return { facts: lines, asks: uniq([...extra.asks, lunchQuestion(state?.lunch_unclear ?? [], household.weekly) ?? "Anything to change?"]) };
}
/** The setup read back as one message: what the family said, then the questions. */
export function readBack(db: Db, household: Household, extra: { noted: string[]; asks: string[] }): string {
  const { facts, asks } = readBackParts(db, household, extra);
  return [...facts, ...asks].join("\n");
}
/** The one lunch question, when someone's weekday lunch is not known. */
function lunchQuestion(unclear: string[], weekly: WeeklyEntry[] | null): string | null {
  if (!unclear.length) return null;
  const where = uniq(unclear.map((p) => weekly?.find((w) => w.person === p && w.where !== "home")?.where ?? "work"));
  const place = where.length === 1 ? placeText(where[0]) : "work";
  return `${unclear.length > 1 ? "Do" : "Does"} ${andWords(unclear)} take lunch from home to ${place}?`;
}

// ── The kinds model (docs/kinds-model-build.md): each dish's place in the catalog, each meal's kinds and templates, the
// family's cuisines. Code places what the catalog names (matchDish); one fast read places the rest. ──

/** A dish's place in the catalog as the setup reads it. kind null: not placed (its template part holds just the dish). own: a
 *  kind only this family has, named after their dish (decided 19). named: the family's words name one dish, or a category (any
 *  dish of a kind or sub-kind). parts: a dish plated as two ("curd rice" is rice and curd, decided 3). word: the family's words
 *  for it, for the read-back ("a poriyal"). */
export type Place = { kind: string | null; sub: string | null; item: string | null; own: boolean; named: "dish" | "category";
  parts?: { kind: string; sub: string | null }[]; word: string };

/** The family's words for a dish: "a poriyal" when they said it so ("a", "an", "some", "any" before it), else its name. */
export function wordOf(name: string, quote = ""): string {
  const n = plainWords(name);
  const m = n ? new RegExp(`(?:^| )((?:a|an|some|any) ${n})(?= |$)`).exec(plainWords(quote)) : null;
  return m?.[1] ?? name.trim().toLowerCase();
}

/** The words for plain rice a curry or curd is mixed with ("curd rice", "kadhi chawal", "varan bhaat"). */
const RICE_WORDS = new Set(["rice", "chawal", "chaval", "bhaat", "bhat", "annam", "anna", "sadam", "saadam"]);
/** The words for a plain roti said with a dish ("roti sabzi", "phulka dal", "chapati with aloo gobi"; owner, 26 Nov). A paratha
 *  is not one: it is its own dish. */
const BREAD_WORDS = new Set(["roti", "chapati", "chapathi", "chapatti", "phulka", "fulka", "rotli", "poli"]);
const JOIN_WORDS = new Set(["with", "and", "n", "aur"]);
const soleSub = (k: CatalogKind): string | null => (k.subs.length === 1 ? k.subs[0].name : null);
const manySubs = (kind: string): boolean => (catalogKind(kind)?.subs.length ?? 0) > 1;
const isStaple = (kind: string): boolean => !!catalogKind(kind)?.staple;

/** Where code places a dish, from the catalog alone; null when the catalog does not name it (the model reads it). An item is a
 *  dish; a sub-kind or kind is a category. Rice said with a curry or curd that the catalog names ("rasam rice", "rajma chawal")
 *  is two parts: the rice and the other (never when the words are one rice dish of the catalog's: "lemon rice"). */
/** What tells a family's region (decided 20): the cuisines they name in their own words, and each of their dishes' cuisines. */
export type Region = { said: readonly string[]; dishes: readonly string[][] };
/** A regional word's meaning for this family: the region they name, else the meaning their dishes point to. A dish points to
 *  a meaning when all its cuisines fit that meaning and no other (pappu, pesarattu: Andhra; idli, eaten all over the south:
 *  none); the meaning wins with more such dishes than all the others together. Null when nothing settles it. */
export function regionalFor(word: RegionalWord, region: readonly string[] | Region): RegionalMeaning | null {
  const r: Region = Array.isArray(region) ? { said: region as string[], dishes: [] } : (region as Region);
  const said = regionalMeaning(word, r.said);
  if (said) return said;
  const fits = (c: string, m: RegionalMeaning) => m.cuisines.includes(c) || (BROAD.includes(c) && m.cuisines.some((x) => REGION_OF[x] === c));
  const votes = word.meanings.map(() => 0);
  for (const cs of r.dishes) {
    const narrow = cs.filter((c) => !BROAD.includes(c)), use = narrow.length ? narrow : cs;
    if (!use.length) continue;
    const hit = word.meanings.map((m, i) => (use.every((c) => fits(c, m)) ? i : -1)).filter((i) => i >= 0);
    if (hit.length === 1) votes[hit[0]]++;
  }
  const total = votes.reduce((a, b) => a + b, 0), best = votes.indexOf(Math.max(...votes));
  return votes[best] > total - votes[best] ? word.meanings[best] : null;
}

export function codePlace(name: string, word = name.trim().toLowerCase(), region: readonly string[] | Region = []): Place | null {
  // A word that means different dishes by region (decided 20: "curry", "pachadi") is settled here only when the family's region
  // (their other dishes' cuisines, the region they name) says which; else the kinds read decides.
  const rw = regionalWordOf(name);
  if (rw) {
    const m = regionalFor(rw, region), k = m ? catalogKind(m.kind) : null;
    return m && k ? { kind: k.name, sub: m.sub ?? soleSub(k), item: null, own: false, named: "category", word } : null;
  }
  const whole = matchDish(name);
  const rin = regionalIn(name);
  if (rin && (!whole || rin.word.meanings.some((x) => norm(x.kind) === norm(whole.kind)))) {
    // A dish named with one ("cabbage curry", "tomato pachadi"): its vegetable and the word's meaning. A catalog item of the
    // word's own kinds yields to the meaning ("cucumber pachadi" in an Andhra home is a chutney); one of another kind stays.
    const m = regionalFor(rin.word, region), hit = m ? regionalDish(rin.base, m) : null;
    if (hit) return { kind: hit.kind, sub: hit.sub, item: hit.item, own: false, named: "dish", word };
    if (!whole) return null;
  }
  const ws = norm(name).split(" ");
  if (ws.length > 1) for (const [rice, rest] of [[ws[ws.length - 1], ws.slice(0, -1)], [ws[0], ws.slice(1)]] as const) {
    if (!RICE_WORDS.has(rice)) continue;
    const m = matchDish(rest.join(" ")), k = m ? catalogKind(m.kind) : null;
    if (!m || !k || k.name === "Rice" || k.part === "complete" || k.name === "Pulao") continue;
    if (whole && whole.kind !== m.kind) continue;
    const sub = m.sub ?? soleSub(k);
    return { kind: k.name, sub, item: null, own: false, named: "dish", parts: [{ kind: "Rice", sub: null }, { kind: k.name, sub }], word };
  }
  // A plain roti said with a dish ("roti sabzi", "roti with aloo gobi", "dal roti") is two parts: the roti and the dish (never a
  // roti of the catalog's own: "missi roti").
  if (ws.length > 1 && !(whole && isStaple(whole.kind))) for (const [bread, rest0] of [[ws[0], ws.slice(1)], [ws[ws.length - 1], ws.slice(0, -1)]] as const) {
    if (!BREAD_WORDS.has(bread)) continue;
    const rest = [...rest0];
    while (rest.length && JOIN_WORDS.has(rest[0])) rest.shift();
    while (rest.length && JOIN_WORDS.has(rest[rest.length - 1])) rest.pop();
    const m = rest.length ? matchDish(rest.join(" ")) : null, k = m ? catalogKind(m.kind) : null;
    if (!m || !k || k.staple || k.part === "complete") continue;
    if (whole && whole.kind !== m.kind) continue;
    const sub = m.sub ?? soleSub(k);
    return { kind: k.name, sub, item: m.by === "item" ? m.item : null, own: false, named: m.by === "item" ? "dish" : "category",
      parts: [{ kind: "Roti", sub: null }, { kind: k.name, sub }], word };
  }
  if (!whole) {
    // A vegetable said on its own ("bhindi", "lauki") is the catalog's sabzi of it: a side of the plate.
    const veg = ws.length <= 2 ? matchDish(`${name} sabzi`) : null;
    return veg?.by === "item" && veg.kind === "Sabzi" ? { kind: "Sabzi", sub: veg.sub, item: veg.item, own: false, named: "dish", word } : null;
  }
  const k = catalogKind(whole.kind)!;
  // A kind or sub-kind word said bare ("dosa", "rasam") names its decided dish (§5.1, the catalog's bare list): a dish; said
  // as any of it ("some dal", "any dosa") or with no decided dish ("upma", "sabzi") it is a category.
  // Only the kind's or sub-kind's own name, or another name of it no item holds, is bare (H7: "saaru" holds Udupi saaru: any rasam).
  const bare = whole.by !== "item" && !/^(?:some|any|all|different|a different) /.test(plainWords(word)) && !!bareDish(k.name, whole.sub) && bareWord(k.name, name);
  return { kind: k.name, sub: whole.sub ?? soleSub(k), item: whole.item, own: false, named: whole.by === "item" || bare ? "dish" : "category", word };
}

/** The dish a bare kind or sub-kind word names (§5.1: "dosa" is Plain dosa, "rasam" Tomato rasam): for a place read as a dish
 *  with no catalog item, whose name is the kind's or sub-kind's own word. Null otherwise ("Egg paratha roll" is their own item). */
export function bareOf(name: string, p: Place | null): string | null {
  if (!p?.kind || p.own || p.parts || p.item || p.named !== "dish" || isStaple(p.kind)) return null;
  const m = matchDish(name);
  if (!m || m.by === "item" || norm(m.kind) !== norm(p.kind) || !bareWord(p.kind, name)) return null;
  return bareDish(p.kind, m.sub ?? p.sub);
}

/** Whether the model must say if the family's words name a category or a dish: a kind or sub-kind word (not a staple) at a meal
 *  the catalog does not suggest it at. A category there gets new items of it; a dish stays just theirs (decided 19). */
export const needsNamed = (p: Place, meal: string): boolean =>
  !!p.kind && !p.own && !p.parts && p.named === "category" && !isStaple(p.kind) && !suggestMeals({ kind: p.kind, sub: p.sub }).includes(meal);

/** The meal a slot is, as the catalog says meals: a main meal's own, an add-on its main meal's, a tiffin or box "tiffin", any
 *  other meal of the family's "snack". */
export function mealOf(s: Pick<Slot, "name" | "kind" | "addon_of" | "order">): string {
  if (s.kind === "main") return s.name.toLowerCase();
  if (s.kind === "addon") return (s.addon_of ?? "dinner").toLowerCase();
  // A person's own meal in place of a main meal sits just after it: that meal.
  const own = SLOTS.find((m) => s.order === SLOT_ORDER[m] + INSTEAD_STEP);
  return s.order === SLOT_ORDER.tiffin ? "tiffin" : own ? own.toLowerCase() : "snack";
}


/** One dish the kinds read is asked about: its name, meal and words; `known` when code found its kind and only named is asked. */
export type KindsAsk = { name: string; meal: string; words: string; known?: Place };

/** The kinds read's answer for one dish made safe: a kind or sub-kind not in the catalog is none (own when no kind is left); a
 *  part not in the catalog is dropped, and fewer than two parts is no parts. A dish asked only for named keeps code's place. */
export function placeOf(ask: KindsAsk, x: Record<string, unknown>, word: string): Place {
  const named = x.named === "category" ? "category" : "dish";
  if (ask.known) return { ...ask.known, named, word };
  const k = x.own === true ? null : catalogKind(str(x.kind));
  if (!k) {
    const same = catalogKind(ask.name);
    // A name that is only a list of catalog kinds ("Dal roti sabzi") is no own kind: it is saved unplaced (kind null), never as a kind of its own (J11).
    if (!same && isKindList(ask.name)) return { kind: null, sub: null, item: null, own: false, named: "dish", word };
    return same ? { kind: same.name, sub: soleSub(same), item: null, own: false, named, word } : { kind: ask.name.trim(), sub: null, item: null, own: true, named: "dish", word };
  }
  const sub = catalogSub(k.name, str(x.sub)) ?? soleSub(k);
  const parts = arr(x.parts).filter(isObject).flatMap((p) => {
    const pk = catalogKind(str(p.kind));
    return pk ? [{ kind: pk.name, sub: catalogSub(pk.name, str(p.sub)) ?? soleSub(pk) }] : [];
  });
  // Parts are how this dish is plated (curd rice: rice and curd), so the dish's own kind is one of them.
  return { kind: k.name, sub, item: null, own: false, named, ...(parts.length >= 2 && parts.some((p) => p.kind === k.name) ? { parts } : {}), word };
}

/** The regional words among these dishes' names, each with its meanings by region, for the kinds read (decided 20). */
export function regionalLines(names: string[]): { word: string; meanings: string[] }[] {
  const words = uniq(names.map((n) => regionalWordOf(n) ?? regionalIn(n)?.word).filter((w): w is NonNullable<typeof w> => !!w).map((w) => w.word));
  return words.map((w) => CATALOG.regional!.find((r) => r.word === w)!).map((r) => ({ word: r.word,
    meanings: r.meanings.map((m) => `${m.cuisines.map((c) => CUISINE_NAMES[c] ?? c).join(", ")}: ${[m.kind, m.sub].filter(Boolean).join(" / ")}`) }));
}

/** The kinds read's answer: the dishes it placed, and those no answer placed (H4): left out by an answer, even when asked again
 *  (F4: a partial read), with no time to ask again, or asked of a call that failed. Each left dish is asked of the family. */
export type KindsPlaced = { placed: Map<string, Place>; left: KindsAsk[] };

/** The kinds read: one fast call for every dish asked, and one more for the dishes its answer left out. A failed call places
 *  nothing: what it was asked is left (H4). */
export async function kindsRead(model: ModelCall, asks: KindsAsk[], until: number, log: (l: string) => void, family: string[] = []): Promise<KindsPlaced> {
  const out = new Map<string, Place>();
  if (!asks.length) return { placed: out, left: [] };
  // Each ask has its own deadline, at most KINDS_MS and inside the setup's (never what pushes the setup past its budget: eval h4
  // ran 150.09 s): the first from now, the second from when it starts. On a timeout what it would place is left.
  const by = Math.min(until - KINDS_MARGIN_MS, Date.now() + KINDS_MS);
  const ask = async (these: KindsAsk[], first: boolean, by: number): Promise<KindsAsk[] | null> => {
    const regional = regionalLines(these.map((a) => a.name));
    const user = JSON.stringify({ catalog: catalogLines(), dishes: these.map((a) => ({ name: a.name, meal: a.meal, words: a.words,
      ...(a.known ? { known: [a.known.kind, a.known.sub].filter(Boolean).join(" / ") } : {}) })), ...(regional.length ? { regional, family_dishes: family } : {}) });
    const r = await askOnce(model, { tier: "balanced", task: "setup", purpose: "setup: kinds", system: KINDS_SYSTEM, user, schema: KINDS_SCHEMA, maxTokens: READ_MAX_TOKENS }, by, log);
    // No dishes list at all is no answer (a failed read), not one that left every dish out.
    if (!r.ok || !isObject(r.json) || !Array.isArray(r.json.dishes)) { log(`kinds: ${r.ok ? "no answer" : `${r.code}: ${r.message.slice(0, 200)}`}`); return null; }
    const rows = r.json.dishes.filter(isObject);
    const left: KindsAsk[] = [];
    for (const a of these) {
      const x = rows.find((y) => dishKey(str(y.name)) === dishKey(a.name) && (!str(y.meal) || same(str(y.meal), a.meal)));
      if (x) out.set(`${a.meal}|${dishKey(a.name)}`, placeOf(a, x, wordOf(a.name, a.words)));
      else left.push(a);
    }
    // A first answer that places none of the dishes asked (`dishes: []`) is no answer either: never every dish left out.
    if (first && left.length === these.length) { log("kinds: the answer placed none of the dishes asked"); return null; }
    return left;
  };
  const left = await ask(asks, true, by);
  // No answer (a failed call, or one placing none of the dishes) places nothing: every dish asked with no place of code's is left
  // (H4: no answer placed it), so the family is asked, never a bare word saved as their dish.
  if (!left) return { placed: out, left: asks.filter((a) => !a.known) };
  if (!left.length) return { placed: out, left: [] };
  // An answer that left dishes out (eval h18 rep 3: "Dry sabji" read as nothing, saved as a dish on the plate): asked again,
  // once, for only those, while KINDS_RETRY_MS of the setup's time is left. With no time, what the answer left out is left
  // (H4, eval h18 rep 2: no time is no answer placing it): the family is asked, never a bare word saved as their dish.
  if (until - Date.now() < KINDS_RETRY_MS) { log(`kinds: the answer left out ${left.length} dishes; no time to ask again`); return { placed: out, left }; }
  log(`kinds: the answer left out ${left.map((a) => `${a.name} (${a.meal})`).join(", ")}; asking once more for them`);
  const again = await ask(left, false, Math.min(until - KINDS_MARGIN_MS, Date.now() + KINDS_MS));
  // A failed second ask leaves what the first answer left out: still no answer placed it.
  return { placed: out, left: again ?? left };
}

/** A box's link to another meal, resolved: `kind` null = the whole plate of `from`. */
export type MealLink = { kind: string | null; sub: string | null; from: string };

/** A box's links on its meals (§5.4): the whole plate of another meal is the slot's one template; a kind of another meal joins
 *  every plate made of kinds, or is a plate of its own when there is none or it is a meal by itself (upma). A kind one of the
 *  box's own plates holds is that plate's and joins no other: "rice with sabji, upma, poha" read as links too stays its
 *  options, never one plate of all. */
export function withLinks(templates: MealTemplate[], links: MealLink[]): MealTemplate[] {
  const whole = links.find((l) => !l.kind);
  if (whole) return [{ parts: [{ from: whole.from }], share: null, said: null }];
  const out = templates.map((t) => ({ ...t, parts: [...t.parts] }));
  const holds = (t: MealTemplate, kind: string) => t.parts.some((p) => isKindPart(p) && norm(p.kind) === norm(kind));
  const wholeMeal = (kind: string) => catalogKind(kind)?.part === "complete";
  for (const l of links) {
    if (templates.some((t) => holds(t, l.kind!))) continue;
    const part: LinkedPart = { from: l.from, kind: l.kind!, ...(l.sub ? { sub: l.sub } : {}) };
    const onto = wholeMeal(l.kind!) ? [] : out.filter((t) => t.parts.some(isKindPart));
    if (!onto.length) { out.push({ parts: [part], share: null, said: null }); continue; }
    for (const t of onto) if (!t.parts.some((p) => isLinkedPart(p) && norm(p.from) === norm(l.from) && norm(p.kind ?? "") === norm(l.kind!))) t.parts.push(part);
  }
  return out;
}

/** Saved templates without their links (the box's links are laid on again from what was read). */
const unlinked = (templates: readonly MealTemplate[]): MealTemplate[] =>
  templates.map((t) => ({ ...t, parts: t.parts.filter((p) => !isLinkedPart(p)) })).filter((t) => t.parts.length);

/** A part in the family's words, for the read-back. */
const partWords = (p: TemplatePart): string => isKindPart(p) ? p.words ?? p.kind.toLowerCase() : "items" in p ? p.items.join(" or ").toLowerCase()
  : p.kind ? `the ${mealWord(p.from)} ${p.kind.toLowerCase()}` : `the ${mealWord(p.from)} as the family has it`;
/** How often a meal comes, in words, only as the family said it: a share of code's own (one day's meal: ONE_DAY_SHARE) is unsaid. */
const howOftenText = (t: MealTemplate): string => { const share = t.said ? t.share : null;
  return share && t.days ? ` (${keptOften(share, t.days)})` : share ? ` (${frequencyText(share)})` : t.days ? ` (${daysSaid(t.days)})` : ""; };
/** A meal's line in the family's words: "dosa or uttapam; or poha; or roti and sabji (most days)". */
export const mealLine = (templates: readonly MealTemplate[]): string => templates.map((t) => `${andWords(t.parts.map(partWords))}${howOftenText(t)}`).join("; or ");

// ── The family's cuisines (decided 7) ──

const BROAD = ["south", "north", "west", "east", "central", "northeast"];
/** A narrow cuisine's broad region: a Tamil kitchen is a South Indian one too. */
const REGION_OF: Record<string, string> = { tamil: "south", kerala: "south", karnataka: "south", andhra: "south", maharashtra: "west", gujarat: "west",
  goa: "west", parsi: "west", sindhi: "west", rajasthan: "north", punjab: "north", kashmir: "north", bengal: "east", odisha: "east", assam: "northeast" };
/** The words a family says its region or kitchen in, for each catalog cuisine. */
export const CUISINE_WORDS: Record<string, string[]> = { tamil: ["tamil", "tamilian"], kerala: ["kerala", "keralite", "malayali"], karnataka: ["karnataka", "kannadiga"],
  andhra: ["andhra", "telugu", "telangana"], maharashtra: ["maharashtrian", "marathi"], gujarat: ["gujarati"], goa: ["goan"], parsi: ["parsi"], sindhi: ["sindhi"],
  rajasthan: ["rajasthani", "marwari"], punjab: ["punjabi"], kashmir: ["kashmiri"], bengal: ["bengali"], odisha: ["odia", "oriya"], assam: ["assamese"],
  south: ["south indian"], north: ["north indian"] };
/** A cuisine in words, for the read-back. */
export const CUISINE_NAMES: Record<string, string> = { tamil: "Tamil", kerala: "Kerala", karnataka: "Karnataka", andhra: "Andhra", maharashtra: "Maharashtrian",
  gujarat: "Gujarati", goa: "Goan", parsi: "Parsi", sindhi: "Sindhi", rajasthan: "Rajasthani", punjab: "Punjabi", kashmir: "Kashmiri", bengal: "Bengali",
  odisha: "Odia", assam: "Assamese", northeast: "North-East Indian", south: "South Indian", north: "North Indian", west: "West Indian", east: "East Indian",
  central: "Central Indian", continental: "Continental", indo_chinese: "Indo-Chinese" };

/** The cuisines a placed dish tells of: its item's (else its sub-kind's, else its kind's) narrow cuisines with their regions, or
 *  the one broad region a list names alone (sambar is South Indian). A list of several broad regions (dal, roti) tells nothing,
 *  nor a sub-kind's or kind's that mixes regions and states (a wide family of dishes). */
export function cuisinesOfPlace(p: Pick<Place, "kind" | "sub" | "item" | "own">): string[] {
  if (!p.kind || p.own) return [];
  const k = catalogKind(p.kind);
  if (!k) return [];
  const it = p.item ? k.items.find((i) => norm(i.name) === norm(p.item!)) : null;
  const sb = p.sub ? k.subs.find((s) => norm(s.name) === norm(p.sub!)) : null;
  const fromItem = !!it?.cuisines?.length;
  const list = fromItem ? it!.cuisines! : sb?.cuisines.length ? sb.cuisines : k.cuisines;
  const narrow = list.filter((c) => !BROAD.includes(c));
  if (!narrow.length) return list.length === 1 ? [...list] : [];
  if (narrow.length < list.length && !fromItem) return [];
  return uniq([...narrow, ...narrow.flatMap((c) => (REGION_OF[c] ? [REGION_OF[c]] : []))]);
}
/** The family's cuisine profile: what their dishes tell, and the regions their own words name. Narrow ones first. */
export function cuisinesOf(places: Pick<Place, "kind" | "sub" | "item" | "own">[], lines: string[]): string[] {
  const out = new Set(places.flatMap(cuisinesOfPlace));
  for (const [c, ws] of Object.entries(CUISINE_WORDS)) if (ws.some((w) => namedIn(w, lines))) { out.add(c); if (REGION_OF[c]) out.add(REGION_OF[c]); }
  const order = Object.keys(CUISINE_NAMES);
  return [...out].sort((a, b) => (BROAD.includes(a) ? 1 : 0) - (BROAD.includes(b) ? 1 : 0) || order.indexOf(a) - order.indexOf(b));
}
/** The dishes that tell the family's kitchen: the family's own, at a meal more than one of them eats; never a row the planner
 *  added (a suggestion, a swap's item), nor one person's own meal ("oats" for one is no Continental kitchen). A catalog item
 *  tells its cuisine only when the family's own name names it, else the dish's sub-kind or kind does. */
export function kitchenDishes(db: Db): Pick<Place, "kind" | "sub" | "item" | "own">[] {
  const several = db.select().from(peopleTable).where(eq(peopleTable.active, 1)).all().length > 1;
  const ownMeals = new Set(listSlots(db).filter((s) => several && s.usual_people.length === 1).map((s) => norm(s.name)));
  const swapItems = new Set(listRules(db).flatMap((r) => (r.what === "swap" && r.gives?.type === "item" ? [norm(r.gives.item)] : [])));
  const named = (d: LibraryDish) => { const it = d.catalog_item && catalogItem(d.catalog_item)?.item;
    return !!it && [it.name, ...(it.aka ?? [])].some((w) => norm(w) === norm(d.name)); };
  return listLibrary(db).filter((d) => d.origin !== "planner_suggested" && !ownMeals.has(norm(d.slot)) && !swapItems.has(norm(d.name)))
    .map((d) => ({ kind: d.kind, sub: d.sub, item: named(d) ? d.catalog_item : null, own: false }));
}
/** The read-back's line for the cuisine profile, inviting a correction. */
export const kitchenLine = (cuisines: readonly string[]): string | null =>
  cuisines.length ? `Your kitchen: ${cuisines.map((c) => CUISINE_NAMES[c] ?? c).join(", ")}. Tell me if that's not right.` : null;

/** The meals whose kinds are read now, and their dishes' places: code's, else what was read before, else asked of the kinds
 *  read (`asks`; until it answers, code's place as a dish, or none). */
export type KindsPlan = { slots: Slot[]; places: Map<string, Place | null>; asks: KindsAsk[]; cache: Record<string, Place>;
  /** A first setup (the meals' saved templates are replaced), and the meals the new replies told. */ first?: boolean; meals?: ReadMeal[];
  /** The new replies (plain words) of a correction. */ fresh?: string[];
  /** All the family's dish names: the kinds read's context for a regional word. */ family?: string[];
  /** The family's words each dish read now was named in (its library row's and its example plates' quotes), by place key. */
  quotes?: Record<string, string[]> };
const placeKey = (slot: string, key: string) => `${slot.toLowerCase()}|${key}`;
const cacheKey = (meal: string, key: string) => `${meal}|${key}`;
const familyDishes = (db: Db, slot: string): LibraryDish[] => listLibrary(db, { slot }).filter((d) => d.origin !== "planner_suggested");

/** The family's region as their words tell it (decided 20): the regions they name, and the cuisines of each of their dishes
 *  (a dish named with a regional word by its vegetable's: "dondakaya" is a Telugu word, its catalog dishes Andhra ones). */
export function familyRegion(db: Db, lines: string[]): Region {
  const dishes: string[][] = [];
  for (const name of uniq(listLibrary(db).filter((d) => d.origin !== "planner_suggested").map((d) => norm(d.name)))) {
    if (regionalWordOf(name)) continue;
    const rin = regionalIn(name);
    if (!rin) { const p = codePlace(name); if (p) dishes.push(cuisinesOfPlace(p)); continue; }
    const bw = rin.base.split(" ").filter(Boolean);
    const items = bw.length ? CATALOG.kinds.flatMap((k) => k.items).filter((it) => [it.name, ...(it.aka ?? [])].some((w) => { const ws = norm(w).split(" "); return bw.every((x) => ws.includes(x)); })) : [];
    const cs = uniq(items.flatMap((it) => it.cuisines ?? []));
    if (items.length && items.every((it) => it.cuisines?.length)) dishes.push(cs);
  }
  return { said: cuisinesOf([], lines), dishes };
}

/** Every meal on a first setup; on a correction the meals whose dishes or meals changed, a meal with a dish the new
 *  replies name (read again, not from before: "the khichdi is any khichdi"), and any meal not read so yet. */
export function planKinds(db: Db, opts: { first: boolean; ops: Pick<Ops, "library" | "removeLibrary" | "meals" | "rebuild">; read: Pick<SetupRead, "library"> & Partial<Pick<SetupRead, "meals">>; cache: Record<string, Place>;
  fresh?: string[]; lines?: string[] }): KindsPlan {
  const region = familyRegion(db, opts.lines ?? []);
  const renamed = (name: string) => !opts.first && !!opts.fresh && namedIn(name, opts.fresh);
  const touched = new Set([...[...opts.ops.library, ...opts.ops.removeLibrary, ...opts.ops.meals].map((d) => d.slot), ...(opts.ops.rebuild ?? [])].map((x) => x.toLowerCase()));
  const slots = listSlots(db).filter((s) => opts.first || touched.has(s.name.toLowerCase()) || s.templates === null
    || familyDishes(db, s.name).some((d) => renamed(d.name)));
  const places = new Map<string, Place | null>(), asks: KindsAsk[] = [], quotes: Record<string, string[]> = {};
  for (const slot of slots) {
    const meal = mealOf(slot);
    for (const d of familyDishes(db, slot.name)) {
      const quote = opts.read.library.find((x) => dishKey(x.name) === d.key && same(x.slot, slot.name))?.quote ?? "";
      const qs = uniq([quote, ...(opts.read.meals ?? []).filter((x) => same(x.slot, slot.name) && x.parts.some((p) => p.dishes.some((n) => dishKey(n) === d.key))).map((x) => x.quote)].filter(Boolean));
      if (qs.length) quotes[placeKey(slot.name, d.key)] = qs;
      const had = renamed(d.name) ? undefined : opts.cache[cacheKey(meal, d.key)];
      const word = quote ? wordOf(d.name, quote) : had?.word ?? wordOf(d.name);
      const code = codePlace(d.name, word, region);
      if (code && !needsNamed(code, meal)) places.set(placeKey(slot.name, d.key), code);
      else if (had) places.set(placeKey(slot.name, d.key), { ...had, word });
      else {
        // A word alone is a dish (decided 19) until the read says otherwise.
        places.set(placeKey(slot.name, d.key), code ? { ...code, named: "dish" } : null);
        if (!asks.some((a) => a.meal === meal && dishKey(a.name) === d.key)) asks.push({ name: d.name, meal, words: quote || d.name, ...(code ? { known: code } : {}) });
      }
    }
  }
  const family = uniq(listLibrary(db).filter((d) => d.origin !== "planner_suggested").map((d) => d.name));
  return { slots, places, asks, cache: opts.cache, family, quotes, first: opts.first, meals: opts.ops.meals, fresh: opts.fresh };
}

/** A catalog item's contents laid on a dish's row: the catalog answers its tags (what it does not list, the item does not have),
 *  the rest stay as read. Null when the dish is no catalog item. */
export function catalogContents(d: Pick<LibraryDish, "contains" | "contains_read">, item: string | null): { contains: string[]; contains_read: string[] } | null {
  const t = item ? plannerTags(item) : null;
  if (!t) return null;
  return { contains: uniq([...d.contains.filter((x) => !t.read.includes(x)), ...t.contains]), contains_read: uniq([...d.contains_read, ...t.read]) };
}

/** Each hard swap with meals: the meals it is said at, its dish's keys (the item it gives; the family's word for it only when
 *  that word names one dish, never a kind word like "bread"), and the words it was said in (its quote and what it replaces). */
export const swapItems = (rules: (Pick<Rule, "what" | "hard" | "slots" | "to" | "gives" | "items" | "quote"> & { who?: string | null })[]): { slots: string[]; keys: string[]; quote: string; items: string[]; who: string | null }[] => rules
  .filter((r) => r.what === "swap" && r.hard && r.slots?.length && (r.to || r.gives?.type === "item"))
  .map((r) => {
    const m = r.to ? matchDish(r.to) : null;
    const byWord = !!r.to && (!m || m.by === "item");
    return { slots: r.slots!, quote: r.quote, items: r.items ?? [], who: r.who ?? null,
      keys: uniq([...(byWord ? [dishKey(r.to!)] : []), ...(r.gives?.type === "item" ? [dishKey(r.gives.item)] : [])]) };
  })
  .filter((w) => w.keys.length);
/** H11: each hard swap's item is a library dish of its meals (§9.4), so its contents are read before planning: a row at each of
 *  the swap's meals that has none, the family's (setup_named), placed by code when the catalog knows it. It is on no template
 *  (G1: writeKinds keeps a swap's item off its meal's templates). */
function swapItemRows(tx: Db, plan: KindsPlan, by: string, changes: Change[], log: (l: string) => void): void {
  const slots = listSlots(tx);
  for (const r of listRules(tx)) {
    if (r.what !== "swap" || !r.hard || r.gives?.type !== "item" || !r.slots?.length) continue;
    const item = r.gives.item, place = codePlace(item);
    for (const name of r.slots) {
      const slot = slots.find((s) => same(s.name, name));
      if (!slot || getLibraryDish(tx, item, slot.name)) continue;
      log(`kinds: ${slot.name}: ${item} is a swap's dish with no row; kept in the library, on no template`);
      upsertLibrary(tx, { name: item, slot: slot.name, origin: "setup_named", kind: place?.kind ?? null, sub: place?.sub ?? null,
        catalog_item: place && !place.parts ? place.item : null }, by, changes);
      if (place && plan.slots.some((s) => same(s.name, slot.name))) plan.places.set(placeKey(slot.name, dishKey(item)), place);
    }
  }
}

/** A dish is only a swap's (G1, review 1; H2) when every family sentence that names it holds the swap's words (or lies inside
 *  them): by the family's sentences, never by what a reader wrote of it, so a how-often said in the swap's own sentence is the
 *  swap's too. Named in any other sentence, or in none, it is a dish of the meal. */
export function swapOnly(name: string, sentences: string[], swap: { quote: string; items: string[] }): boolean {
  const sw = plainWords(swap.quote), naming = sentences.filter((s) => namedIn(name, [s]));
  return !!sw && naming.length > 0 && naming.every((s) => ` ${s} `.includes(` ${sw} `) || ` ${sw} `.includes(` ${s} `));
}

/** A category word's place: any dish of a kind or sub-kind, no one dish (§5.3). */
const isCategory = (p: Place | null): boolean => !!p?.kind && p.named === "category" && !p.item && !p.own && !isStaple(p.kind);

/** A box's link in kinds: the whole plate (null); else the kind the family's words name, as the linked meal's own parts say it
 *  ("sabzi" is the lunch's "dry sabji" part), else as the catalog names it; undefined when neither knows it. */
function linkKind(tx: Db, l: ReadLink): { kind: string; sub: string | null } | null | undefined {
  if (!l.words.trim()) return null;
  const from = listSlots(tx).find((s) => same(s.name, l.from));
  const w = plainWords(l.words);
  for (const t of from?.templates ?? []) for (const p of t.parts)
    if (isKindPart(p) && p.words && (wordsIn(plainWords(p.words), w) || wordsIn(w, plainWords(p.words)))) return { kind: p.kind, sub: p.sub ?? null };
  const m = matchDish(l.words);
  return m ? { kind: m.kind, sub: m.by === "kind" || !manySubs(m.kind) ? null : m.sub ?? null } : undefined;
}

/** Write the kinds read: each dish's kind, sub-kind and catalog item; each meal's templates, the saved ones with the meals the
 *  new replies told added (new words only add; a shape the store refuses is logged and that meal left as it was, never the setup
 *  failed); the family's cuisines; what was read, kept for corrections. Gives each meal's line in the family's words. */
export function writeKinds(tx: Db, plan: KindsPlan, placed: Map<string, Place>, opts: { lines: string[]; sentences: string[]; log: (l: string) => void; left?: KindsAsk[] }, by: string,
  changes: Change[]): { meals: Record<string, string>; changed: string[]; cuisines: string[]; asks: string[] } {
  const meals: Record<string, string> = {}, cache = { ...plan.cache }, changed: string[] = [], asks: string[] = [];
  const h0 = getHouse(tx);
  let state0: Partial<SetupState> = {};
  try { state0 = h0.setup_state ? JSON.parse(h0.setup_state) : {}; } catch { state0 = {}; }
  const allSlots = listSlots(tx), swaps = swapItems(listRules(tx));
  // Once a plan is out, a weekday in a reply names a day of that plan: a plate said of it is the meal's (mealRead planDayOnly).
  const planOut = !plan.first && listSlotDays(tx).some((d) => d.dishes.length > 0);
  for (const slot of plan.slots) {
    const dishes = placeDishes(tx, plan, slot, placed, { ...opts, cache, asks, swaps, allSlots }, by, changes);
    const dishOf = (name: string) => dishes.find((x) => dishKey(x.said) === dishKey(name) || dishKey(x.name) === dishKey(name));
    // A meal of only a hard swap's item is that person's rule, never a meal (§9.4, G1); a meal of a word no read placed and the
    // catalog does not hold waits for the family's answer (H4: never a bare word saved as their dish).
    const swapMeal = (m: ReadMeal) => { const ds = m.parts.flatMap((p) => p.dishes); return ds.length > 0 && ds.every((n) => !!dishOf(n)?.swap); };
    const unplaced = (m: ReadMeal) => m.parts.some((p) => !partKind(p) && p.dishes.some((n) => !dishOf(n)));
    const toTemplate = (m: ReadMeal) => templateOf(m, (kind, name) => {
      const d = dishOf(name);
      return d?.place?.kind && !d.swap && norm(d.place.kind) === norm(kind) && !isCategory(d.place) ? d.name : null;
    });
    const read = (plan.meals ?? []).filter((m) => same(m.slot, slot.name) && !swapMeal(m) && !unplaced(m));
    const added = read.filter((m) => !m.sideOf).map(toTemplate).map((t) => {
      const u = planOut ? planDayOnly(t) : t;
      if (u !== t) ruleImpact({ stage: "setup", rule: "mealRead.planDayOnly", quote: t.said ?? "", before: { slot: slot.name, days: t.days }, after: { slot: slot.name, days: null }, effect: "rescoped" });
      return u;
    });
    const links = (state0.links ?? []).filter((l) => same(l.slot, slot.name)).flatMap((l): MealLink[] => {
      const r = linkKind(tx, l);
      if (r === undefined) { opts.log(`kinds: ${slot.name}: the link to ${l.from} ("${l.words}") names no kind of it`); return []; }
      return [{ ...(r ?? { kind: null, sub: null }), from: l.from }];
    });
    // A category word is never a library row (§5.3): its words are on the meal's parts.
    for (const c of dishes.filter((x) => isCategory(x.place))) removeLibrary(tx, c.name, slot.name, by, changes);
    // A correction's meals take the place of the saved ones they correct (B1); words that only add keep them all. A side said
    // of one dish goes on that dish's plates (owner, 29 Nov: garlic bread with pasta, never a dinner of its own).
    const kept = plan.first ? [] : unlinked(slot.templates ?? []), notCorrected = plan.first ? [] : correctedAway(kept, added, plan.fresh ?? []);
    for (const t of kept.filter((x) => !notCorrected.includes(x))) ruleImpact({ stage: "setup", rule: "mealRead.correctedAway", quote: (plan.fresh ?? []).join(" / "), before: { slot: slot.name, plate: mealLine([t]) }, after: null, effect: "dropped" });
    const told = read.filter((m) => m.sideOf).reduce((ts, m) => sideOn(ts, toTemplate(m), m.sideOf!), addTemplates(notCorrected, added));
    const templates = withLinks(shapedPlates([...told, ...strayTemplates(dishes, told, mealOf(slot))], slot.name, "setup"), links);
    if (!templates.length && slot.templates === null) continue;
    try {
      upsertSlot(tx, { name: slot.name, templates }, by, changes);
      meals[slot.name] = mealLine(templates);
      if (JSON.stringify(slot.templates) !== JSON.stringify(templates)) changed.push(slot.name);
    }
    catch (e) { opts.log(`kinds: ${slot.name} not saved: ${(e as Error).message}`); }
  }
  const cuisines = cuisinesOf(kitchenDishes(tx), opts.lines);
  const h = getHouse(tx);
  let state: Partial<SetupState> = {};
  try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
  tx.update(house).set({ cuisines: JSON.stringify(cuisines), setup_state: JSON.stringify({ ...state, places: cache, meals: { ...state.meals, ...meals } }),
    updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, h.id)).run();
  changes.push(["house", h.id, "update", by]);
  return { meals, changed, cuisines, asks };
}

/** A meal's plates made whole (mealRead wholePlates, withCompanions), each change they make recorded (ruleImpact). */
export function shapedPlates(templates: MealTemplate[], slot: string, stage: string): MealTemplate[] {
  const split = wholePlates(templates);
  if (split.length !== templates.length || split.some((t, i) => t !== templates[i]))
    for (const t of templates.filter((x) => !split.includes(x))) ruleImpact({ stage, rule: "mealRead.wholePlates", quote: t.said ?? "", before: { slot, plate: mealLine([t]) },
      after: { slot, plates: split.filter((x) => !templates.includes(x)).map((x) => mealLine([x])) }, effect: "split" });
  const full = withCompanions(split);
  full.forEach((t, i) => { if (t !== split[i]) ruleImpact({ stage, rule: "mealRead.withCompanions", quote: t.said ?? "", before: { slot, plate: mealLine([split[i]]) }, after: { slot, plate: mealLine([t]) }, effect: "added" }); });
  return full;
}

/** The meals a meal's whole dish is in by itself. */
const ONE_DISH_MEALS = ["breakfast", "tiffin", "snack"];
/** The family's dishes of a meal on none of its meals' categories (the meals read left them out, or a typed tool added them):
 *  each kind a meal of its own where a dish of it is a whole meal (a dish of a kind had at breakfast, a tiffin or a snack there;
 *  a whole dish like biryani at lunch or dinner); a curry or a staple alone is none. Never a swap's item or the family's own word. */
function strayTemplates(dishes: PlacedDish[], templates: MealTemplate[], meal: string): MealTemplate[] {
  const out: MealTemplate[] = [];
  const onPlate = (kind: string) => [...templates, ...out].some((t) => t.parts.some((p) => isKindPart(p) && norm(p.kind) === norm(kind)));
  for (const d of dishes) {
    const k = d.place?.kind && !d.swap && !d.place.own && !d.place.parts ? catalogKind(d.place.kind) : null;
    if (!k || k.staple || !k.meals.includes(meal) || onPlate(k.name) || (!ONE_DISH_MEALS.includes(meal) && k.part !== "complete")) continue;
    out.push({ parts: [{ kind: k.name, words: (d.place!.word || d.said).toLowerCase(), ...(isCategory(d.place) ? {} : { dish: d.name }) }], share: null, said: null });
  }
  return out;
}

/** One of the family's dishes at a meal as saved: its name, the name they said it by, its place; `swap`: only a hard swap's item. */
type PlacedDish = { name: string; said: string; place: Place | null; swap?: boolean };

/** A meal's library rows with their places written: a bare kind word saved as the dish the catalog decided for it ("dosa" is
 *  Plain dosa), a word no read placed asked of the family (F4), a hard swap's item marked (§9.4, G1). The rows kept. */
function placeDishes(tx: Db, plan: KindsPlan, slot: Slot, placed: Map<string, Place>,
  ctx: { log: (l: string) => void; sentences: string[]; left?: KindsAsk[]; cache: Record<string, Place>; asks: string[]; swaps: ReturnType<typeof swapItems>; allSlots: Slot[] },
  by: string, changes: Change[]): PlacedDish[] {
  const meal = mealOf(slot), out: PlacedDish[] = [];
  const at = [slot.name, replacedMeal(slot, ctx.allSlots)?.name].filter((x): x is string => !!x);
  const swapsHere = ctx.swaps.filter((w) => w.slots.some((s) => at.some((a) => same(a, s))));
  const placeAt = (d: LibraryDish): Place | null => placed.get(cacheKey(meal, d.key)) ?? plan.places.get(placeKey(slot.name, d.key)) ?? null;
  for (const d of familyDishes(tx, slot.name)) {
    let place = placeAt(d);
    // A dish the kinds read's answers left out, twice, that code cannot place either (F4, D3e): its word may be a category
    // ("dry sabji"), so it is no library row (§5.1); the family is asked what it is.
    const left = !place && ctx.left?.find((a) => a.meal === meal && dishKey(a.name) === d.key && !a.known);
    if (left) {
      ctx.log(`kinds: ${slot.name}: ${d.name} not placed by the kinds read, asked`);
      removeLibrary(tx, d.name, d.slot, by, changes);
      const a = kindsAsk(wordOf(left.name, left.words), slot);
      if (!ctx.asks.includes(a)) ctx.asks.push(a);
      continue;
    }
    // Kept for a correction: a dish asked of the kinds read and not answered is asked again then.
    if (place && !plan.asks.some((a) => a.meal === meal && dishKey(a.name) === d.key && !placed.has(cacheKey(meal, d.key)))) ctx.cache[cacheKey(meal, d.key)] = place;
    let name = d.name;
    const bare = bareOf(name, place);
    if (bare && place) {
      ctx.log(`kinds: ${slot.name}: ${d.name} is their ${bare}`);
      const hit = catalogItem(bare), into = !!getLibraryDish(tx, bare, d.slot);
      renameDish(tx, d.name, d.slot, bare, by, changes);
      name = bare; place = { ...place, item: hit?.item.name ?? null, sub: hit?.item.sub ?? place.sub };
      ctx.cache[cacheKey(meal, dishKey(name))] = place;
      const c = catalogContents(getLibraryDish(tx, name, d.slot) ?? d, place.item);
      if (c) upsertLibrary(tx, { name, slot: d.slot, ...c }, by, changes);
      // H8: days and how-often said of the kind word ("parathas at the weekend") are its meal's, never the one dish it names.
      if (!into && (d.frequency || d.days?.length)) upsertLibrary(tx, { name, slot: d.slot, frequency: null, days: null, said: null }, by, changes);
    }
    const had = out.find((x) => dishKey(x.name) === dishKey(name));
    if (had) { if (bare && place) had.place = place; continue; }
    upsertLibrary(tx, { name, slot: d.slot, kind: place?.kind ?? null, sub: place?.sub ?? null, catalog_item: place?.parts ? null : place?.item ?? null }, by, changes);
    const swap = swapsHere.find((w) => w.keys.includes(dishKey(name)) || w.keys.includes(d.key));
    const only = !!swap && swapOnly(d.name, ctx.sentences, swap);
    if (only) ctx.log(`kinds: ${slot.name}: ${name} is only a swap's dish, on no meal`);
    out.push({ name, said: d.name, place, ...(only ? { swap: true } : {}) });
  }
  return out;
}

/** The read-back's question for a word the kinds read could not place (F4): one dish of theirs, or any of its kind. */
export const kindsAsk = (word: string, slot: Pick<Slot, "name" | "kind">): string =>
  `What do you mean by "${word}" at ${slot.kind === "main" ? slot.name.toLowerCase() : slot.name}: one dish you make (which one?), or a different one each time?`;

// ── apply_setup ──

/** A saved setup and a chat with no reply it has not read: what was saved, said again, and what is still to confirm; null when
 *  there is something new to read. */
function noNewReplies(db: Db, transcript: string[]): { said: string; asks: string[] } | null {
  const state = savedOf(db).state;
  if (!state) return null;
  const before = new Set(state.replies ?? []);
  if (repliesOf(transcript).map(plainWords).some((l) => l && !before.has(l))) return null;
  const meals = Object.entries(state.meals ?? {}).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
  const asks = asksIn(state.asks).filter((a) => !a.closed_at && !a.asked_at).map((a) => a.text);
  return { said: ["I didn't change anything from that.", ...meals, ...asks].join("\n"), asks };
}

/** The questions the setup chat has asked, kept on the saved setup. */
function saveAsked(db: Db, emit: Emit, asked: string[], by: string): void {
  const h = getHouse(db);
  let state: Record<string, unknown> = {};
  try { state = h.setup_state ? JSON.parse(h.setup_state) : {}; } catch { state = {}; }
  if (JSON.stringify(state.asked ?? []) === JSON.stringify(asked)) return;
  commit(db, emit, (tx, changes) => {
    tx.update(house).set({ setup_state: JSON.stringify({ ...state, asked }), updated_at: new Date().toISOString(), updated_by: by }).where(eq(house.id, h.id)).run();
    changes.push(["house", h.id, "update", by]);
  });
}

/** One write through the app's own route: its answer, or its refusal's reason. */
type Post = (path: string, body: unknown) => Promise<{ ok: true; body: any } | { ok: false; reason: string }>;

export type SetupResult =
  | { ok: true; said: string; /** The read-back's lines of what the family said: no defaults, no questions. */ facts?: string[]; changed: string[]; noted: string[]; dropped: string[]; asks: string[]; read: SetupRead; correction: boolean;
      contains_read: number; contains_missing: number; model: string; /** Relation words the read named no one at home by (Checked.unknown). */ unknown?: string[] }
  | { ok: false; reason: string; say: string };

/** Read the setup and save it (or, when a setup is saved already, the correction the new replies make). Never refuses the
 *  whole: what does not fit is noted, what was not said is dropped. */
export async function applySetup(deps: { db: Db; emit: Emit; model: ModelCall; post: Post; household: unknown; transcript: string[]; by?: string;
  log?: (l: string) => void; budgetMs?: number; oftenMs?: number; containsReserveMs?: number;
  /** Replies read before that are read as new again (their people were not known then: what named them was dropped). */ again?: string[] }): Promise<SetupResult> {
  const log = deps.log ?? ((l: string) => console.log(`[planner] apply_setup: ${l}`));
  const by = deps.by ?? "app";
  // The Butler reads the setup chat into the app as it goes, the whole chat each time: the questions it asked are kept, and a
  // chat with no reply the app has not read yet changes nothing else and calls no model.
  const asked = uniq([...(savedOf(deps.db).state?.asked ?? []), ...askedIn(deps.transcript)]);
  const again = (deps.again ?? []).map(plainWords).filter(Boolean);
  const readBefore = (replies: string[] | undefined) => new Set((replies ?? []).filter((r) => !again.some((a) => r === a || r.includes(a) || a.includes(r))));
  const unchanged = again.length ? null : noNewReplies(deps.db, deps.transcript);
  if (unchanged) {
    saveAsked(deps.db, deps.emit, asked, by);
    return { ok: true, said: unchanged.said, facts: [], changed: [], noted: [], dropped: [], asks: unchanged.asks, read: readOf(null, null, null), correction: true,
      contains_read: 0, contains_missing: 0, model: "none" };
  }
  let hhFacts = withPlannerPeople(deps.household, deps.db);
  let household = householdOf(hhFacts);
  // H16: the cook household.help lists stands in for a cook the first setup's read left out. On a correction the family's own
  // words about the cook win: a saved cook stays until a new reply removes her (diffSetup), never put back from the facts.
  if (savedOf(deps.db).state) delete household.cooks;
  let n = 0;
  const numbered = deps.transcript.map((l) => (/^A\d*:/i.test(l) ? `A${++n}: ${l.replace(/^A\d*:\s*/i, "")}` : l));
  let payload = { household: hhFacts ?? {}, transcript: numbered.join("\n") };
  const user = JSON.stringify(payload);
  const t0 = Date.now(), until = t0 + (deps.budgetMs ?? SETUP_BUDGET_MS) - SAVE_MARGIN_MS;

  // 1. The five reads at once.
  // The often read has its own deadline (OFTEN_MS, H5); the needed reads keep the setup's.
  const oftenUntil = Math.min(until, t0 + (deps.oftenMs ?? OFTEN_MS));
  // The swaps read, one reply at a time, beside them: the replies not read before only.
  const swapsAsked = Promise.all(swapChunks(numbered, readBefore(savedOf(deps.db).state?.replies)).map(async (chunk) => {
    const r = await askOnce(deps.model, { ...SWAPS_READ, user: JSON.stringify({ household: hhFacts ?? {}, transcript: chunk }) }, until, log);
    if (!r.ok) log(`swaps: model ${r.code}: ${r.message.slice(0, 200)}`);
    return r.ok ? r.json : null;
  }));
  const results = await Promise.all(SETUP_PARTS.map(async (part): Promise<ModelResult> => {
    const r = await askOnce(deps.model, { tier: part.tier, task: part.task, purpose: part.purpose, system: part.system, user, schema: part.schema, maxTokens: part.maxTokens },
      part.id === "often" ? oftenUntil : until, log,
      (x) => (x.ok && part.id === "dishes" && !arr(isObject(x.json) ? x.json.library : null).length ? { ok: false, code: "invalid_output", message: "no dishes in the answer" } : x));
    log(`${part.id}: model ${r.ok ? `ok (${r.model})` : `${r.code}: ${r.message.slice(0, 300)}`} in ${Date.now() - t0} ms`);
    return r;
  }));
  const failed = SETUP_PARTS.map((part, i) => ({ part, r: results[i] })).filter((x) => x.part.need && !x.r.ok);
  if (failed.length) {
    const r = failed[0].r as Extract<ModelResult, { ok: false }>;
    return { ok: false, reason: r.code, say: "I couldn't save the setup just now. Tell me \"save my setup\" in a little while; nothing you told me is lost." };
  }
  const json = (i: number) => (results[i].ok ? (results[i] as Extract<ModelResult, { ok: true }>).json : null);
  const model = (results[0] as Extract<ModelResult, { ok: true }>).model;
  const jsonOf = (id: (typeof SETUP_PARTS)[number]["id"]) => json(SETUP_PARTS.findIndex((p) => p.id === id));
  let read = readOf(jsonOf("home"), withSwaps(jsonOf("rules"), await swapsAsked), jsonOf("dishes"), jsonOf("often"), jsonOf("meals"));
  const noted: string[] = [];
  // B3 (spec 2026-11-29): the waitlist's placeholders ("spouse", "kid", "parents") take the names the replies use for them
  // ("Ankita", "Agastya", "dad"): one person each, the placeholder a nickname, its meals named for the name. A saved
  // placeholder is renamed everywhere (renamePlaceholder); a first setup saves the person by the name.
  const naming = placeholderNames(isObject(jsonOf("home")) ? (jsonOf("home") as Record<string, unknown>).names : null, household, read, deps.transcript);
  const readAs: typeof readOf = (...a) => renameInRead(readOf(...a), naming);
  if (Object.keys(naming).length) {
    log(`people: ${Object.entries(naming).map(([a, b]) => `${a} is ${b}`).join(", ")}`);
    hhFacts = withMapped(hhFacts, naming);
    household = householdOf(hhFacts);
    if (savedOf(deps.db).state) delete household.cooks;
    payload = { ...payload, household: hhFacts ?? {} };
    read = renameInRead(read, naming);
    if (savedOf(deps.db).state) commit(deps.db, deps.emit, (tx, changes) => { for (const [from, to] of Object.entries(naming)) renamePlaceholder(tx, from, to, by, changes); });
  }

  // A name a voice note spelt otherwise ("Ivani" for Evaani) is that person in this read too: their meals, rules and boxes by
  // their name, never a box of a second person (manual test, 30 Nov).
  const spellings = respelt(read, household);
  for (const [a, b] of Object.entries(spellings)) ruleImpact({ stage: "setup", rule: "setup.respelt", quote: a, before: a, after: b, effect: "renamed" });
  if (Object.keys(spellings).length) { log(`people: ${Object.entries(spellings).map(([a, b]) => `${a} is ${b}`).join(", ")}`); read = renameInRead(read, spellings); }

  // 2. The checks, and the lint's one re-read.
  const replies = repliesOf(deps.transcript);
  const said = familyLines(deps.transcript, hhFacts);
  const sentences = familySentences(deps.transcript, hhFacts);
  const oftenFailed = !results[SETUP_PARTS.findIndex((p) => p.id === "often")].ok;
  let checked = checkRead(read, { household, said, sentences, oftenFailed });
  // H1: what the home read left out (a box the family named, an add-on's carrying days) is asked of the home reader once, with
  // what is missing; the re-read is merged into the first read (mergeHome: nothing the first had is lost) when that clears
  // something and adds nothing to ask. Still left out: asked in the read-back, never guessed (an add-on with no carrying days is
  // not saved).
  const reread = (part: (typeof SETUP_PARTS)[number], more: Record<string, unknown>) => askOnce(deps.model, { tier: part.tier, task: part.task, purpose: `${part.purpose} (re-read)`,
    system: part.system, user: JSON.stringify({ ...payload, ...more }), schema: part.schema, maxTokens: part.maxTokens }, until, log);
  const partOf = (id: string) => SETUP_PARTS.find((p) => p.id === id)!;
  const oftenJson = json(SETUP_PARTS.findIndex((p) => p.id === "often"));
  // H15: the reply sentences that name food, checked against every quote the read saves (uncited).
  const replySentences = repliesOf(deps.transcript).flatMap((l) => l.split(/[.!?;]+/)).map(plainWords).filter(Boolean);
  // On a correction only a sentence of its new replies is read again or asked: the earlier ones were, when they were new (Shiva's
  // run, 27 Nov: a message about milk paid a 27 s dishes re-read for an old sentence).
  const before0 = readBefore(savedOf(deps.db).state?.replies);
  const newSentences = new Set(repliesOf(deps.transcript).filter((l) => !before0.has(plainWords(l))).flatMap((l) => l.split(/[.!?;]+/)).map(plainWords).filter(Boolean));
  const unwrittenNew = (read: SetupRead) => uncited(read, replySentences).filter((x) => newSentences.has(x));
  let dishesReread = false, uncitedAsked = false;
  const homeCtx = { household, sentences, transcript: deps.transcript };
  let gaps = homeViolations(checked.read, homeCtx);
  if (gaps.length && until - Date.now() >= RETRY_FLOOR_MS) {
    log(`home: the read left out ${gaps.map((v) => v.missing).join("; ")}; asking once more`);
    const r = await reread(partOf("home"), { missing: gaps.map((v) => v.missing) });
    if (r.ok) {
      const next = mergeHome(read, readAs(r.json, null, null));
      const nextChecked = checkRead(next, { household, said, sentences, oftenFailed });
      const left = homeViolations(nextChecked.read, homeCtx);
      // Taken when it clears something and leaves out nothing more that would be asked (a home_meal it leaves out is no question).
      const asked = (vs: HomeViolation[]) => vs.filter((v) => v.ask || v.slot);
      const clears = left.length < gaps.length || asked(left).length < asked(gaps).length;
      if (clears && asked(left).every((v) => gaps.some((x) => x.missing === v.missing))) {
        // A box the re-read adds was no meal when the dishes were read (their dish may sit on the shared meal): the dishes are read
        // once more against the meals as now read, and that read stands for the first; with no time, the box is asked about (OD7).
        const before = new Set(checked.read.slots.map((x) => x.name));
        const added = nextChecked.read.slots.filter((x) => x.kind === "custom" && x.instead_of && !before.has(x.name));
        read = next; checked = nextChecked; gaps = left;
        if (added.length && until - Date.now() >= RETRY_FLOOR_MS) {
          log(`dishes: ${added.map((x) => x.name).join(", ")} added by the home re-read; reading the dishes again`);
          // An uncited sentence joins this re-read (one dishes re-read per setup): its answer is merged into the first read.
          const unwritten = unwrittenNew(checked.read);
          dishesReread = true; uncitedAsked = unwritten.length > 0;
          const d = await reread(partOf("dishes"), { missing: [...added.map((x) => `what goes in ${x.name}`), ...unwritten], meals: checked.read.slots.map((x) => x.name) });
          const again = d.ok ? readAs(null, null, d.json, oftenJson) : null;
          if (again?.library.length) {
            read = { ...read, ...mergeDishes(read, again, { slots: checked.read.slots, sentences }) };
            checked = checkRead(read, { household, said, sentences, oftenFailed });
          } else log(`dishes re-read: ${d.ok ? "no dishes in the answer" : `model ${d.code}: ${d.message.slice(0, 200)}`}; the first dishes read stands`);
        }
      }
    } else log(`home re-read: model ${r.code}: ${r.message.slice(0, 200)}`);
  }
  if (gaps.some((v) => v.slot)) {
    read = { ...read, slots: read.slots.filter((s) => !gaps.some((v) => v.slot && same(v.slot, s.name))) };
    checked = checkRead(read, { household, said, sentences, oftenFailed });
  }
  // H3: a box in place of a meal with no link and nothing but a swap's item is re-read once from the dishes, naming the box; its
  // rows for that box are taken. Still nothing: writeKinds asks (OD7: no default link).
  // H15: a reply sentence that names food and that no saved quote cites is named in the same re-read (one dishes re-read per
  // setup); the rows that write it down are taken. Still uncited: logged, never guessed.
  // H6's rules re-read (below) needs nothing of the dishes': it runs beside the dishes re-read.
  const incomplete = checked.incomplete, rulesAsked = incomplete.length > 0 && until - Date.now() >= RETRY_FLOOR_MS;
  if (rulesAsked) log(`rules: ${incomplete.map(incompleteLine).join("; ")}; asking once more`);
  const rulesAgain = rulesAsked ? reread(partOf("rules"), { missing: incomplete.map(incompleteLine) }) : null;
  const empty = emptyBoxes(checked.read), unwritten = dishesReread ? [] : unwrittenNew(checked.read);
  if ((empty.length || unwritten.length) && !dishesReread && until - Date.now() >= RETRY_FLOOR_MS) {
    if (empty.length) log(`dishes: nothing read for ${empty.join(", ")}; asking once more`);
    if (unwritten.length) log(`dishes: not written down: ${unwritten.map((s) => `"${s}"`).join("; ")}; asking once more`);
    uncitedAsked = unwritten.length > 0;
    const r = await reread(partOf("dishes"), { missing: [...empty.map((b) => `what goes in ${b}`), ...unwritten] });
    if (r.ok) {
      const more = rowsFor(readAs(null, null, r.json, oftenJson), { sentences: unwritten, boxes: empty, meals: checked.read.slots.map((x) => x.name) });
      read = { ...read, ...mergeDishes(read, more, { slots: checked.read.slots, sentences }) };
      checked = checkRead(read, { household, said, sentences, oftenFailed });
    } else log(`dishes re-read: model ${r.code}: ${r.message.slice(0, 200)}`);
  }
  // J6: what the re-read still leaves out is logged, never a guessed row; and never a question either (spec 2026-11-29: the
  // "You said '…': which meal is that?" question on sentence fragments is gone; the first plan's feedback catches what is missing).
  for (const s of unwrittenNew(checked.read)) log(`dishes${uncitedAsked ? " re-read" : ""}: still not written down, nothing guessed: "${s}"`);
  // H6: a rule kept as a note for a field it lacks is re-read once from the rules part, naming what is missing; the re-read's
  // complete rules said in the same words stand in for it. Still incomplete: kept as a note, and logged.
  if (incomplete.length) {
    if (rulesAgain) {
      const r = await rulesAgain;
      if (r.ok) {
        const again = readAs(null, r.json, null).rules;
        const sameWords = (a: string, b: string) => { const x = plainWords(a), y = plainWords(b); return !!x && !!y && (x.includes(y) || y.includes(x)); };
        const whole = (x: Incomplete) => again.filter((g) => g.what !== "note" && !missingOf(g).length && sameWords(g.quote, x.quote));
        const fixed = checked.incomplete.filter((x) => whole(x).length);
        if (fixed.length) {
          read = { ...read, rules: [...read.rules.filter((g) => !fixed.some((x) => x.what === g.what && x.quote === g.quote)), ...fixed.flatMap(whole)] };
          checked = checkRead(read, { household, said, sentences, oftenFailed });
        }
      } else log(`rules re-read: model ${r.code}: ${r.message.slice(0, 200)}`);
    }
    for (const x of checked.incomplete) log(`rules${rulesAsked ? " re-read" : ""}: still incomplete, kept as a note: ${incompleteLine(x)}`);
    // J4: a note still naming a food and a how-often is a read-back question, never a saved guess.
    // Asked in their own words, never a count they did not say (owner, 29 Nov: "about 4-5 times a week" was the app's), and once.
    for (const x of checked.incomplete) if (x.foods?.length) {
      const n = checked.read.rules.find((g) => g.what === "note" && g.quote === x.quote);
      // How often they said already in another sentence ("millets, hmm, maybe like twice a week?"): theirs, never asked (C4).
      const said = weeklyCountIn(sentences, x.foods);
      if (said) { ruleImpact({ stage: "setup", rule: "setup.weeklyCountIn", quote: x.quote, before: howOftenAsk(x.quote, x.foods, n?.who ?? null), after: said, effect: "changed" });
        if (n && !n.frequency) n.frequency = said; log(`rules: ${x.foods.join(", ")}: ${said}, as they said`); continue; }
      const ask = howOftenAsk(x.quote, x.foods, n?.who ?? null);
      if (!checked.asks.includes(ask) && !answeredIn(ask, deps.transcript)) checked.asks.push(ask);
    }
  }
  for (const a of gaps.flatMap((v) => (v.ask ? [v.ask] : []))) if (!checked.asks.includes(a)) checked.asks.push(a);
  noted.push(...checked.noted);
  for (const d of checked.dropped) { log(`dropped: ${d}`); if (!checked.ruled.includes(d)) ruleImpact({ stage: "setup", rule: "setup.checkRead", quote: d, before: d, after: null, effect: "dropped" }); }
  await lintReread(deps.model, checked.lint, replies, until - (deps.containsReserveMs ?? CONTAINS_RESERVE_MS), log, { said: sentences, slotDays: checked.slotDays, dropped: checked.dropped, library: checked.read.library });

  // 3. The diff: a first setup takes all of it; a correction only what its new replies said.
  const saved = savedOf(deps.db);
  const first = !saved.state;
  const none: Saved = { slots: [], rules: [], library: [], cook: null, state: null };
  const before = readBefore(saved.state?.replies);
  const fresh = first ? said : replies.map(plainWords).filter((l) => l && !before.has(l));
  const ops = diffSetup(first ? none : saved, checked.read, fresh, first);
  if (first && Object.keys(naming).length) ops.state.named = { ...ops.state.named, ...naming };
  // No dish read (the read failed, or found none in the replies): asked as a real question, never a quiet note (#29); make_plan
  // will not plan a meal it knows no dish for.
  // Only when no reader placed any food of theirs: a meal the meals read wrote ("roti sabzi, dal with it") is dishes read (manual
  // test, 30 Nov: a dishes read that failed made "I couldn't read your dishes" after the meals were all read).
  if (noDishesRead(checked.read, saved)) {
    if (talksOfMeals(fresh)) checked.asks.push(DISHES_ASK);
    else ruleImpact({ stage: "setup", rule: "setup.talksOfMeals", quote: fresh.join(" / "), before: DISHES_ASK, after: null, effect: "dropped" });
  } else if (!checked.read.library.length && !saved.library.length) ruleImpact({ stage: "setup", rule: "setup.noDishesRead", quote: fresh.join(" / "), before: DISHES_ASK, after: null, effect: "dropped" });
  ops.state.asked = asked;
  for (const d of ops.discarded) log(`not in the new replies, not changed: ${d}`);
  commit(deps.db, deps.emit, (tx, changes) => writeOps(tx, ops, { first, household, replies: replies.map(plainWords) }, by, changes));

  // 4. Kinds: the dishes of the meals read now placed in the catalog, code first; a catalog item's contents from the catalog, so
  // the contains read asks only what the catalog cannot say. Then the contains read and the kinds read (what code could not
  // place) at once.
  const before4 = savedOf(deps.db).state;
  const plan = planKinds(deps.db, { first, ops, read: checked.read, cache: before4?.places ?? {}, fresh, lines: said });
  commit(deps.db, deps.emit, (tx, changes) => {
    swapItemRows(tx, plan, by, changes, log);
    for (const slot of plan.slots) for (const d of familyDishes(tx, slot.name)) {
      const p = plan.places.get(placeKey(slot.name, d.key));
      // A dish placed with no item is the item its exact name is, or for a staple named by its kind alone ("Roti") that kind's
      // everyday item (Phulka): the same reading the planner's checks make (exactCatalogItem), never a word match (J2).
      const c = catalogContents(d, p?.parts ? null : p?.item ?? exactCatalogItem(d, d.name));
      if (c) upsertLibrary(tx, { name: d.name, slot: d.slot, ...c }, by, changes);
    }
  });
  const tags = uniq([...BASE_TAGS, ...listRules(deps.db).flatMap((r) => r.items ?? [])]);
  const lib = listLibrary(deps.db);
  const ask = new Map<string, { name: string; tags: Set<string> }>();
  for (const d of lib) {
    const missing = tags.filter((t) => !d.contains_read.includes(t));
    if (!missing.length) continue;
    const had = ask.get(d.key) ?? { name: d.name, tags: new Set<string>() };
    missing.forEach((t) => had.tags.add(t));
    ask.set(d.key, had);
  }
  const [contains, { placed, left }] = await Promise.all([ask.size ? containsRead(deps.model, ask, until, log) : new Map<string, Record<string, boolean>>(),
    kindsRead(deps.model, plan.asks, until, log, plan.family)]);
  commit(deps.db, deps.emit, (tx, changes) => {
    for (const d of lib) {
      const r = contains.get(d.key);
      if (!r) continue;
      const read = Object.keys(r);
      upsertLibrary(tx, { name: d.name, slot: d.slot, contains_read: uniq([...d.contains_read, ...read]),
        contains: uniq([...d.contains.filter((t) => r[t] !== false), ...read.filter((t) => r[t])]) }, by, changes);
    }
  });
  const after = listLibrary(deps.db);
  const missing = after.filter((d) => tags.some((t) => !d.contains_read.includes(t))).length;
  if (missing) log(`contains: ${missing} dishes not read for every tag (unknown: the plan fails closed on them)`);
  // Each meal's kinds and templates; on a correction, a meal whose plates now read differently, and the cuisines, are said.
  const cuisinesBefore = houseView(getHouse(deps.db)).cuisines ?? [];
  const kinds = commit(deps.db, deps.emit, (tx, changes) => writeKinds(tx, plan, placed, { lines: said, sentences, log, left }, by, changes));
  for (const a of kinds.asks) if (!checked.asks.includes(a)) checked.asks.push(a);
  if (!first) {
    for (const [slot, line] of Object.entries(kinds.meals)) if (line && (line !== before4?.meals?.[slot] || kinds.changed.includes(slot))) ops.changed.push(`${slot}: ${line}.`);
    if (kinds.cuisines.join() !== cuisinesBefore.join()) ops.changed.push(kitchenLine(kinds.cuisines) ?? "No kitchen of a region noted.");
  }

  // 5. Shopping apps and subscriptions, through their own routes.
  if (ops.apps) {
    const res = await deps.post("/api/family/shopping-apps", { ...ops.apps, connected: houseView(getHouse(deps.db)).connected_apps });
    if (!res.ok) noted.push(`shopping apps: not saved (${res.reason})`);
    else if (!first) ops.changed.push(`Groceries from ${APP_NAMES[ops.apps.main]}.`);
  } else if (first && read.apps.main) noted.push(`${read.apps.main}: not a shopping app the planner orders on`);
  for (const s of ops.subscriptions) {
    const res = await deps.post("/api/items/subscription", { item: s.item, source: s.source || "a subscription", active: true });
    if (!res.ok) noted.push(`${s.item} subscription: not saved (${res.reason})`);
    else if (!first) ops.changed.push(`${s.item} comes on subscription.`);
  }

  // A fast saved with nothing said of what they eat on it, not read as total (run 28: "He fasts on Tuesdays"): the plan can
  // only guess, so the read-back asks. Their answer comes back as a correction and fills the rule's fasting_food.
  for (const r of listRules(deps.db)) if (r.what === "fasting" && r.who && r.fast !== "total" && !r.fasting_food?.length) {
    const a = fastingAsk(r.who, r.days);
    if (!checked.asks.includes(a)) checked.asks.push(a);
  }
  // An allergy kept on one person: does the whole kitchen go without it, or only their food? Asked once per allergy; whatever
  // the answer, it is not asked again (it is in the transcript). "Everything" comes back as a house rule (houseAllergies).
  for (const r of listRules(deps.db)) if (r.who && isAllergyRule(r)) {
    const a = allergyAsk(r);
    if (!checked.asks.includes(a) && !answeredIn(a, deps.transcript)) checked.asks.push(a);
  }

  // 6. The questions kept, each once (spec 2026-11-29 "Confirms"): a question asked before is never made again; one this read no
  // longer finds and nobody asked yet is let go (who / box / allergy / fast are found afresh from the whole chat each time).
  const lunchAsk = lunchQuestion(first ? savedOf(deps.db).state?.lunch_unclear ?? [] : ops.state.lunch_unclear, household.weekly);
  const found = lunchAsk ? uniq([...checked.asks, lunchAsk]) : checked.asks;
  // "I couldn't read your dishes" is let go too once any food of theirs is read (never asked after the meals are known).
  const kept = recordAsks(deps.db, found.map(setupAsk), { drop: (a) => REFOUND_KINDS.includes(a.kind) || a.key === setupAsk(DISHES_ASK).key, by });
  if (!found.includes(DISHES_ASK)) closeAsks(deps.db, [setupAsk(DISHES_ASK).key]);
  const openTexts = new Set(kept.filter((a) => !a.closed_at && !a.asked_at).map((a) => a.text));
  const asks = found.filter((a) => openTexts.has(a));

  // 7. The read-back: the whole setup the first time; on a correction, only what changed.
  // `facts`: only what the family said (never a default, never a question); the questions are `asks`.
  let text: string, facts: string[];
  if (first) {
    const back = readBackParts(deps.db, household, { noted, asks: asks.filter((a) => a !== lunchAsk) });
    facts = back.facts;
    text = [...facts, ...back.asks].join("\n");
  } else {
    facts = [...ops.changed, ...noted];
    text = [ops.changed.length ? ops.changed.join("\n") : "I didn't change anything from that.", ...noted, ...asks.filter((a) => a !== lunchAsk), lunchAsk && asks.includes(lunchAsk) ? lunchAsk : "Anything else to change?"].join("\n");
  }
  log(`${first ? "saved" : `correction: ${ops.changed.length} changes`} in ${Date.now() - t0} ms`);
  return { ok: true, said: text, facts, changed: ops.changed, noted, dropped: checked.dropped, asks, read: checked.read, correction: !first,
    contains_read: after.length - missing, contains_missing: missing, model };
}

/** apply_setup { household, transcript }: answers { ok, said, changed, noted, dropped, asks, read } or { ok: false, reason, say }. */
export function mountSetupRoute(hono: Hono<any>, db: Db, emit: Emit, opts: { model: ModelCall; budgetMs?: number; oftenMs?: number; containsReserveMs?: number;
  /** The household facts fresh from Flock, for a call that sends none (the Butler's mid-setup read); none: not read. */ household?: () => Promise<unknown> }) {
  const write = writeRoutes(hono);
  write("/api/family/setup", async (b, by, c) => {
    if (b.butler !== undefined && b.butler !== null && typeof b.butler !== "string") refuse("butler must be the Butler's name as it labels its lines");
    const facts = b.household ?? (opts.household ? await opts.household().catch(() => null) : null) ?? undefined;
    const transcript = transcriptLines(b.transcript, { butler: typeof b.butler === "string" ? b.butler : undefined, people: householdOf(withPlannerPeople(facts, db)).people.map((p) => p.name) });
    if (!transcript.length) refuse("transcript is required: the planner's questions and the family's replies, word for word, as Q: / A: lines");
    // A setup is read from the family's own replies (owner 24 Nov, #29: an agent sent one line of its own, "Ankita is the only
    // person eating at home", and the setup saved with no dishes). No reply, nothing to read: refused, never saved empty.
    if (!transcript.some((l) => /^A\d*:/i.test(l))) refuse("transcript has no family replies: send the planner's questions and the family's replies word for word, as Q: / A: lines (\"A: rice, sambar and a poriyal\"), never a summary");
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    for (const k of ["x-flock-agent", "x-flock-user"]) { const v = c.req.header(k); if (v) headers[k] = v; }
    const post: Post = async (path, body) => {
      const res = await hono.request(path, { method: "POST", headers, body: JSON.stringify(body) });
      const out = await res.json().catch(() => null) as any;
      return res.ok ? { ok: true, body: out } : { ok: false, reason: out?.reason ?? `refused (${res.status})` };
    };
    const again = b.again === undefined ? undefined : Array.isArray(b.again) && b.again.every((x) => typeof x === "string") ? b.again as string[]
      : refuse("again must be a list of the family's replies to read as new again");
    return { body: await applySetup({ db, emit, model: opts.model, post, household: facts, transcript, by, budgetMs: opts.budgetMs, oftenMs: opts.oftenMs, containsReserveMs: opts.containsReserveMs, again }) };
  });
}
