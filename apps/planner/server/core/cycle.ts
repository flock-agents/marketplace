// The one cycle, behind every write of meaning: a message from the family (update, feedback, setup) is read into the household
// model, and when meals are planned the plan is checked against it and fixed; a range is planned the same way. Each run returns
// its trace (the steps it took), so tests can hold the single pipeline.
import { addDays, mondayOf, weekdayLong } from "../dates";
import { andList } from "../messages";
import type { Ask } from "./ask";
import { mealLine, needsText, sourcesText } from "./context";
import { applyChanges, attributeQuotes, changesAnything, nameSpeakers, type Changes } from "./edits";
import { ASSISTANT, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import { planLoop, type LoopResult } from "./loop";
import type { Target } from "./plan";
import type { PlanStore, StoredMeal } from "./planStore";
import { dinnerOrLater, slotDays, slotsToRead } from "./slots";
import { AFTER_PLAN, MEAL_QUESTIONS, SPECIAL_ID } from "../setupQuestions";
import { SETUP_OFFER } from "./setup";
import { readStep, verifyStep, type DishRating, type OpenSetupQuestion, type Touch } from "./read";
import { daysText, inDayOrder, messageText, rangeTitle } from "./render";
import { replyStep } from "./reply";
import { anyFails, failing, type Scorer } from "./score";
import { allNeeds, mealKey, type Household, type PlannedMeal } from "./types";

/** A line's words as lines are compared for repeats. */
const textKey = (l: ChatLine): string => `t:${l.text.toLowerCase().replace(/\s+/g, " ").trim()}`;

/** What the family is told only when a model call truly failed: never that it is planned. */
export const PLAN_LATER = "Your plan is on its way.";
/** How far back the planner sees what was eaten. */
export const HISTORY_DAYS = 14;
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
  const butler = [...setup.chat, ...fresh].filter((l) => l.who === ASSISTANT);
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
export function offerAnswer(setup: Stored["setup"], fresh: readonly ChatLine[], r: { setupContinue: boolean | null; answered: string[] }): { offer: string | null; paused: boolean } {
  let offer = setup.offer ?? null, paused = setup.paused ?? false;
  const at = offer ? Date.parse(offer) : NaN;
  if (offer && fresh.some((l) => l.who !== ASSISTANT && (Number.isNaN(at) || saidAt(l) >= at))) {
    offer = null;
    paused = !(r.setupContinue === true || (r.setupContinue === null && r.answered.length > 0));
  }
  if (r.setupContinue === true) { offer = null; paused = false; }
  if (r.setupContinue === false) { offer = null; paused = true; }
  return { offer, paused };
}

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
  /** The setup questions still open, for the read to close. */
  openQuestions: (s: Stored) => OpenSetupQuestion[];
  /** The setup questions are not done yet (setup.ts interviewOpen): a plan asked for now is a quick answer that offers to go on
   *  with them, never the first plan. */
  interviewOpen?: (s: Stored) => Promise<boolean>;
  log: (line: string) => void;
};

export type MessageResult = {
  ok: true; saved: string[]; question: string | null; changed: string[]; meals: { date: string; slot: string }[]; message: string | null;
  /** The family's lines this call read (their ids, else their words). */ applied: string[]; trace: string[];
} | { ok: false; notRead: true; trace: string[] };

export type RangeResult = { ok: true; from: string; to: string; message: string; trace: string[] } | { ok: false; code: string; say: string; trace: string[] };

const asPlanned = (m: StoredMeal): PlannedMeal => ({ date: m.date, meal: m.meal, status: m.status, dishes: m.dishes, plates: m.plates, cook: m.cook, note: m.note });
const lockedOf = (meals: StoredMeal[], today: string): Set<string> => new Set(meals.filter((m) => m.edited || m.date < today).map(mealKey));

/** The ids of the needs a message saved or changed: the ones the read removed, and every need of the household after the read
 *  and the check that is new or differs (its words aside) from before, which covers the check's corrections and the ids new
 *  needs were saved under. A need sent back as it is saved is no change. */
export function changedNeedIds(before: Household, after: Household, read: Changes): Set<string> {
  const was = new Map(allNeeds(before).map(({ said: _a, ...x }) => [x.id, JSON.stringify(x)]));
  const ids = new Set<string>(read.needs?.remove ?? []);
  for (const { said: _s, ...x } of allNeeds(after)) if (was.get(x.id) !== JSON.stringify(x)) ids.add(x.id);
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

/** Whether `shown` is the whole plan ahead (`all`, as saved): every planned meal of it is shown. Only then does the message
 *  carry the Week page link (owner, 8 Dec): never under a one-meal answer or a change showing only the changed meals. */
export function wholePlanShown(shown: readonly PlannedMeal[], all: readonly PlannedMeal[]): boolean {
  const keys = new Set(shown.map(looseKey));
  return all.length > 0 && all.every((m) => keys.has(looseKey(m)));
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

/** Words that set a day or a span ("tomorrow", "Friday", "every day", "this week"): a line with none names a meal with no day. */
const DAY_OR_SPAN = /\b(today|tonight|tomorrow|tmrw|tomorow|tommorow|yesterday|day after|mon(day)?|tue(s|sday)?|wed(nesday)?|thu(r|rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?|weekends?|weekdays?|week|weeks|every|everyday|daily|always|each|all|both|days|till|until|rest|from now|next|later|\d{1,2}(st|nd|rd|th))\b/i;

/** A one-meal ask changes one meal (owner, 8 Dec: "can we make it curd rice for Aarav for dinner", said on a Tuesday, changed
 *  Tuesday's and Wednesday's dinner). When the read's touches are all the same meal on several days and the family's lines
 *  name no day and no span, only the first of them, the next one ahead, is changed. Plumbing: the dates stay the read's. */
export function oneMealTouches(lines: readonly string[], touches: Touch[]): Touch[] {
  if (touches.length < 2) return touches;
  const meal = touches[0].meal.trim().toLowerCase();
  if (touches.some((t) => t.meal.trim().toLowerCase() !== meal) || lines.some((l) => DAY_OR_SPAN.test(l))) return touches;
  return [[...touches].sort((a, b) => a.date.localeCompare(b.date))[0]];
}

export function cycle(d: CycleDeps) {
  /** What was eaten (or is planned) in the days before `start`. */
  const history = (start: string) => d.plans.list(addDays(start, -HISTORY_DAYS), addDays(start, -1)).map(asPlanned);
  const inOrder = (stored: Stored, meals: StoredMeal[]): PlannedMeal[] => inDayOrder(meals.map(asPlanned), slotsToRead(stored.household.routine.meals).map((m) => m.name));
  /** Every planned meal from `from` on, in day and slot order: the whole plan the family is shown after a change. */
  const planAhead = (stored: Stored, from: string): PlannedMeal[] => inOrder(stored, d.plans.list(from, addDays(from, AHEAD_DAYS - 1)));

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
    const tree = stored.household.tree;
    const earlier = stored.setup.chat.filter((l) => l.who !== ASSISTANT).map((l) => `${l.who}: ${l.text}`).slice(-EARLIER_KEPT);
    const questionsAsked = askedLines(d.households.load().setup, talk.readQuestion);
    const partial = shown.length < all.length;
    const input = { ...talk, changed: daysText(changed, tree), plan: daysText(shown, tree), partial, unresolved, earlier, needs: needsText(stored.household), sources: sourcesText(stored.household), questionsAsked };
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

  /** Loop, save what changed, and write the reply's words: always for a new plan; for a message only when a meal changed,
   *  something still fails or they asked about the plan. `shown`: the plan the family sees, read after saving. */
  async function planAndReply(o: { stored: Stored; range: StoredMeal[]; start: string; targets: Target[]; talk: Talk; trace: string[]; newPlan: boolean; shown: () => PlannedMeal[]; changedNeeds: ReadonlySet<string> | null;
    /** The meals the family is shown out of `shown()`, given the changed ones; all of them when not given. */
    pick?: (changed: PlannedMeal[], all: PlannedMeal[]) => PlannedMeal[] }) {
    const today = d.today();
    const loop: LoopResult = await planLoop(d.ask, d.score, { household: o.stored.household, today, range: o.range.map(asPlanned), targets: o.targets,
      locked: lockedOf(o.range, today), history: history(o.start), dishNotes: d.dishNotes(), newDishesPerWeek: d.newDishesPerWeek(), changedNeeds: o.changedNeeds,
      asked: Object.fromEntries(o.range.filter((m) => m.asked.length).map((m) => [mealKey(m), m.asked])) }, d.log);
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
    if (!o.newPlan && !loop.changed.length && !fails && !o.talk.planQuestion) return { ...loop, shown, words: { message: "", question: o.talk.readQuestion } };
    const unresolved = [...failing(loop.scores).values()].flat().concat(loop.scores.needs.filter((r) => !r.met && !r.meals.length).map((r) => r.why));
    // Something still failing with nothing changed or asked: the words are about the whole plan.
    const told = shown.length ? shown : all;
    const words = await replyWords(o.stored, o.talk, loop.changed, told, all, fails ? unresolved : [], o.trace);
    return { ...loop, shown, words };
  }

  /** The household with a read's changes in and, when it saved anything, one check's corrections applied once through the
   *  same edit path; null when the check did not answer (the lines are read again next time, never saved unchecked). */
  async function checked(h: Household, changes: Changes, lines: ChatLine[], today: string, trace: string[]): Promise<Household | null> {
    const read = applyChanges(h, changes, today);
    if (!changesAnything(changes, h)) return read;
    trace.push("verify");
    const v = await verifyStep(d.ask, { lines, saved: changes, household: read });
    if (!v.ok) { d.log(`verify failed: ${v.code} ${v.message}`); return null; }
    d.log(`verify corrections: ${JSON.stringify(v.json).slice(0, 4000)}`);
    return applyChanges(read, v.json, today);
  }

  /** A message from the family: read it, save it, and fix the plan where it now fails. `feedback`: said about the plan. */
  async function message(lines: ChatLine[], opts: { by: string }): Promise<MessageResult> {
    const trace: string[] = [];
    const stored = d.households.load();
    // A line already read, by its id or its very words, is never read again (a repeated call changes nothing).
    const seen = new Set(stored.setup.read);
    const fresh = lines.filter((l, n) => !(l.id && seen.has(l.id)) && !seen.has(textKey(l)) && lines.findIndex((x) => textKey(x) === textKey(l)) === n);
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
    let ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    trace.push("read");
    // A speaker Flock names with their relation takes the node known only by that relation ("husband"), never a new one.
    const known = nameSpeakers(stored.household, fresh, ASSISTANT);
    if (known !== stored.household) d.log(`speakers named: ${known.tree.filter((n, i) => n.name !== stored.household.tree[i]?.name).map((n) => `${n.id} = ${n.name}`).join(", ")}`);
    const read = await readStep(d.ask, { household: known, today, time: d.time?.(), lines: fresh, recent: stored.setup.chat, planned: ahead.map(asPlanned), open: d.openQuestions(stored) });
    if (!read.ok) { d.log(`read failed: ${read.code} ${read.message}`); return { ok: false, notRead: true, trace }; }
    // Each quote goes under whoever said it, the new lines first; greetings and the assistant's words are no quotes.
    const r = { ...read.json, changes: attributeQuotes(read.json.changes, [...fresh, ...[...stored.setup.chat].reverse()], ASSISTANT) };
    const household = await checked(known, r.changes, fresh, today, trace);
    if (!household) return { ok: false, notRead: true, trace };
    const now = new Date().toISOString();
    const handed = closeHandedOut(stored.setup, fresh);
    const offer = offerAnswer(stored.setup, fresh, r);
    const next: Stored = {
      household,
      setup: {
        ...stored.setup,
        // "Anything special?" is closed only by a reply after it was asked, never by a read that thinks
        // the lines covered it: the first plan never goes before it is asked.
        // A meal skipped now ("leave breakfast") is no longer answered, so the skip holds (skippedMealsOf).
        answered: [...new Set([...stored.setup.answered, ...r.answered.filter((id) => id !== SPECIAL_ID), ...handed.closed])]
          .filter((id) => !(id in MEAL_QUESTIONS && r.skipped.includes(id) && !r.answered.includes(id))),
        handedOut: handed.open,
        handedAt: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAt?.[id] ? [[id, stored.setup.handedAt[id]]] : []))),
        handedAsk: Object.fromEntries(handed.open.flatMap((id) => (stored.setup.handedAsk?.[id] ? [[id, stored.setup.handedAsk[id]]] : []))),
        // A skip stands until the same question is answered (a skipped meal they now ask to have planned).
        skipped: [...new Set([...stored.setup.skipped, ...r.skipped.filter((id) => id !== SPECIAL_ID)])].filter((id) => !r.answered.includes(id) || r.skipped.includes(id)),
        // A skipped question is never asked again in part either.
        recall: { ...stored.setup.recall, ...Object.fromEntries(r.partly.filter((p) => !r.answered.includes(p.id) && !r.skipped.includes(p.id) && !stored.setup.skipped.includes(p.id)).map((p) => [p.id, p.ask])) },
        questions: [...stored.setup.questions.map((q) => (q.closed ? q : { ...q, closed: now })).slice(-QUESTIONS_KEPT)],
        read: readKeys,
        chat: [...stored.setup.chat, ...fresh.map((l) => ({ ...l, at: now }))].slice(-CHAT_KEPT),
        // Feedback is on the first plan only: a quick plan during the setup questions is not it.
        feedbackAt: ahead.length && stored.setup.firstPlan ? now : stored.setup.feedbackAt ?? null,
        settledAt: ahead.length && stored.setup.firstPlan && r.planOk ? now : stored.setup.settledAt ?? null,
        offer: offer.offer,
        paused: offer.paused,
      },
    };
    d.households.save(next, opts.by);
    // A skipped meal is not planned until they ask for it: what an earlier plan (a quick one before the skip) holds for it
    // from today on is taken off, so no reply or page shows it; past days stay as history.
    const skippedMeals = skippedMealsOf(next.setup);
    if (skippedMeals.length && d.plans.removeMeals(skippedMeals, today, "app")) ahead = d.plans.list(today, addDays(today, AHEAD_DAYS - 1));
    if (r.ratings.length) d.rateDishes(r.ratings, today, opts.by);
    if (r.newDishesPerWeek !== null) d.setNewDishesPerWeek(r.newDishesPerWeek);
    d.log(`read: ${JSON.stringify({ saved: r.saved, touches: r.touches, answered: r.answered, partly: r.partly, question: r.question, planQuestion: r.planQuestion })}`);
    d.log(`read changes: ${JSON.stringify(r.changes).slice(0, 6000)}`);
    const applied = fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.id ?? l.text);
    const base = { ok: true as const, saved: r.saved, question: r.question, changed: [] as string[], meals: [] as { date: string; slot: string }[], message: null as string | null, applied, trace };
    // The needs this message saved, changed or removed (the read's and the check's alike, new ones by their saved ids).
    const changedNeeds = changedNeedIds(known, household, r.changes);
    const toPlan = r.touches.length > 0 || changesAnything(r.changes, known);
    const talk: Talk = { asked: fresh.map((l) => `${l.who}: ${l.text}`), understood: r.saved, planQuestion: r.planQuestion, readQuestion: r.question };
    const tree = next.household.tree;
    /** `whole`: the whole plan is shown, so the Week page link goes with it (owner, 8 Dec); else no link. */
    const text = (title: string, meals: PlannedMeal[], words: { message: string; question: string | null }, whole: boolean) =>
      messageText({ title, meals, tree, words: words.message, question: words.question, link: whole ? d.link(mondayOf(today)) : null }).replace(/^\n+/, "");
    type Words = { message: string; question: string | null };
    let out = base;
    let lastWords: Words | null = null;
    let steps = 0;
    let changedAny = false;
    let rangeRan = false;
    /** What step 1 answered to a question about the plan: kept in the joined message, as later steps' words are made without it. */
    let answer = "";
    /** What a later step planned joins the turn's changed meals; its message stands until the turn's one message is made. */
    const absorb = (o: typeof base, p: { message: string; words: Words; planned: PlannedMeal[] }) => ({ ...o, message: p.message, question: o.question ?? p.words.question,
      changed: [...o.changed, ...p.planned.map(mealLine)], meals: [...o.meals, ...p.planned.map((m) => ({ date: m.date, slot: m.meal }))] });
    // Step 1, a touch change (or a question about the plan): fix the meals asked for, or answer from the whole plan.
    if ((toPlan || r.planQuestion) && ahead.length) {
      if (!toPlan) {
        // Only a question about the plan: shown with the answer, and given to its words, are only the meals it is about ("what's
        // for dinner tonight?": tonight's dinner), the whole plan only when it is about the plan or the week. "Why is this in the
        // plan?" is answered with where it came from (from the whole plan), never with the plan sent again.
        const all = planAhead(next, today);
        const shown = r.planWhy ? all : askedMeals(all, r.planMeals);
        const words = await replyWords(next, talk, [], shown, all, [], trace);
        out = { ...base, question: words.question, message: r.planWhy ? [words.message, words.question].filter(Boolean).join("\n\n") : text("", shown, words, wholePlanShown(shown, all)) };
        lastWords = words;
        answer = words.message;
      } else {
        const locked = lockedOf(ahead, today);
        const inRange = (t: Touch) => ahead.some((m) => mealKey(m) === mealKey(t)) && !locked.has(mealKey(t));
        // A one-meal ask ("curd rice for Aarav for dinner", no day said) changes that one meal: the next one ahead.
        const touches = oneMealTouches(fresh.filter((l) => l.who !== ASSISTANT).map((l) => l.text), r.touches.filter(inRange));
        if (touches.length < r.touches.filter(inRange).length) d.log(`one meal asked: only ${mealKey(touches[0])} is changed`);
        const targets: Target[] = touches.map((t) => ({ date: t.date, meal: t.meal, want: t.want }));
        // Shown after a change: only the changed meals (and those a question beside it names), the whole plan when most of it
        // changed or they asked to see it (changeShown); the words are given the same meals.
        const done = await planAndReply({ stored: next, range: ahead, start: today, targets, talk, trace, newPlan: false, shown: () => planAhead(next, today), changedNeeds,
          pick: (changed, all) => changeShown(all, changed, r) });
        if (!done.ok) { d.log(`plan after a message failed: ${done.code}`); keepQuestion(base.question, now); return base; }
        // What they asked stays on the meal (owner 8 Dec): a later plan of it keeps it, until they ask something else there.
        d.plans.saveAsked(touches.filter((t) => t.want).map((t) => ({ date: t.date, meal: t.meal, want: t.want! })), "app");
        const whole = done.changed.length > 0 || !!r.planQuestion;
        const message = whole || done.words.question ? text(done.changed.length ? "Updated the plan:" : "", done.shown, done.words, wholePlanShown(done.shown, planAhead(next, today))) : null;
        changedAny = done.changed.length > 0;
        out = { ...base, question: done.words.question, changed: done.changed.map(mealLine), meals: done.changed.map((m) => ({ date: m.date, slot: m.meal })), message };
        lastWords = done.words;
        if (r.planQuestion) answer = done.words.message;
      }
      steps++;
    }
    // Step 2: the days they asked for, only where nothing is planned yet.
    const asked = rangeAsked(r.planRange, today);
    // Days asked for during the setup questions are a quick answer: never the first plan, and the message offers to go on.
    const quick = !!asked && !!(await d.interviewOpen?.(d.households.load()));
    if (asked) {
      const planned = await rangeRun(asked.from, asked.days, { fillOnly: true, talk, quick });
      if (planned.ok) { steps++; rangeRan = true; lastWords = planned.words; out = absorb(out, planned); }
      else if (!steps && planned.code !== "nothing_to_fill") out = { ...out, message: planned.say };
    }
    // More than one step, or an asked range, is one message: the whole plan from today, in the last step's words (a question an
    // earlier step asked stays when the last has none).
    if ((steps > 1 || rangeRan) && lastWords) {
      const question = lastWords.question ?? out.question;
      // The whole plan from today goes with the link; a quick plan during the setup questions is no week plan and goes without.
      out = { ...out, question, message: text(changedAny ? "Updated the plan:" : "", planAhead(next, today), { message: [answer, lastWords.message].filter((w, n, all) => w && all.indexOf(w) === n).join("\n\n"), question }, !quick) };
    }
    if (quick && rangeRan && out.message) {
      out = { ...out, question: null, message: `${out.message}\n\n${SETUP_OFFER}` };
      offerSent();
    }
    // Only the question actually sent is kept, the read's own included.
    keepQuestion(out.question, now);
    return out;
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
  async function rangeRun(from: string, days: number, opts: { fillOnly?: boolean; talk?: Talk; first?: boolean; quick?: boolean; fromDinner?: boolean } = {}): Promise<(RangeResult & { ok: true; words: { message: string; question: string | null }; planned: PlannedMeal[] }) | Extract<RangeResult, { ok: false }>> {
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
    // A first plan made before 16:00 starts with today's dinner: the first day's earlier meals are already decided.
    const all = slotDays(stored.household.routine.meals, from, days).filter((t) => !locked.has(mealKey(t)) && !(opts.fillOnly && savedKeys.has(mealKey(t)))
      && !skippedMeals.has(t.meal.trim().toLowerCase()) && !(opts.fromDinner && t.date === from && !dinnerOrLater(stored.household.routine.meals, t.meal)));
    if (opts.fillOnly && !all.length) return { ok: false, code: "nothing_to_fill", say: "", trace };
    const off = all.filter((t) => t.off).map((t): PlannedMeal => ({ date: t.date, meal: t.meal, status: t.off!, dishes: [], plates: [] }));
    if (off.length) d.plans.save(off, "app");
    const targets: Target[] = all.filter((t) => !t.off).map(({ date, meal }) => ({ date, meal }));
    const talk: Talk = opts.talk ? { ...opts.talk, planQuestion: null } : { asked: [], understood: [], planQuestion: null, readQuestion: null };
    const done = await planAndReply({ stored, range: off.length ? d.plans.list(from, to) : range, start: from, targets, talk, trace, newPlan: true, changedNeeds: null,
      shown: () => inOrder(stored, d.plans.list(from, to)) });
    // The message is built only from what was saved: with no meal saved there is no plan to claim.
    const shown = done.ok ? done.shown : [];
    if (!done.ok || !shown.length) return { ok: false, code: done.ok ? "empty_plan" : done.code, say: PLAN_LATER, trace };
    // Only the setup's first plan is kept as it (loaded again: the reply may have stored its question since `stored` was read).
    if (opts.first) markFirst(from, to);
    // A quick plan during the setup questions asks nothing of its own: its message ends with the offer to go on.
    const words = opts.quick ? { ...done.words, question: null } : done.words;
    const message = messageText({ title: rangeTitle(from, to), meals: shown, tree: stored.household.tree, words: words.message, question: words.question,
      // A planned range is a week plan (the first, the weekly) and carries the Week page link; a quick plan during the setup
      // questions does not (owner, 8 Dec).
      link: opts.quick ? null : d.link(mondayOf(from)) });
    return { ok: true, from, to, message, trace, words, planned: done.changed };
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
  /** Plan some days. `first`: the setup's first plan (kept as setup.firstPlan). `quick`: asked for during the setup questions:
   *  its message ends with the offer to go on with them (SETUP_OFFER). `fromDinner`: the first day only from its dinner on. */
  async function planRange(from: string, days: number, opts?: { fillOnly?: boolean; first?: boolean; quick?: boolean; fromDinner?: boolean }): Promise<RangeResult> {
    const r = await rangeRun(from, days, opts);
    if (!r.ok) {
      // A first plan whose days were all planned already (a quick plan before it covered them) is still the first plan.
      if (opts?.first && r.code === "nothing_to_fill") markFirst(from, addDays(from, days - 1));
      return r;
    }
    if (opts?.quick) { offerSent(); return { ok: true, from: r.from, to: r.to, message: `${r.message}\n\n${SETUP_OFFER}`, trace: r.trace }; }
    keepQuestion(r.words.question, new Date().toISOString());
    return { ok: true, from: r.from, to: r.to, message: r.message, trace: r.trace };
  }

  // One change at a time for the household: a call that comes while another runs waits for it, then works on its result.
  let running: Promise<unknown> = Promise.resolve();
  const inTurn = <A extends unknown[], R>(f: (...a: A) => Promise<R>) => (...a: A): Promise<R> => {
    const next = running.then(() => f(...a));
    running = next.catch(() => undefined);
    return next;
  };
  return { message: inTurn(message), planRange: inTurn(planRange) };
}
export type Cycle = ReturnType<typeof cycle>;
