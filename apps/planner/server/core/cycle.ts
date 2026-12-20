// The one cycle, behind every write of meaning: a message from the family (update, feedback, setup) is read into the household
// model, and when meals are planned the plan is checked against it and fixed; a range is planned the same way. Each run returns
// its trace (the steps it took), so tests can hold the single pipeline.
import { addDays, mondayOf, weekdayLong, weekdayOf } from "../dates";
import { amountText, andList, NUTRITION_OFFER, readBack, WEEK_PLANNED, WEEK_PLANNED_QUESTION } from "../messages";
import type { Ask } from "./ask";
import { mealLine, nameOf, needsText, sourcesText } from "./context";
import { applyChanges, attributeQuotes, changesAnything, dishSpan, nameSpeakers, needShape, quoteSource, quoteWords, withoutRemovals, type Changes } from "./edits";
import { dishSaid, type ContentsBook, type DishSaid } from "./contents";
import { dayNumbers, familyPortionsOnly, needBaselines, plateNumbers, servingsOf, targetGaps, targetsText, tracked, trackingOf, withMealPortions, withTracking, type DishNumbers, type Gap, type Measure, Numbers, NumbersBook, type Portion } from "./nutrition";
import { familyNumbers, portionPeople, readNumbers, withPortions } from "./numbers";
import { restaged } from "./stages";
import type { IngredientGrams } from "./ingredients";
import { platesFor, presentAt } from "./presence";
import { keepWhatWasSaid } from "./guard";
import { askedAsOption, choiceFor, contentsLine, noDishLine, notReadLine, speakerId, whichDishLine, choiceQuestion, dropOneMealNeeds, changedSlotLines, dropOptionNeeds, FIRST_PLAN_CLOSE, firstPlanMessage, groupSaved, holdBack, keepLine, keptFacts, longDay, needAt, oneEntryFor, ontoSaved, pairingChoice, pairsAt, removedNeedLine, savedLine, pairingDish, pairingLine, oneMealLine, pickRule, removedLine, routineLines, rulesText, samePairing, savedRules, settleChoice, speakerRelation, weekdayOfNeed, type OptionAsked, type PendingChoice } from "./keep";
import type { LibraryDish } from "../dishBook";
import { ASSISTANT, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import { dishKey, plainDislike, planLoop, readUnknownNumbers, type LoopResult } from "./loop";
import type { Target } from "./plan";
import type { PlanStore, StoredMeal } from "./planStore";
import { mealMinutes, slotDays, slotsToRead } from "./slots";
import { AFTER_PLAN, MEAL_QUESTIONS, SPECIAL_ID } from "../setupQuestions";
import { FIRST_PLAN_LEAD_HOURS, firstPlanOpen, MAX_ASKS, firstPlanUnanswered, isOwnQuestionId, setupTold, ownQuestionId, REVIEW_ID, restartSetup, restOfWeek, SETUP_OFFER, SETUP_WEEK_DAYS, type HouseholdFacts } from "./setup";
import { answerOffers, noteSpeakers } from "./grocery";
import { readStep, withoutOneMeal, type DishContentsSaid, type DishRating, type OpenSetupQuestion, type Touch } from "./read";
import { addedShown, inDayOrder, linkLast, mealFacts, messageText, namedTree, nutritionLines, ownerName, rangeTitle } from "./render";
import { changedMeals, dayTotals, noFacts, nutritionSaved, shortOf, withPortionChanges, type AskFact, type Facts, type Kept, type PortionChanged, type Short } from "./facts";
import { anyFails, failing, type Scorer } from "./score";
import { allNeeds, mealKey, type Household, type Need, type PlannedMeal, type TreeNode } from "./types";
import { assumedKinds, nightsAhead, PREP_CLARIFY_START, PREP_LINE_START, prepClarifyLine, prepHabitLine, weekPrepLine, type PrepHabit } from "./prep";
import { inTheWay } from "./inTheWay";
import { checkPlan, namedIn } from "./check";
import { childWeightLoss, NUTRITION_ASK_ID, nutritionAskOf, targetReplacesWish, unanswered } from "./nutritionAsk";

/** A line's words as lines are compared for repeats. */
/** A line's words as compared for a line with no id: lower case, single spaces. */
const textKey = (l: ChatLine): string => `t:${l.text.toLowerCase().replace(/\s+/g, " ").trim()}`;
/** How long a line with no id counts as read by its words (round 4: a retried call within it changes nothing; the same words
 *  later are read again). A line with an id is known by its id only: the same words with a new id are a new message. */
export const WORDS_SEEN_MS = 10 * 60_000;
/** The keys a read line is kept under (setup.read): its id, when it has one, and its words with the time they were read
 *  ("t:<words>@<ms>", marked "#" for a line that had an id). */
const readKeys0 = (l: ChatLine, at: number): string[] => [...(l.id ? [l.id] : []), `${textKey(l)}@${at}${l.id ? "#" : ""}`];
/** Whether a line was read already, within WORDS_SEEN_MS for words (keys kept before 5.7 carry no time and no longer match):
 *  - a line with no id: by its words, read with an id or without;
 *  - a line with an id: by its id, or by its words read without an id (review M7: the same line sent first with no id, then with
 *    its id, is one line). Words read with another id never count: the same words with a new id are a new message. */
const wasRead = (l: ChatLine, read: readonly string[], seenIds: ReadonlySet<string>, now: number): boolean => {
  if (l.id && seenIds.has(l.id)) return true;
  const k = `${textKey(l)}@`;
  return read.some((r) => {
    if (!r.startsWith(k)) return false;
    const withId = r.endsWith("#");
    if (l.id && withId) return false;
    return now - Number(r.slice(k.length, withId ? -1 : undefined)) < WORDS_SEEN_MS;
  });
};

/** What the family is told by the Sunday routine (routines/weekly-plan.ts, no chat turn) when nothing could be planned: never that
 *  it is planned, nor that it is coming (round 14 fix 9: nothing retries it; live run 13's "on its way" never came). */
export const PLAN_LATER = "Next week's plan could not be made just now. Ask me to plan next week and I'll try again.";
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
/** The most questions kept. */
export const QUESTIONS_KEPT = 20;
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

/** The handed-out questions a family line among `fresh` closes, and those still open. A family line said after the hand-out is
 *  needed (the line that named the grocery apps came before the connect offer and never answers it), and it must answer: when
 *  the read says the lines are about something else entirely (`answers` false, answersAsk below: owner, 19 Dec, live "can you
 *  plan my son's birthday party?" closed "anything special?" and the first plan went on top of it), nothing closes and every
 *  question stays open and owed. A bare "no" or "nothing special" is an answer. A setup question asked
 *  before the first plan (its ask kept in handedAsk) is closed only when its ask was really sent (owner, 7 Dec: recall asks were
 *  handed out, the Butler planned instead, and the next reply closed them): an assistant line since the hand-out, in the chat
 *  Flock adds or the Butler's own lines, carries it. When no assistant line since then is in view at all, the reply closes it. */
export function closeHandedOut(setup: Stored["setup"], fresh: readonly ChatLine[], answers = true): { closed: string[]; open: string[] } {
  if (!answers) return { closed: [], open: [...(setup.handedOut ?? [])] };
  const family = fresh.filter((l) => l.who !== ASSISTANT).map(saidAt);
  const butler = [...setup.chat, ...fresh].filter((l) => l.who === ASSISTANT && !l.note);
  const closed: string[] = [], open: string[] = [];
  for (const id of setup.handedOut ?? []) {
    const at = setup.handedAt?.[id] ? Date.parse(setup.handedAt[id]) : NaN;
    const replied = Number.isNaN(at) || family.some((t) => t >= at);
    const ask = setup.handedAsk?.[id];
    const since = butler.filter((l) => Number.isNaN(at) || lineAt(l) >= at);
    const sent = !ask || !since.length || since.some((l) => carriesAsk(l.text, ask));
    (replied && sent ? closed : open).push(id);
  }
  return { closed, open };
}

/** The asks a family reply among `fresh` counts (setup.ts MAX_ASKS): each question put to them (`since` set) with a family line
 *  said at or after that counts one ask, and is waiting for its next ask (`since` cleared); a line said before it (Flock's ids
 *  carry the time) never counts. Whether the reply answered it is the read's, after this: `capped` lists the questions asked
 *  MAX_ASKS times, closed by capAsks unless the read answered them. Run on every reply, a failed read too. */
export function countAsks(setup: Stored["setup"], fresh: readonly ChatLine[]): { asks: Record<string, { n: number; since?: string }>; capped: string[] } {
  const family = fresh.filter((l) => l.who !== ASSISTANT).map(saidAt);
  const asks: Record<string, { n: number; since?: string }> = {};
  const capped: string[] = [];
  for (const [id, a] of Object.entries(setup.asks ?? {})) {
    const at = a.since ? Date.parse(a.since) : NaN;
    if (Number.isNaN(at) || !family.some((t) => t >= at)) { asks[id] = a; continue; }
    asks[id] = { n: a.n + 1 };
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
  /** The setup questions are not done yet (setup.ts interviewOpen): a plan asked for now is a quick answer that offers to go on
   *  with them, never the first plan. */
  interviewOpen?: (s: Stored) => Promise<boolean>;
  /** What dishes contain (dishBook.ts contentsBook): a plan run checks hard needs against it and has a new dish read once. */
  contents?: ContentsBook;
  /** What Flock knows of the household's people (ages), for sizing a newly tracked person's default portions. */
  facts?: () => Promise<HouseholdFacts | null>;
  /** Run before each turn (a message, a plan, a top-up, tracking): a data upgrade that needs the model and is due (upgrades.ts
   *  runModelUpgrades), so a turn reads the household it filled. Never fails a turn. */
  beforeTurn?: () => Promise<void>;
  /** What dishes' portions have in them (dishBook.ts numbersBook). */
  numbers?: NumbersBook;
  /** Every dish in the family's dish book (dishBook.ts libraryNames): a correction naming a general dish ("our dal") is matched
   *  to the family's dish by it, after the plan's. */
  dishNames?: () => string[];
  /** Keep what the family said a dish has in it, or not (dishBook.ts setFamilyContents): the dish as kept and the foods, null
   *  when it was not kept. */
  setContents?: (c: DishContentsSaid, by: string) => { name: string; has: string[]; not: string[] } | null;
  /** Keep the numbers the family gave a dish (dishBook.ts setFamilyNumbers): the dish's numbers as kept, null when it was not kept. */
  setNumbers?: (x: { dish: string; unit?: Measure; meal?: string; numbers: Numbers; ingredients?: IngredientGrams[] }, by: string) => DishNumbers | null;
  /** The family's prep habits (prep.ts), and keeping one they said. */
  prepHabits?: () => PrepHabit[];
  setPrepHabit?: (h: PrepHabit, by: string) => void;
  log: (line: string) => void;
};

/** tell's answer: what happened, as facts (facts.ts); the planner writes no reply. `question`/`options`: the read's question or a
 *  this-time-or-every-week choice (also in `facts.ask`). `dynamic`: the message came after the first plan (afterFirstPlan), so
 *  the answer is facts for the Butler's own words; before it, the plan's text is the planner's own message (routes.ts). */
export type MessageResult = {
  ok: true; facts: Facts; question: string | null; dynamic: boolean;
  /** What they asked for that the Meal Planner does not have (read.ts cannot): nothing of it saved; the Butler says so. */
  cannot?: string[];
  /** The two options of a pending this-time-or-every-week question (`question` is it). */
  options?: [string, string];
  /** The lines were about the plan out (planFeedback): only then may the planner's own grocery question follow the reply. */
  feedback?: boolean;
  /** Something they said should change the plan (the read's replan, or a meal they named): the change in their words and the
   *  meals they named; the Butler hands it to update_plan as it is, which re-plans for it. */
  planUpdate?: PlanUpdate;
  /** The family's lines this call read (their ids, else their words). */ applied: string[]; trace: string[];
} | { ok: false; notRead: true; trace: string[] };

/** After the first plan (owner 19 Dec): the rest of the setup week planned, as a fact for the Butler, who sends the Week page
 *  link with it; its days are never listed. */
export const restPlanned = (from: string, to: string): string => `The rest of the week is planned: ${weekdayLong(from)}${from === to ? "" : ` to ${weekdayLong(to)}`}.`;
/** After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): the setup's first plan was made
 *  (setup.firstPlan) or setup was closed (doneAt). From then on no answer to a family message carries plan text to send: the
 *  Butler is given what happened as facts (facts.ts PlanFacts) and answers in its own words. A restart clears both. */
export const afterFirstPlan = (setup: Pick<Stored["setup"], "firstPlan" | "doneAt">): boolean => !!setup.firstPlan || !!setup.doneAt;
/** The fact when a household change was checked against the plan ahead and nothing had to change (owner, 10 Dec). */
export const PLAN_FITS = "The plan already fits that.";
/** The fact when the scorer found the change asked not made and no meal changed (review 2 I7): never PLAN_FITS. */
export const NOT_FITTED = "What they asked could not be fitted into the plan, so it was not done: no meal changed. Say so plainly.";
/** The fact when "redo the week" finds every meal of those days locked (review 2 M5): nothing was planned again. */
export const NOTHING_REPLANNED = "Nothing could be planned again: every meal of those days is past, set on the Week page, or too close to cook. No meal changed.";
/** The fact for a meal the family named that update_plan left out (review 2 M2): why, so it is never said as changed. */
export const namedLeftOut = (m: { date: string; meal: string }, why: "past" | "edited" | "not planned"): string =>
  `${weekdayLong(m.date)} ${m.meal.toLowerCase()} was not changed: ${why === "edited" ? "it was set on the Week page, so it stays as the family set it" : why === "past" ? "it is past" : "it is not planned yet, so it is planned with its day"}.`;
/** A line that only says something was kept ("Saved: ...", "Saved for ..."): never said in chat since owner 18 Dec ("This was to
 *  allow user to confirm what gets saved, but it adds noise"). It becomes a fact of `kept` (keep.ts keptFacts). */
export const SAVED_LINE = /^Saved\b/;

/** The rolling top-up's answer (cycle.ts topUp): the dates it planned; `skipped` when it planned nothing by rule. */
export type TopUpResult = { ok: true; filled: string[]; skipped?: "setup" | "nothing_missing" } | { ok: false; code: string; filled: string[] };

/** plan's answer: the days planned as the view the Butler sends unchanged, with the facts beside it; `code` when it could not. */
export type RangeResult = { ok: true; from: string; to: string; facts: Facts; trace: string[] } | { ok: false; code: string; facts: Facts; trace: string[] };

const asPlanned = (m: StoredMeal): PlannedMeal => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook, note: m.note });
const lockedOf = (meals: StoredMeal[], today: string): Set<string> => new Set(meals.filter((m) => m.edited || m.date < today).map(mealKey));
/** The meals a family's naming in chat never unlocks: past ones (fix round 6, ruling 8: a meal they name overrides its Week-page
 *  edit lock; the edit lock exists to stop unasked changes). */
const pastOf = (meals: readonly StoredMeal[], today: string): Set<string> => new Set(meals.filter((m) => m.date < today).map(mealKey));
/** update_plan could not re-plan (a model down): `failed` after the first plan, `say` before it. Nothing changed, and nothing retries
 *  it (review 2 I3: no promise of a retry): they ask again, as PLAN_NOT_READY says. */
export const COULD_NOT_UPDATE = "I couldn't update the plan just now, so nothing in it changed. Ask me again in a few minutes.";
/** A fact when a plan asked for could not be made (a model down): never that it is planned, nor that it is coming (round 14 fix
 *  9, live run 13: "It should be with you shortly", and nothing retried it). Nothing retries a failed plan: they ask again. */
export const PLAN_NOT_READY = "The plan could not be made just now, so nothing was planned: say so plainly and ask them to send their request again in a few minutes. Never say it is coming, on its way or being put together.";
/** A fact when a message was saved but the plan could not be checked against it (a model down): nothing in the plan changed. */
export const PLAN_NOT_CHANGED = "What they said is saved, but the plan could not be checked against it just now: no meal changed.";
/** The ids of the planner's own asks (facts.ts AskFact), beside WHICH_DISH_ID. */
export const FIRST_PLAN_ID = "first_plan", NUTRITION_OFFER_ID = "nutrition_offer", SETUP_OFFER_ID = "setup_offer", RULES_PICK_ID = "rules_pick";
/** After the first plan, beside the saved rules listed as data (as on stage): their next line can pick one to remove. */
export const RULES_PICK_NOTE = "They can say which to remove, by its number.";
/** The days a view's plan covers, for its still_short (round 8, owner: the whole week when the plan is shown): the view's dates
 *  within CHAT_PLAN_DAYS of its first, though the message lists at most MAX_CHAT_DAYS of them; one meal's day for a one-meal
 *  answer. Never the whole plan ahead. */
const shownDates = (meals: readonly PlannedMeal[]): string[] => {
  const dates = [...new Set(meals.map((m) => m.date))].sort();
  return dates.length ? dates.filter((x) => x <= addDays(dates[0]!, CHAT_PLAN_DAYS - 1)) : [];
};
/** A meal the family named in a change (tell's plan_update): what they want there and the dishes they took off it. */
export type NamedMeal = { date: string; meal: string; want?: string; remove?: string[] };
/** What tell hands update_plan (owner, 20 Dec): the change in the family's words and the meals they named. The Butler passes it as
 *  it is, so it carries what update_plan's answer needs from tell too (review 2 I6: nothing waits in memory between the two calls):
 *  `needs` the ids of the needs the message saved or changed (one still not met is said so), `likes` the likes the re-plan was
 *  forced for (one placed nowhere waits for the next plan), `kept` what the message kept (`kept`, as on stage). */
export type PlanUpdate = { change: string | null; meals: NamedMeal[]; needs?: string[]; likes?: { id: string; who: string; text: string }[]; kept?: string[];
  /** The people whose number target this message set or changed (newTargets): their shortfall after the re-plan is said, with
   *  what stands in the way, on every day checked, even when no meal changed. */
  targets?: string[] };

/** update_plan's answer: the facts of the re-plan, `nothing_owed` when there was nothing to plan. `dynamic`: after the first plan
 *  (afterFirstPlan): facts for the Butler's own words; before it, the plan's text is a message sent as written (routes.ts). */
export type UpdatePlanResult = { ok: true; facts: Facts; nothing_owed?: true; dynamic: boolean } | { ok: false; facts: Facts; dynamic: boolean };
/** The planned meals a change's words name by weekday and meal (plumbing, no meaning): a weekday's English name and a planned
 *  meal's own name, both as whole words ("Change Tuesday dinner" is the next Tuesday's Dinner). Each named weekday with each named meal; a
 *  meal with no weekday, or a weekday with no meal, names nothing. */
export function mealsNamedIn(change: string, ahead: readonly { date: string; meal: string }[]): NamedMeal[] {
  const words = ` ${change.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
  const has = (w: string) => words.includes(` ${w.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `);
  // The next of each weekday named (a plan ahead of eight days holds today's weekday twice).
  const dates = [...new Set(ahead.map((m) => m.date))].sort();
  const days = new Set(dates.filter((d, i) => has(weekdayLong(d)) && dates.findIndex((x) => weekdayLong(x) === weekdayLong(d)) === i));
  const meals = new Set(ahead.map((m) => m.meal).filter((m) => has(m)));
  if (!days.size || !meals.size) return [];
  return ahead.filter((m) => days.has(m.date) && meals.has(m.meal)).map((m) => ({ date: m.date, meal: m.meal }));
}
/** set_tracking's answer (round 4 C): `facts` (saved, and for tracking on everyone's portions read back as the view: the message
 *  before the first plan; after it, whose portions were assumed as a note and the day it shows as `meals` with day totals). */
export type TrackingResult = { ok: true; facts: Facts; dynamic: boolean };
/** The meals the generic path never changes: lockedOf's, and today's meals less than FIRST_PLAN_LEAD_HOURS away (as the first
 *  plan starts: setup.ts firstPlanStart). `time`: "HH:MM" local; without it, all of today is kept. */
export function lockedSoon(meals: StoredMeal[], today: string, time: string | undefined, slots: Household["routine"]["meals"]): Set<string> {
  const out = lockedOf(meals, today);
  const t = time ? /^(\d{1,2}):(\d{2})/.exec(time) : null;
  const from = t ? Number(t[1]) * 60 + Number(t[2]) + FIRST_PLAN_LEAD_HOURS * 60 : Infinity;
  for (const m of meals) if (m.date === today && mealMinutes(slots, m.meal) < from) out.add(mealKey(m));
  return out;
}

/** The soft needs a message newly saved (an id not saved before, not a hard rule): a like or a wish, which always goes to the planner
 *  (5.7.0-beta.8). */
/** Whether a like's words name a dish (fix round 3: a like is placed only when its dish is on a changed meal): the dish's name, or
 *  one of its words of four letters or more, as whole words of the like (plumbing, no meaning). */
export function likeNames(text: string, dish: string): boolean {
  const words = ` ${dishKey(text)} `, k = dishKey(dish);
  return !!k && (words.includes(` ${k} `) || k.split(" ").some((w) => w.length >= 4 && words.includes(` ${w} `)));
}

export function newLikes(before: Pick<Household, "tree">, after: Pick<Household, "tree">): (Need & { node: string })[] {
  const had = new Set(allNeeds(before).map((n) => n.id));
  return allNeeds(after).filter((n) => !n.hard && !had.has(n.id));
}

/** The people whose daily number target is new or changed (its nutrient or bounds; fix round 5, live 15 t4: "80 g a day" was saved
 *  with no re-plan): a new or changed target goes to the planner like a new like, which spreads it over the day within the
 *  family's rules (the plan prompt's target rule: never a raised portion). A removed target asks nothing. */
export function newTargets(before: Pick<Household, "tree">, after: Pick<Household, "tree">): string[] {
  const aims = (n?: { targets?: { nutrient: string; min?: number | null; max?: number | null }[] }) => new Map((n?.targets ?? []).map((t) => [t.nutrient, `${t.min ?? ""}|${t.max ?? ""}`]));
  return after.tree.filter((n) => {
    const was = aims(before.tree.find((x) => x.id === n.id)), now = aims(n);
    return [...now].some(([k, v]) => was.get(k) !== v);
  }).map((n) => n.id);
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

/** A need this message changed that the plan still does not meet after the last round (loop.ts unmet; fix round 10, live run
 *  12: "eat a bit lighter" left unmet was claimed done): one plain fact each, so the answer never claims it. */
export const unmetNotes = (unmet: readonly { who: string; text: string }[] | undefined, tree: readonly TreeNode[]): string[] =>
  [...new Set((unmet ?? []).map((u) => `${tree.find((n) => n.id === u.who)?.name ?? u.who}'s "${u.text}" is not met by the plan yet: no change the planner tried could fit it into the meals, so it was not done. Say so plainly.`))];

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

/** The days the chat's whole-plan view covers (owner, 10 Dec): the first planned day from today and the six after it, by date
 *  (Thursday to next Wednesday), never a calendar week. The message lists at most MAX_CHAT_DAYS of them and names the rest
 *  (render.ts). */
export const CHAT_PLAN_DAYS = 7;
/** The meals of `meals` for CHAT_PLAN_DAYS days from the first planned day on or after `today`; all of them when none falls
 *  there. From the first planned day, not from today (live run 15 Dec: planned Wednesday to Tuesday on a Tuesday with nothing
 *  left today, the window ended on Monday and Tuesday was in no line of the message). */
export function weekFrom(meals: readonly PlannedMeal[], today: string): PlannedMeal[] {
  const start = meals.map((m) => m.date).filter((d) => d >= today).sort()[0] ?? today;
  const last = addDays(start, CHAT_PLAN_DAYS - 1);
  const hit = meals.filter((m) => m.date >= start && m.date <= last);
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

/** Words as compared for removed dishes: each word as dishKey has it (no plural s), padded. */
const claimWords = (t: string): string => ` ${t.split(/[^A-Za-z0-9]+/).filter(Boolean).map(dishKey).join(" ")} `;
const removedFrom = (m: PlannedMeal | undefined, dish: string): string[] => {
  const k = dishKey(dish);
  return (m?.status === "cook" ? m.plates : []).filter((p) => p.dishes.some((d) => dishKey(d) === k)).map((p) => p.who);
};

/** The read's removals kept only where the family's own new lines name them (fix round 3: "make egg curry for everyone" was read as
 *  removing Steamed rice). Plumbing by text: a removed dish is grounded when its dishKey appears as whole words in the lines, or
 *  one of its words of three letters or more does ("separate egg" grounds "Boiled eggs"; counts and plurals are one dish). */
export function groundedRemovals<T extends { remove?: string[] }>(lines: readonly string[], touches: readonly T[]): T[] {
  const text = claimWords(lines.join(" "));
  const grounded = (dish: string) => { const k = dishKey(dish); return !!k && (text.includes(` ${k} `) || k.split(" ").some((w) => w.length >= 3 && text.includes(` ${w} `))); };
  return touches.map((t) => (t.remove?.length ? { ...t, remove: t.remove.filter(grounded) } : t));
}

/** The removals they asked for that a plate of that meal (`after`, as saved) still holds, one line each in code's words, from the
 *  rows: "Egg curry is still on Tuesday dinner: it could not be taken off this time." A fact, never a claim it is off. */
export function stillOnLines(after: readonly PlannedMeal[], removed: readonly { meal: string; dish: string }[]): string[] {
  const out: string[] = [];
  for (const key of [...new Set(removed.map((r) => r.meal))]) {
    const m = after.find((x) => mealKey(x) === key);
    const still = removed.filter((r) => r.meal === key && removedFrom(m, r.dish).length).map((r) => r.dish);
    if (!still.length) continue;
    const [date, ...rest] = key.split(" ");
    out.push(`${andList(still)} ${still.length > 1 ? "are" : "is"} still on ${weekdayLong(date)} ${rest.join(" ").toLowerCase()}: it could not be taken off this time.`);
  }
  return out;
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

/** The planner's own open questions the next read must see to read a bare answer ("the moong one"): the which-dish question and
 *  the number question, as open questions with their own ids (owner, 15 Dec; the nutrition offer's pattern). */
export const WHICH_DISH_ID = "which_dish";
export function plannerAsks(setup: Stored["setup"]): OpenSetupQuestion[] {
  const out: OpenSetupQuestion[] = [];
  const w = setup.whichDish;
  if (w) out.push({ id: WHICH_DISH_ID, ask: `${w.ask} (asked about their words "${w.quote}": an answer that names one of ${andList(w.dishes)} is that same fact about the dish it names: write it as dish_contents or nutrition.dishes for that dish)` });
  const n = setup.nutritionAsk;
  if (n?.text) out.push({ id: NUTRITION_ASK_ID, ask: `${n.text} (the planner asked this${n.number.length ? "; a daily number they give is a nutrition target; \"number_none\" is their saying they have none" : ""})` });
  return out;
}

export function cycle(d: CycleDeps) {
  /** What was eaten (or is planned) in the days before `start`. */
  const history = (start: string) => d.plans.list(addDays(start, -HISTORY_DAYS), addDays(start, -1)).map(asPlanned);
  const inOrder = (stored: Stored, meals: StoredMeal[]): PlannedMeal[] => inDayOrder(meals.map(asPlanned), slotsToRead(stored.household.routine.meals).map((m) => m.name));
  /** The setup week's days still open, once the family has answered the first plan (an OK, or feedback on it) and setup is
   *  not done; else null. */
  const restOfSetupWeek = (stored: Stored, today: string): { from: string; days: number } | null => {
    const { firstPlan } = stored.setup;
    if (!firstPlan || setupTold(stored.setup)) return null;
    const planned = new Set(d.plans.list(firstPlan.from, addDays(firstPlan.from, SETUP_WEEK_DAYS - 1)).map((m) => m.date));
    return restOfWeek(firstPlan.from, today, planned, stored.household.routine.meals);
  };
  /** How the chat names people and orders a day (render.ts): the owner by their name, never "self"; the family's slots. */
  const view = (stored: Stored) => {
    const tree = namedTree(stored.household.tree, ownerName(stored.household.tree, stored.setup.chat));
    // Each tracked person's day under the days a message shows (none, and no key, with nobody tracked).
    const numbers = d.numbers;
    const nutrition = numbers && tracked(stored.household).length ? nutritionLines(stored.household, tree, (dish) => numbers.of(dish), (date) => d.plans.list(date, date)) : undefined;
    // The dishes the family added to a meal, listed where the day's numbers count them (live run 10).
    return { tree, slots: stored.household.routine.meals, ...(nutrition ? { nutrition, added: addedShown(stored.household) } : {}) };
  };
  /** Every planned meal from `from` on, in day and slot order: the whole plan the family is shown after a change. */
  const planAhead = (stored: Stored, from: string): PlannedMeal[] => inOrder(stored, d.plans.list(from, addDays(from, AHEAD_DAYS - 1)));
  /** The target gaps on a plan as it is (no model call): code's own check, as the loop's. None when no one is tracked. */
  const gapsNow = (h: Household, plan: PlannedMeal[]): Gap[] => {
    if (!d.numbers || !tracked(h).length) return [];
    const book = d.numbers;
    return targetGaps(dayNumbers(plateNumbers(plan, h, (x) => book.of(x), { leftovers: true })), h, plan);
  };
  /** What the last plan run left: the portions it changed and the revise's reasons a day stayed short. Reset by each call that
   *  may say it. */
  let lastRun: { portions: PortionChanged[]; why?: { who: string; date: string; why: string }[] } = { portions: [] };
  /** The new dishes already saved for each calendar week the plan run touches (Monday to Sunday of every meal it holds or plans),
   *  earlier messages included: on meals the run does not hold, and on those it does. Each week counts against its own
   *  new-dish allowance (owner, 15 Dec). */
  /** The first date the new-dish allowance holds (owner, 15 Dec): 14 days after the first plan's first day (no first plan yet: this
   *  run's plan is the first). */
  const newFromOf = (stored: Stored, start: string): string => addDays(stored.setup.firstPlan?.from ?? start, 14);
  const weekNewOf = (range: readonly StoredMeal[], targets: readonly Target[], start: string): Record<string, { outside: string[]; inRange: string[] }> => {
    const held = new Set(range.map(mealKey));
    const newOf = (ms: StoredMeal[]) => [...new Set(ms.flatMap((m) => m.dishRows.filter((r) => r.new).map((r) => r.name)))];
    const newFrom = newFromOf(d.households.load(), start);
    const out: Record<string, { outside: string[]; inRange: string[] }> = {};
    for (const from of new Set([...targets.map((t) => t.date), ...range.map((m) => m.date), start].map(mondayOf))) {
      const week = d.plans.list(from, addDays(from, 6));
      out[from] = { outside: newOf(week.filter((m) => !held.has(mealKey(m)) && m.status === "cook" && m.date >= newFrom)), inRange: newOf(week.filter((m) => held.has(mealKey(m)))) };
    }
    return out;
  };
  /** A person's target as said short (setup.shortSaidAs): who, the nutrient and its bounds, so a changed target is new again. */
  const keyOf = (who: string, t: { nutrient: string; min?: number | null; max?: number | null }) => `${who}|${t.nutrient}|${t.min ?? ""}|${t.max ?? ""}`;
  const shortKey = (g: Gap) => keyOf(g.who, g.target);
  /** What a short target was said as (owner, 20 Dec: said once; again when its numbers change or a new week is planned): the
   *  week of its first short day and the range of its day totals as said. */
  // Fix round 5 (live 15 t8): the said days are kept as a span, first to last day, not as the week of the first day only. A later
  // answer showing Monday, after Sunday to Sunday was said, is nothing new.
  const shortSig = (gs: readonly Gap[]): string => {
    const kcal = gs[0]!.target.nutrient === "kcal", ns = gs.map((g) => (kcal ? Math.round(g.have / 10) * 10 : Math.round(g.have)));
    const dates = [...gs].map((g) => g.date).sort();
    return `${dates[0]!}..${dates.at(-1)!}|${Math.min(...ns)}-${Math.max(...ns)}`;
  };
  const parseSig = (s: string | undefined) => { const m = s?.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})\|(-?\d+)-(-?\d+)$/); return m ? { from: m[1]!, to: m[2]!, lo: Number(m[3]), hi: Number(m[4]) } : null; };
  /** Said already: every day now in a week the span said covers, and no day total further from the target than the range said (a
   *  question showing one day of it says nothing new); a day of another week (a new week planned) is new, and so is a new low on
   *  an "at least" target or a new high on an "at most" one (live 16 t9b: a day moving closer to a minimum was said again). */
  const saidAlready = (was: string | undefined, now: string, t: { min?: number | null; max?: number | null }): boolean => {
    const a = parseSig(was), b = parseSig(now);
    return !!a && !!b && mondayOf(b.from) >= mondayOf(a.from) && mondayOf(b.to) <= mondayOf(a.to)
      && (typeof t.min !== "number" || b.lo >= a.lo) && (typeof t.max !== "number" || b.hi <= a.hi);
  };
  /** What a target is said as from now: the span and range said before widened by these (fix round 5: an answer naming one day of
   *  it narrowed what was said, and the next one said the shortfall again). */
  const widened = (was: string | undefined, now: string): string => {
    const a = parseSig(was), b = parseSig(now);
    if (!a || !b) return now;
    return `${a.from < b.from ? a.from : b.from}..${a.to > b.to ? a.to : b.to}|${Math.min(a.lo, b.lo)}-${Math.max(a.hi, b.hi)}`;
  };
  const byKey = (gaps: readonly Gap[]) => { const out = new Map<string, Gap[]>(); for (const g of gaps) out.set(shortKey(g), [...(out.get(shortKey(g)) ?? []), g]); return out; };
  /** The targets these gaps say short, kept as said, with the day and what was said (the last 50). */
  const markSaid = (gaps: readonly Gap[]) => {
    if (!gaps.length) return;
    const cur = d.households.load(), had = cur.setup.shortSaid ?? [], as = { ...(cur.setup.shortSaidAs ?? {}) };
    for (const [k, gs] of byKey(gaps)) as[k] = { on: d.today(), sig: widened(as[k]?.sig, shortSig(gs)) };
    const keys = [...new Set(gaps.map(shortKey))].filter((k) => !had.includes(k));
    d.households.save({ ...cur, setup: { ...cur.setup, shortSaid: [...had, ...keys].slice(-50), shortSaidAs: Object.fromEntries(Object.entries(as).slice(-50)) } }, "app");
  };
  /** When the family was told a person's target is not reachable with their meals, by its saved bounds (loop.ts told). */
  const toldOf = (h: Household) => (who: string, nutrient: string): string | null => {
    const t = h.tree.find((n) => n.id === who)?.targets?.find((x) => x.nutrient === nutrient);
    return t ? d.households.load().setup.shortSaidAs?.[keyOf(who, t)]?.on ?? null : null;
  };
  /** Who the reply goes to when no lines come with the call (update_plan, a plan message): the person of the family's last line read. */
  /** Only a line read in the last half hour (review M2): a scheduled or group plan message days later names everyone. */
  const lastSpeaker = (stored: Stored): string | null => {
    const last = stored.setup.chat.filter((l) => l.who !== ASSISTANT).slice(-1);
    const at = Date.parse(last[0]?.at ?? "");
    return !last.length || Number.isNaN(at) || Date.now() - at > 30 * 60_000 ? null : speakerId(stored.household.tree, last);
  };
  /** The gaps as still_short facts (facts.ts shortOf, people as the chat names them), each with what stands in the way of it
   *  (inTheWay.ts: the family's rules as plate changes, with the day totals code computed). Said only when new (owner, 20 Dec: the
   *  first time, when its numbers change or a new week is planned), or for the people in `force` (their numbers or meals asked
   *  about; true: everyone, a week plan). */
  const gapFacts = async (h: Household, gaps: Gap[], plan: PlannedMeal[], speaker: string | null = null, checked: ReadonlyMap<string, number> = new Map(),
    force: ReadonlySet<string> | true = new Set()): Promise<Short[]> => {
    gaps = gaps.filter((g, n) => gaps.findIndex((x) => x.who === g.who && x.date === g.date && x.target.nutrient === g.target.nutrient) === n);
    const had = d.households.load().setup.shortSaidAs ?? {};
    const groups = [...byKey(gaps)];
    const fresh = groups.filter(([k, gs]) => force === true || force.has(gs[0]!.who) || !saidAlready(had[k]?.sig, shortSig(gs), gs[0]!.target));
    if (fresh.length < groups.length) d.log(`still short, said before and unchanged, not said again: ${groups.filter((g) => !fresh.includes(g)).map(([k]) => k).join(", ")}`);
    gaps = fresh.flatMap(([, gs]) => gs);
    if (!gaps.length) return [];
    markSaid(gaps);
    const cur = d.households.load();
    const names = namedTree(h.tree, ownerName(h.tree, cur.setup.chat));
    // The meals the family set on the Week page on those days: never planned over, said when a day is short (live run 11).
    const dates = gaps.map((g) => g.date).sort();
    const held = new Set(d.plans.list(dates[0]!, dates.at(-1)!).filter((m) => m.edited).map(mealKey));
    const way = d.numbers ? await inTheWay(d.ask, { household: h, plan, gaps, numbers: d.numbers, facts: (await d.facts?.().catch(() => null)) ?? null, log: d.log }) : new Map<string, string[]>();
    return fresh.flatMap(([, gs]) => {
      const options = way.get(`${gs[0]!.who}|${gs[0]!.target.nutrient}`) ?? [];
      return shortOf(gs, names, speaker, lastRun.why, held, checked).map((x) => (options.length ? { ...x, options } : x));
    }).sort((a, b) => a.date.localeCompare(b.date));
  };
  /** The setup's first plan as it was sent (owner, 10 Dec), from its saved rows: its days in full under its title, no link. */
  const firstPlanAgain = (stored: Stored): { text: string; days: ReadonlySet<string> } | null => {
    const fp = stored.setup.firstPlan;
    const meals = fp ? inOrder(stored, d.plans.list(fp.from, fp.to)) : [];
    if (!fp || !meals.length) return null;
    return { text: messageText({ title: rangeTitle(fp.from, fp.to), meals, ...view(stored), link: null }), days: new Set(shownDates(meals)) };
  };

  /** Storage only: a question the family is actually sent is kept like the read's, so the next reply sees it and never asks it again. */
  function keepQuestion(text: string | null, at: string) {
    if (!text) return;
    const cur = d.households.load();
    if (cur.setup.questions.some((q) => q.text === text && !q.closed)) return;
    d.households.save({ ...cur, setup: { ...cur.setup, questions: [...cur.setup.questions, { text, at }].slice(-QUESTIONS_KEPT) } }, "app");
  }
  /** The plan's dishes on tracked plates with no numbers, and tracked people's default portions of their dishes with none, in the
   *  one numbers call (loop.ts readUnknownNumbers; round 6 fix I1); a failed call keeps nothing (not counted, asked again the next
   *  time a plan is made or tracking turns on). */
  const readPlanNumbers = async (h: Household, plan: PlannedMeal[]): Promise<Household> => {
    const book = d.numbers;
    if (!book || !plan.length || !tracked(h).length) return h;
    const got = await readUnknownNumbers(d.ask, h, plan, book, (dish) => book.of(dish), d.log, (await d.facts?.().catch(() => null)) ?? null);
    return withPortions(h, got.added);
  };
  /** The family's portions read-back when tracking turns on (owner, 16 Dec: one message for the house; messages.ts readBack):
   *  each person with a home plate on the plan (everyone, when nobody has one yet) by their life stage from Flock's age, else the
   *  one the numbers read sized their portions for (round 7 fix I1), else no stage word; then tomorrow's home meals (the next
   *  planned day's, named, when tomorrow has none), one line a person, each dish with their portion. Meals away are left out, and
   *  so is an infant (not counted).
   *  `names`: the tree as the chat names people; the speaker is "you". */
  const readBackOf = async (h: Household, plan: readonly PlannedMeal[], speaker: string | null, names: readonly TreeNode[]): Promise<{ text: string; assumed: string; meals: PlannedMeal[] }> => {
    const stages = portionPeople(h, (await d.facts?.().catch(() => null)) ?? null);
    // An infant is not planned (owner, 16 Dec): never named here, their plate never shown.
    const people = tracked(h).filter((p) => stages.find((x) => x.id === p.id)?.stage !== "infant");
    const nameOf = (p: TreeNode) => (p.id === speaker ? "you" : names.find((n) => n.id === p.id)?.name ?? p.name);
    const order = slotsToRead(h.routine.meals).map((m) => m.name.toLowerCase());
    const rank = (meal: string) => order.indexOf(meal.toLowerCase()) + 1 || 99;
    const tomorrow = addDays(d.today(), 1);
    const mealsOn = (date: string) => plan.filter((m) => m.date === date && m.status === "cook").sort((a, b) => rank(a.meal) - rank(b.meal)).flatMap((m) => {
      const plates = platesFor(m, presentAt(h.tree, h.routine.where, m.date, m.meal, h.routine.meals), h.tree);
      const lines = people.flatMap((person) => {
        const dishes = plates.find((p) => p.who === person.id)?.dishes ?? [];
        const name = nameOf(person);
        return dishes.length ? [{ name: name === "you" ? "You" : name, who: person.id, dishes: dishes.map((dish) => {
          const n = d.numbers?.of(dish) ?? null;
          return { dish, count: n ? servingsOf(dish, n, m.meal, person, person.needs ?? [], m.date) : null, unit: n?.unit ?? "piece" };
        }) }] : [];
      });
      return lines.length ? [{ meal: m.meal, plates: lines }] : [];
    });
    const dates = [...new Set(plan.map((m) => m.date))].sort();
    const date = dates.filter((x) => x >= tomorrow).find((x) => mealsOn(x).length) ?? null;
    const shown = date ? mealsOn(date) : [];
    // The dishes counted on a person's plates shown (live run 6: the line named Anay for four rows on other days, over plates all
    // "not counted yet"): only they say someone has a portion assumed, and only their rows give the stage word, after the age.
    const counted = (p: TreeNode) => shown.flatMap((m) => m.plates.filter((q) => q.who === p.id).flatMap((q) => q.dishes.filter((y) => y.count !== null).map((y) => y.dish)));
    // No day to show (nothing planned ahead): the people with a portion of any dish, as before.
    const listed = date ? people.filter((p) => counted(p).length) : people.filter((p) => (p.portions ?? []).some((r) => r.dish && !r.extra));
    const rowStage = (p: TreeNode) => {
      const dishes = date ? counted(p).map(dishKey) : null;
      return p.portions?.find((r) => r.by === "model" && r.stage && !!r.dish && (!dishes || dishes.includes(dishKey(r.dish))))?.stage ?? null;
    };
    const who = listed.map((p) => ({ name: nameOf(p), stage: stages.find((x) => x.id === p.id)?.stage ?? rowStage(p) }));
    return { text: readBack(who, date ? (date === tomorrow ? "Tomorrow" : weekdayLong(date)) : null, shown), assumed: readBack(who, null, []),
      meals: date ? plan.filter((m) => m.date === date && m.status === "cook") : [] };
  };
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

  /** Loop and save what changed (no reply call: the Butler words the reply from the facts, round 4). `shown`: the plan the family
   *  sees, read after saving. */
  async function planRun(o: { stored: Stored; range: StoredMeal[]; start: string; targets: Target[]; trace: string[]; shown: () => PlannedMeal[]; changedNeeds: ReadonlySet<string> | null;
    /** Saved only, nothing said (the rolling top-up: the reminders show the meals). */
    quiet?: boolean;
    /** The meals the family is shown out of `shown()`, given the changed ones; all of them when not given. */
    pick?: (changed: PlannedMeal[], all: PlannedMeal[]) => PlannedMeal[];
    /** The change the family asked for, in their words (owner, 20 Dec): every unlocked meal of the range may change for it, and
     *  the plan returns only those it changes. Its locked meals are lockedSoon's (today's too close to cook too), a meal they
     *  named excepted. */
    change?: string | null;
    /** Meals of the range no round may change (a week planned again: lockedSoon's), beside the ones already locked. */
    hold?: ReadonlySet<string> }) {
    const today = d.today();
    const targets = withOptions(o.targets, o.range);
    const named = new Set(targets.map(mealKey));
    // A meal the family named is never held by its Week-page edit (fix round 6, ruling 8); a past one always is.
    const past = pastOf(o.range, today);
    const locked = new Set([...(o.change ? lockedSoon(o.range, today, d.time?.(), o.stored.household.routine.meals) : lockedOf(o.range, today))].filter((k) => past.has(k) || !named.has(k)));
    const loop: LoopResult = await planLoop(d.ask, d.score, { household: o.stored.household, today, range: o.range.map(asPlanned), targets, ...(o.change ? { change: o.change } : {}),
      locked: o.hold?.size ? new Set([...locked, ...o.hold]) : locked, history: history(o.start), dishNotes: d.dishNotes(), newDishesPerWeek: d.newDishesPerWeek(), changedNeeds: o.changedNeeds,
      asked: Object.fromEntries(o.range.filter((m) => m.asked.length).map((m) => [mealKey(m), m.asked])), ...(d.contents ? { contents: d.contents } : {}), ...(d.numbers ? { numbers: d.numbers, facts: (await d.facts?.().catch(() => null)) ?? null } : {}),
      told: toldOf(o.stored.household),
      ...(o.quiet ? {} : { weekNew: weekNewOf(o.range, targets, o.start), ...(d.dishNames ? { familyDishes: d.dishNames(), newFrom: newFromOf(o.stored, o.start) } : {}) }) }, d.log);
    o.trace.push(...loop.trace);
    if (!loop.ok) return loop;
    const order = slotsToRead(o.stored.household.routine.meals).map((m) => m.name);
    loop.changed = inDayOrder(loop.changed, order);
    loop.plan = inDayOrder(loop.plan, order);
    d.plans.save(loop.changed, "app", new Set(loop.newToFamily));
    d.plans.saveScores(loop.scores.items.filter((x) => x.kind === "meal").map((x) => ({ date: x.id.slice(0, 10), meal: x.id.slice(11), ok: x.ok, why: x.why, quality: x.quality })));
    // Dishes the family added to a meal past the plan's history are never read again: they go (review M5).
    d.households.pruneAdded(addDays(today, -HISTORY_DAYS), "app");
    // Default portions the run read for the kept plan's dishes (round 6), onto the household as saved now; then each portion a
    // revise changed at a meal, as that person's model row for the dish at that date and meal (owner, 16 Dec). A meal re-planned
    // drops the rows an earlier revise set for it, and rows for past days go (review I2).
    const changedPortions = loop.changed.some((m) => m.portions?.length);
    const cur = d.households.load();
    const tree = !loop.portions?.size ? cur.household.tree : cur.household.tree.map((n) => {
      const rows = (loop.portions?.get(n.id) ?? []).filter((r) => !(n.portions ?? []).some((x) => x.dish && dishKey(x.dish) === dishKey(r.dish) && !x.extra && !x.date));
      return rows.length ? { ...n, portions: [...(n.portions ?? []), ...rows] } : n;
    });
    const withRows = { ...cur.household, tree };
    const household = withMealPortions(withRows, loop.changed, { before: o.range.map(asPlanned), today, ...(d.numbers ? { numbersOf: d.numbers.of } : {}) });
    if (household !== withRows || tree !== cur.household.tree) {
      d.households.save({ ...cur, household }, "app");
      // The run's caller shows the plan and its gaps from o.stored: its people's rows as saved now, so a dish the run brought in
      // is counted on its day (never a partial day for a row just saved).
      o.stored.household = { ...o.stored.household, tree: household.tree };
    }
    if (!o.quiet) lastRun = { portions: [...lastRun.portions, ...(changedPortions ? portionsSaid(loop.changed, namedTree(o.stored.household.tree, ownerName(o.stored.household.tree, o.stored.setup.chat))) : [])],
      why: [...(lastRun.why ?? []), ...loop.changed.flatMap((m) => (m.heldShort ?? []).map((x) => ({ ...x, date: m.date })))] };
    const all = o.shown();
    const shown = o.pick ? o.pick(loop.changed, all) : all;
    // What code still finds wrong after the last round (loop.ts unfixed: a shape, a slot's list, a hard "no X") goes to the log
    // only (owner, 10 Dec: the check's own words reached the chat; code never takes a dish off a plate): loop.ts logs it.
    return { ...loop, shown };
  }
  /** Each portion a run changed at a meal that now counts (a count the family set wins: servingsOf) and differs from the person's
   *  usual one, in plain words for the answer's `changed`: "Ravi: 4 boiled eggs (usually 2)". `names`: the tree as the chat names
   *  people. */
  const portionsSaid = (meals: readonly PlannedMeal[], names: readonly TreeNode[]): PortionChanged[] => {
    const h = d.households.load().household;
    return meals.flatMap((m) => (m.portions ?? []).flatMap((p) => {
      const person = h.tree.find((n) => n.id === p.who);
      if (!person) return [];
      const n = d.numbers?.of(p.dish) ?? null;
      const now = servingsOf(p.dish, n, m.meal, person, person.needs ?? [], m.date), usual = servingsOf(p.dish, n, m.meal, person, person.needs ?? []);
      if (now === null || now === usual) return [];
      const name = names.find((x) => x.id === p.who)?.name ?? person.name;
      const say = (c: number) => amountText(c, n?.unit, p.dish.toLowerCase());
      return [{ date: m.date, meal: m.meal, text: `${name}: ${say(now)}${usual !== null ? ` (usually ${say(usual)})` : ""}` }];
    }));
  };
  /** The plan's view, the template the Butler sends unchanged (owner, 15 Dec): the meals by day with each tracked person's numbers
   *  line under each day (at most MAX_CHAT_DAYS days, the rest named as on the Week page), and the days it shows. `whole`: the
   *  whole plan ahead, from its first planned day, with the Week page link (`link`, else this week's) last. `title` above it when
   *  given ("Wednesday to Friday is planned."). */
  const planView = (stored: Stored, meals: PlannedMeal[], today: string, whole: boolean, title = "", link?: string): { text: string; days: ReadonlySet<string> } => {
    const shown = whole ? weekFrom(meals, today) : meals;
    const text = messageText({ title, meals: shown, ...view(stored), link: whole ? link ?? d.link(mondayOf(today)) : null, weekLink: d.link(mondayOf(today)) }).replace(/^\n+/, "");
    return { text, days: new Set(shownDates(shown)) };
  };
  /** The meals an answer lists after the first plan, as facts (render.ts mealFacts), with each tracked person's whole-day totals for
   *  each date listed (review 2 I9: every meal of that day counted, never only the meals listed; facts.ts DayTotal: the plates and
   *  their numbers stay on the Week page). `link`: the Week page, when the whole plan or a week is the subject. */
  const listedFacts = (stored: Stored, meals: readonly PlannedMeal[], link?: string | null): Pick<Facts, "meals" | "week_link" | "nutrition"> => {
    const { tree } = view(stored);
    const book = d.numbers, h = d.households.load().household;
    const days = [...new Set(meals.map((m) => m.date))].flatMap((date) => d.plans.list(date, date).map(asPlanned));
    const totals = book && meals.length && tracked(h).length ? dayTotals(dayNumbers(plateNumbers(days, h, (x) => book.of(x), { leftovers: true })), tree) : [];
    return { meals: mealFacts(meals, tree, stored.household.routine.meals), ...(link ? { week_link: link } : {}), ...(totals.length ? { nutrition: totals } : {}) };
  };
  /** With tracking on, a short note naming the dishes of these meals not counted yet (no numbers), so the day totals are read as
   *  partial (5.7.0-beta.8); null when every dish is counted or tracking is off. */
  const uncountedNote = (h: Household, meals: readonly PlannedMeal[]): string | null => {
    const book = d.numbers;
    if (!book || !tracked(h).length) return null;
    const missing = [...new Set(meals.flatMap((m) => (m.status === "cook" ? m.dishes : [])).filter((x) => !book.of(x)))];
    return missing.length ? `Not counted yet: ${andList(missing)} (no numbers yet, so the day totals leave ${missing.length === 1 ? "it" : "them"} out).` : null;
  };
  /** The targets still missed that bear on this turn (round 4, owner 15 Dec: never on an unrelated reply): every tracked person's
   *  gaps on the days the turn's plan covers (`shownDays`, shownDates: the planned week when the plan is shown, a one-meal answer's
   *  one day, none when no plan is shown), and the gaps of the people whose own numbers were this turn's topic (`topic`:
   *  tracking, targets or portions changed), on any day ahead. */
  const gapsToSay = (h: Household, plan: PlannedMeal[], shownDays: ReadonlySet<string>, topic: ReadonlySet<string>): Gap[] =>
    gapsNow(h, plan).filter((g) => shownDays.has(g.date) || topic.has(g.who));
  /** How many whole days of each tracked person with a target gapsToSay checks (the same days: shown, or any for a topic person;
   *  null shownDays: every day), so a target short on all of them is said as not reachable (facts.ts shortFacts; owner, 19 Dec). */
  const daysChecked = (h: Household, plan: PlannedMeal[], shownDays: ReadonlySet<string> | null, topic: ReadonlySet<string> = new Set()): Map<string, number> => {
    const out = new Map<string, number>();
    if (!d.numbers || !tracked(h).length) return out;
    const book = d.numbers;
    const aims = new Set(tracked(h).filter((p) => p.targets?.length).map((p) => p.id));
    for (const x of dayNumbers(plateNumbers(plan, h, (k) => book.of(k), { leftovers: true }))) {
      if (x.partial || !aims.has(x.who) || !(shownDays === null || shownDays.has(x.date) || topic.has(x.who))) continue;
      out.set(x.who, (out.get(x.who) ?? 0) + 1);
    }
    return out;
  };

  /** set_tracking { on, who? } (round 4 C; owner 16 Dec: one family-level switch): nutrition tracking on or off for the whole
   *  family: no read of the family's words, no plan, score or search, nothing owed. `who`: the sender, for "you" (else the person
   *  of the last line read in 30 minutes). On: `saved`, everyone's portions read back by meal in one view (readBackOf), and the
   *  daily targets still missed on the plan ahead as `still_short` (only people who stated a target have any; everyone else is
   *  told their numbers only). The plan's dishes with no numbers and everyone's portions of the dishes with none (by life stage)
   *  are read in one call; a failed call keeps nothing, the dishes say "not counted yet" and are asked again next time. Off:
   *  `saved` only; portions and targets are kept. An open NUTRITION_OFFER question is closed by turning tracking on. Already as
   *  asked: a note. */
  async function setTracking(on: boolean, by: string, sender?: string | null): Promise<TrackingResult> {
    const facts = noFacts();
    const stored = d.households.load();
    const dynamic = afterFirstPlan(stored.setup);
    const names = view(stored).tree;
    if (!!trackingOf(stored.household)?.on === on) { facts.notes.push(`Tracking is already ${on ? "on" : "off"} for the family.`); return { ok: true, facts, dynamic }; }
    let household = withTracking(stored.household, on);
    const speaker = sender?.trim() ? speakerId(names, [{ who: sender }]) : lastSpeaker(stored);
    facts.saved.push(...nutritionSaved(stored.household, household, speaker, names));
    d.log(`set_tracking: family ${on ? "on" : "off"}`);
    const now = new Date().toISOString();
    // A yes to the planner's offer to track, given here, answers it: the family's next line is not read as its answer.
    // The offer as worded before 16 Dec may still be open in a home (review M3): it is the same offer.
    const offer = (t: string) => t === NUTRITION_OFFER || t === "Want me to track protein, carbs and calories for anyone?";
    const questions = on ? stored.setup.questions.map((q) => (offer(q.text) && !q.closed ? { ...q, closed: now } : q)) : stored.setup.questions;
    const save = (h: Household) => { const cur = d.households.load(); d.households.save({ ...cur, household: h, setup: { ...cur.setup, questions } }, by); };
    if (!on) { save(household); return { ok: true, facts, dynamic }; }
    const plan = planAhead({ ...stored, household }, d.today());
    // The plan's dishes with no numbers yet and the portions with none, in one call: none when everything is known (tracking
    // back on keeps the model rows it had).
    household = await readPlanNumbers(household, plan);
    save(household);
    const back = await readBackOf(household, plan, speaker, names);
    facts.view = back.text;
    // After the first plan (owner 19 Dec): no read-back to send; whose portions were assumed is a fact, and the day it shows is
    // listed with each person's day totals (the plates and their numbers stay on the Week page, which the link opens).
    if (back.assumed) facts.notes.push(back.assumed);
    if (back.meals.length) Object.assign(facts, listedFacts({ ...stored, household }, back.meals, d.link(mondayOf(back.meals[0]!.date))));
    const uncounted = uncountedNote(household, plan);
    if (uncounted) facts.notes.push(uncounted);
    const gaps = gapsNow(household, plan);
    markSaid(gaps);
    facts.still_short = shortOf(gaps, names, speaker, [], new Set(), daysChecked(household, plan, null));
    return { ok: true, facts, dynamic };
  }

  /** The planner's own nutrition question for this answer, if any (nutritionAsk.ts), saved open for the next reply and its keys
   *  kept so nothing is asked twice. `before`: the household before this turn's changes. */
  async function nutritionAskNow(before: Household, speaker: string | null): Promise<AskFact | null> {
    const facts = (await d.facts?.().catch(() => null)) ?? null;
    const cur = d.households.load(), now = new Date().toISOString();
    const nAsk = nutritionAskOf(before, cur.household, cur.setup.nutritionAsked ?? [], speaker, now, facts, cur.setup.nutritionLeft ?? null);
    if (!nAsk) { if (cur.setup.nutritionLeft) d.households.save({ ...cur, setup: { ...cur.setup, nutritionLeft: null } }, "app"); return null; }
    d.households.save({ ...cur, setup: { ...cur.setup, nutritionAsk: nAsk.open, nutritionAsked: [...(cur.setup.nutritionAsked ?? []), ...nAsk.keys], nutritionLeft: null } }, "app");
    if (cur.setup.firstPlan) keepQuestion(nAsk.ask.text, now);
    d.log(`nutrition ask: ${nAsk.keys.join(", ")}`);
    return nAsk.ask;
  }

  /** The update_plan run in flight: a second call waits for it. */
  let updating: Promise<unknown> = Promise.resolve();
  /** update_plan (owner, 10 Dec; 20 Dec): re-plans for the change tell handed over (plan_update: the change in the family's words
   *  and the meals they named, passed through the Butler as they are). Every unlocked meal ahead may change for it; the plan
   *  returns only those it changes. Failing, nothing changes. */
  function updatePlan(u: Partial<PlanUpdate> = {}): Promise<UpdatePlanResult> {
    const run = updating.then(() => updateFor({ change: u.change ?? null, meals: u.meals ?? [], needs: u.needs ?? [], likes: u.likes ?? [], kept: u.kept ?? [], targets: u.targets ?? [] })).then(withOpenAsk);
    updating = run.catch(() => undefined);
    return run;
  }
  /** The nutrition question tell opened this turn, on update_plan's answer too (live 10 t3): tell says to reply once, after
   *  update_plan, so the Butler replies from this answer and an ask only on tell's was dropped. Once (review R4-5): the first
   *  update_plan answer that carries it marks it sent, and no later one repeats it; it stays open until the family's next reply. */
  function withOpenAsk(r: UpdatePlanResult): UpdatePlanResult {
    const cur = d.households.load(), open = cur.setup.nutritionAsk;
    if (!open || open.sent) return r;
    const carries = r.facts.ask.some((a) => a.id === NUTRITION_ASK_ID);
    d.households.save({ ...cur, setup: { ...cur.setup, nutritionAsk: { ...open, sent: true } } }, "app");
    return carries ? r : { ...r, facts: { ...r.facts, ask: [...r.facts.ask, { id: NUTRITION_ASK_ID, text: open.text }] } };
  }
  async function updateFor(u: PlanUpdate): Promise<UpdatePlanResult> {
    const dynamic = afterFirstPlan(d.households.load().setup);
    /** What tell kept, from plan_update itself (review 2 I6), with whether the plan already fits it or was changed. */
    const keptOf = (plan: Kept["plan"]): Kept | undefined => (u.kept?.length ? { facts: u.kept, plan } : undefined);
    const changedNeeds: ReadonlySet<string> | null = u.needs?.length ? new Set(u.needs) : null;
    // Nothing to plan: what tell kept still goes with this answer (the plan was not checked for it).
    const nothing = (): UpdatePlanResult => { const kept = keptOf(null); return { ok: true, facts: { ...noFacts(), ...(kept ? { kept } : {}) }, nothing_owed: true, dynamic }; };
    const change = u.change?.trim() || null;
    if (!change && !u.meals.length) return nothing();
    lastRun = { portions: [] };
    const today = d.today();
    const ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    if (!ahead.length) { d.log("update_plan: no plan ahead, nothing to update"); return nothing(); }
    const stored = d.households.load();
    const keys = new Set(ahead.map(mealKey));
    // A meal named in chat overrides its Week-page edit (fix round 6, ruling 8): only a past one is left out.
    const locked = pastOf(ahead, today);
    // No meal handed over, but the change names one by its weekday and meal (fix round 5, live 15 t9b: "Change Tuesday dinner;
    // Viru said 'You pick.'" came with meals []): that meal is the one named.
    const asked = u.meals.length ? u.meals : change ? mealsNamedIn(change, ahead) : [];
    if (!u.meals.length && asked.length) d.log(`update_plan: no meal handed over, the change names ${asked.map(mealKey).join(", ")}`);
    const named = asked.filter((t) => keys.has(mealKey(t)) && !locked.has(mealKey(t)));
    const leftOut = asked.filter((t) => !named.includes(t));
    if (leftOut.length) d.log(`update_plan: ${leftOut.map(mealKey).join(", ")} not planned ahead or locked, left out`);
    const targets: Target[] = named.map((t) => ({ date: t.date, meal: t.meal, want: t.want ?? "", ...(t.remove?.length ? { remove: t.remove } : {}) }));
    const before = ahead.map(asPlanned);
    const trace: string[] = [];
    const facts = noFacts();
    // A meal they named that is left out is said, with why (review 2 M2): never left to read as changed.
    for (const t of leftOut) {
      const row = ahead.find((m) => mealKey(m) === mealKey(t));
      facts.notes.push(namedLeftOut(t, !row ? "not planned" : "past"));
    }
    // Failing, nothing changed: why, as a fact after the first plan (`failed`), as its `say` before it (as on stage).
    const failed = (code: string): UpdatePlanResult => { d.log(`update_plan failed (${code})`); return { ok: false, facts: { ...noFacts(), failed: COULD_NOT_UPDATE }, dynamic }; };
    // Every meal they named is left out (past, or not planned ahead) and nothing else rides with the change: nothing to plan, the
    // notes say why (a run over the rest of the week would change meals nobody asked about).
    if (asked.length && !named.length && !changedNeeds && !u.likes?.length && !u.targets?.length) {
      d.log("update_plan: every meal named is left out, nothing planned");
      return { ok: true, facts, dynamic };
    }
    let done: Awaited<ReturnType<typeof planRun>>;
    try {
      done = await planRun({ stored, range: ahead, start: today, targets, trace, shown: () => planAhead(stored, today), changedNeeds, change });
    } catch (e) {
      return failed(e instanceof Error ? e.message : String(e));
    }
    if (!done.ok) return failed(done.code);
    const likes = u.likes ?? [];
    const changed = done.changed;
    // A removal they asked for that is still on a plate is said from the rows (never claimed off).
    const removed = targets.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(before.find((m) => mealKey(m) === mealKey(t)), dish).length).map((dish) => ({ meal: mealKey(t), dish })));
    facts.notes.push(...stillOnLines(planAhead(stored, today), removed));
    const all = planAhead(stored, today);
    // A day whose meal the change dropped or emptied (a box) is a changed day too (owner, 10 Dec), as tell shows it.
    const days = new Set([...changed.map((m) => m.date), ...changedDates(before, all)]);
    d.log(days.size ? `update_plan: ${changed.map(mealKey).join(", ") || "a meal dropped"} planned again` : "update_plan: nothing had to change");
    const { tree } = view(stored);
    // A new like the plan placed nowhere waits for the next plan (5.7.0-beta.8): said as such, never as not met. Placed only when
    // its dish is on a changed meal, brought there by this change (fix round 3: whatever else changed).
    const waiting = likes.filter((l) => !changed.some((m) => {
      const was = before.find((x) => mealKey(x) === mealKey(m));
      const had = new Set((was ? [...was.dishes, ...was.plates.flatMap((p) => p.dishes)] : []).map(dishKey));
      return [...m.dishes, ...m.plates.flatMap((p) => p.dishes)].some((d) => !had.has(dishKey(d)) && likeNames(l.text, d));
    }));
    const unmet = (done.unmet ?? []).filter((x) => !waiting.some((y) => y.id === x.id));
    facts.notes.push(...unmetNotes(unmet, tree));
    if (waiting.length) facts.next_plan = waiting.map((x) => `${tree.find((n) => n.id === x.who)?.name ?? x.who}: ${x.text}`);
    facts.changed = withPortionChanges(changedMeals(before, all, tree, undefined, d.households.load().household), lastRun.portions, all, tree);
    // The view (before the first plan, the message sent as written): each changed day in full, the whole plan when most of it
    // changed. Nothing changed: no view. After it, the whole plan's meals and the Week page link only when most of it changed;
    // with nothing changed and nothing still on, the plan already fits.
    const shown = days.size ? wholeDays(all, changeShown(all, changed, { planQuestion: null, planMeals: [] }), days) : [];
    const whole = shown.length > 0 && wholePlanShown(shown, all);
    if (shown.length) { const pv = planView(stored, shown, today, whole, "Updated the plan:"); facts.view = pv.text; facts.viewDates = [...pv.days].sort(); }
    if (whole) Object.assign(facts, listedFacts(stored, weekFrom(all, today), d.link(mondayOf(today))));
    // The changed meals' days carry each tracked person's day totals too (5.7.0-beta.8: a portion change said with no numbers).
    else if (dynamic && facts.changed.length) {
      const onDays = all.filter((m) => facts.changed.some((c) => c.date === m.date));
      const nutrition = listedFacts(stored, onDays).nutrition;
      if (nutrition?.length) facts.nutrition = nutrition;
      const uncounted = uncountedNote(d.households.load().household, onDays);
      if (uncounted) facts.notes.push(uncounted);
    }
    // The scorer found the change not made and nothing changed (review 2 I7): said as not done, never as fitting already.
    if (!days.size && done.askFailed && !unmet.length && !facts.next_plan?.length) facts.notes.push(NOT_FITTED);
    else if (!days.size && !facts.notes.length && !facts.next_plan?.length) facts.notes.push(PLAN_FITS);
    const kept = keptOf(facts.changed.length ? "changed" : done.askFailed && !days.size ? null : "already fits");
    if (kept) facts.kept = kept;
    // Targets still missed on the shown days, said only when new (owner, 20 Dec). After the first plan the days shown are the
    // facts' own: the changed meals' days, or the whole plan's.
    const now = d.households.load().household;
    const shownDays = new Set(dynamic && !whole ? facts.changed.map((m) => m.date) : shownDates(whole ? weekFrom(shown, today) : shown));
    // A target set or changed by this message (fix round 5): its shortfall is checked on every day ahead and said, new, with what
    // stands in the way of it.
    const aimed = new Set((u.targets ?? []).filter((id) => now.tree.some((n) => n.id === id)));
    facts.still_short = await gapFacts(now, gapsToSay(now, all, shownDays, aimed), all, lastSpeaker(stored), daysChecked(now, all, shownDays, aimed), aimed);
    const nAsk = await nutritionAskNow(now, lastSpeaker(stored));
    if (nAsk) facts.ask.push(nAsk);
    return { ok: true, facts, dynamic };
  }

  async function message(lines: ChatLine[], opts: { by: string }): Promise<MessageResult> {
    const trace: string[] = [];
    const stored = d.households.load();
    // A line already read is never read again (a repeated call changes nothing): known by its message id, so the same words
    // with a new id ("yes", "show me this week's plan" said again) are a new message and read (round 4: keyed by words, a
    // second real "yes" was dropped forever). A line with no id is known by its words for WORDS_SEEN_MS. In one call, the same
    // id twice, or the same words with no id twice, is one line.
    const now0 = Date.now();
    const seen = new Set(stored.setup.read);
    const sameLine = (a: ChatLine, b: ChatLine) => (a.id || b.id ? a.id === b.id : textKey(a) === textKey(b));
    const fresh = lines.filter((l, n) => !wasRead(l, stored.setup.read, seen, now0) && lines.findIndex((x) => sameLine(x, l)) === n);
    const readKeys = [...stored.setup.read, ...fresh.flatMap((l) => readKeys0(l, now0))].slice(-1000);
    const none = { ok: true as const, facts: noFacts(), question: null, dynamic: afterFirstPlan(stored.setup), applied: [] as string[], trace };
    if (!fresh.length) return none;
    lastRun = { portions: [] };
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
      let household = stored.household;
      const facts = noFacts();
      if ("ambiguous" in pick) facts.ask.push({ id: RULES_PICK_ID, text: "Which one? Say its number." });
      else if (pick.item.kind === "need") {
        const id = pick.item.id, had = allNeeds(household).find((n) => n.id === id);
        if (had) household = applyChanges(household, { needs: { remove: [id] } }, today);
        (had ? facts.saved : facts.notes).push(had ? removedLine(pick.item, had.text) : "That one is not saved any more.");
      } else if (pick.item.kind === "one_meal") {
        // Back to the default: someone who can't eat the meal's dish gets one more easy dish on their plate.
        const had = !!household.routine.oneMeal;
        if (had) household = applyChanges(household, { routine: { oneMeal: { on: false } } }, today);
        (had ? facts.saved : facts.notes).push(had ? removedLine(pick.item, "") : "That one is not saved any more.");
      } else if (d.removeOption?.(pick.item.key, pick.item.meal, opts.by)) facts.saved.push(removedLine(pick.item, ""));
      else facts.notes.push("That one is not on your options any more.");
      d.log(`saved rules: ${"ambiguous" in pick ? "pick not clear, asked by number" : `removed ${pick.item.label}`}`);
      const at = new Date().toISOString();
      d.households.save({ household, setup: { ...stored.setup, read: readKeys, chat: [...stored.setup.chat, ...fresh.map((l) => ({ ...l, at }))].slice(-CHAT_KEPT),
        rules: "ambiguous" in pick ? listed : null } }, opts.by);
      return { ...none, facts, applied: fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.id ?? l.text) };
    }
    let ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    /** The plan ahead as this message found it: what the answer's `changed` is measured from. */
    const startPlan = ahead.map(asPlanned);
    const hadPlan = ahead.length > 0;
    trace.push("read");
    // A speaker Flock names with their relation takes the node known only by that relation ("husband"), never a new one.
    const known = nameSpeakers(stored.household, fresh, ASSISTANT);
    if (known !== stored.household) d.log(`speakers named: ${known.tree.filter((n, i) => n.name !== stored.household.tree[i]?.name).map((n) => `${n.id} = ${n.name}`).join(", ")}`);
    const bookNames = d.dishNames?.() ?? [];
    const read = await readStep(d.ask, { household: known, today, time: d.time?.(), lines: fresh, recent: stored.setup.chat, planned: ahead.map(asPlanned), dishes: bookNames, open: [...d.openQuestions(stored), ...plannerAsks(stored.setup)], log: d.log });
    // Their reply counts the asks put to them before it (countAsks), read or not: a failed read never lets a question be asked
    // a third time.
    const askCount = countAsks(stored.setup, fresh);
    if (!read.ok) {
      d.log(`read failed: ${read.code} ${read.message}`);
      if (Object.keys(stored.setup.asks ?? {}).length) {
        const cur = d.households.load();
        d.households.save({ ...cur, setup: capAsks({ ...cur.setup, asks: askCount.asks }, askCount.capped, new Date().toISOString()) }, opts.by);
      }
      return { ok: false, notRead: true, trace };
    }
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
    // After the first plan (owner 19 Dec) the answer is facts for the Butler's own words; a restart starts the setup again.
    const dynamic = !restart && afterFirstPlan(stored.setup);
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
    const applied0 = applyChanges(read0, keepWhatWasSaid(known, read0, {}, d.log), today);
    // The family's tracking turned on now: read back below, with everyone's portions of the plan's dishes.
    const turnedOn = !!trackingOf(applied0)?.on && !trackingOf(known)?.on;
    // A soft nutrient wish saved now on a tracked person keeps their numbers on the plan as it was, for the scorer (owner, 15 Dec).
    const book = d.numbers;
    let household = needBaselines(known, applied0, ahead.map(asPlanned), book ? (dish) => book.of(dish) : null);
    // A stage this message changed (an age, a sex, an elder word) sizes that person's model rows again (portions leftover B).
    const sized = restaged(known.tree, household.tree);
    if (sized !== household.tree) { d.log("a stage changed: model portions sized again"); household = { ...household, tree: [...sized] }; }
    // The planner's nutrition question answered (owner, 17 Dec): a number given is a target and the soft wish it answers goes. A
    // child's wish to lose weight is never kept (told as a note below).
    const openNutrition = stored.setup.nutritionAsk ?? null;
    const left = unanswered(openNutrition, known, household, r.numberNone);
    const answeredWish = targetReplacesWish(known, household);
    if (answeredWish !== household) { d.log("nutrition ask: a target replaced a soft wish for the same nutrient"); household = answeredWish; }
    const kidWeight = childWeightLoss(known, household, (await d.facts?.().catch(() => null)) ?? null);
    if (kidWeight.notes.length) { d.log("nutrition ask: a child's wish to lose weight not kept"); household = kidWeight.household; }
    if (left?.number.length) d.log(`nutrition ask: number not answered, asked once more`);
    // Tracking just turned on: the numbers of every dish in the shown plan, and everyone's portions with none, are read now
    // (one call), so its plates show them. No other turn reads them (fix C1, I1): a plan run does. The plan is not changed here.
    if (turnedOn) household = await readPlanNumbers(household, ahead.map(asPlanned));
    // The one read-back for the house: the person speaking is "you" (owner, 15 Dec); anyone else by name.
    const readBack = turnedOn ? await readBackOf(household, ahead.map(asPlanned), speakerId(household.tree, theirs), view({ ...stored, household }).tree) : null;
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
    const handed = closeHandedOut(stored.setup, fresh, answering);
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
        answered: [...new Set([...stored.setup.answered, ...r.answered.filter((id) => id !== SPECIAL_ID && id !== "dish_offer" && id !== WHICH_DISH_ID && id !== NUTRITION_ASK_ID), ...(r.setupRestart ? [] : handed.closed.filter((id) => !isOwnQuestionId(id)))])]
          .filter((id) => !(id in MEAL_QUESTIONS && r.skipped.includes(id) && !r.answered.includes(id))),
        handedOut: handed.open,
        handedAt: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAt?.[id] ? [[id, stored.setup.handedAt[id]]] : []))),
        handedAsk: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAsk?.[id] ? [[id, stored.setup.handedAsk[id]]] : []))),
        // A skip stands until the same question is answered (a skipped meal they now ask to have planned).
        skipped: [...new Set([...stored.setup.skipped, ...r.skipped.filter((id) => id !== SPECIAL_ID)])].filter((id) => !r.answered.includes(id) || r.skipped.includes(id)),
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
        whichDish: null,
        nutritionAsk: null,
        // Each part of it closes only when answered: one left unanswered is asked once more, at this turn's answer (unanswered).
        nutritionLeft: left,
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
    // A correction names a planned or kept dish by its exact name (the read's "Dish names"; owner, 15 Dec), or their words with
    // the names they fit. No such dish: nothing is kept, the reply says so in code's words, and the read's own "saved" lines are
    // not passed on (stage's cannot rule: never saved or promised). Several: the which-dish question.
    const dishNamesNow = [...new Set([...ahead.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]), ...bookNames])];
    // An answer to the which-dish question is read against the dishes it offered first.
    const whichOpen = stored.setup.whichDish ?? null;
    const resolveDish = (said: string, fits: readonly string[] = []): DishSaid => {
      if (whichOpen) { const one = dishSaid(said, fits, whichOpen.dishes); if ("dish" in one) return one; }
      return dishSaid(said, fits, dishNamesNow);
    };
    /** The which-dish question asked this turn, kept for the next read. */
    let askedWhich: { ask: string; quote: string; dishes: string[] } | null = null;
    const notKept: string[] = [];
    const contentsLines: string[] = [];
    /** What was not kept, in code's words: a fact for the Butler (round 4), never a saved line. */
    const contentsNotes: string[] = [];
    const unresolved = (said: string, r: DishSaid, what: string, quote = "") => {
      notKept.push(said);
      // Several dishes fit: the which-dish question is asked (an ask); none fits: said as a fact.
      if ("several" in r && !askedWhich) askedWhich = { ask: whichDishLine(said, r.several), quote: quote || theirs.map((l) => l.text).join(" "), dishes: r.several };
      d.log(`${what} of ${said} not kept: ${"several" in r ? `several dishes fit (${r.several.join(", ")})` : "no dish of the family's fits"}`);
      const line = noDishLine(said);
      if (!("several" in r) && !contentsNotes.includes(line)) contentsNotes.push(line);
    };
    /** The dishes whose numbers were estimated again this turn from what the family said of them: a numbers entry for the same
     *  dish adds nothing more. */
    const reestimated = new Set<string>();
    /** The dishes whose contents were kept this turn. */
    const keptContents = new Set<string>();
    /** One numbers call for a dish with the family's words about it, kept as theirs (from "family", so no later read writes over
     *  it). Only when its numbers are kept already or anyone is tracked (no call nobody would see). */
    const estimateAgain = async (dish: string, note: string): Promise<void> => {
      const kept = d.numbers?.of(dish);
      if (!d.numbers || !d.setNumbers || ((!kept || kept.catalogOnly) && !tracked(household).length)) return;
      const got = await readNumbers(d.ask, [dish], { [dish]: note }, undefined, d.numbers.ingredients);
      const row = got.ok ? got.json.find((x) => x.per) : undefined;
      if (!row?.per) { d.log(`numbers of ${dish} not estimated again${got.ok ? "" : ` (${got.code})`}: kept as they were`); return; }
      const meal = ahead.find((m) => m.dishes.some((y) => dishKey(y) === dishKey(dish)))?.meal;
      const saved = d.setNumbers({ dish, unit: row.unit, ...(meal ? { meal } : {}), numbers: row.per, ingredients: row.ingredients }, opts.by);
      if (saved) reestimated.add(dishKey(dish));
      d.log(saved ? `numbers of ${dish} estimated again with ${JSON.stringify(note)}, kept per ${row.unit}` : `numbers of ${dish} not kept`);
    };
    // What a dish has in it, or not, as they said it: kept on the dish with their own words (a quote found in no family line of
    // these gives way to their one line), said in code's words from what was kept. No meal is planned for it now: a break it
    // shows is revised the next time that meal is planned. Its numbers are estimated again with their words (owner, 15 Dec).
    for (const c0 of r.contents ?? []) {
      const at = resolveDish(c0.dish, c0.fits);
      if (!("dish" in at)) { unresolved(c0.dish, at, "contents", c0.quote); continue; }
      if (dishKey(at.dish) !== dishKey(c0.dish)) d.log(`contents: "${c0.dish}" is the family's ${at.dish}`);
      const c = { ...c0, dish: at.dish };
      const from = quoteSource(c.quote, theirs, ASSISTANT);
      const own = from && from !== "assistant" ? { quote: quoteWords(from.text).includes(quoteWords(c.quote)) ? c.quote : from.text, by: from.who === "Family" ? null : from.who }
        : theirs.length === 1 ? { quote: theirs[0].text, by: theirs[0].who === "Family" ? null : theirs[0].who } : { quote: "", by: c.by };
      const saved = d.setContents?.({ ...c, ...own }, opts.by) ?? null;
      if (!saved) { d.log(`contents of ${c.dish} not kept`); notKept.push(c0.dish); continue; }
      keptContents.add(dishKey(saved.name));
      d.log(`contents of ${saved.name}: has ${JSON.stringify(saved.has)}, not ${JSON.stringify(saved.not)} (${JSON.stringify(own.quote)})`);
      const line = contentsLine(saved.name, saved.has, saved.not);
      if (line && !contentsLines.includes(line)) contentsLines.push(line);
      if (!reestimated.has(dishKey(saved.name))) await estimateAgain(saved.name, own.quote || c.quote);
    }
    // A dish's numbers as the read estimated them from what the family said ("about 200 kcal a katori"): a dish with no numbers
    // yet has them read first (one dish), then theirs go over them, converted to its unit (numbers.ts familyNumbers), and the
    // whole is kept as the family's. Not read and not all five given: not kept. Words that give no number (the read's stated) are
    // no numbers of theirs: the dish is estimated again with those words instead (owner, 15 Dec).
    for (const x0 of r.changes.nutrition?.dishes ?? []) {
      const at = resolveDish(x0.dish, x0.fits);
      if (!("dish" in at)) { if (!notKept.includes(x0.dish)) unresolved(x0.dish, at, "numbers", x0.quote ?? ""); continue; }
      const x = { ...x0, dish: at.dish };
      if (reestimated.has(dishKey(x.dish))) { d.log(`numbers of ${x.dish}: estimated again this turn already`); continue; }
      if (!x.stated) {
        // No number in their words: the read's numbers are its own guess, never kept as the family's; the dish is estimated again
        // with their words when anyone would see it. What the dish has in it is the read's dish_contents (above).
        await estimateAgain(x.dish, x.quote ?? "");
        if (!reestimated.has(dishKey(x.dish))) d.log(`numbers of ${x.dish}: no number in their words, the read's guess is not kept`);
        // Nothing kept at all (no contents kept this turn, no numbers estimated again): the read's own "saved" lines never reach
        // the reply, and code says nothing changed (never "Noted" for what was not kept; owner, 15 Dec).
        if (!keptContents.has(dishKey(x.dish)) && !reestimated.has(dishKey(x.dish))) {
          notKept.push(x.dish);
          const line = notReadLine(x.dish);
          if (!contentsNotes.includes(line)) contentsNotes.push(line);
        }
        continue;
      }
      let had = d.numbers?.of(x.dish) ?? null;
      if (!had && d.numbers) {
        const got = await readNumbers(d.ask, [x.dish], undefined, undefined, d.numbers.ingredients);
        const row = got.ok ? got.json[0] : undefined;
        if (row?.per) had = { unit: row.unit, per: row.per, from: "model" };
        else d.log(`numbers of ${x.dish} not read first${got.ok ? "" : ` (${got.code})`}: only the family's own are kept`);
      }
      const merged = familyNumbers(had, x);
      if (!merged) { d.log(`numbers of ${x.dish} not kept: not every nutrient is known`); continue; }
      const meal = ahead.find((m) => m.dishes.some((y) => dishKey(y) === dishKey(x.dish)))?.meal;
      const saved = d.setNumbers?.({ dish: x.dish, unit: merged.unit, ...(meal ? { meal } : {}), numbers: merged.per }, opts.by) ?? null;
      d.log(saved ? `numbers of ${x.dish} kept per ${merged.unit} (${JSON.stringify(x.quote)})` : `numbers of ${x.dish} not kept`);
    }
    // The read writes no saved line for a dish correction (read.ts): code's own lines say what was kept or not, and a correction not
    // kept is said, or asked about (which dish?), in code's words. Every saved line of the read stays (round 7 review m2: no word
    // matching to tie a line to a correction).
    const savedSaid = r.saved;
    // Prep habits and a dish's own prep, as they said them (owner, 11 Dec): kept (newest wins), said in code's words. Where it was
    // heard: a reply to the Sunday "Night-before prep" line, to the evening prep message, else the chat (setup asks no prep
    // question since owner 18 Dec: a habit said during setup is heard here like any other).
    const lastSaid = [...stored.setup.chat, ...fresh].filter((l) => l.who === ASSISTANT && !l.note).at(-1)?.text ?? "";
    const sunday = lastSaid.includes(PREP_LINE_START);
    // A reply to the 19:00 prep statement or the line under it (when Flock relays that message as the Assistant's).
    const evening = !sunday && (lastSaid.includes("Tonight: ") || lastSaid.includes(PREP_CLARIFY_START));
    for (const h of r.prepHabits ?? []) {
      if (!d.setPrepHabit) break;
      const from = sunday ? "sunday" : evening ? "reminder" : "chat";
      d.setPrepHabit({ kind: h.kind, item: h.item, value: h.value, quote: h.quote || null, at: now, from }, opts.by);
      const line = prepHabitLine(h.kind, h.item, h.value);
      if (!contentsLines.includes(line)) contentsLines.push(line);
    }
    d.log(`read: ${JSON.stringify({ saved: r.saved, touches: r.touches, answered: r.answered, partly: r.partly, question: r.question, planQuestion: r.planQuestion, cannot: r.cannot })}`);
    d.log(`read changes: ${JSON.stringify(r.changes).slice(0, 6000)}`);
    const applied = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.id ?? l.text);
    const asking = !!choice && choice !== pending;
    // The needs this message saved, changed or removed (the read's and the check's alike, new ones by their saved ids).
    const changedNeeds = changedNeedIds(known, household, r.changes);
    // The household as saved differs from before this message (tree, needs, routine, slots, cooks, words): the generic path below.
    // A model portion filled quietly is not a change (round 6 fix C1).
    const householdChanged = JSON.stringify([familyPortionsOnly(known.tree), known.routine]) !== JSON.stringify([familyPortionsOnly(household.tree), household.routine]);
    // An option touch plans its meal again only to bring in a due option it does not have yet (withOptions); otherwise the
    // option is on the dish list and the meal stays as it is.
    const has = (t: Target) => { const m = ahead.find((x) => mealKey(x) === mealKey(t)); return !!m && (t.options ?? []).some((o) => m.dishes.some((x) => dishKey(x) === dishKey(o))); };
    const lockedNow = lockedOf(ahead, today);
    const optionTargets = withOptions(r.touches.filter((t) => t.keep === "option" && ahead.some((m) => mealKey(m) === mealKey(t)) && !lockedNow.has(mealKey(t)))
      .map((t) => ({ date: t.date, meal: t.meal })), ahead).filter((t) => t.options?.length && !has(t));
    /** The setup's first plan is out and not yet OK'd, its week not over (owner, 10 Dec): a change to it shows the first plan's
     *  days again, with the ask to OK it (FIRST_PLAN_CLOSE); only an OK plans (or, once the top-up planned them, shows) the rest of
     *  the week. Open even when the rolling top-up has planned the rest of its week already (owner, 15 Dec). */
    const firstOpen = !restart && !r.planOk && firstPlanOpen(next.setup, today);
    // Butler-driven plan updates (owner, 10 Dec; 20 Dec): with a plan ahead and the setup week planned, a change is saved here and
    // tell hands update_plan what to plan for it (plan_update: the change in the family's words and the meals they named), passed
    // through the Butler as it is; no plan state is kept between the two calls. The setup's own plans (the open first plan, the OK,
    // the rest of the setup week) are made here as before.
    const direct = !!r.planQuestion || !!rangeAsked(r.planRange, today);
    const owing = !restart && ahead.length > 0 && !direct && !r.planOk && !firstOpen && !restOfSetupWeek(next, today);
    // The read says whether to re-plan (owner, 20 Dec). Round 4 D (a soft need said again re-planned the whole week) stays: when
    // everything the read saved was saved already, word for word, nothing is re-planned for it. A change saving nothing (a one-off
    // "lighter this week") is the read's call alone.
    const restated = changesAnything(r.changes) && !changedNeeds.size && !changesAnything({ ...r.changes, needs: undefined }, known);
    if (r.replan && restated) d.log("re-plan asked, but everything saved was saved already: nothing re-planned");
    // A like newly saved (a soft need not saved before) always goes to the planner (5.7.0-beta.8, the rounds eval: "Anay likes pasta"
    // was saved with no re-plan): the read's replan is forced for it, with the read's change words, else the family's own words. A
    // read that named the meals for it (touches) plans those meals as before, and so does a choice it settles (its meal was planned
    // when it was asked); a like dated outside the plan ahead waits for its days.
    const aheadDates = ahead.map((m) => m.date).sort();
    const inAhead = (n: Need) => !!aheadDates.length && (!n.from || n.from <= aheadDates[aheadDates.length - 1]!) && (!n.to || n.to >= aheadDates[0]!);
    const fromChoice = (n: Need) => !!pending && n.text.trim().toLowerCase() === String(pending.need.text ?? "").trim().toLowerCase();
    const likes = r.touches.length ? [] : newLikes(known, household).filter((n) => inAhead(n) && !fromChoice(n));
    if (likes.length && !r.replan) d.log(`re-plan forced for a new like: ${likes.map((x) => JSON.stringify(x.text)).join(", ")}`);
    // A number target newly set or changed for someone tracked always goes to the planner too (fix round 5), when a plan is ahead.
    const targetsNew = ahead.length ? newTargets(known, household).filter((id) => tracked(household).some((p) => p.id === id)) : [];
    if (targetsNew.length && !r.replan) d.log(`re-plan forced for a new or changed target: ${targetsNew.join(", ")}`);
    // A hard rule saved or changed now is checked once against the plan ahead (owner, 20 Dec: "check when the rule is shared"; review
    // 2 C1): a plate that breaks it forces the plan update, with the family's words as the change and the breaking meals named,
    // whatever the read's replan said.
    const hardNow = new Set(allNeeds(household).filter((n) => n.hard && changedNeeds.has(n.id)).map((n) => n.id));
    const hardBreaks = hardNow.size && ahead.length && !restart ? checkPlan(ahead.map(asPlanned), household, { locked: lockedSoon(ahead, today, d.time?.(), household.routine.meals),
      ...(d.contents ? { has: (dish: string) => d.contents!.of(dish) } : {}) }).filter((p) => hardNow.has(p.need)) : [];
    if (hardBreaks.length) d.log(`a hard rule saved now breaks the plan ahead, re-plan forced: ${hardBreaks.map((p) => p.text).join(" | ")}`);
    const breakingMeals = [...new Map(hardBreaks.map((p) => [p.key, ahead.find((m) => mealKey(m) === p.key)!])).values()].filter(Boolean);
    // The family's own lines, the change when the read gave none (a replan with no change words, a hard rule's break).
    const theirWords = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text.trim()).filter(Boolean).join("\n") || null;
    const replanFor = (r.replan || likes.length > 0 || hardBreaks.length > 0 || targetsNew.length > 0) && (!restated || targetsNew.length > 0)
      ? r.change ?? (r.replan || hardBreaks.length ? theirWords : [...likes.map((x) => x.said?.quote?.trim() || `${nameOf(household.tree, x.node)}: ${x.text}`),
        ...targetsNew.map((id) => `${nameOf(household.tree, id)}: ${targetsText(household, id)}`)].join(" ")) : null;
    /** The meals this message names for the plan update: its touches (not options), with what they asked there. */
    let owedTouches: Touch[] = [];
    /** What an owed one-time meal change kept, for update_plan's answer (`kept`). */
    const owedFacts: string[] = [];
    let planUpdate: PlanUpdate | undefined;
    if (owing) {
      const locked = lockedOf(ahead, today);
      const familyLines = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text);
      // A meal set on the Week page is still named (fix round 5, live 15 t9: "Change Tuesday dinner" on an edited dinner went as
      // no meal at all, and the run planned nothing), and update_plan changes it (fix round 6, ruling 8).
      const inRange = r.touches.filter((t) => t.keep !== "option" && ahead.some((m) => mealKey(m) === mealKey(t) && (!locked.has(mealKey(t)) || m.edited)));
      owedTouches = groundedRemovals(familyLines, oneMealTouches(familyLines, inRange));
      // An owed one-time meal change (owner 18 Dec, as on stage): no line of its own; update_plan's answer gives the Butler what was
      // asked there and its scope ("for this Tuesday only"), as `kept`. A meal that follows a lasting rule is said by that rule's
      // own fact, and a meal whose standing need is asked about says nothing until they answer.
      for (const t of owedTouches) {
        if ((asked1 && mealKey(asked1.touch) === mealKey(t)) || ((t.keep ?? "this_time") !== "this_time" && t.keep !== "unclear")) continue;
        const weekday = weekdayLong(t.date);
        const what = [t.want?.trim(), ...(t.remove ?? []).map((x) => `no ${x}`)].filter(Boolean).join(", ");
        owedFacts.push(`${weekday} ${t.meal.toLowerCase()}${what ? `: ${what}` : " changed"}, for this ${weekday} only`);
      }
      const meals: NamedMeal[] = owedTouches.map((t) => ({ date: t.date, meal: t.meal, ...(t.want ? { want: t.want } : {}), ...(t.remove?.length ? { remove: t.remove } : {}) }));
      // The meals a hard rule saved now breaks are named too (C1), when not named already.
      for (const m of breakingMeals) if (!meals.some((x) => mealKey(x) === mealKey(m))) meals.push({ date: m.date, meal: m.meal });
      const change = replanFor;
      if (meals.length || change) {
        // What update_plan's answer needs travels inside plan_update (review 2 I6): the needs changed, and only a like the re-plan
        // was forced for (a change the read asked to re-plan for is said as met or not, as before).
        const forced = likes.length && !r.replan ? likes.map((x) => ({ id: x.id, who: x.node, text: x.text })) : [];
        planUpdate = { change, meals, ...(changedNeeds.size ? { needs: [...changedNeeds] } : {}), ...(forced.length ? { likes: forced } : {}), ...(targetsNew.length ? { targets: targetsNew } : {}) };
        d.log(`plan update: ${change ? JSON.stringify(change) : "no change words"}; ${meals.map(mealKey).join(", ") || "no meal named"}`);
      }
      // What they asked stays on the meal (owner 8 Dec): the re-plan of it keeps it, until they ask something else there.
      d.plans.saveAsked(owedTouches.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
    }
    // The read says whether to re-plan (owner, 20 Dec): a meal named, an option to bring in, or its replan for a change.
    const toPlan = !restart && !owing && (r.touches.some((t) => t.keep !== "option") || optionTargets.length > 0 || !!replanFor);
    /** Set when this turn plans the rest of the setup week: the Week page link ends the view, and a note says what the page is. */
    let pageLink: string | null = null;
    /** The plan's view this turn (the template the Butler sends unchanged), and the days it shows. */
    let planShown: { text: string; days: ReadonlySet<string> } | null = null;
    let question: string | null = asking ? choice!.question : r.question;
    let feedback = hadPlan && aboutPlan;
    let steps = 0;
    let changedAny = false;
    let rangeRan = false;
    let planned: { from: string; to: string } | null = null;
    let sources: string | null = null;
    /** The plain phrases of what was kept, worded here (keep.ts) from the saved rows, never by the model: the answer's `saved`. */
    const keepLines: string[] = [...new Set([...optionLines, ...contentsLines])];
    /** A line that only says its scope ("Saved for this Friday only.", "Saved: every Friday from now on.") with the facts it is about,
     *  for `kept`: the need from its saved words, then the scope. */
    const scoped = new Map<string, string[]>();
    const notes: string[] = [...contentsNotes, ...kidWeight.notes];
    const asks: AskFact[] = [];
    // Tracking, a daily target or a portion saved now, in code's words from the tree (round 4: the planner says what was stored).
    const speaker = speakerId(household.tree, theirs);
    const names = view(next).tree;
    keepLines.push(...nutritionSaved(known, household, speaker, names));
    /** Each "Changed this <weekday> only." line with its meal and that meal's dishes (before and after). */
    const touchesSaid: { line: string; meal: string; dishes: string[] }[] = [];
    /** Set when this turn changed the open first plan: its days are shown again, with the ask to OK it. */
    let firstAgain = false;
    /** Set when this turn re-planned for a change the read named (owner, 20 Dec): on the open first plan, its ask to OK it again. */
    let changeRan = false;
    /** After the first plan: the meals this answer lists as facts (with their day totals and the Week page link when given). */
    let shownMeals: Pick<Facts, "meals" | "week_link" | "nutrition"> = {};
    /** Set when this turn's plan run checked the plan ahead for what they said (step 1): `kept.plan` says whether it changed. */
    let planChecked = false;
    // Step 1, a touch change (or a question about the plan): fix the meals asked for, or answer from the whole plan.
    if ((toPlan || r.planQuestion) && ahead.length) {
      if (!toPlan) {
        // Only a question about the plan: the view is only the meals it is about ("what's for dinner tonight?": tonight's
        // dinner), the whole plan only when it is about the plan or the week. "Why is this in the plan?" is answered with where it
        // came from (who said each rule), never with the plan sent again.
        const all = planAhead(next, today);
        if (r.planWhy) sources = sourcesText(next.household);
        else {
          const shown = askedMeals(all, r.planMeals), whole = wholePlanShown(shown, all);
          planShown = planView(next, shown, today, whole);
          // After the first plan: the meals as facts (only those asked about, or the days ahead with the Week page link).
          shownMeals = whole ? listedFacts(next, weekFrom(all, today), d.link(mondayOf(today))) : listedFacts(next, shown);
        }
      } else {
        const locked = lockedOf(ahead, today), past = pastOf(ahead, today);
        // A meal they name is changed even when set on the Week page (fix round 6, ruling 8); never a past one.
        const inRange = (t: Touch) => ahead.some((m) => mealKey(m) === mealKey(t)) && !past.has(mealKey(t));
        // A one-meal ask ("curd rice for Aarav for dinner", no day said) changes that one meal: the next one ahead.
        const familyLines = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text);
        const asRead = oneMealTouches(familyLines, r.touches.filter(inRange));
        // A removal is only what their own words take off.
        const touches = groundedRemovals(familyLines, asRead);
        touches.forEach((t, n) => { const gone = (asRead[n].remove ?? []).filter((x) => !(t.remove ?? []).includes(x)); if (gone.length) d.log(`removals not in their words dropped at ${mealKey(t)}: ${gone.join(", ")}`); });
        if (touches.length < r.touches.filter(inRange).length) d.log(`one meal asked: only ${mealKey(touches[0])} is changed`);
        // An option touch is no ask for this meal: the option is on the dish list, and the meal is planned again only to bring a
        // due option in that it does not have yet (withOptions); its words are never kept as an ask there.
        const asks0 = touches.filter((t) => t.keep !== "option");
        const targets: Target[] = [...asks0.map((t) => ({ date: t.date, meal: t.meal, want: t.want, ...(t.remove?.length ? { remove: t.remove } : {}) })), ...optionTargets];
        // The meals a hard rule saved now breaks are planned too (C1), when not asked already.
        for (const m of breakingMeals) if (!targets.some((t) => mealKey(t) === mealKey(m)) && !locked.has(mealKey(m))) targets.push({ date: m.date, meal: m.meal });
        // What they took off: only dishes the meal had (a removal of a dish it never had is no change, and nothing is claimed).
        const removed = touches.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(ahead.map(asPlanned).find((m) => mealKey(m) === mealKey(t)), dish).length)
          .map((dish) => ({ meal: mealKey(t), dish })));
        // Shown after a change: each changed day in full (and the meals a question beside it names), the whole plan when most
        // of it changed or they asked to see it (changeShown). A day whose meal the change dropped or emptied (a box) is a
        // changed day too (owner, 10 Dec).
        const before = ahead.map(asPlanned);
        let dropped = new Set<string>();
        // A change the read says to re-plan for (owner, 20 Dec): the plan sees every unlocked meal ahead with the change in the
        // family's words and returns only the meals it changes; never a locked meal, nor one of today's less than
        // FIRST_PLAN_LEAD_HOURS away (planRun).
        const change = replanFor;
        if (change) d.log(`re-plan for: ${JSON.stringify(change)}`);
        changeRan = !!change;
        const done = await planRun({ stored: next, range: ahead, start: today, targets, trace, shown: () => planAhead(next, today), changedNeeds, change,
          pick: (changed, all) => {
            dropped = changedDates(before, all);
            return wholeDays(all, changeShown(all, changed, r), new Set([...changed.map((m) => m.date), ...dropped]));
          } });
        if (!done.ok) {
          d.log(`plan after a message failed: ${done.code}`);
          keepQuestion(question, now);
          // What was saved, and what was assumed for a newly tracked person, is still said, whatever happened to the plan check.
          return { ok: true, facts: { ...noFacts(), saved: keepLines, notes: [...notes, PLAN_NOT_CHANGED], view: readBack?.text ?? null, ask: asks }, question, ...(r.cannot?.length ? { cannot: r.cannot } : {}),
            feedback, dynamic, ...(asking ? { options: choice!.options } : {}), applied, trace };
        }
        // What they asked stays on the meal (owner 8 Dec): a later plan of it keeps it, until they ask something else there.
        d.plans.saveAsked(asks0.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
        const updated = done.changed.length > 0 || dropped.size > 0;
        const whole = updated || !!r.planQuestion;
        // A removal they asked for that is still on a plate is said from the rows (never claimed off, never silence).
        const stillOn = stillOnLines(planAhead(next, today), removed);
        if (stillOn.length) d.log(`${andList(removed.map((x) => x.dish))} asked off, still on the rows: said as a fact`);
        notes.push(...stillOn);
        notes.push(...unmetNotes(done.unmet, view(next).tree));
        changedAny = updated;
        // A change to the open first plan: its days again, in full and as it was sent (its title, no link), with the ask to OK
        // it (owner, 10 Dec).
        firstAgain = firstOpen && (updated || asks0.length > 0);
        const after = planAhead(next, today), wholeNow = wholePlanShown(done.shown, after);
        planShown = firstAgain ? firstPlanAgain(next) : whole ? planView(next, done.shown, today, wholeNow, updated ? "Updated the plan:" : "") : null;
        planChecked = true;
        // After the first plan the changed meals are `changed`; the whole plan's meals only when most of it changed or they asked
        // to see it, else the meals a question beside the change is about.
        if (whole && wholeNow) shownMeals = listedFacts(next, weekFrom(after, today), d.link(mondayOf(today)));
        else if (r.planQuestion && r.planMeals.length) shownMeals = listedFacts(next, askedMeals(after, r.planMeals));
        for (const t of touches) {
          const weekday = weekdayLong(t.date);
          // A touch whose standing need is asked about (held: unclear, or what goes with its dish) says nothing until they answer.
          const askedHere = !!asked1 && mealKey(asked1.touch) === mealKey(t);
          const keep = askedHere ? "unclear" : t.keep === "unclear" ? "this_time" : t.keep ?? "this_time";
          // "Changed this Saturday only" only when the meal changed. "Saved: every …" is worded below from the needs saved; an
          // option is worded where it is saved (Task 7), an unclear one is asked about instead.
          const line = keep === "this_time" ? (done.changed.some((m) => mealKey(m) === mealKey(t)) ? keepLine({ keep, weekday, meal: t.meal }) : "")
            : "";
          if (line && !keepLines.includes(line)) keepLines.push(line);
          if (line) touchesSaid.push({ line, meal: t.meal, dishes: [...(ahead.find((m) => mealKey(m) === mealKey(t))?.dishes ?? []), ...(done.changed.find((m) => mealKey(m) === mealKey(t))?.dishes ?? [])] });
        }
        if (firstAgain) question = null;
      }
      steps++;
    }
    // A named meal change is said as saved ("Saved for this Tuesday only."; owner, 10 Dec: it is saved, not changed yet), in
    // update_plan's answer, which says what the meal became (the named meal's `said`).
    // Step 2: once they have OK'd the setup's first plan, the rest of its week is planned here, in this same call (owner, 10 Dec).
    // A change to the first plan is no OK: it shows the first plan again (step 1) and plans nothing more. A household that OK'd
    // it with days still open is retried on a later turn: one that changes the plan, or one that changes nothing and asks
    // nothing about it. Only the slot-days with no saved plan are planned. A line that is no answer to the plan (a routine word,
    // a question) plans nothing more.
    const answeredPlan = r.planOk || (!!next.setup.settledAt
      && (changedAny || r.touches.some((t) => t.keep !== "option") || (!toPlan && !r.planQuestion)));
    const rest = !restart && answeredPlan ? restOfSetupWeek(next, today) : null;
    /** Set when this turn planned (or showed) the rest of the setup week: after the first plan, a fact with the Week page link. */
    let restDone: { from: string; to: string } | null = null;
    if (rest) {
      const done = await rangeRun(rest.from, rest.days, { fillOnly: true, noLink: true });
      if (done.ok) { pageLink = d.link(mondayOf(next.setup.firstPlan!.from)); steps++; planShown = done.shown; planned = { from: done.from, to: done.to }; restDone = planned; }
      else if (!steps && done.code !== "nothing_to_fill") notes.push(PLAN_NOT_READY);
    } else if (!restart && r.planOk && !stored.setup.settledAt && next.setup.firstPlan) {
      // The rolling top-up planned the rest of the setup week before their first OK (owner, 15 Dec): nothing is planned again;
      // those days, as saved from today on, are shown as the rest of the week would be, with the Week page link.
      const fp = next.setup.firstPlan;
      const after = addDays(fp.to, 1);
      const restDays = inOrder(next, d.plans.list(after > today ? after : today, addDays(fp.from, SETUP_WEEK_DAYS - 1)));
      if (restDays.length) {
        const dates = restDays.map((m) => m.date);
        pageLink = d.link(mondayOf(fp.from));
        steps++;
        planShown = { text: messageText({ title: rangeTitle(dates[0], dates[dates.length - 1]), meals: restDays, ...view(next), link: null }), days: new Set(shownDates(restDays)) };
        planned = { from: dates[0], to: dates[dates.length - 1] };
        restDone = planned;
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
    // Days asked for during the setup questions are a quick answer: never the first plan, and the ask offers to go on.
    const quick = !!asked && quickOpen;
    if (asked) {
      const done = await rangeRun(asked.from, asked.days, { fillOnly: true, quick });
      if (done.ok) { steps++; rangeRan = true; planShown = done.shown; planned = planned ? { from: planned.from < done.from ? planned.from : done.from, to: planned.to > done.to ? planned.to : done.to } : { from: done.from, to: done.to };
        // After the first plan: the days asked for as facts, with the Week page link of their week.
        if (!quick) shownMeals = listedFacts(next, done.list, d.link(mondayOf(done.from))); }
      else if (!steps && done.code !== "nothing_to_fill") notes.push(PLAN_NOT_READY);
    }
    // More than one step, or an asked range, is one view: the whole plan from today (a quick plan during the setup questions is
    // no week plan and goes without the link).
    if (steps > 1 || rangeRan) planShown = planView(next, planAhead(next, today), today, !quick, "", pageLink ?? undefined);
    if (quick && rangeRan) {
      question = null;
      asks.push({ id: SETUP_OFFER_ID, text: SETUP_OFFER });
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
      const savedItems: { who: string; line: string }[] = [];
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
        if (line && !keepLines.includes(line)) { keepLines.push(line); if (/^Saved(?: for [^:]*)?:/.test(line)) savedItems.push({ who: n.node, line }); }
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
      // More than 3 saved lines in one message: one "Saved:", grouped by person.
      if (savedItems.length > 3) {
        const grouped = groupSaved(savedItems, household.tree);
        const at = Math.min(...savedItems.map((i) => keepLines.indexOf(i.line)));
        for (const i of savedItems) keepLines.splice(keepLines.indexOf(i.line), 1);
        keepLines.splice(at, 0, grouped.join("\n"));
      }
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
    // A line that adds nothing new (fix, 10 Dec): the read sent back needs exactly as saved, so nothing was kept or owed. Said as a
    // fact from the saved rows (never the model's words): "Already noted: <need>." An open first plan keeps its ask to OK it.
    // Round 4 D: a need said again is only "Already noted", never also one of the read's saved lines.
    let alreadyNoted = false;
    if (!planShown && !question && !keepLines.length && !changedNeeds.size && !changedAny && !rangeRan && !pageLink && !planUpdate) {
      const sameNode = (a: string, b: string) => a === b || a.toLowerCase() === b.toLowerCase();
      const said = allNeeds(household).filter((x) => allNeeds(known).some((k) => k.id === x.id)
        && (r.changes.needs?.upsert ?? []).some((u) => (u.id && u.id === x.id) || (typeof u.text === "string" && quoteWords(u.text) === quoteWords(x.text) && sameNode(String(u.node ?? x.node), x.node))));
      const lines = [...new Set(said.map((x) => x.text.trim().replace(/[.\s]+$/, "")).filter(Boolean))];
      if (lines.length) {
        d.log(`already noted: ${said.map((x) => x.id).join(", ")}`);
        notes.push(`Already noted: ${andList(lines)}.`);
        alreadyNoted = true;
        if (firstOpen) firstAgain = true;
      }
    }
    // The targets still missed that bear on this turn (round 4): this turn's plan run's, the view's days', and those of the people
    // whose own tracking, targets or portions this message changed.
    const plan = planAhead(next, today);
    const nutritionOf = (n?: TreeNode) => JSON.stringify([n?.nutrition ?? null, n?.targets ?? [], (n?.portions ?? []).filter((r) => r.by === "family")]);
    const topic = new Set([...household.tree.filter((n) => nutritionOf(n) !== nutritionOf(known.tree.find((x) => x.id === n.id))).map((n) => n.id),
      ...(turnedOn ? tracked(household).map((n) => n.id) : [])]);
    // Said only when new (owner, 20 Dec): the first time, its numbers changed, or a new week planned; or when the family asks about
    // that person's target or meals (a question about the plan that names them).
    const askedAbout = r.planQuestion ? namedIn(fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text).join(" "), household.tree) : new Set<string>();
    for (const who of askedAbout) topic.add(who);
    // After the first plan no view is sent: the days shown are the facts' own (`meals`, the changed meals'), or the days this turn
    // planned.
    const gapDays: ReadonlySet<string> = !dynamic || rangeRan || restDone ? planShown?.days ?? new Set()
      : new Set([...(shownMeals.meals ?? []).map((m) => m.date), ...changedDates(startPlan, plan)]);
    // A plan update owed this turn says the shortfall from its own answer (fix round 5): tell checking it too would mark it said
    // first, and the update's answer, the one the Butler replies from, would leave it out.
    const still = planUpdate ? [] : await gapFacts(next.household, gapsToSay(next.household, plan, gapDays, topic), plan, speaker, daysChecked(next.household, plan, gapDays, topic),
      rangeRan ? true : askedAbout);
    // The planner's own nutrition question (owner, 17 Dec): one follow-up for a number for a wish saved without one, asked once.
    const nAsk = await nutritionAskNow(known, speaker);
    if (nAsk) asks.push(nAsk);
    // What is saved, as they asked: listed and numbered from the saved rows (never the model's words), and kept so their next
    // line can pick one to remove.
    let rulesView: string | null = null;
    let rules: string[] | undefined;
    if (rulesAsked) {
      const items = savedRules(d.households.load().household, d.options?.() ?? [], rulesAsked);
      if (items.length) { const cur = d.households.load(); d.households.save({ ...cur, setup: { ...cur.setup, rules: { items, asked: now } } }, "app"); }
      rulesView = rulesText(items, rulesAsked);
      // After the first plan the list is data (owner 19 Dec), numbered as kept, so "remove 2" still picks the right one.
      if (dynamic) {
        if (items.length) { rules = items.map((x, n) => `${n + 1}. ${x.label}`); notes.push(RULES_PICK_NOTE); }
        else notes.push(rulesView);
      }
    }
    // The open first plan, changed and shown again: the ask to OK it; the planner's own grocery question waits for their OK.
    if ((firstAgain || (changeRan && firstOpen)) && !rangeRan) {
      feedback = false;
      question = null;
      asks.push({ id: FIRST_PLAN_ID, text: FIRST_PLAN_CLOSE });
      // The change is marked on the first plan: the grocery question goes with this reply (setup.ts groceryStep).
      const cur = d.households.load();
      if (cur.setup.firstPlan && !cur.setup.firstPlan.changed) d.households.save({ ...cur, setup: { ...cur.setup, firstPlan: { ...cur.setup.firstPlan, changed: now } } }, "app");
    }
    // An unclear request: one question with two options; the meal changed now, the need waits for the answer.
    if (choice && choice !== pending) question = choice.question;
    // Tracking is offered once, on the turn the family OKs the first plan (never when it is on, never again once offered).
    const settledNow = next.setup.settledAt === now && !stored.setup.settledAt;
    if (settledNow && !stored.setup.nutritionOffered && !tracked(household).length) {
      asks.push({ id: NUTRITION_OFFER_ID, text: NUTRITION_OFFER });
      keepQuestion(NUTRITION_OFFER, now);
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, nutritionOffered: now } }, "app");
    }
    // The which-dish question: shown to the next read as the planner's own open question, so "the moong one" is read as the
    // answer (owner, 15 Dec); kept with the planner's questions too after the first plan.
    if (askedWhich) {
      const w: { ask: string; quote: string; dishes: string[] } = askedWhich;
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, whichDish: { ...w, at: now } } }, "app");
      if (cur.setup.firstPlan) keepQuestion(w.ask, now);
      asks.unshift({ id: WHICH_DISH_ID, text: w.ask });
    }
    // Only the question actually sent is kept, the read's own included.
    keepQuestion(question, now);
    // The Week page link ends the plan's view when the rest of the setup week is planned (owner, 10 Dec), with a note of what
    // the page is.
    if (pageLink && planShown) {
      if (!planShown.text.includes("[Week page](")) planShown = { ...planShown, text: `${planShown.text}\n\n[Week page](${pageLink})` };
    }
    // After the first plan (owner 19 Dec): the rest of the week planned is a fact with the Week page link; its days are never listed.
    if (restDone) { notes.push(restPlanned(restDone.from, restDone.to)); if (pageLink) shownMeals = { ...shownMeals, week_link: pageLink }; }
    // What was kept: code's phrases; with none, the read's own lines, for the Butler only (never read back during the setup).
    const saved = keepLines;
    const readSaid = !keepLines.length && householdChanged && !alreadyNoted ? savedSaid : [];
    // What was kept (owner 18 Dec): never a "Saved" line in chat. A line that only says something was kept becomes a fact of
    // `kept` (its scope-only line with the need it is about), for the Butler's own words. Before the first plan nothing is noted
    // (the setup's next step follows); with update_plan owed, its answer carries it, with an owed one-time change's facts.
    const keptNow = [...new Set(saved.filter((l) => SAVED_LINE.test(l)).flatMap((l) => scoped.get(l) ?? keptFacts(l)))];
    const setupNext = !next.setup.firstPlan && !next.setup.doneAt && !next.setup.offer && !next.setup.paused;
    let kept: Kept | undefined;
    if (planUpdate) {
      const toldKept = [...new Set([...keptNow, ...owedFacts])];
      if (toldKept.length) { planUpdate = { ...planUpdate, kept: toldKept }; d.log(`kept, for update_plan's answer: ${toldKept.join(" | ")}`); }
    } else if (keptNow.length && !setupNext) {
      kept = { facts: keptNow, plan: planChecked ? (changedAny ? "changed" : "already fits") : null };
      d.log(`kept, for the Butler: ${keptNow.join(" | ")}${kept.plan ? ` (plan ${kept.plan})` : ""}`);
    }
    const facts: Facts = { saved, changed: withPortionChanges(changedMeals(startPlan, planAhead(next, today), names, undefined, next.household), lastRun.portions, planAhead(next, today), names), still_short: still, ask: asks,
      view: [planShown ? linkLast(planShown.text) : null, readBack?.text ?? null, rulesView].filter(Boolean).join("\n\n") || null, notes,
      ...(planShown ? { viewDates: [...planShown.days].sort() } : {}),
      ...(planned ? { planned } : {}), ...(sources ? { sources } : {}), ...shownMeals, ...(rules ? { rules } : {}), ...(kept ? { kept } : {}), ...(readSaid.length ? { said: readSaid } : {}) };
    // Tracking turned on now: whose portions were assumed is a fact, and the read-back's day is listed with day totals (after the
    // first plan no read-back is sent: the plates and their numbers stay on the Week page).
    if (dynamic && readBack) {
      if (readBack.assumed) facts.notes.push(readBack.assumed);
      if (!facts.meals && readBack.meals.length) Object.assign(facts, listedFacts(next, readBack.meals, d.link(mondayOf(readBack.meals[0]!.date))));
    }
    const out: MessageResult = { ok: true, facts, question, dynamic, ...(r.cannot?.length ? { cannot: r.cannot } : {}), feedback, ...(choice && choice !== pending ? { options: choice.options } : {}), applied, trace };
    return planUpdate ? { ...out, planUpdate } : out;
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
  async function rangeRun(from: string, days: number, opts: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromMinute?: number | null; noLink?: boolean; quiet?: boolean; replan?: boolean } = {}): Promise<{ ok: true; from: string; to: string; shown: { text: string; days: ReadonlySet<string> }; meals: PlannedMeal[]; list: PlannedMeal[]; trace: string[] } | { ok: false; code: string; trace: string[] }> {
    const trace: string[] = [];
    const stored = d.households.load();
    const to = addDays(from, days - 1);
    const range = d.plans.list(from, to);
    const today = d.today();
    // A week planned again (plan { week_start, replan }: "redo the week") keeps what is locked: past meals, those edited on the page,
    // and today's too close to cook (lockedSoon); no round may change them.
    const locked = opts.replan ? lockedSoon(range, today, d.time?.(), stored.household.routine.meals) : lockedOf(range, today);
    // The slot-days of the range: the ones the family eats out, orders in or skips are saved as that; the rest are planned.
    const savedKeys = new Set(range.map(mealKey));
    // A meal whose setup question they skipped ("leave breakfast, plan lunch and dinner") is not planned until they ask for it.
    const skippedMeals = new Set(skippedMealsOf(stored.setup));
    // A first plan made today starts at the first meal still FIRST_PLAN_LEAD_HOURS away: nearer ones are already decided.
    const all = slotDays(stored.household.routine.meals, from, days).filter((t) => !locked.has(mealKey(t)) && !(opts.fillOnly && savedKeys.has(mealKey(t)))
      && !skippedMeals.has(t.meal.trim().toLowerCase()) && !(opts.fromMinute != null && t.date === from && mealMinutes(stored.household.routine.meals, t.meal) < opts.fromMinute));
    if (opts.fillOnly && !all.length) return { ok: false, code: "nothing_to_fill", trace };
    // "Redo the week" with every meal locked (review 2 M5): nothing to plan again, never answered as planned.
    if (opts.replan && !all.length) return { ok: false, code: "nothing_to_replan", trace };
    const off = all.filter((t) => t.off).map((t): PlannedMeal => ({ date: t.date, meal: t.meal, status: t.off!, dishes: [], plates: [] }));
    if (off.length) d.plans.save(off, "app");
    const targets: Target[] = all.filter((t) => !t.off).map(({ date, meal }) => ({ date, meal }));
    const hold = opts.replan ? locked : undefined;
    const done = await planRun({ stored, range: off.length ? d.plans.list(from, to) : range, start: from, targets, trace, changedNeeds: null,
      shown: () => inOrder(stored, d.plans.list(from, to)), ...(opts.quiet ? { quiet: true } : {}), ...(hold ? { hold } : {}) });
    // The view is built only from what was saved: with no meal saved there is no plan to claim.
    const shown = done.ok ? done.shown : [];
    if (!done.ok || !shown.length) return { ok: false, code: done.ok ? "empty_plan" : done.code, trace };
    if (opts.first) markFirst(from, to);
    const firstNow = !!opts.first && !stored.setup.firstPlan;
    // A planned range is a week plan (the weekly, days asked for) and carries the Week page link; a quick plan during the setup
    // questions does not (owner, 8 Dec), nor the setup's first plan.
    const text = messageText({ title: rangeTitle(from, to), meals: shown, ...view(stored), link: opts.quick || opts.noLink || opts.first ? null : d.link(mondayOf(from)) });
    // A plan sent during the setup (the first plan, before their feedback), as sent with its ask, is kept in the read's chat (owner,
    // 11 Dec: an "OK" right after it was read with no plan before it, so the rest of the week never came): the family's next line
    // is read as the reply to it.
    if (firstNow || !stored.setup.feedbackAt) {
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, chat: [...cur.setup.chat, { who: ASSISTANT, text: firstPlanMessage(text, !!opts.first, !!stored.setup.firstPlan), at: new Date().toISOString() }].slice(-CHAT_KEPT) } }, "app");
    }
    return { ok: true, from, to, shown: { text, days: new Set(shownDates(shown)) }, meals: done.changed, list: shown, trace };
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
  /** Plan some days (plan's answer: the view and the facts beside it). `first`: the setup's first plan (kept as setup.firstPlan),
   *  with the ask to OK it. `quick`: asked for during the setup questions: with the ask to go on with them (SETUP_OFFER).
   *  `fromMinute`: the first day only from the meals eaten at or after it. */
  async function planRange(from: string, days: number, opts?: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromMinute?: number | null; dynamic?: boolean; replan?: boolean }): Promise<RangeResult> {
    lastRun = { portions: [] };
    const firstNow = !!opts?.first && !d.households.load().setup.firstPlan;
    const r = await rangeRun(from, days, opts);
    if (!r.ok) {
      // A first plan whose days were all planned already (a quick plan before it covered them) is still the first plan.
      if (opts?.first && r.code === "nothing_to_fill") markFirst(from, addDays(from, days - 1));
      return { ok: false, code: r.code, facts: { ...noFacts(), ...(r.code === "nothing_to_fill" ? {} : r.code === "nothing_to_replan" ? { notes: [NOTHING_REPLANNED] } : { failed: PLAN_NOT_READY }) }, trace: r.trace };
    }
    const stored = d.households.load();
    const facts: Facts = { ...noFacts(), view: r.shown.text, viewDates: [...r.shown.days].sort(), planned: { from: r.from, to: r.to } };
    // The setup's first plan is the plan and its ask only (owner, 10 Dec). Any other plan is a week plan: it says a target it
    // still misses, with what is in the way (owner, 20 Dec).
    if (firstNow) facts.ask.push({ id: FIRST_PLAN_ID, text: FIRST_PLAN_CLOSE });
    else {
      // After the first plan (owner 19 Dec): the days planned as facts, with the Week page link of their week.
      if (!opts?.quick) Object.assign(facts, listedFacts(stored, r.list, d.link(mondayOf(r.from))));
      const plan = r.meals.length ? inOrder(stored, d.plans.list(r.from, r.to)) : [];
      facts.still_short = await gapFacts(stored.household, gapsToSay(stored.household, plan, r.shown.days, new Set()), plan, lastSpeaker(stored), daysChecked(stored.household, plan, r.shown.days), true);
      const nAsk = await nutritionAskNow(stored.household, lastSpeaker(stored));
      if (nAsk) facts.ask.push(nAsk);
    }
    if (opts?.quick) { offerSent(); facts.ask.push({ id: SETUP_OFFER_ID, text: SETUP_OFFER }); }
    return { ok: true, from: r.from, to: r.to, facts, trace: r.trace };
  }

  /** Days already planned, as an answer after the first plan lists them (routes.ts plan: already_planned): their meals, each tracked
   *  person's day totals and the Week page link of their week. */
  function planFacts(from: string, to: string): Facts {
    const stored = d.households.load();
    return { ...noFacts(), ...listedFacts(stored, inOrder(stored, d.plans.list(from, to)), d.link(mondayOf(from))) };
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

  /** The Sunday post of the coming week (owner, 14 Dec: a summary only, no day-by-day meals): one line that the week is planned
   *  with the Week page link of `from`'s week, the change question, and the week's night-before prep line. Null with no meal saved. */
  function savedMessage(from: string, days: number): string | null {
    const stored = d.households.load();
    const saved = d.plans.list(from, addDays(from, days - 1));
    const meals = inOrder(stored, saved);
    if (!meals.length) return null;
    // The week's prep done at home, by the evening it is done (owner, 11 Dec): a reply to it about a habit goes to tell.
    const cooked = saved.filter((m) => m.status === "cook").map((m) => ({ date: m.date, dishes: m.dishRows.map((x) => ({ name: x.name, prep: x.prep })) }));
    const habits = d.prepHabits?.() ?? [];
    const prep = weekPrepLine(cooked, habits, d.today());
    // Under it, while a batter or sprouts habit it includes is only assumed: "If you buy batter ready, tell me …" (owner, 17 Dec).
    const inLine = cooked.flatMap((m) => m.dishes.flatMap((x) => x.prep.map((p) => ({ dish: x.name, prep: p, date: m.date }))))
      .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) >= d.today(); });
    const clarify = prep ? prepClarifyLine(assumedKinds(inLine, habits)) : null;
    return [WEEK_PLANNED(d.link(mondayOf(from))), "", WEEK_PLANNED_QUESTION, ...(prep ? ["", prep] : []), ...(clarify ? [clarify] : [])].join("\n");
  }

  // One change at a time for the household: a call that comes while another runs waits for it, then works on its result.
  let running: Promise<unknown> = Promise.resolve();
  const inTurn = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const next = running.then(async () => { await d.beforeTurn?.().catch(() => undefined); return f(...a); });
    running = next.catch(() => undefined);
    return next;
  };
  /** A meal the family edited on the Week page (fix round 10, live run 12: a dish added there stayed "not counted yet"): each
   *  tracked person's plate there is sized in the plan's own numbers read (readPlanNumbers): a catalog dish by their stage's
   *  share with no call, any other dish read once and kept in the dish book. In turn, so it never races a message's save. */
  async function sizeMeal(date: string, meal: string): Promise<void> {
    const m = d.plans.list(date, date).find((x) => x.meal.toLowerCase() === meal.toLowerCase());
    const h = d.households.load().household;
    if (!m || m.status !== "cook" || !tracked(h).length) return;
    const sized = await readPlanNumbers(h, [asPlanned(m)]);
    if (sized === h) return;
    const cur = d.households.load();
    // The rows the read added, onto the household as saved now (a person's own row of the dish is never doubled).
    const tree = cur.household.tree.map((n) => {
      const had = h.tree.find((x) => x.id === n.id)?.portions ?? [];
      const rows = (sized.tree.find((x) => x.id === n.id)?.portions ?? []).slice(had.length)
        .filter((r) => !(n.portions ?? []).some((x) => x.dish && dishKey(x.dish) === dishKey(r.dish) && !x.extra && !x.date));
      return rows.length ? { ...n, portions: [...(n.portions ?? []), ...rows] } : n;
    });
    d.households.save({ ...cur, household: { ...cur.household, tree } }, "app");
  }
  /** Resolves once the turn and the plan update in flight when called are done (the reminder reads the plan after them). */
  const idle = (): Promise<void> => Promise.all([running, updating]).then(() => undefined);
  return { message: inTurn(message), planRange: inTurn(planRange), updatePlan, topUp: inTurn(topUp), savedMessage, planFacts,
    setTracking: inTurn(setTracking), sizeMeal: inTurn(sizeMeal), idle };
}
export type Cycle = ReturnType<typeof cycle>;
