// The one cycle, behind every write of meaning: a message from the family (update, feedback, setup) is read into the household
// model, and when meals are planned the plan is checked against it and fixed; a range is planned the same way. Each run returns
// its trace (the steps it took), so tests can hold the single pipeline.
import { addDays, mondayOf, weekdayLong, weekdayOf } from "../dates";
import { andList } from "../messages";
import type { Ask } from "./ask";
import { mealLine, needsText, sourcesText } from "./context";
import { applyChanges, attributeQuotes, changesAnything, dishSpan, nameSpeakers, needShape, quoteSource, quoteWords, withoutRemovals, type Changes } from "./edits";
import type { ContentsBook } from "./contents";
import { keepWhatWasSaid } from "./guard";
import { askedAsOption, choiceFor, contentsLine, choiceQuestion, dropOneMealNeeds, changedSlotLines, dropOptionNeeds, FIRST_PLAN_CLOSE, firstPlanMessage, holdBack, keepLine, keptFacts, longDay, needAt, oneEntryFor, ontoSaved, pairingChoice, pairsAt, removedNeedLine, savedLine, pairingDish, pairingLine, oneMealLine, pickRule, removedLine, routineLines, rulesText, samePairing, savedRules, settleChoice, speakerRelation, weekdayOfNeed, type OptionAsked, type PendingChoice } from "./keep";
import type { LibraryDish } from "../dishBook";
import { ASSISTANT, type Asks, type ChatLine, type HouseholdStore, type SetupState, type Stored } from "./householdStore";
import { changeScope, dishKey, plainDislike, planLoop, type LoopResult } from "./loop";
import type { Target } from "./plan";
import type { PlanStore, StoredMeal } from "./planStore";
import { mealMinutes, slotDays, slotsToRead } from "./slots";
import { AFTER_PLAN, MEAL_QUESTIONS, SPECIAL_ASK, SPECIAL_ID } from "../setupQuestions";
import { FIRST_PLAN_LEAD_HOURS, firstPlanOpen, MAX_ASKS, firstPlanUnanswered, isOwnQuestionId, setupTold, ownQuestionId, REVIEW_ID, restartSetup, restOfWeek, SETUP_OFFER, SETUP_WEEK_DAYS } from "./setup";
import { answerOffers, flockTime, noteSpeakers } from "./grocery";
import { readStep, withoutOneMeal, type DishContentsSaid, type DishRating, type OpenSetupQuestion, type Touch } from "./read";
import { daysText, inDayOrder, linkLast, mealFacts, mealText, messageText, namedTree, ownerName, rangeTitle, type MealFact } from "./render";
import { replyStep } from "./reply";
import { anyFails, failing, type Scorer } from "./score";
import { allNeeds, mealKey, type Household, type Need, type PlannedMeal, type TreeNode } from "./types";
import { assumedKinds, nightsAhead, PREP_KIND_SAID, prepHabitLine, weekPrep, type PrepHabit } from "./prep";
import { addOwed, clearOwedSeqs, entryMeals, isOwed, joinOwed, type Owed, type OwedTarget } from "./owed";

/** A line's words as lines are compared for repeats. */
const textKey = (l: ChatLine): string => `t:${l.text.toLowerCase().replace(/\s+/g, " ").trim()}`;

/** What the family is told only when a model call truly failed: never that it is planned. */
export const PLAN_LATER = "Your plan is on its way.";
/** How far back the planner sees what was eaten. */
export const HISTORY_DAYS = 14;
/** How far back the plan's options look for when a dish was last had (longer than any option's usual gap). */
export const OPTION_LOOKBACK_DAYS = 90;
/** How many of the family's earlier lines the reply sees, so it never asks again what they answered. */
const EARLIER_KEPT = 40;
/** How far ahead a message's read sees the planned meals. */
export const AHEAD_DAYS = 21;
/** The most days one asked range plans. */
const RANGE_MAX_DAYS = 28;
const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** Chat lines kept as context for the next read. */
export const CHAT_KEPT = 20;
/** The most questions kept, and shown to the reply. */
export const QUESTIONS_KEPT = 20;
/** The questions put to the family, latest last, each with whether it is closed and the family's line that followed it (plumbing:
 *  the first family line read at the closing, no meaning check). This turn's read question is left out. */
export const askedLines = (setup: Stored["setup"], skip: string | null): string[] =>
  setup.questions.filter((q) => q.text !== skip).slice(-QUESTIONS_KEPT).map((q) => {
    if (!q.closed) return `${q.text} (not answered yet)`;
    const line = setup.chat.find((l) => l.who !== ASSISTANT && l.at === q.closed);
    return line ? `${q.text} (closed; the family then said: ${line.who}: ${line.text})` : `${q.text} (closed)`;
  });

/** When a line was said: Flock's line ids start with their time in ms (its event ids); a line without one (the Butler's
 *  own, a test's) counts as said now. */
const saidAt = (l: ChatLine): number => {
  const m = /^(\d{12,})-/.exec(l.id ?? "");
  return m ? Number(m[1]) : Infinity;
};

/** When a line was said, for the closing rule: its Flock id's time, else when it was read, else now. */
const lineAt = (l: ChatLine): number => {
  const t = saidAt(l);
  return Number.isFinite(t) ? t : l.at ? Date.parse(l.at) : Infinity;
};
/** The words of a line already read, said again after that reading, by its Flock id's time: a new line, not a repeat. Read before
 *  the oldest line kept (CHAT_KEPT), they were read no later than it. */
const saidAgain = (chat: readonly ChatLine[], l: ChatLine): boolean => {
  const before = [...chat].reverse().find((x) => textKey(x) === textKey(l)) ?? chat[0];
  const at = saidAt(l);
  return !!before && Number.isFinite(at) && at > (before.at ? Date.parse(before.at) : lineAt(before));
};
const FILLER = new Set(["that", "this", "with", "what", "when", "does", "have", "your", "from", "they", "them", "there", "which", "about",
  "would", "could", "should", "anything", "else", "just", "like", "also", "much", "many", "some"]);
const askWords = (t: string): Set<string> => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !FILLER.has(w)).map((w) => w.replace(/s$/, "")));
/** How much of a handed-out ask an assistant line carries for it to count as asked (the Butler may word it warmer). */
export const ASKED_OVERLAP = 0.4;
/** Did an assistant line carry this ask: most of its words are there. Plumbing, no meaning. */
export const carriesAsk = (line: string, ask: string): boolean => {
  const want = askWords(ask);
  if (!want.size) return true;
  const have = askWords(line);
  return [...want].filter((w) => have.has(w)).length / want.size >= ASKED_OVERLAP;
};

/** The meals whose setup question they skipped and never answered: not planned until they ask for one. A question both
 *  skipped and answered (a home saved before 5.3.0 keeps both) is answered: its meal is planned as before. */
export const skippedMealsOf = (setup: Pick<Stored["setup"], "skipped" | "answered">): string[] =>
  Object.entries(MEAL_QUESTIONS).filter(([id]) => setup.skipped.includes(id) && !setup.answered.includes(id)).map(([, meal]) => meal);

/** Was this handed-out question put to the family since `at` (its words `ask`): an assistant line among `lines` or the chat kept
 *  carries it, or the read, which knows it in other words and languages, says so (`asked`). */
const wasPut = (setup: Stored["setup"], lines: readonly ChatLine[], id: string, ask: string, at: number, asked: readonly string[]): boolean =>
  asked.includes(id) || [...setup.chat, ...lines].some((l) => l.who === ASSISTANT && (Number.isNaN(at) || lineAt(l) >= at) && carriesAsk(l.text, ask));

/** What the read says of the open setup questions: which the assistant asked, and which the lines answer (read.ts). */
type AskRead = { asked: readonly string[]; answered: readonly string[] };
const NOTHING_READ: AskRead = { asked: [], answered: [] };

/** The handed-out questions a family line among `fresh` closes, and those still open. A family line said after the hand-out is
 *  needed (the line that named the grocery apps came before the connect offer and never answers it), and it must answer: when
 *  the read says the lines are about something else entirely (`answers` false, answersAsk below: owner, 19 Dec, live "can you
 *  plan my son's birthday party?" closed "anything special?" and the first plan went on top of it), nothing closes and every
 *  question stays open and owed. A bare "no" or "nothing special" is an answer. A setup question asked
 *  before the first plan (its ask kept in handedAsk) is closed only when its ask was really sent (owner, 7 Dec: recall asks were
 *  handed out, the Butler planned instead, and the next reply closed them): an assistant line since the hand-out, in the chat
 *  Flock adds or the Butler's own lines, carries it. When no assistant line since then is in view at all, the reply closes it;
 *  never "anything special?" (allergies), which closes only when it was put to them (wasPut) or the read says the lines are its
 *  answer. */
export function closeHandedOut(setup: Stored["setup"], fresh: readonly ChatLine[], answers = true, read: AskRead = NOTHING_READ): { closed: string[]; open: string[] } {
  if (!answers) return { closed: [], open: [...(setup.handedOut ?? [])] };
  const family = fresh.filter((l) => l.who !== ASSISTANT).map(saidAt);
  const butler = [...setup.chat, ...fresh].filter((l) => l.who === ASSISTANT);
  const closed: string[] = [], open: string[] = [];
  for (const id of setup.handedOut ?? []) {
    const at = setup.handedAt?.[id] ? Date.parse(setup.handedAt[id]) : NaN;
    const replied = Number.isNaN(at) || family.some((t) => t >= at);
    const ask = setup.handedAsk?.[id];
    const since = butler.filter((l) => Number.isNaN(at) || lineAt(l) >= at);
    const sent = id === SPECIAL_ID ? read.answered.includes(id) || wasPut(setup, fresh, id, SPECIAL_ASK, at, read.asked)
      : !ask || !since.length || since.some((l) => carriesAsk(l.text, ask));
    (replied && sent ? closed : open).push(id);
  }
  return { closed, open };
}

/** The asks a family reply among `fresh` counts (setup.ts MAX_ASKS): each question put to them (`since` set) with a family line
 *  said at or after that counts one ask, and is waiting for its next ask (`since` cleared); a line said before it (Flock's ids
 *  carry the time) never counts. Whether the reply answered it is the read's, after this: `capped` lists the questions asked
 *  MAX_ASKS times, closed by capAsks unless the read answered them. "Anything special?" counts only when it was put to them
 *  (wasPut, `asked` the read's). A failed read counts nothing: its lines come again. */
export function countAsks(setup: Stored["setup"], fresh: readonly ChatLine[], asked: readonly string[] = []): { asks: Asks; capped: string[] } {
  const family = fresh.filter((l) => l.who !== ASSISTANT).map(saidAt);
  const asks: Asks = {};
  const capped: string[] = [];
  for (const [id, a] of Object.entries(setup.asks ?? {})) {
    const at = a.since ? Date.parse(a.since) : NaN;
    const replied = !Number.isNaN(at) && family.some((t) => t >= at);
    if (!replied || (id === SPECIAL_ID && !wasPut(setup, fresh, id, SPECIAL_ASK, at, asked))) {
      asks[id] = a;
      // Handed out MAX_ASKS times after their plan (setup.ts lateSpecial): their next line ends it, answered or not.
      if ((a.late ?? 0) >= MAX_ASKS && family.length) capped.push(id);
      continue;
    }
    const { since: _since, ...kept } = a;
    asks[id] = { ...kept, n: a.n + 1 };
    if (a.n + 1 >= MAX_ASKS) capped.push(id);
  }
  return { asks, capped };
}

/** The capped questions (countAsks) still open after the read are closed, and the flow moves on: a question of the planner's
 *  own is closed; a meal question is closed as answered, so the meal is still planned from what is known (a skip is only the
 *  family's: it stops the meal being planned); any other as skipped. Handed out no more; the closed ones' counts go. */
export function capAsks(setup: Stored["setup"], capped: readonly string[], now: string): Stored["setup"] {
  const ownClosed = (id: string) => setup.questions.some((q) => !!q.closed && ownQuestionId(q.text) === id);
  const open = capped.filter((id) => !setup.answered.includes(id) && !setup.skipped.includes(id) && !(isOwnQuestionId(id) && ownClosed(id)));
  const meals = open.filter((id) => id in MEAL_QUESTIONS), own = open.filter(isOwnQuestionId);
  const rest = open.filter((id) => !(id in MEAL_QUESTIONS) && !isOwnQuestionId(id));
  const answered = [...new Set([...setup.answered, ...meals])], skipped = [...new Set([...setup.skipped, ...rest])];
  const shut = new Set([...answered, ...skipped, ...own, ...setup.questions.filter((q) => q.closed).map((q) => ownQuestionId(q.text))]);
  const keep = <T>(m?: Record<string, T>) => Object.fromEntries(Object.entries(m ?? {}).filter(([id]) => !open.includes(id)));
  return { ...setup, answered, skipped,
    questions: setup.questions.map((q) => (!q.closed && own.includes(ownQuestionId(q.text)) ? { ...q, closed: now } : q)),
    handedOut: (setup.handedOut ?? []).filter((id) => !open.includes(id)), handedAt: keep(setup.handedAt), handedAsk: keep(setup.handedAsk),
    asks: Object.fromEntries(Object.entries(setup.asks ?? {}).filter(([id]) => !shut.has(id))) };
}

/** The offer to go on with the setup questions, after these lines: a family line said after it answers it, a yes (the read's
 *  setup_continue, or a setup question answered) going on and anything else pausing the questions; a yes or a no said any
 *  time counts. Plumbing: the meaning is the read's. */
export function offerAnswer(setup: Stored["setup"], fresh: readonly ChatLine[], r: { setupContinue: boolean | null; setupStop?: boolean; answered: string[] }): { offer: string | null; paused: boolean } {
  let offer = setup.offer ?? null, paused = setup.paused ?? false;
  // A no to going on counts only against an open offer to go on; with none, a "later" skips just the question asked (owner,
  // 9 Dec). The questions stop with no offer only when they say so outright (setup_stop).
  const offerOpen = offer !== null;
  const at = offer ? Date.parse(offer) : NaN;
  if (offer && fresh.some((l) => l.who !== ASSISTANT && (Number.isNaN(at) || saidAt(l) >= at))) {
    offer = null;
    paused = !(r.setupContinue === true || (r.setupContinue === null && r.answered.length > 0));
  }
  if (r.setupContinue === true) { offer = null; paused = false; }
  if (r.setupContinue === false && offerOpen) { offer = null; paused = true; }
  if (r.setupStop) { offer = null; paused = true; }
  return { offer, paused };
}

/** A read that is about the first plan (its feedback): a planned meal touched, the plan accepted, a question about it, or how a
 *  dish went. Anything else (a snack idea, a greeting, a class timetable) is not. Plumbing on the read's fields. */
export const planFeedback = (r: { touches: readonly unknown[]; planOk: boolean; planQuestion: string | null; ratings: readonly unknown[] }): boolean =>
  r.touches.length > 0 || r.planOk || !!r.planQuestion || r.ratings.length > 0;

/** A read that answers the questions handed out (closeHandedOut): the read says the lines reply to the assistant's question or
 *  are about the household's meals (its answers_ask), or the lines are about the plan (planFeedback). Anything else (a birthday
 *  party to plan, a bill reminder) leaves them open. A setup question the read lists as answered is closed by that list as
 *  before (a child's name said in passing), never a reason to close the others. Plumbing on the read's fields. */
export const answersAsk = (r: { answersAsk: boolean } & Parameters<typeof planFeedback>[0]): boolean => r.answersAsk || planFeedback(r);

export type CycleDeps = {
  households: HouseholdStore;
  plans: PlanStore;
  ask: Ask;
  /** How a range is scored (score.ts Scorer). */
  score: Scorer;
  today: () => string;
  /** The time now (the first plan's sentAt); `new Date()` when not given. */
  now?: () => Date;
  /** The local time now, "HH:MM" (the read's "next dinner still ahead"); left out when not given. */
  time?: () => string;
  /** The Week page link for the week of this Monday. */
  link: (weekStart: string) => string;
  newDishesPerWeek: () => number;
  /** What the family said before about these dishes ("last time: too oily"). */
  dishNotes: () => string[];
  /** How dishes went, as the family said it: kept in the dish book. */
  rateDishes: (ratings: DishRating[], today: string, by: string) => void;
  /** The new-dishes-a-week setting, when the family says it. */
  setNewDishesPerWeek: (n: number) => void;
  /** Put a dish on the family's options (dishBook.ts addOption): the row as saved (its meal, and its weekdays, [] for any day),
   *  null when it was not kept. */
  addOption?: (o: OptionAsked, by: string) => { meal: string; weekdays: string[] } | null;
  /** The option dishes due at a meal, given the meals had or planned around it (dishBook.ts dueOptions). */
  dueOptions?: (date: string, meal: string, history: readonly PlannedMeal[]) => string[];
  /** The dishes on the family's options (dishBook.ts listOptions), for the saved rules they ask to see. */
  options?: () => LibraryDish[];
  /** Take a dish off the family's options at a meal (dishBook.ts removeOption): false when it was none there. */
  removeOption?: (key: string, meal: string, by: string) => boolean;
  /** The setup questions still open, for the read to close. */
  openQuestions: (s: Stored) => OpenSetupQuestion[];
  /** The planner's own questions after the setup (questions.ts): is this id one, and the setup with those the read says were
   *  answered closed (`at`: when they replied). */
  ownQuestions: { is(id: string): boolean; answered(s: Stored, ids: readonly string[], lines: readonly ChatLine[], at: string, by: string): SetupState };
  /** The setup questions are not done yet (setup.ts interviewOpen): a plan asked for now is a quick answer that offers to go on
   *  with them, never the first plan. */
  interviewOpen?: (s: Stored) => Promise<boolean>;
  /** What dishes contain (dishBook.ts contentsBook): a plan run checks hard needs against it and has a new dish read once. */
  contents?: ContentsBook;
  /** Keep what the family said a dish has in it, or not (dishBook.ts setFamilyContents): the dish as kept and the foods, null
   *  when it was not kept. */
  setContents?: (c: DishContentsSaid, by: string) => { name: string; has: string[]; not: string[] } | null;
  /** The family's prep habits (prep.ts), and keeping one they said. */
  prepHabits?: () => PrepHabit[];
  setPrepHabit?: (h: PrepHabit, by: string) => void;
  log: (line: string) => void;
};

export type MessageResult = {
  ok: true; saved: string[]; question: string | null; changed: string[]; meals: { date: string; slot: string }[]; message: string | null;
  /** What they asked for that the Meal Planner does not have (read.ts cannot): nothing of it saved; the Butler says so. */
  cannot?: string[];
  /** The two options of a pending this-time-or-every-week question (`question` is it). */
  options?: [string, string];
  /** The lines were about the plan out (planFeedback): only then may the planner's own grocery question follow the reply. */
  feedback?: boolean;
  /** Messages that go after `message`, each its own chat message (owner, 10 Dec): the Week page line, sent once, when the rest of the setup week is planned. */
  then?: string[];
  /** Something they said is saved and the plan still owes it (owed.ts): the meals owed and what they are about in plain words;
   *  the Butler calls update_plan with those meals, which re-plans them. */
  planUpdate?: PlanUpdate;
  /** What this message kept, as facts for the Butler to answer in its own words (owner 18 Dec): never text to send. Left out
   *  before the first plan (the setup's next step follows) and when update_plan is owed (its answer carries it). */
  kept?: Kept;
  /** After the first plan (afterFirstPlan): what this message did or found, as facts the Butler answers in its own words (owner
   *  19 Dec: "After the first plan is made, everything is dynamic"); `message` and `then` are then never set. Absent before it. */
  facts?: PlanFacts;
  /** The family's lines this call read (their ids, else their words). */ applied: string[]; trace: string[];
} | { ok: false; notRead: true; trace: string[] };

export const WEEK_PAGE_LINE = "The whole week is up on this page. Add it to your home screen and it works like an app.";
/** The first line of the reply to the first plan's OK when the rolling top-up planned the rest of the week already (owner,
 *  15 Dec): then the saved days, then the Week page line. */
export const REST_ALREADY_PLANNED = "Great, here's the rest of the week";
/** After the first plan (owner 19 Dec): the rest of the setup week planned, as a fact for the Butler, who sends the Week page
 *  link with it; its days are never listed. */
export const restPlanned = (from: string, to: string): string => `The rest of the week is planned: ${weekdayLong(from)}${from === to ? "" : ` to ${weekdayLong(to)}`}.`;

/** The rolling top-up's answer (cycle.ts topUp): the dates it planned; `skipped` when it planned nothing by rule. */
export type TopUpResult = { ok: true; filled: string[]; skipped?: "setup" | "nothing_missing" } | { ok: false; code: string; filled: string[] };

/** `facts`: a plan made after the first plan (planRange's `dynamic`): its meals and the Week page link, `message` then empty;
 *  `question`: the reply's one question about a clash of their own rules, asked by the Butler (the answer's `confirm`). */
export type RangeResult = { ok: true; from: string; to: string; message: string; facts?: PlanFacts; question?: string; trace: string[] } | { ok: false; code: string; say: string; trace: string[] };

/** After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): the setup's first plan was made
 *  (setup.firstPlan) or setup was closed (doneAt). From then on no answer to a family message carries plan text to send: the
 *  Butler is given what happened as facts (PlanFacts) and answers in its own words. A restart clears both. */
export const afterFirstPlan = (setup: Pick<Stored["setup"], "firstPlan" | "doneAt">): boolean => !!setup.firstPlan || !!setup.doneAt;
/** What an answer after the first plan tells the Butler, as facts, never text to send: `changed`, the meals a change made;
 *  `meals`, the meals a question is about, or the days ahead when the whole plan is the subject; `rules`, the saved rules as
 *  numbered, when asked; `notes`, short fact lines (the plan already fits, an option added, the rest of the week planned, the
 *  first plan's close); `failed`, why nothing could be done; `sources`, who said each rule the plan follows (a "why is this in
 *  the plan?"); `week_link`, the Week page, when the whole plan or the rest of the week is the subject. */
export type PlanFacts = { changed?: MealFact[]; meals?: MealFact[]; rules?: string[]; notes?: string[]; failed?: string; sources?: string; week_link?: string };
/** The coming week as the Sunday run gives it to the agent (weekFacts). */
export type WeekFacts = PlanFacts & { days_without_meals?: { date: string; day: string }[]; days_on_week_page?: { date: string; day: string }[]; prep?: string[]; prep_assumed?: string[] };
export const hasFacts = (f: PlanFacts | undefined): f is PlanFacts => !!f && Object.values(f).some((v) => (Array.isArray(v) ? v.length > 0 : !!v));
/** The meals of `after` the family would see differently from `before` (new, or other dishes, people or status), by the
 *  facts' own words for each meal's dishes. */
export function changedMeals(before: readonly PlannedMeal[], after: readonly PlannedMeal[], tree: readonly TreeNode[]): PlannedMeal[] {
  const said = (m: PlannedMeal) => mealFacts([m], tree, [])[0].dishes;
  const was = new Map(before.map((m) => [mealKey(m), said(m)]));
  return after.filter((m) => was.get(mealKey(m)) !== said(m));
}

const asPlanned = (m: StoredMeal): PlannedMeal => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook, note: m.note });
const lockedOf = (meals: StoredMeal[], today: string): Set<string> => new Set(meals.filter((m) => m.edited || m.date < today).map(mealKey));
/** The one line when a household change was checked against the plan ahead and nothing had to change (owner, 10 Dec). */
export const PLAN_FITS = "The plan already fits that.";
/** What a message kept, for the Butler to answer in its own words (owner 18 Dec: "Planner should send to Butler and Butler can
 *  use its judgement to answer in its own words for these preferences"): `facts`, each thing kept in plain words with its scope
 *  where it has one; `plan`, whether the plan ahead was checked and already fits it, was changed (the message shows how), or is
 *  not touched by it (null: no plan ahead, or nothing in it is about this). Facts, never a line to send. */
export type Kept = { facts: string[]; plan: "already fits" | "changed" | null };
/** A line that only says something was kept ("Saved: ...", "Saved for ..."): never said in chat since owner 18 Dec ("This was to
 *  allow user to confirm what gets saved, but it adds noise"). It becomes a fact of `kept` (keep.ts keptFacts). */
const SAVED_LINE = /^Saved\b/;
/** update_plan could not re-plan (a model down): said by the Butler; what is owed stays owed for the next try. */
export const COULD_NOT_UPDATE = "I couldn't update the plan just now. I'll try again with your next message.";
/** update_plan's answer (owed.ts): `message` the Butler sends word for word; nothing owed answers an empty message. */
/** What tell says the plan update needs (owner, 10 Dec): update_plan's input. */
export type PlanUpdate = { meals: { date: string; meal: string }[]; about: string };

/** The meals everything owed is about, with plain words for them: "this Saturday's lunch only", "upcoming lunches", else
 *  "the meals this rule is about" (several kinds joined with "and"). */
export function planUpdateOf(o: Owed): PlanUpdate | undefined {
  if (!o.entries.length) return undefined;
  const asked = new Set(o.entries.flatMap((e) => e.targets.map((t) => `${t.date} ${t.meal}`)));
  const all = [...new Set(o.entries.flatMap(entryMeals))].sort();
  if (!all.length) return undefined;
  const meals = all.map((k) => { const i = k.indexOf(" "); return { date: k.slice(0, i), meal: k.slice(i + 1) }; });
  const parts: string[] = [];
  const once = meals.filter((m) => asked.has(`${m.date} ${m.meal}`));
  if (once.length) parts.push(`${andList(once.map((m) => `this ${weekdayLong(m.date)}'s ${m.meal.toLowerCase()}`))} only`);
  const ruled = meals.filter((m) => !asked.has(`${m.date} ${m.meal}`));
  if (ruled.length) {
    const kinds = [...new Set(ruled.map((m) => m.meal.toLowerCase()))];
    parts.push(kinds.length === 1 ? `upcoming ${kinds[0]}${kinds[0].endsWith("h") ? "es" : "s"}` : "the meals this rule is about");
  }
  return { meals, about: parts.join(" and ") };
}

/** After the first plan (afterFirstPlan) `message` is empty and `facts` says what changed (owner 19 Dec). */
export type UpdatePlanResult = { ok: true; message: string; changed: string[]; nothing_owed?: true; kept?: Kept; facts?: PlanFacts } | { ok: false; say: string };
/** The meals the generic path never changes: lockedOf's, and today's meals less than FIRST_PLAN_LEAD_HOURS away (as the first
 *  plan starts: setup.ts firstPlanStart). `time`: "HH:MM" local; without it, all of today is kept. */
export function lockedSoon(meals: StoredMeal[], today: string, time: string | undefined, slots: Household["routine"]["meals"]): Set<string> {
  const out = lockedOf(meals, today);
  const t = time ? /^(\d{1,2}):(\d{2})/.exec(time) : null;
  const from = t ? Number(t[1]) * 60 + Number(t[2]) + FIRST_PLAN_LEAD_HOURS * 60 : Infinity;
  for (const m of meals) if (m.date === today && mealMinutes(slots, m.meal) < from) out.add(mealKey(m));
  return out;
}

/** The ids of the needs a message saved or changed: the ones the read removed, and every need of the household after the read
 *  and the check that is new or differs (its words aside) from before, which covers the check's corrections and the ids new
 *  needs were saved under. A need sent back as it is saved is no change. */
export function changedNeedIds(before: Household, after: Household, read: Changes): Set<string> {
  const key = (n: Need & { node: string }) => `${n.node}|${needShape(n)}`;
  const was = new Map(allNeeds(before).map((x) => [x.id, key(x)]));
  const ids = new Set<string>(read.needs?.remove ?? []);
  for (const x of allNeeds(after)) if (was.get(x.id) !== key(x)) ids.add(x.id);
  return ids;
}

/** The meals shown with the answer to a question about the plan: the planned meals it is about (the read's plan_meals, by date
 *  and meal name), or the whole plan when it names none of them (owner, 7 Dec: "what's for dinner tonight?" got the whole week). */
export function askedMeals(shown: PlannedMeal[], asked: readonly { date: string; meal: string }[]): PlannedMeal[] {
  const key = (date: string, meal: string) => `${date}|${meal.trim().toLowerCase()}`;
  const keys = new Set(asked.map((a) => key(a.date, a.meal)));
  const hit = shown.filter((m) => keys.has(key(m.date, m.meal)));
  return hit.length ? hit : shown;
}

/** A change shows the whole plan only when it changed more than this share of the planned meals ahead (owner, 8 Dec: "curd
 *  rice for Aarav for dinner" got Tuesday to Sunday): fewer show only the changed meals. */
export const WHOLE_PLAN_SHARE = 0.5;

const looseKey = (m: { date: string; meal: string }) => `${m.date}|${m.meal.trim().toLowerCase()}`;

/** The meals shown with the answer to a change (owner, 8 Dec), from `all`, the planned meals ahead as saved: only the changed
 *  ones (and the meals a question beside it names); the whole plan when the change touched more than WHOLE_PLAN_SHARE of them, or
 *  they asked to see the plan (a question about it naming no meal). With nothing changed, a question's meals (askedMeals). */
export function changeShown(all: PlannedMeal[], changed: readonly { date: string; meal: string }[], q: { planQuestion: string | null; planMeals: readonly { date: string; meal: string }[] }): PlannedMeal[] {
  if (!changed.length) return q.planQuestion ? askedMeals(all, q.planMeals) : [];
  if (q.planQuestion && !q.planMeals.length) return all;
  if (changed.length > all.length * WHOLE_PLAN_SHARE) return all;
  const keys = new Set([...changed, ...(q.planQuestion ? q.planMeals : [])].map(looseKey));
  const hit = all.filter((m) => keys.has(looseKey(m)));
  return hit.length ? hit : all;
}

/** The days the chat's whole-plan view covers (owner, 10 Dec): today and the six after it, by date (Thursday to next
 *  Wednesday), never a calendar week. The message lists at most MAX_CHAT_DAYS of them (render.ts). */
export const CHAT_PLAN_DAYS = 7;
/** The meals of `meals` from `today` for CHAT_PLAN_DAYS days; all of them when none falls there. */
export function weekFrom(meals: readonly PlannedMeal[], today: string): PlannedMeal[] {
  const last = addDays(today, CHAT_PLAN_DAYS - 1);
  const hit = meals.filter((m) => m.date >= today && m.date <= last);
  return hit.length ? hit : [...meals];
}

/** Whether `shown` is the whole plan ahead (`all`, as saved): every planned meal of it is shown. Only then does the message
 *  carry the Week page link (owner, 8 Dec): never under a one-meal answer or a change showing only the changed meals. */
export function wholePlanShown(shown: readonly PlannedMeal[], all: readonly PlannedMeal[]): boolean {
  const keys = new Set(shown.map(looseKey));
  return all.length > 0 && all.every((m) => keys.has(looseKey(m)));
}

/** The dates whose planned meals differ from `before` to `after` (as saved): a meal gone, a meal new, or one whose status or
 *  dishes changed. A box the change dropped leaves no row to list, so its day is found here (owner, 10 Dec). */
export function changedDates(before: readonly PlannedMeal[], after: readonly PlannedMeal[]): Set<string> {
  const shape = (m: PlannedMeal) => `${m.status}|${m.dishes.join("|")}`;
  const was = new Map(before.map((m) => [looseKey(m), shape(m)]));
  const now = new Map(after.map((m) => [looseKey(m), shape(m)]));
  const out = new Set<string>();
  for (const m of after) if (was.get(looseKey(m)) !== shape(m)) out.add(m.date);
  for (const m of before) if (!now.has(looseKey(m))) out.add(m.date);
  return out;
}

/** An update lists each changed day in full (owner, 10 Dec): every meal of a day in `days`, boxes included, beside what
 *  `shown` already holds (a question's meals), in `all`'s order. */
export function wholeDays(all: readonly PlannedMeal[], shown: readonly PlannedMeal[], days: ReadonlySet<string>): PlannedMeal[] {
  const keys = new Set(shown.map(looseKey));
  return all.filter((m) => days.has(m.date) || keys.has(looseKey(m)));
}

/** Words as compared for dish names: lower case, letters and digits, single spaces, padded. */
const plainWords = (t: string): string => ` ${t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** The dishes of the planned meals NOT shown that the words name, when only some meals are shown (owner, 8 Dec: "whats dinner
 *  tomorrow" showed Wednesday's dinner, the words named Tuesday's dishes). Plumbing by text: the shown meals' own dish names
 *  are taken out of the words first (longest first, so "Ghee roti" never reads as "Roti"), then each other dish's name is looked
 *  for as whole words. */
export function strayDishes(words: string, shown: readonly PlannedMeal[], all: readonly PlannedMeal[]): string[] {
  const own = new Set(shown.flatMap((m) => m.dishes).map((x) => plainWords(x).trim()).filter(Boolean));
  let text = plainWords(words);
  for (const x of [...own].sort((a, b) => b.length - a.length)) text = text.split(` ${x} `).join("  ");
  const shownKeys = new Set(shown.map(looseKey));
  const others = [...new Set(all.filter((m) => !shownKeys.has(looseKey(m))).flatMap((m) => m.dishes))];
  return others.filter((x) => { const k = plainWords(x).trim(); return !!k && !own.has(k) && text.includes(` ${k} `); });
}

/** The words built in code from the shown meals, when the reply's words still name other meals' dishes. */
export function shownWords(shown: readonly PlannedMeal[], changed: boolean): string {
  const names = shown.map((m) => `${weekdayLong(m.date)} ${m.meal.toLowerCase()}`);
  return changed ? `Done: ${andList(names)} ${names.length > 1 ? "are" : "is"} updated.` : `Here ${names.length > 1 ? "are" : "is"} ${andList(names)}.`;
}

/** Words as compared for removed dishes: each word as dishKey has it (no plural s), padded. */
const claimWords = (t: string): string => ` ${t.split(/[^A-Za-z0-9]+/).filter(Boolean).map(dishKey).join(" ")} `;
const removedFrom = (m: PlannedMeal | undefined, dish: string): string[] => {
  const k = dishKey(dish);
  return (m?.status === "cook" ? m.plates : []).filter((p) => p.dishes.some((d) => dishKey(d) === k)).map((p) => p.who);
};

/** The removed dishes the reply's words name that a plate of that meal (`after`, as saved) still holds (owner, 8 Dec: "Removed
 *  the egg curry and boiled eggs" while the egg curry stayed). Plumbing by text: a removed dish named as whole words in the
 *  words and still on a plate of its meal; `removed[].meal` is the meal's key ("2026-12-12 Lunch"). */
export function unsavedClaims(words: string, removed: readonly { meal: string; dish: string }[], after: readonly PlannedMeal[]): string[] {
  const text = claimWords(words);
  const out: string[] = [];
  for (const r of removed) {
    const k = dishKey(r.dish);
    if (!k || !text.includes(` ${k} `) || out.includes(r.dish)) continue;
    if (removedFrom(after.find((m) => mealKey(m) === r.meal), r.dish).length) out.push(r.dish);
  }
  return out;
}

/** The read's removals kept only where the family's own new lines name them (fix round 3: "make egg curry for everyone" was read as
 *  removing Steamed rice). Plumbing by text: a removed dish is grounded when its dishKey appears as whole words in the lines, or
 *  one of its words of three letters or more does ("separate egg" grounds "Boiled eggs"; counts and plurals are one dish). */
export function groundedRemovals<T extends { remove?: string[] }>(lines: readonly string[], touches: readonly T[]): T[] {
  const text = claimWords(lines.join(" "));
  const grounded = (dish: string) => { const k = dishKey(dish); return !!k && (text.includes(` ${k} `) || k.split(" ").some((w) => w.length >= 3 && text.includes(` ${w} `))); };
  return touches.map((t) => (t.remove?.length ? { ...t, remove: t.remove.filter(grounded) } : t));
}

/** The words built in code from the saved rows, when the reply's words claim a removal the rows do not show: the changed meals,
 *  then for each removal whether it is off that meal or still on it. A removal at a meal that did not change is still there. */
export function rowsWords(changed: readonly PlannedMeal[], removed: readonly { meal: string; dish: string }[]): string {
  const out: string[] = changed.length ? [shownWords(changed, true)] : [];
  const meals = [...new Set(removed.map((r) => r.meal))];
  for (const key of meals) {
    const [date, ...rest] = key.split(" ");
    const at = `${weekdayLong(date)} ${rest.join(" ").toLowerCase()}`;
    const m = changed.find((x) => mealKey(x) === key);
    const dishes = removed.filter((r) => r.meal === key).map((r) => r.dish);
    const off = m ? dishes.filter((d) => !removedFrom(m, d).length) : [];
    const still = dishes.filter((d) => !off.includes(d));
    if (off.length) out.push(`${at[0].toUpperCase()}${at.slice(1)} has no ${andList(off.map((d) => d.toLowerCase()))} now.`);
    if (still.length) out.push(`${andList(still)} ${still.length > 1 ? "are" : "is"} still on ${at}: I could not take ${still.length > 1 ? "them" : "it"} off this time.`);
  }
  return out.join(" ");
}

/** Words that set a day or a span ("tomorrow", "Friday", "every day", "this week"): a line with none names a meal with no day. */
const DAY_OR_SPAN = /\b(today|tonight|tomorrow|tmrw|tomorow|tommorow|yesterday|day after|mon(day)?|tue(s|sday)?|wed(nesday)?|thu(r|rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?|weekends?|weekdays?|week|weeks|every|everyday|daily|always|each|all|both|days|till|until|rest|from now|next|later|\d{1,2}(st|nd|rd|th))\b/i;

/** A one-meal ask changes one meal (owner, 8 Dec: "can we make it curd rice for Aarav for dinner", said on a Tuesday, changed
 *  Tuesday's and Wednesday's dinner). When the read's touches are all the same meal on several days and the family's lines
 *  name no day and no span, only the first of them, the next one ahead, is changed. Plumbing: the dates stay the read's.
 *  A complaint about a dish the plan holds keeps them all (owner, 15 Dec: "so many pancakes!" on two planned breakfasts changed
 *  only the first): every touch removes a dish the family's own lines name (groundedRemovals). */
export function oneMealTouches(lines: readonly string[], touches: Touch[]): Touch[] {
  if (touches.length < 2) return touches;
  const meal = touches[0].meal.trim().toLowerCase();
  if (touches.some((t) => t.meal.trim().toLowerCase() !== meal) || lines.some((l) => DAY_OR_SPAN.test(l))) return touches;
  if (groundedRemovals(lines, touches).every((t) => t.remove?.length)) return touches;
  return [[...touches].sort((a, b) => a.date.localeCompare(b.date))[0]];
}

export function cycle(d: CycleDeps) {
  /** What was eaten (or is planned) in the days before `start`. */
  const history = (start: string) => d.plans.list(addDays(start, -HISTORY_DAYS), addDays(start, -1)).map(asPlanned);
  const inOrder = (stored: Stored, meals: StoredMeal[]): PlannedMeal[] => inDayOrder(meals.map(asPlanned), slotsToRead(stored.household.routine.meals).map((m) => m.name));
  /** The setup week's days still open, once the first plan went and until they were told how it goes from here (setup.ts
   *  setupTold; setup being done, doneAt from the plan on, changes nothing); else null. */
  const restOfSetupWeek = (stored: Stored, today: string): { from: string; days: number } | null => {
    const { firstPlan } = stored.setup;
    if (!firstPlan || setupTold(stored.setup)) return null;
    const planned = new Set(d.plans.list(firstPlan.from, addDays(firstPlan.from, SETUP_WEEK_DAYS - 1)).map((m) => m.date));
    return restOfWeek(firstPlan.from, today, planned, stored.household.routine.meals);
  };
  /** How the chat names people and orders a day (render.ts): the owner by their name, never "self"; the family's slots. */
  const view = (stored: Stored) => ({ tree: namedTree(stored.household.tree, ownerName(stored.household.tree, stored.setup.chat)), slots: stored.household.routine.meals });
  /** Every planned meal from `from` on, in day and slot order: the whole plan the family is shown after a change. */
  const planAhead = (stored: Stored, from: string): PlannedMeal[] => inOrder(stored, d.plans.list(from, addDays(from, AHEAD_DAYS - 1)));
  /** The setup's first plan as it was sent (owner, 10 Dec), from its saved rows: its days in full under its title, `words` (code's
   *  own lines only) after them, no question and no link. FIRST_PLAN_CLOSE is added last, after what was kept. */
  const firstPlanAgain = (stored: Stored, words: string): string | null => {
    const fp = stored.setup.firstPlan;
    const meals = fp ? inOrder(stored, d.plans.list(fp.from, fp.to)) : [];
    if (!fp || !meals.length) return null;
    return messageText({ title: rangeTitle(fp.from, fp.to), meals, ...view(stored), words: words || null, link: null });
  };

  /** What the reply works from: the family's words, what the read understood of them, and its questions. */
  type Talk = { asked: string[]; understood: string[]; planQuestion: string | null; readQuestion: string | null };
  /** Storage only: a question the family is actually sent is kept like the read's, so the next reply sees it and never asks it again. */
  function keepQuestion(text: string | null, at: string) {
    if (!text) return;
    const cur = d.households.load();
    if (cur.setup.questions.some((q) => q.text === text && !q.closed)) return;
    d.households.save({ ...cur, setup: { ...cur.setup, questions: [...cur.setup.questions, { text, at }].slice(-QUESTIONS_KEPT) } }, "app");
  }
  /** The reply's words, from what was understood and what was actually saved, given only the meals they are shown (`shown`, out
   *  of `all` planned). When those are only some of the planned meals, words that name another meal's dish are asked again once,
   *  with why, and then built in code from the shown meals (owner, 8 Dec). */
  async function replyWords(stored: Stored, talk: Talk, changed: PlannedMeal[], shown: PlannedMeal[], all: PlannedMeal[], unresolved: string[], trace: string[]) {
    trace.push("reply");
    const { tree, slots } = view(stored);
    const earlier = stored.setup.chat.filter((l) => l.who !== ASSISTANT).map((l) => `${l.who}: ${l.text}`).slice(-EARLIER_KEPT);
    const questionsAsked = askedLines(d.households.load().setup, talk.readQuestion);
    const partial = shown.length < all.length;
    const input = { ...talk, changed: daysText(changed, tree, slots), plan: daysText(shown, tree, slots), partial, unresolved, earlier, needs: needsText(stored.household), sources: sourcesText(stored.household), questionsAsked };
    const r = await replyStep(d.ask, input);
    if (!r.ok) return { message: "", question: talk.readQuestion };
    const stray = partial ? strayDishes(r.json.message, shown, all) : [];
    if (!stray.length) return r.json;
    d.log(`reply named dishes of meals not shown (${stray.join(", ")}): asked again`);
    trace.push("reply");
    const again = await replyStep(d.ask, { ...input, retry: `They named ${andList(stray)}, which ${stray.length > 1 ? "are" : "is"} not in the meals they will see. Write them again about the meals they will see only.` });
    if (again.ok && !strayDishes(again.json.message, shown, all).length) return again.json;
    d.log("reply still named dishes of meals not shown: words built from the shown meals");
    return { message: shownWords(shown, changed.length > 0), question: again.ok ? again.json.question : r.json.question };
  }

  /** The family's option dishes due at each target to plan (dishBook.ts dueOptions), in date order, so an option placed on one
   *  day is not due again within its gap in the same range. A target with something asked there (now or before), a revise's
   *  reasons, or options already found keeps as it is: what they asked beats an option. */
  function withOptions(targets: Target[], range: readonly StoredMeal[]): Target[] {
    if (!d.dueOptions || !targets.length) return targets;
    const first = [...targets].map((t) => t.date).sort()[0];
    const keys = new Set(targets.map(mealKey));
    const seen: PlannedMeal[] = [...d.plans.list(addDays(first, -OPTION_LOOKBACK_DAYS), addDays(first, -1)).map(asPlanned),
      ...range.filter((m) => !keys.has(mealKey(m))).map(asPlanned)];
    const askedAt = new Set(range.filter((m) => m.asked.length).map(mealKey));
    const out = new Map<string, Target>();
    for (const t of [...targets].sort((a, b) => a.date.localeCompare(b.date))) {
      if (t.options || t.want || t.why?.length || askedAt.has(mealKey(t))) continue;
      const due = d.dueOptions(t.date, t.meal, seen);
      if (!due.length) continue;
      out.set(mealKey(t), { ...t, options: due });
      seen.push({ date: t.date, meal: t.meal, status: "cook", dishes: due, plates: [], cook: null, note: null });
    }
    return targets.map((t) => out.get(mealKey(t)) ?? t);
  }

  /** Loop, save what changed, and write the reply's words: always for a new plan; for a message only when a meal changed,
   *  something still fails or they asked about the plan. `shown`: the plan the family sees, read after saving. */
  async function planAndReply(o: { stored: Stored; range: StoredMeal[]; start: string; targets: Target[]; talk: Talk; trace: string[]; newPlan: boolean; shown: () => PlannedMeal[]; changedNeeds: ReadonlySet<string> | null;
    /** Saved only, no reply call (the rolling top-up: nothing is said, the reminders show the meals). */
    quiet?: boolean;
    /** The meals the family is shown out of `shown()`, given the changed ones; all of them when not given. */
    pick?: (changed: PlannedMeal[], all: PlannedMeal[]) => PlannedMeal[];
    /** The generic path (a household change, no meal asked): every meal ahead but `locked` is checked again and changes where it
     *  now fails (loop.ts recheck); the words are code's own, never the reply's. */
    recheck?: { locked: ReadonlySet<string>; meals: ReadonlySet<string>; who: ReadonlySet<string> } }) {
    const today = d.today();
    const targets = withOptions(o.targets, o.range);
    const loop: LoopResult = await planLoop(d.ask, d.score, { household: o.stored.household, today, range: o.range.map(asPlanned), targets,
      locked: o.recheck ? o.recheck.locked : lockedOf(o.range, today), ...(o.recheck ? { recheck: { meals: o.recheck.meals, who: o.recheck.who } } : {}), history: history(o.start), dishNotes: d.dishNotes(), newDishesPerWeek: d.newDishesPerWeek(), changedNeeds: o.changedNeeds,
      asked: Object.fromEntries(o.range.filter((m) => m.asked.length).map((m) => [mealKey(m), m.asked])), ...(d.contents ? { contents: d.contents } : {}) }, d.log);
    o.trace.push(...loop.trace);
    if (!loop.ok) return loop;
    const order = slotsToRead(o.stored.household.routine.meals).map((m) => m.name);
    loop.changed = inDayOrder(loop.changed, order);
    loop.plan = inDayOrder(loop.plan, order);
    d.plans.save(loop.changed, "app", new Set(loop.newToFamily));
    d.plans.saveScores(loop.scores.meals);
    const all = o.shown();
    const shown = o.pick ? o.pick(loop.changed, all) : all;
    const fails = anyFails(loop.scores);
    // The generic path is said in code's words only (owner, 10 Dec): what changed is shown from the rows, with no reply call.
    if (o.recheck || o.quiet) return { ...loop, shown, words: { message: "", question: null } };
    if (!o.newPlan && !loop.changed.length && !fails && !o.talk.planQuestion && !loop.unfixed.length) return { ...loop, shown, words: { message: "", question: o.talk.readQuestion } };
    const unresolved = [...failing(loop.scores).values()].flat().concat(loop.scores.needs.filter((r) => !r.met && !r.meals.length).map((r) => r.why));
    // Something still failing with nothing changed or asked: the words are about the whole plan.
    const told = shown.length ? shown : all;
    const said = await replyWords(o.stored, o.talk, loop.changed, told, all, fails ? unresolved : [], o.trace);
    // What code still finds wrong after the last round (loop.ts unfixed: a shape, a slot's list, a hard "no X") goes to the log
    // only (owner, 10 Dec: the check's own words reached the chat; code never takes a dish off a plate): loop.ts logs it.
    return { ...loop, shown, words: said };
  }

  /** A message from the family: read it, save it, and fix the plan where it now fails. `feedback`: said about the plan. */
  /** The update_plan run in flight: a second call (or tell's fallback) waits for it, then plans what is still owed. */
  let updating: Promise<unknown> = Promise.resolve();
  /** What a tell kept while it left a plan update owed, by its owed entry's seq: update_plan's answer carries it to the Butler
   *  (owner 18 Dec), as `kept`. In memory: the Butler calls update_plan in the same turn. */
  const keptOwed = new Map<number, string[]>();
  /** update_plan (owner, 10 Dec; owed.ts): re-plans exactly what tell left owed: the meals they changed this time (with their
   *  asks), then the planned meals the saved rules are about (the generic path's re-check, on the changed needs). Not in turn
   *  with tell: a rule saved while it runs is a newer entry and stays owed. Failing, everything stays owed. */
  function updatePlan(only?: readonly { date: string; meal: string }[]): Promise<UpdatePlanResult> {
    const run = updating.then(() => updateOwed(only));
    updating = run.catch(() => undefined);
    return run;
  }
  async function updateOwed(only?: readonly { date: string; meal: string }[]): Promise<UpdatePlanResult> {
    const owed = d.households.owed();
    if (!isOwed(owed)) return { ok: true, message: "", changed: [], nothing_owed: true };
    // Given meals (tell's plan_update): only the owed entries about them, and only those meals; a given meal not owed is
    // ignored. Not given: everything owed (the fallback).
    const given = only ? new Set(only.map(mealKey)) : null;
    const entries = given ? owed.entries.filter((e) => entryMeals(e).some((k) => given.has(k))) : owed.entries;
    if (given) {
      const owedKeys = new Set(owed.entries.flatMap(entryMeals));
      const notOwed = [...given].filter((k) => !owedKeys.has(k));
      if (notOwed.length) d.log(`update_plan: ${notOwed.join(", ")} not owed, ignored`);
    }
    if (!entries.length) return { ok: true, message: "", changed: [], nothing_owed: true };
    const seqs = new Set(entries.map((e) => e.seq));
    const joined = joinOwed(entries);
    const want = given ? { ...joined, targets: joined.targets.filter((t) => given.has(mealKey(t))), meals: joined.meals.filter((k) => given.has(k)) } : joined;
    const today = d.today();
    const list = () => d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    const ahead = list();
    // Given meals: each entry loses only those (its other meals stay owed); none given, the entries are cleared whole.
    const clear = () => d.households.setOwed(clearOwedSeqs(d.households.owed(), seqs, given ?? undefined), "app");
    if (!ahead.length) { clear(); d.log("update_plan: no plan ahead, nothing owed any more"); return { ok: true, message: "", changed: [], nothing_owed: true }; }
    const stored = d.households.load();
    // After the first plan the Butler answers from facts (owner 19 Dec): no reply call, no words of the planner's own.
    const dynamic = afterFirstPlan(stored.setup);
    const keys = new Set(ahead.map(mealKey));
    const locked = lockedOf(ahead, today);
    const targets: Target[] = want.targets.filter((t) => keys.has(mealKey(t)) && !locked.has(mealKey(t)))
      .map((t) => ({ date: t.date, meal: t.meal, want: t.want ?? "", ...(t.remove?.length ? { remove: t.remove } : {}) }));
    const asked = new Set(targets.map(mealKey));
    const scopeMeals = new Set(want.meals.filter((k) => keys.has(k) && !asked.has(k)));
    const changedNeeds = new Set(want.needs);
    const before = ahead.map(asPlanned);
    const trace: string[] = [];
    const changed: PlannedMeal[] = [];
    const words: string[] = [];
    const failed = (code: string): UpdatePlanResult => { d.log(`update_plan failed (${code}): what is owed stays owed`); return { ok: false, say: COULD_NOT_UPDATE }; };
    try {
      if (targets.length) {
        const talk: Talk = { asked: targets.map((t) => `${weekdayLong(t.date)} ${t.meal.toLowerCase()}: ${[t.want, ...(t.remove ?? []).map((x) => `not ${x}`)].filter(Boolean).join(", ")}`), understood: [], planQuestion: null, readQuestion: null };
        // The words are given the meals shown: each changed day in full (changeShown), as tell gave them.
        const done = await planAndReply({ stored, range: ahead, start: today, targets, talk, trace, newPlan: false, shown: () => planAhead(stored, today), changedNeeds, quiet: dynamic,
          pick: (c, all) => wholeDays(all, changeShown(all, c, { planQuestion: null, planMeals: [] }), new Set([...c.map((m) => m.date), ...changedDates(before, all)])) });
        if (!done.ok) return failed(done.code);
        changed.push(...done.changed);
        // As tell did: the words only claim what the saved plates show, and a removal still on a plate is said from the rows.
        const removed = targets.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(before.find((m) => mealKey(m) === mealKey(t)), dish).length).map((dish) => ({ meal: mealKey(t), dish })));
        const after = planAhead(stored, today);
        const kept = removed.filter((x) => removedFrom(after.find((m) => mealKey(m) === x.meal), x.dish).length);
        const claims = unsavedClaims(done.words.message, removed, after);
        if (claims.length) d.log(`update_plan: the reply claimed ${andList(claims)} off, but the saved rows still hold it: words built from the rows`);
        // After the first plan only what is still on a plate they asked off is said, as a fact (from the rows).
        const said = dynamic ? (kept.length ? rowsWords([], kept) : "") : claims.length ? rowsWords(done.changed, removed) : !done.changed.length && kept.length ? rowsWords([], removed) : done.words.message;
        if (said) words.push(said);
      }
      // With a meal asked, its pass is the one (tell's specific path): the whole range is scored on the changed needs and a meal
      // that breaks them is fixed there too. Only rules owed: the generic path's re-check of the meals they are about.
      if (!targets.length && scopeMeals.size) {
        const range = list();
        const done = await planAndReply({ stored, range, start: today, targets: [], talk: { asked: [], understood: [], planQuestion: null, readQuestion: null }, trace, newPlan: false,
          shown: () => planAhead(stored, today), changedNeeds, recheck: { locked: lockedSoon(range, today, d.time?.(), stored.household.routine.meals), meals: scopeMeals, who: new Set(want.who) } });
        if (!done.ok) return failed(done.code);
        changed.push(...done.changed.filter((m) => !changed.some((x) => mealKey(x) === mealKey(m))));
      }
    } catch (e) {
      return failed(e instanceof Error ? e.message : String(e));
    }
    clear();
    const all = planAhead(stored, today);
    // A day whose meal the change dropped or emptied (a box) is a changed day too (owner, 10 Dec), as tell shows it.
    const days = new Set([...changed.map((m) => m.date), ...changedDates(before, all)]);
    d.log(days.size ? `update_plan: ${changed.map(mealKey).join(", ") || "a meal dropped"} planned again` : "update_plan: the plan already fits");
    // Nothing changed: what is still on a plate they asked off is said (from the rows), else the plan already fits.
    // What the tells behind these entries kept goes with the answer (owner 18 Dec): the Butler acknowledges it in its own words.
    const facts = [...new Set([...seqs].flatMap((q) => keptOwed.get(q) ?? []))];
    for (const q of seqs) if (!d.households.owed().entries.some((e) => e.seq === q)) keptOwed.delete(q);
    // Nothing changed: what is still on a plate they asked off is said (from the rows); else no words of the planner's own: the
    // plan already fits, a fact the Butler says in its own words (owner 18 Dec: no fixed "The plan already fits that.").
    const { tree, slots } = view(stored);
    if (dynamic) {
      // Facts only (owner 19 Dec): the meals that changed, what is still on a plate they asked off (from the rows), the plan
      // fitting already; the days ahead and the Week page link only when most of the plan changed (changeShown's whole plan).
      const moved = changedMeals(before, all, tree);
      const whole = moved.length > 0 && wholePlanShown(wholeDays(all, changeShown(all, changed, { planQuestion: null, planMeals: [] }), days), all);
      // Fits already: nothing the family would see changed (a meal planned again as it was counts as no change).
      const notes = [...words, ...(moved.length ? [] : [PLAN_FITS])];
      const out: PlanFacts = { ...(moved.length ? { changed: mealFacts(moved, tree, slots) } : {}), ...(whole ? { meals: mealFacts(weekFrom(all, today), tree, slots), week_link: d.link(mondayOf(today)) } : {}),
        ...(notes.length ? { notes } : {}) };
      return { ok: true, message: "", changed: changed.map(mealLine), facts: out, ...(facts.length ? { kept: { facts, plan: moved.length ? "changed" as const : "already fits" as const } } : {}) };
    }
    if (!days.size) { const w = words.join("\n\n"); return { ok: true, message: w, changed: [], kept: { facts, plan: "already fits" } }; }
    const shown = wholeDays(all, changeShown(all, changed, { planQuestion: null, planMeals: [] }), days);
    const message = messageText({ title: "Updated the plan:", meals: wholePlanShown(shown, all) ? weekFrom(shown, today) : shown, tree, slots, words: words.join("\n\n"),
      question: null, link: wholePlanShown(shown, all) ? d.link(mondayOf(today)) : null, weekLink: d.link(mondayOf(today)) }).replace(/^\n+/, "");
    return { ok: true, message: linkLast(message), changed: changed.map(mealLine), ...(facts.length ? { kept: { facts, plan: "changed" as const } } : {}) };
  }

  async function message(lines: ChatLine[], opts: { by: string }): Promise<MessageResult> {
    const trace: string[] = [];
    let stored = d.households.load();
    // A line already read, by its id or its very words, is never read again (a repeated call changes nothing);
    // the same words said again later ("no" to the next question) are a new line (saidAgain).
    const seen = new Set(stored.setup.read);
    const fresh = lines.filter((l, n) => !(l.id && seen.has(l.id)) && (!seen.has(textKey(l)) || saidAgain(stored.setup.chat, l)) && lines.findIndex((x) => textKey(x) === textKey(l)) === n);
    const readKeys = [...stored.setup.read, ...fresh.flatMap((l) => [...(l.id ? [l.id] : []), textKey(l)])].slice(-1000);
    const none = { ok: true as const, saved: [], question: null, changed: [], meals: [], message: null, applied: [], trace };
    if (!fresh.length) return none;
    if (!fresh.some((l) => l.who !== ASSISTANT)) {
      // Only the Butler's own lines: kept as context for the next read, nothing to read.
      d.households.save({ ...stored, setup: { ...stored.setup, read: readKeys,
        chat: [...stored.setup.chat, ...fresh].slice(-CHAT_KEPT) } }, opts.by);
      return none;
    }
    const today = d.today();
    // A list of saved rules was sent (savedRules): a line that picks one ("remove 2", "remove the aloo fry one") removes it here, in
    // code, with no read, and says what was removed; words that fit several are asked again by number. Any other line clears the list.
    const listed = stored.setup.rules ?? null;
    const pick = listed ? pickRule(listed, fresh) : null;
    if (listed && pick) {
      let household = stored.household, message: string;
      if ("ambiguous" in pick) message = "Which one? Say its number.";
      else if (pick.item.kind === "need") {
        const id = pick.item.id, had = allNeeds(household).find((n) => n.id === id);
        if (had) household = applyChanges(household, { needs: { remove: [id] } }, today);
        message = had ? removedLine(pick.item, had.text) : "That one is not saved any more.";
      } else if (pick.item.kind === "one_meal") {
        // Back to the default: someone who can't eat the meal's dish gets one more easy dish on their plate.
        const had = !!household.routine.oneMeal;
        if (had) household = applyChanges(household, { routine: { oneMeal: { on: false } } }, today);
        message = had ? removedLine(pick.item, "") : "That one is not saved any more.";
      } else message = d.removeOption?.(pick.item.key, pick.item.meal, opts.by) ? removedLine(pick.item, "") : "That one is not on your options any more.";
      d.log(`saved rules: ${"ambiguous" in pick ? "pick not clear, asked by number" : `removed ${pick.item.label}`}`);
      const at = new Date().toISOString();
      d.households.save({ household, setup: { ...stored.setup, read: readKeys, chat: [...stored.setup.chat, ...fresh.map((l) => ({ ...l, at }))].slice(-CHAT_KEPT),
        rules: "ambiguous" in pick ? listed : null } }, opts.by);
      // After the first plan it is a fact for the Butler's own words (owner 19 Dec), never a line to send.
      const applied = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.id ?? l.text);
      return afterFirstPlan(stored.setup) ? { ...none, facts: { notes: [message] }, applied } : { ...none, message, applied };
    }
    let ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    const hadPlan = ahead.length > 0;
    trace.push("read");
    // A speaker Flock names with their relation takes the node known only by that relation ("husband"), never a new one.
    let known = nameSpeakers(stored.household, fresh, ASSISTANT);
    if (known !== stored.household) d.log(`speakers named: ${known.tree.filter((n, i) => n.name !== stored.household.tree[i]?.name).map((n) => `${n.id} = ${n.name}`).join(", ")}`);
    const read = await readStep(d.ask, { household: known, today, time: d.time?.(), lines: fresh, recent: stored.setup.chat, planned: ahead.map(asPlanned), open: d.openQuestions(stored) });
    if (!read.ok) {
      // Nothing is taken or counted: its lines come again.
      d.log(`read failed: ${read.code} ${read.message}`);
      return { ok: false, notRead: true, trace };
    }
    // The read takes a while, and short writes (a question marked as asked, refill reminders, a status read's marks) never wait for
    // it: what they saved meanwhile is loaded now, and only what the read changes goes on top.
    const put = stored.setup;
    stored = d.households.load();
    known = nameSpeakers(stored.household, fresh, ASSISTANT);
    // Their reply counts the asks put to them before it (countAsks). One put to them while the read ran is not what they replied to:
    // it stays as it is.
    const late = (stored.setup.handedOut ?? []).filter((id) => !(put.handedOut ?? []).includes(id));
    const lateAsks = Object.fromEntries(Object.entries(stored.setup.asks ?? {}).filter(([id, a]) => a.since !== put.asks?.[id]?.since));
    const repliedTo: SetupState = { ...stored.setup, handedOut: (stored.setup.handedOut ?? []).filter((id) => !late.includes(id)),
      asks: Object.fromEntries(Object.entries(stored.setup.asks ?? {}).filter(([id]) => !(id in lateAsks))) };
    // Each quote goes under whoever said it, the new lines first; greetings and the assistant's words are no quotes. What goes
    // with a dish keeps the family's own words: a quote no family line holds (a paraphrase, the assistant's) gives way to the
    // shortest span of their new lines that names the dish (edits.ts dishSpan, on quoteSource).
    const said = [...fresh, ...[...stored.setup.chat].reverse()];
    const theirs = fresh.filter((l) => l.who !== ASSISTANT);
    const ownWords = (c: Changes): Changes => (c.needs?.upsert?.some((n) => Array.isArray(n.when) && n.when.length) ? { ...c, needs: { ...c.needs, upsert: c.needs.upsert!.map((n) => {
      if (!Array.isArray(n.when) || !n.when.length) return n;
      const span = dishSpan(String(n.said?.quote ?? ""), said, ASSISTANT, n.when.map(String), theirs);
      if (span) d.log(`quote ${JSON.stringify(n.said?.quote ?? "")} for "${n.text}" is not the family's words, kept as ${JSON.stringify(span.text)}`);
      return span ? { ...n, said: { quote: span.text, by: span.who } } : n;
    }) } } : c);
    // One person, one entry (keep.ts oneEntryFor, ontoSaved): a word of theirs that is two nodes of an old tree writes where that
    // person's entry already is, the read's changes and its check's alike (the check's onto the household as the read left it).
    const samePerson = oneEntryFor(known.tree, fresh);
    // A pairing on the very dish it keeps off is a plain dislike, saved and said as one (fix round 4, e2e turn 2: "Saved:
    // whenever Bottle Gourd is made, no bottle gourd for Aarav." for "Aarav doesn't like the bottle gourd").
    const plain = (c: Changes): Changes => {
      const up = c.needs?.upsert;
      if (!up?.some((n) => plainDislike(n) !== n)) return c;
      d.log(`plain dislike: ${up.filter((n) => plainDislike(n) !== n).map((n) => n.text).join("; ")} saved without its dish`);
      return { ...c, needs: { ...c.needs, upsert: up.map(plainDislike) } };
    };
    const oneEntry = (c: Changes, h: Household): Changes => {
      const out = ontoSaved(c, h, samePerson);
      if (out !== c) d.log(`one entry: writes for ${samePerson.map((p) => p.join(" = ")).join(", ")} put where the entry is saved`);
      return out;
    };
    const asRead00 = { ...read.json, changes: oneEntry(attributeQuotes(ownWords(plain(read.json.changes)), said, ASSISTANT), known) };
    // An option keeps the family's own words: a quote found in no family line of these (the assistant's words, a paraphrase)
    // gives way to the shortest span naming the dish, else their one line, else none. Only what those words ask as one of the
    // meal's choices is an option, and that is settled before anything else uses the read's options (fix round 2: a wrong
    // option took the voice note's Friday need with it, then was refused itself).
    const optionQuote = (o: OptionAsked): string => {
      const from = quoteSource(o.quote, theirs, ASSISTANT);
      const span = from && from !== "assistant" ? null : dishSpan(o.quote, theirs, ASSISTANT, [o.dish]);
      return from && from !== "assistant" ? (quoteWords(from.text).includes(quoteWords(o.quote)) ? o.quote : from.text) : span ? span.text : theirs.length === 1 ? theirs[0].text : "";
    };
    const options = asRead00.options.map((o) => {
      const quote = optionQuote(o);
      if (quote !== o.quote) d.log(`option ${o.dish}: quote ${JSON.stringify(o.quote)} is not the family's words, kept as ${JSON.stringify(quote)}`);
      return { ...o, quote };
    }).filter((o) => {
      const ok = askedAsOption(o.quote) && known.routine.meals.some((m) => m.name.trim().toLowerCase() === o.meal.trim().toLowerCase());
      if (!ok) d.log(`option ${o.dish} (${o.meal}): their words ${JSON.stringify(o.quote)} ask for no option of a meal they have, not kept`);
      return ok;
    });
    // An option's own meal is not also changed this time (fix round 2: "Add this rice for Saturday lunch option" also changed
    // Saturday's meals as a this-time touch). Only a this-time or unclear touch at an accepted option's meal, on one of its
    // weekdays (any day for an option of any day), is dropped; every other touch of the message stays (fix round 3: "…, and no
    // paneer tonight" still changes tonight).
    const atOption = (t: { date: string; meal: string; keep?: string }) => t.keep !== "option" && t.keep !== "from_now" && options.some((o) =>
      o.meal.trim().toLowerCase() === t.meal.trim().toLowerCase()
      && (!o.weekdays.length || o.weekdays.some((w) => longDay(w) && longDay(w) === longDay(weekdayOf(t.date)))));
    const asRead0 = asRead00.touches.some(atOption) ? { ...asRead00, touches: asRead00.touches.filter((t) => !atOption(t)) } : asRead00;
    if (asRead0 !== asRead00) d.log("a touch at an option's own meal dropped: the line adds an option there");
    // This time, from now on, or asked (keep.ts): a need at the meal and weekday of a touch that is not "from now on" is never
    // saved; an unclear one is held back and asked about. A pending choice is settled by this reply: "Every …" saves its need.
    // "This time" on a meal not planned yet changes nothing now: a need there could be either, so it is asked (fix round 1,
    // "can we do paneer on Friday dinner" with only Saturday planned was saved as every Friday by the check).
    const keepTouches = asRead0.touches.map((t) => {
      const at = ahead.find((m) => looseKey(m) === looseKey(t));
      return { ...t, weekday: weekdayLong(t.date), dishes: at?.dishes ?? [], ...(!at && (t.keep ?? "this_time") === "this_time" ? { keep: "unclear" as const } : {}) };
    });
    const held = holdBack(asRead0.changes, keepTouches);
    if (held.dropped.length) d.log(`standing needs held back for this-time touches: ${held.dropped.map((n) => n.text).join("; ")}`);
    const pending = stored.setup.choice ?? null;
    const settled = pending && fresh.some((l) => l.who !== ASSISTANT) ? settleChoice(pending, fresh, asRead0) : null;
    // A weekday choice's day is in its "Every <weekday>" option; what goes with a dish has none (asked "every time").
    const pendingDay = pending && !pending.dish ? pending.options[1].replace(/^every\s+/i, "") : "";
    const pendingMeal = pending && Array.isArray(pending.need.meals) && pending.need.meals.length ? String(pending.need.meals[0]) : "";
    // An option goes on the dish list, never a need (keep.ts dropOptionNeeds): the read's and its check's alike.
    const unneeded = dropOptionNeeds(held.changes, options);
    if (unneeded.dropped.length) d.log(`needs for options dropped: ${unneeded.dropped.map((n) => n.text).join("; ")}`);
    let changes = unneeded.changes;
    // "Every …" saves the held need, unless this message's read already writes it: the same weekday need, or the same pairing.
    const alreadyThere = (n: NonNullable<NonNullable<Changes["needs"]>["upsert"]>[number]) =>
      pending!.dish ? samePairing(n, pending!.need) : needAt(n, pendingDay, pendingMeal || String(n.meals?.[0] ?? ""));
    if (pending && settled === "always" && !(changes.needs?.upsert ?? []).some(alreadyThere)) {
      changes = { ...changes, needs: { ...changes.needs, upsert: [...(changes.needs?.upsert ?? []), pending.need] } };
    }
    if (pending && settled) d.log(`choice "${pending.question}" settled: ${settled}`);
    // A choice answered "this time" is never saved standing in the same message by the read or its check (fix round 1: the
    // check wrote "every Friday" again as the choice was settled once, and both lines went).
    const notStanding = (c: Changes): Changes => {
      if (!pending || settled !== "once" || !c.needs?.upsert?.length) return c;
      const upsert = c.needs.upsert.filter((n) => (n.from && n.from === n.to) || !(pending.dish ? samePairing(n, pending.need) : needAt(n, pendingDay, pendingMeal || String(n.meals?.[0] ?? ""))));
      if (upsert.length < c.needs.upsert.length) d.log(`needs dropped: "${pending.question}" was answered this time only`);
      return upsert.length < c.needs.upsert.length ? { ...c, needs: { ...c.needs, upsert } } : c;
    };
    changes = notStanding(changes);
    // One meal for everyone, or back to a separate easy dish (the read's one_meal): saved on the routine by code, with the family's
    // own words (a quote found in no family line of these gives way to their one line), and never also as a need or a routine word.
    const oneMealRead = asRead0.oneMeal;
    const oneMealQuote = (() => {
      if (!oneMealRead) return { quote: "", by: null as string | null };
      const from = quoteSource(oneMealRead.quote, theirs, ASSISTANT);
      if (from && from !== "assistant") return { quote: quoteWords(from.text).includes(quoteWords(oneMealRead.quote)) ? oneMealRead.quote : from.text, by: from.who === "Family" ? null : from.who };
      return theirs.length === 1 ? { quote: theirs[0].text, by: theirs[0].who === "Family" ? null : theirs[0].who } : { quote: "", by: oneMealRead.by };
    })();
    const noOneMealNeeds = (c: Changes): Changes => {
      if (!oneMealRead) return c;
      let out = c;
      for (const q of new Set([oneMealRead.quote, oneMealQuote.quote])) {
        const x = dropOneMealNeeds(out, q);
        if (x.dropped.length) d.log(`one meal for everyone is kept on the routine, not as: ${x.dropped.join("; ")}`);
        out = x.changes;
      }
      return out;
    };
    if (oneMealRead) {
      changes = noOneMealNeeds(changes);
      changes = { ...changes, routine: { ...changes.routine, oneMeal: { on: oneMealRead.on, said: { quote: oneMealQuote.quote, by: oneMealQuote.by } } } };
      d.log(`one meal for everyone: ${oneMealRead.on ? "on" : "off"} (${JSON.stringify(oneMealQuote.quote)})`);
    }
    // "Just this <weekday>" for a meal that was not planned when asked: the need holds on that one day only (from and to).
    if (pending && settled === "once" && pending.date && !pending.dish) {
      const { id: _id, ...need } = pending.need;
      changes = { ...changes, needs: { ...changes.needs, upsert: [...(changes.needs?.upsert ?? []), { ...need, text: `${String(need.text ?? "").trim()} (on ${pending.date} only)`, from: pending.date, to: pending.date }] } };
    }
    // They asked what is saved: code lists it (savedRules), so no answer about the plan is worded for it.
    const rulesAsked = asRead0.rulesAsked;
    // A restart ("lets start the meal planning from start") takes nothing away (final review C1: ~30 needs went, a hard "No eggs"
    // among them): every removal of the read and of its check is dropped, upserts stay. Nothing is planned on that turn either:
    // the first plan comes after the review.
    const restart = asRead0.setupRestart;
    /** After the first plan (owner 19 Dec): the answer is facts for the Butler's own words (`facts`), never plan text to send. */
    const dynamic = !restart && afterFirstPlan(stored.setup);
    const found: PlanFacts = {};
    const note = (line: string) => { if (line && !(found.notes ?? []).includes(line)) found.notes = [...(found.notes ?? []), line]; };
    const keepAll = (c: Changes, whose: string): Changes => {
      if (!restart) return c;
      const x = withoutRemovals(c);
      if (x.dropped) d.log(`setup restart: ${x.dropped} removal${x.dropped > 1 ? "s" : ""} in the ${whose} dropped, nothing saved is taken away`);
      return x.changes;
    };
    changes = keepAll(changes, "read");
    const r = { ...asRead0, changes, ...(rulesAsked || restart ? { planQuestion: null, planMeals: [], planWhy: false } : {}),
      ...(restart ? { planRange: null, touches: [] } : {}) };
    // The read alone is saved (owner, 11 Dec: a second model call checking it never agrees with it exactly, and its rewrites
    // lost meals the read had right; the reply says back the meals as saved instead).
    // A where item the read added for a person's meal replaces a saved one that says something else (guard.ts): code decides.
    const read0 = applyChanges(known, r.changes, today);
    const household = applyChanges(read0, keepWhatWasSaid(known, read0, {}, d.log), today);
    const asked1 = held.held;
    // What goes with a dish is asked as "every time <dish> is made"; anything else as "every <weekday>". A meal not planned
    // when asked keeps its date, so "Just this <weekday>" holds on that day.
    const choice: PendingChoice | null = asked1
      ? { ...(asked1.dish ? { ...pairingChoice(asked1.weekday, asked1.dish), dish: asked1.dish } : { question: choiceQuestion(asked1.weekday), options: choiceFor(asked1.touch, asked1.weekday),
          ...(ahead.some((m) => looseKey(m) === looseKey(asked1.touch)) ? {} : { date: asked1.touch.date }) }),
        need: asked1.need, asked: new Date().toISOString() }
      : settled ? null : pending;
    const now = new Date().toISOString();
    // A handed-out question closes only on a reply that answers it (answersAsk): lines about something else leave it open.
    const answering = answersAsk(r);
    if (!answering && (stored.setup.handedOut ?? []).length) d.log(`not an answer: ${stored.setup.handedOut!.join(", ")} stay open`);
    // An ask of the Butler's in the same words as its last one is no new line without an id: it still shows it was asked now.
    const withAsks = [...fresh, ...lines.filter((l) => l.who === ASSISTANT && !fresh.includes(l))];
    const closing = closeHandedOut(repliedTo, withAsks, answering, r), handed = { ...closing, open: [...closing.open, ...late] };
    const counted = countAsks(repliedTo, withAsks, r.asked), askCount = { ...counted, asks: { ...lateAsks, ...counted.asks } };
    const offer = offerAnswer(stored.setup, fresh, r);
    // Feedback on the first plan is only what is about the plan (owner, 8 Dec: a snack question for the movies counted, and
    // the grocery question never went): a change to a planned meal, a yes to the plan, a question about it, how a dish went.
    const aboutPlan = planFeedback(r);
    if (ahead.length && stored.setup.firstPlan && !stored.setup.feedbackAt && !aboutPlan) d.log("not about the plan: no feedback on the first plan");
    // Who is who for the grocery accounts (the spouse once seen, the caller's person), then: a planning adult asked to connect
    // their own account answers it with their next line, whatever it says; so does whoever closes the home's first offer.
    const noted = noteSpeakers(stored, fresh, opts.by);
    const withSpeakers: Stored = noted ? { ...stored, setup: { ...stored.setup, grocery: noted } } : stored;
    const grocery = answerOffers(withSpeakers, fresh, handed.closed.includes("connectLater")) ?? noted;
    const next: Stored = {
      household,
      setup: {
        ...stored.setup,
        // "Anything special?" is closed only by a reply after it was asked, never by a read that thinks
        // the lines covered it: the first plan never goes before it is asked.
        // A meal skipped now ("leave breakfast") is no longer answered, so the skip holds (skippedMealsOf).
        answered: [...new Set([...stored.setup.answered, ...r.answered.filter((id) => id !== SPECIAL_ID && !d.ownQuestions.is(id)), ...(r.setupRestart ? [] : handed.closed.filter((id) => !isOwnQuestionId(id)))])]
          .filter((id) => !(id in MEAL_QUESTIONS && r.skipped.includes(id) && !r.answered.includes(id))),
        handedOut: handed.open,
        handedAt: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAt?.[id] ? [[id, stored.setup.handedAt[id]]] : []))),
        handedAsk: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAsk?.[id] ? [[id, stored.setup.handedAsk[id]]] : []))),
        // A skip stands until the same question is answered (a skipped meal they now ask to have planned).
        skipped: [...new Set([...stored.setup.skipped, ...r.skipped.filter((id) => id !== SPECIAL_ID && !d.ownQuestions.is(id))])].filter((id) => !r.answered.includes(id) || r.skipped.includes(id)),
        // A skipped question is never asked again in part either.
        recall: { ...stored.setup.recall, ...Object.fromEntries(r.partly.filter((p) => !r.answered.includes(p.id) && !r.skipped.includes(p.id) && !stored.setup.skipped.includes(p.id)).map((p) => [p.id, p.ask])) },
        // Before the first plan a question of the planner's stays open until a family reply after it was sent closes it
        // (OWN_QUESTION_ID); after it, any read closes them, as before.
        questions: [...stored.setup.questions.map((q) => (q.closed || (!stored.setup.firstPlan && !handed.closed.includes(ownQuestionId(q.text)))
          ? q : { ...q, closed: now })).slice(-QUESTIONS_KEPT)],
        read: readKeys,
        chat: [...stored.setup.chat, ...fresh.map((l) => ({ ...l, at: now }))].slice(-CHAT_KEPT),
        // Feedback is on the first plan only: a quick plan during the setup questions is not it.
        feedbackAt: ahead.length && stored.setup.firstPlan && aboutPlan ? now : stored.setup.feedbackAt ?? null,
        settledAt: ahead.length && stored.setup.firstPlan && r.planOk ? now : stored.setup.settledAt ?? null,
        offer: offer.offer,
        paused: offer.paused,
        // The review handed out after a restart is closed by their reply, and is no answered question.
        review: handed.closed.includes(REVIEW_ID) ? null : stored.setup.review ?? null,
        choice,
        // A list of saved rules is open only until the next line (listed again below when they asked for it now).
        rules: null,
        ...(grocery ? { grocery } : {}),
      },
    };
    next.setup.answered = next.setup.answered.filter((id) => id !== REVIEW_ID);
    // A question asked MAX_ASKS times that this read did not answer is closed, and the flow moves on (setup.ts MAX_ASKS).
    next.setup = capAsks({ ...next.setup, asks: askCount.asks }, askCount.capped, now);
    // The planner's own questions their lines answer, by the read: closed whether or not the agent said it asked them.
    const repliedAt = Math.max(...theirs.map((l) => flockTime(l) ?? Date.parse(now)));
    next.setup = d.ownQuestions.answered(next, [...r.answered, ...r.skipped].filter(d.ownQuestions.is), theirs, new Date(repliedAt).toISOString(), opts.by);
    // They asked to do the setup again: reopened here, after the above, so a closed offer or handed-out question never undoes it.
    if (r.setupRestart) next.setup = restartSetup(next.setup, now);
    d.households.save(next, opts.by);
    // A skipped meal is not planned until they ask for it: what an earlier plan (a quick one before the skip) holds for it
    // from today on is taken off, so no reply or page shows it; past days stay as history.
    const skippedMeals = skippedMealsOf(next.setup);
    if (skippedMeals.length && d.plans.removeMeals(skippedMeals, today, "app")) ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    if (r.ratings.length) d.rateDishes(r.ratings, today, opts.by);
    // Each option goes on the dish list; its line is worded from what was kept, one per weekday ("Added to your Saturday lunch
    // options."), never claimed when it was not kept.
    // An option is only for a meal the household has (by its saved name), and its words are the family's own: a quote found in
    // no family line of these (the assistant's words, a paraphrase) gives way to their one line, else no words are kept.
    const optionLines: string[] = [];
    for (const o of options) {
      const slot = household.routine.meals.find((m) => m.name.trim().toLowerCase() === o.meal.trim().toLowerCase());
      if (!slot) { d.log(`option ${o.dish}: the household has no meal "${o.meal}", not kept`); continue; }
      const quote = o.quote;
      const saved = d.addOption?.({ ...o, meal: slot.name, quote }, opts.by) ?? null;
      if (!saved) { d.log(`option ${o.dish} (${o.meal}) not kept`); continue; }
      // The line is worded from the row as saved: an option for any day stays any day, whatever days were said now.
      const days = saved.weekdays.map(longDay).filter(Boolean);
      for (const weekday of days.length ? [...new Set(days)] : [""]) optionLines.push(keepLine({ keep: "option", weekday, meal: saved.meal }));
    }
    if (r.newDishesPerWeek !== null) d.setNewDishesPerWeek(r.newDishesPerWeek);
    // What a dish has in it, or not, as they said it: kept on the dish with their own words (a quote found in no family line of
    // these gives way to their one line), said in code's words from what was kept. No meal is planned for it now: a break it
    // shows is revised the next time that meal is planned.
    const contentsLines: string[] = [];
    for (const c of r.contents ?? []) {
      const from = quoteSource(c.quote, theirs, ASSISTANT);
      const own = from && from !== "assistant" ? { quote: quoteWords(from.text).includes(quoteWords(c.quote)) ? c.quote : from.text, by: from.who === "Family" ? null : from.who }
        : theirs.length === 1 ? { quote: theirs[0].text, by: theirs[0].who === "Family" ? null : theirs[0].who } : { quote: "", by: c.by };
      const saved = d.setContents?.({ ...c, ...own }, opts.by) ?? null;
      if (!saved) { d.log(`contents of ${c.dish} not kept`); continue; }
      d.log(`contents of ${saved.name}: has ${JSON.stringify(saved.has)}, not ${JSON.stringify(saved.not)} (${JSON.stringify(own.quote)})`);
      const line = contentsLine(saved.name, saved.has, saved.not);
      if (line && !contentsLines.includes(line)) contentsLines.push(line);
    }
    // Prep habits and a dish's own prep, as they said them (owner, 11 Dec): kept (newest wins), said in code's words.
    for (const h of r.prepHabits ?? []) {
      if (!d.setPrepHabit) break;
      d.setPrepHabit({ kind: h.kind, item: h.item, value: h.value, quote: h.quote || null, at: now, from: "chat" }, opts.by);
      const line = prepHabitLine(h.kind, h.item, h.value);
      if (!contentsLines.includes(line)) contentsLines.push(line);
    }
    d.log(`read: ${JSON.stringify({ saved: r.saved, touches: r.touches, answered: r.answered, partly: r.partly, question: r.question, planQuestion: r.planQuestion, cannot: r.cannot })}`);
    d.log(`read changes: ${JSON.stringify(r.changes).slice(0, 6000)}`);
    const applied = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.id ?? l.text);
    const asking = !!choice && choice !== pending;
    const base = { ok: true as const, saved: r.saved, ...(r.cannot?.length ? { cannot: r.cannot } : {}), feedback: hadPlan && aboutPlan, ...(asking ? { options: choice!.options } : {}), question: asking ? choice!.question : r.question, changed: [] as string[], meals: [] as { date: string; slot: string }[], message: null as string | null, then: undefined as string[] | undefined, applied, trace };
    // The needs this message saved, changed or removed (the read's and the check's alike, new ones by their saved ids).
    const changedNeeds = changedNeedIds(known, household, r.changes);
    // The household as saved differs from before this message (tree, needs, routine, slots, cooks, words): the generic path below.
    const householdChanged = JSON.stringify([known.tree, known.routine]) !== JSON.stringify([household.tree, household.routine]);
    // An option touch plans its meal again only to bring in a due option it does not have yet (withOptions); otherwise the
    // option is on the dish list and the meal stays as it is.
    const has = (t: Target) => { const m = ahead.find((x) => mealKey(x) === mealKey(t)); return !!m && (t.options ?? []).some((o) => m.dishes.some((x) => dishKey(x) === dishKey(o))); };
    const lockedNow = lockedOf(ahead, today);
    const optionTargets = withOptions(r.touches.filter((t) => t.keep === "option" && ahead.some((m) => mealKey(m) === mealKey(t)) && !lockedNow.has(mealKey(t)))
      .map((t) => ({ date: t.date, meal: t.meal })), ahead).filter((t) => t.options?.length && !has(t));
    /** The setup's first plan is out and not yet OK'd, its week not over (owner, 10 Dec): a change to it shows the first plan's
     *  days again, closed by FIRST_PLAN_CLOSE; only an OK plans (or, once the top-up planned them, shows) the rest of the week.
     *  Open even when the rolling top-up has planned the rest of its week already (owner, 15 Dec). */
    const firstOpen = !restart && !r.planOk && firstPlanOpen(next.setup, today);
    // Butler-driven plan updates (owner, 10 Dec; owed.ts): with a plan ahead and the setup week planned, a change is saved here
    // and what the plan owes for it is recorded; update_plan re-plans it. A question about the plan or days asked for first
    // re-plan whatever is owed, then answer from the plan. The setup's own plans (the open first plan, the OK, the rest of the
    // setup week) are made here as before.
    const direct = !!r.planQuestion || !!rangeAsked(r.planRange, today);
    const owing = !restart && ahead.length > 0 && !direct && !r.planOk && !firstOpen && !restOfSetupWeek(next, today);
    /** The owed meals this message adds: its touches (not options), with what they asked there. */
    let owedTouches: Touch[] = [];
    let owedFits = false;
    /** The owed entry this message added (its seq): update_plan's answer carries what this message kept (keptOwed). */
    let owedSeq: number | null = null;
    if (owing) {
      const locked = lockedOf(ahead, today);
      const familyLines = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text);
      const inRange = r.touches.filter((t) => t.keep !== "option" && ahead.some((m) => mealKey(m) === mealKey(t)) && !locked.has(mealKey(t)));
      owedTouches = groundedRemovals(familyLines, oneMealTouches(familyLines, inRange));
      const scope = householdChanged ? changeScope(known, household, ahead.map(asPlanned)) : { meals: new Set<string>(), who: new Set<string>() };
      // A change about no planned meal leaves the plan fitting it, as on the generic path.
      owedFits = householdChanged && !owedTouches.length && !scope.meals.size;
      // No "Saved for this <day> only." goes with it (owner 18 Dec): update_plan's message says what the meal became.
      const targets: OwedTarget[] = owedTouches.map((t) => ({ date: t.date, meal: t.meal, ...(t.want ? { want: t.want } : {}), ...(t.remove?.length ? { remove: t.remove } : {}) }));
      if (targets.length || scope.meals.size) {
        const owedAfter = addOwed(d.households.owed(), { targets, meals: [...scope.meals], who: [...scope.who], needs: scope.meals.size ? [...changedNeeds] : [] });
        d.households.setOwed(owedAfter, "app");
        owedSeq = owedAfter.seq;
        d.log(`owed: ${targets.map(mealKey).join(", ") || "no meal asked"}; ${scope.meals.size} meal${scope.meals.size === 1 ? "" : "s"} a rule is about`);
      }
      // What they asked stays on the meal (owner 8 Dec): the re-plan of it keeps it, until they ask something else there.
      d.plans.saveAsked(owedTouches.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
    } else if (direct && ahead.length && isOwed(d.households.owed())) {
      // The fallback: the Butler never called update_plan; what is owed is planned before the plan is shown.
      const done = await updatePlan();
      d.log(done.ok ? `owed re-planned before the answer: ${done.changed.length} meal${done.changed.length === 1 ? "" : "s"} changed` : "owed re-plan before the answer failed: kept owed");
      ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    }
    const toPlan = !restart && !owing && (r.touches.some((t) => t.keep !== "option") || optionTargets.length > 0 || changesAnything(r.changes, known));
    const talk: Talk = { asked: fresh.map((l) => `${l.who}: ${l.text}`), understood: r.saved, planQuestion: r.planQuestion, readQuestion: r.question };
    const { tree, slots } = view(next);
    /** `whole`: the whole plan is shown, so the Week page link goes with it (owner, 8 Dec); else no link. */
    const text = (title: string, meals: PlannedMeal[], words: { message: string; question: string | null }, whole: boolean) =>
      messageText({ title, meals: whole ? weekFrom(meals, today) : meals, tree, slots, words: words.message, question: words.question, link: whole && !pageLink ? d.link(mondayOf(today)) : null, weekLink: pageLink ? null : d.link(mondayOf(today)) }).replace(/^\n+/, "");
    /** Set when this turn plans the rest of the setup week: the Week page link then goes as its own message after this one. */
    let pageLink: string | null = null;
    type Words = { message: string; question: string | null };
    let out = base;
    let lastWords: Words | null = null;
    let steps = 0;
    let changedAny = false;
    let rangeRan = false;
    /** What step 1 answered to a question about the plan: kept in the joined message, as later steps' words are made without it. */
    let answer = "";
    /** The one plain line per request that says what was kept, worded here (keep.ts), never by the model. */
    const keepLines: string[] = [...new Set([...optionLines, ...contentsLines])];
    /** A scope-only line ("Saved for this Friday only.") with the facts it is about, for the Butler's `kept`. */
    const scoped = new Map<string, string[]>();
    /** Each "Changed this <weekday> only." line with its meal and that meal's dishes (before and after). */
    const touchesSaid: { line: string; meal: string; dishes: string[] }[] = [];
    /** What a later step planned joins the turn's changed meals; its message stands until the turn's one message is made. */
    const absorb = (o: typeof base, p: { message: string; words: Words; planned: PlannedMeal[] }) => ({ ...o, message: p.message, question: o.question ?? p.words.question,
      changed: [...o.changed, ...p.planned.map(mealLine)], meals: [...o.meals, ...p.planned.map((m) => ({ date: m.date, slot: m.meal }))] });
    /** Set when this turn changed the open first plan: its days are shown again, closed by FIRST_PLAN_CLOSE. */
    let firstAgain = false;
    /** The generic path (owner, 10 Dec) ran and nothing had to change: "The plan already fits that." after the saved lines. */
    let recheckFits = false;
    let recheckRan = false;
    // Step 1, a touch change (or a question about the plan): fix the meals asked for, or answer from the whole plan.
    if ((toPlan || r.planQuestion) && ahead.length) {
      if (!toPlan) {
        // Only a question about the plan: shown with the answer, and given to its words, are only the meals it is about ("what's
        // for dinner tonight?": tonight's dinner), the whole plan only when it is about the plan or the week. "Why is this in the
        // plan?" is answered with where it came from (from the whole plan), never with the plan sent again.
        const all = planAhead(next, today);
        const shown = r.planWhy ? all : askedMeals(all, r.planMeals);
        if (dynamic) {
          // After the first plan the Butler answers it from the meals (owner 19 Dec): no reply call. The meals it is about, or the
          // days ahead and the Week page link when it is about the whole plan; a "why" gets who said each rule.
          if (r.planWhy) found.sources = sourcesText(next.household);
          else if (wholePlanShown(shown, all)) { found.meals = mealFacts(weekFrom(all, today), tree, slots); found.week_link = d.link(mondayOf(today)); }
          else found.meals = mealFacts(shown, tree, slots);
        }
        const words = dynamic ? { message: "", question: talk.readQuestion } : await replyWords(next, talk, [], shown, all, [], trace);
        out = { ...base, question: words.question, message: r.planWhy ? [words.message, words.question].filter(Boolean).join("\n\n") : text("", shown, words, wholePlanShown(shown, all)) };
        lastWords = words;
        answer = words.message;
      } else {
        const locked = lockedOf(ahead, today);
        const inRange = (t: Touch) => ahead.some((m) => mealKey(m) === mealKey(t)) && !locked.has(mealKey(t));
        // A one-meal ask ("curd rice for Aarav for dinner", no day said) changes that one meal: the next one ahead.
        const familyLines = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text);
        const asRead = oneMealTouches(familyLines, r.touches.filter(inRange));
        // A removal is only what their own words take off.
        const touches = groundedRemovals(familyLines, asRead);
        touches.forEach((t, n) => { const gone = (asRead[n].remove ?? []).filter((x) => !(t.remove ?? []).includes(x)); if (gone.length) d.log(`removals not in their words dropped at ${mealKey(t)}: ${gone.join(", ")}`); });
        if (touches.length < r.touches.filter(inRange).length) d.log(`one meal asked: only ${mealKey(touches[0])} is changed`);
        // An option touch is no ask for this meal: the option is on the dish list, and the meal is planned again only to bring a
        // due option in that it does not have yet (withOptions); its words are never kept as an ask there.
        const asks = touches.filter((t) => t.keep !== "option");
        const targets: Target[] = [...asks.map((t) => ({ date: t.date, meal: t.meal, want: t.want, ...(t.remove?.length ? { remove: t.remove } : {}) })), ...optionTargets];
        // What they took off: only dishes the meal had (a removal of a dish it never had is no change, and nothing is claimed).
        const removed = touches.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(ahead.map(asPlanned).find((m) => mealKey(m) === mealKey(t)), dish).length)
          .map((dish) => ({ meal: mealKey(t), dish })));
        // Shown after a change: each changed day in full (and the meals a question beside it names), the whole plan when most
        // of it changed or they asked to see it (changeShown); the words are given the same meals. A day whose meal the change
        // dropped or emptied (a box) is a changed day too (owner, 10 Dec).
        const before = ahead.map(asPlanned);
        let dropped = new Set<string>();
        // The generic path (owner, 10 Dec): the household changed and no meal was asked (no touch, no option to bring in, no
        // question about the plan): the meals ahead are checked against it as it is now, and only those that no longer fit are
        // planned again; never a locked meal, nor one of today's less than FIRST_PLAN_LEAD_HOURS away. A message with touches is
        // not checked again beyond them (the specific path stays).
        // Only the meals the change is about are checked, and only on what was just saved (loop.ts changeScope).
        const scope = changeScope(known, household, before);
        const recheck = householdChanged && !targets.length && !r.planQuestion && scope.meals.size > 0;
        if (recheck) d.log("household changed: the plan ahead is checked against it");
        const done = await planAndReply({ stored: next, range: ahead, start: today, targets, talk, trace, newPlan: false, shown: () => planAhead(next, today), changedNeeds,
          ...(recheck ? { recheck: { locked: lockedSoon(ahead, today, d.time?.(), next.household.routine.meals), ...scope } } : {}),
          pick: (changed, all) => {
            dropped = changedDates(before, all);
            return wholeDays(all, changeShown(all, changed, r), new Set([...changed.map((m) => m.date), ...dropped]));
          } });
        if (!done.ok) { d.log(`plan after a message failed: ${done.code}`); keepQuestion(base.question, now); return base; }
        // The reply only claims what the saved plates show: a removal it names that is still on a plate words it from the rows.
        const claims = unsavedClaims(done.words.message, removed, planAhead(next, today));
        if (claims.length) {
          d.log(`reply claimed ${andList(claims)} off, but the saved rows still hold ${claims.length > 1 ? "them" : "it"}: words built from the rows`);
          done.words = { ...done.words, message: rowsWords(done.changed, removed) };
        }
        // What they asked stays on the meal (owner 8 Dec): a later plan of it keeps it, until they ask something else there.
        d.plans.saveAsked(asks.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
        const updated = done.changed.length > 0 || dropped.size > 0;
        const whole = updated || !!r.planQuestion;
        // Nothing changed but a removal they asked for is still on the rows: they are told so, from the rows (never silence).
        const kept = removed.filter((x) => removedFrom(planAhead(next, today).find((m) => mealKey(m) === x.meal), x.dish).length);
        if (!whole && kept.length && !claims.length) {
          d.log(`nothing changed and ${andList(kept.map((x) => x.dish))} still on the rows: words built from the rows`);
          done.words = { ...done.words, message: rowsWords([], removed) };
        }
        const honest = !whole && kept.length > 0;
        changedAny = updated;
        recheckRan = recheck;
        // Nothing had to change: no revise was needed (one tried and not kept claims no fit).
        // A change about no planned meal leaves the plan fitting it, with no check at all.
        recheckFits = (recheck && !updated && !done.trace.includes("revise")) || (householdChanged && !targets.length && !r.planQuestion && !scope.meals.size);
        if (recheck) d.log(updated ? `household change: ${done.changed.map(mealKey).join(", ") || "a meal dropped"} planned again` : recheckFits ? "household change: the plan already fits" : "household change: a meal fails, no better one kept");
        // A change to the open first plan: its days again, in full and as it was sent (its title, no words of the reply's, no
        // question, no link), closed by FIRST_PLAN_CLOSE below (owner, 10 Dec).
        firstAgain = firstOpen && (updated || asks.length > 0);
        const message = firstAgain ? firstPlanAgain(next, honest ? done.words.message : "")
          : whole || done.words.question || honest ? text(updated ? "Updated the plan:" : "", done.shown, done.words, wholePlanShown(done.shown, planAhead(next, today))) : null;
        for (const t of touches) {
          const weekday = weekdayLong(t.date);
          // A touch whose standing need is asked about (held: unclear, or what goes with its dish) says nothing until they answer.
          const asked = !!asked1 && mealKey(asked1.touch) === mealKey(t);
          const keep = asked ? "unclear" : t.keep === "unclear" ? "this_time" : t.keep ?? "this_time";
          // "Changed this Saturday only" only when the meal changed. "Saved: every …" is worded below from the needs saved; an
          // option is worded where it is saved (Task 7), an unclear one is asked about instead.
          const line = keep === "this_time" ? (done.changed.some((m) => mealKey(m) === mealKey(t)) ? keepLine({ keep, weekday, meal: t.meal }) : "")
            : "";
          if (line && !keepLines.includes(line)) keepLines.push(line);
          if (line) touchesSaid.push({ line, meal: t.meal, dishes: [...(ahead.find((m) => mealKey(m) === mealKey(t))?.dishes ?? []), ...(done.changed.find((m) => mealKey(m) === mealKey(t))?.dishes ?? [])] });
        }
        out = { ...base, question: firstAgain ? null : done.words.question, changed: done.changed.map(mealLine), meals: done.changed.map((m) => ({ date: m.date, slot: m.meal })), message };
        if (dynamic) {
          // After the first plan (owner 19 Dec): what changed, as facts; the days ahead and the Week page link only when the whole
          // plan is the subject (most of it changed, or they asked to see it: changeShown). A removal still on a plate is said from
          // the rows. The reply's words are never sent: only its question (a clash, or a dish that needs the night before) goes, as
          // `confirm`, with its words beside it as the reason.
          const after = planAhead(next, today);
          const moved = changedMeals(before, after, tree);
          if (moved.length) found.changed = mealFacts(moved, tree, slots);
          if ((moved.length > 0 || !!r.planQuestion) && wholePlanShown(done.shown, after)) { found.meals = mealFacts(weekFrom(after, today), tree, slots); found.week_link = d.link(mondayOf(today)); }
          else if (r.planQuestion && r.planMeals.length) found.meals = mealFacts(askedMeals(after, r.planMeals), tree, slots);
          const still = removed.filter((x) => removedFrom(after.find((m) => mealKey(m) === x.meal), x.dish).length);
          if (still.length) note(rowsWords([], still));
          if (out.question && done.words.message && !claims.length && !honest) note(done.words.message);
        }
        lastWords = done.words;
        if (r.planQuestion) answer = done.words.message;
      }
      steps++;
    }
    // An owed one-time meal change (owner 18 Dec): no line of its own; what the meal becomes is update_plan's message, and the
    // Butler is given what was asked there and its scope ("for this Tuesday only") with update_plan's answer (keptOwed).
    const owedFacts: string[] = [];
    for (const t of owedTouches) {
      if (asked1 && mealKey(asked1.touch) === mealKey(t)) continue;
      // A meal that follows a lasting rule is said by that rule's own fact (live 10 Dec: "<child> doesn't like <dish>" was said
      // "for this Sunday only").
      if ((t.keep ?? "this_time") !== "this_time" && t.keep !== "unclear") continue;
      const weekday = weekdayLong(t.date);
      const what = [t.want?.trim(), ...(t.remove ?? []).map((x) => `no ${x}`)].filter(Boolean).join(", ");
      owedFacts.push(`${weekday} ${t.meal.toLowerCase()}${what ? `: ${what}` : " changed"}, for this ${weekday} only`);
    }
    if (owedFits) recheckFits = true;
    // Step 2: once they have OK'd the setup's first plan, the rest of its week is planned here, in this same call (owner, 10 Dec).
    // A change to the first plan is no OK: it shows the first plan again (step 1) and plans nothing more. A household that OK'd
    // it with days still open is retried on a later turn: one that changes the plan, or one that changes nothing and asks
    // nothing about it. Only the slot-days with no saved plan are planned. A line that is no answer to the plan (a routine word,
    // a question) plans nothing more.
    const answeredPlan = r.planOk || (!!next.setup.settledAt
      && (changedAny || r.touches.some((t) => t.keep !== "option") || (!toPlan && !r.planQuestion)));
    const rest = !restart && answeredPlan ? restOfSetupWeek(next, today) : null;
    if (rest) {
      const planned = await rangeRun(rest.from, rest.days, { fillOnly: true, talk, noLink: true, dynamic });
      if (planned.ok) { pageLink = d.link(mondayOf(next.setup.firstPlan!.from)); steps++; lastWords = planned.words; out = absorb(out, planned); }
      else if (!steps && planned.code !== "nothing_to_fill") out = { ...out, message: planned.say };
      // After the first plan (owner 19 Dec): the rest of the week is a fact and the Week page link, never its days listed.
      if (dynamic && planned.ok) { note(restPlanned(planned.from, planned.to)); found.week_link = pageLink!; }
      else if (dynamic && !steps && !planned.ok && planned.code !== "nothing_to_fill") found.failed = planned.say;
    } else if (!restart && r.planOk && !stored.setup.settledAt && next.setup.firstPlan) {
      // The rolling top-up planned the rest of the setup week before their first OK (owner, 15 Dec): nothing is planned again;
      // those days, as saved from today on, are shown as the rest of the week would be, and the Week page line follows.
      const fp = next.setup.firstPlan;
      const after = addDays(fp.to, 1);
      const restDays = inOrder(next, d.plans.list(after > today ? after : today, addDays(fp.from, SETUP_WEEK_DAYS - 1)));
      if (restDays.length) {
        const dates = restDays.map((m) => m.date);
        pageLink = d.link(mondayOf(fp.from));
        steps++;
        out = { ...out, message: `${REST_ALREADY_PLANNED}\n\n${messageText({ title: rangeTitle(dates[0], dates[dates.length - 1]), meals: restDays, ...view(next), words: null, link: null })}` };
        if (dynamic) { note(restPlanned(dates[0], dates[dates.length - 1])); found.week_link = pageLink; }
        d.log(`first plan OK'd: the rest of its week was planned already (${dates[0]} to ${dates[dates.length - 1]}), shown`);
      }
    }
    // Step 3: the days they asked for, only where nothing is planned yet.
    // The ask that opened the setup ("sort out our meals for the week", the first lines ever told, nothing answered yet) is
    // answered by the first question, never by a quick plan (journey 17 Dec: it planned the week before asking anything).
    const opening = !stored.setup.chat.length && !stored.setup.answered.length && !stored.setup.skipped.length && !r.answered.length;
    const opened = rangeAsked(r.planRange, today);
    const quickOpen = !!opened && !!(await d.interviewOpen?.(d.households.load()));
    if (opening && quickOpen) d.log("the setup's opening ask: no quick plan, the first question is asked");
    const asked = opening && quickOpen ? null : opened;
    // Days asked for during the setup questions are a quick answer: never the first plan, and the message offers to go on.
    const quick = !!asked && quickOpen;
    if (asked) {
      const planned = await rangeRun(asked.from, asked.days, { fillOnly: true, talk, quick, dynamic: dynamic && !quick });
      if (planned.ok) { steps++; rangeRan = true; lastWords = planned.words; out = absorb(out, planned); }
      else if (!steps && planned.code !== "nothing_to_fill") out = { ...out, message: planned.say };
      // After the first plan (owner 19 Dec): the days they asked for, as facts, with the Week page link.
      if (dynamic && !quick && planned.ok) { found.meals = mealFacts(planned.shown, tree, slots); found.week_link = d.link(mondayOf(planned.from)); }
      else if (dynamic && !quick && !steps && !planned.ok && planned.code !== "nothing_to_fill") found.failed = planned.say;
    }
    // More than one step, or an asked range, is one message: the whole plan from today, in the last step's words (a question an
    // earlier step asked stays when the last has none).
    if ((steps > 1 || rangeRan) && lastWords && !(dynamic && !quick)) {
      const question = lastWords.question ?? out.question;
      // The whole plan from today goes with the link; a quick plan during the setup questions is no week plan and goes without.
      out = { ...out, question, message: text(changedAny ? "Updated the plan:" : "", planAhead(next, today), { message: [answer, lastWords.message].filter((w, n, all) => w && all.indexOf(w) === n).join("\n\n"), question }, !quick) };
    }
    if (quick && rangeRan && out.message) {
      out = { ...out, question: null, message: `${out.message}\n\n${SETUP_OFFER}` };
      offerSent();
    }
    // Each standing need this message saved for one weekday (as saved, after the check; a choice answered "Every …" too) is said
    // in one line, worded from the saved need: while a plan is out, or when it answers the choice.
    // What goes with a dish (a need with when, no weekday) is said as "Saved: whenever <dish> is made, …", the dish by
    // the name it is planned or kept under and a person by code's word for them (keep.ts pairingLine).
    // Every other need saved, changed or removed is said too, worded from the saved need (fix round 1: "Aarav doesn't like the
    // bottle gourd" was saved and never said): while a plan is out, after the setup's first plan, or when a choice was answered.
    if (hadPlan || settled || stored.setup.firstPlan) {
      const dishNames = [...ahead.flatMap((m) => m.dishes), ...(d.options?.() ?? []).map((o) => o.name)];
      // A person is worded as whoever said the need meant them (its said.by, as plan.ts goesWith reads it), not as whoever
      // answered the choice: Manish's "Appa" stays Manish's father when Lata taps "Every time".
      const last = [...theirs].reverse()[0];
      const lastSpeaker = last ? speakerRelation(household.tree, { name: last.who, relation: last.relation }) : "";
      const saidBy = (n: { said?: { by?: string | null } }) => {
        const by = n.said?.by;
        const line = by ? [...fresh, ...stored.setup.chat].reverse().find((l) => l.who === by && l.relation) : undefined;
        return by ? speakerRelation(household.tree, { name: by, relation: line?.relation }) : lastSpeaker;
      };
      // One meal for everyone, or back to the default: said only when it changed, in code's words.
      const oneMeal = oneMealLine(!!known.routine.oneMeal, !!household.routine.oneMeal);
      if (oneMeal) keepLines.push(oneMeal);
      const savedNow = allNeeds(household).filter((x) => changedNeeds.has(x.id));
      // Said only when it is about these lines: a need new now, or one whose words are a family line's of this message (fix
      // round 2: an old need the check sent back reshaped was told as saved). A dated need left by a choice settled "this
      // time" by an unrelated line is kept, and said only when they picked "Just this <weekday>".
      const lineWords = theirs.map((l) => ` ${quoteWords(l.text)} `);
      const aboutThese = (n: Need) => { const q = quoteWords(String(n.said?.quote ?? "")); return !!q && lineWords.some((w) => w.includes(` ${q} `)); };
      const pickedOnce = !!pending && theirs.some((l) => l.text.trim().toLowerCase().startsWith(pending.options[0].trim().toLowerCase()));
      const datedByChoice = (n: Need) => !!pending?.date && n.from === pending.date && n.to === pending.date && n.text.endsWith(`(on ${pending.date} only)`);
      const isNew = (n: Need) => !allNeeds(known).some((x) => x.id === n.id);
      for (const n of savedNow) {
        // A need new now is always said, whatever its quote (fix round 3: a paraphrased quote left a real new need unsaid); the
        // quote test is only for needs that were already there.
        if (datedByChoice(n) ? !pickedOnce : !(isNew(n) || aboutThese(n) || (settled === "always" && !!pending && (pending.dish ? samePairing({ ...n, node: n.node }, pending.need) : needAt(n, pendingDay, pendingMeal || String(n.meals?.[0] ?? "")))))) continue;
        const speaker = saidBy(n);
        const weekday = weekdayOfNeed(n);
        // A need held on one day only ("Just this Friday" for a meal not planned yet) says so; one weekday is "every …"; what
        // goes with a dish is "whenever …"; anything else is said from its own saved words.
        const line = n.from && n.from === n.to ? `Saved for this ${weekdayLong(n.from)} only.`
          : weekday && !n.from && !n.to ? keepLine({ keep: "from_now", weekday, meal: n.meals[0] ?? "" })
          : n.when?.length && !weekday ? pairingLine(n, pairingDish(n, dishNames), household.tree, speaker) : savedLine(n, household.tree);
        if (line && !keepLines.includes(line)) keepLines.push(line);
        // A line that only says its scope ("Saved for this Friday only.", "Saved: every Friday from now on.") is given to the
        // Butler with what was kept: the need from its saved words, then the scope.
        if (line && /^Saved(?: for this [A-Za-z]+ only\.|: every )/.test(line)) {
          const what = (keptFacts(savedLine(n, household.tree))[0] ?? n.text).replace(/\s*\(on \d{4}-\d{2}-\d{2} only\)/, "").trim();
          scoped.set(line, [...(scoped.get(line) ?? []), `${what}, ${keptFacts(line)[0]}`]);
        }
      }
      // A slot saved or changed with a fill, or as not planned, is said from the slot as stored.
      for (const line of changedSlotLines(known.routine.meals, household.routine.meals, household.tree)) if (!keepLines.includes(line)) keepLines.push(line);
      // A routine word or a slot's usual words saved now, in their words (owner, 10 Dec), only when nothing else saved was said:
      // one thing said is said back once, not as each place the read kept it.
      if (!keepLines.some((l) => /^(Saved|Added|Removed)\b/.test(l)))
        for (const line of routineLines(known.routine, household.routine, household.tree).slice(-1)) keepLines.push(line);
      for (const n of allNeeds(known).filter((x) => changedNeeds.has(x.id) && !savedNow.some((y) => y.id === x.id))) {
        const line = removedNeedLine(n.text);
        if (!keepLines.includes(line)) keepLines.push(line);
      }
      // Never "Changed this Saturday only." beside "Saved: whenever <dish> is made" for that meal: one or the other, never both.
      for (const t of touchesSaid) {
        if (!savedNow.some((n) => n.when?.length && !weekdayOfNeed(n) && pairsAt(n, t))) continue;
        const i = keepLines.indexOf(t.line);
        if (i >= 0) { keepLines.splice(i, 1); d.log(`"${t.line}" dropped: what goes with the dish was saved for every time`); }
      }
    }
    // A line that adds nothing new (fix, 10 Dec): the read sent back needs exactly as saved, so nothing was kept, said or owed and the
    // Butler would send no reply. It is answered from the saved rows (never the model's words): "Already noted: <need>." The plan is
    // claimed to fit only when a plan is out and nothing is owed for these needs (what was saved earlier was planned for, or
    // checked, when it was kept); an open first plan is closed by its one line, as when a saved change is shown again.
    if (!out.message && !out.question && !keepLines.length && !changedNeeds.size && !changedAny && !rangeRan && !pageLink && !(owing && planUpdateOf(d.households.owed()))) {
      const sameNode = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase();
      const said = allNeeds(household).filter((x) => allNeeds(known).some((k) => k.id === x.id)
        && (r.changes.needs?.upsert ?? []).some((u) => (u.id && u.id === x.id) || (typeof u.text === "string" && quoteWords(u.text) === quoteWords(x.text) && sameNode(String(u.node ?? x.node), x.node))));
      const lines = [...new Set(said.map((x) => x.text.trim().replace(/[.\s]+$/, "")).filter(Boolean))];
      if (lines.length) {
        const owedNeeds = new Set(joinOwed(d.households.owed().entries).needs);
        const fits = ahead.length > 0 && !said.some((x) => owedNeeds.has(x.id));
        d.log(`already noted: ${said.map((x) => x.id).join(", ")}${fits ? "" : " (plan fit not claimed)"}`);
        keepLines.push(`Already noted: ${andList(lines)}.`);
        if (fits) keepLines.push(PLAN_FITS);
        if (firstOpen) firstAgain = true;
      }
    }
    // "The plan already fits that." only ever follows a line saying what was saved: never a reply of its own (live 10 Dec: it
    // answered setup questions, "We have a cook", and a grocery ask by itself).
    if (recheckFits && !rangeRan && !pageLink && keepLines.length && !keepLines.includes(PLAN_FITS)) keepLines.push(PLAN_FITS);
    // No line that only says something was kept is said (owner 18 Dec: "remove the saved line everywhere"), and none is put in
    // its place (owner 18 Dec: "Why are we hardcoding these things. Planner should send to Butler and Butler can use its judgement
    // to answer in its own words"): what was kept goes to the Butler as facts (`kept`), never as text to send. Whatever else the
    // reply says stays (a plan, a changed day, an option added, a question). "The plan already fits that." only ever followed a
    // saved line: with nothing else said it is the note's too (plan: already fits). Before the first plan nothing is noted: the
    // setup's next step (its focus: the next question or the first plan) follows. With update_plan owed, the note goes with its
    // answer (keptOwed), so it is never acknowledged before the update.
    const unsaid = keepLines.filter((l) => SAVED_LINE.test(l));
    let told = keepLines.filter((l) => !SAVED_LINE.test(l));
    const facts = [...new Set([...unsaid.flatMap((l) => scoped.get(l) ?? keptFacts(l)), ...owedFacts])];
    let fits = false;
    if (unsaid.length && told.length && told.every((l) => l === PLAN_FITS)) { told = []; fits = true; }
    if (told.length) out = { ...out, message: [out.message, told.join(" ")].filter(Boolean).join("\n\n") };
    if (dynamic) told.forEach(note);
    const setupNext = !next.setup.firstPlan && !next.setup.doneAt && !next.setup.offer && !next.setup.paused;
    const owedNow = owing ? planUpdateOf(d.households.owed()) : undefined;
    let kept: Kept | undefined;
    if (facts.length) {
      const note: Kept = { facts, plan: fits ? "already fits" : changedAny ? "changed" : null };
      if (setupNext) d.log(`kept, before the first plan (no note, the setup's next step follows): ${facts.join(" | ")}`);
      else if (owedNow) { keptOwed.set(owedSeq ?? d.households.owed().entries.at(-1)!.seq, facts); d.log(`kept, for update_plan's answer: ${facts.join(" | ")}`); }
      else { kept = note; d.log(`kept, for the Butler: ${facts.join(" | ")}${note.plan ? ` (plan ${note.plan})` : ""}`); }
    }
    // What is saved, as they asked: listed and numbered from the saved rows (never the model's words), and kept so their next
    // line can pick one to remove.
    if (rulesAsked) {
      const items = savedRules(d.households.load().household, d.options?.() ?? [], rulesAsked);
      if (items.length) { const cur = d.households.load(); d.households.save({ ...cur, setup: { ...cur.setup, rules: { items, asked: now } } }, "app"); }
      out = { ...out, message: [out.message, rulesText(items, rulesAsked)].filter(Boolean).join("\n\n") };
      // After the first plan the list is data (owner 19 Dec), numbered as kept, so "remove 2" still picks the right one.
      if (dynamic) {
        if (items.length) { found.rules = items.map((x, n) => `${n + 1}. ${x.label}`); note("They can say which to remove, by its number."); }
        else note(rulesText(items, rulesAsked));
      }
    }
    // The open first plan, changed and shown again: closed by its one line, after what was kept (owner, 10 Dec). The change is
    // marked on the first plan: the grocery question goes with this reply, after its close line (setup.ts groceryStep).
    if ((firstAgain || (recheckRan && firstOpen)) && !rangeRan && (out.message || kept || (dynamic && hasFacts(found)))) {
      out = { ...out, feedback: false, question: null, message: [out.message, FIRST_PLAN_CLOSE].filter(Boolean).join("\n\n") };
      if (dynamic) note(FIRST_PLAN_CLOSE);
      const cur = d.households.load();
      if (cur.setup.firstPlan && !cur.setup.firstPlan.changed) d.households.save({ ...cur, setup: { ...cur.setup, firstPlan: { ...cur.setup.firstPlan, changed: now } } }, "app");
    }
    // An unclear request: one question with two options; the meal changed now, the need waits for the answer.
    if (choice && choice !== pending) out = { ...out, question: choice.question, options: choice.options };
    // Only the question actually sent is kept, the read's own included.
    keepQuestion(out.question, now);
    // The link is always the message's last line (owner, 10 Dec): what was added after the plan goes above it.
    if (out.message) out = { ...out, message: linkLast(out.message) };
    if (pageLink) out = { ...out, then: [`${WEEK_PAGE_LINE}\n\n[Week page](${pageLink})`] };
    const planUpdate = owedNow;
    // After the first plan nothing goes as the planner's own text (owner 19 Dec): the facts gathered above are the answer.
    if (dynamic) {
      if (out.message) d.log(`after the first plan: message not sent, facts given (${JSON.stringify(found).slice(0, 400)})`);
      out = { ...out, message: null, then: undefined };
    }
    return { ...out, ...(kept ? { kept } : {}), ...(planUpdate ? { planUpdate } : {}), ...(dynamic ? { facts: found } : {}) };
  }

  /** The days a `plan_range` asks for: valid ISO dates, from not after to, ending today or later, starting no earlier than today. */
  const rangeAsked = (r: { from: string; to: string } | null, today: string): { from: string; days: number } | null => {
    if (!r || !ISO.test(r.from) || !ISO.test(r.to) || r.from > r.to || r.to < today) return null;
    const from = r.from < today ? today : r.from;
    const days = Math.round((Date.parse(r.to) - Date.parse(from)) / 86_400_000) + 1;
    return days > 0 ? { from, days: Math.min(days, RANGE_MAX_DAYS) } : null;
  };

  /** Plan `days` days from `from`: every meal of the routine on each date, the family's own edits kept. `fillOnly`: only the
   *  slot-days with no saved plan. The reply's words come back too, for a turn that joins steps into one message. */
  /** `dynamic`: after the first plan (owner 19 Dec): its message is never sent, so it is not kept as sent; the caller gives the
   *  Butler the meals (`shown`) as facts. The reply is still called unless `quiet`: a tell keeps its question (`confirm`). */
  async function rangeRun(from: string, days: number, opts: { fillOnly?: boolean; talk?: Talk; first?: boolean; quick?: boolean; fromMinute?: number | null; noLink?: boolean; quiet?: boolean; dynamic?: boolean } = {}): Promise<(RangeResult & { ok: true; words: { message: string; question: string | null }; planned: PlannedMeal[]; shown: PlannedMeal[] }) | Extract<RangeResult, { ok: false }>> {
    const trace: string[] = [];
    const stored = d.households.load();
    const to = addDays(from, days - 1);
    const range = d.plans.list(from, to);
    const today = d.today();
    const locked = lockedOf(range, today);
    // The slot-days of the range: the ones the family eats out, orders in or skips are saved as that; the rest are planned.
    const savedKeys = new Set(range.map(mealKey));
    // A meal whose setup question they skipped ("leave breakfast, plan lunch and dinner") is not planned until they ask for it.
    const skippedMeals = new Set(skippedMealsOf(stored.setup));
    // A first plan made today starts at the first meal still FIRST_PLAN_LEAD_HOURS away: nearer ones are already decided.
    const all = slotDays(stored.household.routine.meals, from, days).filter((t) => !locked.has(mealKey(t)) && !(opts.fillOnly && savedKeys.has(mealKey(t)))
      && !skippedMeals.has(t.meal.trim().toLowerCase()) && !(opts.fromMinute != null && t.date === from && mealMinutes(stored.household.routine.meals, t.meal) < opts.fromMinute));
    if (opts.fillOnly && !all.length) return { ok: false, code: "nothing_to_fill", say: "", trace };
    const off = all.filter((t) => t.off).map((t): PlannedMeal => ({ date: t.date, meal: t.meal, status: t.off!, dishes: [], plates: [] }));
    if (off.length) d.plans.save(off, "app");
    const targets: Target[] = all.filter((t) => !t.off).map(({ date, meal }) => ({ date, meal }));
    const talk: Talk = opts.talk ? { ...opts.talk, planQuestion: null } : { asked: [], understood: [], planQuestion: null, readQuestion: null };
    const done = await planAndReply({ stored, range: off.length ? d.plans.list(from, to) : range, start: from, targets, talk, trace, newPlan: true, changedNeeds: null,
      shown: () => inOrder(stored, d.plans.list(from, to)), ...(opts.quiet ? { quiet: true } : {}) });
    // The message is built only from what was saved: with no meal saved there is no plan to claim.
    const shown = done.ok ? done.shown : [];
    if (!done.ok || !shown.length) return { ok: false, code: done.ok ? "empty_plan" : done.code, say: PLAN_LATER, trace };
    // Only the setup's first plan is kept as it (loaded again: the reply may have stored its question since `stored` was read).
    if (opts.first) markFirst(from, to);
    // A quick plan during the setup questions asks nothing of its own: its message ends with the offer to go on. The setup's
    // first plan is the plan only, closed by code's one short line (firstPlanMessage): no words or question of the reply's.
    const firstNow = !!opts.first && !stored.setup.firstPlan;
    const words = firstNow ? { message: "", question: null } : opts.quick ? { ...done.words, question: null } : done.words;
    if (firstNow && (done.words.message || done.words.question)) d.log(`first plan: the reply's words left out (${JSON.stringify(done.words)})`);
    const plan = messageText({ title: rangeTitle(from, to), meals: shown, ...view(stored), words: words.message, question: words.question,
      // A planned range is a week plan (the first, the weekly) and carries the Week page link; a quick plan during the setup
      // questions does not (owner, 8 Dec).
      link: opts.quick || opts.noLink ? null : opts.first ? null : d.link(mondayOf(from)) });
    const message = firstPlanMessage(plan, !!opts.first, !!stored.setup.firstPlan);
    // A plan sent during the setup (the first plan, before their feedback), as sent, is kept in the read's chat (owner, 11 Dec: an "OK" right after it was read with no plan before
    // it, so the rest of the week never came): the family's next line is read as the reply to it.
    if ((firstNow || !stored.setup.feedbackAt) && message && !opts.dynamic) {
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, chat: [...cur.setup.chat, { who: ASSISTANT, text: message, at: new Date().toISOString() }].slice(-CHAT_KEPT) } }, "app");
    }
    return { ok: true, from, to, message, trace, words, planned: done.changed, shown };
  }
  /** The setup's first plan, from `from` to `to`. */
  function markFirst(from: string, to: string) {
    const cur = d.households.load();
    if (!cur.setup.firstPlan) d.households.save({ ...cur, setup: { ...cur.setup, firstPlan: { from, to, sent: d.today(), sentAt: (d.now?.() ?? new Date()).toISOString() } } }, "app");
  }
  /** The offer to go on with the setup questions was sent: the next family reply answers it. */
  function offerSent() {
    const cur = d.households.load();
    // The questions handed out before it were not asked (a plan went out in their place): handed out again on their yes.
    const kept = (cur.setup.handedOut ?? []).filter((id) => AFTER_PLAN.has(id));
    const only = (m?: Record<string, string>) => Object.fromEntries(Object.entries(m ?? {}).filter(([id]) => kept.includes(id)));
    d.households.save({ ...cur, setup: { ...cur.setup, offer: new Date().toISOString(), paused: false,
      handedOut: kept, handedAt: only(cur.setup.handedAt), handedAsk: only(cur.setup.handedAsk) } }, "app");
  }
  /** Plan some days. `first`: the setup's first plan (kept as setup.firstPlan). `quick`: asked for during the setup questions:
   *  its message ends with the offer to go on with them (SETUP_OFFER). `fromMinute`: the first day only from the meals eaten at or after it. */
  /** `dynamic`: a plan asked for after the first plan (owner 19 Dec): no reply call, and the answer is facts (its meals, the Week
   *  page link), `message` empty. */
  async function planRange(from: string, days: number, opts?: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromMinute?: number | null; dynamic?: boolean }): Promise<RangeResult> {
    const dynamic = !!opts?.dynamic && !opts.first && !opts.quick;
    // The reply is still called for its question (a clash of their own rules: the answer's `confirm`); its words are never sent.
    const r = await rangeRun(from, days, { ...opts, dynamic });
    if (!r.ok) {
      // A first plan whose days were all planned already (a quick plan before it covered them) is still the first plan.
      if (opts?.first && r.code === "nothing_to_fill") markFirst(from, addDays(from, days - 1));
      return r;
    }
    if (opts?.quick) { offerSent(); return { ok: true, from: r.from, to: r.to, message: `${r.message}\n\n${SETUP_OFFER}`, trace: r.trace }; }
    keepQuestion(r.words.question, new Date().toISOString());
    if (dynamic) {
      const stored = d.households.load();
      return { ok: true, from: r.from, to: r.to, message: "", facts: { meals: mealFacts(r.shown, view(stored).tree, stored.household.routine.meals), week_link: d.link(mondayOf(r.from)) },
        ...(r.words.question ? { question: r.words.question } : {}), trace: r.trace };
    }
    return { ok: true, from: r.from, to: r.to, message: r.message, trace: r.trace };
  }

  /** The rolling plan (owner, 11 Dec: "we need to have meals planned for next 7 days"): the days from `from` for `days` days
   *  that have no planned meal at all (no slot-day row: a day eaten out or skipped is a row too, and is planned) are planned,
   *  quietly (no reply call, nothing said: the reminders and the Sunday message show them), each contiguous run of them as one
   *  range. A day with any meal saved is never touched. Code first: with no empty day there is no model call. `fromMinute`:
   *  on `from` itself (today), only the meals eaten at or after that minute, as the first plan starts (setup.ts firstPlanStart).
   *  Waits only for the setup's first plan: with none yet it plans nothing (the setup's own first plan comes first). Once the
   *  first plan exists, the days after it are planned whether or not the family has answered it (owner, 15 Dec: a first plan
   *  nobody answered left the rest of its week empty); their OK then shows those days (tell, step 2). */
  async function topUp(from: string, days: number, opts: { fromMinute?: number | null } = {}): Promise<TopUpResult> {
    const stored = d.households.load();
    const today = d.today();
    if (!stored.setup.firstPlan) {
      d.log("top-up: skipped for setup (no first plan yet)");
      return { ok: true, filled: [], skipped: "setup" };
    }
    if (firstPlanUnanswered(stored.setup, today)) d.log("top-up: the first plan is not answered yet; its week's empty days are planned anyway");
    const to = addDays(from, days - 1);
    const saved = new Set(d.plans.list(from, to).map((m) => m.date));
    const skipped = new Set(skippedMealsOf(stored.setup));
    const slots = stored.household.routine.meals;
    const empty = Array.from({ length: days }, (_, n) => addDays(from, n)).filter((date) => date >= today && !saved.has(date)
      && slotDays(slots, date, 1).some((t) => !skipped.has(t.meal.trim().toLowerCase())
        && !(opts.fromMinute != null && date === today && mealMinutes(slots, t.meal) < opts.fromMinute)));
    if (!empty.length) return { ok: true, filled: [], skipped: "nothing_missing" };
    const runs: { from: string; days: number }[] = [];
    for (const date of empty) {
      const last = runs[runs.length - 1];
      if (last && addDays(last.from, last.days) === date) last.days++;
      else runs.push({ from: date, days: 1 });
    }
    const filled: string[] = [];
    for (const r of runs) {
      const done = await rangeRun(r.from, r.days, { fillOnly: true, quiet: true, fromMinute: r.from === today ? opts.fromMinute ?? null : null });
      if (!done.ok) {
        if (done.code === "nothing_to_fill") continue;
        d.log(`top-up: ${r.from} for ${r.days} day(s) not planned (${done.code})`);
        return { ok: false, code: done.code, filled };
      }
      const now = new Set(d.plans.list(r.from, addDays(r.from, r.days - 1)).map((m) => m.date));
      filled.push(...empty.filter((x) => x >= r.from && x < addDays(r.from, r.days) && now.has(x)));
    }
    d.log(`top-up: ${filled.length ? `planned ${filled.join(", ")}` : "nothing planned"}`);
    return { ok: true, filled };
  }

  /** The coming week for the Sunday run, as facts: every meal of the days from `from`, the days with none, the prep done at home by the evening it is
   *  done (owner, 11 Dec), the kinds of it only assumed to be made at home, and the Week page. Null with no meal saved. */
  function weekFacts(from: string, days: number): WeekFacts | null {
    const to = addDays(from, days - 1);
    const facts = planFacts(from, to);
    if (!facts.meals) return null;
    const planned = new Set(facts.meals.map((m) => m.date));
    const bare = Array.from({ length: days }, (_, n) => addDays(from, n)).filter((date) => !planned.has(date)).map((date) => ({ date, day: weekdayLong(date) }));
    const cooked = d.plans.list(from, to).filter((m) => m.status === "cook").map((m) => ({ date: m.date, dishes: m.dishRows.map((x) => ({ name: x.name, prep: x.prep })) }));
    const habits = d.prepHabits?.() ?? [];
    const ahead = cooked.flatMap((m) => m.dishes.flatMap((x) => x.prep.map((p) => ({ dish: x.name, prep: p, date: m.date }))))
      .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) >= d.today(); });
    const prep = weekPrep(cooked, habits, d.today()), assumed = assumedKinds(ahead, habits).map((k) => PREP_KIND_SAID[k]);
    return { ...facts, ...(bare.length ? { days_without_meals: bare } : {}), ...(prep.length ? { prep } : {}), ...(assumed.length ? { prep_assumed: assumed } : {}) };
  }

  // One change at a time for the household: a call that comes while another runs waits for it, then works on its result.
  let running: Promise<unknown> = Promise.resolve();
  const inTurn = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const next = running.then(() => f(...a));
    running = next.catch(() => undefined);
    return next;
  };
  /** The planned days from `from` to `to` as facts (owner 19 Dec): a plan asked for after the first plan that is planned already. */
  function planFacts(from: string, to: string): PlanFacts {
    const stored = d.households.load();
    const meals = inOrder(stored, d.plans.list(from, to));
    return { ...(meals.length ? { meals: mealFacts(meals, view(stored).tree, stored.household.routine.meals) } : {}), week_link: d.link(mondayOf(from)) };
  }
  return { message: inTurn(message), planRange: inTurn(planRange), updatePlan, topUp: inTurn(topUp), weekFacts, planFacts };
}
export type Cycle = ReturnType<typeof cycle>;
