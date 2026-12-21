// The routes behind the Butler's three meal ops: status, tell and plan. Each is a
// thin door onto the cycle (cycle.ts) or the setup status (setup.ts); the answers keep the shapes the Butler's skill reads.
import type { Hono } from "hono";
import { PLAN_DAYS_MAX } from "../db/constants";
import { addDays, householdClock, todayStr, weekdayOf } from "../dates";
import { houseAppNames, isObject, namedApps, refuse, shoppingApps, writeRoutes, type Db } from "../family";
import { keepGiven } from "../questions";
import { joinerFocus, setupFocus } from "../setupFocus";
import { joinerStep, nextJoinerState, readJoinerApps, type Who } from "./joinerSetup";
import { hasFacts, NOTHING_TO_PLAN, NOTHING_TO_PLAN_FACT, PLAN_FAILED, type Cycle, type MessageResult, type PlanFacts } from "./cycle";
import { datesFrom } from "./calendar";
import { ASSISTANT, type Asks, type ChatLine, type HouseholdStore, type Stored } from "./householdStore";
import type { PlanStore } from "./planStore";
import { askingIds, FIRST_PLAN_DAYS, firstPlanDay, firstPlanStart, householdFacts, interviewOpen, QUICK_PLAN_DAYS, setupStatus, type SetupStatus } from "./setup";
import { sendTo } from "./sendTo";
import { namesShopApp, personOf, planningAdults, spouseReached } from "./grocery";
import { PLATE_NOTES_SAY, OPEN_QUESTIONS_SAY, SHARE_RULE } from "./shareRule";
import { AFTER_PLAN, CONNECT_OFFER, QUESTIONS, SPECIAL_ID } from "../setupQuestions";

/** What the Butler says when a read could not be made: nothing is lost, the next update reads it. */
/** Lines the app could not read yet: not taken, so whoever sent them (Flock's setup chat) sends them again. */
export const NOT_READ_STATUS = 503 as const;
export const NOT_READ_SAY = "Say in a few words that you'll come back to this shortly, and ask nothing with it: what they just said may be the answer. Nothing is lost.";
/** How far back a saved plan says a home had one. */
const PLANNED_BACK_DAYS = 60;
/** In tell's answer when meals are owed (plan_update): the instruction itself, ahead of the focus, which may say something else. */
export const UPDATE_PLAN_NEXT = "Call planner_update_plan now with { meals } from plan_update, in this same turn, before you reply; then answer the family from its answer (its `facts_say` says how, also when it is `ok: false`) and from this answer's own `facts` when it has any: they are given only here. Say nothing before it.";
/** How the agent answers from `facts`, in every answer of tell, update_plan and plan (owner, 21 Dec: the app informs, the agent
 *  decides what to share and how, if at all). */
export const FACTS_SAY = "`facts` is what the Meal Planner just did or found (`changed`: meals it changed; `meals`: a new plan, the meals asked about, or the days ahead; " + PLATE_NOTES_SAY + "; "
  + "`rules`: their saved rules; `notes`: short facts; `failed`: why it could not; `sources`: who said each rule; `week_link`: the Week page). "
  + "Short is fine (a small change can be one line saying it is done), and a question they asked is answered. List meals only as far as it helps or they asked, not the whole plan each time; "
  + "but when `open_questions` has first_plan and `meals` is given, they have not seen that plan yet and can only check it when they see all of it. "
  + "When the whole plan or the rest of the week is the subject (`week_link` is given), send the Week page as [Week page](week_link). "
  + OPEN_QUESTIONS_SAY + SHARE_RULE;
/** In tell's answer when they asked for something the Meal Planner does not have (owner, 15 Dec: "give nutrition info" was saved
 *  as a routine word and answered "The plan already fits that."). */
export const CANNOT_SAY = "They asked for something the Meal Planner does not have (cannot). Tell them plainly, in your own words and in one short line, that you can't give it yet, e.g. \"I don't have exact nutrition info for these meals yet.\" Never say it is saved, done or coming.";

/** With `kept` in an answer (owner 18 Dec: "Planner should send to Butler and Butler can use its judgement to answer in its own
 *  words for these preferences"): what the Meal Planner just kept, as facts; the agent acknowledges it in its own words, once. */
export const KEPT_SAY = "`kept` is what the Meal Planner just kept (`plan`: whether the plan ahead already fits it or was changed), for you only. "
  + "Acknowledge it in your own words, a few natural words with its scope when it has one (\"Okay, no onion for Rohan from now on.\", \"Sure, just this Friday.\"), "
  + "in the same reply as `facts` when there are any: never the word \"saved\", never the facts listed back, no question, never a separate message for it.";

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
  const flockHousehold = (): Promise<unknown> => d.household().catch(() => null);
  /** `read`: a status read, which never asks what it does not keep as asked. The spouse the planner's own messages reach is
   *  asked by its routine, in its chat (grocery.ts spouseAskDue), never in a focus. */
  const statusOf = (stored: Stored, household: unknown, person?: string, o: { read?: boolean; asking?: boolean; mayAsk?: boolean } = {}): SetupStatus => {
    const { connected, connections } = shoppingApps(d.db);
    return setupStatus({ person, stored, facts: householdFacts(household), planned: plannedDates(), apps: { named: namedApps(d.db), connected, connections, names: houseAppNames(d.db) }, now: d.now(),
      spouseReached: spouseReached(stored, sendTo(household, stored.household), d.attached?.() ?? null), ...o });
  };

  /** The status, with what it hands out marked (closed by the family's next reply) and setup's end kept. */
  const statusNow = async (person?: string, o: { read?: boolean; asking?: boolean; mayAsk?: boolean } = {}) => {
    // Flock's answer first: what is saved below is what was just loaded, or a need another tell saved while waiting is lost.
    const household = await flockHousehold();
    const stored = d.households.load();
    const s = statusOf(stored, household, person, o);
    const handed = s.handOut.filter((id) => !(stored.setup.handedOut ?? []).includes(id));
    // Setup's end is kept once (doneAt: from the first plan on), and how it goes from here as told once (toldAt; null while
    // it is still to come).
    const done = s.stage === "done" && !stored.setup.doneAt;
    const told = !!s.tellsHow && !stored.setup.toldAt;
    const at = d.now().toISOString();
    // What was to be found out is kept with it: the read is given it, and says when it was asked. The grocery question's ids are
    // handed out only once it was asked (question_asked).
    const askOf = (id: string): string | undefined => AFTER_PLAN.has(id) ? (s.step.do === "connect_apps" ? CONNECT_OFFER : undefined) : s.gaps.find((g) => g.id === id)?.ask ?? QUESTIONS.find((q) => q.id === id)?.ask;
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

  /** They named a grocery app before the grocery question was asked ("we order on Zepto"): it is answered, and the home's connect
   *  offer with it (naming the apps was the yes), so it is never asked (final review I2). */
  const answeredByNaming = async (lines: readonly ChatLine[]): Promise<void> => {
    if (!lines.some((l) => l.who !== ASSISTANT && namesShopApp(l.text))) return;
    const household = await flockHousehold();
    const stored = d.households.load();
    if (!statusOf(stored, household).groceryDue) return;
    d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...stored.setup.grocery, askedAt: d.now().toISOString() },
      answered: [...new Set([...stored.setup.answered, "apps", "connectLater"])] } }, "app");
  };

  const factsBody = (f: PlanFacts) => (hasFacts(f) ? { facts: f, facts_say: FACTS_SAY } : {});

  /** A question of the planner's own was given today, with the morning message or in an answer: their reply may still come. */
  const askedToday = (): boolean => {
    const today = todayStr(householdClock(d.now()));
    return Object.values(d.households.load().setup.given ?? {}).some((g) => g.days.includes(today));
  };

  /** tell's answer, as the agent reads it: what was read, what it did or found as facts, and the setup's fresh focus. Lines not
   *  read answer 503, so Flock keeps its setup chat lines and sends them again. The planner's own questions after the
   *  first plan are in the focus. */
  const answer = async (r: MessageResult, setupDone: boolean, lines: readonly ChatLine[], toAgent: boolean) => {
    // The grocery question goes in the focus of this answer, beside the reply to what they said, never in its place, and never
    // beside another question of this answer (the changed first plan, a clash): then it goes with the next one.
    if (r.ok) await answeredByNaming(lines);
    const asking = r.ok && (!!r.facts.open_questions?.length || (setupDone && !!r.question));
    // Not read: no focus, whose question their words may just have answered.
    if (!r.ok) return { status: NOT_READ_STATUS, body: { not_read_yet: true, reason: NOT_READ_SAY, applied: [] } };
    // "Anything special?" left open after a plan goes only where nothing else is asked, now or by today's morning message.
    const s = await statusNow(undefined, { asking, mayAsk: toAgent && !asking && !r.question && !r.planUpdate && !askedToday() });
    const focus = setupFocus(s);
    // The writer's own-account question is given, not asked, until question_asked or the read of their reply says so.
    if (s.step.do === "connect_own" && !s.step.asked && !s.step.replied) keepGiven(d.households, [s.step.question], todayStr(householdClock(d.now())));
    return { body: { ok: true,
      // First, so it is read before the focus: owed meals are planned in this same turn (the live failure: the Butler answered
      // NO_REPLY on a stale focus and never called update_plan).
      ...(r.planUpdate ? { next: UPDATE_PLAN_NEXT } : {}),
      applied: r.applied, saved: r.saved, ...(r.cannot?.length ? { cannot: r.cannot, cannot_say: CANNOT_SAY } : {}),
      // What this message kept, as facts (cycle.ts Kept): never before the first plan, and with update_plan owed it comes with
      // update_plan's answer instead.
      ...(r.kept ? { kept: r.kept, kept_say: KEPT_SAY } : {}),
      ...factsBody(r.facts),
      // What the plan still owes for what was saved (owed.ts): null, or the meals and what they are about; the Butler calls
      // update_plan next with those meals (owner, 10 Dec).
      plan_update: r.planUpdate ?? null, confirm: setupDone && r.question && !r.options ? [r.question] : [], changed: r.changed,
      // A request that did not say this time or every week: one question with two options, shown as a choice (spec call 2).
      ...(r.options ? { question: r.question, options: r.options } : {}), ...focus } };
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
    return c.json(setupFocus(await statusNow(typeof b?.person === "string" ? b.person : undefined, { read: true })));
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

  const range = async (from: string, days: number, opts?: { first?: boolean; quick?: boolean; fillOnly?: boolean; fromMinute?: number | null }) => {
    const r = await d.cycle.planRange(from, days, opts);
    if (!r.ok) return { ok: false, reason: r.code, ...factsBody(r.code === NOTHING_TO_PLAN ? { notes: [NOTHING_TO_PLAN_FACT] } : { failed: PLAN_FAILED }) };
    // Its one question (a clash of their own rules) is asked as tell's is: `confirm`.
    return { ok: true, from: r.from, to: r.to, ...factsBody(r.facts), confirm: r.question ? [r.question] : [] };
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
  // never the first plan, and comes with whether to go on with the questions. Once they are all asked, the first plan is
  // FIRST_PLAN_DAYS (owner, 10 Dec: 3 days), also when fewer days are asked for, and any later day they asked for: the days
  // already planned are kept. The rest of the setup week follows by tell once they OK it.
  // update_plan { meals? }: re-plans what tell left owed (owed.ts) and answers { ok, changed, facts, kept? }; { ok: true,
  // nothing_owed: true } when nothing is owed; { ok: false, facts: { failed } } when it could not (all stays owed). meals (tell's plan_update.meals): only those owed meals; none given, everything owed.
  write("/api/update-plan", async (b) => {
    const raw = (b as { meals?: unknown } | undefined)?.meals;
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) refuse("meals must be a list of { date, meal }");
    const meals = Array.isArray(raw) ? raw.map((m) => ({ date: dateOf((m as { date?: unknown })?.date, "date"), meal: str((m as { meal?: unknown })?.meal) || refuse("meal must be named") })) : undefined;
    const done = await d.cycle.updatePlan(meals);
    if (!done.ok) return { body: { ok: false, ...factsBody(done.facts) } };
    const { facts, kept, ...rest } = done;
    return { body: { ...rest, ...(kept ? { kept, kept_say: KEPT_SAY } : {}), ...factsBody(facts ?? {}) } };
  });

  write("/api/plan", async (b) => {
    // The fallback: what tell left owed and update_plan never planned is planned before any plan is made or answered.
    if (d.households.load().setup.firstPlan) await d.cycle.updatePlan();
    const household = await flockHousehold();
    const stored = d.households.load();
    const s = statusOf(stored, household);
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
      // Nothing about groceries goes with the first plan: the grocery question waits for their OK or a change, or, with no reply, the next 9 am message (setup.ts groceryStep).
      return { body: await range(start1.day, span, { first: true, fillOnly: true, fromMinute: start1.fromMinute }) };
    }
    if (b.week_start !== undefined) return { body: await range(from, days, { quick }) };
    const planned = new Set(plannedDates());
    const open = datesFrom(from, days).filter((x) => !planned.has(x));
    if (!open.length) {
      const to = addDays(from, days - 1);
      // Already planned: those days, as facts, for the Butler to answer from.
      return { body: { ok: true, already_planned: true, from, to, ...factsBody(d.cycle.planFacts(from, to)) } };
    }
    return { body: await range(open[0], days - datesFrom(from, days).indexOf(open[0]), { quick }) };
  });
}
