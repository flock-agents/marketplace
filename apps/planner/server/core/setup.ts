// The setup status the Butler reads every setup turn ({ done, focus, act_now? }, worded by setupFocus.ts). The questions and their
// rounds are the manifest's (setupQuestions.ts). A question is closed when the read said it is answered, or it was answered or
// skipped (the read says which); "anything special?" and the planner's own questions are closed by a reply after they were handed
// out that answers them (the read's answers_ask: a bare "no" or "nothing special" counts; a line wholly about something else,
// a birthday party to plan, leaves them open: cycle.ts closeHandedOut). No model call; nothing here reads meaning.
import { addDays, householdClock, todayStr } from "../dates";
import type { OpenQuestion } from "../dailyFacts";
import { andList } from "../messages";
import { AFTER_PLAN, IN_SPECIAL, MEAL_QUESTIONS, QUESTIONS, ROUNDS, SPECIAL_ASK, SPECIAL_ID, WHY, type Question } from "../setupQuestions";
import { ASSISTANT, type SetupState, type Stored } from "./householdStore";
import type { OpenSetupQuestion } from "./read";
import { appOf } from "../db/constants";
import { adultsToConnect, appName, askedApp, connectNamedQuestion, GROCERY_QUESTION, ownAccountId, ownQuestion, OWNER_ID, planningAdults, talkerOf, type Connection } from "./grocery";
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
/** The setup's first plan is out and the family owes its answer: no OK (settledAt), no feedback, not told how it goes from here
 *  yet (setupTold), and its week not over. Setup being done (doneAt, from the plan on: owner, 18 Dec) does not answer it. The
 *  rolling top-up plans the days after it anyway (owner, 15 Dec); the Sunday run stays silent (owner, 14 Dec). */
export function firstPlanUnanswered(setup: Pick<SetupState, "firstPlan" | "settledAt" | "feedbackAt" | "doneAt" | "toldAt">, today: string): boolean {
  const { firstPlan, settledAt, feedbackAt } = setup;
  return !!firstPlan && !(settledAt || feedbackAt || setupTold(setup)) && today < addDays(firstPlan.from, SETUP_WEEK_DAYS);
}
/** The first plan is still open to changes until it is OK'd (owner, 10 Dec): out, no OK yet, not told how it goes from here
 *  yet, its week not over. Feedback (a change) keeps it open; so does setup being done (doneAt, from the plan on). */
export function firstPlanOpen(setup: Pick<SetupState, "firstPlan" | "settledAt" | "doneAt" | "toldAt">, today: string): boolean {
  const { firstPlan, settledAt } = setup;
  return !!firstPlan && !settledAt && !setupTold(setup) && today < addDays(firstPlan.from, SETUP_WEEK_DAYS);
}
/** They were told how it goes from here (toldAt), or setup was closed by an earlier build (doneAt kept, no toldAt: told then, or
 *  closed silently 16 hours after the plan). Either way the setup's follow-ups are over: nothing of the setup's is said or
 *  asked again, and an OK or a change is an ordinary plan change. */
export const setupTold = (setup: Pick<SetupState, "doneAt" | "toldAt">): boolean =>
  !!setup.toldAt || (!!setup.doneAt && setup.toldAt === undefined);
/** A question of the planner's own was given on MAX_ASKS mornings before `today` and never marked as asked: it is let go. */
export const givenOut = (setup: Pick<SetupState, "given">, id: string, today: string): boolean => {
  const days = setup.given?.[id]?.days ?? [];
  return days.length >= MAX_ASKS && !days.includes(today);
};
/** The planner's own grocery question may still go (it was never asked, answered or let go, the connect question not asked, setup not told, an answer to the plan
 *  or the 9 am morning still ahead of it): the morning's connect question waits for it (reminderAsks.ts connectQuestionDue). */
export function groceryToCome(setup: SetupState, today: string): boolean {
  const fp = setup.firstPlan;
  if (!fp || setupTold(setup) || setup.grocery?.askedAt || setup.grocery?.reofferedAt || givenOut(setup, GROCERY_QUESTION.id, today) || [...setup.answered, ...setup.skipped].includes("apps")) return false;
  return firstPlanUnanswered(setup, today) || !!setup.settledAt || !!fp.changed;
}
/** The grocery question goes once with the planner's 9 am morning message (owner, 18 Dec: "it was supposed to go on the 9 am
 *  reminder"), beside the week's page (grocery.ts GROCERY_QUESTION), while it may still go (groceryToCome): the first plan had no
 *  reply at all, or they answered it and went quiet before it was asked. On a morning after the day the plan went (`today`, the
 *  message's run day), no app named or connected. question_asked keeps it as asked and hands it out, so a reply that answers it closes it (cycle.ts closeHandedOut). */
export function groceryMorningDue(setup: SetupState, apps: { named: string[]; connected: string[]; connections: Connection[] }, today: string): boolean {
  const fp = setup.firstPlan;
  if (!fp || !groceryToCome(setup, today)) return false;
  if (apps.named.length || apps.connected.length || apps.connections.length) return false;
  const sentDay = fp.sent ?? (fp.sentAt ? todayStr(householdClock(new Date(fp.sentAt))) : fp.from);
  return today > sentDay;
}
/** The setup's first plan goes to the family to check (owner, 10 Dec): the rest of the week follows their OK. Given with the
 *  plan, and again with a change to it. */
export const FIRST_PLAN_QUESTION: OpenQuestion = { id: "first_plan",
  find_out: "whether this first plan looks right, or what to change",
  why: "it is only the first days: the rest of the week is planned once they say it is fine",
  then: "pass their reply to tell { lines }, word for word, an \"ok\" too: an OK plans the rest of the week, anything else changes this plan" };
/** With a plan asked for before the setup questions are done (owner, 7 Dec): the plan answers what they asked, the questions
 *  go on only on their yes. */
export const SETUP_OFFER_QUESTION: OpenQuestion = { id: "setup_offer",
  find_out: "whether to go on now with the few setup questions that are left",
  why: "with the answers their whole week can be planned properly; this was only a quick plan",
  then: "pass their reply to tell { lines }, word for word, and do what its focus says; ask nothing more of the setup until then" };
/** A plan asked for during the questions, with no days given: this many days from the first plan day, a quick answer only. */
export const QUICK_PLAN_DAYS = 1;

/** Before this hour the day has barely begun: a plan asked for with no day (a quick plan) starts today. */
export const EARLY_DAY_HOUR = 6;
/** The first plan made before this local hour starts today; from this hour on it starts tomorrow (owner, 8 Dec). */
export const FIRST_PLAN_CUTOFF_HOUR = 16;
/** Today's meals in the first plan are the ones at least this many hours away (owner, 10 Dec: "It is only 1:34 am. I can be
 *  planning breakfast & lunch"): what is nearer is already decided. Dinner at 20:00 keeps the 16:00 cutoff. */
export const FIRST_PLAN_LEAD_HOURS = 4;

/** The review handed out after a restart: closed by the family's next reply, kept out of `answered`. */
export const REVIEW_ID = "review";

/** No setup question is asked more than this many times (owner, 17 Dec: live, one was asked 6 times). Each family reply after
 *  a question was put to them with no answer read for it counts one ask (cycle.ts countAsks, never a failed read, nor a reply when it was not asked); at this many
 *  it is closed (cycle.ts capAsks) and the flow moves on. Kept in setup.asks. */
export const MAX_ASKS = 2;
/** The setup questions a status puts to the family now: an ask step's ids, or the confirms it hands out ("anything special?",
 *  a child's name), or the connect offer. Their ask is counted (routes.ts statusNow marks when each was put, setup.asks[id].since). */
export const askingIds = (s: Pick<SetupStatus, "step" | "handOut">): string[] =>
  s.step.do === "ask" ? s.step.ids : s.step.do === "connect_apps" ? ["connectLater"] : s.step.do === "confirm" && !s.step.late ? s.handOut.filter((id) => id !== REVIEW_ID) : [];

/** The family asked to do the setup over (owner, 8 Dec): what they told us stays (answered, questions, chat, read) and the
 *  household with it; the first plan, its feedback, the offer and the pause go, and so do skipped questions (they asked for the
 *  whole setup again). A skipped meal stays unplanned: only their words bring it back. */
export const restartSetup = (setup: SetupState, now: string): SetupState => ({ ...setup, review: now, firstPlan: null, feedbackAt: null, settledAt: null,
  offer: null, paused: false, doneAt: null, toldAt: null, skipped: setup.skipped.filter((id) => id in MEAL_QUESTIONS),
  // Every question is asked again from a clean count (MAX_ASKS), in the order of today.
  asks: {}, given: {},
  // The grocery question may go again after the new first plan if it was never answered; who connected and who said for
  // themselves stay.
  ...(setup.grocery ? { grocery: { ...setup.grocery, askedAt: null, nudgedAt: null } } : {}) });

/** `ask`: what to find out, `why` it matters; the agent words it. */
export type Gap = { id: string; ask: string; topic: string; why: string };
export type OpenAsk = { text: string; why: string };
export type Step =
  | { do: "ask"; ids: string[]; ask?: string }
  /** `late`: "anything special?" alone, left open when their plan was made (lateSpecial). */
  | { do: "confirm"; asks: OpenAsk[]; late?: true }
  | { do: "review"; known: string[] }
  | { do: "first_plan"; from: string; days: number }
  /** The first plan is sent: setup is complete and nothing is asked (owner, 17 Dec). Their answer to the plan still goes to
   *  planner_tell, which plans the rest of the week on an OK. */
  | { do: "after_plan" }
  | { do: "grocery_apps" }
  | { do: "connect_apps"; apps: string[]; names?: Record<string, string> }
  /** A planning adult with no account of their own, asked once: the spouse the planner reaches, through the morning wake's
   *  open question (grocery.ts spouseAskDue); anyone else in a tell's focus, until the agent says it asked. `app`: the app it is about. */
  | { do: "connect_own"; person: string; name: string; question: OpenQuestion; app: string;
      /** The agent asked it (question_asked): never asked again. */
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
  /** The planner's own grocery question is due and was never asked (groceryStep): the focus has it (setupFocus.ts GROCERY_DUE)
   *  until the agent says it asked it. */
  groceryDue?: true;
  /** `next` tells them how it goes from here (HOW_IT_WORKS_NEXT / _NO_SHOP), once: routes.ts statusNow keeps it as told (toldAt). */
  tellsHow?: true };

/** The household facts Flock holds (in the status input; since 5.6.1-beta.6 no setup question waits on them: who cooks and the children are not asked). */
export type HouseholdFacts = { people: { name: string; child: boolean }[]; cookName: string | null; hasCook: boolean };
/** `apps.connections`: who connected which app (grocery.ts connectionsOf); when not given, every connected app is the owner's. */
/** `spouseReached`: the planner's own messages reach the spouse (grocery.ts spouseReached): their ask is the planner's routine
 *  message, never a focus. `read`: a status read, which never asks anything it does not keep as asked. `asking`: the answer this
 *  status goes with has a question already (routes.ts answer). */
/** `planned`: the dates with a saved slot-day (the setup week's rest is open until each of its days has one); not given, the
 *  rest of the week is not looked at (a status built without the plan rows). */
export type StatusInput = { person?: string; stored: Stored; facts: HouseholdFacts; planned?: string[]; apps: { named: string[]; connected: string[]; connections?: Connection[]; names?: Record<string, string> }; now: Date; spouseReached?: boolean; read?: boolean; asking?: boolean; mayAsk?: boolean };

export const HOW_IT_WORKS_NEXT = "Setup is done. Worth telling them once, in your own words and short, how it goes from here: the meals stay planned a week ahead, and on Sunday a short note says next week is planned, with its page; at 9 am tomorrow's meals and tomorrow's cart, which they can change or say order; at 7 pm, only on a day with prep to do, what to do tonight; nothing is ordered or paid without their yes; and a reel they send can be saved as a recipe";
/** The same with no grocery app connected (live run 17 Dec: after "Not now" it promised a cart and ordering): no cart, no ordering. */
export const HOW_IT_WORKS_NO_SHOP = "Setup is done. Worth telling them once, in your own words and short, how it goes from here: the meals stay planned a week ahead, and on Sunday a short note says next week is planned, with its page; at 9 am tomorrow's meals; at 7 pm, only on a day with prep to do, what to do tonight; and a reel they send can be saved as a recipe. Say nothing about a cart or ordering";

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
  const shop = i.apps.connected.length > 0 || connectionsIn(i).length > 0;
  const first = told ? SETUP_DONE_TOLD : shop ? HOW_IT_WORKS_NEXT : HOW_IT_WORKS_NO_SHOP;
  return i.apps.named.length && !i.apps.connected.length ? `${first}\n\n${connectStillOpen(i.apps.named, i.apps.names)}` : first;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The household facts as given by Flock ({ "household.people": [...], "household.help": [...] }). */
export function householdFacts(h: unknown): HouseholdFacts {
  const fact = (k: string) => (isObject(h) ? h[`household.${k}`] ?? h[k] : undefined);
  const people = arr(fact("people")).filter(isObject).filter((p) => str(p.name)).map((p) => ({
    name: str(p.name), child: str(p.group).toLowerCase() === "child" || (typeof p.age === "number" && p.age < 18) }));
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

function holds(when: string | undefined, i: StatusInput): boolean {
  if (!when) return true;
  // The conditions the manifest's questions still use (who cooks, the cook and the children are no longer asked: 5.6.1-beta.6).
  const fact = (t: string): boolean => {
    switch (t) {
      case "groceryApps": return i.apps.named.length > 0 || i.apps.connected.length > 0;
      case "connected": return i.apps.connected.length > 0;
      case "feedback": return !!i.stored.setup.feedbackAt;
      case "undecided": return false;
      default: return false;
    }
  };
  return when.split(/\s+and\s+/).every((t) => (t.trim().startsWith("!") ? !fact(t.trim().slice(1).trim()) : fact(t.trim())));
}

/** A question's {{values}} filled in; null when one has no value (its fallback goes instead). Only "you" is left since who cooks
 *  and the children are not asked (5.6.1-beta.6). */
function fill(text: string, _i: StatusInput): string | null {
  const values: Record<string, string | null> = { you: "you" };
  let ok = true;
  const out = text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => { const v = values[k] ?? null; if (!v) ok = false; return v ?? ""; });
  return ok ? out.replace(/\s+/g, " ").trim() : null;
}
const askOf = (q: Question, i: StatusInput): string =>
  fill(q.ask, i) ?? (q.fallback ? fill(q.fallback, i) : null) ?? fill(q.reask ?? "", i) ?? q.ask.replace(/\{\{\w+\}\}/g, "").trim();

const MEAL_IDS: [string, string][] = [["familyBreakfast", "breakfast"], ["familyLunch", "lunch"], ["familyDinner", "dinner"]];
/** The meals round as one thing to find out (owner, 17 Dec): what they usually eat, the last few days as examples, a voice note
 *  invited. A meal they skipped is left out; no box is asked about (a box is theirs only when they say). */
export function mealsAsk(meals: string[]): string {
  return `what they usually eat for ${andList(meals)}, with what they had in the last few days as examples (one voice note is easiest for them)`;
}
const roundAsk = (ids: string[]): string | undefined => {
  const meals = MEAL_IDS.filter(([id]) => ids.includes(id));
  return meals.length ? mealsAsk(meals.map(([, n]) => n)) : undefined;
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
  return [...QUESTIONS.filter((q) => !closed.has(q.id) && !AFTER_PLAN.has(q.id)).map((q) => ({ id: q.id, ask: q.ask })), ...skippedMeals,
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
  // A question with two variants is asked once: its first variant whose condition holds.
  const asked = QUESTIONS.filter((q) => holds(q.when, i)).filter((q, n, all) => all.findIndex((x) => x.id === q.id) === n);
  const base = { known, handOut: [] as string[], usable: false };

  const open = ROUNDS.map((r) => asked.filter((q) => r.ids.includes(q.id) && !closed(q.id))).find((qs) => qs.length);
  const firstDay = setup.firstPlan?.from ?? null;
  // They asked to do the setup again: what is saved is read back once and they say what is wrong or missing; the questions
  // never asked, and the first plan, follow.
  if (setup.review) return { ...base, stage: "asking", gaps: [], step: { do: "review", known }, handOut: [REVIEW_ID] };

  if (!firstDay) {
    // Nothing about grocery apps before the first plan (5.6.1-beta.6, owner 17 Dec): the meals question comes first.
    const s = beforeFirstPlan(i, base, open, closed);
    if (s.stage !== "asking") return s;
    // A plan they asked for during the questions ended with the offer to go on: nothing is asked until they answer it; a "not
    // now" pauses the questions until the next plan they ask for offers them again.
    if (setup.offer) return { ...base, stage: "asking", gaps: [], step: { do: "offered" } };
    if (setup.paused) return lateSpecial(i, { ...base, stage: "asking", gaps: [], step: { do: "paused" } });
    return s;
  }

  // Told how it goes from here (or closed by an earlier build): a setup done before every planning adult was asked (owner,
  // 8 Dec: Navi never was) still asks the one who writes, once.
  if (setupTold(setup)) {
    const own = connectOwn(i, true);
    if (own) return { ...base, stage: "done", gaps: [], ...own, next: doneNext(i, true) };
    return lateSpecial(i, { ...base, stage: "done", gaps: [], step: { do: "done" }, next: doneNext(i, true) });
  }
  return afterFirstPlan(i, base);
}

/** "Anything special?" (allergies) still open though their plan was made (they said to go ahead, or an earlier version made it):
 *  handed to the agent with an answer that asks nothing else (`mayAsk`), MAX_ASKS times in all. Counted as it is handed out
 *  (routes.ts statusNow), never by the reply: a finished home's lines may carry no time and not the agent's own. */
function lateSpecial(i: StatusInput, s: SetupStatus): SetupStatus {
  const { setup, household } = i.stored;
  if (!i.mayAsk || !i.planned?.length || [...setup.answered, ...setup.skipped].includes(SPECIAL_ID)
    || (setup.asks?.[SPECIAL_ID]?.late ?? 0) >= MAX_ASKS || limitSaved(household.tree)) return s;
  return { ...s, step: { do: "confirm", asks: [{ text: SPECIAL_ASK, why: WHY[SPECIAL_ID] }], late: true }, handOut: [SPECIAL_ID] };
}
/** What a diet leaves out (vegetarian, no beef): saved, it says nothing about an allergy. */
const DIET_GROUPS = new Set(["egg", "meat", "chicken", "mutton", "pork", "beef", "fish", "seafood"]);
/** A food someone can never have is saved: a hard need, every day and for good, whose shape keeps off more than a diet does. */
const limitSaved = (tree: Stored["household"]["tree"]): boolean => tree.some((n) => n.needs.some((x) => x.hard && !x.days && !x.to
  && !!x.shape && "exclude" in x.shape && x.shape.exclude.some((t) => !("group" in t) || !DIET_GROUPS.has(t.group))));

/** After the 3-day first plan (owner, 17 Dec: "The 3-day plan is the setup-complete step"; 18 Dec: setup is done the moment it
 *  is sent): the stage is "done" (the status's `done: true`, kept as setup.doneAt by routes.ts statusNow), nothing is asked as
 *  setup and the focus never says setup is unfinished. What still follows, as in any finished home: an OK or a change to the
 *  first plan (cycle.ts firstPlanOpen: the rest of the week, the changed plan), the planner's grocery question (groceryStep: with
 *  the reply to their OK or a change; else on the 9 am message: groceryMorningDue) and the home's connect offer.
 *  How it goes from here is told once (tellsHow, kept as toldAt), at an answer in their own turn: to the grocery question or the
 *  connect offer ("apps" / "connectLater" closed after it went), or to the plan with nothing left to send (no grocery question
 *  due or waiting, no connect offer). */
function afterFirstPlan(i: StatusInput, base: { known: string[]; handOut: string[]; usable: boolean }): SetupStatus {
  const { setup } = i.stored;
  const done = { ...base, stage: "done" as const, gaps: [] };
  const shut = new Set([...setup.answered, ...setup.skipped]);
  const grocery = groceryStep(i);
  // This answer already asks them something (the changed first plan, a clash of their rules): nothing else is asked with it, so a
  // plain yes answers one thing. The next answer goes on. Their own yes to connecting is still acted on (connectOwn).
  if (i.asking) return { ...done, ...(connectOwn(i) ?? { step: { do: "after_plan" as const } }) };
  const planAnswered = !!(setup.settledAt || setup.feedbackAt);
  const offered = !!setup.grocery?.askedAt || !!setup.handedAt?.connectLater || (setup.handedOut ?? []).includes("connectLater");
  // A connect offer for apps they named, or the writer's own-account ask: once they answered the plan, as before.
  const connect = planAnswered && !grocery ? connectOwn(i) : null;
  const answeredNow = (offered && (shut.has("apps") || shut.has("connectLater"))) || (planAnswered && !grocery && !connect);
  if (answeredNow) return { ...done, step: { do: "done" }, next: doneNext(i), tellsHow: true };
  if (grocery && grocery.step) return { ...done, step: grocery.step, handOut: grocery.handOut, ...(grocery.groceryDue ? { groceryDue: true as const } : {}) };
  if (connect) return { ...done, ...connect };
  return { ...done, step: { do: "after_plan" } };
}

/** The planner's own grocery question after the first plan (owner, 17 Dec), when no app is named or connected and it was never
 *  answered: due once they OK'd the plan (settledAt) and the rest of the week is planned, or asked for a change to it
 *  (firstPlan.changed), whatever they said before; it goes in the focus of a tell that asks nothing else (StatusInput asking). Not
 *  asked by then, or with no reply at all, it goes with the 9 am message (groceryMorningDue, questions.ts) until it was asked, on
 *  MAX_ASKS mornings at most (givenOut: a limit on the mornings only, their OK still brings it). Once asked (question_asked) it is handed out, so a reply that answers it closes it, and the home's connect
 *  offer with it (naming the apps was the yes); until then it waits, never asked again. `step` null: still to come, nothing is
 *  asked now. Null when none of this, and once they were told how it goes from here (setupTold). */
function groceryStep(i: StatusInput): { step: Step | null; handOut: string[]; groceryDue?: true } | null {
  const { setup } = i.stored;
  const fp = setup.firstPlan;
  if (!fp || setupTold(setup) || i.apps.named.length || i.apps.connected.length || connectionsIn(i).length) return null;
  if ([...setup.answered, ...setup.skipped].includes("apps")) return null;
  if (setup.grocery?.askedAt) return { step: { do: "grocery_apps" }, handOut: ["apps", "connectLater"] };
  // The connect question was asked since (reminderAsks.ts): it asks for the same thing, so this one is over.
  if (setup.grocery?.reofferedAt) return null;
  const today = todayStr(householdClock(i.now));
  const restLeft = !!i.planned && !!restOfWeek(fp.from, today, new Set(i.planned), i.stored.household.routine.meals);
  // Their OK, once the rest of the week is planned; or a change to the plan (feedback, no OK), with the reply to that change.
  if ((setup.settledAt && !restLeft) || fp.changed) return { step: { do: "grocery_apps" }, handOut: [], groceryDue: true };
  if (firstPlanUnanswered(setup, today) || setup.settledAt) return { step: null, handOut: [] };
  return null;
}

const connectionsIn = (i: StatusInput): Connection[] =>
  i.apps.connections ?? i.apps.connected.map((app) => ({ app: (appOf(app) ?? app) as Connection["app"], person: OWNER_ID }));

/** The connect offer for the planning adult who is writing, when they have no account of their own and have not said for
 *  themselves: someone else's connected, "<Name>'s Zepto is connected. Want to connect your own Zepto too?"; none connected
 *  yet, the offer to connect the apps they named. Asked once: a tell's focus gives it until question_asked, or the read of their
 *  reply, says it was asked (questions.ts), on MAX_ASKS days at most; a yes connects. A status read never
 *  gives it (nothing would keep it as given). The spouse the planner's own messages reach is never asked here: the planner sends their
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
  if (i.asking && !asked) return null;
  const spouseByPlanner = !!i.spouseReached && planningAdults(i.stored)[1]?.id === talker.id;
  const app = askedApp(talker, connections, i.apps.named, i.apps.names) ?? "";
  const id = ownAccountId(talker.id), letGo = givenOut(i.stored.setup, id, todayStr(householdClock(i.now)));
  const own = (question: OpenQuestion): Pick<SetupStatus, "step" | "handOut"> | null => (!asked && (i.read || spouseByPlanner || letGo) ? null
    : { step: { do: "connect_own", person: talker.id, name: talker.name, question: { ...question, id }, app, ...asked }, handOut: [] });
  const question = ownQuestion(i.stored, talker, connections, i.apps.named, i.apps.names);
  if (question) return own(question);
  if (!i.apps.named.length) return null;
  // The home's first offer is the Butler's, handed out as before (connectLater); any later one is the planner's own ask.
  const first = !done && !i.stored.setup.answered.includes("connectLater") && !i.stored.setup.skipped.includes("connectLater");
  return first ? { step: connectApps(i.apps.named, i.apps.names), handOut: ["connectLater"] } : own(connectNamedQuestion(talker.name, i.apps.named.map((a) => appName(appOf(a) ?? a, i.apps.names))));
}

/** The setup before the first plan: the rounds, the confirms, then the first plan (FIRST_PLAN_DAYS). */
function beforeFirstPlan(i: StatusInput, base: { known: string[]; handOut: string[]; usable: boolean }, open: Question[] | undefined, closed: (id: string) => boolean): SetupStatus {
  const { setup } = i.stored;
  // The planner's own questions go before the next round (OWN_QUESTION_ID), every open one, oldest first.
  const own = setup.questions.filter((q) => !q.closed).map((q) => ({ id: ownQuestionId(q.text), ask: q.text, topic: "own", why: WHY[OWN_QUESTION_ID] }));
  if (own.length) return { ...base, stage: "asking", gaps: own, step: { do: "ask", ids: own.map((g) => g.id) }, handOut: own.map((g) => g.id) };
  // A child known only as "my toddler": their name, once, merged into this round's question.
  const child = childNameOpen(i.stored, closed);
  const childAsk = child ? childNameAsk(child.desc) : null;
  if (open) {
    // A question answered in part asks only its missing piece, as the read worded it, once: the next reply closes it.
    const recall = setup.recall ?? {};
    const gaps = [...open.map((q) => ({ id: q.id, ask: recall[q.id] ?? askOf(q, i), topic: "now", why: WHY[q.id] ?? "" })), ...(childAsk ? [{ id: CHILD_NAME_ID, ask: childAsk, topic: "now", why: WHY[CHILD_NAME_ID] }] : [])];
    const merged = open.some((q) => recall[q.id]) ? undefined : roundAsk(open.map((q) => q.id));
    const ask = merged && childAsk ? `${merged}; and ${childAsk.charAt(0).toLowerCase()}${childAsk.slice(1)}` : merged;
    return { ...base, stage: "asking", gaps, step: { do: "ask", ids: gaps.map((g) => g.id), ...(ask ? { ask } : {}) },
      handOut: [...open.filter((q) => recall[q.id]).map((q) => q.id), ...(childAsk ? [CHILD_NAME_ID] : [])] };
  }
  const special = QUESTIONS.find((q) => q.id === SPECIAL_ID);
  const confirms: OpenAsk[] = [...(childAsk ? [{ text: childAsk, why: WHY[CHILD_NAME_ID] }] : []), ...(special && !closed(SPECIAL_ID) ? [{ text: special.ask, why: WHY[SPECIAL_ID] }] : [])];
  if (confirms.length) return { ...base, stage: "asking", gaps: childAsk ? [{ id: CHILD_NAME_ID, ask: childAsk, topic: "now", why: WHY[CHILD_NAME_ID] }] : [], step: { do: "confirm", asks: confirms },
    handOut: [...(childAsk ? [CHILD_NAME_ID] : []), ...(closed(SPECIAL_ID) ? [] : [SPECIAL_ID])] };
  return { ...base, stage: "first_task", gaps: [], step: { do: "first_plan", from: firstPlanStart(i.now, i.stored.household.routine.meals).day, days: FIRST_PLAN_DAYS } };
}

/** The setup questions are not done yet (before the first plan, still asking, offered or paused): a plan asked for now is a
 *  quick answer, never the first plan. */
export const interviewOpen = (stored: Stored, s: Pick<SetupStatus, "stage">): boolean => !stored.setup.firstPlan && s.stage === "asking";
