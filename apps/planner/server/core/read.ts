// Step 1, Read: the family's new lines, with the household model, today and a 21-day calendar, become changes to the model, the
// planned meals they touch, the setup questions they answer, and one question when the model is unsure. The model writes every
// date itself as an ISO date; code saves what it returns.
import type { Ask, Asked } from "./ask";
import { calendarText } from "./calendar";
import { householdText, mealsText } from "./context";
import type { Changes } from "./edits";
import type { ChatLine } from "./householdStore";
import type { Household, PlannedMeal } from "./types";

/** A planned meal a message touches, and what the family wants there. */
export type Touch = { date: string; meal: string; want: string };
/** How a dish went, as the family said it (an answer to "did you make it, did you like it?"). */
export type DishRating = { dish: string; date: string | null; rating: "good" | "okay" | "didnt_work" | null; note: string | null; again: boolean | null };
/** An open setup question answered only in part: the missing piece, asked in a way that recalls what they said. */
export type PartAnswer = { id: string; ask: string };
export type ReadResult = { changes: Changes; touches: Touch[]; answered: string[]; partly: PartAnswer[]; skipped: string[]; question: string | null;
  planQuestion: string | null;
  /** The planned meals a question about the plan is about ("what's for dinner tonight": today's dinner); [] for the whole plan. */
  planMeals: { date: string; meal: string }[];
  planOk: boolean; planWhy: boolean; planRange: { from: string; to: string } | null; saved: string[]; ratings: DishRating[]; newDishesPerWeek: number | null;
  /** Their answer to going on with the setup questions: true to go on, false for not now, null when the lines do not say. */
  setupContinue: boolean | null };
export type OpenSetupQuestion = { id: string; ask: string };

/** How a need is saved with common sense: shared by the read and its check. */
export const NEED_RULES = `  - Only the meals it is about: "plain phulka or chapati, less oil" is about meals with roti, never breakfast without roti.
  - A preference about a dish holds only when that dish is in the meal, and its words say so: "extra ghee on her chapati" is
    "When there is roti or chapati, add ghee to hers", with when: ["roti", "chapati", "phulka"]; "no edamame in poha" is "When
    there is poha, no edamame in it", with when: ["poha"]. when lists the dish words that must be on the plate for the need to
    hold; leave it out for a need that holds at every meal of its scope. A condition stays a condition, never "always X".
  - Break a mixed need into its parts, each its own need: "low oil, high protein: plain phulka or chapati, sabzi with less oil"
    is three: "less oil in their sabzis"; "plain wheat phulka or chapati when roti is served" (when: ["roti", "chapati",
    "phulka", "paratha"]); "some protein at the main meals, from the family's usual foods (dal, paneer, curd, eggs)".
  - Their usual patterns are needs too, beside the slot's usual words: "breakfast is mostly eggs, sometimes poha" (Breakfast,
    range). A pattern said with "mostly", "usually" or "generally", or with exceptions ("roti sabzi mostly, rice maybe once a
    week"), is judged across the days (range): most meals follow it and the exceptions they named are part of it. Only what
    holds at every such meal is plate: "lunch is just roti and one sabzi, the cook has no time for more" (Lunch, plate).
  - Plain facts stay plain ("vegetarian, eggs are fine", "no nuts in the school box", "two phulkas and no rice at dinner",
    "khichdi on Friday dinner", "rajma chawal about twice a week"); never their whole sentence.
  - "Sometimes" stays sometimes: "he sometimes wants curd rice at night when he's tired" is "curd rice for him at a dinner now and
    then" (Dinner, range), never a need at every dinner.
  - A need is what holds from now on. An answer about one meal of the plan ("thursday curd rice for him is fine", "sunday the
    coconut chutney is ok", "keep wednesday breakfast simple") is about that meal only: never a need.
  - One need once: a need already saved with the same meaning is changed by its id, never saved again. A saved need the new
    lines do not change is never sent back.
  - Shopping facts are never needs: how often something is bought, what is running low, which app it is ordered on, and
    order history ("Milk comes about every day", "bread and eggs come every few days", "the rice bag lasts about a
    month"). The grocery app keeps those; they never shape a meal.
`;

export const READ_SYSTEM = `You keep an Indian family's household for their meal planner. You get the household as saved, the chat before
(for what "he", "that one" or "yes" refer to) and the NEW lines. Return, as JSON, only what the new lines add, change or remove. Code
saves exactly what you write; what you leave out stays as it is.

How to read:
- Only the family's lines are their words. The assistant's lines are questions, never facts of theirs.
- Every fact keeps said: { quote: their exact words, a short span; by: who said it }. Saying again what is saved changes nothing.
- Each line starts with the name of whoever said it. A quote's by is that line's speaker, also in a group where several people
  talk: "Tell Ekta she needs to take care of groceries this week" said by Viru is by Viru (about Ekta). "I", "me" and "my" in a
  line are that line's speaker, never whoever set up the planner. A line from "Family" has no known speaker: by null.
  A speaker's name may be followed by their relation to whoever set up the planner, in brackets ("Rohan (spouse): ..."): the
  saved node of that relation ("husband", "wife") is them, by its id; a quote's by is the name alone.
- A line with nothing about food or the household (a greeting, "Yo", "Viru hi", "ok", "thanks") is never a quote: nothing from
  it goes in said.
- Read the whole sentence, not single words: "we've always had poha on Sundays" is their way, not one day's.
- A later line wins over an earlier one. "ok", "thanks", "looks right" add nothing.
- Reminders, apps and their addresses, sign-ins and their codes, WhatsApp, class timetables ("dance class Monday at 5"), sharing
  the plan and "what can you do" are not about food: they change nothing (no changes, no touches, no question) and plan_ok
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
  A person node's id is their relation to whoever is speaking when that is said or clear ("my husband Rohan": id "husband"; "our
  daughter Meera": id "daughter"; "my mother": id "mother"); otherwise the id is their name as before. An id saved is never renamed. When someone first known by a relation ("my wife") is
  later named ("Kavya"), the node's name becomes that name; its id stays.
- about (each node): short facts that are not about food: age whenever it is said ("he's 6": "6 years old"), school, daycare,
  office. Anything about food or health (diabetic, an allergy, a diet, a fast) is a need, never an "about" line: one place per fact.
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
  ("Mon".."Sun"; [] for every day), or dates (YYYY-MM-DD) for a slot only on those dates (a festival or guest meal), and except
  (dates it does not happen). A family that plans only lunch and dinner has only those slots; "no breakfast on Sundays" is
  Breakfast on Mon to Sat; a Sunday brunch in place of breakfast and lunch is a Sunday brunch slot on Sun, with Breakfast and
  Lunch on Mon to Sat. off: the days a slot is eaten out, ordered in, leftovers or skipped, each { weekdays or dates, how }
  ("Saturday dinner we order in": Dinner with off [{ weekdays [Sat], how order_in }]; "Sunday lunch we eat out": Lunch with off
  [{ weekdays [Sun], how eat_out }]); a slot's off days are added to the saved ones, and off_drop takes one away. A meal eaten
  out or ordered in on a set day is always an off day of its slot, never a routine word; only now and then with no set day is
  a routine word. Meals they recall from the last
  few days are examples, kept in usual. A category they name as the meal's pattern ("lunch is roti and one sabzi", "some dal")
  stays their words here; it is never a dish. Feedback can add, remove or change a slot, also for one date only.
- routine.where: who (a node id) eats which slot where, on which weekdays ("Mon".."Sun"; [] for every day; "weekdays" is Mon to
  Fri): home, packed (a school box, a lunch box or tiffin from home) or out (school or daycare that feeds them, an office
  canteen, eating out). One item per person and slot and place: "me and my wife take lunch boxes to office" is two items; "grandpa
  eats at home" is one; a child's school tiffin Mon to Fri is packed on those weekdays. An adult who carries the home lunch to
  work eats the home lunch, packed. Someone at daycare or school through lunch who is not given a box is out at lunch. "She
  doesn't go to office on Saturday and Sunday" keeps her packed lunch on the other days: change only the days, and add home
  lunch on those days; remove an item only when it no longer happens at all.
- routine.cooks: each cook's visit, one item a visit: cook (their name when said, else "the cook"; never invent a name), paid (true for a paid cook, false
  for someone of the family), days (in words: "Mon to Sat"), at (time, "07:30"), meals (the slots that visit makes), time (how
  much time they have, their words: "about an hour"). A cook who comes twice a day has two visits (morning and evening), each
  with its own time and meals; never merge them. A visit already saved is changed by its id, never saved again; a paid
  cook they say they have, her meals not said yet ("we have a cook"), is a visit at once: paid, meals empty; the next change
  for it fills it by its id. Tiffins and boxes are packed plates of their meal (routine.where), never a slot or a visit's meal. A correction ("7:30 not 7") changes that visit by its id. Who of the family
  cooks on the cook's days off is a visit too ("on Sundays my wife makes breakfast and dinner").
- routine.words: { add, remove }: anything else about how they eat, in their words (ordering in now and then, with no set day).
- needs: everything about food that should shape plans, each on the node it belongs to (node: its id; a new node's id as you
  gave it in tree.upsert): what they eat or don't, a diet, an allergy, health, likes and dislikes, portions, a fast, a box,
  how often they want something. Save each with common sense, as a clean and specific rule a cook can act on: for whom, at
  which meals and in which situation it really applies, and what to do then.
${NEED_RULES}  scope: "plate" for a need judged on one person's plate at one meal (a diet, an allergy, a portion, a dish kept for a set day,
  how a dish is made for them); "range" for a need judged across days: how often something comes, repeats and variety ("rice
  about once a week", "dosa weekly", "not the same sabzi again so soon", "chole once a week"). A dish they keep for a set day ("Friday is khichdi night",
  "Sunday is always poha") is a need on the household with that meal and those days, also in the slot's usual, so plans put it
  on that day and not on others. A person's usual dish at a meal ("my mother mostly has oats in the morning") is a need of that
  person at that meal: their own dish, beside the family's. When a new group or person joins (visitors) and the family has not said what they eat, write one short "question" asking
  what they eat. A need said of two or more named people ("me and my wife try to keep it low oil") is on each of them. A person's exception is
  theirs only ("we're veg, eggs okay for our son": the household is
  veg, the son's need says he eats eggs). What a visitor eats is theirs: "my parents don't eat eggs" is a need of the Parents.
  A need that a group's presence puts on everyone ("while my parents are here no egg dishes at all, they don't know we eat eggs")
  is on that group with everyone true: it holds for the whole table while they are there. Its scope: meals ([] for every meal),
  days (words like "Thursdays", "school days", empty for every day), from/to when it holds only for a while, hard true for
  allergies, diets, religious or medical needs and fasts ("never", "always"), false for wishes ("less oil", "try to", "is good for
  him"). A need is said of the meal its own words name: "no rice at night" is dinner only. "One sabzi is enough" limits the plate,
  not the cook. A fast: which days, which meals ("till evening" is breakfast and lunch), what they eat after. A fast with no day
  said is asked about, never set for every day. Use a need's id to change it; needs.remove drops one they take back.
- Feedback on the plan: what they want at a planned meal goes in touches. A wish about a planned meal
  ("phulka with paneer butter masala on Friday", "no rolls this week", "the earlier plan was better") is a touch only: it is
  about this week's plan. It is also a need only when the words say it is how they always want it ("Fridays are always rolls",
  "from now on no rice at dinner", "parathas are a weekend thing", "khichdi is our Friday thing, not Tuesday", "his box should be one simple thing", "no
  dal at lunch, just roti and one sabzi"): then a set day changes or adds that need with its days, so every later plan keeps it,
  also when no meal is planned. When it is unclear which, it is a touch only.
  Change, don't add: when the lines are about something a saved need already covers (the same people, meal and days),
  upsert that need's id, with its text rewritten to hold the old and the new parts that still stand:
  never a second need for the same people, meal and days. An answer to a question about a saved need ("yes, every week", "swap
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

Dates: work every date out yourself from the calendar and write it as YYYY-MM-DD. "Next Friday", "this weekend", "from the 13th for a
week" are yours to resolve. When a date, a person or what they mean is really unclear, do not guess: write one short plain question
in "question" and leave that part out.

Planned meals: when meals are planned (listed below), "touches" lists every planned meal from today on that the new lines change,
each { date, meal, want }: what the family wants at that meal now, in plain words. A swap, a wish about one meal, a new rule, a new
stay or fast: list each planned meal it affects. A meal only asked about is no touch.
A wish about a meal named with no day ("can we make it curd rice for him for dinner", "make lunch lighter") is about the next
one of that meal still ahead: today's when it has not been eaten yet (its time, else Breakfast 09:00, Lunch 13:00, Dinner 20:00,
against the time now), else tomorrow's. That is one touch. List only the meals the new lines ask to change: the same meal on
other days only when they name those days or a span ("every dinner", "this week", "Tuesday and Wednesday"). A touch's want
holds only what they asked there: a dish for the person they named, never a dish or a change for someone they did not name.
"plan_question": when the new lines ask about the planned meals (where a meal or a day went, what is on a day, to see the plan),
their question in a few plain words. It is answered from the plan they are sent, so it never goes in "question": check the
planned meals listed below and never ask back what they show.
"plan_meals": when plan_question is about some of the planned meals only (a meal, a day, tonight, tomorrow's lunch), each of
those meals as { date, meal }, as listed below: "what's for dinner tonight?" is today's Dinner, "what's for lunch tomorrow?" is
tomorrow's Lunch, "what's on Friday?" is each of Friday's meals. Only these are shown with the answer. Empty when they ask to see
the plan or the week, or their question is about the plan as a whole.
"plan_why": true when their question asks why something is in the plan or who asked for it ("why are you giving the child
separate food?", "who gave you this instruction?"); then plan_question holds it. Otherwise false.
"plan_ok": true when the new lines accept the planned meals as they are, also when they come with a question or ask that is not
about the meals ("looks good to go", "this looks good, what next?", "the meal plan is good, can I share this with my wife?").
Also true for "go with this for now", "we'll decide on Saturday", "let's see how the week goes": they accept the plan for now,
and nothing else is saved from those words (no need, no rule). False whenever the same lines change, swap or ask about a
planned meal.
"plan_range": { from, to } when the new lines ask to plan further ("the whole week", "till next Saturday", "next week too"):
the first and last day they want planned, as ISO dates worked out from the calendar, like every other date. from is the first
day of the planned meals they see (tomorrow when none is planned). Otherwise null.
Asking for more days is not approval: set plan_ok only when they also accept the plan. When they do both ("looks fine, plan the
rest of the week too"), plan_ok is true and plan_range holds the days.
Setup: "answered" lists the ids of the open setup questions whose facts are now known, from the new lines or already saved in the
household ("the kids eat what we eat" answers the children's questions; a cook's visits and meals said earlier answer the cook's
question). "partly" lists an open setup question the facts answer only in part: { id, ask }, where ask is only the missing piece,
recalling what they said ("You said the cook comes at 6 and around 5: which meals does she make at each visit?"). Never ask again
what is saved, and never put a setup question's missing piece in "question". An answer that names dishes or what they generally
eat answers its question, however loosely ("my husband has sandwich, upma or dosa"): list it in "answered", never in "partly"
with an "anything to add?". "skipped" the ones they want to leave for now ("skip that", "later"): "breakfast we can decide
later", "leave breakfast", "first help with lunch and dinner" skip every open question about that meal (familyBreakfast), never
a partly. A meal they leave is not planned: never add a slot for it from those lines. Someone saying what they themselves eat
at that meal ("I just have dry fruits before my workout") is their own fact, never an answer that brings the meal back. A
skipped question listed below goes in "answered" only when they ask for that meal to be planned.
"setup_continue": when the assistant offered to go on with the setup questions ("I have a few more questions ... Shall I continue
with them?") and the new lines answer it, true for a yes ("yes", "ok", "sure, ask", "go on") and false for a no or not now ("not
now", "later", "no", "just the plan for now"); also true whenever they say to go on with the questions. Otherwise null. Their
yes or no is never a fact of the household.

Dishes: "ratings" when they say how a planned or past dish went (an answer to "did you make it, did you like it?"): { dish, date
when known, rating good, okay or didnt_work, note in their words, again false when they don't want it again }. A dish they never
want again is also a need.
"new_dishes_per_week" only when they say how many new dishes a week they want: 0 (none), 2 (a couple), 4 (a few), 7 (surprise me).
"saved": a few short plain lines of what you understood, for the assistant only.`;

/** A string the model may leave null. */
const NS = { type: ["string", "null"] };
const SAID = { type: "object", properties: { quote: { type: "string" }, by: NS } };
const STRS = { type: "array", items: { type: "string" } };
const DATED = { type: "array", items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, meals: STRS, words: NS } } };
const NODE = { type: "object", properties: { id: NS, kind: { type: "string", enum: ["household", "group", "person"] }, name: { type: "string" },
  parent: NS, about: STRS, presence: { type: "object", properties: { usuallyHome: { type: "boolean" }, stays: DATED, away: DATED, drop: DATED } },
  said: { type: "array", items: SAID } } };
const NEED = { type: "object", properties: { node: { type: "string" }, id: NS, text: { type: "string" }, meals: STRS, days: NS,
  from: NS, to: NS, hard: { type: "boolean" }, everyone: { type: "boolean" }, scope: { type: "string", enum: ["plate", "range"] }, when: STRS, said: SAID },
  required: ["node", "text", "hard", "scope"] };
const BAR = { type: "object", properties: { bar: { type: "string", enum: ["plate", "need", "effort", "variety"] }, way: { type: "string", enum: ["stricter", "looser"] },
  why: { type: "string" } }, required: ["bar", "way", "why"] };
const S = { type: "string" };
const OFF = { type: "array", items: { type: "object", properties: { weekdays: STRS, dates: STRS, how: { type: "string", enum: ["eat_out", "order_in", "leftovers", "skip"] } }, required: ["how"] } };
const changesOf = (item: object) => ({ type: "object", properties: { upsert: { type: "array", items: item }, remove: STRS } });
const ROUTINE = { type: "object", properties: {
  slots: changesOf({ type: "object", properties: { id: NS, name: S, usual: NS, time: NS, weekdays: STRS, dates: STRS, except: STRS,
    off: OFF, off_drop: OFF },
    required: ["name"] }),
  where: changesOf({ type: "object", properties: { id: NS, who: S, meal: S, weekdays: STRS, where: { type: "string", enum: ["home", "packed", "out"] } }, required: ["who", "meal", "weekdays", "where"] }),
  cooks: changesOf({ type: "object", properties: { id: NS, cook: S, paid: { type: "boolean" }, days: NS, at: NS, meals: STRS, time: NS }, required: ["cook", "meals"] }),
  words: { type: "object", properties: { add: STRS, remove: STRS } } } };
export const READ_SCHEMA = {
  type: "object",
  properties: {
    tree: { type: "object", properties: { upsert: { type: "array", items: NODE }, remove: { type: "array", items: { type: "string" } } } },
    routine: ROUTINE,
    needs: { type: "object", properties: { upsert: { type: "array", items: NEED }, remove: { type: "array", items: { type: "string" } } } },
    weights: { type: ["object", "null"], properties: { plates: { type: "number" }, effort: { type: "number" }, variety: { type: "number" }, needs: { type: "number" } } },
    bars: { type: "array", items: BAR },
    touches: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" }, want: { type: "string" } }, required: ["date", "meal", "want"] } },
    answered: { type: "array", items: { type: "string" } },
    partly: { type: "array", items: { type: "object", properties: { id: S, ask: S }, required: ["id", "ask"] } },
    question: NS,
    plan_question: NS,
    plan_meals: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" } }, required: ["date", "meal"] } },
    plan_ok: { type: "boolean" },
    plan_why: { type: "boolean" },
    plan_range: { type: ["object", "null"], properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
    saved: { type: "array", items: { type: "string" } },
    skipped: STRS,
    ratings: { type: "array", items: { type: "object", properties: { dish: S, date: NS, rating: { type: ["string", "null"], enum: ["good", "okay", "didnt_work", null] }, note: NS, again: { type: ["boolean", "null"] } }, required: ["dish"] } },
    new_dishes_per_week: { type: ["integer", "null"], enum: [0, 2, 4, 7, null] },
    setup_continue: { type: ["boolean", "null"] },
  },
  required: ["touches", "answered", "saved", "plan_ok"],
};

type RawRead = { tree?: Changes["tree"]; routine?: Changes["routine"]; needs?: Changes["needs"]; weights?: Changes["weights"]; bars?: Changes["bars"];
  touches?: Touch[]; answered?: string[]; partly?: Partial<PartAnswer>[]; skipped?: string[]; question?: string; plan_question?: string; plan_meals?: { date?: string; meal?: string }[]; plan_ok?: boolean; plan_why?: boolean; plan_range?: { from?: string; to?: string } | null; saved?: string[]; ratings?: Partial<DishRating>[]; new_dishes_per_week?: number | null; setup_continue?: boolean | null };

/** `time`: the local time now, "HH:MM", so a meal named with no day is the next one still ahead. */
export type ReadInput = { household: Household; today: string; time?: string; lines: ChatLine[]; recent: ChatLine[]; planned: PlannedMeal[]; open: OpenSetupQuestion[] };

export function readPrompt(i: ReadInput): { system: string; user: string; schema: object } {
  const line = (l: ChatLine) => `${l.who}${l.relation ? ` (${l.relation})` : ""}: ${l.text}`;
  const user = [
    `Today: ${i.today}${i.time ? `, now ${i.time}` : ""}`, "", "Calendar:", calendarText(i.today), "",
    "Household model now:", householdText(i.household), "",
    "Planned meals from today:", mealsText(i.planned), "",
    "Open setup questions:", i.open.length ? i.open.map((q) => `- ${q.id}: ${q.ask}`).join("\n") : "(none)", "",
    ...(i.recent.length ? ["Earlier in the chat (already read, for context):", ...i.recent.map(line), ""] : []),
    "New lines to read:", ...i.lines.map(line),
  ].join("\n");
  return { system: READ_SYSTEM, user, schema: READ_SCHEMA };
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Read the new lines. The answer is kept as the model gave it; only its shape is made safe. */
export async function readStep(ask: Ask, i: ReadInput): Promise<Asked<ReadResult>> {
  const r = await ask<RawRead>("read", readPrompt(i));
  if (!r.ok) return r;
  const j = r.json;
  const touches = (Array.isArray(j.touches) ? j.touches : []).filter((t) => str(t?.date) && str(t?.meal)).map((t) => ({ date: str(t.date), meal: str(t.meal), want: str(t.want) }));
  return { ok: true, json: {
    changes: { tree: j.tree, routine: j.routine, needs: j.needs, weights: j.weights, bars: j.bars },
    touches,
    answered: (Array.isArray(j.answered) ? j.answered : []).map(str).filter(Boolean),
    partly: (Array.isArray(j.partly) ? j.partly : []).filter((x) => str(x?.id) && str(x?.ask)).map((x) => ({ id: str(x.id), ask: str(x.ask) })),
    skipped: (Array.isArray(j.skipped) ? j.skipped : []).map(str).filter(Boolean),
    question: str(j.question) || null,
    planQuestion: str(j.plan_question) || null,
    planMeals: str(j.plan_question) && Array.isArray(j.plan_meals) ? j.plan_meals.filter((m) => str(m?.date) && str(m?.meal)).map((m) => ({ date: str(m.date), meal: str(m.meal) })) : [],
    planOk: j.plan_ok === true,
    planWhy: j.plan_why === true,
    planRange: str(j.plan_range?.from) && str(j.plan_range?.to) ? { from: str(j.plan_range?.from), to: str(j.plan_range?.to) } : null,
    saved: (Array.isArray(j.saved) ? j.saved : []).map(str).filter(Boolean),
    ratings: (Array.isArray(j.ratings) ? j.ratings : []).filter((x) => str(x?.dish)).map((x) => ({ dish: str(x.dish), date: str(x.date) || null,
      rating: (["good", "okay", "didnt_work"] as const).find((v) => v === x.rating) ?? null, note: str(x.note) || null, again: typeof x.again === "boolean" ? x.again : null })),
    newDishesPerWeek: [0, 2, 4, 7].includes(j.new_dishes_per_week as number) ? (j.new_dishes_per_week as number) : null,
    setupContinue: typeof j.setup_continue === "boolean" ? j.setup_continue : null,
  } };
}

export const VERIFY_SYSTEM = `You check what was just saved from an Indian family's new chat lines into their meal planner's household, with common
sense, as someone who cooks for them would read it. You get the new lines, what the read saved from them, and the household now
(every need and routine item with its id). Return, as JSON, only corrections, in the read's shape: needs { upsert, remove } (a need's
id in upsert changes that need; a new need names its node), routine { slots, where, cooks: { upsert, remove } }. Code applies them
once, as given; what you leave out stays.

You correct only what the read saved from these new lines; what was saved before them stays, except where something just
saved duplicates it. You may correct how something was saved: its scope, its person, its meals, a mixed need split, duplicates
merged. Remove a need only when it duplicates another need or is a shopping fact (how often something is bought, what is running
low, order history).
You never remove what the family said: a need or routine word that came from their lines stays, corrected when it needs it.

Look for: something the lines said that was missed; a need too broad (saved for every meal when it is about some, or a dish
preference without its when); too literal (a label kept instead of what they mean); a mixed need not broken into its parts; a need
on the wrong person or meals; and duplicates (the same need, or two needs for the same people, meal and days: keep one, its text holding the parts that still
stand, and remove the extra by its id; the same visit at the same time saved twice: remove the extra). A cook who comes twice a day has two visits, each with its own time and meals (morning: breakfast and lunch; evening:
dinner): never merge two visits into one, never drop a visit's time. A tiffin or lunch box is a packed plate of its meal, never a
slot of its own. How a need is saved:
${NEED_RULES}
Change nothing that is right. When nothing needs correcting, return {}.`;

export const VERIFY_SCHEMA = { type: "object", properties: { needs: READ_SCHEMA.properties.needs, routine: ROUTINE } };

export type VerifyInput = { lines: ChatLine[]; saved: Changes; household: Household };

/** One check of what a read saved: its corrections, to apply once through the same edit path. */
export async function verifyStep(ask: Ask, i: VerifyInput): Promise<Asked<Changes>> {
  const user = ["New lines:", ...i.lines.map((l) => `${l.who}: ${l.text}`), "", "What the read saved from them:", JSON.stringify(i.saved), "",
    "Household now:", householdText(i.household)].join("\n");
  const r = await ask<{ needs?: Changes["needs"]; routine?: Changes["routine"] }>("verify", { system: VERIFY_SYSTEM, user, schema: VERIFY_SCHEMA });
  if (!r.ok) return r;
  return { ok: true, json: { needs: r.json?.needs, routine: r.json?.routine } };
}
