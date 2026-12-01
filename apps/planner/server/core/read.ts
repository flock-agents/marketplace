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
  planQuestion: string | null; saved: string[]; ratings: DishRating[]; newDishesPerWeek: number | null };
export type OpenSetupQuestion = { id: string; ask: string };

export const READ_SYSTEM = `You keep an Indian family's household for their meal planner. You get the household as saved, the chat before
(for what "he", "that one" or "yes" refer to) and the NEW lines. Return, as JSON, only what the new lines add, change or remove. Code
saves exactly what you write; what you leave out stays as it is.

How to read:
- Only the family's lines are their words. The assistant's lines are questions, never facts of theirs.
- Every fact keeps said: { quote: their exact words, a short span; by: who said it }. Saying again what is saved changes nothing.
- Read the whole sentence, not single words: "we've always had poha on Sundays" is their way, not one day's.
- A later line wins over an earlier one. "ok", "thanks", "looks right" add nothing.
- A voice note mishears names: a name spelt two ways is the saved person, never a second one. A rename ("Tara is her name, not
  Tera") changes that node's name; never a second node.

The household is mostly their own words, organised by group or person:
- tree: the household node (id "household"), groups and people. A group they name as one ("Parents", "my in-laws", "the kids") is
  one group node with that word as its name; a member gets a person node of their own only when something is said of that one
  member alone, or their name matters (a child's box, one person's diet). A person named only by a relation ("my dad",
  "nana") is a person with that word as name. "The family" or "we" is the household, never a person.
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
  ("rice, sambar, a poriyal and curd; rajma chawal maybe twice a week"), and time when said. The days it happens: weekdays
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
  much time they have, their words: "about an hour"). A correction ("7:30 not 7") changes that visit by its id. Who of the family
  cooks on the cook's days off is a visit too ("on Sundays my wife makes breakfast and dinner").
- routine.words: { add, remove }: anything else about how they eat, in their words (ordering in now and then, with no set day).
- needs: everything about food that should shape plans, each on the node it belongs to (node: its id; a new node's id as you
  gave it in tree.upsert): what they eat or don't, a diet, an allergy, health, likes and dislikes, portions, a fast, a box,
  how often they want something. Write each as what the family means, as a clear and specific rule a cook can act on at a meal:
  for whom, at which meals, when it applies and what to do then. A wish behind a rule is written as the rule they mean, conditional
  where they mean a condition, never a blanket "always X" or a bare label: "extra ghee for the little one" is "For <her name>: when a slight
  variation of a dish makes it richer in good fat and micronutrients (roti to ghee roti or a paratha, plain dosa to ghee dosa),
  make that variation for her plate"; "low oil, high protein" is "For <his name>: the less oily variation of a dish (phulka, not
  paratha; a dry sabzi, not a fry), and a protein dish at the meal (dal, paneer, eggs, sprouts, curd)". Plain facts stay plain
  ("vegetarian, eggs are fine", "no nuts in the school box", "two phulkas and no rice at dinner", "one sabzi is enough at lunch",
  "khichdi on Friday dinner", "rajma chawal about twice a week"); never their whole sentence.
  scope: "plate" for a need judged on one person's plate at one meal (a diet, an allergy, a portion, a dish kept for a set day,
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
- Feedback on the plan: what they want at a planned meal goes in touches. When it says how they want meals in general ("parathas
  are a weekend thing", "khichdi is our Friday thing, not Tuesday", "his box should be one simple thing", "no dal at lunch, just
  roti and one sabzi"), it is also a need (a set day changes or adds that need with its days),
  so every later plan keeps it, also when no meal is planned.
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
"plan_question": when the new lines ask about the planned meals (where a meal or a day went, what is on a day, to see the plan),
their question in a few plain words. It is answered from the plan they are sent, so it never goes in "question": check the
planned meals listed below and never ask back what they show.

Setup: "answered" lists the ids of the open setup questions whose facts are now known, from the new lines or already saved in the
household ("the kids eat what we eat" answers the children's questions; a cook's visits and meals said earlier answer the cook's
question). "partly" lists an open setup question the facts answer only in part: { id, ask }, where ask is only the missing piece,
recalling what they said ("You said the cook comes at 6 and around 5: which meals does she make at each visit?"). Never ask again
what is saved, and never put a setup question's missing piece in "question". "skipped" the ones they want to leave for now ("skip
that", "later").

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
  from: NS, to: NS, hard: { type: "boolean" }, everyone: { type: "boolean" }, scope: { type: "string", enum: ["plate", "range"] }, said: SAID },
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
    saved: { type: "array", items: { type: "string" } },
    skipped: STRS,
    ratings: { type: "array", items: { type: "object", properties: { dish: S, date: NS, rating: { type: ["string", "null"], enum: ["good", "okay", "didnt_work", null] }, note: NS, again: { type: ["boolean", "null"] } }, required: ["dish"] } },
    new_dishes_per_week: { type: ["integer", "null"], enum: [0, 2, 4, 7, null] },
  },
  required: ["touches", "answered", "saved"],
};

type RawRead = { tree?: Changes["tree"]; routine?: Changes["routine"]; needs?: Changes["needs"]; weights?: Changes["weights"]; bars?: Changes["bars"];
  touches?: Touch[]; answered?: string[]; partly?: Partial<PartAnswer>[]; skipped?: string[]; question?: string; plan_question?: string; saved?: string[]; ratings?: Partial<DishRating>[]; new_dishes_per_week?: number | null };

export type ReadInput = { household: Household; today: string; lines: ChatLine[]; recent: ChatLine[]; planned: PlannedMeal[]; open: OpenSetupQuestion[] };

export function readPrompt(i: ReadInput): { system: string; user: string; schema: object } {
  const line = (l: ChatLine) => `${l.who}: ${l.text}`;
  const user = [
    `Today: ${i.today}`, "", "Calendar:", calendarText(i.today), "",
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
    saved: (Array.isArray(j.saved) ? j.saved : []).map(str).filter(Boolean),
    ratings: (Array.isArray(j.ratings) ? j.ratings : []).filter((x) => str(x?.dish)).map((x) => ({ dish: str(x.dish), date: str(x.date) || null,
      rating: (["good", "okay", "didnt_work"] as const).find((v) => v === x.rating) ?? null, note: str(x.note) || null, again: typeof x.again === "boolean" ? x.again : null })),
    newDishesPerWeek: [0, 2, 4, 7].includes(j.new_dishes_per_week as number) ? (j.new_dishes_per_week as number) : null,
  } };
}
