// The planner's own questions in the morning message, one place for all of them (dailyFacts.ts OpenQuestion): whether to help with
// groceries, refill reminders, the spouse's own account, the connect offer, the message's time. A message carries at most one, the
// most useful first, so a plain yes has one thing to answer. The agent decides whether to ask it (owner, 21 Dec), so being given is
// not being asked: question_asked keeps a question as asked, or their reply, once the read of it says it answers the question. Until
// then it comes again, on MAX_ASKS mornings at most; then it is let go and the next one comes.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { house } from "./db/schema";
import { householdClock, mondayOf, todayStr } from "./dates";
import { getHouse, houseAppNames, namedApps, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import type { OpenQuestion } from "./dailyFacts";
import { adultOf, GROCERY_QUESTION, planningAdults, spouseAskDue, type GroceryState } from "./core/grocery";
import type { ChatLine, HouseholdStore, SetupState, Stored } from "./core/householdStore";
import { sendTo } from "./core/sendTo";
import { givenOut, groceryMorningDue, groceryToCome, setupTold } from "./core/setup";
import { connectQuestionDue, CONNECT_QUESTION, timeQuestion } from "./reminderAsks";
import { refillQuestion } from "./refill";

/** A morning's question, with the week page when it is about the first plan's week. */
export type DueQuestion = { question: OpenQuestion; week_link?: string };

/** The question to the spouse about their own account (grocery.ts spouseAskDue), only where the spouse has written: the chat of the
 *  agent the planner is attached to (`attached`). `facts`: Flock's household, who is in it. Null when not due. */
export const spouseQuestion = (db: Db, stored: Stored, facts: unknown, attached: string | null): OpenQuestion | null =>
  spouseAskDue(stored, shoppingApps(db).connections, namedApps(db), sendTo(facts, stored.household), attached, houseAppNames(db));

/** The one question of this morning, or null; one given on enough mornings and never marked as asked is let go (setup.ts givenOut),
 *  and the next goes. `own`: the spouse's (spouseQuestion). `alone`: the message is about nothing else; then only a question worth a
 *  message of its own goes, never the connect offer or the message's time. `today`: its run day. */
export function dueQuestion(db: Db, stored: Stored, o: { today: string; own: OpenQuestion | null; alone: boolean; morningTime: string; link?: (weekStart: string) => string }): DueQuestion | null {
  const { setup } = stored, shop = shoppingApps(db);
  if (setup.firstPlan && groceryMorningDue(setup, { named: namedApps(db), connected: shop.connected, connections: shop.connections }, o.today))
    return { question: GROCERY_QUESTION, ...(o.link ? { week_link: o.link(mondayOf(setup.firstPlan.from)) } : {}) };
  const worthAlone = [refillQuestion(db, stored), o.own];
  const beside = o.alone ? [] : [connectQuestionDue(stored, shop, o.today) ? CONNECT_QUESTION : null, getHouse(db).time_asked_at ? null : timeQuestion(o.morningTime)];
  const question = [...worthAlone, ...beside].find((q) => q && !givenOut(setup, q.id, o.today));
  return question ? { question } : null;
}

/** The question a morning message was given with: that morning counts once, however often its message is built. */
export function keepGiven(households: HouseholdStore, questions: readonly OpenQuestion[] | undefined, day: string): void {
  const stored = households.load(), given = stored.setup.given ?? {};
  const fresh = (questions ?? []).filter((q) => !given[q.id]?.days.includes(day));
  if (!fresh.length) return;
  households.save({ ...stored, setup: { ...stored.setup, given: { ...given,
    ...Object.fromEntries(fresh.map((q) => [q.id, { days: [...(given[q.id]?.days ?? []), day] }])) } } }, "app");
}

/** One question's own state: may a reply still answer it (`waits`), whose reply does when it is one person's question (`from`),
 *  and what being asked and being answered keep. */
type Kept = { about: string; waits: (stored: Stored) => boolean; from?: (stored: Stored, lines: readonly ChatLine[]) => boolean; asked: (stored: Stored, at: string) => SetupState; answered?: (stored: Stored, at: string) => SetupState };
const inGrocery = (setup: SetupState, set: (g: GroceryState) => GroceryState): SetupState => ({ ...setup, grocery: set(setup.grocery ?? {}) });
const wasGiven = (stored: Stored, id: string): boolean => !!stored.setup.given?.[id];
const GROCERY_IDS = ["apps", "connectLater"];
const TIME_ID = timeQuestion(null).id;
const kept = (db: Db): Record<string, Kept> => ({
  // Handed out too, so a reply after it that answers it closes it, and the home's connect offer with it (cycle.ts closeHandedOut).
  [GROCERY_QUESTION.id]: { about: GROCERY_QUESTION.find_out,
    waits: ({ setup }) => ![...setup.answered, ...setup.skipped].includes("apps") && !namedApps(db).length && !shoppingApps(db).connected.length
      && (!!setup.grocery?.askedAt || !!setup.given?.[GROCERY_QUESTION.id] || (!setupTold(setup) && !!(setup.settledAt || setup.firstPlan?.changed))),
    asked: ({ setup }, at) => (setup.grocery?.askedAt ? setup : { ...inGrocery(setup, (g) => ({ ...g, askedAt: at })),
      handedOut: [...new Set([...(setup.handedOut ?? []), ...GROCERY_IDS])], handedAt: { ...setup.handedAt, apps: at, connectLater: at } }),
    answered: ({ setup }, at) => ({ ...inGrocery(setup, (g) => ({ ...g, askedAt: g.askedAt ?? at })), answered: [...new Set([...setup.answered, ...GROCERY_IDS])],
      handedOut: (setup.handedOut ?? []).filter((id) => !GROCERY_IDS.includes(id)) }) },
  // Their yes or no itself is set_refill_reminders'.
  refill_reminders: { about: "whether they want to be reminded when things might be running out",
    waits: (s) => wasGiven(s, "refill_reminders") && !s.setup.grocery?.refillAskedAt && s.setup.grocery?.refill === undefined,
    asked: ({ setup }, at) => inGrocery(setup, (g) => ({ ...g, refillAskDue: false, refillAskedAt: g.refillAskedAt ?? at })) },
  // The spouse's reply is kept, still open, so a yes connects in this same turn (grocery.ts answerOffers).
  own_account: { about: "from the owner's spouse: whether to connect a grocery account of their own",
    waits: (s) => { const spouse = planningAdults(s)[1], g = s.setup.grocery; return !!spouse && wasGiven(s, "own_account") && !g?.replied?.[spouse.id] && !(g?.declined ?? []).includes(spouse.id); },
    from: (s, lines) => { const spouse = planningAdults(s)[1]; return lines.some((l) => adultOf(s, { name: l.who, relation: l.relation })?.id === spouse?.id); },
    asked: (stored, at) => {
      const spouse = planningAdults(stored)[1];
      return spouse ? inGrocery(stored.setup, (g) => ({ ...g, offered: { ...g.offered, [spouse.id]: g.offered?.[spouse.id] ?? at } })) : stored.setup;
    },
    answered: (stored, at) => {
      const spouse = planningAdults(stored)[1];
      if (!spouse || stored.setup.grocery?.replied?.[spouse.id]) return stored.setup;
      const { [spouse.id]: _asked, ...offered } = stored.setup.grocery?.offered ?? {};
      return inGrocery(stored.setup, (g) => ({ ...g, offered, replied: { ...g.replied, [spouse.id]: at } }));
    } },
  [CONNECT_QUESTION.id]: { about: CONNECT_QUESTION.find_out,
    waits: (s) => wasGiven(s, CONNECT_QUESTION.id) && !s.setup.grocery?.reofferedAt,
    asked: ({ setup }, at) => inGrocery(setup, (g) => ({ ...g, reofferedAt: g.reofferedAt ?? at })) },
  // Kept on the house (keepTimeAsked).
  [TIME_ID]: { about: "what time of day they would like the morning message", waits: (s) => wasGiven(s, TIME_ID) && !getHouse(db).time_asked_at, asked: ({ setup }) => setup },
});

/** The questions a reply may still answer, for the read of their lines (read.ts "Open setup questions"): what the agent really
 *  asked is in the chat, in its own words, marked by it or not. */
export const waitingQuestions = (db: Db, stored: Stored): { id: string; ask: string }[] => Object.entries(kept(db)).filter(([, q]) => q.waits(stored))
  .map(([id, q]) => ({ id, ask: `${q.about} (list this id in answered only when the assistant asked this, in its own words, and the new lines reply to it: a yes, a no or a later alike)` }));

/** The read said the family's `lines` answer these questions: `setup` with each still waiting for one closed, asked or not. `at`:
 *  when they replied. */
export function answerQuestions(db: Db, emit: Emit, stored: Stored, ids: readonly string[], lines: readonly ChatLine[], at: string, by: string): SetupState {
  const all = kept(db);
  return ids.reduce((setup, id) => {
    const question = all[id], now = { ...stored, setup };
    if (!question?.waits(now) || question.from?.(now, lines) === false) return setup;
    if (id === TIME_ID) keepTimeAsked(db, emit, at, by);
    return (question.answered ?? question.asked)(now, at);
  }, stored.setup);
}
export const isQuestionId = (id: string): boolean => QUESTION_IDS.includes(id);
export const QUESTION_IDS: readonly string[] = [GROCERY_QUESTION.id, "refill_reminders", "own_account", CONNECT_QUESTION.id, TIME_ID];

/** question_asked { id }: the agent asked the open question `id`; it is not given again. Only for a question it was given: with a
 *  morning message, or the grocery question by the focus while it may still go. Said late, for one closed already: ok, nothing is
 *  kept. */
export function mountQuestionRoutes(hono: Hono<any>, db: Db, emit: Emit, deps: { households: HouseholdStore; now: () => Date }) {
  writeRoutes(hono)("/api/questions/asked", (b, by) => {
    const id = typeof b.id === "string" ? b.id.trim() : "", at = deps.now().toISOString();
    if (!isQuestionId(id)) refuse(`id must be one of: ${QUESTION_IDS.join(", ")}`);
    const stored = deps.households.load();
    const inFocus = id === GROCERY_QUESTION.id && groceryToCome(stored.setup, todayStr(householdClock(deps.now())));
    const question = kept(db)[id], waits = question.waits(stored) || inFocus;
    const closed = wasGiven(stored, id) || (id === GROCERY_QUESTION.id && stored.setup.answered.includes("apps"));
    if (!waits && !closed) refuse(`${id} was not given to you to ask: nothing is kept. Ask only a question the Meal Planner gave you`);
    if (waits && id === TIME_ID) keepTimeAsked(db, emit, at, by);
    else if (waits) deps.households.save({ ...stored, setup: question.asked(stored, at) }, by);
    return { body: { ok: true, id } };
  });
}

/** The message's time was asked, or a new one was given unasked: never asked again. */
export function keepTimeAsked(db: Db, emit: Emit, at: string, by: string): void {
  const h = getHouse(db);
  if (h.time_asked_at) return;
  db.update(house).set({ time_asked_at: at, updated_at: at, updated_by: by }).where(eq(house.id, h.id)).run();
  emit("house", h.id, "update", by);
}
