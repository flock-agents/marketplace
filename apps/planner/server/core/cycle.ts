// The one cycle, behind every write of meaning: a message from the family (update, feedback, setup) is read into the household
// model, and when meals are planned the plan is checked against it and fixed; a range is planned the same way. Each run returns
// its trace (the steps it took), so tests can hold the single pipeline.
import { addDays, mondayOf, weekdayLong, weekdayOf } from "../dates";
import { andList, dishesAddedLine, NUTRITION_OFFER, portionsText, readBack, readBackByMeal, WEEK_PLANNED, WEEK_PLANNED_QUESTION } from "../messages";
import type { Ask } from "./ask";
import { mealLine, needsText, sourcesText } from "./context";
import { applyChanges, attributeQuotes, changesAnything, dishSpan, nameSpeakers, needShape, quoteSource, quoteWords, withoutRemovals, type Changes } from "./edits";
import { dishSaid, KNOWN_FOODS, words as wordsOf, type ContentsBook, type DishSaid } from "./contents";
import { dayNumbers, kindsByMeal, needBaselines, plateNumbers, PORTION_KINDS, stapleKind, stapleWords, targetGaps, tracked, type DishNumbers, type Gap, type Measure, Numbers, NumbersBook, type Portion, PortionKind } from "./nutrition";
import { defaultPortions, familyNumbers, portionPeople, readNumbers } from "./numbers";
import { keepWhatWasSaid } from "./guard";
import { askedAsOption, choiceFor, contentsLine, noDishLine, notReadLine, speakerId, whichDishLine, choiceQuestion, dropOneMealNeeds, changedSlotLines, dropOptionNeeds, FIRST_PLAN_CLOSE, firstPlanMessage, groupSaved, holdBack, keepLine, longDay, needAt, oneEntryFor, ontoSaved, pairingChoice, pairsAt, removedNeedLine, savedLine, pairingDish, pairingLine, oneMealLine, pickRule, removedLine, routineLines, rulesText, RULES_REMOVE_ASK, samePairing, savedRules, settleChoice, speakerRelation, weekdayOfNeed, type OptionAsked, type PendingChoice } from "./keep";
import type { LibraryDish } from "../dishBook";
import { ASSISTANT, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import { changeScope, dishKey, familyWorded, needWords, plainDislike, planLoop, readUnknownNumbers, type LoopResult } from "./loop";
import type { Target } from "./plan";
import type { PlanStore, StoredMeal } from "./planStore";
import { mealMinutes, slotDays, slotsToRead } from "./slots";
import { AFTER_PLAN, MEAL_QUESTIONS, SPECIAL_ID } from "../setupQuestions";
import { FIRST_PLAN_LEAD_HOURS, firstPlanOpen, firstPlanUnanswered, isOwnQuestionId, ownQuestionId, PREP_HABIT_ID, REVIEW_ID, restartSetup, restOfWeek, SETUP_OFFER, SETUP_WEEK_DAYS, type HouseholdFacts } from "./setup";
import { answerOffers, noteSpeakers } from "./grocery";
import { readStep, withoutOneMeal, type DishContentsSaid, type DishRating, type OpenSetupQuestion, type Touch } from "./read";
import { inDayOrder, linkLast, MAX_CHAT_DAYS, messageText, namedTree, nutritionLines, ownerName, rangeTitle } from "./render";
import { changedMeals, noFacts, nutritionSaved, shortOf, type AskFact, type Facts, type Short } from "./facts";
import { anyFails, failing, type Scorer } from "./score";
import { allNeeds, mealKey, type Household, type Need, type PlannedMeal, type TreeNode } from "./types";
import { PREP_LINE_START, prepHabitLine, weekPrepLine, type PrepHabit } from "./prep";
import { dishOffer, gapToSearch, suggestDishes, type FoundDish } from "./suggest";
import type { WebSearch } from "../model";
import { addOwed, clearOwedSeqs, entryMeals, isOwed, joinOwed, type Owed, type OwedTarget } from "./owed";
/** The kinds read back when none on a person's plates is known. */
const EVERYDAY_KINDS: readonly PortionKind[] = ["bread", "rice", "dal_curry", "dry_sabzi"];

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
 *  it is planned. */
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
 *  needed (the line that named the grocery apps came before the connect offer and never answers it). A setup question asked
 *  before the first plan (its ask kept in handedAsk) is closed only when its ask was really sent (owner, 7 Dec: recall asks were
 *  handed out, the Butler planned instead, and the next reply closed them): an assistant line since the hand-out, in the chat
 *  Flock adds or the Butler's own lines, carries it. When no assistant line since then is in view at all, the reply closes it. */
export function closeHandedOut(setup: Stored["setup"], fresh: readonly ChatLine[]): { closed: string[]; open: string[] } {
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

export type CycleDeps = {
  households: HouseholdStore;
  plans: PlanStore;
  ask: Ask;
  /** How a range is scored (score.ts Scorer). */
  score: Scorer;
  today: () => string;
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
  /** What dishes' portions have in them (dishBook.ts numbersBook). */
  numbers?: NumbersBook;
  /** Every dish in the family's dish book (dishBook.ts libraryNames): a correction naming a general dish ("our dal") is matched
   *  to the family's dish by it, after the plan's. */
  dishNames?: () => string[];
  /** Keep what the family said a dish has in it, or not (dishBook.ts setFamilyContents): the dish as kept and the foods, null
   *  when it was not kept. */
  setContents?: (c: DishContentsSaid, by: string) => { name: string; has: string[]; not: string[] } | null;
  /** Keep the numbers the family gave a dish (dishBook.ts setFamilyNumbers): the dish's numbers as kept, null when it was not kept. */
  setNumbers?: (x: { dish: string; kind?: PortionKind; unit?: Measure; meal?: string; numbers: Numbers }, by: string) => DishNumbers | null;
  /** Flock's web search (model.ts sdkSearch): dishes for a target the family's own cannot meet are looked for with it (suggest.ts);
   *  without it, the suggest call answers from its own knowledge. */
  search?: WebSearch;
  /** Keep dishes found for a target in the dish book as suggestions (dishBook.ts keepFoundDishes), and take up the ones the family
   *  said yes to (takeUpFound): the names taken up. Left out: nothing is looked for. */
  keepFound?: (found: FoundDish[], by: string) => void;
  takeUpDishes?: (dishes: string[], by: string) => string[];
  /** The family's prep habits (prep.ts), and keeping one they said. */
  prepHabits?: () => PrepHabit[];
  setPrepHabit?: (h: PrepHabit, by: string) => void;
  log: (line: string) => void;
};

/** tell's answer (round 4, owner 15 Dec): facts the Butler words itself and the view it sends unchanged (facts.ts); the planner
 *  writes no reply. `question`/`options`: the read's question or a this-time-or-every-week choice (also in `facts.ask`). */
export type MessageResult = {
  ok: true; facts: Facts; question: string | null;
  /** What they asked for that the Meal Planner does not have (read.ts cannot): nothing of it saved; the Butler says so. */
  cannot?: string[];
  /** The two options of a pending this-time-or-every-week question (`question` is it). */
  options?: [string, string];
  /** The lines were about the plan out (planFeedback): only then may the planner's own grocery question follow the reply. */
  feedback?: boolean;
  /** Something they said is saved and the plan still owes it (owed.ts): the meals owed and what they are about in plain words;
   *  the Butler calls update_plan with those meals, which re-plans them. */
  planUpdate?: PlanUpdate;
  /** The family's lines this call read (their ids, else their words). */ applied: string[]; trace: string[];
} | { ok: false; notRead: true; trace: string[] };

/** A fact said when the rest of the setup week is planned (owner, 10 Dec): the Week page link is the view's last line. */
export const WEEK_PAGE_NOTE = "The whole week is on the Week page (the link): they can add it to their home screen and it works like an app.";

/** The rolling top-up's answer (cycle.ts topUp): the dates it planned; `skipped` when it planned nothing by rule. */
export type TopUpResult = { ok: true; filled: string[]; skipped?: "setup" | "nothing_missing" } | { ok: false; code: string; filled: string[] };

/** plan's answer: the days planned as the view the Butler sends unchanged, with the facts beside it; `code` when it could not. */
export type RangeResult = { ok: true; from: string; to: string; facts: Facts; trace: string[] } | { ok: false; code: string; facts: Facts; trace: string[] };

const asPlanned = (m: StoredMeal): PlannedMeal => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook, note: m.note });
const lockedOf = (meals: StoredMeal[], today: string): Set<string> => new Set(meals.filter((m) => m.edited || m.date < today).map(mealKey));
/** A fact when update_plan could not re-plan (a model down): what is owed stays owed for the next try. */
export const COULD_NOT_UPDATE = "The plan could not be updated just now; it is tried again with their next message.";
/** A fact when a plan asked for could not be made (a model down): never that it is planned. */
export const PLAN_NOT_READY = "The plan could not be made just now; it is on its way.";
/** A fact when a message was saved but the plan could not be checked against it (a model down): nothing in the plan changed. */
export const PLAN_NOT_CHANGED = "What they said is saved, but the plan could not be checked against it just now: no meal changed.";
/** The ids of the planner's own asks (facts.ts AskFact), beside DISH_OFFER_ID and WHICH_DISH_ID. */
export const PORTIONS_ID = "portions", FIRST_PLAN_ID = "first_plan", NUTRITION_OFFER_ID = "nutrition_offer", SETUP_OFFER_ID = "setup_offer", RULES_PICK_ID = "rules_pick";
/** The ask after a read-back of assumed portions (owner, 15 Dec). */
export const PORTIONS_ASK = "Tell me if that's off.";
/** The dates a view shows: at most MAX_CHAT_DAYS (render.ts messageText names the rest as on the Week page). */
const shownDates = (meals: readonly PlannedMeal[]): string[] => [...new Set(meals.map((m) => m.date))].sort().slice(0, MAX_CHAT_DAYS);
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

/** update_plan's answer (owed.ts): the facts of the re-plan, `nothing_owed` when there was nothing to plan. */
export type UpdatePlanResult = { ok: true; facts: Facts; nothing_owed?: true } | { ok: false; facts: Facts };
/** set_tracking's answer (round 4 C): `facts` (saved, and for tracking on the person's portions read back as the view), or
 *  `ok: false` with `notes` when no one in the family is that person. */
export type TrackingResult = { ok: true; facts: Facts } | { ok: false; facts: Facts };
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
  // Its text by needWords (fix round I2): a need said again in softer words ("a bit more protein too") is no change.
  const key = (n: Need & { node: string }) => `${n.node}|${needShape({ ...n, text: needWords(n.text) })}`;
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

/** What a dish has, or has not, in the family's own words about it ("our dal has paneer in it", "made with ghee", "we put
 *  cashews in it", "no onion in it"): only words that say the dish holds a food, and only foods code knows (contents.ts
 *  KNOWN_FOODS): "goes well with roti" or "is richer now" is no ingredient. Code's reading only, for a numbers entry that
 *  carries no number. */
export function contentsInWords(quote: string): { has: string[]; not: string[] } {
  const t = ` ${quote.toLowerCase().replace(/[.!?;:]+/g, " ").replace(/\s+/g, " ")} `;
  const list = (x: string | undefined) => [...new Set((x ?? "").split(/\s*(?:,|\band\b|&)\s*/)
    .map((f) => wordsOf(f.replace(/^(?:no|some|a little|a lot of|lots of|extra|a|an|the)\s+/, "")).join(" ")).filter((f) => f && KNOWN_FOODS.has(f)))];
  const FOODS = "([a-z ,&]+?)";
  const not = list(new RegExp(`\\b(?:no|without|never any)\\s+${FOODS}(?=\\s+in it\\b|\\s*$|\\s+but\\s)`).exec(t)?.[1]);
  const rest = t.replace(/\b(?:no|without|never any)\s+[a-z ,&]+?(?=\s+in it\b|\s*$)/, " ");
  const has = [
    new RegExp(`\\b(?:has|have|contains?|made with|cooked with)\\s+${FOODS}(?=\\s+in it\\b|\\s*$|\\s+(?:and is|but|now|too|also)\\b)`).exec(rest)?.[1],
    /\b(?:put|puts|add|adds|added)\s+([a-z ,&]+?)\s+in(?:to)?\b/.exec(rest)?.[1],
  ].flatMap((x) => list(x));
  return { has: [...new Set(has)], not };
}

/** The planner's own open questions the next read must see to read a bare answer ("yes", "the moong one"): the offer of found
 *  dishes and the which-dish question, as open questions with their own ids (owner, 15 Dec; the nutrition offer's pattern). */
export const DISH_OFFER_ID = "dish_offer";
export const WHICH_DISH_ID = "which_dish";
export function plannerAsks(setup: Stored["setup"]): OpenSetupQuestion[] {
  const out: OpenSetupQuestion[] = [];
  const o = setup.dishOffer;
  if (o?.line) out.push({ id: DISH_OFFER_ID, ask: `${o.line} (the planner offered this; "dishes_yes" is their answer to it)` });
  const w = setup.whichDish;
  if (w) out.push({ id: WHICH_DISH_ID, ask: `${w.ask} (asked about their words "${w.quote}": an answer that names one of ${andList(w.dishes)} is that same fact about the dish it names: write it as dish_contents or nutrition.dishes for that dish)` });
  return out;
}

export function cycle(d: CycleDeps) {
  /** What was eaten (or is planned) in the days before `start`. */
  const history = (start: string) => d.plans.list(addDays(start, -HISTORY_DAYS), addDays(start, -1)).map(asPlanned);
  const inOrder = (stored: Stored, meals: StoredMeal[]): PlannedMeal[] => inDayOrder(meals.map(asPlanned), slotsToRead(stored.household.routine.meals).map((m) => m.name));
  /** The setup week's days still open, once the family has answered the first plan (an OK, or feedback on it) and setup is
   *  not done; else null. */
  const restOfSetupWeek = (stored: Stored, today: string): { from: string; days: number } | null => {
    const { firstPlan, doneAt } = stored.setup;
    if (!firstPlan || doneAt) return null;
    const planned = new Set(d.plans.list(firstPlan.from, addDays(firstPlan.from, SETUP_WEEK_DAYS - 1)).map((m) => m.date));
    return restOfWeek(firstPlan.from, today, planned, stored.household.routine.meals);
  };
  /** How the chat names people and orders a day (render.ts): the owner by their name, never "self"; the family's slots. */
  const view = (stored: Stored) => {
    const tree = namedTree(stored.household.tree, ownerName(stored.household.tree, stored.setup.chat));
    // Each tracked person's day under the days a message shows (none, and no key, with nobody tracked).
    const numbers = d.numbers;
    const nutrition = numbers && tracked(stored.household).length ? nutritionLines(stored.household, tree, (dish) => numbers.of(dish), (date) => d.plans.list(date, date)) : undefined;
    return { tree, slots: stored.household.routine.meals, ...(nutrition ? { nutrition } : {}) };
  };
  /** Every planned meal from `from` on, in day and slot order: the whole plan the family is shown after a change. */
  const planAhead = (stored: Stored, from: string): PlannedMeal[] => inOrder(stored, d.plans.list(from, addDays(from, AHEAD_DAYS - 1)));
  /** The target gaps on a plan as it is (no model call): code's own check, as the loop's. None when no one is tracked. */
  const gapsNow = (h: Household, plan: PlannedMeal[]): Gap[] => {
    if (!d.numbers || !tracked(h).length) return [];
    const book = d.numbers;
    return targetGaps(dayNumbers(plateNumbers(plan, h, (x) => book.of(x))), h, plan);
  };
  /** The family line the last search was for (one search a message, owner 15 Dec: tell and its update_plan read the same line). */
  let searchedFor: string | null = null;
  /** What the last plan run left: its target gaps and the dishes found for them. Reset by each call that may say it. */
  let lastRun: { gaps: Gap[]; found: FoundDish[] } = { gaps: [], found: [] };
  /** The new dishes already saved for each calendar week the plan run touches (Monday to Sunday of every meal it holds or plans),
   *  earlier messages included: on meals the run does not hold, and on those it does. Each week counts against its own
   *  new-dish allowance (owner, 15 Dec). */
  /** The first date the new-dish allowance holds (owner, 15 Dec): 14 days after the first plan's first day (no first plan yet: this
   *  run's plan is the first). */
  const newFromOf = (stored: Stored, start: string): string => addDays(stored.setup.firstPlan?.from ?? start, 14);
  const weekNewOf = (range: readonly StoredMeal[], targets: readonly Target[], start: string): Record<string, { outside: string[]; inRange: string[]; outsideDishes: string[] }> => {
    const held = new Set(range.map(mealKey));
    const newOf = (ms: StoredMeal[]) => [...new Set(ms.flatMap((m) => m.dishRows.filter((r) => r.new).map((r) => r.name)))];
    const from = newFromOf(d.households.load(), start);
    const allOf = (ms: StoredMeal[]) => [...new Set(ms.filter((m) => m.status === "cook" && m.date >= from).flatMap((m) => m.dishRows.map((r) => r.name)))];
    const out: Record<string, { outside: string[]; inRange: string[]; outsideDishes: string[] }> = {};
    for (const from of new Set([...targets.map((t) => t.date), ...range.map((m) => m.date), start].map(mondayOf))) {
      const week = d.plans.list(from, addDays(from, 6));
      out[from] = { outside: newOf(week.filter((m) => !held.has(mealKey(m)))), inRange: newOf(week.filter((m) => held.has(mealKey(m)))), outsideDishes: allOf(week.filter((m) => !held.has(mealKey(m)))) };
    }
    return out;
  };
  /** The loop's suggest (suggest.ts): one search a message, for the gap furthest off, at the meals it is on; what it finds is kept in
   *  the dish book as suggestions before the next revise reads them. */
  const suggestFor = (h: Household) => async (gaps: Gap[], plan: PlannedMeal[]): Promise<FoundDish[]> => {
    if (!d.keepFound) return [];
    const line = d.households.load().setup.read.at(-1) ?? "";
    if (searchedFor === line) { d.log("suggest: searched once for this message already"); return []; }
    searchedFor = line;
    const gap = gapToSearch(gaps);
    if (!gap) return [];
    const meals = [...new Set(gap.meals.map((k) => plan.find((m) => mealKey(m) === k)?.meal).filter((m): m is string => !!m))];
    const found = await suggestDishes(d.ask, { household: h, gap, meals, plan, familyDishes: d.dishNames?.() ?? [], ...(d.search ? { search: d.search } : {}), log: d.log });
    if (found.length) d.keepFound(found, "app");
    return found;
  };
  /** Who the reply goes to when no lines come with the call (update_plan, a plan message): the person of the family's last line read. */
  /** Only a line read in the last half hour (review M2): a scheduled or group plan message days later names everyone. */
  const lastSpeaker = (stored: Stored): string | null => {
    const last = stored.setup.chat.filter((l) => l.who !== ASSISTANT).slice(-1);
    const at = Date.parse(last[0]?.at ?? "");
    return !last.length || Number.isNaN(at) || Date.now() - at > 30 * 60_000 ? null : speakerId(stored.household.tree, last);
  };
  /** The gaps as still_short facts (facts.ts shortOf, people as the chat names them) and the one offer of found dishes not used
   *  (dishOffer), the offer saved so the family's next line can answer it and no dish is offered twice. */
  const gapFacts = (h: Household, gaps: Gap[], found: FoundDish[], plan: PlannedMeal[], speaker: string | null = null): { short: Short[]; offer: AskFact | null } => {
    gaps = gaps.filter((g, n) => gaps.findIndex((x) => x.who === g.who && x.date === g.date && x.target.nutrient === g.target.nutrient) === n);
    if (!gaps.length) return { short: [], offer: null };
    const cur = d.households.load();
    const offer = dishOffer(h, found, plan, gaps, cur.setup.dishesOffered ?? [], speaker);
    if (offer) {
      const at = new Date().toISOString();
      d.households.save({ ...cur, setup: { ...cur.setup, dishOffer: { dishes: offer.dishes, at, line: offer.line }, dishesOffered: [...(cur.setup.dishesOffered ?? []), ...offer.dishes].slice(-100) } }, "app");
      // Kept as one of the planner's own questions too (as the nutrition offer is), after the first plan only.
      if (cur.setup.firstPlan) keepQuestion(offer.line, at);
      d.log(`suggest: offered ${andList(offer.dishes)}`);
    }
    const names = namedTree(h.tree, ownerName(h.tree, cur.setup.chat));
    return { short: shortOf(gaps, names, speaker), offer: offer ? { id: DISH_OFFER_ID, text: offer.line } : null };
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
  /** Default portions for tracked people the model has assumed none for (tracking just turned on, or a call that failed on an
   *  earlier turn): one call, stored as model rows for the kinds the family has not given (their rows are kept and win). `added`:
   *  the rows stored, by person, with their name; none when the call fails (nothing is filled, so it is tried on the next turn). */
  async function assumePortions(h: Household, ids: string[]): Promise<{ household: Household; added: Map<string, { name: string; rows: Portion[] }> }> {
    const added = new Map<string, { name: string; rows: Portion[] }>();
    if (!ids.length) return { household: h, added };
    const people = portionPeople(h, (await d.facts?.().catch(() => null)) ?? null).filter((p) => ids.includes(p.id));
    const got = await defaultPortions(d.ask, people);
    if (!got.ok) { d.log(`default portions not read (${got.code}): none assumed, tried again next turn`); return { household: h, added }; }
    for (const p of people) {
      const given = new Set(p.said.filter((x) => x.by === "family" && x.kind).map((x) => x.kind));
      const rows = (got.json[p.id] ?? []).filter((x) => !given.has(x.kind));
      if (rows.length) added.set(p.id, { name: p.name, rows });
    }
    d.log(`default portions assumed for ${[...added.keys()].join(", ") || "no one"}`);
    return { household: { ...h, tree: h.tree.map((n) => (added.has(n.id) ? { ...n, portions: [...(n.portions ?? []), ...added.get(n.id)!.rows] } : n)) }, added };
  }
  /** What was assumed, said back one line a person, grouped by meal (owner, 15 Dec): at each of their home meals in the plan ahead
   *  (the routine's order), only the kinds on their plate there, each other than the everyday four named by its dish there ("2
   *  idlis"; a bread other than a roti by its own name, round 4), their row for that meal first, else their row for no
   *  meal in particular, never another meal's (as the plate counts it). When no kind on their plates is known: the everyday four,
   *  in one list. Never a gap line (the read-back is its own message). */
  const readBacksOf = (h: Household, added: Map<string, { name: string; rows: Portion[] }>, plan: PlannedMeal[], speaker: string | null = null): string[] =>
    [...added].flatMap(([id, { name, rows }]) => {
      const book = d.numbers;
      const byMeal = book ? kindsByMeal(plan, h, id, (dish) => book.of(dish)) : new Map<string, Map<PortionKind, string>>();
      if (!byMeal.size) {
        const text = portionsText(rows.filter((r) => EVERYDAY_KINDS.includes(r.kind!)));
        return text ? [readBack(name, text, id === speaker)] : [];
      }
      const order = slotsToRead(h.routine.meals).map((m) => m.name.toLowerCase());
      const meals = [...byMeal].sort(([a], [b]) => (order.indexOf(a.toLowerCase()) + 1 || 99) - (order.indexOf(b.toLowerCase()) + 1 || 99));
      const sameMeal = (x: Portion, meal: string) => !!x.meal && x.meal.trim().toLowerCase() === meal.toLowerCase();
      const said = meals.flatMap(([meal, kinds]) => {
        const at = [...kinds.keys()].flatMap((k) => {
          // As the plate counts it (nutrition.ts servingsOf): their row for this meal, else their row for no meal in particular;
          // never a row of another meal (round 4, live: "3 rotis at dinner" was read back at breakfast; this replaces review M1's
          // fallback to any meal's row). With neither, the plate counts one serving by default: nothing assumed to say back.
          const r = rows.find((x) => x.kind === k && sameMeal(x, meal)) ?? rows.find((x) => x.kind === k && !x.meal);
          return r ? [r] : [];
        });
        // The everyday kinds in their general word ("dal", "sabzi", "rice" name what the dish is), except bread: "roti" is one
        // bread, so another (a paratha, a chilla counted as bread) is said by its own name (round 4, live: "breakfast 2 rotis"
        // with no roti on the plate).
        const text = portionsText(at, Object.fromEntries(kinds), (k, dish) => k !== "bread" || stapleKind(dish) === "bread");
        return text ? [{ meal, portions: text }] : [];
      });
      return said.length ? [readBackByMeal(name, said, id === speaker)] : [];
    });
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
    /** The generic path (a household change, no meal asked): every meal ahead but `locked` is checked again and changes where it
     *  now fails (loop.ts recheck). */
    recheck?: { locked: ReadonlySet<string>; meals: ReadonlySet<string>; who: ReadonlySet<string> } }) {
    const today = d.today();
    const targets = withOptions(o.targets, o.range);
    const loop: LoopResult = await planLoop(d.ask, d.score, { household: o.stored.household, today, range: o.range.map(asPlanned), targets,
      locked: o.recheck ? o.recheck.locked : lockedOf(o.range, today), ...(o.recheck ? { recheck: { meals: o.recheck.meals, who: o.recheck.who } } : {}), history: history(o.start), dishNotes: d.dishNotes(), newDishesPerWeek: d.newDishesPerWeek(), changedNeeds: o.changedNeeds,
      asked: Object.fromEntries(o.range.filter((m) => m.asked.length).map((m) => [mealKey(m), m.asked])), ...(d.contents ? { contents: d.contents } : {}), ...(d.numbers ? { numbers: d.numbers } : {}),
      ...(o.quiet || !d.keepFound ? {} : { suggest: suggestFor(o.stored.household), weekNew: weekNewOf(o.range, targets, o.start), ...(d.dishNames ? { familyDishes: d.dishNames(), newFrom: newFromOf(o.stored, o.start) } : {}) }) }, d.log);
    o.trace.push(...loop.trace);
    if (!loop.ok) return loop;
    if (!o.quiet) lastRun = { gaps: [...lastRun.gaps, ...loop.gaps], found: [...lastRun.found, ...loop.found] };
    const order = slotsToRead(o.stored.household.routine.meals).map((m) => m.name);
    loop.changed = inDayOrder(loop.changed, order);
    loop.plan = inDayOrder(loop.plan, order);
    d.plans.save(loop.changed, "app", new Set(loop.newToFamily));
    d.plans.saveScores(loop.scores.meals);
    const all = o.shown();
    const shown = o.pick ? o.pick(loop.changed, all) : all;
    // What code still finds wrong after the last round (loop.ts unfixed: a shape, a slot's list, a hard "no X") goes to the log
    // only (owner, 10 Dec: the check's own words reached the chat; code never takes a dish off a plate): loop.ts logs it.
    return { ...loop, shown };
  }
  /** The plan's view, the template the Butler sends unchanged (owner, 15 Dec): the meals by day with each tracked person's numbers
   *  line under each day (at most MAX_CHAT_DAYS days, the rest named as on the Week page), and the days it shows. `whole`: the
   *  whole plan ahead, from its first planned day, with the Week page link (`link`, else this week's) last. `title` above it when
   *  given ("Wednesday to Friday is planned."). */
  const planView = (stored: Stored, meals: PlannedMeal[], today: string, whole: boolean, title = "", link?: string): { text: string; days: ReadonlySet<string> } => {
    const shown = whole ? weekFrom(meals, today) : meals;
    const text = messageText({ title, meals: shown, ...view(stored), link: whole ? link ?? d.link(mondayOf(today)) : null, weekLink: d.link(mondayOf(today)) }).replace(/^\n+/, "");
    return { text, days: new Set(shownDates(shown)) };
  };
  /** The targets still missed that bear on this turn (round 4, owner 15 Dec: never on an unrelated reply): the gaps this turn's plan
   *  run left (loop.ts gapsSaid), every tracked person's gaps on the days the view shows, and the gaps of the people whose own
   *  numbers were this turn's topic (`topic`: tracking, targets or portions changed), on any day ahead. */
  const gapsToSay = (h: Household, plan: PlannedMeal[], shownDays: ReadonlySet<string>, topic: ReadonlySet<string>): Gap[] => {
    const now = gapsNow(h, plan);
    const on = new Set(tracked(h).map((p) => p.id));
    return [...lastRun.gaps.filter((g) => on.has(g.who)), ...now.filter((g) => shownDays.has(g.date) || topic.has(g.who))];
  };

  /** set_tracking { person, on, who? } (round 4 C, fix round C1): tracking on or off for one person: no read of the family's
   *  words, no plan, score or search, nothing owed. The person by node id or name, as the chat names them; `who`: the sender, for
   *  "you" (else the person of the last line read in 30 minutes). On: `saved`, that person's portions read back by meal as the
   *  view with the portions ask, and their daily targets still missed on the plan ahead as `still_short`. Someone with no assumed
   *  portions yet (tracked for the first time) gets them now: the one portions call (defaults by life stage, as tell's), then one
   *  numbers call for the plan's dishes with no numbers, so the read-back goes by meal and the plan's numbers lines are real. A
   *  failed portions call keeps nothing assumed: a note says so, and tell fills them on a later turn. Off: `saved` only; their
   *  portions and targets are kept. An open NUTRITION_OFFER question is closed by turning tracking on. Already as asked: a note. */
  async function setTracking(person: string, on: boolean, by: string, sender?: string | null): Promise<TrackingResult> {
    const facts = noFacts();
    const stored = d.households.load();
    const names = view(stored).tree;
    const key = person.trim().toLowerCase();
    const pick = (tree: readonly TreeNode[]) => tree.find((n) => n.kind === "person" && (n.id.toLowerCase() === key || n.name.trim().toLowerCase() === key));
    const named = pick(names);
    const node = named ? stored.household.tree.find((n) => n.id === named.id) : pick(stored.household.tree);
    if (!node) { facts.notes.push(`No one called ${person.trim() || "that"} is in the family.`); return { ok: false, facts }; }
    const who = names.find((n) => n.id === node.id)?.name ?? node.name;
    if (!!node.nutrition?.on === on) { facts.notes.push(`Tracking is already ${on ? "on" : "off"} for ${who}.`); return { ok: true, facts }; }
    let household: Household = { ...stored.household, tree: stored.household.tree.map((n) => (n.id === node.id ? { ...n, nutrition: { on } } : n)) };
    const speaker = sender?.trim() ? speakerId(names, [{ who: sender }]) : lastSpeaker(stored);
    facts.saved.push(...nutritionSaved(stored.household, household, speaker, names));
    d.log(`set_tracking: ${node.id} ${on ? "on" : "off"}`);
    const now = new Date().toISOString();
    // A yes to the planner's offer to track, given here, answers it: the family's next line is not read as its answer.
    const questions = on ? stored.setup.questions.map((q) => (q.text === NUTRITION_OFFER && !q.closed ? { ...q, closed: now } : q)) : stored.setup.questions;
    const save = (h: Household) => { const cur = d.households.load(); d.households.save({ ...cur, household: h, setup: { ...cur.setup, questions } }, by); };
    if (!on) { save(household); return { ok: true, facts }; }
    const me = () => household.tree.find((n) => n.id === node.id)!;
    let rows = (me().portions ?? []).filter((x) => x.by === "model" && !x.dish && !x.extra && x.kind);
    const unfilled = !rows.length && PORTION_KINDS.some((k) => !(me().portions ?? []).some((x) => !x.dish && x.kind === k));
    if (unfilled) {
      const got = await assumePortions(household, [node.id]);
      household = got.household;
      rows = got.added.get(node.id)?.rows ?? [];
      if (!got.added.size) facts.notes.push(`${who}'s usual portions could not be assumed just now: they are, and said back, on a later message about food.`);
    }
    save(household);
    const plan = planAhead({ ...stored, household }, d.today());
    // The plan's dishes with no numbers yet are read now (one call, as tell does when tracking turns on); a row made for a dish in
    // the family's words is theirs.
    if (unfilled && rows.length && d.numbers && plan.length) {
      const book = d.numbers;
      const worded = familyWorded(household, d.dishNotes());
      const keepAs = { ...book, keep: (read: Parameters<typeof book.keep>[0]) => book.keep(read.map((x) => (worded(x.dish) ? { ...x, theirs: true } : x))) };
      await readUnknownNumbers(d.ask, household, plan, keepAs, (dish) => book.of(dish), d.log);
    }
    if (rows.length) {
      const back = readBacksOf(household, new Map([[node.id, { name: who, rows }]]), plan, speaker);
      if (back.length) { facts.view = back.join("\n"); facts.ask.push({ id: PORTIONS_ID, text: PORTIONS_ASK }); }
    }
    facts.still_short = shortOf(gapsNow(household, plan).filter((g) => g.who === node.id), names, speaker);
    return { ok: true, facts };
  }

  /** The update_plan run in flight: a second call (or tell's fallback) waits for it, then plans what is still owed. */
  let updating: Promise<unknown> = Promise.resolve();
  /** update_plan (owner, 10 Dec; owed.ts): re-plans exactly what tell left owed: the meals they changed this time (with their
   *  asks), then the planned meals the saved rules are about (the generic path's re-check, on the changed needs). Not in turn
   *  with tell: a rule saved while it runs is a newer entry and stays owed. Failing, everything stays owed. */
  function updatePlan(only?: readonly { date: string; meal: string }[]): Promise<UpdatePlanResult> {
    const run = updating.then(() => updateOwed(only));
    updating = run.catch(() => undefined);
    return run;
  }
  async function updateOwed(only?: readonly { date: string; meal: string }[]): Promise<UpdatePlanResult> {
    const nothing: UpdatePlanResult = { ok: true, facts: noFacts(), nothing_owed: true };
    const owed = d.households.owed();
    if (!isOwed(owed)) return nothing;
    // Given meals (tell's plan_update): only the owed entries about them, and only those meals; a given meal not owed is
    // ignored. Not given: everything owed (the fallback).
    const given = only ? new Set(only.map(mealKey)) : null;
    const entries = given ? owed.entries.filter((e) => entryMeals(e).some((k) => given.has(k))) : owed.entries;
    if (given) {
      const owedKeys = new Set(owed.entries.flatMap(entryMeals));
      const notOwed = [...given].filter((k) => !owedKeys.has(k));
      if (notOwed.length) d.log(`update_plan: ${notOwed.join(", ")} not owed, ignored`);
    }
    if (!entries.length) return nothing;
    const seqs = new Set(entries.map((e) => e.seq));
    lastRun = { gaps: [], found: [] };
    const joined = joinOwed(entries);
    const want = given ? { ...joined, targets: joined.targets.filter((t) => given.has(mealKey(t))), meals: joined.meals.filter((k) => given.has(k)) } : joined;
    const today = d.today();
    const list = () => d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    const ahead = list();
    // Given meals: each entry loses only those (its other meals stay owed); none given, the entries are cleared whole.
    const clear = () => d.households.setOwed(clearOwedSeqs(d.households.owed(), seqs, given ?? undefined), "app");
    if (!ahead.length) { clear(); d.log("update_plan: no plan ahead, nothing owed any more"); return nothing; }
    const stored = d.households.load();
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
    const facts = noFacts();
    // What tell saved for these meals ("Saved for this Friday only."), said in this answer (owed.ts OwedTarget.said).
    facts.saved.push(...new Set(want.targets.filter((t) => asked.has(mealKey(t))).map((t) => t.said).filter((x): x is string => !!x)));
    const failed = (code: string): UpdatePlanResult => { d.log(`update_plan failed (${code}): what is owed stays owed`); return { ok: false, facts: { ...noFacts(), notes: [COULD_NOT_UPDATE] } }; };
    try {
      if (targets.length) {
        const done = await planRun({ stored, range: ahead, start: today, targets, trace, shown: () => planAhead(stored, today), changedNeeds });
        if (!done.ok) return failed(done.code);
        changed.push(...done.changed);
        // A removal they asked for that is still on a plate is said from the rows (never claimed off).
        const removed = targets.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(before.find((m) => mealKey(m) === mealKey(t)), dish).length).map((dish) => ({ meal: mealKey(t), dish })));
        facts.notes.push(...stillOnLines(planAhead(stored, today), removed));
      }
      // With a meal asked, its pass is the one (tell's specific path): the whole range is scored on the changed needs and a meal
      // that breaks them is fixed there too. Only rules owed: the generic path's re-check of the meals they are about.
      if (!targets.length && scopeMeals.size) {
        const range = list();
        const done = await planRun({ stored, range, start: today, targets: [], trace,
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
    d.log(days.size ? `update_plan: ${changed.map(mealKey).join(", ") || "a meal dropped"} planned again` : "update_plan: nothing had to change");
    const { tree } = view(stored);
    facts.changed = changedMeals(before, all, tree);
    // The view: each changed day in full, the whole plan when most of it changed. Nothing changed: no view.
    const shown = days.size ? wholeDays(all, changeShown(all, changed, { planQuestion: null, planMeals: [] }), days) : [];
    const whole = shown.length > 0 && wholePlanShown(shown, all);
    if (shown.length) facts.view = planView(stored, shown, today, whole).text;
    // Targets still missed: this run's, the shown days', and those of the people the owed change is about (review I2).
    const owedWho = new Set(want.who);
    const topic = new Set(owedWho.has("*") ? tracked(stored.household).map((p) => p.id) : [...owedWho]);
    const gap = gapFacts(stored.household, gapsToSay(stored.household, all, new Set((whole ? weekFrom(shown, today) : shown).map((m) => m.date)), topic), lastRun.found, all, lastSpeaker(stored));
    facts.still_short = gap.short;
    if (gap.offer) facts.ask.push(gap.offer);
    return { ok: true, facts };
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
    const none = { ok: true as const, facts: noFacts(), question: null, applied: [] as string[], trace };
    if (!fresh.length) return none;
    lastRun = { gaps: [], found: [] };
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
    const read = await readStep(d.ask, { household: known, today, time: d.time?.(), lines: fresh, recent: stored.setup.chat, planned: ahead.map(asPlanned), open: [...d.openQuestions(stored), ...plannerAsks(stored.setup)], log: d.log });
    if (!read.ok) { d.log(`read failed: ${read.code} ${read.message}`); return { ok: false, notRead: true, trace }; }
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
    // Someone's tracking turned on (off before, or new): the model fills in their usual portions for the kinds the family has not
    // given, said back below. The family's own rows stay and win. A failed call fills nothing, and anyone tracked with no model
    // rows and a kind not given is filled on a later turn (final review I5), once a turn.
    const turnedOn = tracked(applied0).filter((p) => !tracked(known).some((k) => k.id === p.id));
    const unfilled = tracked(applied0).filter((p) => !(p.portions ?? []).some((x) => x.by === "model")
      && PORTION_KINDS.some((k) => !(p.portions ?? []).some((x) => !x.dish && x.kind === k)));
    const { household: assumed, added } = await assumePortions(applied0, unfilled.map((p) => p.id));
    // A soft nutrient wish saved now on a tracked person keeps their numbers on the plan as it was, for the scorer (owner, 15 Dec).
    const book = d.numbers;
    const household = needBaselines(known, assumed, ahead.map(asPlanned), book ? (dish) => book.of(dish) : null);
    // Tracking back on ("track me again" after "stop tracking"): the model rows kept through "off" are what is assumed, so they
    // are read back the same, with no new call (owner, 15 Dec: re-tracking said nothing).
    for (const p of turnedOn) {
      if (added.has(p.id)) continue;
      const rows = (household.tree.find((n) => n.id === p.id)?.portions ?? []).filter((x) => x.by === "model" && !x.dish && !x.extra && x.kind);
      if (rows.length) added.set(p.id, { name: p.name, rows });
    }
    const asked1 = held.held;
    // What goes with a dish is asked as "every time <dish> is made"; anything else as "every <weekday>". A meal not planned
    // when asked keeps its date, so "Just this <weekday>" holds on that day.
    const choice: PendingChoice | null = asked1
      ? { ...(asked1.dish ? { ...pairingChoice(asked1.weekday, asked1.dish), dish: asked1.dish } : { question: choiceQuestion(asked1.weekday), options: choiceFor(asked1.touch, asked1.weekday),
          ...(ahead.some((m) => looseKey(m) === looseKey(asked1.touch)) ? {} : { date: asked1.touch.date }) }),
        need: asked1.need, asked: new Date().toISOString() }
      : settled ? null : pending;
    const now = new Date().toISOString();
    const handed = closeHandedOut(stored.setup, fresh);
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
        answered: [...new Set([...stored.setup.answered, ...r.answered.filter((id) => id !== SPECIAL_ID && id !== DISH_OFFER_ID && id !== WHICH_DISH_ID), ...(r.setupRestart ? [] : handed.closed.filter((id) => !isOwnQuestionId(id)))])]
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
        // The offer of found dishes is answered by this reply, whatever it says (taken up below on a yes).
        dishOffer: null,
        whichDish: null,
        // The review handed out after a restart is closed by their reply, and is no answered question.
        review: handed.closed.includes(REVIEW_ID) ? null : stored.setup.review ?? null,
        choice,
        // A list of saved rules is open only until the next line (listed again below when they asked for it now).
        rules: null,
        ...(grocery ? { grocery } : {}),
      },
    };
    next.setup.answered = next.setup.answered.filter((id) => id !== REVIEW_ID);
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
    // A correction names a dish in their words ("our dal"): it is the family's dish of that name, else the one dish on the plan
    // ahead (then in the dish book) whose name holds those words ("Moong dal"; owner, 15 Dec). None or several: nothing is kept,
    // the reply says so in code's words, and the read's own "saved" line for it is not passed on (stage's cannot rule: never
    // saved or promised).
    const plannedNames = [...new Set(ahead.flatMap((m) => [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]))];
    let bookNames: string[] | null = null;
    // An answer to the which-dish question ("the moong one") is read against the dishes it offered first.
    const whichOpen = stored.setup.whichDish ?? null;
    const resolveDish = (said: string): DishSaid => {
      if (whichOpen) { const one = dishSaid(said, whichOpen.dishes, [], stapleWords); if ("dish" in one) return one; }
      return dishSaid(said, plannedNames, bookNames ??= d.dishNames?.() ?? [], stapleWords);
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
      if (!d.numbers || !d.setNumbers || (!d.numbers.of(dish) && !tracked(household).length)) return;
      const got = await readNumbers(d.ask, [dish], { [dish]: note });
      const row = got.ok ? got.json[0] : undefined;
      if (!row) { d.log(`numbers of ${dish} not estimated again${got.ok ? "" : ` (${got.code})`}: kept as they were`); return; }
      const meal = ahead.find((m) => m.dishes.some((y) => dishKey(y) === dishKey(dish)))?.meal;
      const saved = d.setNumbers({ dish, kind: row.kind, unit: row.unit, ...(meal ? { meal } : {}), numbers: row.per }, opts.by);
      if (saved) reestimated.add(dishKey(dish));
      d.log(saved ? `numbers of ${dish} estimated again with ${JSON.stringify(note)}, kept per ${row.unit}` : `numbers of ${dish} not kept`);
    };
    // What a dish has in it, or not, as they said it: kept on the dish with their own words (a quote found in no family line of
    // these gives way to their one line), said in code's words from what was kept. No meal is planned for it now: a break it
    // shows is revised the next time that meal is planned. Its numbers are estimated again with their words (owner, 15 Dec).
    for (const c0 of r.contents ?? []) {
      const at = resolveDish(c0.dish);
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
    // A dish's numbers as the read estimated them from what the family said ("about 200 kcal a bowl"): a dish with no numbers
    // yet has them read first (one dish), then theirs go over them, converted to its unit (numbers.ts familyNumbers), and the
    // whole is kept as the family's. Not read and not all five given: not kept. Words with no number in them ("our dal has
    // paneer") are no numbers of theirs: the dish is estimated again with those words instead (owner, 15 Dec).
    for (const x0 of r.changes.nutrition?.dishes ?? []) {
      const at = resolveDish(x0.dish);
      if (!("dish" in at)) { if (!notKept.includes(x0.dish)) unresolved(x0.dish, at, "numbers", x0.quote ?? ""); continue; }
      const x = { ...x0, dish: at.dish };
      if (reestimated.has(dishKey(x.dish))) { d.log(`numbers of ${x.dish}: estimated again this turn already`); continue; }
      if (!/\d/.test(x.quote ?? "")) {
        // No number in their words: the read's numbers are its own guess, never kept as the family's. What the words say the
        // dish has, or has not, is kept as its contents (as on the dish_contents path, unless that path kept them this turn),
        // and its numbers are estimated again with the words when anyone would see them.
        const said = contentsInWords(x.quote ?? "");
        if ((said.has.length || said.not.length) && !keptContents.has(dishKey(x.dish))) {
          const one = theirs.length === 1 ? theirs[0] : null;
          const saved = d.setContents?.({ dish: x.dish, meal: null, has: said.has, not: said.not, quote: one?.text ?? x.quote ?? "", by: one && one.who !== "Family" ? one.who : null }, opts.by) ?? null;
          if (saved) {
            keptContents.add(dishKey(saved.name));
            d.log(`contents of ${saved.name} from a numbers entry: has ${JSON.stringify(saved.has)}, not ${JSON.stringify(saved.not)}`);
            const line = contentsLine(saved.name, saved.has, saved.not);
            if (line && !contentsLines.includes(line)) contentsLines.push(line);
          }
        }
        await estimateAgain(x.dish, x.quote ?? "");
        if (!reestimated.has(dishKey(x.dish))) d.log(`numbers of ${x.dish}: no number in their words, the read's guess is not kept`);
        // Nothing kept at all (no contents read from their words, no numbers estimated again): the read's own "saved" line for it
        // never reaches the reply, and code says nothing changed (never "Noted" for what was not kept; owner, 15 Dec).
        if (!keptContents.has(dishKey(x.dish)) && !reestimated.has(dishKey(x.dish))) {
          notKept.push(x0.dish);
          if (dishKey(x0.dish) !== dishKey(x.dish)) notKept.push(x.dish);
          const line = notReadLine(x.dish);
          if (!contentsNotes.includes(line)) contentsNotes.push(line);
        }
        continue;
      }
      let had = d.numbers?.of(x.dish) ?? null;
      if (!had && d.numbers) {
        const got = await readNumbers(d.ask, [x.dish]);
        const row = got.ok ? got.json[0] : undefined;
        if (row) had = { kind: row.kind, unit: row.unit, per: row.per, from: "model" };
        else d.log(`numbers of ${x.dish} not read first${got.ok ? "" : ` (${got.code})`}: only the family's own are kept`);
      }
      const merged = familyNumbers(had, x);
      if (!merged) { d.log(`numbers of ${x.dish} not kept: not every nutrient is known`); continue; }
      const meal = ahead.find((m) => m.dishes.some((y) => dishKey(y) === dishKey(x.dish)))?.meal;
      const saved = d.setNumbers?.({ dish: x.dish, kind: merged.kind, unit: merged.unit, ...(meal ? { meal } : {}), numbers: merged.per }, opts.by) ?? null;
      d.log(saved ? `numbers of ${x.dish} kept per ${merged.unit} (${JSON.stringify(x.quote)})` : `numbers of ${x.dish} not kept`);
    }
    // The read's own words for a correction not kept are never passed on as saved.
    const dishWords = (w: string) => quoteWords(w).replace(/^(?:our|the|my|your|this|that) /, "");
    // Only a saved line about that dish's correction is dropped: the dish's words with words about what it holds or its numbers
    // ("Dal has paneer in it (dish fact)."); another saved line naming the dish ("Dad wants more dal on Sundays") stays.
    const ABOUT_DISH = /\b(?:has|have|had|contains?|in it|made with|cooked with|put|added|no|without|kcal|calories?|protein|carbs?|fat|fibre|fiber|nutrition|numbers?|dish fact)\b/i;
    const aboutNotKept = (l: string) => ABOUT_DISH.test(l) && notKept.some((w) => ` ${quoteWords(l)} `.includes(` ${dishWords(w)} `));
    const savedSaid = notKept.length ? r.saved.filter((l) => !aboutNotKept(l)) : r.saved;
    // Tracking just turned on: the numbers of every dish in the shown plan are read now (one call), so its plates show them. The
    // plan itself is not changed here.
    if ((turnedOn.length || added.size) && d.numbers && ahead.length) {
      const book = d.numbers;
      // A row made for a dish in the family's words is theirs (round 4).
      const worded = familyWorded(household, d.dishNotes());
      const keepAs = { ...book, keep: (read: Parameters<typeof book.keep>[0]) => book.keep(read.map((x) => (worded(x.dish) ? { ...x, theirs: true } : x))) };
      await readUnknownNumbers(d.ask, household, ahead.map(asPlanned), keepAs, (dish) => book.of(dish), d.log);
    }
    // To the person speaking, "you" (owner, 15 Dec); anyone else by name.
    const readBacks = readBacksOf(household, added, ahead.map(asPlanned), speakerId(household.tree, theirs));
    // Prep habits and a dish's own prep, as they said them (owner, 11 Dec): kept (newest wins), said in code's words. Where it was
    // heard: a reply to the Sunday "Night-before prep" line, the setup's prep question, else the chat.
    const sunday = !![...stored.setup.chat, ...fresh].filter((l) => l.who === ASSISTANT && !l.note).at(-1)?.text.includes(PREP_LINE_START);
    const prepAsked = [...(stored.setup.handedOut ?? []), ...stored.setup.answered].includes(PREP_HABIT_ID);
    for (const h of r.prepHabits ?? []) {
      if (!d.setPrepHabit) break;
      const had = (d.prepHabits?.() ?? []).some((x) => x.kind === h.kind);
      d.setPrepHabit({ kind: h.kind, item: h.item, value: h.value, quote: h.quote || null, at: now, from: sunday ? "sunday" : prepAsked && !had ? "interview" : "chat" }, opts.by);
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
    const householdChanged = JSON.stringify([known.tree, known.routine]) !== JSON.stringify([household.tree, household.routine]);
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
    // Butler-driven plan updates (owner, 10 Dec; owed.ts): with a plan ahead and the setup week planned, a change is saved here
    // and what the plan owes for it is recorded; update_plan re-plans it. A question about the plan or days asked for first
    // re-plan whatever is owed, then answer from the plan. The setup's own plans (the open first plan, the OK, the rest of the
    // setup week) are made here as before.
    const direct = !!r.planQuestion || !!rangeAsked(r.planRange, today);
    const owing = !restart && ahead.length > 0 && !direct && !r.planOk && !firstOpen && !restOfSetupWeek(next, today);
    /** The owed meals this message adds: its touches (not options), with what they asked there. */
    let owedTouches: Touch[] = [];
    if (owing) {
      const locked = lockedOf(ahead, today);
      const familyLines = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text);
      const inRange = r.touches.filter((t) => t.keep !== "option" && ahead.some((m) => mealKey(m) === mealKey(t)) && !locked.has(mealKey(t)));
      owedTouches = groundedRemovals(familyLines, oneMealTouches(familyLines, inRange));
      const scope = householdChanged ? changeScope(known, household, ahead.map(asPlanned)) : { meals: new Set<string>(), who: new Set<string>() };
      // Only a one-time change says "for this <day> only" (a meal that follows a lasting rule is said by that rule's own line).
      const saidOf = (t: Touch) => (asked1 && mealKey(asked1.touch) === mealKey(t)) || ((t.keep ?? "this_time") !== "this_time" && t.keep !== "unclear")
        ? undefined : keepLine({ keep: "this_time", weekday: weekdayLong(t.date), meal: t.meal, saved: true });
      const targets: OwedTarget[] = owedTouches.map((t) => { const said = saidOf(t); return { date: t.date, meal: t.meal, ...(t.want ? { want: t.want } : {}), ...(t.remove?.length ? { remove: t.remove } : {}), ...(said ? { said } : {}) }; });
      if (targets.length || scope.meals.size) {
        d.households.setOwed(addOwed(d.households.owed(), { targets, meals: [...scope.meals], who: [...scope.who], needs: scope.meals.size ? [...changedNeeds] : [] }), "app");
        d.log(`owed: ${targets.map(mealKey).join(", ") || "no meal asked"}; ${scope.meals.size} meal${scope.meals.size === 1 ? "" : "s"} a rule is about`);
      }
      // What they asked stays on the meal (owner 8 Dec): the re-plan of it keeps it, until they ask something else there.
      d.plans.saveAsked(owedTouches.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
    } else if (direct && ahead.length && isOwed(d.households.owed())) {
      // The fallback: the Butler never called update_plan; what is owed is planned before the plan is shown.
      const done = await updatePlan();
      d.log(done.ok ? `owed re-planned before the answer: ${done.facts.changed.length} meal${done.facts.changed.length === 1 ? "" : "s"} changed` : "owed re-plan before the answer failed: kept owed");
      // Its gaps are the earlier message's, never said on this reply (owner, 15 Dec: a gap line only on the reply to its message).
      lastRun = { gaps: [], found: [] };
      ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    }
    const toPlan = !restart && !owing && (r.touches.some((t) => t.keep !== "option") || optionTargets.length > 0 || changesAnything(r.changes, known));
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
    const notes: string[] = [...contentsNotes];
    const asks: AskFact[] = [];
    // A yes to the dishes found for a target: theirs from now on, for later plans (owner, 15 Dec).
    const dishOfferOpen = stored.setup.dishOffer ?? null;
    if (dishOfferOpen && r.dishesYes === true && d.takeUpDishes) {
      const taken = d.takeUpDishes(dishOfferOpen.dishes, opts.by);
      d.log(`suggest: ${taken.length ? `taken up ${andList(taken)}` : "none of the dishes offered is in the book any more"}`);
      if (taken.length) keepLines.push(dishesAddedLine(taken));
    } else if (dishOfferOpen) d.log(`suggest: offer of ${andList(dishOfferOpen.dishes)} ${r.dishesYes === false ? "declined" : "not answered, closed"}`);
    // Tracking, a daily target or a portion saved now, in code's words from the tree (round 4: the planner says what was stored).
    const speaker = speakerId(household.tree, theirs);
    const names = view(next).tree;
    keepLines.push(...nutritionSaved(known, household, speaker, names));
    // What was assumed for the people whose tracking just turned on: the read-back by meal, a view of its own, and the ask to say
    // what is off.
    const readBackView = readBacks.length ? readBacks.join("\n") : null;
    if (readBackView) asks.push({ id: PORTIONS_ID, text: PORTIONS_ASK });
    /** Each "Changed this <weekday> only." line with its meal and that meal's dishes (before and after). */
    const touchesSaid: { line: string; meal: string; dishes: string[] }[] = [];
    /** Set when this turn changed the open first plan: its days are shown again, with the ask to OK it. */
    let firstAgain = false;
    let recheckRan = false;
    // Step 1, a touch change (or a question about the plan): fix the meals asked for, or answer from the whole plan.
    if ((toPlan || r.planQuestion) && ahead.length) {
      if (!toPlan) {
        // Only a question about the plan: the view is only the meals it is about ("what's for dinner tonight?": tonight's
        // dinner), the whole plan only when it is about the plan or the week. "Why is this in the plan?" is answered with where it
        // came from (who said each rule), never with the plan sent again.
        const all = planAhead(next, today);
        if (r.planWhy) sources = sourcesText(next.household);
        else { const shown = askedMeals(all, r.planMeals); planShown = planView(next, shown, today, wholePlanShown(shown, all)); }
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
        const asks0 = touches.filter((t) => t.keep !== "option");
        const targets: Target[] = [...asks0.map((t) => ({ date: t.date, meal: t.meal, want: t.want, ...(t.remove?.length ? { remove: t.remove } : {}) })), ...optionTargets];
        // What they took off: only dishes the meal had (a removal of a dish it never had is no change, and nothing is claimed).
        const removed = touches.flatMap((t) => (t.remove ?? []).filter((dish) => removedFrom(ahead.map(asPlanned).find((m) => mealKey(m) === mealKey(t)), dish).length)
          .map((dish) => ({ meal: mealKey(t), dish })));
        // Shown after a change: each changed day in full (and the meals a question beside it names), the whole plan when most
        // of it changed or they asked to see it (changeShown). A day whose meal the change dropped or emptied (a box) is a
        // changed day too (owner, 10 Dec).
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
        const done = await planRun({ stored: next, range: ahead, start: today, targets, trace, shown: () => planAhead(next, today), changedNeeds,
          ...(recheck ? { recheck: { locked: lockedSoon(ahead, today, d.time?.(), next.household.routine.meals), ...scope } } : {}),
          pick: (changed, all) => {
            dropped = changedDates(before, all);
            return wholeDays(all, changeShown(all, changed, r), new Set([...changed.map((m) => m.date), ...dropped]));
          } });
        if (!done.ok) {
          d.log(`plan after a message failed: ${done.code}`);
          keepQuestion(question, now);
          // What was saved, and what was assumed for a newly tracked person, is still said, whatever happened to the plan check.
          return { ok: true, facts: { ...noFacts(), saved: keepLines, notes: [...notes, PLAN_NOT_CHANGED], view: readBackView, ask: asks }, question, ...(r.cannot?.length ? { cannot: r.cannot } : {}),
            feedback, ...(asking ? { options: choice!.options } : {}), applied, trace };
        }
        // What they asked stays on the meal (owner 8 Dec): a later plan of it keeps it, until they ask something else there.
        d.plans.saveAsked(asks0.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
        const updated = done.changed.length > 0 || dropped.size > 0;
        const whole = updated || !!r.planQuestion;
        // A removal they asked for that is still on a plate is said from the rows (never claimed off, never silence).
        const stillOn = stillOnLines(planAhead(next, today), removed);
        if (stillOn.length) d.log(`${andList(removed.map((x) => x.dish))} asked off, still on the rows: said as a fact`);
        notes.push(...stillOn);
        changedAny = updated;
        recheckRan = recheck;
        if (recheck) d.log(updated ? `household change: ${done.changed.map(mealKey).join(", ") || "a meal dropped"} planned again` : !done.trace.includes("revise") ? "household change: nothing had to change" : "household change: a meal fails, no better one kept");
        // A change to the open first plan: its days again, in full and as it was sent (its title, no link), with the ask to OK
        // it (owner, 10 Dec).
        firstAgain = firstOpen && (updated || asks0.length > 0);
        planShown = firstAgain ? firstPlanAgain(next) : whole ? planView(next, done.shown, today, wholePlanShown(done.shown, planAhead(next, today))) : null;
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
    // An owed meal change is said as saved ("Saved for this Tuesday only."; owner, 10 Dec: it is saved, not changed yet), in
    // update_plan's answer, which says what the meal became (owed target's `said`). Said here only when the plan update is not
    // coming.
    for (const t of owing ? [] : owedTouches) {
      if (asked1 && mealKey(asked1.touch) === mealKey(t)) continue;
      // Only a one-time change says "for this <day> only": a meal that follows a lasting rule is said by that rule's own
      // "Saved: …" line (live 10 Dec: "<child> doesn't like <dish>" said "Saved for this Sunday only.").
      if ((t.keep ?? "this_time") !== "this_time" && t.keep !== "unclear") continue;
      const line = keepLine({ keep: "this_time", weekday: weekdayLong(t.date), meal: t.meal, saved: true });
      if (!keepLines.includes(line)) keepLines.push(line);
      touchesSaid.push({ line, meal: t.meal, dishes: [...(ahead.find((m) => mealKey(m) === mealKey(t))?.dishes ?? [])] });
    }
    // Step 2: once they have OK'd the setup's first plan, the rest of its week is planned here, in this same call (owner, 10 Dec).
    // A change to the first plan is no OK: it shows the first plan again (step 1) and plans nothing more. A household that OK'd
    // it with days still open is retried on a later turn: one that changes the plan, or one that changes nothing and asks
    // nothing about it. Only the slot-days with no saved plan are planned. A line that is no answer to the plan (a routine word,
    // a question) plans nothing more.
    const answeredPlan = r.planOk || (!!next.setup.settledAt
      && (changedAny || r.touches.some((t) => t.keep !== "option") || (!toPlan && !r.planQuestion)));
    const rest = !restart && answeredPlan ? restOfSetupWeek(next, today) : null;
    if (rest) {
      const done = await rangeRun(rest.from, rest.days, { fillOnly: true, noLink: true });
      if (done.ok) { pageLink = d.link(mondayOf(next.setup.firstPlan!.from)); steps++; planShown = done.shown; planned = { from: done.from, to: done.to }; }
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
        d.log(`first plan OK'd: the rest of its week was planned already (${dates[0]} to ${dates[dates.length - 1]}), shown`);
      }
    }
    // Step 3: the days they asked for, only where nothing is planned yet.
    const asked = rangeAsked(r.planRange, today);
    // Days asked for during the setup questions are a quick answer: never the first plan, and the ask offers to go on.
    const quick = !!asked && !!(await d.interviewOpen?.(d.households.load()));
    if (asked) {
      const done = await rangeRun(asked.from, asked.days, { fillOnly: true, quick });
      if (done.ok) { steps++; rangeRan = true; planShown = done.shown; planned = planned ? { from: planned.from < done.from ? planned.from : done.from, to: planned.to > done.to ? planned.to : done.to } : { from: done.from, to: done.to }; }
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
    if (!planShown && !question && !keepLines.length && !changedNeeds.size && !changedAny && !rangeRan && !pageLink && !(owing && planUpdateOf(d.households.owed()))) {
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
    // whose own tracking, targets or portions this message changed; then the one offer of dishes found for them.
    const plan = planAhead(next, today);
    const nutritionOf = (n?: TreeNode) => JSON.stringify([n?.nutrition ?? null, n?.targets ?? [], n?.portions ?? []]);
    const topic = new Set(household.tree.filter((n) => nutritionOf(n) !== nutritionOf(known.tree.find((x) => x.id === n.id))).map((n) => n.id));
    const gap = gapFacts(household, gapsToSay(household, plan, planShown?.days ?? new Set(), topic), lastRun.found, plan, speaker);
    if (gap.offer) asks.push(gap.offer);
    // What is saved, as they asked: listed and numbered from the saved rows (never the model's words), and kept so their next
    // line can pick one to remove.
    let rulesView: string | null = null;
    if (rulesAsked) {
      const items = savedRules(d.households.load().household, d.options?.() ?? [], rulesAsked);
      if (items.length) { const cur = d.households.load(); d.households.save({ ...cur, setup: { ...cur.setup, rules: { items, asked: now } } }, "app"); }
      rulesView = rulesText(items, rulesAsked);
      if (items.length) asks.push({ id: RULES_PICK_ID, text: RULES_REMOVE_ASK });
    }
    // The open first plan, changed and shown again: the ask to OK it; the planner's own grocery question waits for their OK.
    if ((firstAgain || (recheckRan && firstOpen)) && !rangeRan) {
      feedback = false;
      question = null;
      asks.push({ id: FIRST_PLAN_ID, text: FIRST_PLAN_CLOSE });
    }
    // An unclear request: one question with two options; the meal changed now, the need waits for the answer.
    if (choice && choice !== pending) question = choice.question;
    // Tracking is offered once, on the turn the family OKs the first plan (never when anyone is tracked, never again once offered).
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
      notes.push(WEEK_PAGE_NOTE);
    }
    // What was kept: code's phrases; with none, the read's own lines, for the Butler only (never read back during the setup).
    const saved = keepLines.length ? keepLines : householdChanged && !alreadyNoted ? savedSaid : [];
    const facts: Facts = { saved, changed: changedMeals(startPlan, planAhead(next, today), names), still_short: gap.short, ask: asks,
      view: [planShown ? linkLast(planShown.text) : null, readBackView, rulesView].filter(Boolean).join("\n\n") || null, notes,
      ...(planned ? { planned } : {}), ...(sources ? { sources } : {}) };
    const out: MessageResult = { ok: true, facts, question, ...(r.cannot?.length ? { cannot: r.cannot } : {}), feedback, ...(choice && choice !== pending ? { options: choice.options } : {}), applied, trace };
    const planUpdate = owing ? planUpdateOf(d.households.owed()) : undefined;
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
  async function rangeRun(from: string, days: number, opts: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromMinute?: number | null; noLink?: boolean; quiet?: boolean } = {}): Promise<{ ok: true; from: string; to: string; shown: { text: string; days: ReadonlySet<string> }; meals: PlannedMeal[]; trace: string[] } | { ok: false; code: string; trace: string[] }> {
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
    if (opts.fillOnly && !all.length) return { ok: false, code: "nothing_to_fill", trace };
    const off = all.filter((t) => t.off).map((t): PlannedMeal => ({ date: t.date, meal: t.meal, status: t.off!, dishes: [], plates: [] }));
    if (off.length) d.plans.save(off, "app");
    const targets: Target[] = all.filter((t) => !t.off).map(({ date, meal }) => ({ date, meal }));
    const done = await planRun({ stored, range: off.length ? d.plans.list(from, to) : range, start: from, targets, trace, changedNeeds: null,
      shown: () => inOrder(stored, d.plans.list(from, to)), ...(opts.quiet ? { quiet: true } : {}) });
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
    return { ok: true, from, to, shown: { text, days: new Set(shownDates(shown)) }, meals: done.changed, trace };
  }
  /** The setup's first plan, from `from` to `to`. */
  function markFirst(from: string, to: string) {
    const cur = d.households.load();
    if (!cur.setup.firstPlan) d.households.save({ ...cur, setup: { ...cur.setup, firstPlan: { from, to } } }, "app");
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
  async function planRange(from: string, days: number, opts?: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromMinute?: number | null }): Promise<RangeResult> {
    lastRun = { gaps: [], found: [] };
    const firstNow = !!opts?.first && !d.households.load().setup.firstPlan;
    const r = await rangeRun(from, days, opts);
    if (!r.ok) {
      // A first plan whose days were all planned already (a quick plan before it covered them) is still the first plan.
      if (opts?.first && r.code === "nothing_to_fill") markFirst(from, addDays(from, days - 1));
      return { ok: false, code: r.code, facts: { ...noFacts(), notes: r.code === "nothing_to_fill" ? [] : [PLAN_NOT_READY] }, trace: r.trace };
    }
    const stored = d.households.load();
    const facts: Facts = { ...noFacts(), view: r.shown.text, planned: { from: r.from, to: r.to } };
    // The setup's first plan is the plan and its ask only (owner, 10 Dec). Any other plan says a target it still misses, with the
    // one offer of dishes found for it (owner, 15 Dec).
    if (firstNow) facts.ask.push({ id: FIRST_PLAN_ID, text: FIRST_PLAN_CLOSE });
    else if (lastRun.gaps.length) {
      const gap = gapFacts(stored.household, lastRun.gaps, lastRun.found, r.meals.length ? inOrder(stored, d.plans.list(r.from, r.to)) : [], lastSpeaker(stored));
      facts.still_short = gap.short;
      if (gap.offer) facts.ask.push(gap.offer);
    }
    if (opts?.quick) { offerSent(); facts.ask.push({ id: SETUP_OFFER_ID, text: SETUP_OFFER }); }
    return { ok: true, from: r.from, to: r.to, facts, trace: r.trace };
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
    const prep = weekPrepLine(saved.filter((m) => m.status === "cook").map((m) => ({ date: m.date, dishes: m.dishRows.map((x) => ({ name: x.name, prep: x.prep })) })), d.prepHabits?.() ?? [], d.today());
    return [WEEK_PLANNED(d.link(mondayOf(from))), "", WEEK_PLANNED_QUESTION, ...(prep ? ["", prep] : [])].join("\n");
  }

  // One change at a time for the household: a call that comes while another runs waits for it, then works on its result.
  let running: Promise<unknown> = Promise.resolve();
  const inTurn = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const next = running.then(() => f(...a));
    running = next.catch(() => undefined);
    return next;
  };
  return { message: inTurn(message), planRange: inTurn(planRange), updatePlan, topUp: inTurn(topUp), savedMessage,
    setTracking: inTurn(setTracking) };
}
export type Cycle = ReturnType<typeof cycle>;
