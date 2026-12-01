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
export type ReadResult = { changes: Changes; touches: Touch[]; answered: string[]; question: string | null; saved: string[] };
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
- about (each node): short lines in their words about that node's food: what they eat or don't, a diet, allergies, health ("diabetic,
  less rice"), likes and dislikes, portions, a fast, a box. A person's exception is theirs only ("we're veg, eggs okay for our son":
  the household is veg, the son eats eggs). What a visitor eats is theirs: "my parents don't eat eggs" is about the parents; the
  household still may.
- presence: usuallyHome false for someone in the family who visits (parents who come now and then). stays: { from, to, meals, words }
  for visitors at home on dates; away: the same for someone not home. Work the dates out from the calendar.
- routine.meals: each meal of the day with "usual": what they generally eat there, in their words ("rice, sambar, a poriyal and
  curd; rajma chawal maybe twice a week"). Meals they recall from the last few days are examples, kept in usual as examples. A
  category they name as the meal's pattern ("lunch is roti and one sabzi", "some dal") stays their words here; it is never a dish.
- routine.where: who eats which meal where on which days: home, packed (a school box, a lunch box from home) or out. An adult who
  carries the home lunch to work eats the home lunch, packed. A child's school box is on school days only.
- routine.cooks: each cook's visits: cook (name when said, never a role word), paid (true for a paid cook, false for someone of
  the family), days, at (time), meals, time (how much time they have, their words: "only an hour in the morning, breakfast plus
  two things for lunch"). Who of the family cooks on the cook's days off is a visit too. A routine list you return replaces the saved one: return the whole list.
- Whenever the new lines say anything about the meals of the day, what they generally eat, who eats where or who cooks when,
  return routine with each list it changes, whole: what you put in "saved" about these must be in routine too.
- routine.words: eating out or ordering in ("Saturday night we order from Swiggy", "Sunday lunch we eat out", "now and then").
- requirements: every rule or preference that should shape plans, each in a few plain words a cook would read ("no eggs at home",
  "no nuts in the school box", "two phulkas and no rice at dinner for grandpa", "rajma chawal about twice a week", "one sabzi is enough
  at lunch"), never their whole sentence. Its scope: who (node ids, [] for everyone), meals ([] for every meal), days (words like
  "Thursdays", "school days", empty for every day), from/to when it holds only for a while. A rule that holds while visitors stay
  is scoped to them and their dates. hard true for allergies, diets, religious or medical needs and fasts ("never", "always");
  false for wishes ("less oil", "try to", "is good for him"). A rule is said of the meal and the person its own words name: "no rice
  at night" is dinner only. "One sabzi is enough" limits the plate, not the cook. A fast: who, which days, which meals ("till
  evening" is breakfast and lunch), what they eat after. A fast with no day said is asked about, never set for every day.
  Use an existing requirement's id to change it; requirements.remove drops one they take back.
- Feedback on the plan: what they want at a planned meal goes in touches. When it says how they want meals in general ("parathas
  are a weekend thing", "his box should be one simple thing"), it is also a requirement, so every later plan keeps it.
- weights: only when they say what matters more for them (plates, effort, variety, requirements; numbers that sum to 1).

Dates: work every date out yourself from the calendar and write it as YYYY-MM-DD. "Next Friday", "this weekend", "from the 13th for a
week" are yours to resolve. When a date, a person or what they mean is really unclear, do not guess: write one short plain question
in "question" and leave that part out.

Planned meals: when meals are planned (listed below), "touches" lists every planned meal from today on that the new lines change,
each { date, meal, want }: what the family wants at that meal now, in plain words. A swap, a wish about one meal, a new rule, a new
stay or fast: list each planned meal it affects.

Setup: "answered" lists the ids of the open setup questions the new lines answer or make unnecessary ("the kids eat what we eat"
answers the children's questions). "saved": a few short plain lines of what you understood, for the assistant only.`;

const SAID = { type: "object", properties: { quote: { type: "string" }, by: { type: "string" } } };
const STRS = { type: "array", items: { type: "string" } };
const DATED = { type: "array", items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" }, meals: STRS, words: { type: "string" } } } };
const NODE = { type: "object", properties: { id: { type: "string" }, kind: { type: "string", enum: ["household", "group", "person"] }, name: { type: "string" },
  parent: { type: "string" }, about: STRS, presence: { type: "object", properties: { usuallyHome: { type: "boolean" }, stays: DATED, away: DATED } },
  said: { type: "array", items: SAID } } };
const REQ = { type: "object", properties: { id: { type: "string" }, text: { type: "string" }, who: STRS, meals: STRS, days: { type: "string" },
  from: { type: "string" }, to: { type: "string" }, hard: { type: "boolean" }, said: SAID } };
const S = { type: "string" };
const ROUTINE = { type: "object", properties: {
  meals: { type: "array", items: { type: "object", properties: { name: S, usual: S }, required: ["name"] } },
  where: { type: "array", items: { type: "object", properties: { who: S, meal: S, days: S, where: { type: "string", enum: ["home", "packed", "out"] } }, required: ["who", "meal", "where"] } },
  cooks: { type: "array", items: { type: "object", properties: { cook: S, paid: { type: "boolean" }, days: S, at: S, meals: STRS, time: S }, required: ["cook", "meals"] } },
  words: STRS } };
export const READ_SCHEMA = {
  type: "object",
  properties: {
    tree: { type: "object", properties: { upsert: { type: "array", items: NODE }, remove: { type: "array", items: { type: "string" } } } },
    routine: ROUTINE,
    requirements: { type: "object", properties: { upsert: { type: "array", items: REQ }, remove: { type: "array", items: { type: "string" } } } },
    weights: { type: "object", properties: { plates: { type: "number" }, effort: { type: "number" }, variety: { type: "number" }, requirements: { type: "number" } } },
    touches: { type: "array", items: { type: "object", properties: { date: { type: "string" }, meal: { type: "string" }, want: { type: "string" } }, required: ["date", "meal", "want"] } },
    answered: { type: "array", items: { type: "string" } },
    question: { type: "string" },
    saved: { type: "array", items: { type: "string" } },
  },
  required: ["touches", "answered", "saved"],
};

type RawRead = { tree?: Changes["tree"]; routine?: Changes["routine"]; requirements?: Changes["requirements"]; weights?: Changes["weights"];
  touches?: Touch[]; answered?: string[]; question?: string; saved?: string[] };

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
    changes: { tree: j.tree, routine: j.routine, requirements: j.requirements, weights: j.weights },
    touches,
    answered: (Array.isArray(j.answered) ? j.answered : []).map(str).filter(Boolean),
    question: str(j.question) || null,
    saved: (Array.isArray(j.saved) ? j.saved : []).map(str).filter(Boolean),
  } };
}
