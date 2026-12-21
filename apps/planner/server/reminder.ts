// What the two daily messages are about (owner, 18 Dec; the simple cart, docs/2026-12-14-simple-cart-spec.md), as facts for the
// agent (dailyFacts.ts), which decides whether, what and how to share (owner, 21 Dec: the app never writes the message). The
// morning one (9 am) is tomorrow's meals and tomorrow's cart: it builds the cart from what is due by each item's cycle
// (estimate.ts dueOn) and what tomorrow's and the next days' meals need, so the family has the day to order. Nothing is asked
// about stock. With "Order without asking" on, every open cart is ordered then. A meal's need whose meal is over goes first
// (cart.ts dropExpired); every other line is kept. The evening one (7 pm, movable within 17:00 to 22:00) is only tonight's prep,
// and only on a day with prep to do. When both are set to the same time the morning one carries the prep. A dry run (the
// routine's "anything to say?") answers the same and changes nothing. Lines put on while an app's cart is being ordered go to a
// new open cart of that app (cart.ts setLine). Neither asks how a dish went (owner, 11 Dec); what the family says on its own
// about a dish is still read and kept.
import type { Hono } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { house, items, order_lines, orders } from "./db/schema";
import { copiesEvening, PREP_CART_DAYS, type GroceryApp } from "./db/constants";
import { addDays, mondayOf, todayStr } from "./dates";
import { appLabel, getHouse, namedApps, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import { dateOf, weekView, type WeekDeps } from "./meals";
import { itemFor, planUse, recomputeItem, stateOf } from "./items";
import { dueOn } from "./estimate";
import { cartOf, cartsView, dropExpired, emitAll, lineApp, lineFor, linesOf, orderCart, setLine, touchCart, type Change, type LineRow } from "./cart";
import { normItem, packsFor, productFor } from "./products";
import { assumedKinds, boughtItem, nightsAhead, PREP_KIND_SAID, PREP_RULES, prepMode, prepTonight, whenSaid } from "./core/prep";
import { plannedPrep, prepHabits } from "./core/prepBook";
import { mealFacts, namedTree, ownerName } from "./core/render";
import { cartItem, dailySay, dishNotes, filled, totalOf, type CartFact, type DailyFacts, type OpenQuestion } from "./dailyFacts";
import { ORDERS_FRESH_MS, readRunning } from "./ordersRead";
import { connectQuestionDue, CONNECT_QUESTION, inPrepWindow, MORNING_TIME, MOVED_NOTE, PREP_TIME, PREP_WINDOW, timeQuestion } from "./reminderAsks";
import { refillAsked, refillOn, refillQuestion } from "./refill";
import { groceryMorningDue } from "./core/setup";
import { GROCERY_QUESTION } from "./core/grocery";

/** The furthest evening ahead a prep is said (sprouts: two). */
const MAX_NIGHTS = Math.max(...Object.values(PREP_RULES).map((r) => r.nights));
export { PREP_CART_DAYS };

/** The two daily messages: `morning`, tomorrow's meals and cart; `prep`, tonight's prep. */
export const WHICH = ["morning", "prep"] as const;
export type Which = (typeof WHICH)[number];
/** Each message's routine in flock.app.json. The morning one keeps the old evening reminder's id, so Flock moves an installed
 *  home's 19:00 row to the new 9:00 and keeps a time the family chose (app-routine-reconcile.ts syncDeclaredCrons). */
export const ROUTINE_OF: Record<Which, string> = { morning: "evening-reminder", prep: "evening-prep" };
/** A wake from before the two daily messages (held past the update) still builds the morning message. */
const OLD_WHICH: Record<string, Which> = { evening: "morning" };

/** The two messages' times as the house keeps them (the usual ones until a routine has run or a time was set), and whether
 *  they are one message: the same time. */
export const dailyTimes = (h: { morning_time?: string | null; prep_time?: string | null }) => {
  const morning = h.morning_time ?? MORNING_TIME, prep = h.prep_time ?? PREP_TIME;
  return { morning, prep, together: morning === prep };
};

/** `date`: the meals' date, tomorrow for both. `empty`: nothing they need to hear. `added`: what this message put on a cart now.
 *  `carts`: the open and ordering carts; `sync`: copy this cart to its shop now (a shop copied ahead, connected, with changes
 *  not yet copied). `facts_say`: what the facts are for. */
export type Reminder = { which: Which; date: string; empty: boolean; facts: DailyFacts; facts_say: string; added: { app: GroceryApp; item: string }[];
  carts: { order_id: string; app: GroceryApp; status: "open" | "ordering"; lines: LineRow[]; sync: boolean }[] };

/** Thrown inside a dry run's transaction, so everything it wrote is rolled back. */
class DryRun extends Error {}

/** The items (normalised) with a line for `forDate` (null: any day) on a cart in one of `statuses`. */
function onCarts(tx: Db, statuses: string[], forDate: string | null): Set<string> {
  const rows = tx.select({ item: order_lines.item, for_date: order_lines.for_date }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(inArray(orders.status, statuses)).all();
  return new Set(rows.filter((l) => forDate == null || l.for_date === forDate).map((l) => normItem(l.item)));
}

/** Every meal of tomorrow as facts, and what the cook should know about its dishes. */
function tomorrowsMeals(tx: Db, d: WeekDeps, date: string): Pick<DailyFacts, "meals" | "dish_notes"> {
  const { household, setup } = d.households.load();
  const planned = d.plans.list(date, date).filter((m) => m.status !== "cook" || m.dishes.length);
  const views = weekView(tx, d, mondayOf(date)).days.find((x) => x.date === date)?.meals ?? [];
  return { meals: mealFacts(planned, namedTree(household.tree, ownerName(household.tree, setup.chat)), household.routine.meals), dish_notes: dishNotes(views) };
}

/** What the morning message says once in a home's life: the question of its time, the connect offer for a home that never
 *  connected a grocery app, and, for a home from before the two daily messages, the note that they changed (house.moved_note, set
 *  "due" by the upgrade). Each is kept (time_asked_at; setup.grocery.reofferedAt; moved_note) as the message is built for real,
 *  under this message's key, so the agent's second call of the same message has them too; a dry run keeps nothing. */
function onceFacts(tx: Db, d: WeekDeps, key: string, today: string, by: string, changes: Change[], dry: boolean, now: Date): { notes: string[]; questions: OpenQuestion[] } {
  const h = getHouse(tx);
  const questions: OpenQuestion[] = [];
  const keep = (set: Partial<typeof house.$inferInsert>) => {
    tx.update(house).set({ ...set, updated_at: now.toISOString(), updated_by: by }).where(eq(house.id, h.id)).run();
    changes.push(["house", h.id, "update", by]);
  };
  const moved = h.moved_note === "due" || h.moved_note === key;
  if (!dry && h.moved_note === "due") keep({ moved_note: key });
  if (!h.time_asked_at || h.time_asked_at === key) {
    questions.push(timeQuestion(dailyTimes(h).morning));
    if (!dry && !h.time_asked_at) keep({ time_asked_at: key });
  }
  const stored = d.households.load();
  if (connectQuestionDue(stored, shoppingApps(tx), key, today)) {
    questions.push(CONNECT_QUESTION);
    if (!dry && stored.setup.grocery?.reofferedAt !== key) d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...stored.setup.grocery, reofferedAt: key } } }, "app");
  }
  return { notes: moved ? [MOVED_NOTE] : [], questions };
}

type Schedule = (key: string, run: null, ms: number) => void;
/** A week's page link (messages.ts weekLink), from its Monday. */
type Link = (weekStart: string) => string;
/** The one question of the planner's own a morning may carry, with the week page when it is about the first plan's week. */
type LastQuestion = { question: OpenQuestion; week_link?: string };

/** The planner's grocery question, once, with the morning message, when the first plan had no reply at all (owner, 18 Dec: "it was
 *  supposed to go on the 9 am reminder"; setup.ts groceryMorningDue), beside the first plan's week page. Built for real it is
 *  kept as asked (setup.grocery.askedAt, askedIn: this message's key, so the same message built again has it again) and handed
 *  out (apps, connectLater), so a reply after it that answers it closes it and it is never given again. A dry run keeps
 *  nothing. Null when not due. */
function groceryQuestion(tx: Db, d: WeekDeps, key: string, today: string, dry: boolean, now: Date, link?: Link): LastQuestion | null {
  const stored = d.households.load();
  const { setup } = stored;
  const fp = setup.firstPlan;
  if (!fp) return null;
  const again = !!setup.grocery?.askedIn && setup.grocery.askedIn === key;
  const shop = shoppingApps(tx);
  if (!again && !groceryMorningDue(setup, { named: namedApps(tx), connected: shop.connected, connections: shop.connections }, today)) return null;
  if (!dry && !again) {
    const at = now.toISOString();
    d.households.save({ ...stored, setup: { ...setup, grocery: { ...setup.grocery, askedAt: at, askedIn: key },
      handedOut: [...new Set([...(setup.handedOut ?? []), "apps", "connectLater"])],
      handedAt: { ...setup.handedAt, apps: at, connectLater: at } } }, "app");
  }
  return { question: GROCERY_QUESTION, ...(link ? { week_link: link(mondayOf(fp.from)) } : {}) };
}

/** The refill question (refill.ts), once, with the morning message: kept as asked when built for real, never by a dry run. Null
 *  when not due. */
function refillLast(tx: Db, d: WeekDeps, key: string, dry: boolean, now: Date): LastQuestion | null {
  const stored = d.households.load();
  const question = refillQuestion(tx, stored, key);
  if (question && !dry && !stored.setup.grocery?.refillAskedAt) d.households.save(refillAsked(stored, key, now.toISOString()), "app");
  return question && { question };
}

/** The day a message runs on, from its `date` (the meals' date, tomorrow): the day before. */
const runDay = (date: string): string => addDays(date, -1);

/** Tomorrow's cart, built by the morning message: what is due by its cycle (estimate.ts dueOn: three paid purchases or a stated cycle, a
 *  cycle of a month or less, in its window), then what a meal in the next PREP_CART_DAYS days needs (a follows-plan item, a
 *  prep item bought ready: no purchase count, on even when never bought), each once, at the usual packs, for `tomorrow`.
 *  An item on an open cart or one being ordered (any day: a line is kept until ordered), or bought for tomorrow already, is
 *  left as it is (her own qty stands). A meal's need on an open cart that no meal ahead needs any more (the plan changed, or it
 *  was bought) goes, without a word. Answers what it put on: tonight's new lines. */
function fillTomorrow(tx: Db, today: string, tomorrow: string, by: string, opts: { changes: Change[]; at: Date; refill: boolean }): Reminder["added"] {
  const added: Reminder["added"] = [];
  const forTomorrow = onCarts(tx, ["placed", "paid"], tomorrow);
  for (const x of onCarts(tx, ["open", "ordering"], null)) forTomorrow.add(x);
  const needed = new Set<string>();
  const put = (it: typeof items.$inferSelect, source: "low" | "meal", note: string | null, mealDate?: string) => {
    if (source === "meal") needed.add(it.item);
    if (forTomorrow.has(it.item)) return;
    const app = lineApp(tx, it), p = productFor(tx, it.name, app);
    const packs = (p && it.usual_amount != null ? packsFor(it.usual_amount, it.unit, p.pack_amount, p.pack_unit) : null) ?? 1;
    const open = cartOf(tx, app, "open"), had = open ? lineFor(tx, open.id, it.name) : null;
    const row = setLine(tx, { item: it.name, qty: Math.max(packs, had?.qty ?? 0), app, source, for_note: note, for_date: tomorrow, meal_date: mealDate }, by, opts)!;
    forTomorrow.add(it.item);
    added.push({ app, item: row.item });
  };
  // While a shop's orders are being read, nothing goes on by its cycle: its newest orders may not be in yet. Nothing ever does
  // until the family said yes to refill reminders (refill.ts refillOn).
  if (opts.refill && !readRunning(tx)) for (const it of tx.select().from(items).all()) if (dueOn(stateOf(it), tomorrow)) put(it, "low", null);
  // What the meals ahead need: a follows-plan item the plan uses up before a meal, and a prep item bought ready (dosa batter).
  const until = addDays(today, PREP_CART_DAYS);
  const needs: { it: typeof items.$inferSelect; date: string; slot: string }[] = [];
  for (const it of tx.select().from(items).where(eq(items.follows_plan, 1)).all()) {
    // The first meal ahead that what was bought does not last to.
    const use = planUse(tx, it, tomorrow).filter((u) => u.date <= until && !(it.run_out && it.run_out > u.date)).sort((a, b) => a.date.localeCompare(b.date))[0];
    if (use) needs.push({ it, date: use.date, slot: use.slot });
  }
  const habits = prepHabits(tx);
  for (const x of plannedPrep(tx, tomorrow, until).sort((a, b) => a.date.localeCompare(b.date))) {
    const name = prepMode(habits, x.prep, x.dish) === "buy" ? boughtItem(x.dish, x.prep) : null;
    if (!name) continue;
    const had = itemFor(tx, name);
    const it = had ?? itemFor(tx, name, { create: true })!;
    if (!had) opts.changes.push(["items", it.id, "insert", by]);
    needs.push({ it, date: x.date, slot: x.slot });
  }
  for (const n of needs.sort((a, b) => a.date.localeCompare(b.date))) {
    const it = n.it;
    if (it.subscription || it.dont_ask || (it.snoozed_until && it.snoozed_until >= n.date)) continue;
    // Bought (or taken off the cart: "we still have it") recently enough to last past that meal.
    if (it.run_out && it.run_out > n.date) continue;
    put(it, "meal", `for ${whenSaid(n.date, today, n.slot)}`, n.date);
  }
  // A meal's need no meal ahead needs any more.
  const stale = tx.select({ id: order_lines.id, item: order_lines.item, order_id: order_lines.order_id }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(and(eq(orders.status, "open"), eq(order_lines.source, "meal"))).all()
    .filter((l) => !needed.has(normItem(l.item)));
  if (stale.length) {
    tx.delete(order_lines).where(inArray(order_lines.id, stale.map((l) => l.id))).run();
    for (const l of stale) opts.changes.push(["order_lines", l.id, "delete", by]);
    for (const id of new Set(stale.map((l) => l.order_id))) { const c = tx.select().from(orders).where(eq(orders.id, id)).get(); if (c) touchCart(tx, c, by, opts); }
  }
  return added;
}

/** Tonight's prep (owner, 11 Dec), done at home: every dish whose prep is done tonight, at as many evenings ahead as its kind needs
 *  (sprouts two), and the kinds among them whose habit (made at home, bought ready) is only assumed, every evening until they
 *  say. One bought ready is a need of its meal on tomorrow's cart (fillTomorrow). Nothing on a day with nothing to do tonight. */
function tonightPrep(tx: Db, today: string): Pick<DailyFacts, "prep" | "prep_assumed"> {
  const habits = prepHabits(tx);
  const tonight = plannedPrep(tx, addDays(today, 1), addDays(today, MAX_NIGHTS))
    .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) === today; })
    .sort((a, b) => a.date.localeCompare(b.date));
  return { prep: [...new Set(tonight.map((x) => prepTonight(x.dish, x.prep, x.slot, x.date, today)))], prep_assumed: assumedKinds(tonight, habits).map((k) => PREP_KIND_SAID[k]) };
}

function build(tx: Db, d: WeekDeps, which: Which, now: Date, by: string, changes: Change[], schedule?: Schedule, given?: string, dry = false, link?: Link): Reminder {
  const today = given ? runDay(given) : todayStr(now), tomorrow = addDays(today, 1);
  const date = tomorrow, key = `${date}:${which}`;
  const together = dailyTimes(getHouse(tx)).together;
  const answer = (facts: DailyFacts, rest: Pick<Reminder, "added" | "carts"> = { added: [], carts: [] }): Reminder =>
    ({ which, date, empty: !Object.keys(facts).length, facts, facts_say: dailySay(which), ...rest });
  // The evening message: tonight's prep only, and nothing when the morning message goes at the same time (it has the prep).
  if (which === "prep") return answer(filled(together ? {} : tonightPrep(tx, today)));
  const opts = { changes, at: now };
  const shop = shoppingApps(tx);
  // A meal's need whose meal is over is gone, without a word (the cart is tomorrow's: today's meals count as over too); every
  // other line is kept.
  dropExpired(tx, today, by, { ...opts, evening: true });
  // A follows-plan item's run-out comes from the final plan, which may have changed since it was last worked out: worked out
  // again before anything below reads it (inside this transaction, so a dry run keeps none of it).
  for (const it of tx.select().from(items).where(eq(items.follows_plan, 1)).all()) {
    const row = recomputeItem(tx, it.id, today);
    if (row.run_out !== it.run_out) changes.push(["items", it.id, "update", by]);
  }

  // Tomorrow's cart (owner, 18 Dec: built in the morning, so the family has the day to order).
  const refill = refillOn(d.households.load());
  const added = fillTomorrow(tx, today, tomorrow, by, { ...opts, refill });

  // Order without asking: with the morning message, each open cart is ordered as her yes would order it (cart.ts orderCart), only on an app the
  // family has signed in to (the agent cannot check out on one it is not connected to). An app with an order still being
  // placed keeps its open cart open, ordered at the next yes. `ordered` is every cart this reminder ordered, so a retry answers
  // the same. With refill reminders off (refill.ts) it orders the plan's lines as ever and leaves out what is due by its cycle:
  // a "low" line still on an open cart from when they were on is taken off first, without a word.
  if (shop.order_without_asking) {
    if (!refill) {
      const low = tx.select({ id: order_lines.id, order_id: order_lines.order_id }).from(order_lines).innerJoin(orders, eq(order_lines.order_id, orders.id))
        .where(and(eq(orders.status, "open"), eq(order_lines.source, "low"))).all();
      if (low.length) tx.delete(order_lines).where(inArray(order_lines.id, low.map((l) => l.id))).run();
      for (const l of low) changes.push(["order_lines", l.id, "delete", by]);
      for (const id of new Set(low.map((l) => l.order_id))) { const c = tx.select().from(orders).where(eq(orders.id, id)).get(); if (c) touchCart(tx, c, by, opts); }
    }
    for (const c of cartsView(tx).carts) if (c.status === "open" && shop.connected.includes(c.app as GroceryApp)) orderCart(tx, c.app as GroceryApp, by, { ...opts, reminder_key: key, schedule });
  }
  const ordered = tx.select().from(orders).where(and(eq(orders.status, "ordering"), eq(orders.reminder_key, key))).all()
    .map((o) => {
      const lines = linesOf(tx, o.id).filter((l) => (l.qty ?? 0) > 0), total = totalOf(lines);
      return { order_id: o.id, app: appLabel(tx, o.app), items: lines.map(cartItem), ...(total != null ? { total } : {}) };
    });

  const all = cartsView(tx).carts;
  // Tomorrow's cart, per shop: a shop copied ahead has a total; one priced only at checkout does not. A shop's cart is given only
  // when something new is on it for tomorrow (put on now, or added by hand since the last message; owner, 14 Dec: said once);
  // what was on it from before (kept, its day passed) is beside it. A line for a later day waits for its morning.
  const tomorrowCarts = all.filter((c) => c.status === "open")
    .map((c) => ({ c, lines: c.lines.filter((l) => (l.qty ?? 0) > 0 && !!l.for_date && l.for_date <= tomorrow) }))
    .filter((x) => x.lines.some((l) => l.for_date === tomorrow));
  const cart = tomorrowCarts.map(({ c, lines }): CartFact => {
    const before = lines.filter((l) => l.for_date! < tomorrow), total = copiesEvening(c.app) ? totalOf(lines) : null;
    return { app: appLabel(tx, c.app), items: lines.filter((l) => l.for_date === tomorrow).map(cartItem),
      ...(before.length ? { from_before: before.map(cartItem) } : {}), ...(total != null ? { total } : {}) };
  });
  const short = tomorrowCarts.find(({ c }) => copiesEvening(c.app) && (c.delivery_gap ?? 0) > 0)?.c;
  // Copied now: a cart of a shop copied ahead, signed in to, with changes not copied yet (sync_state pending).
  const carts = all.map((c) => ({ order_id: c.order_id, app: c.app as GroceryApp, status: c.status as "open" | "ordering", lines: c.lines,
    sync: c.status === "open" && copiesEvening(c.app) && shop.connected.includes(c.app as GroceryApp) && c.sync_state === "pending" }));
  // The planner's own question, one a morning: the grocery question after a first plan with no reply, else the refill question; on
  // a morning with nothing else it is what the agent is woken for. Only the scheduled message (`given`: the date its wake
  // carries) has it, or a once-only fact. A read with no date, in any chat at any hour, neither shows nor uses one up; with the
  // daily message turned off none is given.
  const last = given ? groceryQuestion(tx, d, key, today, dry, now, link) ?? refillLast(tx, d, key, dry, now) : null;
  const main = filled({ ...tomorrowsMeals(tx, d, date), ...(together ? tonightPrep(tx, today) : {}), cart,
    free_delivery_short: short ? { app: appLabel(tx, short.app), rupees: short.delivery_gap! } : undefined, ordered });
  const once = given && Object.keys(main).length ? onceFacts(tx, d, key, today, by, changes, dry, now) : { notes: [], questions: [] };
  return answer(filled({ ...main, notes: once.notes, open_questions: [...once.questions, ...(last ? [last.question] : [])], week_link: last?.week_link }), { added, carts });
}

/** The reminder `which` at `now`. With `dryRun` nothing is kept (everything is rolled back) and the answer is the same; else
 *  the changes are told to `emit` once they are committed, and a cart it orders drops its app's waiting copy (`schedule`).
 *  `date`: the reminder's date (its meals' day) as the routine that woke the agent worked it out, so the agent's call builds
 *  the reminder the routine checked even when it runs after midnight; without it, the reminder of `now`, only looked at: none
 *  of the planner's own questions and once-only lines is in it. */
export function buildReminder(db: Db, d: WeekDeps, which: Which, now: Date, opts: { dryRun: boolean; by?: string; emit?: Emit; schedule?: Schedule; date?: string; link?: Link }): Reminder {
  const changes: Change[] = [];
  let out = null as Reminder | null;
  try {
    db.transaction((tx) => {
      out = build(tx as unknown as Db, d, which, now, opts.by ?? "app", changes, opts.dryRun ? undefined : opts.schedule, opts.date, opts.dryRun, opts.link);
      if (opts.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  if (!opts.dryRun && opts.emit) emitAll(opts.emit, changes);
  return out!;
}

/** get_reminder { which, date? } → POST /api/reminders/:which: the reminder, for real. `date` is the one the routine's wake
 *  carried; only a reminder of today's run or yesterday's (a wake held past midnight) is built, any other date is refused. */
export function mountReminderRoutes(hono: Hono<any>, db: Db, emit: Emit,
  deps: { week: WeekDeps; now?: () => Date; schedule?: (key: string, run: (() => void) | null, ms: number) => void; ordersFirst?: boolean;
    /** The planner's shop reads (shopReads.ts): refresh starts a read of every saved shop not read in `staleMs`. */ reads?: { refresh(staleMs: number): number };
    /** A week's page link (messages.ts weekLink), for the morning's grocery question. */ link?: Link }) {
  const write = writeRoutes(hono);
  write("/api/reminders/:which", (b, by, c) => {
    const asked = c.req.param("which") ?? "", which = OLD_WHICH[asked] ?? asked;
    if (!(WHICH as readonly string[]).includes(which)) refuse(`which must be one of: ${WHICH.join(", ")}`);
    const now = (deps.now ?? (() => new Date()))();
    let date: string | undefined;
    if (b?.date != null) {
      date = dateOf(b.date, "date");
      const today = todayStr(now);
      if (![today, addDays(today, -1)].includes(runDay(date))) refuse(`date ${date} is not the date of today's ${which} message or yesterday's: send the date the wake gave`);
    }
    // Order history first: the planner reads each saved shop not read lately itself (shopReads.ts), and the morning message
    // puts nothing on by its cycle while a read runs (fillTomorrow). The agent never reads orders for it.
    if (deps.ordersFirst && which === "morning") deps.reads?.refresh(ORDERS_FRESH_MS);
    return { body: buildReminder(db, deps.week, which as Which, now, { dryRun: false, by, emit, schedule: deps.schedule, date, link: deps.link }) };
  });
}

/** The platform's routine call (SDK F2: platform.routines.setDailyTime). Both `routines` and `setDailyTime` are optional: an
 *  older Flock has neither (or answers 404), which is a failure here, never a throw. */
// Narrow cast: the app's local SDK types may not carry `routines` yet (final review removes it).
type SetDailyTime = (routineId: string, time: string) => Promise<{ ok: boolean; status?: number } | null | undefined>;
export async function changeRoutineTime(platform: unknown, which: Which, time: string): Promise<boolean> {
  const routines = (platform as { routines?: { setDailyTime?: SetDailyTime } } | null | undefined)?.routines;
  if (typeof routines?.setDailyTime !== "function") return false;
  try { return !!(await routines.setDailyTime.call(routines, ROUTINE_OF[which], time))?.ok; } catch { return false; }
}

/** set_reminder_time { time: "HH:MM", which?: morning | prep } → POST /api/reminder-time: the person's new time for one of the
 *  two daily messages, set on Flock; no `which` is the morning message, the one people ask to move. The prep message stays in the
 *  evening, 17:00 to 22:00: any other time is refused with the hours it may go at. Kept on the house at once, so the question
 *  that names the time stays right, and the two are one message from then on exactly while their times are the same.
 *  { ok, which, time }, { ok: false, reason } outside those hours, or { ok: false } when Flock would not. */
export function mountReminderTimeRoute(hono: Hono<any>, db: Db, emit: Emit, deps: { platform?: () => unknown }) {
  hono.post("/api/reminder-time", async (c) => {
    const b = await c.req.json().catch(() => null);
    const time = typeof b?.time === "string" ? b.time.trim() : "";
    const which = b?.which == null || b.which === "" ? "morning" : b.which;
    if (!(WHICH as readonly string[]).includes(which)) return c.json({ error: `which must be one of: ${WHICH.join(", ")}`, code: "APP_REFUSED" }, 400);
    const m = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return c.json({ error: "time must be 24-hour HH:MM, like 20:00", code: "APP_REFUSED" }, 400);
    const at = `${m[1].padStart(2, "0")}:${m[2]}`;
    if (which === "prep" && !inPrepWindow(at)) return c.json({ ok: false, reason: PREP_WINDOW });
    if (!(await changeRoutineTime(deps.platform?.(), which as Which, at))) return c.json({ ok: false });
    const h = getHouse(db as Db);
    db.update(house).set({ ...(which === "prep" ? { prep_time: at, prep_time_wanted: null } : { morning_time: at }), updated_at: new Date().toISOString(), updated_by: "app" })
      .where(eq(house.id, h.id)).run();
    emit("house", h.id, "update", "app");
    return c.json({ ok: true, which, time: at });
  });
}
