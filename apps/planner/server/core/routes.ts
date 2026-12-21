// The routes behind the Butler's three meal ops: status, tell and plan. Each is a
// thin door onto the cycle (cycle.ts) or the setup status (setup.ts); the answers keep the shapes the Butler's skill reads.
import type { Hono } from "hono";
import { PLAN_DAYS_MAX } from "../db/constants";
import { addDays, dayName, householdClock, todayStr, weekdayOf } from "../dates";
import { datesFrom } from "./calendar";
import { houseAppNames, isObject, namedApps, refuse, shoppingApps, writeRoutes, type Db } from "../family";
import { joinerFocus, setupFocus } from "../setupFocus";
import { joinerStep, nextJoinerState, readJoinerApps, type Who } from "./joinerSetup";
import { afterFirstPlan, FIRST_PLAN_ID, SAVED_LINE, type Cycle, type MessageResult } from "./cycle";
import { changedFact, hasFacts, shortFacts, type Facts, type PlanFacts, type Short } from "./facts";
import { FIRST_PLAN_CLOSE, firstPlanMessage, keptFacts } from "./keep";
import { linkLast } from "./render";
import { ASSISTANT, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import type { PlanStore } from "./planStore";
import { dayNumbers, MEASURES, plateNumbers, tracked, type Measure, type NumbersBook, type Portion } from "./nutrition";
import { plateDishes, plateKey, type PlateDishes } from "./plateDishes";
import { portionPeople } from "./numbers";
import { dishKey } from "./shapes";
import { namedTree, ownerName } from "./render";
import { askingIds, FIRST_PLAN_DAYS, firstPlanDay, firstPlanStart, householdFacts, interviewOpen, QUICK_PLAN_DAYS, setupStatus, type SetupStatus } from "./setup";
import { sendTo } from "./sendTo";
import { carriesGroceryAsk, namesShopApp, personOf, planningAdults, spouseReached } from "./grocery";
import { AFTER_PLAN, QUESTIONS } from "../setupQuestions";

/** What the Butler says when a read could not be made: nothing is lost, the next update reads it. */
/** Lines the app could not read yet: not taken, so whoever sent them (Flock's setup chat) sends them again. */
export const NOT_READ_STATUS = 503 as const;
export const NOT_READ_SAY = "Say in a few words that you'll come back to this shortly, then go on with the next question. Nothing is lost.";
/** A short day as one line of the plan's text before the first plan (live run 12, fix round 9: the reasons never reached the family). */
export const shortLine = (x: Short): string => `Still short for ${x.person}: ${x.what} ${x.have} of ${x.aim}.${x.why ? ` ${x.why}` : ""}`;
/** Each short day's line at the end of its own day in the view (review R9-1, R9-4): sending fewer whole days keeps the lines in
 *  step, and the view stays the one message. Days are matched by date (re-review 11 R11-1: by weekday alone, next Monday's
 *  shortfall went under this Monday): `dates` are the plan's shown days, in order; the view lists the first of them, one per day
 *  header (render.ts MAX_CHAT_DAYS: live run 13, nine dates against five headers placed nothing). When the headers do not line up
 *  with those first dates, nothing is placed. Placed entries are marked `in_view`; a day the view does not list (past its last
 *  header, no view, no dates) gets no line: the one plain fact a person (facts.ts shortFacts) covers it. */
export function withShortLines(view: string | null, short: readonly Short[], dates: readonly string[] = []): { view: string | null; short: (Short & { in_view?: true })[] } {
  if (!view || !short.length || !dates.length) return { view, short: [...short] };
  const parts = view.split("\n\n");
  const days = parts.map((p, i) => [p.split("\n")[0]!.trim(), i] as const).filter(([h]) => /^\*[A-Z][a-z]+day\*$/.test(h));
  const lined = days.length > 0 && days.length <= dates.length && days.every(([h], n) => h === `*${dayName(weekdayOf(dates[n]!))}*`);
  if (!lined) return { view, short: [...short] };
  const at = new Map(dates.slice(0, days.length).map((d, n) => [d, days[n]![1]]));
  const out = short.map((x) => {
    const i = at.get(x.date);
    if (i === undefined) return { ...x };
    parts[i] = `${parts[i]}\n${shortLine(x)}`;
    return { ...x, in_view: true as const };
  });
  return { view: parts.join("\n\n"), short: out };
}

/** How the Butler sends a plan's message (before the first plan). */
export const SEND_PLAN = "Send message to the family word for word as one message, only to the people in send_to; it holds the only link they need. Then end your turn.";
/** What the Butler writes for update_plan (owner, 21 Dec): plan_update only says a change is needed and carries none of its words. */
export const WRITE_CHANGE = "plan_update only says the plan needs a change: write the whole change yourself, from what the family said and what you said just before (who it is for, which meals, what it replaces or adds, in the family's words where you can), list each meal it names in `meals`, one entry per date and meal, and pass plan_update's own fields as they are";
/** In tell's answer when a plan update is owed (plan_update): the instruction itself, ahead of the focus, which may say something
 *  else. After the first plan (owner 19 Dec) update_plan answers facts, which the Butler answers in its own words. */
export const UPDATE_PLAN_NEXT = "Call planner_update_plan now (" + WRITE_CHANGE + "), in this same turn, before you reply; then answer the family from its answer as its `facts_say` says (`ok: false`: as its `facts_say` says too). Say nothing before it.";
/** With a message of tell's own (the grocery question held for this reply): it goes too, as written (journey 17 Dec: the Butler
 *  sent only "The plan already fits that." and the grocery question, kept as asked, never went). */
export const UPDATE_PLAN_NEXT_THEN = "Call planner_update_plan now (" + WRITE_CHANGE + "), in this same turn, before you reply; then answer the family from its answer as its `facts_say` says. This answer's own `message` is the Meal Planner's own question: it goes too, exactly as written, as its own message. Say nothing before update_plan answers.";
/** Before the first plan (a quick plan out during the setup questions), update_plan's message is still sent as written. */
export const UPDATE_PLAN_NEXT_AS_WRITTEN = "Call planner_update_plan now (" + WRITE_CHANGE + "), then send its message word for word. Say nothing before it.";
export const UPDATE_PLAN_NEXT_THEN_AS_WRITTEN = "Call planner_update_plan now (" + WRITE_CHANGE + "), then send its message word for word; then send this answer's own `message` too, word for word, as its own message after it. Say nothing of your own before them.";
/** What an answer's facts carry beyond the plan's (factsSay): each tracked person's day totals, a target still missed, and the
 *  changes that would lift it. */
export type FactsExtra = { numbers?: boolean; short?: boolean; choices?: boolean; nextPlan?: boolean };
export const factsExtra = (f: PlanFacts): FactsExtra => ({ ...(f.nutrition?.length ? { numbers: true } : {}), ...(f.still_short?.length ? { short: true } : {}),
  ...(f.still_short?.some((x) => x.in_the_way?.length) ? { choices: true } : {}), ...(f.next_plan?.length ? { nextPlan: true } : {}) });
/** After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): how the Butler answers `facts`.
 *  `withAsk`: the answer's `message` is the Meal Planner's own question (the grocery question), posted as written. `extra`: the
 *  nutrition facts it carries (owner 20 Dec: plain numbers; the plates and numbers stay on the Week page). */
export const factsSay = (withAsk: boolean, extra: FactsExtra = {}): string =>
  "`facts` is what the Meal Planner just did or found (`changed`: meals it changed; `meals`: the meals asked about, or the days ahead; " +
  "`rules`: their saved rules; `notes`: short facts; `failed`: why it could not; `sources`: who said each rule; `week_link`: the Week page). " +
  "Answer in your own words; short is fine (a small change can be one line saying it is done). Keep dish names, days and rule numbers exactly as given here. " +
  "List meals only as far as it helps or they asked; don't send the whole plan unless they asked to see it. " +
  "When the whole plan or the rest of the week is the subject (`week_link` is given), send the Week page link as [Week page](week_link). Only to the people in send_to." +
  // Fix round 5 (live 15 t11: a shared dish said as one person's, the boy left out).
  " A meal's `plates` is each person eating it and what is on their plate (a dish marked shared is on more than one plate, never one person's own): answer for everyone eating it unless they asked about one person." +
  // Fix round 5 (live 15 t8, t10, t11: a shortfall said before was said again).
  " A target someone falls short of that was said before and is not in `still_short` now is never said again." +
  (extra.numbers ? " `nutrition` is each tracked person's whole-day totals for each date in `meals` (every meal of that day): give a number only as given there, never one of your own." : "") +
  (extra.short ? " `still_short` is a target still missed: say its `fact` once, plainly, keeping its numbers and days; never per day, never as progress." +
    // Live 16 bug 3: with no choices given, the Butler made up a yes/no offer and then claimed what its "ok" did.
    " With no `in_the_way`, say this plan can't reach it and offer nothing: no change, dish or yes/no offer of your own." : "") +
  // Owner, 21 Dec (fix round 31): a fact only; how to put it to the family is the Butler's own.
  (extra.choices ? " Its `in_the_way` is what the planner would change if the family allowed it, with code's numbers; nothing changes unless they ask." : "") +
  (extra.nextPlan ? " `next_plan` is a like no meal this week fits: say plainly it is saved for the next plan, never that it is in this plan." : "") +
  (withAsk ? " `message` is the Meal Planner's own question, not part of these facts: it goes exactly as written, as its own message; never repeat or reword it in your answer." : "");
/** The planner's own question (the grocery question) when it rides with an answer after the first plan: alone in `message`. */
export const SEND_ASK = "Send message to the family exactly as written, as its own message, only to the people in send_to.";
/** Between the plan's answer and the planner's own question in one message: Flock posts `message` as one bubble. */
export const MESSAGE_GAP = "\n\n";
/** In tell's answer when they asked for something the Meal Planner does not have (owner, 15 Dec: "give nutrition info" was saved
 *  as a routine word and answered "The plan already fits that."). */
export const CANNOT_SAY = "They asked for something the Meal Planner does not have (cannot). Tell them plainly, in your own words and in one short line, that you can't give it yet, e.g. \"I can't book a table for you yet.\" Never say it is saved, done or coming.";

/** With `kept` in an answer (owner 18 Dec: "Planner should send to Butler and Butler can use its judgement to answer in its own
 *  words for these preferences"): what the Meal Planner just kept, as facts; the Butler acknowledges it in its own words, once.
 *  `opens`: the answer's message is the Butler's to send (update_plan's), so the acknowledgement may open it; a tell's message
 *  goes as the app's own message (Flock's own-message rule), so nothing is added to it. */
export const keptSay = (opens: boolean | "facts"): string => opens === "facts"
  // After the first plan (owner 19 Dec) there is no planner message to open: one reply of the Butler's covers `kept` and `facts`.
  ? "`kept` is what the Meal Planner just kept (`plan`: whether the plan ahead already fits it or was changed), for you only. " +
    "Acknowledge it in your own words, a few natural words with its scope when it has one (\"Okay, no onion for Rohan from now on.\", \"Sure, just this Friday.\"), " +
    "in the same reply as `facts` when there are any: never the word \"saved\", never the facts listed back, no question, never a separate message for it."
  : "`kept` is what the Meal Planner just kept (`plan`: whether the plan ahead already fits it or was changed), for you only. " +
  "With no `message`, reply with one short natural line in your own words that you have it, with its scope when it has one " +
  "(\"Okay, no onion for Rohan from now on.\", \"Sure, just this Friday.\"): never the word \"saved\", never the facts listed back, no question. " +
  (opens ? "With a `message`, it is the reply: you may open it with those few words, in the same message, never as a message of their own."
    : "With a `message`, it is the reply: never a separate message for `kept`.");

/** Before the first plan: what the planner kept, for the Butler only and never read back (setup skill), with no "Saved" (owner 18
 *  Dec: a line that only says something was kept is its facts). */
const savedOf = (f: Facts): string[] => [...new Set(f.saved.flatMap((l) => (SAVED_LINE.test(l) ? keptFacts(l) : [l])))];
/** Before the first plan: the plan's text, the planner's own message sent as written: the first plan with its close above the
 *  Week page link, then the planner's own questions (a quick plan's offer to go on with the setup questions). Each short day's
 *  line goes under its own day (withShortLines; `short` false: set_tracking's read-back informs only). */
function messageOf(f: Facts, short = true): string | null {
  const view = short ? withShortLines(f.view, f.still_short, f.viewDates).view : f.view;
  const first = f.ask.some((a) => a.id === FIRST_PLAN_ID);
  const plan = view ? firstPlanMessage(view, first, false) : first ? FIRST_PLAN_CLOSE : "";
  const text = [plan, ...f.ask.filter((a) => a.id !== FIRST_PLAN_ID).map((a) => a.text)].filter(Boolean).join("\n\n");
  return text ? linkLast(text) : null;
}
/** Before the first plan: what the Butler is told beside the message (notes, a target the text could not place), never sent as is. */
function preFactsOf(f: Facts, short = true): PlanFacts {
  const placed = short ? withShortLines(f.view, f.still_short, f.viewDates).short.filter((x) => !x.in_view) : f.still_short;
  const ss = shortFacts(placed);
  return { ...(f.notes.length ? { notes: f.notes } : {}), ...(f.failed ? { failed: f.failed } : {}), ...(ss.length ? { still_short: ss } : {}) };
}
/** After the first plan (owner 19 Dec): what happened as facts for the Butler's own words (facts.ts PlanFacts), never plan text.
 *  What it kept beyond `kept` (an option added, a dish's contents, tracking on) is a note; the open first plan's close too. */
export function planFactsOf(f: Facts): PlanFacts {
  const told = f.saved.filter((l) => !SAVED_LINE.test(l));
  const notes = [...new Set([...told, ...f.notes, ...(f.ask.some((a) => a.id === FIRST_PLAN_ID) ? [FIRST_PLAN_CLOSE] : [])])];
  const ss = shortFacts(f.still_short);
  const out: PlanFacts = { ...(f.changed.length ? { changed: f.changed.map(changedFact) } : {}), ...(f.meals?.length ? { meals: f.meals } : {}),
    ...(f.rules?.length ? { rules: f.rules } : {}), ...(notes.length ? { notes } : {}), ...(f.failed ? { failed: f.failed } : {}),
    ...(f.sources ? { sources: f.sources } : {}), ...(f.week_link ? { week_link: f.week_link } : {}), ...(f.nutrition?.length ? { nutrition: f.nutrition } : {}),
    ...(ss.length ? { still_short: ss } : {}), ...(f.next_plan?.length ? { next_plan: f.next_plan } : {}) };
  return out;
}
/** After the first plan, the planner's own questions are asked first by the Butler, in its words (`confirm`): the which-dish
 *  question, the nutrition follow-up and offer, which rule to remove. The first plan's close is a note. */
const asksOf = (f: Facts): string[] => f.ask.filter((a) => a.id !== FIRST_PLAN_ID).map((a) => a.text);

export type RouteDeps = {
  db: Db; cycle: Cycle; households: HouseholdStore; plans: PlanStore;
  household: () => Promise<unknown>; now: () => Date;
  /** The dish book's numbers, for the nutrition read. */
  numbers?: NumbersBook;
  /** The planner's paired agent as a caller (`agent:<id>`): the agent of the chat it is attached to; null when unpaired. */
  attached?: () => string | null;
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const NO_JOINER_ID = "a joiner's setup needs the person: Flock sends x-flock-person-id with x-flock-setup-role";
/** Who is asking, from the headers Flock sets itself (never the payload); the name is status's person. */
export function whoOf(c: { req: { header(name: string): string | undefined } }, person: unknown): Who {
  const h = (k: string) => c.req.header(k)?.trim() || null;
  const ps = h("x-flock-private-setup");
  return { personId: h("x-flock-person-id"), role: h("x-flock-setup-role") === "joiner" ? "joiner" : null,
    privateSetup: ps === "email" || ps === "whatsapp" ? ps : null, name: typeof person === "string" && person.trim() ? person.trim() : null };
}

/** tell's lines: Flock's `chat` first, then the Butler's `lines`, each line once (by id or words), the Butler's own as ASSISTANT.
 *  A line `from: "butler"` is the Butler's own note (owner, 15 Dec), whoever it names: ASSISTANT with `note`, read for context only.
 *  When Flock's chat is there it is the record of what the Butler really sent: the Butler's own lines in `lines` are left out
 *  (owner, 15 Dec: live 14 Dec the Butler passed on a follow-up as asked that never went out, and the next reply closed it). */
export function tellLines(b: Record<string, unknown>): ChatLine[] {
  const butler = str(b.butler);
  const isButler = (who: string) => who === "Butler" || (!!butler && who.toLowerCase() === butler.toLowerCase());
  const linesIn = (v: unknown): ChatLine[] => Array.isArray(v) ? v.filter(isObject).filter((l) => str(l.text)).map((l): ChatLine => ({
    ...(str(l.id) ? { id: str(l.id) } : {}), who: str(l.who) || "Family", text: str(l.text), ...(str(l.relation) ? { relation: str(l.relation) } : {}),
    ...(str(l.from).toLowerCase() === "butler" ? { note: true as const } : {}) })) : [];
  const chat = linesIn(b.chat).map(({ note: _, ...l }) => l);
  // A Butler's note (from: "butler") is never a chat line sent: it is kept even beside Flock's chat, as context only.
  const given = linesIn(b.lines).filter((l) => l.note || !chat.length || !isButler(l.who));
  const lines: ChatLine[] = [];
  for (const l of [...chat, ...given]) {
    // The same line twice: the same id, or the same words where one of the two has no id (review M6: in a group, two people's
    // "yes" with their own ids are two lines).
    if (!lines.some((x) => (l.id && x.id ? x.id === l.id : x.text === l.text))) lines.push(l);
  }
  return lines.map((l) => (l.note ? { ...(l.id ? { id: l.id } : {}), who: ASSISTANT, text: l.text, note: true as const } : isButler(l.who) ? { ...l, who: ASSISTANT } : l));
}

export function mountCoreRoutes(hono: Hono<any>, d: RouteDeps) {
  const write = writeRoutes(hono);

  const plannedDates = (): string[] => {
    const today = todayStr(householdClock(d.now()));
    return [...new Set(d.plans.list(addDays(today, -14), addDays(today, 30)).map((m) => m.date))];
  };
  /** `read`: a status read, which never asks what it does not keep as asked. The spouse the planner's own messages reach is
   *  asked by its routine, in its chat (grocery.ts spouseAskDue), never in a focus. */
  const status = async (stored: Stored = d.households.load(), person?: string, read = false): Promise<SetupStatus> => {
    const { connected, connections } = shoppingApps(d.db);
    const household = await d.household().catch(() => null);
    return setupStatus({ person, stored, facts: householdFacts(household), planned: plannedDates(), apps: { named: namedApps(d.db), connected, connections, names: houseAppNames(d.db) }, now: d.now(),
      spouseReached: spouseReached(stored, sendTo(household, stored.household), d.attached?.() ?? null), read });
  };

  /** The status, with what it hands out marked (closed by the family's next reply) and setup's end kept. */
  const statusNow = async (person?: string, read = false) => {
    const stored = d.households.load();
    const s = await status(stored, person, read);
    const handed = s.handOut.filter((id) => !(stored.setup.handedOut ?? []).includes(id));
    // Setup's end is kept once (doneAt: from the first plan on), and how it goes from here as told once (toldAt; null while
    // it is still to come).
    const done = s.stage === "done" && !stored.setup.doneAt;
    const told = !!s.tellsHow && !stored.setup.toldAt;
    const at = d.now().toISOString();
    // A setup question before the first plan keeps the ask it was handed out with: it closes only once that was sent.
    const askOf = (id: string): string | undefined => AFTER_PLAN.has(id) ? undefined : s.gaps.find((g) => g.id === id)?.ask ?? QUESTIONS.find((q) => q.id === id)?.ask;
    const asks = Object.fromEntries(handed.flatMap((id) => { const a = askOf(id); return a ? [[id, a]] : []; }));
    // Each question put to them now is marked as put (setup.asks[id].since, once until their reply counts it: cycle.ts
    // countAsks); a question no longer put to them is waiting for nothing.
    const putNow = askingIds(s);
    const counts: Record<string, { n: number; since?: string }> = {};
    for (const id of new Set([...Object.keys(stored.setup.asks ?? {}), ...putNow])) {
      const a = stored.setup.asks?.[id] ?? { n: 0 };
      if (putNow.includes(id)) counts[id] = { n: a.n, since: a.since ?? at };
      else if (a.n > 0) counts[id] = { n: a.n };
    }
    const marked = JSON.stringify(counts) !== JSON.stringify(stored.setup.asks ?? {});
    if (handed.length || done || told || marked) d.households.save({ ...stored, setup: { ...stored.setup, handedOut: [...(stored.setup.handedOut ?? []), ...handed],
      handedAt: { ...stored.setup.handedAt, ...Object.fromEntries(handed.map((id) => [id, at])) },
      handedAsk: { ...stored.setup.handedAsk, ...asks }, asks: counts,
      ...(done ? { doneAt: at } : {}), ...(done || told ? { toldAt: s.tellsHow ? at : null } : {}) } }, "app");
    return s;
  };

  /** The planner's own grocery question, when it is due (setup.ts groceryStep), with a tell's lines. It is kept as asked here
   *  only, never on a status read (Flock reads the status many times a turn: final review C1). The Butler already sent it
   *  (its line is among the tell's): kept as sent, not posted again, and a family line after it in the same tell answers it.
   *  A family line that names an app ("we order on Zepto"): never asked, and answered (final review I2). Answered, the home's
   *  connect offer is too: naming the apps was the yes to it. Otherwise it goes with this answer, last, and is kept as sent. */
  const groceryAsk = async (lines: readonly ChatLine[]): Promise<string | null> => {
    const stored = d.households.load();
    const due = (await status(stored)).groceryAsk;
    if (!due) return null;
    // The line that carries the question is the Butler's, whoever it is said to be (a per-person Butler's own name, `butler` not
    // passed: re-review N1); it lists the apps, so it never counts as naming one.
    const at = lines.findIndex((l) => carriesGroceryAsk(l.text));
    const family = (l: ChatLine) => l.who !== ASSISTANT && !carriesGroceryAsk(l.text);
    const named = lines.some((l, n) => family(l) && namesShopApp(l.text, at >= 0 && n > at));
    const answered = named || (at >= 0 && lines.slice(at + 1).some(family));
    d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...stored.setup.grocery, askedAt: d.now().toISOString() },
      ...(answered ? { answered: [...new Set([...stored.setup.answered, "apps", "connectLater"])] } : {}) } }, "app");
    return at >= 0 || named ? null : due;
  };

  /** tell's answer, as the Butler reads it: what was read, the question to ask first and the setup's fresh focus; before the
   *  first plan the plan's text as the planner's own message, after it what happened as facts (owner 19 Dec). Lines not read
   *  answer 503, so Flock keeps its setup chat lines and sends them again. */
  /** The writer's connect ask is never posted here: the focus has the Butler ask it, and the tell whose focus asks it keeps it
   *  as asked. */
  const answer = async (r: MessageResult, setupDone: boolean, household: unknown, lines: readonly ChatLine[]) => {
    // The grocery question goes with this answer, after the reply to what they said (the rest of the week and the Week page
    // message, on their OK to the first plan), never in its place (fix round 1: "khichdi sometimes on Sundays" was answered with
    // the grocery question alone). It is due only after the first plan (setup.ts groceryStep).
    const ask = r.ok ? await groceryAsk(lines) : null;
    const s = await statusNow();
    if (!r.ok) return { status: NOT_READ_STATUS, body: { not_read_yet: true, reason: NOT_READ_SAY, applied: [], ...setupFocus(s) } };
    // The connect ask is in the focus only. A tell is the Butler mid-turn, so it asks in this same reply: kept as asked now
    // (their next line with a Flock id answers it, in any chat: grocery.ts answerOffers), once in total. A status read never
    // carries the connect ask (only the grocery question, when no tell has sent it yet: the status route).
    const focus = setupFocus(s);
    if (s.step.do === "connect_own" && !s.step.asked && !s.step.replied) {
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
        offered: { ...cur.setup.grocery?.offered, [s.step.person]: d.now().toISOString() } } } }, "app");
    }
    const to = () => sendTo(household, d.households.load().household);
    // The read's question is asked first once setup is done (`confirm`); a this-time-or-every-week choice is a question with two
    // options. After the first plan the planner's own questions are asked first too.
    const confirm = [...(setupDone && r.question && !r.options ? [r.question] : []), ...(r.dynamic ? asksOf(r.facts) : [])];
    const choice = r.options ? { question: r.question, options: r.options } : {};
    const cannot = r.cannot?.length ? { cannot: r.cannot, cannot_say: CANNOT_SAY } : {};
    if (r.dynamic) {
      // After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): what happened as facts and no
      // plan text; the only message left is the planner's own grocery question, alone, posted as written (its sentence must come
      // back in the Butler's line to be kept as asked: groceryAsk above).
      const facts = planFactsOf(r.facts);
      const said = r.facts.said ?? [];
      return { body: { ok: true,
        // First, so it is read before the focus: owed meals are planned in this same turn (the live failure: the Butler answered
        // NO_REPLY on a stale focus and never called update_plan).
        ...(r.planUpdate ? { next: ask ? UPDATE_PLAN_NEXT_THEN : UPDATE_PLAN_NEXT } : {}),
        applied: r.applied, ...(said.length ? { saved: said } : {}), ...cannot,
        // What this message kept, as facts the Butler answers in its own words: with update_plan owed it comes with its answer.
        ...(r.facts.kept ? { kept: r.facts.kept, kept_say: keptSay("facts") } : {}),
        ...(hasFacts(facts) ? { facts, facts_say: factsSay(!!ask, factsExtra(facts)), send_to: to() } : {}),
        // That the plan needs a change (the Butler writes it for update_plan), with what update_plan's code needs; null when nothing.
        plan_update: r.planUpdate ?? null, confirm, ...choice,
        ...(ask ? { message: ask, post_message: true, send_to: to(), instructions: SEND_ASK } : {}), ...focus } };
    }
    // Before the first plan: the plan's text is the planner's own message, posted by Flock as written (post_message, owner 7 Dec),
    // with the planner's grocery question after it when due; what was kept is for the Butler only (`saved`, never read back).
    const text = messageOf(r.facts);
    const messages = [...(text ? [text] : []), ...(ask ? [ask] : [])];
    const pre = preFactsOf(r.facts);
    const saved = [...savedOf(r.facts), ...(r.facts.said ?? [])];
    return { body: { ok: true,
      ...(r.planUpdate ? { next: messages.length ? UPDATE_PLAN_NEXT_THEN_AS_WRITTEN : UPDATE_PLAN_NEXT_AS_WRITTEN } : {}),
      applied: r.applied, saved, ...cannot, ...(hasFacts(pre) ? { facts: pre, facts_say: factsSay(false, factsExtra(pre)) } : {}),
      plan_update: r.planUpdate ?? null, confirm, ...choice,
      // The plan's answer and the planner's own question go as one bubble, a blank line between them: Flock posts `message` as it
      // is, never split.
      ...(messages.length ? { message: messages.join(MESSAGE_GAP), ...(messages.length > 1 && ask ? { messages } : {}), post_message: true,
        send_to: to(), instructions: SEND_PLAN } : {}), ...focus } };
  };
  /** After the first plan: an answer's facts for the Butler's own words, and who it goes to. */
  const factsBody = (f: PlanFacts, household: unknown) => ({ facts: f, facts_say: factsSay(false, factsExtra(f)), send_to: sendTo(household, d.households.load().household) });

  // status: where the setup is and what to ask next.
  /** Flock's household for the person tabs' stage words, asked at most every 30 s (review M8): the page refetches the nutrition
   *  read on every portion tap, and ages rarely change. */
  let flockPeople: { at: number; got: Promise<unknown> } | null = null;
  const peopleNow = (): Promise<unknown> => {
    if (!flockPeople || d.now().getTime() - flockPeople.at > 30_000) flockPeople = { at: d.now().getTime(), got: d.household().catch(() => null) };
    return flockPeople.got;
  };
  /** The family's numbers for a range of days when tracking is on (read only): each person's day and each meal's plate, and the
   *  people of the house (named as the Week page names them; with tracking on, everyone is tracked) with the targets each stated,
   *  for the page's rings. Each plate also carries its dishes with the person's portions and numbers, their own dishes and whether
   *  it is packed (plateDishes.ts), and each person their life stage, for the page's person tabs. Tracking off: empty. */
  hono.get("/api/plan/nutrition", async (c) => {
    const date = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDays(v, 0) === v ? v : null);
    const from = date(c.req.query("from")), to = date(c.req.query("to"));
    if (!from || !to) return c.json({ ok: false, reason: "from and to must be dates as YYYY-MM-DD" }, 400);
    if (to < from || addDays(from, 92) < to) return c.json({ ok: false, reason: "to must be on or after from, within 92 days" }, 400);
    const numbers = d.numbers;
    const stored = d.households.load(), household = stored.household;
    const plan = d.plans.list(from, to);
    const plates = numbers ? plateNumbers(plan, household, (dish) => numbers.of(dish)) : [];
    const on = numbers ? tracked(household) : [];
    // The person tabs (owner, 16 Dec): each plate dish by dish with their portions, and each person's life stage for "Adult
    // portions assumed": Flock's age, else the stage the numbers read sized their portions for, else none (as the read-back).
    const byPlate = numbers && on.length ? plateDishes(plan, household, (dish) => numbers.of(dish)) : new Map<string, PlateDishes>();
    const stages = on.length ? portionPeople(household, householdFacts(await peopleNow())) : [];
    const stageOf = (id: string) => stages.find((x) => x.id === id)?.stage ?? on.find((p) => p.id === id)?.portions?.find((r) => r.by === "model" && r.stage)?.stage ?? null;
    const people = on.length ? namedTree(household.tree, ownerName(household.tree, stored.setup.chat)).filter((n) => n.kind === "person")
      .map((n) => { const t = on.find((p) => p.id === n.id); return { who: n.id, name: n.name, tracked: !!t, targets: t?.targets ?? [], stage: t ? stageOf(n.id) : null }; }) : [];
    return c.json({ days: dayNumbers(plates), people,
      plates: plates.map((p) => ({ ...p, ...(byPlate.get(plateKey(p.who, p.date, p.meal)) ?? { dishes: [], own: [], packed: false }) })) });
  });

  // portion { who, dish, count, unit? } (owner, 16 Dec: an edited portion "should become the default for next meals as well"):
  // with tracking on, one person's portion of a dish, kept as the family's row with no date and no meal, so every later meal with the dish
  // reads it. It takes the place of every row they had for the dish (the family's at a meal and the model's too), so no other row
  // is read first at any meal. No model call. `unit`: the dish's own when its numbers are read; else one of MEASURES, else none.
  // The answer's `was`: the rows for the dish it took the place of. `restore` (an Undo, live run 5): those rows sent back, put back
  // exactly as they were in place of the dish's rows now (none: the dish has no row again), with no count.
  write("/api/plan/portions", async (b, by) => {
    const who = str(b.who) || refuse("who is required: the person's id");
    const dish = str(b.dish) || refuse("dish is required: the dish's name");
    const mineFor = (r: Portion) => !r.extra && typeof r.dish === "string" && dishKey(r.dish) === dishKey(dish);
    if (b.restore !== undefined) {
      const back = Array.isArray(b.restore) ? b.restore as Portion[] : refuse("restore must be the list of rows `was` gave");
      if (!back.every((r) => r && typeof r === "object" && mineFor(r) && typeof r.count === "number" && r.count > 0 && (r.by === "model" || r.by === "family")))
        refuse("restore must be rows of this dish, as `was` gave them");
      const stored = d.households.load();
      const person = tracked(stored.household).find((p) => p.id === who) ?? refuse("a portion can be set only while nutrition tracking is on, for a person of the family");
      const tree = stored.household.tree.map((n) => (n.id === who ? { ...n, portions: [...(person.portions ?? []).filter((r) => !mineFor(r)), ...back] } : n));
      d.households.save({ ...stored, household: { ...stored.household, tree } }, by);
      return { body: { ok: true, who, restored: back } };
    }
    const count = b.count;
    // Any positive count (review I4: Undo sends back a ¾ the numbers read gave); the Week page's stepper steps by quarters of a katori, big bowl, glass or cup, halves of a piece, whole spoons.
    if (typeof count !== "number" || !Number.isFinite(count) || count <= 0 || count > 50) refuse("count must be above 0 and at most 50");
    if (b.unit !== undefined && b.unit !== null && !(MEASURES as readonly unknown[]).includes(b.unit)) refuse(`unit must be one of ${MEASURES.join(", ")}`);
    const stored = d.households.load();
    const person = tracked(stored.household).find((p) => p.id === who) ?? refuse("a portion can be set only while nutrition tracking is on, for a person of the family");
    const unit = (d.numbers?.of(dish)?.unit ?? (b.unit as Measure | null | undefined)) || undefined;
    const row: Portion = { dish, count: count as number, ...(unit ? { unit } : {}), by: "family" };
    const kept = (person.portions ?? []).filter((r) => !mineFor(r));
    const was = (person.portions ?? []).filter(mineFor);
    const tree = stored.household.tree.map((n) => (n.id === who ? { ...n, portions: [...kept, row] } : n));
    d.households.save({ ...stored, household: { ...stored.household, tree } }, by);
    return { body: { ok: true, who, portion: row, was } };
  });

  hono.post("/api/setup/status", async (c) => {
    const b = await c.req.json().catch(() => null) as { person?: unknown } | null;
    // A joiner (Flock's x-flock-setup-role: joiner) hears their own setup only; no role is the owner's, as before.
    const who = whoOf(c, b?.person);
    if (who.role === "joiner") {
      if (!who.personId) return c.json({ ok: false, reason: NO_JOINER_ID, code: "APP_REFUSED" }, 400);
      // Their name as Flock gives it (status's person) is kept, so a sign-in of theirs recorded later by name is theirs.
      const mine = d.households.joiners()[who.personId];
      if (who.name && mine?.name !== who.name) d.households.setJoiner(who.personId, { ...mine, name: who.name }, `person:${who.personId}`);
      return c.json(joinerFocus(joinerStep(d.households.joiners()[who.personId]), who.name));
    }
    const s = await statusNow(typeof b?.person === "string" ? b.person : undefined, true);
    // The planner's grocery question, read before any tell: its focus has the Butler send it word for word, and keeps saying so
    // on every read until a tell shows it went (groceryAsk above): a read never keeps it as asked (final review C1).
    return c.json(setupFocus(s));
  });

  // joiner_apps { apps?, connect_offered? }: a joiner's own grocery apps ([] for none or a skip), kept per person. Joiners
  // only; the household's apps (set_shopping_apps) never change. Answers the joiner's next step, as status does.
  write("/api/setup/joiner-apps", async (b, _by, c) => {
    const who = whoOf(c, b.person);
    if (who.role !== "joiner") refuse("joiner_apps is only for a person who just joined, in their own setup. For the household's apps use set_shopping_apps.");
    if (!who.personId) refuse(NO_JOINER_ID);
    const read = readJoinerApps(b);
    if (read.error) refuse(read.error);
    const next = nextJoinerState(d.households.joiners()[who.personId!], read);
    d.households.setJoiner(who.personId!, next, `person:${who.personId}`);
    // Their answer to the connect offer is the own-account ask's too, when they are one of the household's planning adults (a
    // spouse who joined): never asked again by the planner's own ask (spouseAskDue).
    const name = next.name;
    if (read.connectOffered !== undefined && name) {
      const stored = d.households.load();
      const adult = planningAdults(stored).find((a) => a.id === personOf(stored, name));
      const g = stored.setup.grocery ?? {};
      if (adult && !(g.declined ?? []).includes(adult.id))
        d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...g, declined: [...(g.declined ?? []), adult.id] } } }, `person:${who.personId}`);
    }
    return { body: { ok: true, apps: next.apps ?? [], ...(read.unknown.length ? { not_ours: read.unknown } : {}), ...joinerFocus(joinerStep(next), who.name ?? next.name ?? null) } };
  });

  // tell { lines?: [{ id?, text, who?, relation? }], chat?: [{ id, who, text, relation? }] }: everything the family says about food or the plan,
  // several lines read together. `chat` is Flock's own: the setup chat's lines since the last passed on, with Flock's ids
  // (its Butler's lines as "Butler"); the Butler's `lines` follow, a line already there by id or words kept once.
  write("/api/tell", async (b, by) => {
    const named = tellLines(b);
    if (!named.length) refuse("lines is required: [{ id?, text, who? }], what the family said, word for word");
    const household = await d.household().catch(() => null);
    const before = d.households.load().setup;
    // After the first plan nothing is asked as setup (owner, 17 Dec): a question of the read's is asked as in a finished home.
    const setupDone = !!before.doneAt || !!before.firstPlan;
    const r = await d.cycle.message(named, { by });
    return answer(r, setupDone, household, named);
  });

  /** A plan's answer. After the first plan (`dynamic`, owner 19 Dec) its meals and the Week page link as facts, its questions as
   *  `confirm`; before it, the plan's text, posted by Flock as written (post_message, owner 10 Dec: the Butler retyping it dropped a
   *  day's header line). Failing, why, as a fact (nothing retries it). */
  const range = async (from: string, days: number, opts?: { first?: boolean; quick?: boolean; fillOnly?: boolean; fromMinute?: number | null; dynamic?: boolean; replan?: boolean }) => {
    const household = await d.household().catch(() => null);
    const r = await d.cycle.planRange(from, days, opts);
    if (!r.ok) return { ok: false, reason: r.code, ...factsBody(opts?.dynamic ? planFactsOf(r.facts) : preFactsOf(r.facts), household) };
    if (opts?.dynamic) return { ok: true, from: r.from, to: r.to, ...factsBody(planFactsOf(r.facts), household), confirm: asksOf(r.facts) };
    const pre = preFactsOf(r.facts);
    // Never an empty message to send (review 2 M4): with no text, only the facts.
    const text = messageOf(r.facts);
    return { ok: true, from: r.from, to: r.to, ...(text ? { message: text, post_message: true, send_to: sendTo(household, d.households.load().household), instructions: SEND_PLAN } : {}),
      ...(hasFacts(pre) ? { facts: pre, facts_say: factsSay(false, factsExtra(pre)) } : {}) };
  };
  const dateOf = (v: unknown, what: string): string => {
    const s = str(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s ? s : refuse(`${what} must be a date as YYYY-MM-DD`);
  };
  const daysOf = (v: unknown, fallback: number): number => {
    if (v === undefined || v === null) return fallback;
    return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= PLAN_DAYS_MAX ? v : refuse(`days must be a whole number from 1 to ${PLAN_DAYS_MAX}`);
  };

  // plan { from?, days? } or { week_start?, replan? }: a whole week from its Monday, or some days; with neither, the setup's plan
  // (FIRST_PLAN_DAYS from its first day: firstPlanStart), whose days already planned are kept as they are.
  // While the setup questions are not done, a plan is a quick answer to what they asked (QUICK_PLAN_DAYS with no days given),
  // never the first plan, and its ask offers to go on with the questions. Once they are all asked, the first plan is
  // FIRST_PLAN_DAYS (owner, 10 Dec: 3 days), also when fewer days are asked for, and any later day they asked for: the days
  // already planned are kept. The rest of the setup week follows by tell once they OK it.
  // update_plan { change?, meals?, needs?, likes?, kept?, targets? }: re-plans for the change the Butler writes, with the meals it is
  // about, and tell's plan_update fields as they are (cycle.ts updatePlan). After the first plan it answers facts { ok, facts, facts_say, send_to, kept?, kept_say?,
  // confirm } (or { ok: false, facts: { failed }, facts_say }); before it { ok, message } (sent word for word) or { ok: false, say }.
  // { ok: true, nothing_owed: true } when there is nothing to plan.
  write("/api/update-plan", async (b) => {
    const body = (b ?? {}) as { meals?: unknown; change?: unknown; needs?: unknown; likes?: unknown; kept?: unknown; targets?: unknown };
    const raw = body.meals;
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) refuse("meals must be a list of { date, meal }");
    if (body.change !== undefined && body.change !== null && typeof body.change !== "string") refuse("change must be the family's words");
    const words = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
    const meals = Array.isArray(raw) ? raw.map((m) => {
      const x = (m ?? {}) as { date?: unknown; meal?: unknown; want?: unknown; remove?: unknown };
      const remove = words(x.remove);
      return { date: dateOf(x.date, "date"), meal: str(x.meal) || refuse("meal must be named"), ...(str(x.want) ? { want: str(x.want) } : {}),
        ...(remove.length ? { remove } : {}) };
    }) : [];
    // What tell's answer needs from it rides inside plan_update (review 2 I6): the needs changed, the likes the re-plan was forced
    // for, what was kept. Anything else in those fields is dropped.
    const likes = Array.isArray(body.likes) ? body.likes.flatMap((x) => {
      const l = (x ?? {}) as { id?: unknown; who?: unknown; text?: unknown };
      return str(l.id) && str(l.who) && str(l.text) ? [{ id: str(l.id), who: str(l.who), text: str(l.text) }] : [];
    }) : [];
    const r = await d.cycle.updatePlan({ change: typeof body.change === "string" ? body.change : null, meals, needs: words(body.needs), likes, kept: words(body.kept), targets: words(body.targets) });
    const household = await d.household().catch(() => null);
    const nothing = r.ok && r.nothing_owed ? { nothing_owed: true } : {};
    if (r.dynamic) {
      // After the first plan (owner 19 Dec): facts, never a message to send; a failure's reason is a fact too.
      if (!r.ok) return { body: { ok: false, ...factsBody({ failed: r.facts.failed }, household) } };
      const facts = planFactsOf(r.facts), confirm = asksOf(r.facts);
      return { body: { ok: true, ...nothing, ...(r.facts.kept ? { kept: r.facts.kept, kept_say: keptSay("facts") } : {}), ...(hasFacts(facts) ? factsBody(facts, household) : {}),
        ...(confirm.length ? { confirm } : {}) } };
    }
    if (!r.ok) return { body: { ok: false, say: r.facts.failed } };
    const pre = preFactsOf(r.facts);
    const text = messageOf(r.facts);
    return { body: { ok: true, ...nothing, ...(text ? { message: text } : {}), ...(r.facts.kept ? { kept: r.facts.kept, kept_say: keptSay(true) } : {}),
      ...(hasFacts(pre) ? { facts: pre, facts_say: factsSay(false, factsExtra(pre)) } : {}) } };
  });

  // set_tracking { on, who? } (round 4 C; owner 16 Dec: one family-level switch): nutrition tracking on or off for the whole
  // family (cycle.ts setTracking): no read, plan, score or search; turned on, one call for the plan's dish numbers and everyone's
  // portions with none. Before the first plan it answers { ok, saved, message } (on: everyone's portions read back, posted as
  // written); after it facts { ok, facts, facts_say, send_to } (on: whose portions were assumed, the day it shows with each
  // person's day totals and the Week page link).
  write("/api/tracking", async (b, by) => {
    const on = (b as { on?: unknown } | undefined)?.on;
    if (typeof on !== "boolean") refuse("on must be true or false");
    const sender = (b as { who?: unknown } | undefined)?.who;
    if (sender !== undefined && sender !== null && typeof sender !== "string") refuse("who must be the sender's name");
    const r = await d.cycle.setTracking(on as boolean, by, typeof sender === "string" ? sender : null);
    const household = await d.household().catch(() => null);
    if (r.dynamic) { const facts = planFactsOf(r.facts); return { body: { ok: r.ok, ...(hasFacts(facts) ? factsBody(facts, household) : {}) } }; }
    // Turning tracking on only informs (owner 16 Dec): no short line is put under a day of the read-back.
    const text = messageOf(r.facts, false), pre = preFactsOf(r.facts, false);
    return { body: { ok: r.ok, saved: savedOf(r.facts), ...(hasFacts(pre) ? { facts: pre, facts_say: factsSay(false, factsExtra(pre)) } : {}),
      ...(text ? { message: text, post_message: true, send_to: sendTo(household, d.households.load().household), instructions: SEND_PLAN } : {}) } };
  });

  write("/api/plan", async (b) => {
    const stored = d.households.load();
    const s = await status(stored);
    const quick = interviewOpen(stored, s);
    const first = !stored.setup.firstPlan && s.stage === "first_task";
    let from: string, days: number;
    if (b.week_start !== undefined) {
      from = dateOf(b.week_start, "week_start");
      if (weekdayOf(from) !== "Mon") refuse("week_start must be a Monday as YYYY-MM-DD");
      days = 7;
    } else {
      from = b.from === undefined ? firstPlanDay(d.now()) : dateOf(b.from, "from");
      days = daysOf(b.days, b.from === undefined ? (quick ? QUICK_PLAN_DAYS : FIRST_PLAN_DAYS) : 7);
    }
    if (first) {
      // The first plan covers FIRST_PLAN_DAYS from its first day, and any later day they asked for. It never starts earlier
      // (owner, 8 Dec): made before 16:00 it starts today at the first meal still FIRST_PLAN_LEAD_HOURS away (owner, 10 Dec);
      // from 16:00 on it starts tomorrow.
      const start1 = firstPlanStart(d.now(), d.households.load().household.routine.meals);
      const asked = b.week_start === undefined && b.from === undefined ? [] : [addDays(from, days - 1)];
      const end = [...asked, addDays(start1.day, FIRST_PLAN_DAYS - 1)].sort().pop()!;
      const span = Math.min(PLAN_DAYS_MAX, Math.round((Date.parse(end) - Date.parse(start1.day)) / 86_400_000) + 1);
      // The first plan is made in the setup chat: the Butler sends its message word for word. Nothing about groceries
      // goes with it: the grocery question waits for their OK or a change, or, with no reply, the next 9 am message (setup.ts groceryStep).
      return { body: await range(start1.day, span, { first: true, fillOnly: true, fromMinute: start1.fromMinute }) };
    }
    // After the first plan (owner 19 Dec) a plan asked for is answered as facts (its meals, the Week page link), never as text.
    const dynamic = afterFirstPlan(stored.setup) && !quick;
    // "Redo the week" (stage's way, owner 20 Dec: { week_start, replan: true }) plans the week again: every meal of it not locked
    // (past, edited on the page, today's too close to cook), days already planned too.
    if (b.week_start !== undefined && b.replan === true) return { body: await range(from, days, { quick, dynamic, replan: true }) };
    // A week or some days: only the days not planned yet, from the first open one; all planned, those days as they are (live 16:
    // "plan next week" went down the replan path and re-planned days already planned).
    const planned = new Set(plannedDates());
    const open = datesFrom(from, days).filter((x) => !planned.has(x));
    if (!open.length) {
      const to = addDays(from, days - 1);
      if (!dynamic) return { body: { ok: true, already_planned: true, from, to } };
      // Already planned: those days, as facts, for the Butler to answer from.
      return { body: { ok: true, already_planned: true, from, to, ...factsBody(planFactsOf(await d.cycle.planFacts(from, to)), await d.household().catch(() => null)) } };
    }
    return { body: await range(open[0]!, days - datesFrom(from, days).indexOf(open[0]!), { quick, dynamic, fillOnly: true }) };
  });
}
