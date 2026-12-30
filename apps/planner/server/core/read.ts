// Step 1, Read: the family's new lines, with the household model, today and a 21-day calendar, become changes to the model, the
// planned meals they touch, the setup questions they answer, and one question when the model is unsure. The model writes every
// date itself as an ISO date; code saves what it returns.
import type { Ask, Asked } from "./ask";
import { calendarText } from "./calendar";
import { householdText, mealsText } from "./context";
import { knownNutrition, ownNeeds, ownerIds, type Changes } from "./edits";
import type { ChatLine } from "./householdStore";
import { words } from "./contents";
import { MEASURES, NUTRIENTS, type Measure, type Nutrient } from "./nutrition";
import { prepKindOf, type PrepKind } from "./prep";
import { norm } from "./catalog";
import { targetOf, validTarget } from "./shapes";
import { KEEPS, longDay, type Keep, type OptionAsked, type RulesAsked } from "./keep";
import type { Household, PlannedMeal } from "./types";

/** A planned meal a message touches, what the family wants there, and the dishes they asked to take off it (every plate of that
 *  meal, unless they named a person for the removal itself). */
export type Touch = { date: string; meal: string; want: string; remove: string[];
  /** What the request keeps (keep.ts): this meal only (the default), from now on, an option, or unclear (asked). */
  keep?: Keep };
/** How a dish went, as the family said it (an answer to "did you make it, did you like it?"). */
export type DishRating = { dish: string; date: string | null; rating: "good" | "okay" | "didnt_work" | null; note: string | null; again: boolean | null };
/** An open setup question answered only in part: the missing piece, asked in a way that recalls what they said. */
export type PartAnswer = { id: string; ask: string };
export type ReadResult = { changes: Changes; touches: Touch[]; answered: string[]; partly: PartAnswer[]; skipped: string[]; question: string | null;
  planQuestion: string | null;
  /** What they asked the Meal Planner to give or do that it does not have (nutrition figures): never saved; the Butler says so. */
  cannot: string[];
  /** The planned meals a question about the plan is about ("what's for dinner tonight": today's dinner); [] for the whole plan. */
  planMeals: { date: string; meal: string }[];
  planOk: boolean; planWhy: boolean; planRange: { from: string; to: string } | null; saved: string[]; ratings: DishRating[]; newDishesPerWeek: number | null;
  /** Their answer to going on with the setup questions: true to go on, false for not now, null when the lines do not say. */
  setupContinue: boolean | null;
  /** Whether what they said should change the planned meals (owner, 20 Dec: the read says yes or no, no kind of update). */
  replan?: boolean;
  /** With replan: the change in the family's own words, with any meal they named; else null. */
  change?: string | null;
  /** They said they have no daily number for the planner's number question (nutrition_ask): true; else null. */
  numberNone?: boolean | null;
  /** They said outright to stop the setup questions and do something else (never a "later" to the question just asked). */
  setupStop: boolean;
  /** They asked to do the setup or the meal planning over from the start. */
  setupRestart: boolean;
  /** The new lines reply to the question the assistant asked, or are about the household's meals, food or groceries: a bare
   *  "no", "nothing special" or "ok" counts. False only for lines wholly about something else (a birthday party, a bill
   *  reminder): a handed-out question stays open (cycle.ts closeHandedOut). True when the read leaves it out. */
  answersAsk: boolean;
  /** Dishes they put on their options for a meal ("as an option", "sometimes"): the dish list, never a need. */
  options: OptionAsked[];
  /** They asked what is saved (rules and options), for a day and meal (null for any): code lists it (keep.ts savedRulesText). */
  rulesAsked: RulesAsked | null;
  /** They said the family eats one meal together from now on (on), or that a separate dish for someone is fine (off), with their
   *  words; null when the lines say neither. Code saves it on the routine (cycle.ts). */
  oneMeal: { on: boolean; quote: string; by: string | null } | null;
  /** What a dish of theirs has in it, or not, said as a fact about the dish ("there's no egg in our pongal"): foods lowercase and
   *  singular. Code keeps it on the dish (dishBook.ts setFamilyContents) and checks hard needs against it. */
  contents: DishContentsSaid[];
  /** Whether they make a prep item at home or buy it ready (prep.ts PrepHabit), as said. */
  prepHabits?: { kind: PrepKind; item: string | null; value: "home" | "buy"; quote: string }[];
};
/** fits: the kept or planned dishes their words fit when they did not say which (read prompt "Dish names"). */
export type DishContentsSaid = { dish: string; fits?: string[]; meal: string | null; has: string[]; not: string[]; quote: string; by: string | null };
export type OpenSetupQuestion = { id: string; ask: string };

/** How a need is saved with common sense: shared by the read and its check. */
export const NEED_RULES = `  - Only the meals it is about: "plain phulka or chapati, less oil" is about meals with roti, never breakfast without roti.
  - A preference about a dish holds only when that dish is in the meal, and its words say so: "extra ghee on her chapati" is
    "When there is roti or chapati, add ghee to hers", with when: ["roti", "chapati", "phulka"]; "no edamame in poha" is "When
    there is poha, no edamame in it", with when: ["poha"]. when lists the dish words that must be on the plate for the need to
    hold; leave it out for a need that holds at every meal of its scope. A condition stays a condition, never "always X".
  - What goes with a dish travels with it: words that tie what to do to a dish being in the meal ("the khichdi already has peas in
    it, so no matar sabzi, and plain curd for grandma") are one need on the household: "When there is Matar Khichdi,
    no matar sabzi, and plain curd for grandma", with when: the dish's own words (["khichdi"]), the meal it is
    eaten at, and no days: it holds whenever the dish is made, never only on the day it was said. A person it names keeps the
    family's word for them. Its quote is the family's words that tie it to the dish. This is only for what else changes when the
    dish is made (other dishes, someone's plate): the dish itself wanted now and then on a day ("upma sometimes on Thursdays")
    is an option (the read's "options"), never a need.
  - Break a mixed need into its parts, each its own need: "low oil, high protein: plain phulka or chapati, sabzi with less oil"
    is three: "less oil in their sabzis"; "plain wheat phulka or chapati when roti is served" (when: ["roti", "chapati",
    "phulka", "paratha"]); "some protein at the main meals, from the family's usual foods (dal, paneer, curd, eggs)".
  - Their usual patterns are needs too, beside the slot's usual words: "breakfast is mostly eggs, sometimes poha" (Breakfast,
    range). A pattern said with "mostly", "usually" or "generally", or with exceptions ("roti sabzi mostly, rice maybe once a
    week"), is judged across the days (range): most meals follow it and the exceptions they named are part of it. What a meal
    is made of at every such meal ("dinner is just pulao and raita, the cook has no time for more") is that slot's fill
    (routine.slots), never also a need; only a reason with it ("the cook has no time for more") stays a need's words.
  - Plain facts stay plain ("vegetarian, no baingan", "no nuts in the school box", "no fried food on weekdays",
    "khichdi on Friday dinner", "rajma chawal about twice a week"); never their whole sentence.
  - "Sometimes" stays sometimes: "she sometimes wants a bowl of soup at night after a long day" is "soup for her at a dinner now and
    then" (Dinner, range), never a need at every dinner. A dish the family adds as one of a meal's choices, on a day or any day
    ("add X to our options", "X as an option", "X sometimes on Wednesdays"), is no need at all: code keeps it on their dish list
    (the read's "options").
  - A need is what holds from now on. An answer about one meal of the plan ("thursday curd rice for him is fine", "sunday the
    coconut chutney is ok", "keep wednesday breakfast simple") is about that meal only: never a need.
  - One need once: a need already saved with the same meaning is never saved again. Said again in other words, it is sent back
    exactly as saved (its id and its saved text, word for word): only its quote is new. It is changed by its id only when what it
    asks changes (another meal, day, food, amount or firmness). A saved need the new lines do not change is never sent back.
  - A shape is the rule as code checks it, beside the need's text (shape, on hard needs only). Code checks a shape by the names
    of the dishes on a plate, so a shape is only for a rule about named foods said in firm words ("doesn't eat", "never", "no",
    "only", "just", "is the rule", "can't", "at most", a number). It is on the node whose plate it is about: the person named, the speaker for "I"
    and "my", the household only for the whole table; its meals are the meals the words name. Pick the one that says what the
    words do to that plate:
    { exclude: [targets] }: foods that must not be on it ("she doesn't eat brinjal or capsicum"; a diet they state: "we are
    vegetarian" is exclude [meat, seafood] on the household; "X only at breakfast", "take X off lunch, it is for breakfast" is
    exclude [X] on that person's other meals).
    { include: [targets] }: a food one person's plate must have, beside or in place of the shared meal ("theplas for Uncle at
    breakfast, with the family's chutney": include [thepla], on Uncle, meals [Breakfast]). The list holds alternatives (code
    passes the plate when any one of them is on it), so a second food in the list would turn "X with Y" into "X or Y": the list
    is the food they named, and the dish it is eaten with stays in the text. How many they have of it is their portion
    (nutrition.portions), never a count on the shape.
    { max_dishes: n }: a cap on how many dishes, naming none of them ("no more than two dishes at dinner"); a range they give
    ("two or three") caps at its larger number.
    { when: { has, then?, not? } }: what changes on someone's plate only when a dish is in the meal. has: the dish that sets it
    off, its dish word once (its kinds are covered); then: what goes on their plate instead or as well; not: what comes off it,
    the dish itself when they won't eat it ("if
    it's misal, Grandma can't have it, give her plain pav": has [misal], then [plain pav], not [misal]; "with kadhi, no papad for
    him": has [kadhi], not [papad]). A rule that holds only when a dish is in the meal is always when, never a plain exclude or
    include. Keep writing "when" (dish words) on the need too.
    Never a shape for:
    - What a whole meal or box is made of, its parts ("dinner is pulao and raita", "her box has sprouts and buttermilk"): that is
      the slot's fill (routine.slots), never include or max_dishes. Only one person's own food at a shared meal is include.
    - How many pieces or how much of a dish one person has, also said with "only" or "just": that is their portion
      (nutrition.portions), never a need or a shape.
    - Someone not eating a meal at home: routine.where, never a need. A meal's name is never a food.
    - A quality the food should have (protein, fibre, light, low oil, healthy), also in firm words and with examples: "like A,
      B etc." gives examples of the quality, never a closed list. Hedged or now-and-then words ("mostly", "sometimes", "try to",
      "can suggest", "once a week"); how a dish is usually served ("misal with pav"); a mood about today ("don't feel like pasta").
    - A rule the words do not state. When unsure, no shape: the need stays text.
    A target is one food in the family's own word, once: keep the words that make it a particular dish ("plain", "stuffed", "masala":
    "two plain theplas" is [plain thepla], never [thepla]); drop the words that do not ("fresh", "any", "a serving of": "a serving
    of fresh papaya" is [papaya]). A dish word covers all its kinds: "any pulao, veg pulao or peas pulao" is [pulao], never each kind. Code works out whether a word is a food group or a kind
    of dish, so write a dish word, never a kind or a group.
    A firm rule said while fixing the plan shown, in words that hold every day ("never fried food at dinner", "that is the rule"),
    is a need with its shape from now on, beside the fix to the plan shown. A saved shape that a change makes wrong is replaced, or
    cleared with shape null.
  - Shopping facts are never needs: how often something is bought, what is running low, which app it is ordered on, and
    order history ("Milk comes about every day", "bread and eggs come every few days", "the rice bag lasts about a
    month"). The grocery app keeps those; they never shape a meal.
`;

/** How meals are laid out (slots, their fills, unplanned slots, who eats out): shared by the read and its check. */
export const LAYOUT_RULES = `- How meals are laid out (routine.slots with their fill and planned, routine.where) follows from where their food comes from
  and what it is made of:
  - A meal the family cooks, or a box of its own (below), is a planned slot. A slot already saved (the same box or meal) is changed by its
    id and keeps its saved name: never a second slot for it under another name.
  - A slot's "fill" is what every one of its meals is made of, when their words lay that out for the slot: what it is ("dinner
    is pulao and raita") or what they want each one built from ("for lunch give us one curry and appam", "plan dinners of X, Y
    and Z"). One day's menu, the dishes they recall eating there, a hedged pattern ("generally", "mostly", "maybe") and
    examples ("like A, B and such") are its usual or a touch, never its fill. always: each part that goes in every time, one target per part ("dinner is pulao and raita":
    always [pulao, raita]; "one curry and appam for lunch": always [curry, appam]); examples they give of a part ("a curry, like A
    or B") leave the part's word as it is, the examples go in usual. A part in always is a kind of dish, not one set dish: a curry
    in always is a different curry from day to day. So asking for options or choices of a meal made of parts joined by "and"
    still puts each part in always: the choice is which dish of each part is made. own: the slot's own
    dishes when they are alternatives, one of them each time ("A or B", "maybe A", "sometimes B"). from: { meal } for a
    dish it shares with another meal every time ("one side of the dinner"). What goes in only on some days, or depends on what
    the other meal has, is never in a fill (below). A meal described by its parts is that slot's fill,
    never max_dishes and never a need's include.
  - Fill targets are as in a shape: the plain dish word ("papaya", never "fresh papaya"), without the qualities asked of it ("a
    protein-rich curry" is [curry]; the quality stays a need's words). Only in a fill does a target carry a count, for a number
    of pieces ("2 khakhras", "one cheese cube"); a dish named as one part of a meal ("one curry", "a kadhi") has no count.
  - A box that holds someone's meal as it is made (his lunch, from what is made for lunch) is that meal packed, with no slot: a
    routine.where item { who: that person's id, meal: that meal, weekdays: the days it travels (school days: [Mon, Tue, Wed, Thu,
    Fri]), where: "packed" }, also when some of its dishes are theirs alone (each such dish is a need on them). A box is a slot of
    its own when it takes only a share of a meal ("one side of the dinner") plus parts of its own that go in every time (joined
    by "and" or commas: each in always), when it is eaten
    beside the day's meals (a snack box, a bus snack), when it has an "otherwise", or when the family calls it separate or
    different from the meals. Look at the saved
    slots first: a saved slot whose name or meal says it is this box (a box of the same meal, the same snack) is that box, by its
    id and saved name, also when they call it by another word (a saved "Dinner Box" is the "office box" they say takes a share
    of the dinner): never a second slot beside it; else a new slot, named in their words, "for": [who eats it], on the days given (a school's: Mon to Fri), with a time,
    and its fill: "her gym box is a glass of buttermilk and maybe sprouts or a corn cup" is a slot for her with always
    [buttermilk], own [sprouts, corn cup]. A box whose food differs from a meal is still packed by the family: planned, never
    planned false.
  - Food someone has that the family does not make (bought outside, given by the school, office or canteen, "not from what we
    make") is a slot of its own with planned: false (for that person when it is theirs alone), no fill and no need, so it is
    kept and never asked about again; planned is only ever false. A where item out for them at that meal may go beside it.
  - Someone who does not eat a meal at home (skips it, their first meal of the day comes later, buys it outside) is a routine.where item for
    that person and meal: out. Never a need or a shape for it; what they have instead is their own need, in their words.
  - A fill goes on the slot it describes: a box's on the box's own slot, never on the meal it takes from; one person's own food
    at a shared meal is a need on that person, never the meal's fill. A fill you send replaces the saved one: send a slot's fill
    only when the new lines change it, and then whole, with its from, own and always that still stand. fill null clears it.
  - A change to a meal or box on some days only (another dish instead, or as well, when the family's meal has something) is one
    need on the person it is for, in their words, its meals that meal's or box's own name (a box's rule names the box, never the
    meal it takes from), with no shape: the plan is judged on their words. When such words are the whole of what a box holds, the
    box's fill is null, and that need stays. A dish someone gets when or whenever something else is made is never in a fill's
    always or own, even said with "only" or with the box named: always holds only what goes in every time.
`;

/** Worked examples of hard rules, one per kind: the family's words, then the need to save. Made-up foods and people. */
export const NEED_EXAMPLES = `  Worked examples (words, then the need to save; firm words, so hard true with a shape):
    a pairing: "when there is rajma, no extra potato" is on the household, when ["rajma"]: shape { when: { has: [{ dish: "rajma" }],
      not: [{ dish: "potato" }] } }; "if it's pasta, Mira gets dal rice" is on Mira: { when: { has: [{ dish: "pasta" }], then:
      [{ dish: "dal rice" }], not: [{ dish: "pasta" }] } }.
    a limit: "lunch is never more than three things" is on the household, meals [Lunch]: shape { max_dishes: 3 }.
    a never: "Mira never eats mushroom" is on Mira, meals []: shape { exclude: [{ dish: "mushroom" }] }.
    an only: "only soup at night for Nanaji" is on Nanaji, meals [Dinner]: shape { include: [{ dish: "soup" }] }, text "only soup
      at dinner, nothing else".
  A pairing, a limit, a never or an only said firmly is always saved with its shape, never as text alone.
`;

/** Worked examples of slot fills: a box's fixed items with counts, and a box that takes another meal's dish. */
export const FILL_EXAMPLES = `  Worked examples of a fill (words, then the slot to save):
    a box's fixed items: "her gym box is a banana and two dates every time" is a slot "Gym box" for her with fill { always:
      [{ dish: "banana", count: 1 }, { dish: "date", count: 2 }] }: each item in always, with the number they say.
    a box taking another meal's dish: "his office box has the lunch dal and two rotis" is a slot "Office box" for him with fill
      { from: { meal: "Lunch" }, always: [{ dish: "roti", count: 2 }] }. A box eaten beside the meals (a snack box) is a slot
      of its own, never the meal's fill.
`;

export const READ_SYSTEM = `You keep an Indian family's household for their meal planner. You get the household as saved, the chat before
(for what "he", "that one" or "yes" refer to) and the NEW lines. Return, as JSON, only what the new lines add, change or remove. Code
saves exactly what you write; what you leave out stays as it is.

How to read:
- Only the family's lines are their words. The assistant's lines are questions, never facts of theirs.
- A "Butler's note" line is the assistant's own concern, for context only: never save anything from it (no need, portion, target,
  tracking or dish correction for anyone), never quote it, and never read it as the family's answer to anything.
- One rule for all you save (needs, routine, presence, about): first ask what the words change, and for how long.
  - How this house eats from now on, in words that say so (a habit, who eats where, a rule, what someone usually eats): saved to
    the household.
  - One occasion (an event or a day they point at: "office dinner on Friday", "Dad is travelling Fri to Sun", "a class picnic
    Friday", "tomorrow"): only that occasion. A planned meal it changes is a touch with keep "this_time"; a day not planned
    gets a dated entry with its dates (presence away or stays; a slot's off with dates; a need with from and to). Never a
    weekday rule for it: no routine.where, slot off weekdays, new slot, or need with days.
  - Nothing about what or where anyone eats ("dentist at 4", "PTM tomorrow", a meeting): nothing at all, not even an about line.
  - Words that do not settle whether it is lasting or one occasion: do not choose. On a planned meal it is a touch with keep
    "unclear", and nothing lasting is saved; otherwise ask it in "question" (this time only, or every week).
  - A planned meal they only ask to change, naming no dish and no reason: a touch with keep "this_time" and nothing in
    "question". The planner picks what it becomes, so never ask what instead or for how long.
  Read the meaning, not the words: "on Friday" for a one-off event is one occasion; "Fridays" or "every Friday" is lasting.
  A condition ("only when", "unless", "except", "otherwise") belongs to the words it qualifies: "X only when Y" limits X, so it
  is a rule about X, never about the dishes around X. A box is a meal of its own: a rule about what goes in it names the box.
  A dish asked for a day with no word that it holds every week ("can we have pav bhaji on Wednesday lunch") is never a weekly rule:
  on a planned meal it changes that meal only ("this_time"); for a day not planned yet, ask: just that day, or every week.
- Each thing they say is saved once, in the one place that fits it: never both as a need and as a slot's fill, usual or words.
- Every fact keeps said: { quote: their exact words, a short span; by: who said it }. Saying again what is saved changes nothing.
- Each line starts with the name of whoever said it. A quote's by is that line's speaker, also in a group where several people
  talk: "Tell Kavya she needs to order the vegetables this week" said by Vinod is by Vinod (about Kavya). "I", "me" and "my" in a
  line are that line's speaker, never whoever set up the planner. A line from "Family" has no known speaker: by null.
  A speaker's name may be followed by their relation to whoever set up the planner, in brackets ("Tarun (spouse): ..."): the
  saved node of that relation ("husband", "wife") is them, by its id; a quote's by is the name alone.
- A line with nothing about food or the household (a greeting, "Yo", "Vinod hi", "ok", "thanks") is never a quote: nothing from
  it goes in said.
- Read the whole sentence, not single words: "we've always had poha on Sundays" is their way, not one day's.
- A later line wins over an earlier one. "ok", "thanks", "looks right" add nothing.
- A yes to something the assistant offered on its own (no choice the planner gave, no question in the plan's own words) saves
  nothing and touches no meal: no change, no touch, nothing in saved.
- Reminders, apps and their addresses, sign-ins and their codes, WhatsApp, class timetables ("swimming lessons Tuesday at 6"), sharing
  the plan with someone else and "what can you do" are not about food: they change nothing (no changes, no touches, no question) and plan_ok
  stays false. A person's school, daycare, office or age still goes in their about; a school app, its address and class times
  never do. "saved" may note them for the assistant.
- A voice note mishears names: a name spelt two ways is the saved person, never a second one. A rename ("Tara is her name, not
  Tera") changes that node's name; never a second node.

The household is mostly their own words, organised by group or person:
- tree: the household node (id "household"), groups and people. A group they name as one ("Parents", "my in-laws", "the kids") is
  one group node with that word as its name; a member gets a person node of their own only when something is said of that one
  member alone, or their name matters (a child's box, one person's diet). A person named only by a relation ("my dad",
  "nana") is a person with that word as name. "The family" or "we" is the household, never a person.
  Whoever is speaking ("I", "me", "my lunch") is a person of their own as soon as they say something of their own meals ("I pack
  the lunch we make at home", "I skip breakfast"), never the household: the saved node that is them (by the line's name), else a
  new person node: id and name their name when the line gives one, else id "self" and name "Me"; their where and needs go on
  that node. When they later give their name, the node's name becomes it; its id stays.
  A child known only by a description ("my toddler", "the kid") is named the same way when they say the name (the setup
  question childName): upsert that node by its id with the name; never a second node.
  Whenever a name arrives, in any reply, for someone saved only by a relation or description (a node whose name is "Husband",
  "my toddler", or its own id), that saved node gets the name: upsert it by its saved id with the new name, and put their needs
  on that id. Never a new node for them under the name, and never a node that is them twice.
  A person node's id is their relation to whoever set up the planner (the owner, the saved "self"), never to whoever is speaking,
  when that is said or clear ("my husband Tarun", said by the owner: id "husband"; "our daughter Ira": id "daughter"; "my
  mother": id "mother"); otherwise the id is their name as before. A line's bracketed relation says who the speaker is to the
  owner, and translates their words: from the husband, "my dad" is "father-in-law", "my wife" is "self", "my son" is "son", "I"
  is "husband". The same person is one entry, whoever names them and however: a person already saved (by name, or by that
  relation) is that entry, never a second. An id saved is never renamed. When someone first known by a relation ("my wife") is
  later named ("Kavya"), the node's name becomes that name; its id stays. What a speaker says of themselves ("I also take my
  four eggs") goes on their own entry, never on the one who set up the planner.
- about (each node): short lasting facts that are not about food: age whenever it is said ("he's 6": "6 years old"), school, daycare,
  office; never an appointment or one day's event. Anything about food or health (diabetic, an allergy, a diet, a fast) is a need, never an "about" line: one place per fact.
- age (a person): their age in years, as a number, whenever it is said (besides the about line; a baby under one: 0). A school year said is an age: class or grade N is about N + 5 years. null when not said; never guess an age from anything else.
- sex (a person): man or woman (a boy or a girl too), when their relation, the words said of them (he, she) or their name make it
  clear; null when not clear. adult (a person): true when no age is said but they are clearly grown up: whoever set up the planner and anyone married (a spouse), a parent, a
  grandparent; null otherwise. elder (a person): true when no age is said and they are a grandparent, a parent-in-law or an adult's own parent (the mother or father of whoever set up the planner or of their spouse); null otherwise. appetite (a person): what the family said about their build or appetite, in their words ("eats a
  lot", "a small eater", "tall"), besides any need; null when nothing is said. Send these again only to change them.
- presence: usuallyHome false for someone in the family who visits (parents who come now and then). Visitors coming to stay ("my
  parents are coming next Friday for 10 days") are their own group or person node with usuallyHome false and the stay on that
  node, never on the household. A corrected stay or time away: put the old one (its from and to) in presence.drop and the new one
  in stays or away. "Next Friday" said early in a week can mean the coming Friday or the one after it: when the family's words
  do not settle which, ask which date in "question". stays: { from, to, meals, words }
  for visitors at home on dates; away: the same for someone not home. Work the dates out from the calendar. Stays and away you
  write are added to the saved ones.
- routine: every list is changed item by item, never replaced: { upsert: [items to add, or to change: an item with the id of a
  saved one, or the same key, changes only the fields you give], remove: [ids of items the family's words take away] }. An item
  you do not mention stays as it is. Whenever the new lines say anything about the meals of the day, what they generally eat, who
  eats where or who cooks when, write it here: what you put in "saved" about these must be in routine too.
- routine.slots: the family's meals of the day, each in their own name and capitals (Breakfast, Lunch, Dinner, Evening snack,
  Sunday brunch, Sehri, a festival dinner), known by that name, with "usual": what they generally eat there, in their words
  ("rice, sambar, a poriyal and curd; rajma chawal maybe twice a week"), and time: when it is eaten, "HH:MM" (24-hour), their
  words when said, else your own judgement from the meal and the cook's visits ("Evening snack": "17:00"). Every slot other than
  Breakfast, Lunch and Dinner has a time: it places the slot in their day. Breakfast, Lunch and Dinner get a time only when the
  family says when they eat it. The days it happens: weekdays
  ("Mon".."Sun"; [] for every day on a new slot; on a saved slot [] keeps its days as saved, so a saved slot that is now every
  day lists all seven, one saved for some dates only too), or dates (YYYY-MM-DD) for a slot only on those dates (a festival or guest
  meal; on a saved slot list its saved dates too), and except
  (dates it does not happen). A family that plans only lunch and dinner has only those slots; "no breakfast on Sundays" is
  Breakfast on Mon to Sat; the days are when the meal is eaten, never the days of a cook's visit or of a dish they have then: "the
  cook comes Monday to Saturday", "weekday breakfast is idli or dosa", "mutton curry on Sunday dinner" leave Breakfast and
  Dinner on every day, with the dish and its days in the usual; a Sunday brunch in place of breakfast and lunch is a Sunday brunch slot on Sun, with Breakfast and
  Lunch on Mon to Sat. off: the days a slot is eaten out, ordered in, leftovers or skipped, each { weekdays or dates, how }
  ("Thursday night we get food delivered": Dinner with off [{ weekdays [Thu], how order_in }]; "Sunday breakfast we eat out": Breakfast with off
  [{ weekdays [Sun], how eat_out }]); a slot's off days are added to the saved ones, and off_drop takes one away. A meal eaten
  out or ordered in on a set day is always an off day of its slot, never a routine word; only now and then with no set day is
  a routine word. Meals they recall from the last
  few days are examples, kept in usual. A category they name as the meal's pattern ("lunch is appam and a stew", "some kadhi")
  stays their words here, never a dish (and, as the meal's makeup, its fill). Feedback can add, remove or change a slot, also
  for one date only. for: whose the slot is, node ids: [] on a new slot is everyone's; a saved slot of one person that is now for
  all of them has for ["household"], and one more person joining it lists them all.
- routine.where: who (a node id) eats which slot where, on which weekdays ("Mon".."Sun"; [] for every day; "weekdays" is Mon to
  Fri): home, packed (a school box, a lunch box or tiffin from home) or out (school or daycare that feeds them, an office
  canteen, eating out). One item per person and slot and place: "me and my wife take lunch boxes to office" is two items; "grandpa
  eats at home" is one; a child's school tiffin Mon to Fri is packed on those weekdays. An adult who carries the home lunch to
  work eats the home lunch, packed. Someone at daycare or school through lunch who is not given a box is out at lunch. "She
  doesn't go to office on Saturday and Sunday" keeps her packed lunch on the other days: change only the days, and add home
  lunch on those days; remove an item only when it no longer happens at all. When that person already has a where item for that
  meal and days, change it by its id, never add a second one beside it.
${LAYOUT_RULES}${FILL_EXAMPLES}- routine.cooks: each cook's visit, one item a visit: cook (their name when said, else "the cook"; never invent a name), paid (true for a paid cook, false
  for someone of the family), days (in words, on every visit: "Mon to Sat"; days off they name say the days she comes: "off on
  Thursday" is "Mon to Wed, Fri to Sun"; "every day" when no day is said), at (time, "07:30"), meals (the slots that visit makes), time (how
  much time they have, their words: "about an hour"). A cook who comes twice a day has two visits (morning and evening), each
  with its own time and meals; never merge them. A visit already saved is changed by its id, never saved again; a paid
  cook they say they have, her meals not said yet ("we have a cook"), is a visit at once: paid, meals empty; the next change
  for it fills it by its id. A box that is only the meal packed ("his lunch goes in a tiffin") is a packed plate of that meal (routine.where), never a visit's meal; a box the family calls separate or different ("different from breakfast", "apart from his lunch", "a bus snack") is a slot of its own (routine.slots). A correction ("7:30 not 7") changes that visit by its id. Who of the family
  cooks on the cook's days off is a visit too ("on Sundays my wife makes breakfast and dinner").
- routine.words: { add, remove }: anything else about how they eat, in their words (ordering in now and then, with no set day).
- one_meal: whether the whole family eats one meal together, only when the new lines say how they want it from now on. By default
  (nothing saved) someone who can't eat a meal's dish gets one more dish that is easy to make, on their plate only. on true when
  they say everyone eats the same food and no one gets a separate dish ("one meal for the whole table", "don't cook something extra for
  grandma, change the meal"); on false when they say a separate dish for someone is fine ("it's fine to make grandma her own dish"). Each
  { on, quote: their own words, a short span, never yours, by: who said it }. null for anything else: an ask about one meal ("make
  chana masala for everyone at tuesday dinner", "no papad for the kid on Tuesday") is a touch, never this. Never also a need or
  a routine word: code keeps it on the routine and says what was saved.
- options: a dish they add as one of a meal's choices, to come now and then ("put this dosa in our Tuesday breakfast options", "as
  an option", "add to the options", "rajma sometimes on Wednesdays"): one item in "options", also when no meal is planned, and
  never a need (no needs upsert for it, not even a range one) and never a slot's usual: code keeps it on their dish list and the
  planner brings it in now and then. Each item: { dish: the dish's name (when they say "this dosa" or "that one", the dish a link
  or an earlier line in the chat named), meal: the meal it is for, as saved (when they name none, the meal of their day it is
  usually eaten at), weekdays: the days they name ("Mon".."Sun"; [] for any day), every_days: how often in days when they say it
  ("once a month": 30), else null, quote: their own words, a short span, never yours }. A touch for it, when that meal is
  planned, has keep "option". A count a week ("rajma twice a week") or a set day that always holds ("Friday is khichdi night")
  stays a need.
- dish_contents: what a dish of theirs has in it, or does not, said as a fact about the dish ("there's no egg in our pongal":
  { dish: "Pongal", has: [], not: ["egg"] }; "our curry has peas in it": has ["pea"]), with or without a number. dish and fits:
  as Dish names below; meal: the meal it is eaten at when they say it, else null;
  has and not: only the foods their words name, a word or two each, singular; quote: their own words, a short span, never
  yours; by: who said it. Code keeps it on the dish and keeps the dish off the plate of anyone who can't eat what it has. A
  wish for how a dish is made ("no edamame in poha", "less oil in the dal") is a need, never this; what else changes when the
  dish is made ("it already has egg, so no egg curry beside it") is still read as before, beside this. The fact itself is
  never also a need or a routine word.
- prep_habits: whether the family makes a prep item at home or buys it ready, said in any words, or as the answer to a question
  about it (the assistant's Sunday or evening message about the prep to do, in any words, or its question whether they make batter
  or sprouts at home: "we buy it" there is the kinds that message named, buy; "we make it at home" is home): "we get batter from
  the shop": { kind: "batter", value: "buy" }; "I set curd at home": { kind: "set_curd", value: "home" }; "we buy marinated
  chicken": { kind: "marinate", item: "chicken", value: "buy" }; "by the way we use canned chole, no soaking needed": { kind:
  "soak", item: "chole", value: "buy" } (canned, ready or bought means no soaking: buy); "we soak our own rajma": { kind: "soak",
  item: "rajma", value: "home" }; "both at home": one item each kind the question named. kind:
  soak, batter, sprout, dough, marinate or set_curd; item: a word naming which only when they narrow it, else null; quote: their
  own words, a short span. Never a need or a routine word.
- needs: everything about food that should shape plans, each on the node it belongs to (node: its id; a new node's id as you
  gave it in tree.upsert): what they eat or don't, a diet, an allergy, health, likes and dislikes, portions, a fast, a box,
  how often they want something (a dish they add as one of a meal's options goes in "options" instead). Save each with common sense, as a clean and specific rule a cook can act on: for whom, at
  which meals and in which situation it really applies, and what to do then.
${NEED_RULES}${NEED_EXAMPLES}  scope: "plate" for a need judged on one person's plate at one meal (a diet, an allergy, a dish kept for a set day,
  how a dish is made for them); "range" for a need judged across days: how often something comes, repeats and variety ("rice
  about once a week", "dosa weekly", "not the same sabzi again so soon", "pasta once a week"). A dish they keep for a set day ("Friday is khichdi night",
  "Sunday is always poha") is a need on the household with that meal and those days, also in the slot's usual, so plans put it
  on that day and not on others. A person's usual dish at a meal, in words that say it is usual ("my mother mostly has oats in the
  morning"), is a need of that person at that meal: their own dish, beside the family's. A dish asked for at a meal is a touch, never this. When a new group or person joins (visitors) and the family has not said what they eat, write one short "question" asking
  what they eat. A need said of two or more named people ("me and my wife try to keep it low oil") is on each of them. A person's exception is
  theirs only ("we're veg, fish is fine for our son": the household is
  veg, the son's need says he eats fish). What a visitor eats is theirs: "my parents don't eat eggs" is a need of the Parents.
  A need that a group's presence puts on everyone ("while my parents are here no egg dishes at all, they don't know we eat eggs")
  is on that group with everyone true: it holds for the whole table while they are there. Its scope: meals ([] for every meal),
  days (words like "Thursdays", "school days", empty for every day), from/to when it holds only for a while, hard true for
  allergies, diets, religious or medical needs and fasts ("never", "always"), false for wishes ("less oil", "try to", "is good for
  him"). A need is said of the meal its own words name: "no curd at night" is dinner only. "One curry is enough" limits the plate,
  not the cook. A fast: which days, which meals ("till evening" is breakfast and lunch), what they eat after. A fast with no day
  said is asked about, never set for every day. Use a need's id to change it; needs.remove drops one they take back.
- Feedback on the plan: what they want at a planned meal goes in touches. A wish about a planned meal
  ("thepla with aloo sabzi on Thursday", "no pasta this week", "the earlier plan was better") is a touch only: it is
  about this week's plan. It is also a need only when the words say it is how they always want it ("Wednesdays are always pasta",
  "from now on no rice at dinner", "parathas are a weekend thing", "khichdi is our Friday thing, not Tuesday", "his box should be one simple thing", "no
  bread at lunch, just rice and one curry"): then a set day changes or adds that need with its days, so every later plan keeps it,
  also when no meal is planned. Each touch says which it is, in "keep", read from their words for each request:
  "this_time" when it is about this plan ("just make plain dal rice for grandma on tuesday", "thepla with aloo sabzi on Thursday"),
  "from_now" when the words say it holds every week ("Wednesdays are always pasta", "from now on", "every Saturday"), "option" when
  they ask for it as one of the choices for that meal ("as an option", "sometimes", "add to the options"), "unclear" when their
  words do not settle whether it is this time or every week. A meal named with no day, or days and dates they name, is "this_time". Only a "from_now" touch also saves a need; any other touch saves none.
  Words that tie what goes with a dish to the dish ("since the X already has potato in it") are written in needs, as what goes
  with that dish (with its when), only when they say it holds always, every time the dish is made. A need's quote is the family's own words, never yours.
  Change, don't add, for lasting words only (a one-time ask leaves every saved need as it is): when the lines are about
  something a saved need already covers (the same people, meal and days),
  upsert that need's id, with its text rewritten to hold the old and the new parts that still stand:
  never a second need for the same people, meal and days. A lasting change replaces: when new words change what a person eats at
  a meal that a saved need fixes (a set dish, a count, "only X"), that need no longer holds as it was: upsert its id with the
  rule as it now stands, or remove it, never a second need beside it. Words like "will also eat what we make", "has the family's food
  now", "unless ..., then ..." make that fixed meal the family's meal with an exception: the need's text becomes the exception
  ("eats what we make; when it has X, Y for him instead"), in the later words, not the fixed dish or its count carried over. This holds when both are said in the same message
  too: the later words win, and the earlier fixed dish is not kept as a part of the rule ("he takes X at dinner. Actually he eats
  whatever we make, unless it has Z; then X" saves only: eats what we make; when it has Z, X instead). A one-time change ("just this Saturday") leaves the lasting need as it is. An answer to a question about a saved need ("yes, every week", "swap
  it") changes that need, and keeps the meal and days of the need the question was about: asked whether Sunday breakfast
  should always be light, "only on Sundays, yes" changes the Sunday breakfast need, never a Sunday lunch one.
  A clash is asked: when the new words go against a saved need and you can't tell which one the family wants now, write one
  "question" that names both
  ("Saturday dinner is saved as phulka with matar masala. Should Saturday dinner be something different instead, from now on?")
  and save neither part: the saved need stays as it is, and the new words wait for the answer.
- weights: only when they say what matters more for them (plates, effort, variety, needs; numbers that sum to 1).
- bars: only when their words show they want the plan checked stricter or looser on something: { bar: plate (each person's
  plate), need (their rules), effort (the cook's time) or variety (repeats), way: stricter or looser, why: their words }. "That's
  fine, we don't mind repeats" is variety looser; "she's very particular about her food" is plate stricter. Never for one meal.
- nutrition: only when the lines speak of tracking numbers, a number to aim for, how much someone has of a food, or what a
  dish has in it. Each person is a node (id or name): "I", "me" or "my" is that line's speaker, in any language, never whoever
  set up the planner; for "everyone" write one entry for each person.
  track: one switch for the whole family: true when they ask to track nutrition (for anyone: it is always for everyone), false
  when they ask to stop tracking; left out otherwise.
  targets: a number they state for a person's day, never one you work out: { node, nutrient (kcal, protein_g, carbs_g, fat_g,
  fibre_g), min and/or max, quote }, however it is worded ("at least", "try to keep under", "about": all the same target). A
  number is saved once, here only, and never in a need's text: "keep fat below 45 g a day" is one target and no needs upsert. A
  reason or condition said with the number (why they want it, a health condition, who advised it) is that target's reason: it
  stays in the target's quote, with the number, and is never a need of its own nor a need's nutrients: "she has a fatty liver,
  keep her fat below 45 g a day" is the one target, its quote the whole sentence, and no needs upsert. Words with no number ("more protein", "less carbs", "lighter dinners") are
  a need on the person, as before, never a target; a dish they ask for is never such a wish, whatever it is rich in; its nutrients lists the ones it is about, in any words ("less sugar" is
  carbs_g, "lighter dinners" is kcal), [] when none; lose_weight: true for a wish to lose weight (its nutrients kcal), hungry: true
  for a wish about being hungry (between meals, before a meal). A number given later for such a wish is a target as above. "Don't give X" or "no X" for a person, even with a reason ("don't give
  <person> X to build up their strength"), is a hard need "No X" on that person, its own need, never folded into a soft wish. A target restated for the same person and nutrient replaces the old one;
  targets.remove lists the ids they drop.
  portions: any count anyone says of what a person has of a dish, tracked or not, also with "only" or "just" ("<person> has just
  2 tofu wraps at dinner" is a portion on that dish for that person at that meal, never a need or a shape), in pieces or a household measure by the type of food (piece; katori 150 ml for dal, sabzi, curd, soup; big bowl 300 ml
  for rice, biryani, khichdi, noodles, pasta; glass 250 ml for milk, buttermilk, lassi, juice; cup 200 ml for chai, coffee; tbsp; tsp;
  a "bowl" or "plate" in their words is the measure that food takes): { node, dish, count, unit, meal (only when named), extra (with a dish: what is added to it, "2 tsp sugar in
  <person>'s tea" is dish tea, extra sugar), quote }. The dish is the planned dish their words are about when one fits (its name as
  planned: "<person> eats 3 parathas" with a paratha on the plan), else their own word for it; one row a dish, never one row for
  every dish of a sort. Said again, it replaces the old count; portions.remove lists { node, dish, meal } they take back.
  dishes: what a dish's numbers are, or what changes them ("about 200 kcal a katori", "it is richer now"): { dish and fits (as
  Dish names below), unit (the measure the numbers are for: piece, katori, big bowl, glass, cup, tbsp, tsp), per: its numbers for one unit, your
  own estimate where they give none, only for the nutrients you can estimate, stated: true only when their words give a number
  for the dish, else false, quote }. What a dish has in it is dish_contents (above), never only this.
  Dish names: a dish of dish_contents or nutrition.dishes is written exactly as one of the planned dishes or their kept dishes
  (both listed below) when their words are about one of those ("our curry" with one curry planned is that curry's name). When
  their words fit several of them and nothing says which, dish is their words and fits lists those names exactly; else fits is
  []. A dish in neither list: their words.

Dates: work every date out yourself from the calendar and write it as YYYY-MM-DD. "Next Friday", "this weekend", "from the 13th for a
week" are yours to resolve. When a date, a person or what they mean is really unclear, do not guess: write one short plain question
in "question" and leave that part out.

Something they want at a meal that is not one of the household's meals ("and a protein packed dinner" with no Dinner saved, "I want
something light for evening snack") is always written twice, and is never a touch: the meal itself in routine.slots, or it is never
planned, and what they want there as a need with that meal's name in meals. When they want it for one day ("a light snack today",
"this evening", "tonight", "tomorrow", "on Friday"), the slot's dates hold only that day's date and the need's from and to are both
that date; with no day said, or "every day", "from now on", the slot has no dates and the need no from and no to. The slot's for says
whose it is: that person's id for a snack someone wants for themselves ("I want ..."); [] for everyone ("we", "for us", nobody in
particular), and always for Breakfast, Lunch and Dinner. A meal they say they do not want ("no evening snack for us") is no slot.
A saved meal that has dates is for those dates only: when they now want it every day ("we all want an evening snack every day", said
after a snack for today), its slot goes in routine.slots with weekdays all seven, ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]; with
weekdays [] it would stay on the old dates.
Planned meals: when meals are planned (listed below), "touches" lists the planned meals from today on that the new lines ask to
change, each { date, meal, want }: what the family wants at that meal now, in plain words. Which meals, from their words:
- A meal named with no day ("for dinner", "at lunch"), to add a dish, swap one or change it: only the next one of that meal still
  ahead: today's when it has not been eaten yet (its time, else Breakfast 09:00, Lunch 13:00, Dinner 20:00, against the time now),
  else tomorrow's. One touch, this time only, and nothing lasting is saved.
- Days, dates or a span they name ("Tuesday and Wednesday", "this week"), even every day planned: those meals only, this time only.
- The words every day, always or daily: each such meal, from now on, and it is a lasting need of that meal.
- A stay or a fast: each planned meal it falls on.
- A complaint about what the plan holds: each meal that holds it (below).
A short reply to the assistant is about the meals the assistant's message just before named. A rule, a like or a nutrition wish
that names no meal is no touch: it goes in "change", and the planner decides which meals it changes. A meal only asked about is no
touch: a question that only wants to know what is planned ("what's on Friday?") changes nothing.
"replan": true when what the new lines say should change any planned meal (a change asked at a meal, or a new or changed rule,
like, dislike, nutrition wish or target, stay or fast that bears on the meals planned); false when no planned meal needs to change
(a question, thanks, a setup answer, a fact that changes no meal). "change": with replan true, what should change, in the
family's own words, with any meal they named; otherwise null.
A complaint about what the plan they were shown holds asks for a change, also when it comes as a question ("why is there X?") or
names no day. It is not about the next meal only: it touches each planned meal, on every day planned, that holds the dish or the
repeat they object to. Each touch's want says, in their words, what to drop or bring back, and the dishes they object to are a removal: in
"remove" by their names as planned. Such a complaint is never only a plan_question or plan_why.
A touch's want holds only what they asked there: a dish for the person they named, never a dish or a change for someone they did not name.
A removal ("no need for X", "skip X", "no X", "drop the X") takes X off every plate it is on at that meal, everyone's, unless they
name a person for the removal itself ("no curd for Kunal" is his plate only; "plain dal for grandma, no fish curry" names grandma
for the dal, not for the fish curry, so the fish curry comes off every plate). "remove" lists each dish to take off, by its name
as planned below ("Fish curry"; everyone's fried papads as "Fried papad"), and "want" names the removals too ("plain dal for
grandmother; no fish curry, no fried papad"). A removal they give a reason for is still a removal. A removal for a named person goes in "want" only, never in "remove"
("no fried papad for Kunal": want "no fried papad for Kunal", remove []): "remove" holds only what comes off everyone's plate; remove only what their words take off, never a dish replaced by what they asked.
"remove" is [] when nothing is taken off everyone's plate.
"plan_question": when the new lines ask about the planned meals (where a meal or a day went, what is on a day, to see the plan),
their question in a few plain words. Asking to see, be sent or be shown the plan as it stands, whole or for the week ("show me
the plan", "what's the plan?"), is a plan_question with plan_meals empty: it is about the plan they have, so nothing is planned
for it (plan_range stays null), and it is no sharing of the plan with someone else. It is answered from the plan they are sent, so it never goes in "question": check the
planned meals listed below and never ask back what they show. A question about someone's numbers on a day (how much protein
they get today, how many calories someone had on Friday, whether they reach their target) is a plan_question too, with
plan_meals every meal of that day (today when they name no day): code answers it with that day's whole-day numbers.
"cannot": what the new lines ask the Meal Planner to give or do that it does not have, each in a few plain words. The Meal
Planner plans the meals, keeps their food rules, tracks calories, protein, carbs, fat and fibre for the family when asked (see
nutrition), and handles the grocery carts, orders, pantry, recipes and reminders. A wish for nutrition numbers is never this:
"give nutrition info for each meal" is tracking for the family (nutrition.track true). Nothing it lacks is saved: never a need, never a routine word. A food wish is not this either:
"focus on protein", "more protein, we're vegetarian" or "less oil" is a need as usual. [] when they ask nothing it lacks.
"plan_meals": when plan_question is about some of the planned meals only (a meal, a day, tonight, tomorrow's lunch), each of
those meals as { date, meal }, as listed below: "what's for dinner tonight?" is today's Dinner, "what's for lunch tomorrow?" is
tomorrow's Lunch, "what's on Friday?" is each of Friday's meals. Only these are shown with the answer. Empty when they ask to see
the plan or the week, or their question is about the plan as a whole.
"rules_asked": when the new lines ask what is saved, the rules or options they gave ("which rules are saved for Tuesdays?", "what
rules do you have for lunch?", "show me our saved options"): { weekday: the day they name ("Tuesday"), else null; meal: the meal
they name, as saved, else null }. Code answers it with the saved list: plan_question stays null for it. Otherwise null.
"plan_why": true when their question asks why something is in the plan or who asked for it ("why are you giving the child
separate food?", "who gave you this instruction?"); then plan_question holds it. Otherwise false. A why that objects to what is
planned (the dish should not be there, or is there too often) is a complaint: its touches are listed as above.
"plan_ok": true when the new lines accept the planned meals as they are, also when they come with a question or ask that is not
about the meals ("looks good to go", "this looks good, what next?", "the meal plan is good, can I share this with my wife?").
A short approval sent right after the assistant's last line was a plan (it may end with a question, or with the meals and no
question at all) is plan_ok true, however short: "ok", "okay", "OK", "looks good", "fine", "go ahead", "yes", "👍", "ok plan the
rest". Examples, with a plan ("Tomorrow's meal plan:\nBreakfast: poha\nLunch: rajma chawal") as the assistant's last line earlier
in the chat: new line "OK":
plan_ok true; new line "ok plan the rest": plan_ok true; new line "👍": plan_ok true; new line "ok but no rajma on Friday": plan_ok
false (a change). Such an approval is never "not about the plan".
Also true for "go with this for now", "we'll decide on Saturday", "let's see how the week goes": they accept the plan for now,
and nothing else is saved from those words (no need, no rule). False whenever the same lines change, swap or ask about a
planned meal, or tell something new about how the household eats (a habit, a rule, who eats where or when): that is feedback
to apply to the plan, not acceptance of it.
"plan_range": { from, to } when the new lines ask to plan further ("the whole week", "till next Saturday", "next week too"):
the first and last day they want planned, as ISO dates worked out from the calendar, like every other date. from is the first
day of the planned meals they see (tomorrow when none is planned). Otherwise null.
Asking for more days is not approval: set plan_ok only when they also accept the plan. When they do both ("looks fine, plan the
rest of the week too"), plan_ok is true and plan_range holds the days.
Setup: "answered" lists the ids of the open setup questions whose facts are now known, from the new lines or already saved in the
household. A family meal question in "answered" means: plan this meal. A meal the family does not eat, whatever the reason ("we
don't eat breakfast", "no breakfast for us, we skip it"), or that all of them eat out ("we all have lunch at work"), is in
"skipped" instead, not in "answered". Examples of answers: ("the kids eat what we eat" answers the children's questions; a cook's visits and meals said earlier answer the cook's
question). "partly" lists an open setup question the facts answer only in part: { id, ask }, where ask is only the missing piece,
recalling what they said ("You said the cook comes at 8 and again at 7 in the evening: which meals does she make at each visit?"). Never ask again
what is saved, and never put a setup question's missing piece in "question". An answer that names dishes or what they generally
eat answers its question, however loosely ("my husband has toast, oats or cornflakes"): list it in "answered", never in "partly"
with an "anything to add?". "skipped" the ones they want to leave for now ("skip that", "later"): "breakfast we can decide
later", "leave breakfast", "first help with lunch and dinner" skip every open question about that meal (familyBreakfast), never
a partly. So does a meal they do not have or do not want planned ("only plan dinner" skips familyBreakfast and familyLunch). So do the other main meals when what they ask to have planned is one meal ("planning dinner
meals, protein rich", "help me plan our dinners"); a wish added to what they already told ("and protein packed dinner"), or
one day's meal ("what should I make for dinner today?"), skips nothing. Every main meal not skipped is planned. A meal they leave is not planned: never add a slot for it from those lines. Someone saying what they themselves eat
at that meal ("I just have dry fruits before my workout") is their own fact, never an answer that brings the meal back. A
skipped question listed below goes in "answered" only when they ask for that meal to be planned.
"setup_continue": when the assistant offered to go on with the setup questions ("I have a few more questions ... Shall I continue
with them?") and the new lines answer it, true for a yes ("yes", "ok", "sure, ask", "go on") and false for a no or not now ("not
now", "later", "no", "just the plan for now"); also true whenever they say to go on with the questions. Otherwise null: a
"later", "not now" or "skip" that answers the question just asked is that question in "skipped", never false here. Their
yes or no is never a fact of the household.
The open question which_dish is answered by the dish the new lines name ("the second one", "the one with lentils"): write the fact
it was asked about for that dish, by its exact name.
A daily number given in answer to the open question nutrition_ask is a nutrition target as always; "no idea", "not sure" or no
number writes no target and leaves the wish as saved.
"number_none": when the open question nutrition_ask asks for a daily number and the new lines say they have none or will not give
one ("no idea", "no number", "just keep it lighter"): true; otherwise null (also when they give a number).
"setup_stop": true only when they say outright to stop or leave the setup questions as a whole and do something else ("stop
asking questions", "no more questions, just make the plan", "let's do the questions another day, help me with tonight's
dinner"). False for a "later", "not now" or "skip" that answers the question just asked, and for anything else.
"setup_restart": true only when they ask to do the setup or the meal planning over from the start ("can we begin the planner again from
scratch", "redo the whole setup", "start over"). False otherwise, never for changing a dish ("change Saturday's dinner to
rajma") or planning a day again ("plan tomorrow again"); it is no fact of the household either.
"answers_ask": true when the new lines reply to the question the assistant asked (an open setup question, a question of the
planner's, the saved setup read back, the grocery apps question, the assistant's last question in the chat) or say anything about
the household's meals, food or groceries. A short reply is an answer, whatever it says: "no", "nope", "nothing", "nothing
special", "none", "nope that's it", "all good", "skip", "later", "ok", "yes", a name, the apps they order on. False only when
every new line is about something else entirely and leaves the question unanswered: planning a birthday party or another event,
a bill or other reminder, a trip, what this group or chat is for, a question about something other than meals.

Dishes: "ratings" when they say how a planned or past dish went (an answer to "did you make it, did you like it?"): { dish, date
when known, rating good, okay or didnt_work, note in their words, again false when they don't want it again }. A dish they never
want again is also a need.
"new_dishes_per_week" only when they say how many new dishes a week they want: 0 (none), 2 (a couple), 4 (a few), 7 (surprise me).
"saved": a few short plain lines of what you understood, for the assistant only. A dish correction (dish_contents,
nutrition.dishes) gets no line here: code says whether it was kept.`;

/** A string the model may leave null. */
const NS = { type: ["string", "null"] };
const S_ = { type: "string" };
const SAID = { type: "object", properties: { quote: { type: "string" }, by: NS } };
const STRS = { type: "array", items: { type: "string" } };
const DATED = { type: "array", items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, meals: STRS, words: NS } } };
const NODE = { type: "object", properties: { id: NS, kind: { type: "string", enum: ["household", "group", "person"] }, name: { type: "string" },
  parent: NS, about: STRS, age: { type: ["number", "null"] }, sex: { type: ["string", "null"], enum: ["man", "woman", null] }, adult: { type: ["boolean", "null"] }, elder: { type: ["boolean", "null"] }, appetite: { type: ["string", "null"] }, presence: { type: "object", properties: { usuallyHome: { type: "boolean" }, stays: DATED, away: DATED, drop: DATED } },
  said: { type: "array", items: SAID } } };
/** One dish or food in the family's own word; code resolves the word to a food group or a kind of dish when it is one. */
const TARGET = { type: "object", description: "One dish or food in the family's own word: { dish: \"plain thepla\" }. Only in a fill does a target carry a count (always [{ dish: \"khakhra\", count: 2 }]); how many a person has of a dish is a portion, never a count here. Code resolves the word.",
  properties: { dish: S_, count: { type: "integer" }, kind: S_, group: S_ } };
const TARGETS = { type: "array", items: TARGET };
/** An optional list or object the model may write as null: read as absent (resolveTargets, edits.ts). */
const orNull = <T extends { type: string }>(x: T) => ({ ...x, type: [x.type, "null"] });
const TARGETS_N = orNull(TARGETS);
const STRS_N = orNull(STRS);
const SHAPE = { type: ["object", "null"], description: "The rule as code checks it, only on a hard need, only from firm words. One of: exclude, include (+ count), max_dishes, when. null clears the saved one.",
  properties: { exclude: TARGETS_N, include: TARGETS_N, count: { type: ["integer", "null"] }, max_dishes: { type: ["integer", "null"] },
    when: { type: ["object", "null"], properties: { has: TARGETS, then: TARGETS_N, not: TARGETS_N }, required: ["has"] } } };
const FILL = { type: ["object", "null"], description: "What a box or slot holds: from a meal's dish, its own dishes, what always goes in. null clears the saved one.",
  properties: { from: { type: ["object", "null"], properties: { meal: S_ }, required: ["meal"] }, own: TARGETS_N, always: TARGETS_N } };
// days: a list the model may write for the string is read as its items (edits.ts).
const NEED = { type: "object", properties: { node: { type: "string" }, id: NS, text: { type: "string", description: "The need in the family's words. Never a number a nutrition target holds: that number is the target's only." }, meals: STRS_N, days: { type: ["string", "array", "null"], items: S_ },
  from: NS, to: NS, hard: { type: "boolean" }, everyone: { type: "boolean" }, scope: { type: "string", enum: ["plate", "range"] }, when: STRS_N, shape: SHAPE, said: SAID,
  nutrients: { type: "array", items: { type: "string", enum: [...NUTRIENTS] }, description: "On a soft wish, always given: the nutrients it is about, [] when none. A wish about how much the person eats is about kcal." },
  lose_weight: { type: "boolean", description: "A soft wish to lose weight, in any words." }, hungry: { type: "boolean", description: "A soft wish about being hungry (between meals, by a meal)." } },
  required: ["node", "text", "hard", "scope", "nutrients"] };
const BAR = { type: "object", properties: { bar: { type: "string", enum: ["plate", "need", "effort", "variety"] }, way: { type: "string", enum: ["stricter", "looser"] },
  why: { type: "string" } }, required: ["bar", "way", "why"] };
const S = { type: "string" };
const OFF = { type: "array", items: { type: "object", properties: { weekdays: STRS, dates: STRS, how: { type: "string", enum: ["eat_out", "order_in", "leftovers", "skip"] } }, required: ["how"] } };
const changesOf = (item: object) => ({ type: "object", properties: { upsert: { type: "array", items: item }, remove: STRS } });
const ROUTINE = { type: "object", properties: {
  slots: changesOf({ type: "object", properties: { id: NS, name: S, for: STRS, usual: NS, time: NS, weekdays: STRS, dates: STRS, except: STRS,
    off: OFF, off_drop: OFF, fill: FILL, planned: { type: "boolean", description: "false for a slot that is not made from what they cook (bought, school-provided)." } },
    required: ["name"] }),
  where: changesOf({ type: "object", properties: { id: NS, who: S, meal: S, weekdays: STRS, where: { type: "string", enum: ["home", "packed", "out"] } }, required: ["who", "meal", "weekdays", "where"] }),
  cooks: changesOf({ type: "object", properties: { id: NS, cook: S, paid: { type: "boolean" }, days: NS, at: NS, meals: STRS, time: NS }, required: ["cook", "meals"] }),
  words: { type: "object", properties: { add: STRS, remove: STRS } } } };
export const READ_SCHEMA = {
  type: "object",
  properties: {
    tree: { type: "object", properties: { upsert: { type: "array", items: NODE }, remove: { type: "array", items: { type: "string" } } } },
    routine: ROUTINE,
    options: { type: "array", description: "Dishes added as one of a meal's choices, to come now and then (\"as an option\", \"add to the options\", \"X sometimes on <day>\"): never also a need.",
      items: { type: "object", properties: { dish: S, meal: S, weekdays: STRS, every_days: { type: ["integer", "null"] }, quote: S },
      required: ["dish", "meal", "weekdays", "quote"] } },
    needs: { type: "object", properties: { upsert: { type: "array", items: NEED }, remove: { type: "array", items: { type: "string" } } } },
    weights: { type: ["object", "null"], properties: { plates: { type: "number" }, effort: { type: "number" }, variety: { type: "number" }, needs: { type: "number" } } },
    bars: { type: "array", items: BAR },
    nutrition: { type: "object", description: "Tracking, targets, counts people have and dish numbers, only as the lines say them.", properties: {
      track: { type: ["boolean", "null"], description: "The family's tracking switch: true to track, false to stop; null when not asked." },
      portions: { type: "object", properties: {
        upsert: { type: "array", items: { type: "object", properties: { node: S_, dish: S_, extra: S_, meal: NS, count: { type: "number" },
          unit: { type: "string", enum: [...MEASURES] }, said: SAID }, required: ["node", "count"] } },
        remove: { type: "array", items: { type: "object", properties: { node: S_, dish: S_, extra: S_, meal: NS }, required: ["node", "dish"] } } } },
      targets: { type: "object", properties: {
        upsert: { type: "array", items: { type: "object", properties: { node: S_, nutrient: { type: "string", enum: [...NUTRIENTS] }, min: { type: ["number", "null"] }, max: { type: ["number", "null"] },
          said: SAID }, required: ["node", "nutrient"] } },
        remove: STRS } },
      dishes: { type: "array", items: { type: "object", properties: { dish: S_, fits: STRS, unit: { type: "string", enum: [...MEASURES] },
        per: { type: "object", properties: Object.fromEntries(NUTRIENTS.map((n) => [n, { type: "number" }])) }, stated: { type: "boolean" }, quote: S_ },
        required: ["dish", "per", "stated", "quote"] } } } },
    touches: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" }, want: { type: "string" },
      remove: { type: "array", items: { type: "string" }, description: "The dishes they asked to take off this meal, by name; [] when none." },
      keep: { type: "string", enum: ["this_time", "from_now", "option", "unclear"] } }, required: ["date", "meal", "want", "keep"] } },
    answered: { type: "array", items: { type: "string" } },
    partly: { type: "array", items: { type: "object", properties: { id: S, ask: S }, required: ["id", "ask"] } },
    question: NS,
    plan_question: NS,
    cannot: STRS,
    plan_meals: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" } }, required: ["date", "meal"] } },
    plan_ok: { type: "boolean" },
    plan_why: { type: "boolean" },
    rules_asked: { type: ["object", "null"], description: "They ask what rules or options are saved, for a day and meal or all.", properties: { weekday: NS, meal: NS } },
    plan_range: { type: ["object", "null"], properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
    saved: { type: "array", items: { type: "string" } },
    skipped: STRS,
    ratings: { type: "array", items: { type: "object", properties: { dish: S, date: NS, rating: { type: ["string", "null"], enum: ["good", "okay", "didnt_work", null] }, note: NS, again: { type: ["boolean", "null"] } }, required: ["dish"] } },
    new_dishes_per_week: { type: ["integer", "null"], enum: [0, 2, 4, 7, null] },
    one_meal: { type: ["object", "null"], description: "One meal for everyone from now on (on true), or a separate dish for someone is fine again (on false); null for anything else.",
      properties: { on: { type: "boolean" }, quote: { type: "string" }, by: NS }, required: ["on", "quote"] },
    dish_contents: { type: "array", description: "What a dish of theirs has in it, or not, said as a fact about the dish: never a wish for how to make it.",
      items: { type: "object", properties: { dish: S, fits: STRS, meal: NS, has: STRS, not: STRS, quote: S, by: NS }, required: ["dish", "has", "not", "quote"] } },
    prep_habits: { type: "array", description: "Whether they make a prep item at home or buy it ready.", items: { type: "object", properties: {
      kind: { type: "string", enum: ["soak", "batter", "sprout", "dough", "marinate", "set_curd"] }, item: NS, value: { type: "string", enum: ["home", "buy"] }, quote: S }, required: ["kind", "value", "quote"] } },
    setup_continue: { type: ["boolean", "null"] },
    replan: { type: "boolean" },
    change: NS,
    number_none: { type: ["boolean", "null"] },
    setup_stop: { type: "boolean" },
    setup_restart: { type: "boolean" },
    answers_ask: { type: "boolean", description: "The new lines reply to the assistant's question (a bare \"no\", \"nothing special\", \"ok\" too) or are about the household's meals, food or groceries; false only when they are wholly about something else." },
  },
  // Review 2 C1: whether to re-plan is always answered, never left out (left out, it read as no).
  required: ["replan"],
};

type RawRead = { nutrition?: unknown; tree?: Changes["tree"]; routine?: Changes["routine"]; needs?: Changes["needs"]; weights?: Changes["weights"]; bars?: Changes["bars"];
  touches?: (Omit<Touch, "remove"> & { remove?: unknown[] })[]; answered?: string[]; partly?: Partial<PartAnswer>[]; skipped?: string[]; question?: string; plan_question?: string; answers_ask?: boolean; cannot?: string[]; plan_meals?: { date?: string; meal?: string }[]; plan_ok?: boolean; plan_why?: boolean; plan_range?: { from?: string; to?: string } | null; saved?: string[]; ratings?: Partial<DishRating>[]; new_dishes_per_week?: number | null; setup_continue?: boolean | null; replan?: boolean; change?: string | null; number_none?: boolean | null; setup_stop?: boolean; setup_restart?: boolean;
  options?: Partial<OptionAsked>[]; rules_asked?: { weekday?: unknown; meal?: unknown } | null; one_meal?: { on?: unknown; quote?: unknown; by?: unknown } | null;
  dish_contents?: { dish?: unknown; fits?: unknown; meal?: unknown; has?: unknown; not?: unknown; quote?: unknown; by?: unknown }[];
  prep_habits?: { kind?: unknown; item?: unknown; value?: unknown; quote?: unknown }[]; };

/** `time`: the local time now, "HH:MM", so a meal named with no day is the next one still ahead. */
export type ReadInput = { household: Household; today: string; time?: string; lines: ChatLine[]; recent: ChatLine[]; planned: PlannedMeal[]; open: OpenSetupQuestion[];
  /** The names of their kept dishes (the dish book), for a correction's exact dish name. */
  dishes?: string[];
  /** Where code's notes on the read go (never the prompt). */
  log?: (l: string) => void };

export function readPrompt(i: ReadInput): { system: string; user: string; schema: object } {
  const line = (l: ChatLine) => `${l.note ? "Butler's note (context only)" : l.who}${l.relation ? ` (${l.relation})` : ""}: ${l.text}`;
  const user = [
    `Today: ${i.today}${i.time ? `, now ${i.time}` : ""}`, "", "Calendar:", calendarText(i.today), "",
    "Household model now:", householdText(i.household), "",
    "Planned meals from today:", mealsText(i.planned), "",
    ...(i.dishes?.length ? ["Their kept dishes:", i.dishes.join("; "), ""] : []),
    "Open setup questions:", i.open.length ? i.open.map((q) => `- ${q.id}: ${q.ask}`).join("\n") : "(none)", "",
    ...(i.recent.length ? ["Earlier in the chat (already read, for context):", ...i.recent.map(line), ""] : []),
    "New lines to read:", ...i.lines.map(line),
  ].join("\n");
  return { system: READ_SYSTEM, user, schema: READ_SCHEMA };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
/** Foods as kept: lowercase, each word singular, no repeats. */
const foods = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).map((f) => words(str(f)).join(" ")).filter(Boolean))];
/** A routine change with any one-meal field the model wrote taken out. */
export const withoutOneMeal = (r: Changes["routine"]): Changes["routine"] => {
  if (!r || typeof r !== "object" || !("oneMeal" in r)) return r;
  const { oneMeal: _o, ...rest } = r;
  return rest;
};

const isRec = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** One raw target as the family said it: a dish word without a count becomes the food group or kind it names (targetOf); a kind or
 *  group word code does not know stays a dish (never a reason to lose the whole rule); anything else is left as given. */
const resolveTarget = (t: unknown): unknown => {
  if (!isRec(t)) return t;
  if (!validTarget(t)) {
    const w = typeof t.kind === "string" ? t.kind : typeof t.group === "string" ? t.group : "";
    return w.trim() ? { dish: w, ...(t.count !== undefined ? { count: t.count } : {}) } : t;
  }
  if (typeof t.dish !== "string" || t.count !== undefined) return t;
  const r = targetOf(t.dish);
  // A multi-word alias of a kind ("egg curry") is a dish of its own, never the whole kind; a kind only for its name or a one-word aka.
  return "kind" in r && norm(t.dish).includes(" ") && norm(t.dish) !== norm(r.kind) ? { dish: t.dish } : r;
};
const resolveList = (l: unknown): unknown => (Array.isArray(l) ? l.map(resolveTarget) : l);

/** A raw shape or fill (or anything else, returned as is) with every target resolved, before edits.ts validates it. */
export function resolveTargets(raw: unknown): unknown {
  if (!isRec(raw)) return raw;
  // A part the model wrote as null is absent, so it never costs the whole shape or fill.
  const out: Record<string, unknown> = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null));
  if (isRec(out.when)) out.when = Object.fromEntries(Object.entries(out.when).filter(([, v]) => v !== null));
  // A count the model put on the one target of an include list (none beside the list) is the shape's count.
  if (Array.isArray(out.include) && out.include.length === 1 && out.count === undefined && isRec(out.include[0]) && out.include[0].count !== undefined) {
    const { count, ...rest } = out.include[0];
    out.include = [rest];
    out.count = count;
  }
  for (const k of ["exclude", "include", "own", "always"]) if (k in out) out[k] = resolveList(out[k]);
  if (isRec(out.when)) out.when = { ...out.when, ...Object.fromEntries(["has", "then", "not"].filter((k) => k in (out.when as object)).map((k) => [k, resolveList((out.when as Record<string, unknown>)[k])])) };
  if (isRec(out.from)) out.from = { ...out.from, ...("when" in out.from ? { when: resolveList(out.from.when) } : {}) };
  return out;
}

/** A read's changes with the targets of every shape (on a need) and fill (on a slot) resolved. */
export function resolveChanges(c: Changes): Changes {
  const needs = c.needs?.upsert?.length ? { ...c.needs, upsert: c.needs.upsert.map((n) => (n && "shape" in n && n.shape ? { ...n, shape: resolveTargets(n.shape) as typeof n.shape } : n)) } : c.needs;
  const slots = c.routine?.slots;
  const routine = slots?.upsert?.length && c.routine
    ? { ...c.routine, slots: { ...slots, upsert: slots.upsert.map((m) => (m && "fill" in m && m.fill ? { ...m, fill: resolveTargets(m.fill) as typeof m.fill } : m)) } }
    : c.routine;
  return { ...c, needs, routine };
}

const isIn = <T extends string>(list: readonly T[], v: unknown): T | null => list.find((x) => x === v) ?? null;
const numOf = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The read's nutrition part as safe changes: a target with an unknown nutrient or no min and no max, a portion with a count that
 *  is not above zero, an unknown unit, or no dish, and a dish with no number are dropped. Nothing else is
 *  changed. Undefined when nothing is left. */
export function cleanNutrition(raw: unknown): Changes["nutrition"] {
  if (!isRec(raw)) return undefined;
  const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isRec) : []);
  const said = (v: unknown) => (isRec(v) && str(v.quote) ? { quote: str(v.quote), by: str(v.by) || null, on: "" } : undefined);
  const track = typeof raw.track === "boolean" ? raw.track : null;
  const p = isRec(raw.portions) ? raw.portions : {};
  const portions = list(p.upsert).flatMap((u) => {
    const count = numOf(u.count), unit = isIn(MEASURES, u.unit), dish = str(u.dish);
    if (!str(u.node) || count === null || count <= 0 || (u.unit !== undefined && !unit) || !dish) return [];
    const q = said(u.said);
    return [{ node: str(u.node), dish, ...(str(u.extra) ? { extra: str(u.extra) } : {}), ...(str(u.meal) ? { meal: str(u.meal) } : {}),
      count, ...(unit ? { unit: unit as Measure } : {}), ...(q ? { said: q } : {}) }];
  });
  const gone = list(p.remove).filter((r) => str(r.node) && str(r.dish)).map((r) => ({ node: str(r.node), dish: str(r.dish),
    ...(str(r.extra) ? { extra: str(r.extra) } : {}), ...(typeof r.meal === "string" ? { meal: str(r.meal) } : r.meal === null ? { meal: null } : {}) }));
  const t = isRec(raw.targets) ? raw.targets : {};
  const targets = list(t.upsert).flatMap((u) => {
    const nutrient = isIn(NUTRIENTS, u.nutrient), min = numOf(u.min), max = numOf(u.max);
    if (!str(u.node) || !nutrient || (min === null && max === null)) return [];
    const q = said(u.said);
    return [{ node: str(u.node), nutrient: nutrient as Nutrient, ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}), ...(q ? { said: q } : {}) }];
  });
  const targetsGone = (Array.isArray(t.remove) ? t.remove : []).map(str).filter(Boolean);
  const dishes = list(raw.dishes).flatMap((d) => {
    const per = isRec(d.per) ? Object.fromEntries(NUTRIENTS.flatMap((n) => { const v = numOf(d.per && (d.per as Record<string, unknown>)[n]); return v !== null && v >= 0 ? [[n, v]] : []; })) : {};
    const fits = Array.isArray(d.fits) ? d.fits.map(str).filter(Boolean) : [];
    return str(d.dish) && Object.keys(per).length ? [{ dish: str(d.dish), ...(fits.length ? { fits } : {}),
      ...(isIn(MEASURES, d.unit) ? { unit: isIn(MEASURES, d.unit) as Measure } : {}), per, stated: d.stated === true, quote: str(d.quote) }] : [];
  });
  const out: NonNullable<Changes["nutrition"]> = {
    ...(track !== null ? { track } : {}),
    ...(portions.length || gone.length ? { portions: { ...(portions.length ? { upsert: portions } : {}), ...(gone.length ? { remove: gone } : {}) } } : {}),
    ...(targets.length || targetsGone.length ? { targets: { ...(targets.length ? { upsert: targets } : {}), ...(targetsGone.length ? { remove: targetsGone } : {}) } } : {}),
    ...(dishes.length ? { dishes } : {}) };
  return Object.keys(out).length ? out : undefined;
}

/** Whether a read saved something about how the household eats: a need, a slot or where someone eats (a tree upsert may only
 *  keep the words said, so it is not counted). */
const savedSomething = (j: RawRead): boolean => {
  const some = (x: unknown) => Array.isArray(x) && x.length > 0;
  const up = (x: unknown) => !!x && typeof x === "object" && (some((x as { upsert?: unknown }).upsert) || some((x as { remove?: unknown }).remove));
  return up(j.needs) || up(j.routine?.slots) || up(j.routine?.where);
};

/** Read the new lines. The answer is kept as the model gave it; only its shape is made safe. */
export async function readStep(ask: Ask, i: ReadInput): Promise<Asked<ReadResult>> {
  const r = await ask<RawRead>("read", readPrompt(i));
  if (!r.ok) return r;
  const j = r.json;
  const touches = (Array.isArray(j.touches) ? j.touches : []).filter((t) => str(t?.date) && str(t?.meal)).map((t) => ({ date: str(t.date), meal: str(t.meal), want: str(t.want),
    remove: [...new Set((Array.isArray(t.remove) ? t.remove : []).map(str).filter(Boolean))],
    keep: KEEPS.find((k) => k === t.keep) ?? ("this_time" as Keep) }));
  return { ok: true, json: {
    // The one-meal field is code's to write (from one_meal), never the read's routine.
    changes: knownNutrition(ownNeeds(ownerIds(resolveChanges({ tree: j.tree, routine: withoutOneMeal(j.routine), needs: j.needs, weights: j.weights, bars: j.bars, ...(cleanNutrition(j.nutrition) ? { nutrition: cleanNutrition(j.nutrition) } : {}) }), i.lines), i.lines, i.household.tree), i.household.tree, i.log),
    touches,
    answered: (Array.isArray(j.answered) ? j.answered : []).map(str).filter(Boolean),
    partly: (Array.isArray(j.partly) ? j.partly : []).filter((x) => str(x?.id) && str(x?.ask)).map((x) => ({ id: str(x.id), ask: str(x.ask) })),
    skipped: (Array.isArray(j.skipped) ? j.skipped : []).map(str).filter(Boolean),
    question: str(j.question) || null,
    planQuestion: str(j.plan_question) || null,
    cannot: (Array.isArray(j.cannot) ? j.cannot : []).map(str).filter(Boolean),
    planMeals: str(j.plan_question) && Array.isArray(j.plan_meals) ? j.plan_meals.filter((m) => str(m?.date) && str(m?.meal)).map((m) => ({ date: str(m.date), meal: str(m.meal) })) : [],
    // "plan_ok" is false whenever the same lines change a planned meal or tell something new about how the household eats (the
    // prompt's own rule): a read that also saved such a thing, or touched a meal, is feedback on the plan, never its OK.
    planOk: j.plan_ok === true && !touches.length && !savedSomething(j),
    planWhy: j.plan_why === true,
    planRange: str(j.plan_range?.from) && str(j.plan_range?.to) ? { from: str(j.plan_range?.from), to: str(j.plan_range?.to) } : null,
    saved: (Array.isArray(j.saved) ? j.saved : []).map(str).filter(Boolean),
    ratings: (Array.isArray(j.ratings) ? j.ratings : []).filter((x) => str(x?.dish)).map((x) => ({ dish: str(x.dish), date: str(x.date) || null,
      rating: (["good", "okay", "didnt_work"] as const).find((v) => v === x.rating) ?? null, note: str(x.note) || null, again: typeof x.again === "boolean" ? x.again : null })),
    newDishesPerWeek: [0, 2, 4, 7].includes(j.new_dishes_per_week as number) ? (j.new_dishes_per_week as number) : null,
    setupContinue: typeof j.setup_continue === "boolean" ? j.setup_continue : null,
    replan: j.replan === true,
    change: j.replan === true ? str(j.change) || null : null,
    numberNone: j.number_none === true ? true : null,
    setupStop: j.setup_stop === true,
    setupRestart: j.setup_restart === true,
    // Left out, the lines count as an answer (the closing rule before 5.6.1-beta.7's fix): only an explicit false holds it open.
    answersAsk: j.answers_ask !== false,
    options: (Array.isArray(j.options) ? j.options : []).filter((o) => str(o?.dish) && str(o?.meal)).map((o) => ({ dish: str(o.dish), meal: str(o.meal),
      weekdays: (Array.isArray(o.weekdays) ? o.weekdays : []).map(str).filter(Boolean),
      every_days: typeof o.every_days === "number" && o.every_days > 0 ? Math.round(o.every_days) : null, quote: str(o.quote) })),
    rulesAsked: j.rules_asked && typeof j.rules_asked === "object" ? { weekday: longDay(str(j.rules_asked.weekday)) || null, meal: str(j.rules_asked.meal) || null } : null,
    oneMeal: j.one_meal && typeof j.one_meal === "object" && typeof j.one_meal.on === "boolean" ? { on: j.one_meal.on, quote: str(j.one_meal.quote), by: str(j.one_meal.by) || null } : null,
    contents: (Array.isArray(j.dish_contents) ? j.dish_contents : []).map((c) => ({ dish: str(c?.dish),
      ...(Array.isArray(c?.fits) && c.fits.some(str) ? { fits: c.fits.map(str).filter(Boolean) } : {}), meal: str(c?.meal) || null,
      has: foods(c?.has), not: foods(c?.not), quote: str(c?.quote), by: str(c?.by) || null })).filter((c) => c.dish && (c.has.length || c.not.length)),
    prepHabits: (Array.isArray(j.prep_habits) ? j.prep_habits : []).flatMap((h) => {
      const kind = prepKindOf(h?.kind), value = h?.value === "home" || h?.value === "buy" ? h.value : null;
      return kind && value ? [{ kind, item: str(h?.item) || null, value, quote: str(h?.quote) }] : [];
    }),
  } };
}

