// The setup status the Butler reads every setup turn ({ done, focus, act_now? }, worded by setupFocus.ts). The questions and their
// rounds are the manifest's (setupQuestions.ts). A question is closed when the read said it is answered, or it was answered or
// skipped (the read says which); "anything special?" and the planner's own questions are closed by any reply after they were handed
// out. No model call; nothing here reads meaning.
import { addDays, householdClock, todayStr } from "../dates";
import { andList } from "../messages";
import { AFTER_PLAN, IN_SPECIAL, MEAL_QUESTIONS, QUESTIONS, ROUNDS, SPECIAL_ID, type Question } from "../setupQuestions";
import { ASSISTANT, type SetupState, type Stored } from "./householdStore";
import type { OpenSetupQuestion } from "./read";
import { appOf, KNOWN_APPS } from "../db/constants";
import { adultsToConnect, appName, askedApp, connectNamedAsk, ownAsk, OWNER_ID, planningAdults, talkerOf, type Connection } from "./grocery";
import { mealMinutes, slotDays } from "./slots";
import type { RoutineMeal } from "./types";

/** The setup's first plan is 3 days (owner, 10 Dec), from where firstPlanStart says; the rest of its week follows once the
 *  family OKs it (restOfWeek, planned by planner_tell). */
export const FIRST_PLAN_DAYS = 3;
/** The setup's first week: the first plan, then the rest of these days. */
export const SETUP_WEEK_DAYS = 7;

/** The setup week's days still to plan after the first plan (from `firstDay`), from today on: null when none are left. A day
 *  is planned when it has a saved slot-day (cooked, or ordered in, eaten out, leftovers or skipped: all saved as rows), or when
 *  none of the family's meals (`meals`, the routine's slots) is on it: nothing is there to plan. */
export function restOfWeek(firstDay: string, today: string, planned: Set<string>, meals: readonly RoutineMeal[] = []): { from: string; days: number } | null {
  const open = Array.from({ length: SETUP_WEEK_DAYS }, (_, n) => addDays(firstDay, n))
    .filter((d) => d >= today && !planned.has(d) && slotDays(meals, d, 1).length > 0);
  if (!open.length) return null;
  return { from: open[0], days: SETUP_WEEK_DAYS - Math.round((Date.parse(open[0]) - Date.parse(firstDay)) / 86_400_000) };
}
/** The setup's first plan is out and the family owes its answer: no OK (settledAt), no feedback, setup not done, and its week
 *  not over yet. The rolling top-up plans the days after it anyway (owner, 15 Dec); the Sunday run stays silent (owner, 14 Dec). */
export function firstPlanUnanswered(setup: Pick<SetupState, "firstPlan" | "settledAt" | "feedbackAt" | "doneAt">, today: string): boolean {
  const { firstPlan, settledAt, feedbackAt, doneAt } = setup;
  return !!firstPlan && !(doneAt || settledAt || feedbackAt) && today < addDays(firstPlan.from, SETUP_WEEK_DAYS);
}
/** The first plan is still open to changes until it is OK'd (owner, 10 Dec): out, no OK yet, setup not done, its week not over.
 *  Feedback (a change) keeps it open. */
export function firstPlanOpen(setup: Pick<SetupState, "firstPlan" | "settledAt" | "doneAt">, today: string): boolean {
  const { firstPlan, settledAt, doneAt } = setup;
  return !!firstPlan && !settledAt && !doneAt && today < addDays(firstPlan.from, SETUP_WEEK_DAYS);
}
/** What a plan asked for before the setup questions are done ends with (owner, 7 Dec): the plan answers what they asked, the
 *  questions go on only on their yes. */
export const SETUP_OFFER = "I have a few more questions so I can plan your full week properly. Shall I continue with them?";
/** A plan asked for during the questions, with no days given: this many days from the first plan day, a quick answer only. */
export const QUICK_PLAN_DAYS = 1;

/** Before this hour the day has barely begun: a plan asked for with no day (a quick plan) starts today. */
export const EARLY_DAY_HOUR = 6;
/** The first plan made before this local hour starts today; from this hour on it starts tomorrow (owner, 8 Dec). */
export const FIRST_PLAN_CUTOFF_HOUR = 16;
/** Today's meals in the first plan are the ones at least this many hours away (owner, 10 Dec: "It is only 1:34 am. I can be
 *  planning breakfast & lunch"): what is nearer is already decided. Dinner at 20:00 keeps the 16:00 cutoff. */
export const FIRST_PLAN_LEAD_HOURS = 4;
/** At most this many of the planner's own questions in one confirm message (with "anything special?"). */
export const CONFIRM_MAX = 2;

/** The review handed out after a restart: closed by the family's next reply, kept out of `answered`. */
export const REVIEW_ID = "review";

/** The family asked to do the setup over (owner, 8 Dec): what they told us stays (answered, questions, chat, read) and the
 *  household with it; the first plan, its feedback, the offer and the pause go, and so do skipped questions (they asked for the
 *  whole setup again). A skipped meal stays unplanned: only their words bring it back. */
export const restartSetup = (setup: SetupState, now: string): SetupState => ({ ...setup, review: now, firstPlan: null, feedbackAt: null, settledAt: null,
  offer: null, paused: false, doneAt: null, skipped: setup.skipped.filter((id) => id in MEAL_QUESTIONS),
  // The grocery question goes again first if it was never answered; who connected and who said for themselves stay.
  ...(setup.grocery ? { grocery: { ...setup.grocery, askedAt: null, nudgedAt: null } } : {}) });

export type Gap = { id: string; ask: string; topic: string };
export type OpenAsk = { text: string };
export type PendingPlan = { shown: boolean };
export type Step =
  | { do: "ask"; ids: string[]; ask?: string }
  | { do: "confirm"; asks: OpenAsk[] }
  | { do: "review"; known: string[] }
  | { do: "first_plan"; from: string; days: number }
  | { do: "ask_feedback"; pending?: PendingPlan }
  | { do: "plan_rest"; from: string; days: number }
  | { do: "grocery_apps" }
  | { do: "connect_apps"; apps: string[]; names?: Record<string, string> }
  /** A planning adult with no account of their own, asked once in code's words: the spouse the planner reaches, by the
   *  planner's own routine message in its chat (grocery.ts spouseAskDue); anyone else by the Butler, in the tell whose focus
   *  asks it. `app`: the app it is about. */
  | { do: "connect_own"; person: string; name: string; ask: string; app: string;
      /** The ask went out (the planner's routine message, or a tell whose focus asked it): never asked again. */
      asked?: true;
      /** They replied: a yes connects now, in this turn; their next line settles it. */
      replied?: true }
  | { do: "done" }
  | { do: "offered" }
  | { do: "paused" }
  | { do: "wait" };
export type Stage = "asking" | "first_task" | "feedback" | "done";
export type ShareWith = { name: string; relation: string };
/** `usable`: the setup has moved past the first plan's feedback (accepted, or feedback given and moved on). `shareWith`: from then on, the adults the owner would plan with (spouse first). */
export type SetupStatus = { stage: Stage; known: string[]; gaps: Gap[]; step: Step; next?: string; handOut: string[]; usable: boolean; shareWith?: ShareWith[];
  /** The planner sends its own grocery question (grocery.ts GROCERY_ASK) with this answer: it was never sent yet. */
  groceryAsk?: true;
  /** The connect offer once more, with the first plan (grocery.ts REOFFER_ASK): it goes with this answer, kept as sent so it goes once. */
  reoffer?: true };

/** The household facts Flock holds, as far as the questions' conditions read them. */
export type HouseholdFacts = { people: { name: string; child: boolean; age?: number }[]; cookName: string | null; hasCook: boolean };
/** `apps.connections`: who connected which app (grocery.ts connectionsOf); when not given, every connected app is the owner's. */
/** `spouseReached`: the planner's own messages reach the spouse (grocery.ts spouseReached): their ask is the planner's routine
 *  message, never a focus. `read`: a status read, which never asks anything it does not keep as asked. */
/** `planned`: the dates with a saved slot-day (the setup week's rest is open until each of its days has one); not given, the
 *  rest of the week is not looked at (a status built without the plan rows). */
export type StatusInput = { person?: string; stored: Stored; facts: HouseholdFacts; planned?: string[]; apps: { named: string[]; connected: string[]; connections?: Connection[]; names?: Record<string, string> }; now: Date; spouseReached?: boolean; read?: boolean;
  /** The prep kinds their dishes need whose habit is not known, with the word to ask it by ("dosa batter", "sprouts"): prepBook.ts prepOpenOf. */
  prepOpen?: { kind: string; word: string }[] };

export const HOW_IT_WORKS_NEXT = "Setup is done: tell them once, in one short message, how it goes from here: the meals stay planned a week ahead, and on Sunday a short note says next week is planned, with its page; at 3 pm tonight's dinner; at 7 pm tomorrow's meals and tomorrow's cart, which they can change or say order; nothing is ordered or paid without their yes; and a reel they send can be saved as a recipe";

/** The offer to connect apps: their ids, and the names the family wrote for the ones the planner does not know. */
const connectApps = (apps: string[], names: Record<string, string> = {}): Extract<Step, { do: "connect_apps" }> => {
  const said = Object.fromEntries(apps.filter((a) => names[a]).map((a) => [a, names[a]!]));
  return { do: "connect_apps", apps, ...(Object.keys(said).length ? { names: said } : {}) };
};
/** Connecting a named grocery app stays open after the setup: on a yes to the offer, or whenever they ask ("connect Zepto"). */
export const connectStillOpen = (ids: string[], names: Record<string, string> = {}): string => {
  const apps = ids.map((a) => names[a] ?? a);
  return `${andList(apps)} ${apps.length > 1 ? "are" : "is"} not connected yet: if they just said yes to connecting, or whenever they ask ("connect ${apps[0]}"), connect it here in this chat. Never offer it again yourself.`;
};
/** How it goes from here is told once, on the turn setup becomes done (`told`: a turn after it). */
export const SETUP_DONE_TOLD = "Setup is done and they were already told how it goes from here: do not say it again.";
const doneNext = (i: StatusInput, told = false): string => {
  const first = told ? SETUP_DONE_TOLD : HOW_IT_WORKS_NEXT;
  return i.apps.named.length && !i.apps.connected.length ? `${first}\n\n${connectStillOpen(i.apps.named, i.apps.names)}` : first;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The household facts as given by Flock ({ "household.people": [...], "household.help": [...] }). */
export function householdFacts(h: unknown): HouseholdFacts {
  const fact = (k: string) => (isObject(h) ? h[`household.${k}`] ?? h[k] : undefined);
  const people = arr(fact("people")).filter(isObject).filter((p) => str(p.name)).map((p) => ({
    name: str(p.name), child: str(p.group).toLowerCase() === "child" || (typeof p.age === "number" && p.age < 18),
    ...(typeof p.age === "number" && p.age >= 0 ? { age: p.age } : {}) }));
  const cooks = arr(fact("help")).filter(isObject).filter((x) => str(x.role).toLowerCase() === "cook");
  return { people, hasCook: cooks.length > 0, cookName: cooks.map((c) => str(c.name)).find(Boolean) ?? null };
}

/** A quick plan's first day when none is given: tomorrow, or today before EARLY_DAY_HOUR. */
export const firstPlanDay = (at: Date): string => {
  const now = householdClock(at);
  return now.getHours() < EARLY_DAY_HOUR ? todayStr(now) : addDays(todayStr(now), 1);
};

/** Where the setup's first plan starts: before FIRST_PLAN_CUTOFF_HOUR local time, today, from the first meal at least
 *  FIRST_PLAN_LEAD_HOURS away (`fromMinute`, minutes from midnight: a meal of the first day eaten earlier is not planned; owner,
 *  10 Dec); from then on, tomorrow, the whole day (`fromMinute` null). The day and the hour are the household's
 *  (householdClock), not the server's. */
export const firstPlanStart = (at: Date, meals: readonly RoutineMeal[] = []): { day: string; fromMinute: number | null } => {
  const now = householdClock(at);
  const today = todayStr(now), fromMinute = now.getHours() * 60 + now.getMinutes() + FIRST_PLAN_LEAD_HOURS * 60;
  // No meal left today that far ahead (dinner at 19:30, asked at 15:45): tomorrow, so the plan still has its three days.
  const left = slotDays(meals, today, 1).some((t) => mealMinutes(meals, t.meal) >= fromMinute);
  return now.getHours() < FIRST_PLAN_CUTOFF_HOUR && (left || !meals.length)
    ? { day: today, fromMinute }
    : { day: addDays(today, 1), fromMinute: null };
};

/** A child in the tree, from its structure only: a node whose id or name is a child word ("toddler", "my son"), or whose `about`
 *  gives an age under 18 ("2 years old", "8-month-old", "age 6"). */
export const CHILD_AGE = /\b(?:aged?\s*(\d{1,2})\b|(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*old\b|\d{1,2}[\s-]*(?:months?|mos?)[\s-]*old\b)/i;
const childWord = (v: string) => CHILD_WORDS.includes(v.trim().toLowerCase().replace(DESC_PREFIX, ""));
const childNode = (n: { id: string; name: string; about: string[] }): boolean =>
  childWord(n.id) || childWord(n.name) || n.about.some((a) => { const m = CHILD_AGE.exec(a); const age = m?.[1] ?? m?.[2]; return !!m && (age === undefined || Number(age) < 18); });

/** The household's people as the questions' conditions count them: Flock's household facts, and the planner's own tree (a
 *  family who started on WhatsApp has no facts, the tree already has them). From the tree: person nodes usually home, not a cook
 *  (as shareWith leaves them out). One person in both lists counts once, by name (or its first word). */
export function householdPeople(i: Pick<StatusInput, "facts" | "stored">): { name: string; child: boolean }[] {
  const low = (v: string) => v.trim().toLowerCase();
  const first = (v: string) => low(v).split(/\s+/)[0] ?? "";
  const { tree, routine } = i.stored.household;
  const cooks = routine.cooks.map((c) => low(c.cook));
  const fromTree = tree.filter((n) => n.kind === "person" && n.presence?.usuallyHome !== false && !cooks.includes(low(n.name)) && !cooks.includes(low(n.id)))
    .map((n) => ({ name: n.name, child: childNode(n) }));
  const out = [...i.facts.people];
  for (const p of fromTree) {
    const twin = out.findIndex((q) => low(q.name) === low(p.name) || first(q.name) === first(p.name));
    if (twin < 0) out.push(p);
    else if (p.child && !out[twin]!.child) out[twin] = { ...out[twin]!, child: true };
  }
  return out;
}

function holds(when: string | undefined, i: StatusInput, closed: (id: string) => boolean): boolean {
  if (!when) return true;
  const people = householdPeople(i);
  // A paid cook the family named in the chat is the household's cook, as one the facts list is.
  const hasCook = i.facts.hasCook || i.stored.household.routine.cooks.some((c) => c.paid);
  const fact = (t: string): boolean => {
    switch (t) {
      case "household.help has cook": return hasCook;
      // Who does the cooking is said and there is no cook: who cooks and who takes care of it are not asked again.
      case "whoCooks": return !hasCook && closed("whoCooks");
      case "household.people": return people.length > 0;
      case "household.several": return people.length > 1;
      case "household.children": return people.some((p) => p.child);
      case "groceryApps": return i.apps.named.length > 0 || i.apps.connected.length > 0;
      case "connected": return i.apps.connected.length > 0;
      case "feedback": return !!i.stored.setup.feedbackAt;
      // The children's own meals and the "own dish" question are asked unless the read closed them.
      case "childDiffers": return people.some((p) => p.child) && !closed("childSame");
      case "undecided": return false;
      default: return false;
    }
  };
  return when.split(/\s+and\s+/).every((t) => (t.trim().startsWith("!") ? !fact(t.trim().slice(1).trim()) : fact(t.trim())));
}

function fill(text: string, i: StatusInput): string | null {
  const kids = householdPeople(i).filter((p) => p.child && !childWord(p.name)).map((p) => p.name);
  const named = i.facts.cookName ?? i.stored.household.routine.cooks.find((c) => c.paid && c.cook)?.cook ?? null;
  const values: Record<string, string | null> = { you: "you", cookName: named ?? "your cook", children: kids.length ? andList(kids) : null };
  let ok = true;
  const out = text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => { const v = values[k] ?? null; if (!v) ok = false; return v ?? ""; });
  return ok ? out.replace(/\s+/g, " ").trim() : null;
}
const askOf = (q: Question, i: StatusInput): string =>
  fill(q.ask, i) ?? (q.fallback ? fill(q.fallback, i) : null) ?? fill(q.reask ?? "", i) ?? q.ask.replace(/\{\{\w+\}\}/g, "").trim();

const MEAL_IDS: [string, string][] = [["familyBreakfast", "breakfast"], ["familyLunch", "lunch"], ["familyDinner", "dinner"]];
/** The meals round as one question (owner, exp.5): what they generally eat, the last few days as examples. */
export function mealsAsk(meals: string[], boxes: boolean): string {
  return `What do you generally eat for ${andList(meals)}${boxes ? ", and what goes in each box" : ""}? Recall what you had in the last few days too.`;
}
const roundAsk = (ids: string[]): string | undefined => {
  const meals = MEAL_IDS.filter(([id]) => ids.includes(id));
  return meals.length >= 2 ? mealsAsk(meals.map(([, n]) => n), ids.includes("childMeals")) : undefined;
};

/** What is known, in a few short lines (for the Butler, never read back). */
function knownOf(s: Stored): string[] {
  const h = s.household;
  return [
    ...h.tree.filter((n) => n.kind !== "household" || n.needs.length).map((n) => `${n.name}${n.needs.length ? `: ${n.needs.map((x) => x.text).join("; ")}` : ""}`),
    ...Object.entries(MEAL_QUESTIONS).filter(([id]) => s.setup.skipped.includes(id) && !s.setup.answered.includes(id)).map(([, meal]) => `${meal.charAt(0).toUpperCase()}${meal.slice(1)}: not planned`),
    ...h.routine.meals.filter((m) => m.usual).map((m) => `${m.name}: ${m.usual}`),
    // A visit saved before its meals are said ("we have a cook") reads as the cook alone.
    ...h.routine.cooks.map((c) => [c.cook, c.meals.length ? `cooks ${c.meals.join(", ")}` : "comes to cook", [c.days, c.at].filter(Boolean).join(", ")].filter(Boolean).map((v, n) => (n === 2 ? `(${v})` : v)).join(" ")),
  ];
}

/** The one prep question (owner, 11 Dec: it replaces the cook's time): whether they make the prep their own dishes need at home
 *  or buy it ready, naming only what applies ("Dosa batter and sprouts: do you make them at home or buy them ready?"). Asked
 *  only for batter and sprouts (soaking, dough, marinating and curd never are), only when their dishes (said, in the dish
 *  book, or planned) have them and the habit is not known (StatusInput.prepOpen, prepBook.ts prepOpenOf). Asked once (handed out). */
export const PREP_HABIT_ID = "prepHabit";
export function prepHabitAsk(open: readonly { kind: string; word: string }[] | undefined): string | null {
  const words = (open ?? []).filter((o) => o.kind === "batter" || o.kind === "sprout").map((o) => o.word);
  if (!words.length) return null;
  const said = andList(words);
  const them = words.length > 1 || /s$/.test(words[0]!) ? "them" : "it";
  return `Some dishes need work the night before. ${said.charAt(0).toUpperCase()}${said.slice(1)}: do you make ${them} at home or buy ${them} ready?`;
}

/** A child known only by a description ("my toddler", "the kid"): their name is asked once, in an early round (owner, 7 Dec:
 *  the child stayed "my toddler" in every plan). Read from the tree's structure (a person node named only by one of these
 *  words), never from the family's lines. */
export const CHILD_NAME_ID = "childName";
/** The planner's own question during the setup questions (the read's `question`, kept in setup.questions): asked next, on its
 *  own, and closed only by a family reply after it was sent (cycle.ts closeHandedOut), never by any later read (owner, 15 Dec:
 *  live 14 Dec "Who is Harish, and who is Ankita?" was kept, never handed to the Butler, and closed by the next voice note). */
export const OWN_QUESTION_ID = "plannerQuestion";
/** Each open question of the planner's is handed out on its own id, so each closes only once it was itself sent. */
export const ownQuestionId = (text: string): string => {
  let h = 5381;
  for (const ch of text) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return `${OWN_QUESTION_ID}:${h.toString(36)}`;
};
export const isOwnQuestionId = (id: string): boolean => id.startsWith(`${OWN_QUESTION_ID}:`);
const CHILD_WORDS = ["toddler", "baby", "kid", "child", "son", "daughter", "boy", "girl", "little one", "infant", "newborn"];
const DESC_PREFIX = /^(my|our|the|your|her|his)\s+/;
export function unnamedChild(s: Stored): { id: string; desc: string } | null {
  const n = s.household.tree.find((x) => x.kind === "person" && CHILD_WORDS.includes(x.name.trim().toLowerCase().replace(DESC_PREFIX, "")));
  if (!n) return null;
  const name = n.name.trim().toLowerCase();
  return { id: n.id, desc: /^(my|our|your)\s+/.test(name) ? name.replace(/^(my|our)\s+/, "your ") : DESC_PREFIX.test(name) ? name : `your ${name}` };
}
export const childNameAsk = (desc: string): string => `What's ${desc}'s name?`;
const childNameOpen = (s: Stored, closed: (id: string) => boolean) => (closed(CHILD_NAME_ID) ? null : unnamedChild(s));

/** The open questions the read may close (asked before the first plan, not closed yet). */
export function openSetupQuestions(s: Stored): OpenSetupQuestion[] {
  const closed = new Set([...s.setup.answered, ...s.setup.skipped]);
  const child = childNameOpen(s, (id) => closed.has(id));
  const skippedMeals = QUESTIONS.filter((q) => q.id in MEAL_QUESTIONS && s.setup.skipped.includes(q.id) && !s.setup.answered.includes(q.id))
    .map((q) => ({ id: q.id, ask: `(skipped: ${MEAL_QUESTIONS[q.id]} is not planned; list this id in answered only when they ask for ${MEAL_QUESTIONS[q.id]} to be planned)` }));
  // The prep question is the read's only once it was put to them (its words are code's: setup.ts prepHabitAsk).
  const handed = new Set(s.setup.handedOut ?? []);
  return [...QUESTIONS.filter((q) => !closed.has(q.id) && !AFTER_PLAN.has(q.id) && (q.id !== PREP_HABIT_ID || handed.has(q.id))).map((q) => ({ id: q.id, ask: q.ask })), ...skippedMeals,
    ...(child ? [{ id: CHILD_NAME_ID, ask: `${childNameAsk(child.desc)} (the child's node, id ${child.id}: on the answer its name becomes it, its id stays)` }] : [])];
}

const SPOUSE_IDS = ["wife", "husband", "spouse", "partner"];
/** The relation ids of adults the owner would plan with, after the spouse set. Only a node whose id is one of these is offered:
 *  an id that is a slug of a name (a child "tara") never is. */
const ADULT_IDS = [...SPOUSE_IDS, "mother", "father", "mom", "dad", "mother-in-law", "father-in-law", "grandmother", "grandfather", "brother", "sister"];
const OWNER_IDS = ["me", "self", "owner", "i"];

/** The people the owner would plan with, from the tree as stored (structured ids only, no reading of words): person nodes whose
 *  id is an adult relation, spouse first, leaving out the person talking, the cooks and anyone not usually home. `person` is
 *  who Flock says is talking; else the last family chat line's speaker. */
export function shareWith(stored: Stored, person?: string): ShareWith[] {
  const { household, setup } = stored;
  const low = (v: string) => v.trim().toLowerCase();
  const speaker = person?.trim() || [...setup.chat].reverse().find((l) => l.who && l.who !== ASSISTANT)?.who;
  const talking = speaker ? low(speaker) : "";
  const cooks = household.routine.cooks.map((c) => low(c.cook));
  const isTalking = (n: { id: string; name: string }) => !!talking && (low(n.name) === talking || low(n.id) === talking || low(n.name).split(/\s+/)[0] === talking.split(/\s+/)[0]);
  const people = household.tree.filter((n) => n.kind === "person" && ADULT_IDS.includes(low(n.id)) && !OWNER_IDS.includes(low(n.id))
    && n.presence?.usuallyHome !== false && !isTalking(n) && !cooks.includes(low(n.name)) && !cooks.includes(low(n.id)));
  return [...people].sort((a, b) => ADULT_IDS.indexOf(low(a.id)) - ADULT_IDS.indexOf(low(b.id))).map((n) => ({ name: n.name, relation: n.id }));
}

export function setupStatus(i: StatusInput): SetupStatus {
  const s = statusOf(i);
  // Past the first plan's feedback: an explicit "looks good", or the family gave feedback and moved on (they may never say it).
  const usable = !!(i.stored.setup.settledAt || i.stored.setup.feedbackAt);
  return { ...s, usable, ...(usable ? { shareWith: shareWith(i.stored, i.person) } : {}) };
}

function statusOf(i: StatusInput): SetupStatus {
  const { setup } = i.stored;
  const shut = new Set([...setup.answered, ...setup.skipped]);
  if (shut.has(SPECIAL_ID)) for (const id of IN_SPECIAL) shut.add(id);
  const closed = (id: string) => shut.has(id);
  const known = knownOf(i.stored);
  // A question with two variants (otherDays: with a cook, or without) is asked once: its first variant whose condition holds.
  const asked = QUESTIONS.filter((q) => holds(q.when, i, closed)).filter((q, n, all) => all.findIndex((x) => x.id === q.id) === n);
  const base = { known, handOut: [] as string[], usable: false };

  const open = ROUNDS.map((r) => asked.filter((q) => r.ids.includes(q.id) && !closed(q.id))).find((qs) => qs.length);
  const firstDay = setup.firstPlan?.from ?? null;
  // They asked to do the setup again: what is saved is read back once and they say what is wrong or missing; the questions
  // never asked, and the first plan, follow.
  if (setup.review) return { ...base, stage: "asking", gaps: [], step: { do: "review", known }, handOut: [REVIEW_ID] };

  if (!firstDay) {
    // The grocery apps first, before who cooks (owner, 9 Dec): the planner asks which apps itself, then the one offer to connect.
    const grocery = setup.offer || setup.paused ? null : groceryFirst(i, closed);
    if (grocery) return { ...base, stage: "asking", gaps: [], ...grocery };
    const s = beforeFirstPlan(i, base, open, closed);
    if (s.stage !== "asking") return s;
    // A plan they asked for during the questions ended with the offer to go on: nothing is asked until they answer it; a "not
    // now" pauses the questions until the next plan they ask for offers them again.
    if (setup.offer) return { ...base, stage: "asking", gaps: [], step: { do: "offered" } };
    if (setup.paused) return { ...base, stage: "asking", gaps: [], step: { do: "paused" } };
    return s;
  }

  // The connect offer once more after the first plan (owner, 9 Dec), when no app is connected: once, whatever they said before;
  // only once they OK'd it (reofferDue).
  const again = reofferDue(i);
  if (again) return { ...base, stage: setup.doneAt ? "done" : "feedback", gaps: [], ...again, ...(setup.doneAt ? { next: doneNext(i) } : {}) };

  // A setup done before every planning adult was asked (owner, 8 Dec: Navi never was) still asks the one who writes, once.
  if (setup.doneAt) {
    const own = connectOwn(i, true);
    return own ? { ...base, stage: "done", gaps: [], ...own, next: doneNext(i, true) } : { ...base, stage: "done", gaps: [], step: { do: "done" }, next: doneNext(i, true) };
  }
  const mine = setup.questions.filter((q) => !q.closed).slice(0, CONFIRM_MAX).map((q) => ({ text: q.text }));
  if (mine.length) return { ...base, stage: "feedback", gaps: [], step: { do: "confirm", asks: mine } };
  // The first plan (3 days) is asked about in its own message; once they answer it, the rest of the week follows by tell,
  // planned only on their OK (cycle.ts, owner 10 Dec). The grocery apps were asked first, before who cooks (owner, 9 Dec).
  if (!setup.feedbackAt) return { ...base, stage: "feedback", gaps: [], step: { do: "ask_feedback", pending: { shown: true } } };
  // Batter or sprouts first seen in the first plan: the prep question, once, after they answered the plan.
  const prep = prepAsked(i, closed);
  if (prep) return { ...base, stage: "feedback", ...prep };
  const rest = i.planned ? restOfWeek(firstDay, todayStr(householdClock(i.now)), new Set(i.planned), i.stored.household.routine.meals) : null;
  if (rest) return { ...base, stage: "feedback", gaps: [], step: { do: "plan_rest", ...rest } };
  // Each planning adult connects their own account or says no for themselves (owner, 8 Dec), checked per person: the one who
  // writes is asked, and their setup is not done until they answer. Someone who has not written never holds it open: they are
  // asked on their own next line (the doneAt branch above), and no one is ever asked about another's account.
  const own = connectOwn(i);
  if (own) return { ...base, stage: "feedback", gaps: [], ...own };
  return { ...base, stage: "done", gaps: [], step: { do: "done" }, next: doneNext(i) };
}

/** The grocery apps offered when the family named none: the five the planner knows. */
const ALL_APPS = KNOWN_APPS as readonly string[];
/** The first plan is OK'd and the rest of its week planned (the offer goes in the answer to that OK, after the Week page
 *  message), no app is connected and the offer has not come
 *  again yet: the named apps, else the five. Missing `reofferedAt` (a home from before) is null. */
function reofferDue(i: StatusInput): Pick<SetupStatus, "step" | "handOut" | "reoffer"> | null {
  const { setup } = i.stored;
  // A declined offer comes again: a "later" or "no" to it (connectLater closed). So does a "later" to the which-apps question
  // that named no app (live replay 9 Dec): no offer was made then, and the owner's rule is one more with the first plan.
  const closedIds = [...setup.answered, ...setup.skipped];
  const declined = closedIds.includes("connectLater") || (closedIds.includes("apps") && !i.apps.named.length);
  // It waits for their OK to the first plan and the rest of the week planned (owner, 10 Dec: the first plan's messages end with
  // its own question; the grocery asks come after the OK, the rest of the week and the Week page message).
  const okd = !!setup.firstPlan && !!setup.settledAt;
  const restLeft = !!setup.firstPlan && !!i.planned && !!restOfWeek(setup.firstPlan.from, todayStr(householdClock(i.now)), new Set(i.planned), i.stored.household.routine.meals);
  if (!okd || restLeft || !declined || (setup.grocery?.reofferedAt ?? null) !== null || i.apps.connected.length || connectionsIn(i).length) return null;
  return { step: connectApps(i.apps.named.length ? i.apps.named : [...ALL_APPS], i.apps.names), handOut: ["connectLater"], reoffer: true };
}

const connectionsIn = (i: StatusInput): Connection[] =>
  i.apps.connections ?? i.apps.connected.map((app) => ({ app: (appOf(app) ?? app) as Connection["app"], person: OWNER_ID }));

/** The connect offer for the planning adult who is writing, when they have no account of their own and have not said for
 *  themselves: someone else's connected, "<Name>'s Zepto is connected. Want to connect your own Zepto too?"; none connected
 *  yet, the offer to connect the apps they named. Made once: the tell whose focus asks it keeps whom it was put to, so their
 *  next line with a Flock id answers it, in any chat ("no", "use hers", "later"), and a yes connects. A status read never
 *  asks it (nothing would keep it). The spouse the planner's own messages reach is never asked here: the planner sends their
 *  ask itself, into the chat it is attached to (grocery.ts spouseAskDue, owner 9 Dec); here they only get the asked or
 *  replied wording. The first offer in a home is also handed out as before (connectLater). Null when the writer is no such
 *  adult. */
function connectOwn(i: StatusInput, done = false): Pick<SetupStatus, "step" | "handOut"> | null {
  const talker = talkerOf(i.stored, i.person);
  const connections = connectionsIn(i);
  if (!talker || !i.apps.named.length && !connections.length) return null;
  if (!adultsToConnect(i.stored, connections, i.apps.named).includes(talker.id)) return null;
  const g = i.stored.setup.grocery;
  const asked = g?.replied?.[talker.id] ? { replied: true as const } : g?.offered?.[talker.id] ? { asked: true as const } : null;
  const spouseByPlanner = !!i.spouseReached && planningAdults(i.stored)[1]?.id === talker.id;
  const app = askedApp(talker, connections, i.apps.named, i.apps.names) ?? "";
  const own = (ask: string): Pick<SetupStatus, "step" | "handOut"> | null => (!asked && (i.read || spouseByPlanner) ? null
    : { step: { do: "connect_own", person: talker.id, name: talker.name, ask, app, ...asked }, handOut: [] });
  const ask = ownAsk(i.stored, talker, connections, i.apps.named, i.apps.names);
  if (ask) return own(ask);
  if (!i.apps.named.length) return null;
  // The home's first offer is the Butler's, handed out as before (connectLater); any later one is the planner's own ask.
  const first = !done && !i.stored.setup.answered.includes("connectLater") && !i.stored.setup.skipped.includes("connectLater");
  return first ? { step: connectApps(i.apps.named, i.apps.names), handOut: ["connectLater"] } : own(connectNamedAsk(i.apps.named.map((a) => appName(appOf(a) ?? a, i.apps.names))));
}

/** The setup's first step (owner, 9 Dec): which grocery apps they order on, asked by the planner itself in its own message
 *  (owner, 8 Dec: left to the Butler, it was never asked), unless already said; then, while the one writing has a named app
 *  not connected and has not answered, the one connect offer (connectOwn: the home's first offer is connect_apps, handed out
 *  as connectLater). A "later" or "no" closes it and who cooks follows; a reply to their own ask (connect_own replied) connects
 *  first. An ask already put and not replied to never holds the interview: their reply is kept as theirs (grocery.ts answerOffers) whatever comes next. */
function groceryFirst(i: StatusInput, closed: (id: string) => boolean): Pick<SetupStatus, "step" | "handOut" | "groceryAsk"> | null {
  const asked = ["apps", "connectLater"].some((id) => closed(id)) || i.apps.named.length > 0 || i.apps.connected.length > 0;
  // Once the planner's question went out it is handed out: their next reply closes it whatever it says ("we don't use any"),
  // so a home that names no app is never held here.
  if (!asked) return i.stored.setup.grocery?.askedAt ? { step: { do: "grocery_apps" }, handOut: ["apps"] } : { step: { do: "grocery_apps" }, handOut: [], groceryAsk: true };
  const own = connectOwn(i);
  // A reply to their own ask connects now, in this turn.
  if (own?.step.do === "connect_own" && own.step.replied) return own;
  // Their "later" or "no" moves on: nothing about connecting is asked again during the interview.
  if (closed("connectLater")) return null;
  if (own && !(own.step.do === "connect_own" && own.step.asked)) return own;
  // No planning adult known yet (nothing about the home is said): the home's first offer all the same.
  if (!own && !i.apps.connected.length && i.apps.named.length) return { step: connectApps(i.apps.named, i.apps.names), handOut: ["connectLater"] };
  return null;
}

const prepAsked = (i: StatusInput, closed: (id: string) => boolean): Pick<SetupStatus, "gaps" | "step" | "handOut"> | null => {
  const ask = closed(PREP_HABIT_ID) ? null : prepHabitAsk(i.prepOpen);
  return ask ? { gaps: [{ id: PREP_HABIT_ID, ask, topic: "now" }], step: { do: "ask", ids: [PREP_HABIT_ID] }, handOut: [PREP_HABIT_ID] } : null;
};

/** The setup before the first plan: the prep question, the rounds, the confirms, then the first plan (FIRST_PLAN_DAYS). */
function beforeFirstPlan(i: StatusInput, base: { known: string[]; handOut: string[]; usable: boolean }, open: Question[] | undefined, closed: (id: string) => boolean): SetupStatus {
  const { setup } = i.stored;
  // The one prep question, once their dishes show batter or sprouts and the habit is not known (owner, 11 Dec).
  const prep = prepAsked(i, closed);
  if (prep) return { ...base, stage: "asking", ...prep };
  // The planner's own questions go before the next round (OWN_QUESTION_ID), every open one, oldest first.
  const own = setup.questions.filter((q) => !q.closed).map((q) => ({ id: ownQuestionId(q.text), ask: q.text, topic: "own" }));
  if (own.length) return { ...base, stage: "asking", gaps: own, step: { do: "ask", ids: own.map((g) => g.id) }, handOut: own.map((g) => g.id) };
  // A child known only as "my toddler": their name, once, merged into this round's question.
  const child = childNameOpen(i.stored, closed);
  const childAsk = child ? childNameAsk(child.desc) : null;
  if (open) {
    // A question answered in part asks only its missing piece, as the read worded it, once: the next reply closes it.
    const recall = setup.recall ?? {};
    const gaps = [...open.map((q) => ({ id: q.id, ask: recall[q.id] ?? askOf(q, i), topic: "now" })), ...(childAsk ? [{ id: CHILD_NAME_ID, ask: childAsk, topic: "now" }] : [])];
    const merged = open.some((q) => recall[q.id]) ? undefined : roundAsk(open.map((q) => q.id));
    const ask = merged && childAsk ? `${merged} And ${childAsk.charAt(0).toLowerCase()}${childAsk.slice(1)}` : merged;
    return { ...base, stage: "asking", gaps, step: { do: "ask", ids: gaps.map((g) => g.id), ...(ask ? { ask } : {}) },
      handOut: [...open.filter((q) => recall[q.id]).map((q) => q.id), ...(childAsk ? [CHILD_NAME_ID] : [])] };
  }
  const mine = setup.questions.filter((q) => !q.closed).slice(0, CONFIRM_MAX).map((q) => ({ text: q.text }));
  const special = QUESTIONS.find((q) => q.id === SPECIAL_ID);
  const confirms = [...mine, ...(childAsk ? [{ text: childAsk }] : []), ...(special && !closed(SPECIAL_ID) ? [{ text: special.ask }] : [])];
  if (confirms.length) return { ...base, stage: "asking", gaps: childAsk ? [{ id: CHILD_NAME_ID, ask: childAsk, topic: "now" }] : [], step: { do: "confirm", asks: confirms },
    handOut: [...(childAsk ? [CHILD_NAME_ID] : []), ...(closed(SPECIAL_ID) ? [] : [SPECIAL_ID])] };
  return { ...base, stage: "first_task", gaps: [], step: { do: "first_plan", from: firstPlanStart(i.now, i.stored.household.routine.meals).day, days: FIRST_PLAN_DAYS } };
}

/** The setup questions are not done yet (before the first plan, still asking, offered or paused): a plan asked for now is a
 *  quick answer, never the first plan. */
export const interviewOpen = (stored: Stored, s: Pick<SetupStatus, "stage">): boolean => !stored.setup.firstPlan && s.stage === "asking";
