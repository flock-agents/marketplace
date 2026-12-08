// The setup status the Butler reads every setup turn ({ done, focus, act_now? }, worded by setupFocus.ts). The questions and their
// rounds are the manifest's (setupQuestions.ts). A question is closed when the read said it is answered, or it was answered or
// skipped (the read says which); "anything special?" and the planner's own questions are closed by any reply after they were handed
// out. No model call; nothing here reads meaning.
import { addDays, householdClock, todayStr } from "../dates";
import { andList } from "../messages";
import { AFTER_PLAN, IN_SPECIAL, MEAL_QUESTIONS, QUESTIONS, ROUNDS, SPECIAL_ID, type Question } from "../setupQuestions";
import { ASSISTANT, type Stored } from "./householdStore";
import type { OpenSetupQuestion } from "./read";

/** The first plan is the setup's whole first week (owner, 7 Dec): no separate "rest of the week" step after it. */
export const FIRST_PLAN_DAYS = 7;
/** What a plan asked for before the setup questions are done ends with (owner, 7 Dec): the plan answers what they asked, the
 *  questions go on only on their yes. */
export const SETUP_OFFER = "I have a few more questions so I can plan your full week properly. Shall I continue with them?";
/** A plan asked for during the questions, with no days given: this many days from the first plan day, a quick answer only. */
export const QUICK_PLAN_DAYS = 1;

/** Before this hour the day has barely begun: a plan asked for with no day (a quick plan) starts today. */
export const EARLY_DAY_HOUR = 6;
/** The first plan made before this local hour starts with today's dinner (today's breakfast and lunch are already decided and
 *  never planned); from this hour on it starts tomorrow (owner, 8 Dec). */
export const FIRST_PLAN_CUTOFF_HOUR = 16;
/** At most this many of the planner's own questions in one confirm message (with "anything special?"). */
export const CONFIRM_MAX = 2;

export type Gap = { id: string; ask: string; topic: string };
export type OpenAsk = { text: string };
export type PendingPlan = { shown: boolean };
export type Step =
  | { do: "ask"; ids: string[]; ask?: string }
  | { do: "confirm"; asks: OpenAsk[] }
  | { do: "first_plan"; from: string; days: number }
  | { do: "ask_feedback"; pending?: PendingPlan }
  | { do: "grocery_apps" }
  | { do: "connect_apps"; apps: string[] }
  | { do: "done" }
  | { do: "offered" }
  | { do: "paused" }
  | { do: "wait" };
export type Stage = "asking" | "first_task" | "feedback" | "done";
export type ShareWith = { name: string; relation: string };
/** `usable`: the setup has moved past the first plan's feedback (accepted, or feedback given and moved on). `shareWith`: from then on, the adults the owner would plan with (spouse first). */
export type SetupStatus = { stage: Stage; known: string[]; gaps: Gap[]; step: Step; next?: string; handOut: string[]; usable: boolean; shareWith?: ShareWith[] };

/** The household facts Flock holds, as far as the questions' conditions read them. */
export type HouseholdFacts = { people: { name: string; child: boolean }[]; cookName: string | null; hasCook: boolean };
export type StatusInput = { person?: string; stored: Stored; facts: HouseholdFacts; apps: { named: string[]; connected: string[] }; now: Date };

export const HOW_IT_WORKS_NEXT = "Setup is done: tell them once, in one short message, how it goes from here: a plan for the week every Sunday, a check at 3 pm and 7 pm with the cart, nothing ordered without their yes, and a reel they send can be saved as a recipe";

/** Connecting a named grocery app stays open after the setup: on a yes to the offer, or whenever they ask ("connect Zepto"). */
export const connectStillOpen = (apps: string[]): string =>
  `${andList(apps)} ${apps.length > 1 ? "are" : "is"} not connected yet: if they just said yes to connecting, or whenever they ask ("connect ${apps[0]}"), connect it here in this chat. Never offer it again yourself.`;
const doneNext = (i: StatusInput): string =>
  i.apps.named.length && !i.apps.connected.length ? `${HOW_IT_WORKS_NEXT}\n\n${connectStillOpen(i.apps.named)}` : HOW_IT_WORKS_NEXT;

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

/** Where the setup's first plan starts (owner, 8 Dec): before FIRST_PLAN_CUTOFF_HOUR local time, today from dinner on
 *  (`fromDinner`: today's meals before dinner are never planned); from then on, tomorrow, the whole day. The day and the hour
 *  are the household's (householdClock), not the server's. */
export const firstPlanStart = (at: Date): { day: string; fromDinner: boolean } => {
  const now = householdClock(at);
  return now.getHours() < FIRST_PLAN_CUTOFF_HOUR ? { day: todayStr(now), fromDinner: true } : { day: addDays(todayStr(now), 1), fromDinner: false };
};

/** A child in the tree, from its structure only: a node whose id or name is a child word ("toddler", "my son"), or whose `about`
 *  gives an age under 18 ("2 years old", "8-month-old", "age 6"). */
const CHILD_AGE = /\b(?:aged?\s*(\d{1,2})\b|(\d{1,2})[\s-]*(?:years?|yrs?)[\s-]*old\b|\d{1,2}[\s-]*(?:months?|mos?)[\s-]*old\b)/i;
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
    ...h.routine.meals.filter((m) => m.usual).map((m) => `${m.name}: ${m.usual}`),
    // A visit saved before its meals are said ("we have a cook") reads as the cook alone.
    ...h.routine.cooks.map((c) => [c.cook, c.meals.length ? `cooks ${c.meals.join(", ")}` : "comes to cook", [c.days, c.at].filter(Boolean).join(", ")].filter(Boolean).map((v, n) => (n === 2 ? `(${v})` : v)).join(" ")),
  ];
}

/** The cook's question for effort: her visits as saved (the read's structured fields), and what is missing of when she comes and
 *  how much time she has, in recall form ("You said Sunita comes Mon to Sat for breakfast, lunch and dinner. What time does she
 *  come, and how much time does she have to cook?"). Null when every paid visit has both. Asked once (handed out). */
export const COOK_TIME_ID = "cookTime";
export function cookTimeAsk(s: Stored): string | null {
  const visits = s.household.routine.cooks.filter((c) => c.paid && (!c.at || !c.time));
  if (!visits.length) return null;
  const said = [...new Set(visits.map((c) => [`${c.cook} comes`, c.days, c.at ? `at ${c.at}` : "", c.meals.length ? `for ${andList(c.meals.map((m) => m.toLowerCase()))}` : ""].filter(Boolean).join(" ")))];
  const noAt = visits.some((c) => !c.at), noTime = visits.some((c) => !c.time);
  const ask = noAt && noTime ? "What time does she come, and how much time does she have to cook?" : noAt ? "What time does she come?" : "How much time does she have to cook?";
  return `You said ${andList(said)}. ${ask}`;
}

/** A child known only by a description ("my toddler", "the kid"): their name is asked once, in an early round (owner, 7 Dec:
 *  the child stayed "my toddler" in every plan). Read from the tree's structure (a person node named only by one of these
 *  words), never from the family's lines. */
export const CHILD_NAME_ID = "childName";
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
  // A question with two variants (otherDays: with a cook, or without) is asked once: its first variant whose condition holds.
  const asked = QUESTIONS.filter((q) => holds(q.when, i, closed)).filter((q, n, all) => all.findIndex((x) => x.id === q.id) === n);
  const base = { known, handOut: [] as string[], usable: false };

  const open = ROUNDS.map((r) => asked.filter((q) => r.ids.includes(q.id) && !closed(q.id))).find((qs) => qs.length);
  const firstDay = setup.firstPlan?.from ?? null;

  if (!firstDay) {
    const s = beforeFirstPlan(i, base, open, closed);
    if (s.stage !== "asking") return s;
    // A plan they asked for during the questions ended with the offer to go on: nothing is asked until they answer it; a "not
    // now" pauses the questions until the next plan they ask for offers them again.
    if (setup.offer) return { ...base, stage: "asking", gaps: [], step: { do: "offered" } };
    if (setup.paused) return { ...base, stage: "asking", gaps: [], step: { do: "paused" } };
    return s;
  }

  if (setup.doneAt) return { ...base, stage: "done", gaps: [], step: { do: "done" }, next: doneNext(i) };
  const mine = setup.questions.filter((q) => !q.closed).slice(0, CONFIRM_MAX).map((q) => ({ text: q.text }));
  if (mine.length) return { ...base, stage: "feedback", gaps: [], step: { do: "confirm", asks: mine } };
  // The first plan is the whole week: one feedback ask, then the grocery apps.
  if (!setup.feedbackAt) return { ...base, stage: "feedback", gaps: [], step: { do: "ask_feedback", pending: { shown: true } } };
  const groceryAsked = ["apps", "connectLater"].some((id) => closed(id)) || i.apps.named.length > 0 || i.apps.connected.length > 0;
  if (!groceryAsked) return { ...base, stage: "feedback", gaps: [], step: { do: "grocery_apps" } };
  // The connect offer is made once, from the turn this step is first shown: handed out, so the family's next reply answers it
  // whatever it says ("later", "no", or something else); a yes connects in that same turn, and connecting stays open after.
  if (i.apps.named.length && !i.apps.connected.length && !closed("connectLater")) return { ...base, stage: "feedback", gaps: [], step: { do: "connect_apps", apps: i.apps.named }, handOut: ["connectLater"] };
  return { ...base, stage: "done", gaps: [], step: { do: "done" }, next: doneNext(i) };
}

/** The setup before the first plan: the cook's time, the rounds, the confirms, then the first plan (the whole week). */
function beforeFirstPlan(i: StatusInput, base: { known: string[]; handOut: string[]; usable: boolean }, open: Question[] | undefined, closed: (id: string) => boolean): SetupStatus {
  const { setup } = i.stored;
  // The cook's time of day and how long she has (effort is judged against them), once her visits are known and they are not.
  const cookTime = closed("cook") && !closed(COOK_TIME_ID) ? cookTimeAsk(i.stored) : null;
  if (cookTime) return { ...base, stage: "asking", gaps: [{ id: COOK_TIME_ID, ask: cookTime, topic: "now" }], step: { do: "ask", ids: [COOK_TIME_ID] }, handOut: [COOK_TIME_ID] };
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
  return { ...base, stage: "first_task", gaps: [], step: { do: "first_plan", from: firstPlanStart(i.now).day, days: FIRST_PLAN_DAYS } };
}

/** The setup questions are not done yet (before the first plan, still asking, offered or paused): a plan asked for now is a
 *  quick answer, never the first plan. */
export const interviewOpen = (stored: Stored, s: Pick<SetupStatus, "stage">): boolean => !stored.setup.firstPlan && s.stage === "asking";
