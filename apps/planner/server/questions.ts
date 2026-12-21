// The planner's own questions in the morning message, one place for all of them (dailyFacts.ts OpenQuestion): whether to help with
// groceries, refill reminders, the spouse's own account, the connect offer, the message's time. A message carries at most one, the
// most useful first, so a plain yes has one thing to answer. The agent decides whether to ask it (owner, 21 Dec), so being given is
// not being asked: only question_asked keeps a question as asked, and until then it comes again with a later morning message.
import type { Hono } from "hono";
import { eq } from "drizzle-orm";
import { house } from "./db/schema";
import { mondayOf } from "./dates";
import { getHouse, houseAppNames, namedApps, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import type { OpenQuestion } from "./dailyFacts";
import { GROCERY_QUESTION, planningAdults, spouseAskDue, type GroceryState } from "./core/grocery";
import type { HouseholdStore, SetupState, Stored } from "./core/householdStore";
import { sendTo } from "./core/sendTo";
import { groceryMorningDue } from "./core/setup";
import { connectQuestionDue, CONNECT_QUESTION, timeQuestion } from "./reminderAsks";
import { refillQuestion } from "./refill";

/** A morning's question, with the week page when it is about the first plan's week. */
export type DueQuestion = { question: OpenQuestion; week_link?: string };

/** The question to the spouse about their own account (grocery.ts spouseAskDue), only where the spouse has written: the chat of the
 *  agent the planner is attached to (`attached`). `facts`: Flock's household, who is in it. Null when not due. */
export const spouseQuestion = (db: Db, stored: Stored, facts: unknown, attached: string | null): OpenQuestion | null =>
  spouseAskDue(stored, shoppingApps(db).connections, namedApps(db), sendTo(facts, stored.household), attached, houseAppNames(db));

/** The one question of this morning, or null. `own`: the spouse's (spouseQuestion). `alone`: the message is about nothing else;
 *  then only a question worth a message of its own goes, never the connect offer or the message's time. `today`: its run day. */
export function dueQuestion(db: Db, stored: Stored, o: { today: string; own: OpenQuestion | null; alone: boolean; morningTime: string; link?: (weekStart: string) => string }): DueQuestion | null {
  const { setup } = stored, shop = shoppingApps(db);
  if (setup.firstPlan && groceryMorningDue(setup, { named: namedApps(db), connected: shop.connected, connections: shop.connections }, o.today))
    return { question: GROCERY_QUESTION, ...(o.link ? { week_link: o.link(mondayOf(setup.firstPlan.from)) } : {}) };
  const own = refillQuestion(db, stored) ?? o.own;
  if (own || o.alone) return own && { question: own };
  if (connectQuestionDue(stored, shop, o.today)) return { question: CONNECT_QUESTION };
  return getHouse(db).time_asked_at ? null : { question: timeQuestion(o.morningTime) };
}

/** How each question is kept as asked at `at`: what `set` changes in the setup. The first time it was asked stands. */
const inGrocery = (setup: SetupState, set: (g: GroceryState) => GroceryState): SetupState => ({ ...setup, grocery: set(setup.grocery ?? {}) });
const ASKED: Record<string, (stored: Stored, at: string) => SetupState> = {
  // Handed out too, so a reply after it that answers it closes it, and the home's connect offer with it (cycle.ts closeHandedOut).
  grocery_apps: ({ setup }, at) => (setup.grocery?.askedAt ? setup : { ...inGrocery(setup, (g) => ({ ...g, askedAt: at })),
    handedOut: [...new Set([...(setup.handedOut ?? []), "apps", "connectLater"])], handedAt: { ...setup.handedAt, apps: at, connectLater: at } }),
  refill_reminders: ({ setup }, at) => inGrocery(setup, (g) => ({ ...g, refillAskDue: false, refillAskedAt: g.refillAskedAt ?? at })),
  connect_app: ({ setup }, at) => inGrocery(setup, (g) => ({ ...g, reofferedAt: g.reofferedAt ?? at })),
  own_account: (stored, at) => {
    const spouse = planningAdults(stored)[1];
    return spouse ? inGrocery(stored.setup, (g) => ({ ...g, offered: { ...g.offered, [spouse.id]: g.offered?.[spouse.id] ?? at } })) : stored.setup;
  },
};
const TIME_QUESTION = timeQuestion(null).id;
export const QUESTION_IDS = [...Object.keys(ASKED), TIME_QUESTION];

/** question_asked { id }: the agent asked the open question `id`; it is not given again. */
export function mountQuestionRoutes(hono: Hono<any>, db: Db, emit: Emit, deps: { households: HouseholdStore; now: () => Date }) {
  writeRoutes(hono)("/api/questions/asked", (b, by) => {
    const id = typeof b.id === "string" ? b.id.trim() : "", at = deps.now().toISOString();
    if (!QUESTION_IDS.includes(id)) refuse(`id must be one of: ${QUESTION_IDS.join(", ")}`);
    if (id === TIME_QUESTION) keepTimeAsked(db, emit, at, by);
    else { const stored = deps.households.load(); deps.households.save({ ...stored, setup: ASKED[id](stored, at) }, by); }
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
