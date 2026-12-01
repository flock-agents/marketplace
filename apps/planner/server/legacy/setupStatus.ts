// The setup's checklist for the Butler (agentInterface.setup, the `status` operation; spec 2026-11-27 "Contract"). Built from
// the planner's own setup questions (flock.app.json setup[]): their ids, their wording and their recall form. Deterministic
// and fast: rows read, no model.
//
//   A question is done only when what it fills is saved (the rows apply_setup's read or a typed tool wrote), or set_answered
//   says it was answered with nothing to save. Skipped (set_answered skipped): never blocks, asked once more after the first
//   plan. What Flock's household facts already say for it is `heard`, and it is asked in its recall form.
//   Blocking: the questions without a default, asked before the first plan; at most NOW_MAX of them are "now"
//   (blocks_first_task), the rest come after (later). Questions with a default never block (improves, with the default).
//   The grocery questions come after the first plan (improves): naming the apps only saves them; connecting them is offered
//   once (connectLater answered or skipped), and goes ahead on that one yes.
//   The question about a complete plate (score/plates.ts: "Is pasta the whole dinner, or do you have something with it?") comes
//   once the first plan exists, a gap after the blocking ones, never blocking; each meal's is asked until the family's words
//   settle it or it is answered or skipped once.
//   Stage: asking until every blocking question is answered; first_task until today is planned; feedback until the
//   SETUP_PLAN_DAYS from the first plan's start are planned, each setup plan confirmed by the family (setupRanges.ts: feedback
//   on its days or an OK; the next days are planned only after it) and the grocery apps were asked; then done.
//
//   The order (spec 2026-11-29 "The flow"): the blocking questions are the four rounds (setupQuestions.ts ROUNDS), one topic
//   each and one round at a time: cooking, who eats where, then every meal in one question. Then the confirms (the open asks the
//   update kept): one message of at most two, an allergy, a health need or a fast first,
//   none at all when there are none; each handed out once (markAsked). "Anything special?" (setupQuestions.ts SPECIAL_ID) is
//   asked once among them, as an ask of its own that any reply closes; then the first plan. Nothing said or saved is read back
//   (owner, 29 Nov): the plan is what the family checks. Setup is never done while an ask handed out has no reply; once done it
//   stays done (the update asks what comes after).
import type { Hono } from "hono";
import { _settings } from "@flock/app-kit";
import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { house as house_t, items as items_t, library as library_t, people as people_t, plan_feedback, rules as rules_t, slot_days } from "./db/schema";
import { APP_NAMES, type GroceryApp } from "./db/constants";
import { addDays, todayStr } from "./dates";
import { cookVisits, daysSaid, getHouse, houseView, isObject, list, refuse, writeRoutes, type Db, type Emit } from "./family";
import { cookLine, daysOf, ruleSaid, whoAsk, whoAsked, withoutPlaceholders, type SetupState } from "./setup";
import { AFTER_PLAN, IN_SPECIAL, QUESTIONS, ROUNDS, SPECIAL_ID, type Question } from "./setupQuestions";
import { commit, listLibrary, listRules, listSlotDays, listSlots, type Slot } from "./slotStore";
import { describedPlates, isPlateGapId, plannedPlates, plateGap } from "./score/plates";
import { getScoreProfile } from "./score/profileStore";
import { HOUSE, listCooks, listProfiles, type DietProfile } from "./profiles";
import { askKey, asksOf, markAsked, patchUpdateState, platesAsked, recordAsks, recordPlateAsked, updateState, type AskKind, type OpenAsk, type UpdateState } from "./updateState";
import { getRoles, hasRoles, rolesSaid, type HouseRoles } from "./roles";
import { setupFocus } from "./setupFocus";
import { ruleImpact } from "./ruleImpact";
import { pendingRange, rangesConfirmed } from "./setupRanges";

// ── The answer ──

export type Critical = "blocks_first_task" | "improves" | "later";
export type Missing = { id: string; what: string; critical: Critical; ask?: string; default?: string; heard?: string };
export type Stage = "asking" | "first_task" | "feedback" | "done";
/** One topic of the coverage map (design 03: structure is a coverage map inside a rigid frame): structured when its core is
 *  saved, words when only the family's words are, answered when there was nothing to save, null when not yet. */
export type Coverage = { id: string; what: string; required: "first_plan" | "later"; covered: "structured" | "words" | "answered" | null };
/** The area a question is about: the gaps asked together are of one area, so the Butler can ask them as one question. */
export type Topic = "people" | "meals" | "cooking" | "other";
/** A question worth asking now (at most NOW_MAX, ranked): the app's wording (the recall form when something was heard), why,
 *  and its area. */
export type Gap = { id: string; ask: string; why: string; topic: Topic };
/** What the Butler does next, as data: the checklist words it as `next`, the focus (setupFocus.ts) as the Butler's instruction. */
export type Step =
  /** One round's questions; `ask`: the round's one question, when its questions merge into one (breakfast and lunch). */
  | { do: "ask"; ids: string[]; ask?: string }
  /** The confirms after the rounds: at most CONFIRM_MAX, with "anything special?" once, in one message. */
  | { do: "confirm"; asks: OpenAsk[] }
  | { do: "first_plan"; from: string; days: number }
  /** `pending`: the setup plan not confirmed yet (setupRanges.ts), and whether the family has seen it. */
  | { do: "ask_feedback"; pending?: PendingPlan }
  | { do: "plan_rest"; from: string; days: number }
  | { do: "grocery_apps" }
  /** The apps are named, none connected and connecting was never offered: offer it once. */
  | { do: "connect_apps"; apps: string[] }
  /** Nothing to ask or do until the family replies: setup is not finished. */
  | { do: "wait" }
  | { do: "done" };
export type PendingPlan = { from: string; to: string; shown: boolean };
export type SetupStatus = { ready: boolean; stage: Stage; known: string[]; missing: Missing[]; coverage: Coverage[]; gaps: Gap[]; first_task: string; step?: Step; next?: string };

/** The first plan of the setup: this many days from today; then the rest of the first week. */
export const FIRST_PLAN_DAYS = 3;
/** Before this hour (local) the day has barely begun: the first plan starts today, its breakfast still ahead (manual test,
 *  30 Nov: at 00:22 on Monday the plan began on Tuesday). */
export const EARLY_DAY_HOUR = 6;
/** The first plan's first day: today when the day has barely begun, else tomorrow. */
export const firstPlanDay = (today: string, now?: string | Date | null): string => {
  const at = now ? new Date(now) : null;
  return at && !Number.isNaN(at.getTime()) && at.getHours() < EARLY_DAY_HOUR && todayStr(at) === today ? today : addDays(today, 1);
};
/** The first plan's first day, recorded when the early hour moves it to today (ruleImpact). */
export const firstPlanFrom = (today: string, now?: string | Date | null): string => {
  const from = firstPlanDay(today, now);
  if (from === today) ruleImpact({ stage: "status", rule: "setupStatus.firstPlanDay", quote: String(now ?? ""), before: addDays(today, 1), after: today, effect: "changed" });
  return from;
};
export const SETUP_PLAN_DAYS = 7;
/** A setup whose first plan is this old is done, whatever is left. */
export const SETUP_SETTLED_DAYS = 14;
/** The blocking questions given as "now" at a time. */
export const NOW_MAX = 3;
/** The confirms asked in one message. */
export const CONFIRM_MAX = 2;
/** A confirm handed out this recently is handed out again (the same turn reading the status twice); after it, never. */
export const ASKED_FRESH_MS = 10 * 60_000;
/** The meals round as one question (owner, exp.5): what they generally eat at each meal not heard yet, the last few days as
 *  examples, and what goes in each box when asked with it. */
export function mealsAsk(meals: string[], boxes: boolean): string {
  const list = meals.length <= 1 ? meals.join("") : `${meals.slice(0, -1).join(", ")} and ${meals[meals.length - 1]}`;
  return `What do you generally eat for ${list}${boxes ? ", and what goes in each box" : ""}? Recall what you had in the last few days too.`;
}

// ── The confirms (spec "Contract between lane A and lane B") ──
// AskKind, OpenAsk, markAsked and the kept asks are lane B's store (updateState.ts); re-exported for the focus and tests.
export type { AskKind, OpenAsk };

/** The order confirms are asked in: what is about someone's health first, then the rest as the spec's table has them. */
const KIND_RANK: AskKind[] = ["allergy", "health", "fast", "box", "who", "word", "plate", "visit", "feedback", "fallback", "held"];
const rankAsks = (xs: OpenAsk[]): OpenAsk[] => xs.map((a, i) => ({ a, i })).sort((x, y) => KIND_RANK.indexOf(x.a.kind) - KIND_RANK.indexOf(y.a.kind) || x.i - y.i).map((x) => x.a);
/** An ask still to hand out: open, and never handed out, or handed out only just now. */
const toHand = (a: OpenAsk, now: string): boolean => !a.closed_at && (!a.asked_at || Date.parse(now) - Date.parse(a.asked_at) < ASKED_FRESH_MS);
/** An ask handed out with no reply yet: setup is not done (A6). */
const waiting = (a: OpenAsk): boolean => !!a.asked_at && !a.closed_at;
const HEARD_MAX = 160;
/** Whole days from `a` to `b` (YYYY-MM-DD). */
const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T12:00:00`) - Date.parse(`${a}T12:00:00`)) / 86_400_000);

export const FIRST_TASK = `Make a ${FIRST_PLAN_DAYS}-day meal plan from tomorrow`;
/** The checklist's `next` while the family's reply is awaited: never read as done. */
export const WAITING = "Waiting for their reply; setup is not finished";
export const HOW_IT_WORKS_NEXT = "Setup is done: tell them once, in one short message, how it goes from here: a plan for the week every Sunday, a check at 3 pm and 7 pm with the cart, nothing ordered without their yes, and a reel they send can be saved as a recipe";

// ── What it is read from ──

export type StatusHousehold = { people: { name: string; group: string; self: boolean }[]; cookName: string | null; hasCook: boolean;
  /** The cook as the household facts say it ("Sunanda, Mon-Sat, 8am"); "" when none. */ cookSaid: string;
  /** The named cooks of the household's help. */ cookNames: string[];
  weekly: { person: string; where: string; weekdays: string[] }[] };
export type Snapshot = {
  household: StatusHousehold;
  /** What is saved for each question (the rows it fills), in words; non-empty: the question is done. */ facts: Record<string, string>;
  /** Answered with nothing to save (set_answered). */ answered: string[];
  /** Skipped for now (set_answered skipped): never blocks; asked once more after the first plan. */ skipped: string[];
  /** What Flock's household facts already say for a question (asked in its recall form). */ heard: Record<string, string>;
  /** Lines of what is saved, for `known`. */ saved: string[];
  apps: { named: string[]; connected: string[]; historyRead: boolean };
  /** Boxes and own meals of children (childDiffers). */ childOwn: string[];
  planned: string[];
  /** Said something about the plan: each setup plan confirmed (setupRanges.ts), else, with none kept, any change since the first. */
  feedback: boolean;
  /** The setup plan the family has not confirmed yet: the next days wait for it. */ pending?: PendingPlan | null;
  /** The open confirms the update kept (lane B's setup state `asks`); closed ones carry closed_at. */ asks: OpenAsk[];
  /** When setup was first done: it stays done. */ doneAt?: string | null;
  /** Now, as an ISO time: when an ask handed out is still fresh (tests give it; else the clock). */ now?: string;
  /** The topics whose structured core is saved (the coverage map). */ structured?: string[];
  /** Musts said only in words (an allergy or a diet no closed value fits): the topic is not covered until they are structured. */ mustsOpen?: string[];
  /** Who decides the meals and who buys the groceries, as the planner saved them (roles.ts). */ roles?: HouseRoles;
  /** People whose needs differ from the house's with no own dish, swap or answer yet (undecidedPeople). */ undecided?: string[];
  /** The question about a complete plate, while open (score/plates.ts plateGap). */ plate?: Gap | null;
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const cut = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).replace(/\s+\S*$/, "")}...`);

/** A `when` of the manifest, on the snapshot: terms joined by "and", each optionally "!", "household.<fact>" or "<fact> has <x>". */
export function holds(when: string | undefined, s: Snapshot): boolean {
  if (!when) return true;
  const h = s.household;
  const fact = (t: string): boolean => {
    const has = /^household\.help has cook$/.exec(t);
    if (has) return h.hasCook;
    switch (t) {
      case "household.people": return h.people.length > 0;
      case "household.several": return h.people.length > 1;
      case "household.children": return h.people.some((p) => p.group === "child");
      case "groceryApps": return s.apps.named.length > 0 || s.apps.connected.length > 0;
      case "connected": return s.apps.connected.length > 0;
      // Said something about the plan since the first one (the connect offer comes after the first plan's feedback).
      case "feedback": return s.feedback;
      case "childDiffers": return s.childOwn.length > 0;
      case "undecided": return !!s.undecided?.length;
      // Who does the cooking is said, and it is someone in the family (no cook): who cooks and who takes care of it are not asked again.
      case "whoCooks": return !h.hasCook && done("whoCooks", s);
      default: return false;
    }
  };
  return when.split(/\s+and\s+/).every((t) => (t.trim().startsWith("!") ? !fact(t.trim().slice(1).trim()) : fact(t.trim())));
}

/** The weekday lunch line from the household's weekly patterns, the speaker as "you" (contract §10 {{lunchKnown}}); null: none. */
export function lunchKnown(h: StatusHousehold): string | null {
  const away = new Map<string, string[]>();
  for (const w of h.weekly) {
    if (w.where === "home" || !w.weekdays.some((d) => ["Mon", "Tue", "Wed", "Thu", "Fri"].includes(d))) continue;
    const who = h.people.find((p) => same(p.name, w.person));
    (away.get(w.where) ?? away.set(w.where, []).get(w.where)!).push(who?.self ? "you" : w.person);
  }
  if (!away.size) return null;
  const parts = [...away.entries()].map(([where, ps]) => {
    const who = ps.includes("you") ? ["you", ...ps.filter((p) => p !== "you")] : ps;
    return `${andList(who)} ${who.length > 1 || who[0] === "you" ? "are" : "is"} at ${where === "office" || where === "work" ? "the office" : where}`;
  });
  const home = h.people.filter((p) => !h.weekly.some((w) => same(w.person, p.name) && w.where !== "home")).map((p) => (p.self ? "you" : p.name));
  return `On weekdays ${parts.join(" and ")}${home.length ? `; ${andList(home)} ${home.length > 1 || home[0] === "you" ? "have" : "has"} lunch at home` : ""}.`;
}

/** A wording with its placeholders filled; null when one cannot be (the question's fallback is asked then). */
function fill(text: string, s: Snapshot, heard?: string): string | null {
  const kids = s.household.people.filter((p) => p.group === "child").map((p) => p.name);
  const values: Record<string, string | null> = {
    you: "you", heard: heard ?? null, cookName: s.household.cookName ?? "your cook", children: kids.length ? andList(kids) : null,
    lunchKnown: lunchKnown(s.household), boughtSaid: null, undecided: s.undecided?.length ? andList(s.undecided) : null,
  };
  let ok = true;
  const out = text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => { const v = values[k]; if (!v) ok = false; return v ?? ""; });
  return ok ? out.replace(/\s+/g, " ").trim() : null;
}

function askOf(q: Question, s: Snapshot, heard?: string): string {
  if (heard && q.recall) { const r = fill(q.recall, s, cut(heard, HEARD_MAX)); if (r) return r; }
  return fill(q.ask, s) ?? (q.fallback ? fill(q.fallback, s) : null) ?? fill(q.reask ?? "", s) ?? q.ask.replace(/\{\{\w+\}\}/g, "").trim();
}

/** What a question is about, for the checklist: its fills in plain words. */
const WHAT: Record<string, string> = {
  whoCooks: "Who does the cooking", pain: "The hardest part of meals", apps: "The grocery apps", mainApp: "The main grocery app", lunchWhere: "Weekday lunch: who has it at home, who carries it",
  special: "Anything someone doesn't eat, an allergy or a fasting day", cook: "The cook's meals and times", cookTime: "The cook's time", otherDays: "Who cooks on other days, and meals eaten out or ordered in",
  roles: "Who takes care of the cooking",
  childSame: "Whether the children eat the family's food", familyBreakfast: "The family's breakfasts", familyLunch: "The family's lunches",
  familyDinner: "The family's dinners", childMeals: "The children's own meals and boxes", differently: "Anyone who eats differently",
  ownDish: "Whether someone with different needs has a dish of their own", subscriptions: "Anything on a subscription", connectLater: "Signing in to a grocery app", orderFindings: "What their orders say they buy",
};

const TOPICS: Record<string, Topic> = {
  differently: "people", ownDish: "people", childSame: "people", lunchWhere: "people",
  familyBreakfast: "meals", familyLunch: "meals", familyDinner: "meals", childMeals: "meals",
  whoCooks: "cooking", cook: "cooking", cookTime: "cooking", otherDays: "cooking", roles: "cooking",
};
export const topicOf = (id: string): Topic => TOPICS[id] ?? "other";
/** The questions with each area's together, the areas in the order their most needed question comes: the first NOW_MAX asked
 *  are related (one area, then the next), never three from three areas. */
export const byTopic = <T extends { id: string }>(xs: T[]): T[] => {
  const order = [...new Set(xs.map((x) => topicOf(x.id)))];
  return order.flatMap((t) => xs.filter((x) => topicOf(x.id) === t));
};

// ── The status ──

/** A question is done only when what it fills is saved, or it was answered with nothing to save (owner, "Setup progress and
 *  early saves"). A skipped one is not done: it never blocks, and is asked once more after the first plan. */
export const done = (id: string, s: Snapshot): boolean => (!!s.facts[id] || s.answered.includes(id) || !!s.structured?.includes(id)) && !(id === "differently" && s.mustsOpen?.length);
const coveredOf = (id: string, s: Snapshot): Coverage["covered"] => !done(id, s) ? null
  : s.structured?.includes(id) ? "structured" : s.facts[id] ? "words" : "answered";
/** Asked before the first plan: required first_plan, else (a question saved before `required`) one with no default. */
const firstPlan = (q: Question): boolean => (q.required ? q.required === "first_plan" : q.default === undefined) && !AFTER_PLAN.has(q.id);
/** Were the grocery apps asked about: one connected or named, or the question answered or skipped. */
const groceryAsked = (s: Snapshot): boolean => ["apps", "connectLater"].some((id) => done(id, s) || s.skipped.includes(id));
/** Is connecting still to be offered: apps named, none connected, and the offer (connectLater) never answered or skipped. */
const connectDue = (s: Snapshot): boolean => s.apps.named.length > 0 && !s.apps.connected.length
  && !done("connectLater", s) && !s.skipped.includes("connectLater");
const groceryDone = (s: Snapshot): boolean => groceryAsked(s) && !connectDue(s);
const unplanned = (s: Snapshot, start: string, n: number): string[] => Array.from({ length: n }, (_, i) => addDays(start, i)).filter((d) => !s.planned.includes(d));

/** "Anything special?" as an ask of its own (asked once, closed by any reply). */
const SPECIAL_QUESTION = QUESTIONS.find((q) => q.id === SPECIAL_ID);
export const SPECIAL_KEY = askKey("fallback", SPECIAL_ID);
const specialAsk = (s: Snapshot): OpenAsk | undefined => s.asks.find((a) => a.key === SPECIAL_KEY);
/** "Anything special?" answered (any reply closed it), set answered or skipped, or not a question of this setup. */
const specialDone = (s: Snapshot): boolean => !SPECIAL_QUESTION || !!specialAsk(s)?.closed_at || s.answered.includes(SPECIAL_ID) || s.skipped.includes(SPECIAL_ID);
/** The round a question is in (0 to 3); -1: none (asked after, or as "anything special"). */
const roundOf = (id: string): number => ROUNDS.findIndex((r) => r.ids.includes(id));
/** The kinds of confirm that are asked before the first plan even after the one message of confirms: what is about a must. */
const MUST_KINDS: AskKind[] = ["allergy", "health", "fast"];
/** The confirms to hand out now: the update's open asks, ranked, at most CONFIRM_MAX. (The complete-plate question stays the
 *  meals' gap once the first plan exists, as before.) */
function confirmsNow(s: Snapshot): OpenAsk[] {
  const now = s.now ?? new Date().toISOString();
  // One message of confirms before the first plan (X3): once one was handed out and answered, only a must its reply raises (an
  // allergy, a health need, a fast) is asked before the plan; anything else waits for the plan's feedback (update hands it out).
  const answeredBefore = (a: OpenAsk) => !!a.asked_at && !!a.closed_at && Date.parse(now) - Date.parse(a.asked_at) >= ASKED_FRESH_MS;
  const roundDone = !s.planned.length && s.asks.some(answeredBefore);
  const confirms = mergeWho(rankAsks(s.asks.filter((a) => a.key !== SPECIAL_KEY && toHand(a, now) && (!roundDone || MUST_KINDS.includes(a.kind))))).slice(0, CONFIRM_MAX);
  // "Anything special?" last, once, before the first plan: never handed out yet, or only just now (the same turn reading the
  // status twice). Once a plan is out, the family's feedback on it says what is special.
  const special = specialAsk(s);
  if (SPECIAL_QUESTION && !s.planned.length && !specialDone(s) && (!special || toHand(special, now))) confirms.push(special ?? { key: SPECIAL_KEY, text: SPECIAL_QUESTION.ask, kind: "fallback" });
  return confirms;
}

/** The new people of one turn asked as one question (owner, 30 Nov): "Just to check: who are Nisha and Tira to you, and
 *  are those the right spellings?", one of the message's questions, its keys all marked asked with it. Every who-question is
 *  in it (T2): one in the read's own words ("Who is Leo?", "What is Nana's name?") is added to it as it is. */
export function mergeWho(asks: OpenAsk[]): OpenAsk[] {
  const who = asks.filter((a) => a.kind === "who");
  if (who.length < 2) return asks;
  const names = who.flatMap((a) => whoAsked([a.text]));
  const own = who.filter((a) => !whoAsked([a.text]).length).map((a) => a.text);
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : names[0];
  const named = !names.length ? [] : names.length > 1 ? [`Just to check: who are ${list} to you, and are those the right spellings?`] : [whoAsk(names[0])];
  const text = [...named, ...own].join(" ");
  ruleImpact({ stage: "status", rule: "setupStatus.mergeWho", quote: [...names, ...own].join(", "), before: who.map((a) => a.text), after: text, effect: "merged" });
  const merged: OpenAsk = { ...who[0], text, also: who.slice(1).map((a) => a.key) };
  return asks.flatMap((a) => (a === who[0] ? [merged] : who.includes(a) ? [] : [a]));
}

/** The status from a snapshot: pure, for tests. */
export function setupStatus(s: Snapshot, today: string, questions: Question[] = QUESTIONS): SetupStatus {
  const known = [...s.saved];
  const planned = s.planned.length > 0;
  const seen = new Set<string>();
  const blocking: Missing[] = [], other: Missing[] = [], skipped: Missing[] = [];
  for (const q of questions) {
    if (seen.has(q.id) || !holds(q.when, s)) continue;
    seen.add(q.id);
    const after = AFTER_PLAN.has(q.id);
    if (after && !planned) continue;
    if (q.id === "orderFindings" && !s.apps.historyRead) continue;
    // "Anything special?" is asked with the confirms (confirmsNow), never a gap; what it asks is done with it.
    if (q.id === SPECIAL_ID) continue;
    if (IN_SPECIAL.has(q.id) && specialDone(s)) continue;
    if (done(q.id, s)) continue;
    const heard = s.heard[q.id] || undefined;
    const item: Missing = { id: q.id, what: WHAT[q.id] ?? q.id, critical: "blocks_first_task", ask: askOf(q, s, heard), ...(heard ? { heard: cut(heard, HEARD_MAX) } : {}) };
    if (s.skipped.includes(q.id)) skipped.push({ ...item, critical: planned ? "improves" : "later" });
    else if (!firstPlan(q) || roundOf(q.id) < 0) other.push({ ...item, critical: "improves", ...(q.assume ? { default: q.assume } : {}) });
    else blocking.push(item);
  }
  const coverage: Coverage[] = [...seen].filter((id) => id !== SPECIAL_ID).map((id) => questions.find((q) => q.id === id && holds(q.when, s))!).filter(Boolean)
    .map((q) => ({ id: q.id, what: WHAT[q.id] ?? q.id, required: firstPlan(q) ? "first_plan" : "later", covered: coveredOf(q.id, s) }));
  // One round at a time, in the rounds' order: the first round with a question open is asked now, the others later.
  blocking.sort((a, b) => roundOf(a.id) - roundOf(b.id) || ROUNDS[roundOf(a.id)].ids.indexOf(a.id) - ROUNDS[roundOf(b.id)].ids.indexOf(b.id));
  const round = blocking.length ? roundOf(blocking[0].id) : -1;
  // A round asked as one question (every meal with each box) is one question, however many it covers.
  const inRound = blocking.filter((m) => roundOf(m.id) === round), now = roundAsk(inRound) ? inRound : inRound.slice(0, NOW_MAX);
  const confirms = confirmsNow(s);
  // Before the first plan: the rounds, then the confirms with "anything special?". A plan made already needs none of them first.
  const ready = !blocking.length && (planned || (!confirms.length && specialDone(s)));
  const stage = stageOf(s, ready, today);
  // The round's questions; the complete-plate question (only once a plan exists) after them, as before.
  const gaps: Gap[] = [...now.map((m) => ({ id: m.id, ask: m.ask ?? "", why: `${m.what}: needed for the first plan`, topic: topicOf(m.id) })),
    ...(s.plate ? [s.plate] : [])].slice(0, NOW_MAX);
  if (planned && !groceryAsked(s)) other.sort((a, b) => Number(AFTER_PLAN.has(b.id)) - Number(AFTER_PLAN.has(a.id)));
  const missing = [...blocking.map((m) => (now.includes(m) ? m : { ...m, critical: "later" as const })), ...(planned ? [...skipped, ...other] : [...other, ...skipped])];
  const step = stepOf(s, stage, now, confirms, today);
  return { ready, stage, known, missing, coverage, gaps, first_task: FIRST_TASK, step, next: nextOf(step) };
}

function stageOf(s: Snapshot, ready: boolean, today: string): Stage {
  const start = s.planned[0];
  // Never done before a plan was made: the first plan is the setup's first task.
  if (s.doneAt && start) return "done";
  if (start && daysBetween(start, today) >= SETUP_SETTLED_DAYS) return "done";
  if (!ready) return "asking";
  // Never done while a confirm handed out has no reply or one is still to ask (A6).
  const open = s.asks.some(waiting) || confirmsNow(s).length > 0;
  if (start && s.feedback && !unplanned(s, start, SETUP_PLAN_DAYS).length && groceryDone(s) && !open) return "done";
  if (!s.planned.includes(firstPlanDay(today, s.now))) return "first_task";
  return "feedback";
}

/** The family's meals a round may ask in one question, in their order. */
const MEAL_IDS: [string, string][] = [["familyBreakfast", "breakfast"], ["familyLunch", "lunch"], ["familyDinner", "dinner"]];
/** The round's one question when it merges into one (every meal not heard yet, with each box); else none (each asked as worded). */
function roundAsk(now: Missing[]): string | undefined {
  const ids = now.map((m) => m.id), meals = MEAL_IDS.filter(([id]) => ids.includes(id));
  if (meals.length < 2 || now.some((m) => m.heard && m.id !== "childMeals")) return undefined;
  return mealsAsk(meals.map(([, name]) => name), ids.includes("childMeals"));
}

function stepOf(s: Snapshot, stage: Stage, now: Missing[], confirms: OpenAsk[], today: string): Step {
  if (stage === "asking") {
    if (now.length) { const ask = roundAsk(now); return { do: "ask", ids: now.map((m) => m.id), ...(ask ? { ask } : {}) }; }
    // The confirms handed out wait for the family's reply: nothing more to ask meanwhile.
    return confirms.length ? { do: "confirm", asks: confirms } : { do: "wait" };
  }
  if (stage === "first_task") return { do: "first_plan", from: firstPlanFrom(today, s.now), days: FIRST_PLAN_DAYS };
  if (stage === "done") return { do: "done" };
  // During the setup's first week the update hands out no confirm: the status does.
  if (confirms.length) return { do: "confirm", asks: confirms };
  if (!s.feedback || s.pending) return { do: "ask_feedback", ...(s.pending ? { pending: s.pending } : {}) };
  const gap = unplanned(s, s.planned[0], SETUP_PLAN_DAYS);
  if (gap.length) return { do: "plan_rest", from: gap[0], days: daysBetween(gap[0], addDays(s.planned[0], SETUP_PLAN_DAYS - 1)) + 1 };
  if (!groceryAsked(s)) return { do: "grocery_apps" };
  if (connectDue(s)) return { do: "connect_apps", apps: s.apps.named.map(appName) };
  return { do: "wait" };
}

/** The checklist's `next`: a step in the planner's own words (its UI and tests read it; the Butler reads the focus). */
function nextOf(step: Step): string {
  switch (step.do) {
    case "ask": return `Ask ${step.ids.length > 1 ? "these" : "this"} now (the gaps): ${step.ids.join(", ")}${step.ids.length > 1 ? ", the ones of one topic as one question" : ""}. After each reply, send their words to update with the setup chat; answered with nothing to save: set_answered { ids }; they skip it: set_answered { ids, skipped: true }`;
    case "confirm": return `Ask ${step.asks.length > 1 ? "these" : "this"} in one message: ${step.asks.map((a) => a.text).join(" / ")}`;
    case "first_plan": return `Do the first task now, in this turn: plan (${step.days} days from tomorrow, ${step.from}); send its message as it is`;
    case "ask_feedback": return step.pending && !step.pending.shown ? "The plan may not have reached them: plan {} answers it again with a short ask; send its message as it is"
      : "Ask one question about the plan; send what they say to feedback, and send its message as it is";
    case "plan_rest": return `Plan the rest of the week: make_plan { from: "${step.from}", days: ${step.days} }`;
    case "grocery_apps": return "Ask which grocery apps they use; naming them only saves them, then offer once to connect them";
    case "connect_apps": return `Offer once to connect ${andList(step.apps)}; on a yes connect it at once, then read its past orders (import_order_history)`;
    case "wait": return WAITING;
    case "done": return HOW_IT_WORKS_NEXT;
  }
}

// ── Reading the household ──

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const fact = (h: unknown, key: string): unknown => (isObject(h) ? h[`household.${key}`] ?? h[key] : undefined);

/** The household facts Flock holds, as the status reads them. */
export function statusHousehold(h: unknown): StatusHousehold {
  const people = arr(fact(h, "people")).filter(isObject).filter((p) => str(p.name)).map((p) => {
    const age = typeof p.age === "number" ? p.age : null;
    const group = str(p.group).toLowerCase() || (age !== null && age < 18 ? "child" : "adult");
    return { name: str(p.name), group, self: same(str(p.relation ?? p.relationship), "self") };
  });
  const cooks = arr(fact(h, "help")).filter(isObject).filter((x) => same(str(x.role), "cook"));
  const weekly = arr(fact(h, "weekly")).filter(isObject).filter((w) => str(w.person))
    .map((w) => ({ person: str(w.person), where: str(w.where) || "home", weekdays: daysOf(w.weekdays) as string[] }));
  const cookSaid = cooks.map((c) => [str(c.name), arr(c.days).map(str).join(", ") || str(c.days), arr(c.times).map(str).join(", ") || str(c.times), arr(c.meals).map(str).join(", ")]
    .filter(Boolean).join(", ")).filter(Boolean).join("; ");
  return { people, hasCook: cooks.length > 0, cookSaid, cookName: cooks.map((c) => str(c.name)).find(Boolean) ?? null,
    weekly, cookNames: cooks.map((c) => str(c.name)).filter(Boolean) };
}

function savedSetting(db: Db, key: string): string | null {
  try { const v = db.select({ value: _settings.value }).from(_settings).where(eq(_settings.key, key)).get()?.value; return v ? String(JSON.parse(v)) : null; }
  catch { return null; }
}

const stateOf = (db: Db): (Partial<Omit<SetupState, "asks">> & { asked?: string[]; asks?: unknown }) => {
  try { const v = JSON.parse(getHouse(db).setup_state ?? "null"); return isObject(v) ? v : {}; } catch { return {}; }
};

/** Was something said about the plan since the first one was made: feedback kept (plan_feedback), a rule, a person, a dish or
 *  a meal changed by the family or their agent (never the app's own re-plan). */
function feedbackSince(db: Db, firstAt: string | null): boolean {
  if (!firstAt) return false;
  const byFamily = (t: typeof rules_t | typeof people_t | typeof library_t | typeof slot_days) => and(gt(t.updated_at, firstAt), ne(t.updated_by, "app"));
  return !!(db.select({ id: plan_feedback.id }).from(plan_feedback).limit(1).get()
    || db.select({ id: rules_t.id }).from(rules_t).where(byFamily(rules_t)).limit(1).get()
    || db.select({ id: people_t.id }).from(people_t).where(byFamily(people_t)).limit(1).get()
    || db.select({ id: library_t.id }).from(library_t).where(byFamily(library_t)).limit(1).get()
    || db.select({ id: slot_days.id }).from(slot_days).where(and(byFamily(slot_days), eq(slot_days.edited, 1))).limit(1).get());
}

const appName = (id: string): string => APP_NAMES[id as GroceryApp] ?? id;

/** The question about a complete plate, from the meals described and planned, once the first plan exists; one answered or
 *  skipped is never asked again. */
function openPlate(db: Db, slots: Slot[], closed: string[]): Gap | null {
  const days = listSlotDays(db);
  if (!days.length) return null;
  return plateGap([...describedPlates(slots), ...plannedPlates(days, slots, listLibrary(db))], getScoreProfile(db).plates, closed);
}

/** What the status keeps for itself between turns (house.update_state.setup_flow): when setup was first done. */
export type SetupFlow = { done_at?: string };
const flowOf = (h: { update_state: string | null }): SetupFlow => { const f = (updateState(h) as UpdateState & { setup_flow?: unknown }).setup_flow; return isObject(f) ? f as SetupFlow : {}; };
function saveFlow(db: Db, patch: (f: SetupFlow) => SetupFlow): void {
  patchUpdateState(db, getHouse(db).id, (now) => ({ ...now, setup_flow: patch(flowOf({ update_state: JSON.stringify(now) })) }) as UpdateState, "app");
}
/** Is a cook's answer said: a visit with its meals or its time (the household's "a cook, every day" alone is not, nor a family
 *  member who cooks on her days off). */
const cookSaidInChat = (db: Db, arrival: string | null): boolean =>
  cookVisits(arrival).length > 0 || listCooks(db).some((c) => c.visits.some((v) => !!v.at || v.meals?.length > 0));

export function readSnapshot(db: Db, household: unknown, at?: Date): Snapshot {
  const h = getHouse(db), view = houseView(h), state = stateOf(db), flow = flowOf(h);
  const nowIso = (at ?? new Date()).toISOString();
  // A placeholder the family has not named ("siblings") is no one at home: never asked about.
  const hh = statusHousehold(withoutPlaceholders(household));
  // A cook the planner saved (said in the chat: "we have a cook, Sunanda") is the household's cook, as one the facts list is.
  const savedCooks = listCooks(db);
  if (!hh.hasCook && (savedCooks.length || h.cook_name)) Object.assign(hh, { hasCook: true, cookName: h.cook_name ?? savedCooks.map((c) => c.name).find(Boolean) ?? null,
    cookNames: savedCooks.map((c) => c.name).filter((n): n is string => !!n) });
  const slots = listSlots(db), rules = listRules(db);
  const people = db.select().from(people_t).where(eq(people_t.active, 1)).all();
  const meals = state.meals ?? {};
  const mealOf = (name: string) => Object.entries(meals).find(([k]) => same(k, name))?.[1] ?? "";
  const kids = hh.people.filter((p) => p.group === "child").map((p) => p.name);
  const childOwn = slots.filter((s) => s.kind !== "main" && s.usual_people.length && s.usual_people.every((p) => kids.some((k) => same(k, p)))).map((s) => s.name);
  const cook = h.cook_name || h.cook_days ? cookLine({ name: h.cook_name, days: view.cook_days, visits: cookVisits(h.cook_arrival), limits_words: null }) : "";
  const cookAnswered = cookSaidInChat(db, h.cook_arrival);
  const skips = slots.flatMap((s) => s.skip_days.map((d) => `${s.name} ${d.skip === "eaten_out" ? "eaten out" : d.skip === "leftovers" ? "from leftovers" : "ordered in"} ${daysSaid([d.day])}`));
  const subs = db.select({ name: items_t.name, by: items_t.subscription }).from(items_t).where(isNotNull(items_t.subscription)).all();
  const roles = getRoles(db);
  const named = [savedSetting(db, "grocery_app"), savedSetting(db, "fallback_app")].filter((x): x is string => !!x && x !== "none");
  // What is saved for each question, from the rows it fills (apply_setup's read or a typed tool's write).
  const dishesOf = (slot: string) => listLibrary(db).filter((d) => same(d.slot, slot) && d.origin !== "planner_suggested" && !d.suggested).map((d) => d.name);
  const mealSaved = (slot: string) => mealOf(slot) || dishesOf(slot).slice(0, 6).join(", ");
  const facts: Record<string, string> = {
    whoCooks: savedCooks.length ? `${andList(savedCooks.map((c) => c.name ?? "a cook"))} cooks` : "",
    lunchWhere: [...new Set((state.weekday_lunch ?? []).map((w) => w.quote).filter(Boolean))].join("; "),
    cook: cookAnswered ? cook || "the cook's visits" : "", cookTime: h.cook_time_limit ?? "", roles: rolesSaid({ decides: roles.decides, shops: [] }),
    otherDays: [...(state.family_cooks ?? []).map((f) => f.quote), ...skips].filter(Boolean).join("; "),
    childSame: childOwn.join(", "),
    familyBreakfast: mealSaved("Breakfast"), familyLunch: mealSaved("Lunch"), familyDinner: mealSaved("Dinner"),
    childMeals: childOwn.map((n) => (mealSaved(n) ? `${n}: ${mealSaved(n)}` : "")).filter(Boolean).join("; "),
    differently: [...rules.map((r) => { const s = ruleSaid(r); return s.toLowerCase().startsWith(`${(r.who ?? "").toLowerCase()}:`) && r.who ? s : `${r.who ?? "Everyone"}: ${s}`; }),
      ...people.filter((p) => p.diet || p.allergies || p.dislikes).map((p) => `${p.name}: ${[p.diet, p.allergies && `allergy ${p.allergies}`, p.dislikes && `not ${p.dislikes}`].filter(Boolean).join(", ")}`)].join("; "),
    subscriptions: subs.map((x) => `${x.name} (${x.by})`).join(", "),
    apps: [...new Set([...named, ...view.connected_apps])].map(appName).join(", "),
    mainApp: named.length ? appName(named[0]) : "",
    connectLater: view.connected_apps.map(appName).join(", "),
  };
  // A question answered with nothing to save keeps the family's words for it (update: the read found it answered).
  for (const [id, words] of Object.entries(updateState(h).answered_words ?? {})) if (!facts[id] && words) facts[id] = words;
  // What Flock's household facts already say, for a question not saved yet: asked in its recall form.
  const heard: Record<string, string> = { cook: hh.cookSaid };
  const saved = [
    ...slots.filter((x) => mealSaved(x.name)).map((x) => `${x.name}: ${mealSaved(x.name)}`),
    ...(cook ? [cook] : []),
    ...(hasRoles(roles) ? [rolesSaid(roles)] : []),
    ...(facts.differently ? facts.differently.split("; ") : []),
    ...(view.connected_apps.length ? [`Grocery apps connected: ${andList(view.connected_apps.map(appName))}`] : named.length ? [`Grocery app: ${appName(named[0])} (not connected yet)`] : []),
  ].map((l) => cut(l, 200));
  const dated = db.select({ date: slot_days.date, created_at: slot_days.created_at }).from(slot_days).where(isNotNull(slot_days.date)).all();
  const today = todayStr(at ?? new Date()), pending = pendingRange(db, today);
  const planned = [...new Set(dated.map((r) => r.date!))].sort();
  const firstAt = dated.map((r) => r.created_at).filter((x): x is string => !!x).sort()[0] ?? null;
  const profiled = listProfiles(db).some((p) => p.diet || p.may?.length || p.never?.length || p.allergies?.length || p.health?.length || p.likes?.length || p.dislikes?.length);
  const structured = [
    ...["Breakfast", "Lunch", "Dinner"].filter((n) => slots.some((x) => same(x.name, n) && x.templates?.length)).map((n) => `family${n}`),
    ...(cookAnswered ? ["cook"] : []),
    ...((state.weekday_lunch ?? []).length ? ["lunchWhere"] : []),
    ...((state.family_cooks ?? []).length || skips.length ? ["otherDays"] : []),
    ...(childOwn.length ? ["childSame", "childMeals"] : []),
    ...(roles.decides.length ? ["roles"] : []),
    ...(profiled || rules.some((r) => !r.source) ? ["differently"] : []),
  ];
  const answered = list<string>(h.setup_answered), skipped = list<string>(h.setup_skipped);
  return { household: hh, facts, structured, mustsOpen: updateState(h).musts_open ?? [], undecided: undecidedPeople(db), roles, answered, skipped, heard, saved, apps: { named, connected: view.connected_apps, historyRead: Object.keys(view.history_synced).length > 0 },
    childOwn, planned, feedback: rangesConfirmed(db, today) ?? feedbackSince(db, firstAt),
    pending: pending ? { from: pending.from, to: pending.to, shown: !!pending.shown_at } : null, asks: asksOf(db), plate: openPlate(db, slots, [...answered, ...skipped, ...platesAsked(db, new Date(Date.parse(nowIso) - ASKED_FRESH_MS).toISOString())]),
    doneAt: flow.done_at ?? null, now: nowIso };
}

// ── The route ──

/** A plate question among the gaps handed out: kept asked (each plate asked once, by the setup or a plan). */
export function handOutPlate(db: Db, gaps: Gap[]): void {
  for (const g of gaps.filter((x) => isPlateGapId(x.id))) recordPlateAsked(db, [g.id], g.ask);
}

/** Records what a focus hands out (only a focus does: the checklist and the update's own status never do). */
function handOut(db: Db, s: SetupStatus): void {
  const step = s.step;
  handOutPlate(db, s.gaps);
  if (step?.do === "confirm") {
    // "Anything special?" is kept as an ask of its own the first time it is handed out, so any reply closes it.
    const special = step.asks.find((a) => a.key === SPECIAL_KEY);
    if (special && !asksOf(db).some((a) => a.key === SPECIAL_KEY)) recordAsks(db, [special]);
    markAsked(db, step.asks.flatMap((a) => [a.key, ...(a.also ?? [])]));
  }
  if (s.stage === "done") saveFlow(db, (f) => (f.done_at ? f : { ...f, done_at: new Date().toISOString() }));
}

export function mountSetupStatusRoute(hono: Hono<any>, db: Db, emit: Emit, opts: { household?: () => Promise<unknown>; now?: () => Date } = {}) {
  const write = writeRoutes(hono);
  const clock = () => (opts.now ?? (() => new Date()))();
  const today = () => todayStr(clock());
  const checklist = async () => setupStatus(readSnapshot(db, opts.household ? await opts.household().catch(() => null) : null, clock()), today());
  // The focus hands out this turn's step: the confirms it gives are asked (each once), and setup once done stays done.
  const focus = async () => {
    const s = await checklist();
    handOut(db, s);
    return setupFocus(s);
  };
  // status { person? }: what Flock's Butler reads every setup turn, { done, focus, act_now? } (setupFocus.ts). The household's
  // status is the same for everyone in it.
  write("/api/setup/status", async (b) => {
    if (b.person !== undefined && b.person !== null && typeof b.person !== "string") refuse("person must be a name");
    return { body: await focus() };
  });
  // The setup's checklist itself (coverage, gaps, missing, stage), for the planner's own page and tests; never Flock's.
  hono.get("/api/setup/checklist", async (c) => c.json(await checklist()));

  // set_answered { ids, skipped?, remove? }: setup questions answered with nothing to save ("we all eat the same", "no
  // allergies"), so they are done; skipped: true, ones the family wants to leave for now: they never block, and are asked once
  // more after the first plan (skipped again then: done; the complete plate's: done at once). remove: true takes them back.
  const IDS = [...new Set(QUESTIONS.map((q) => q.id))];
  const known = (x: unknown) => typeof x === "string" && (IDS.includes(x) || isPlateGapId(x));
  write("/api/setup/answered", async (b, by) => {
    const ids = Array.isArray(b.ids) && b.ids.length && b.ids.every(known) ? b.ids as string[]
      : refuse(`ids must be a list of the setup's question ids: ${IDS.join(", ")}, or a plate question's id ("plate:dinner|Pasta")`);
    if (b.skipped !== undefined && typeof b.skipped !== "boolean") refuse("skipped must be true or false");
    const h = getHouse(db);
    let answered = list<string>(h.setup_answered), skipped = list<string>(h.setup_skipped);
    if (b.remove === true) { answered = answered.filter((x) => !ids.includes(x)); skipped = skipped.filter((x) => !ids.includes(x)); }
    else if (b.skipped === true) {
      // The second skip, once the first plan was made (the question was offered once more): done.
      const planned = !!db.select({ id: slot_days.id }).from(slot_days).where(isNotNull(slot_days.date)).limit(1).get();
      for (const id of ids) {
        if (planned && skipped.includes(id)) { skipped = skipped.filter((x) => x !== id); answered = [...new Set([...answered, id])]; }
        else skipped = [...new Set([...skipped, id])];
      }
    } else { answered = [...new Set([...answered, ...ids])]; skipped = skipped.filter((x) => !ids.includes(x)); }
    commit(db, emit, (tx, ch) => {
      tx.update(house_t).set({ setup_answered: JSON.stringify(answered), setup_skipped: JSON.stringify(skipped), updated_at: new Date().toISOString(), updated_by: by })
        .where(eq(house_t.id, h.id)).run();
      ch.push(["house", h.id, "update", by]);
    });
    return { body: { ok: true, answered, skipped, status: await focus() } };
  });
}

/** Does a person's food differ from the house's: their own diet, a health need or an allergy. */
const differs = (p: DietProfile, house: DietProfile | null): boolean =>
  (!!p.diet && p.diet !== house?.diet) || !!p.health?.length || !!p.allergies?.length;
/** The people whose needs differ from the house's and for whom the family has not said how it is handled: no own meal or
 *  add-on of theirs, no swap for them, not cooked for apart. Each is one question: a different dish for them, or the common
 *  food adjusted. Everyone else eats the one common menu. */
export function undecidedPeople(db: Db): string[] {
  const profiles = listProfiles(db), house = profiles.find((p) => same(p.who, HOUSE)) ?? null;
  const ownMeal = (who: string) => listSlots(db).some((s) => s.kind !== "main" && s.usual_people.some((x) => same(x, who)));
  const swapFor = (who: string) => listRules(db).some((r) => r.what === "swap" && !!r.who && same(r.who, who));
  return profiles.filter((p) => !same(p.who, HOUSE) && differs(p, house) && !p.separate_plate && !ownMeal(p.who) && !swapFor(p.who)).map((p) => p.who);
}
