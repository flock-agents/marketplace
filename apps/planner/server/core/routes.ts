// The routes behind the Butler's three meal ops: status, tell and plan. Each is a
// thin door onto the cycle (cycle.ts) or the setup status (setup.ts); the answers keep the shapes the Butler's skill reads.
import type { Hono } from "hono";
import { PLAN_DAYS_MAX } from "../db/constants";
import { addDays, dayName, householdClock, todayStr, weekdayOf } from "../dates";
import { houseAppNames, isObject, namedApps, refuse, shoppingApps, writeRoutes, type Db } from "../family";
import { GROCERY_ASKED, GROCERY_IN_ANSWER, joinerFocus, setupFocus } from "../setupFocus";
import { joinerStep, nextJoinerState, readJoinerApps, type Who } from "./joinerSetup";
import type { Cycle, MessageResult } from "./cycle";
import { shortFacts, type AskFact, type Facts, type Short } from "./facts";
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
/** In tell's answer with a plan_update: the instruction itself, ahead of the focus, which may say something else. */
/** Beside every answer's `view` (live run 11: the t6 view was never sent, and t2's "924 kcal" went out as "924 g kcal"). */
/** A short day as one line of the view (live run 12, fix round 9: the reasons never reached the family). */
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

export const VIEW_HOW = "Send view as its own message after your reply, to send_to only: copy it exactly as given, never retype, shorten or reformat it.";
export const UPDATE_PLAN_NEXT = "Call planner_update_plan now with plan_update as it is ({ change, meals }), before you reply: its answer says what changed. Reply once, after it.";
/** The grocery question's id in an answer's `ask` (grocery.ts GROCERY_ASK): asked as worded, since its words are matched when the
 *  Butler's line comes back (carriesGroceryAsk). */
export const GROCERY_ASK_ID = "grocery_apps";
/** In tell's answer when they asked for something the Meal Planner does not have (owner, 15 Dec: "give nutrition info" was saved
 *  as a routine word and answered "The plan already fits that."). */
export const CANNOT_SAY = "They asked for something the Meal Planner does not have (cannot). Tell them plainly, in your own words and in one short line, that you can't give it yet, e.g. \"I can't book a table for you yet.\" Never say it is saved, done or coming.";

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

  /** tell's answer, as the Butler reads it: what was read, its facts (facts.ts) and the plan's view, the question to ask first,
   *  and the setup's fresh focus. Lines not read answer 503, so Flock keeps its setup chat lines and sends them again. */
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
    const focus0 = setupFocus(s);
    // The grocery question goes in this answer's `ask` (round 4): the focus says to ask it now, not that it was asked already.
    const focus = ask ? { ...focus0, focus: focus0.focus.replace(GROCERY_ASKED, GROCERY_IN_ANSWER) } : focus0;
    if (s.step.do === "connect_own" && !s.step.asked && !s.step.replied) {
      const cur = d.households.load();
      d.households.save({ ...cur, setup: { ...cur.setup, grocery: { ...cur.setup.grocery,
        offered: { ...cur.setup.grocery?.offered, [s.step.person]: d.now().toISOString() } } } }, "app");
    }
    // The facts (round 4, owner 15 Dec): the Butler writes the reply from them and sends `view` unchanged; no `message` and no
    // post_message, so the reply is the Butler's whether or not Flock adds its send-word-for-word rule. The read's question
    // (asked first once setup is done) or a this-time-or-every-week choice leads `ask`; the grocery question, when due, ends it.
    const confirm = setupDone && r.question && !r.options ? [r.question] : [];
    const asks: AskFact[] = [...(r.options && r.question ? [{ id: "choice", text: r.question, options: [...r.options] }] : r.question ? [{ id: confirm.length ? "confirm" : "question", text: r.question }] : []),
      ...r.facts.ask, ...(ask ? [{ id: GROCERY_ASK_ID, text: ask, exact: true as const }] : [])];
    return { body: { ok: true,
      // First, so it is read before the focus: owed meals are planned in this same turn (the live failure: the Butler answered
      // NO_REPLY on a stale focus and never called update_plan).
      ...(r.planUpdate ? { next: UPDATE_PLAN_NEXT } : {}),
      applied: r.applied, ...factsBody({ ...r.facts, ask: asks }, household), ...(r.ok && r.cannot?.length ? { cannot: r.cannot, cannot_say: CANNOT_SAY } : {}),
      // What the plan still owes for what was saved (owed.ts): null, or the meals and what they are about; the Butler calls
      // update_plan next with those meals (owner, 10 Dec).
      plan_update: r.planUpdate ?? null, confirm,
      // A request that did not say this time or every week: one question with two options, shown as a choice (spec call 2).
      ...(r.options ? { question: r.question, options: r.options } : {}),
      ...focus } };
  };
  /** An answer's facts as the Butler reads them (facts.ts): `view` with `send_to` (only those people get it) when there is one. */
  /** `short`: the short days go into the view (fix round 9); never on set_tracking's portion read-back (turning tracking on only
   *  informs, owner 16 Dec). */
  /** still_short goes out as one plain fact a person and target (facts.ts shortFacts; owner, 19 Dec), never one a day. */
  const factsBody = (f: Facts, household: unknown, short = true) => { const shown = short ? withShortLines(f.view, f.still_short, f.viewDates) : { view: f.view, short: f.still_short }, view = shown.view; return ({ saved: f.saved, changed: f.changed, still_short: shortFacts(shown.short), ask: f.ask, view,
    ...(f.notes.length ? { notes: f.notes } : {}), ...(f.planned ? { planned: f.planned } : {}), ...(f.sources ? { sources: f.sources } : {}),
    ...(view ? { send_to: sendTo(household, d.households.load().household), view_how: VIEW_HOW } : {}) }); };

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

  const range = async (from: string, days: number, opts?: { first?: boolean; quick?: boolean; fillOnly?: boolean; fromMinute?: number | null }) => {
    const household = await d.household().catch(() => null);
    const r = await d.cycle.planRange(from, days, opts);
    if (!r.ok) return { ok: false, reason: r.code, ...factsBody(r.facts, household) };
    // The view is the Butler's to send unchanged (round 4): Flock no longer posts it (no post_message).
    return { ok: true, from: r.from, to: r.to, ...factsBody(r.facts, household) };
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
  // never the first plan, and its ask offers to go on with the questions. Once they are all asked, the first plan is
  // FIRST_PLAN_DAYS (owner, 10 Dec: 3 days), also when fewer days are asked for, and any later day they asked for: the days
  // already planned are kept. The rest of the setup week follows by tell once they OK it.
  // update_plan { change?, meals? } (tell's plan_update, as it is): re-plans for the change in the family's words, with the meals
  // they named (cycle.ts updatePlan), and answers its facts { ok, saved, changed, still_short, ask, view } (facts.ts);
  // { ok: true, nothing_owed: true } when there is nothing to plan; { ok: false, notes } when it could not.
  write("/api/update-plan", async (b) => {
    const body = (b ?? {}) as { meals?: unknown; change?: unknown };
    const raw = body.meals;
    if (raw !== undefined && raw !== null && !Array.isArray(raw)) refuse("meals must be a list of { date, meal }");
    if (body.change !== undefined && body.change !== null && typeof body.change !== "string") refuse("change must be the family's words");
    const words = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
    const meals = Array.isArray(raw) ? raw.map((m) => {
      const x = (m ?? {}) as { date?: unknown; meal?: unknown; want?: unknown; remove?: unknown; said?: unknown };
      const remove = words(x.remove);
      return { date: dateOf(x.date, "date"), meal: str(x.meal) || refuse("meal must be named"), ...(str(x.want) ? { want: str(x.want) } : {}),
        ...(remove.length ? { remove } : {}), ...(str(x.said) ? { said: str(x.said) } : {}) };
    }) : [];
    const r = await d.cycle.updatePlan({ change: typeof body.change === "string" ? body.change : null, meals });
    const household = r.facts.view ? await d.household().catch(() => null) : null;
    return { body: { ok: r.ok, ...(r.ok && r.nothing_owed ? { nothing_owed: true } : {}), ...factsBody(r.facts, household) } };
  });

  // set_tracking { on, who? } (round 4 C; owner 16 Dec: one family-level switch): nutrition tracking on or off for the whole
  // family (cycle.ts setTracking): no read, plan, score or search; turned on, one call for the plan's dish numbers and everyone's
  // portions with none. Answers facts: { ok, saved, changed: [], still_short, ask, view } (on: everyone's portions read back as
  // the view).
  write("/api/tracking", async (b, by) => {
    const on = (b as { on?: unknown } | undefined)?.on;
    if (typeof on !== "boolean") refuse("on must be true or false");
    const sender = (b as { who?: unknown } | undefined)?.who;
    if (sender !== undefined && sender !== null && typeof sender !== "string") refuse("who must be the sender's name");
    const r = await d.cycle.setTracking(on as boolean, by, typeof sender === "string" ? sender : null);
    const household = r.facts.view ? await d.household().catch(() => null) : null;
    return { body: { ok: r.ok, ...factsBody(r.facts, household, false) } };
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
      // The first plan is made in the setup chat: the Butler sends its view unchanged. Nothing about groceries
      // goes with it: the grocery question waits for their OK or a change, or, with no reply, the next 9 am message (setup.ts groceryStep).
      return { body: await range(start1.day, span, { first: true, fillOnly: true, fromMinute: start1.fromMinute }) };
    }
    // A week or some days plan only what is not planned yet (live run 6: "Plan next week" re-planned the days the setup had
    // planned). Planned days stay as they are; a change to them is the family's to ask, through tell.
    const body = await range(from, days, { quick, fillOnly: true });
    if ((body as { reason?: unknown }).reason === "nothing_to_fill") return { body: { ok: true, already_planned: true, from, to: addDays(from, days - 1), view: null } };
    return { body };
  });
}
