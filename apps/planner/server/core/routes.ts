// The routes behind the Butler's three meal ops: status, tell and plan. Each is a
// thin door onto the cycle (cycle.ts) or the setup status (setup.ts); the answers keep the shapes the Butler's skill reads.
import type { Hono } from "hono";
import { PLAN_DAYS_MAX } from "../db/constants";
import { addDays, householdClock, todayStr, weekdayOf } from "../dates";
import { getHouse, houseAppNames, isObject, namedApps, refuse, shoppingApps, writeRoutes, type Db } from "../family";
import { joinerFocus, setupFocus } from "../setupFocus";
import { joinerStep, nextJoinerState, readJoinerApps, type Who } from "./joinerSetup";
import { afterFirstPlan, hasFacts, type Cycle, type MessageResult, type PlanFacts } from "./cycle";
import { datesFrom } from "./calendar";
import { ASSISTANT, type Asks, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import type { PlanStore } from "./planStore";
import { askingIds, FIRST_PLAN_DAYS, firstPlanDay, firstPlanStart, householdFacts, interviewOpen, QUICK_PLAN_DAYS, setupStatus, type SetupStatus } from "./setup";
import { sendTo } from "./sendTo";
import { carriesGroceryAsk, namesShopApp, personOf, planningAdults, spouseReached } from "./grocery";
import { AFTER_PLAN, QUESTIONS, SPECIAL_ID } from "../setupQuestions";

/** What the Butler says when a read could not be made: nothing is lost, the next update reads it. */
/** Lines the app could not read yet: not taken, so whoever sent them (Flock's setup chat) sends them again. */
export const NOT_READ_STATUS = 503 as const;
export const NOT_READ_SAY = "Say in a few words that you'll come back to this shortly, and ask nothing with it: what they just said may be the answer. Nothing is lost.";
/** How far back a saved plan says a home had one. */
const PLANNED_BACK_DAYS = 60;
/** How the Butler sends a plan's message. */
export const SEND_PLAN = "Send message to the family word for word as one message; it holds the only link they need. Then end your turn.";
/** In tell's answer when meals are owed (plan_update): the instruction itself, ahead of the focus, which may say something else.
 *  After the first plan (owner 19 Dec) update_plan answers facts, which the Butler answers in its own words. */
export const UPDATE_PLAN_NEXT = "Call planner_update_plan now with { meals } from plan_update, in this same turn, before you reply; then answer the family from its answer as its `facts_say` says (`ok: false`: as its `facts_say` says too). Say nothing before it.";
/** With a message of tell's own (the grocery question held for this reply): it goes too, as written (journey 17 Dec: the Butler
 *  sent only "The plan already fits that." and the grocery question, kept as asked, never went). */
export const UPDATE_PLAN_NEXT_THEN = "Call planner_update_plan now with { meals } from plan_update, in this same turn, before you reply; then answer the family from its answer as its `facts_say` says. This answer's own `message` is the Meal Planner's own question: it goes too, exactly as written, as its own message. Say nothing before update_plan answers.";
/** Before the first plan (a quick plan out during the setup questions), update_plan's message is still sent as written. */
export const UPDATE_PLAN_NEXT_AS_WRITTEN = "Call planner_update_plan now with { meals } from plan_update, then send its message word for word. Say nothing before it.";
export const UPDATE_PLAN_NEXT_THEN_AS_WRITTEN = "Call planner_update_plan now with { meals } from plan_update, then send its message word for word; then send this answer's own `message` too, word for word, as its own message after it. Say nothing of your own before them.";
/** After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): how the Butler answers `facts`.
 *  `withAsk`: the answer's `message` is the Meal Planner's own question (the grocery question), posted as written. */
export const factsSay = (withAsk: boolean): string =>
  "`facts` is what the Meal Planner just did or found (`changed`: meals it changed; `meals`: the meals asked about, or the days ahead; " +
  "`rules`: their saved rules; `notes`: short facts; `failed`: why it could not; `sources`: who said each rule; `week_link`: the Week page). " +
  "Answer in your own words; short is fine (a small change can be one line saying it is done). Keep dish names, days and rule numbers exactly as given here. " +
  "List meals only as far as it helps or they asked; don't send the whole plan unless they asked to see it. " +
  "When the whole plan or the rest of the week is the subject (`week_link` is given), send the Week page link as [Week page](week_link)." +
  (withAsk ? " `message` is the Meal Planner's own question, not part of these facts: it goes exactly as written, as its own message; never repeat or reword it in your answer." : "");
/** The planner's own question (the grocery question) when it rides with an answer after the first plan: alone in `message`. */
export const SEND_ASK = "Send message to the family exactly as written, as its own message.";
/** Between the plan's answer and the planner's own question in one message: Flock posts `message` as one bubble. */
export const MESSAGE_GAP = "\n\n";
/** In tell's answer when they asked for something the Meal Planner does not have (owner, 15 Dec: "give nutrition info" was saved
 *  as a routine word and answered "The plan already fits that."). */
export const CANNOT_SAY = "They asked for something the Meal Planner does not have (cannot). Tell them plainly, in your own words and in one short line, that you can't give it yet, e.g. \"I don't have exact nutrition info for these meals yet.\" Never say it is saved, done or coming.";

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

export type RouteDeps = {
  db: Db; cycle: Cycle; households: HouseholdStore; plans: PlanStore;
  household: () => Promise<unknown>; now: () => Date;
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
 *  When Flock's chat is there it is the record of what the Butler really sent: the Butler's own lines in `lines` are left out
 *  (owner, 15 Dec: live 14 Dec the Butler passed on a follow-up as asked that never went out, and the next reply closed it). */
export function tellLines(b: Record<string, unknown>): ChatLine[] {
  const butler = str(b.butler);
  const isButler = (who: string) => who === "Butler" || (!!butler && who.toLowerCase() === butler.toLowerCase());
  const linesIn = (v: unknown): ChatLine[] => Array.isArray(v) ? v.filter(isObject).filter((l) => str(l.text)).map((l): ChatLine => ({
    ...(str(l.id) ? { id: str(l.id) } : {}), who: str(l.who) || "Family", text: str(l.text), ...(str(l.relation) ? { relation: str(l.relation) } : {}) })) : [];
  const chat = linesIn(b.chat);
  const given = linesIn(b.lines).filter((l) => !chat.length || !isButler(l.who));
  const lines: ChatLine[] = [];
  for (const l of [...chat, ...given]) {
    if (!lines.some((x) => (!!l.id && x.id === l.id) || x.text === l.text)) lines.push(l);
  }
  return lines.map((l) => (isButler(l.who) ? { ...l, who: ASSISTANT } : l));
}

export function mountCoreRoutes(hono: Hono<any>, d: RouteDeps) {
  const write = writeRoutes(hono);

  /** The dates with a saved plan, far enough back to know a home had one. */
  const plannedDates = (): string[] => {
    const today = todayStr(householdClock(d.now()));
    return [...new Set(d.plans.list(addDays(today, -PLANNED_BACK_DAYS), addDays(today, 30)).map((m) => m.date))];
  };
  /** `read`: a status read, which never asks what it does not keep as asked. The spouse the planner's own messages reach is
   *  asked by its routine, in its chat (grocery.ts spouseAskDue), never in a focus. */
  const status = async (stored: Stored = d.households.load(), person?: string, read = false, mayAsk = false): Promise<SetupStatus> => {
    const { connected, connections } = shoppingApps(d.db);
    const household = await d.household().catch(() => null);
    return setupStatus({ person, stored, facts: householdFacts(household), planned: plannedDates(), apps: { named: namedApps(d.db), connected, connections, names: houseAppNames(d.db) }, now: d.now(),
      spouseReached: spouseReached(stored, sendTo(household, stored.household), d.attached?.() ?? null), read, mayAsk });
  };

  /** The status, with what it hands out marked (closed by the family's next reply) and setup's end kept. */
  const statusNow = async (person?: string, read = false, mayAsk = false) => {
    const stored = d.households.load();
    const s = await status(stored, person, read, mayAsk);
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
    const counts: Asks = {};
    for (const id of new Set([...Object.keys(stored.setup.asks ?? {}), ...putNow])) {
      const a = stored.setup.asks?.[id] ?? { n: 0 };
      if (putNow.includes(id)) counts[id] = { ...a, since: a.since ?? at };
      else if (a.n > 0 || a.late) { const { since: _since, ...kept } = a; counts[id] = kept; }
    }
    if (s.step.do === "confirm" && s.step.late) { const a = counts[SPECIAL_ID] ?? { n: 0 }; counts[SPECIAL_ID] = { ...a, late: (a.late ?? 0) + 1 }; }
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

  /** Today's morning message asked something of the planner's own (its time, groceries, refill reminders: each kept under the
   *  message's key, reminder.ts): their answer to it may still come. */
  const askedThisMorning = (): boolean => {
    const key = `${addDays(todayStr(householdClock(d.now())), 1)}:morning`, g = d.households.load().setup.grocery;
    return [getHouse(d.db).time_asked_at, g?.askedIn, g?.refillAskedIn, g?.reofferedAt].includes(key);
  };

  /** tell's answer, as the Butler reads it: what was read, the plan's message when meals changed, the question to ask first,
   *  and the setup's fresh focus. Lines not read answer 503, so Flock keeps its setup chat lines and sends them again. */
  /** The writer's connect ask is never posted here: the focus has the Butler ask it, and the tell whose focus asks it keeps it
   *  as asked. */
  const answer = async (r: MessageResult, setupDone: boolean, lines: readonly ChatLine[], toAgent: boolean) => {
    // The grocery question goes with this answer, after the reply to what they said (the rest of the week and the Week page
    // message, on their OK to the first plan), never in its place (fix round 1: "khichdi sometimes on Sundays" was answered with
    // the grocery question alone). It is due only after the first plan (setup.ts groceryStep).
    const ask = r.ok ? await groceryAsk(lines) : null;
    // Not read: no focus, whose question their words may just have answered.
    if (!r.ok) return { status: NOT_READ_STATUS, body: { not_read_yet: true, reason: NOT_READ_SAY, applied: [] } };
    // "Anything special?" left open after a plan goes only where nothing else is asked, now or by today's morning message.
    const s = await statusNow(undefined, false, toAgent && !ask && !r.question && !r.message && !r.then?.length && !r.planUpdate && !askedThisMorning());
    // The connect ask is in the focus only. A tell is the Butler mid-turn, so it asks in this same reply: kept as asked now
    // (their next line with a Flock id answers it, in any chat: grocery.ts answerOffers), once in total. A status read never
    // carries the connect ask (only the grocery question, when no tell has sent it yet: the status route).
    const focus = setupFocus(s);
    if (s.step.do === "connect_own" && !s.step.asked && !s.step.replied) {
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
        offered: { ...cur.setup.grocery?.offered, [s.step.person]: d.now().toISOString() } } } }, "app");
    }
    // After the first plan (owner 19 Dec: "After the first plan is made, everything is dynamic"): the cycle answers facts
    // (cycle.ts PlanFacts) and no plan text; the only message left is the planner's own grocery question, alone, posted as
    // written (its sentence must come back in the Butler's line to be kept as asked: groceryAsk above).
    const dynamic = r.facts !== undefined;
    const facts = hasFacts(r.facts) ? r.facts : null;
    const messages = dynamic ? (ask ? [ask] : []) : [...(r.message ? [r.message] : []), ...(r.then ?? []), ...(ask ? [ask] : [])];
    const several = !dynamic && messages.length > 1 && (!!r.then?.length || !!ask);
    return { body: { ok: true,
      // First, so it is read before the focus: owed meals are planned in this same turn (the live failure: the Butler answered
      // NO_REPLY on a stale focus and never called update_plan).
      ...(r.planUpdate ? { next: dynamic ? (messages.length ? UPDATE_PLAN_NEXT_THEN : UPDATE_PLAN_NEXT) : (messages.length ? UPDATE_PLAN_NEXT_THEN_AS_WRITTEN : UPDATE_PLAN_NEXT_AS_WRITTEN) } : {}),
      applied: r.applied, saved: r.saved, ...(r.ok && r.cannot?.length ? { cannot: r.cannot, cannot_say: CANNOT_SAY } : {}),
      // What this message kept, as facts the Butler answers in its own words (cycle.ts Kept): never before the first plan, and
      // with update_plan owed it comes with update_plan's answer instead.
      ...(r.kept ? { kept: r.kept, kept_say: keptSay(dynamic ? "facts" : false) } : {}),
      // What happened, as facts for the Butler's own words.
      ...(facts ? { facts, facts_say: factsSay(!!ask) } : {}),
      // What the plan still owes for what was saved (owed.ts): null, or the meals and what they are about; the Butler calls
      // update_plan next with those meals (owner, 10 Dec).
      plan_update: r.planUpdate ?? null, confirm: setupDone && r.question && !r.options ? [r.question] : [], changed: r.changed,
      // A request that did not say this time or every week: one question with two options, shown as a choice (spec call 2).
      ...(r.options ? { question: r.question, options: r.options } : {}),
      // post_message: Flock posts the message in the chat itself, as its own message, and tells the Butler it went, so the
      // setup's next question is a message of its own after it, never glued onto the answer (owner, 7 Dec). A Flock that
      // cannot post it leaves the message for the Butler to send as before.
      // The plan's answer and the planner's own question go as one bubble, a blank line between them: Flock posts `message`
      // as it is, never split.
      ...(messages.length ? { message: messages.join(MESSAGE_GAP), ...(r.ok && several ? { messages } : {}), post_message: true,
        instructions: dynamic ? SEND_ASK : SEND_PLAN } : {}), ...focus } };
  };

  // status: where the setup is and what to ask next.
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
    const before = d.households.load().setup;
    // After the first plan nothing is asked as setup (owner, 17 Dec): a question of the read's is asked as in a finished home.
    const setupDone = !!before.doneAt || !!before.firstPlan;
    const r = await d.cycle.message(named, { by });
    // The agent's own call has its `lines`; Flock's own pass at a turn's end has only the `chat`, and no agent reads its answer.
    return answer(r, setupDone, named, b.lines !== undefined);
  });

  /** After the first plan (owner 19 Dec): the answer is facts for the Butler's own words, never plan text to send. */
  const factsBody = (f: PlanFacts) => ({ facts: f, facts_say: factsSay(false) });
  const range = async (from: string, days: number, opts?: { first?: boolean; quick?: boolean; fillOnly?: boolean; fromMinute?: number | null; dynamic?: boolean }) => {
    const r = await d.cycle.planRange(from, days, opts);
    if (!r.ok) return opts?.dynamic ? { ok: false, reason: r.code, ...factsBody({ failed: r.say }) } : { ok: false, reason: r.code, say: r.say };
    // A plan asked for after the first plan: its meals and the Week page link, as facts (cycle.ts planRange dynamic).
    // Its one question (a clash of their own rules) is asked as tell's is: `confirm`.
    if (r.facts) return { ok: true, from: r.from, to: r.to, ...factsBody(r.facts), confirm: r.question ? [r.question] : [] };
    // post_message (owner, 10 Dec): Flock posts the plan word for word, as the tell's answer is; the Butler retyping it dropped
    // a day's header line.
    return { ok: true, from: r.from, to: r.to, message: r.message, post_message: true, instructions: SEND_PLAN };
  };
  const dateOf = (v: unknown, what: string): string => {
    const s = str(v);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && addDays(s, 0) === s ? s : refuse(`${what} must be a date as YYYY-MM-DD`);
  };
  const daysOf = (v: unknown, fallback: number): number => {
    if (v === undefined || v === null) return fallback;
    return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= PLAN_DAYS_MAX ? v : refuse(`days must be a whole number from 1 to ${PLAN_DAYS_MAX}`);
  };

  // plan { from?, days? } or { week_start? }: a whole week from its Monday, or some days; with neither, the setup's plan
  // (FIRST_PLAN_DAYS from its first day: firstPlanStart), whose days already planned are kept as they are.
  // While the setup questions are not done, a plan is a quick answer to what they asked (QUICK_PLAN_DAYS with no days given),
  // never the first plan, and its message offers to go on with the questions. Once they are all asked, the first plan is
  // FIRST_PLAN_DAYS (owner, 10 Dec: 3 days), also when fewer days are asked for, and any later day they asked for: the days
  // already planned are kept. The rest of the setup week follows by tell once they OK it.
  // update_plan { meals? }: re-plans what tell left owed (owed.ts) and answers { ok, message, changed }, the message sent word
  // for word; { ok: true, message: "", nothing_owed: true } when nothing is owed; { ok: false, say } when it could not (all
  // stays owed). meals (tell's plan_update.meals): only those owed meals; none given, everything owed.
  write("/api/update-plan", async (b) => {
    const raw = (b as { meals?: unknown } | undefined)?.meals;
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) refuse("meals must be a list of { date, meal }");
    const meals = Array.isArray(raw) ? raw.map((m) => ({ date: dateOf((m as { date?: unknown })?.date, "date"), meal: str((m as { meal?: unknown })?.meal) || refuse("meal must be named") })) : undefined;
    const done = await d.cycle.updatePlan(meals);
    // After the first plan (owner 19 Dec): facts, never a message to send; a failure's reason is a fact too.
    if (afterFirstPlan(d.households.load().setup)) {
      if (!done.ok) return { body: { ok: false, ...factsBody({ failed: done.say }) } };
      const { message: _m, facts, kept, ...rest } = done;
      return { body: { ...rest, ...(kept ? { kept, kept_say: keptSay("facts") } : {}), ...(hasFacts(facts) ? factsBody(facts) : {}) } };
    }
    return { body: done.ok && done.kept ? { ...done, kept_say: keptSay(true) } : done };
  });

  write("/api/plan", async (b) => {
    // The fallback: what tell left owed and update_plan never planned is planned before any plan is made or answered.
    if (d.households.load().setup.firstPlan) await d.cycle.updatePlan();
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
      // The first plan is made in the setup chat: Flock posts it as its own message (range: post_message). Nothing about groceries
      // goes with it: the grocery question waits for their OK or a change, or, with no reply, the next 9 am message (setup.ts groceryStep).
      return { body: await range(start1.day, span, { first: true, fillOnly: true, fromMinute: start1.fromMinute }) };
    }
    // After the first plan (owner 19 Dec) a plan asked for is answered as facts (its meals, the Week page link), never as text.
    const dynamic = afterFirstPlan(stored.setup) && !quick;
    if (b.week_start !== undefined) return { body: await range(from, days, { quick, dynamic }) };
    const planned = new Set(plannedDates());
    const open = datesFrom(from, days).filter((x) => !planned.has(x));
    if (!open.length) {
      const to = addDays(from, days - 1);
      if (!dynamic) return { body: { ok: true, already_planned: true, from, to, message: "" } };
      // Already planned: those days, as facts, for the Butler to answer from.
      return { body: { ok: true, already_planned: true, from, to, ...factsBody(d.cycle.planFacts(from, to)) } };
    }
    return { body: await range(open[0], days - datesFrom(from, days).indexOf(open[0]), { quick, dynamic }) };
  });
}
