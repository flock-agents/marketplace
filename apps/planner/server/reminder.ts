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
import { addDays, mondayOf, todayStr, weekdayLong } from "./dates";
import { appLabel, getHouse, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import { dateOf, weekView, type WeekDeps } from "./meals";
import { itemFor, planUse, recomputeItem, stateOf } from "./items";
import { addedUse } from "./core/added";
import { dueOn } from "./estimate";
import { cartOf, cartsView, dropExpired, emitAll, lineApp, lineFor, linesOf, orderCart, setLine, touchCart, type Change, type LineRow } from "./cart";
import { normItem, packsFor, productFor } from "./products";
import { assumedKinds, boughtItem, nightsAhead, PREP_KIND_SAID, PREP_RULES, prepFact, prepMode, whenSaid, type PrepFact } from "./core/prep";
import { plannedPrep, prepHabits } from "./core/prepBook";
import { mealFacts, namedTree, ownerName } from "./core/render";
import { cartItem, dailySay, dishNotes, filled, totalEstimate, type CartFact, type DailyFacts, type ForMeal, type OpenQuestion } from "./dailyFacts";
import { ORDERS_FRESH_MS, readRunning } from "./ordersRead";
import { inPrepWindow, MORNING_TIME, MOVED_NOTE, PREP_TIME, PREP_WINDOW } from "./reminderAsks";
import { refillOn } from "./refill";
import { dueQuestion, keepGiven, keepTimeAsked, spouseQuestion } from "./questions";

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
  const planned = d.plans.list(date, date);
  const views = weekView(tx, d, mondayOf(date)).days.find((x) => x.date === date)?.meals ?? [];
  return { meals: mealFacts(planned, namedTree(household.tree, ownerName(household.tree, setup.chat)), household.routine.meals), dish_notes: dishNotes(views) };
}

/** The note that the daily messages changed, once for a home from before the two of them (house.moved_note, set "due" by the
 *  upgrade): kept under this message's key as it is built for real, so the agent's second call of the same message has it too. */
function movedNote(tx: Db, key: string, by: string, changes: Change[], dry: boolean, now: Date): string[] {
  const h = getHouse(tx);
  if (h.moved_note !== "due") return h.moved_note === key ? [MOVED_NOTE] : [];
  if (!dry) {
    tx.update(house).set({ moved_note: key, updated_at: now.toISOString(), updated_by: by }).where(eq(house.id, h.id)).run();
    changes.push(["house", h.id, "update", by]);
  }
  return [MOVED_NOTE];
}

type Schedule = (key: string, run: null, ms: number) => void;
/** A week's page link (messages.ts weekLink), from its Monday. */
type Link = (weekStart: string) => string;
/** The day a message runs on, from its `date` (the meals' date, tomorrow): the day before. */
const runDay = (date: string): string => addDays(date, -1);

/** Tomorrow's cart, built by the morning message: what is due by its cycle (estimate.ts dueOn: three paid purchases or a stated cycle, a
 *  cycle of a month or less, in its window), then what a meal in the next PREP_CART_DAYS days needs (a follows-plan item, a
 *  prep item bought ready: no purchase count, on even when never bought), each once, at the usual packs, for `tomorrow`.
 *  An item on an open cart or one being ordered (any day: a line is kept until ordered), or bought for tomorrow already, is
 *  left as it is (her own qty stands). A meal's need on an open cart that no meal ahead needs any more (the plan changed, or it
 *  was bought) goes, without a word. Answers what it put on, and the meal each needed item is for (`meals`, by its normalised name). */
function fillTomorrow(tx: Db, today: string, tomorrow: string, by: string, opts: { changes: Change[]; at: Date; refill: boolean }): { added: Reminder["added"]; meals: Map<string, ForMeal> } {
  const added: Reminder["added"] = [];
  const forTomorrow = onCarts(tx, ["placed", "paid"], tomorrow);
  for (const x of onCarts(tx, ["open", "ordering"], null)) forTomorrow.add(x);
  const meals = new Map<string, ForMeal>();
  const put = (it: typeof items.$inferSelect, source: "low" | "meal", need?: { date: string; slot: string }) => {
    if (need) meals.set(it.item, { date: need.date, day: weekdayLong(need.date), meal: need.slot });
    if (forTomorrow.has(it.item)) return;
    const app = lineApp(tx, it), p = productFor(tx, it.name, app);
    const packs = (p && it.usual_amount != null ? packsFor(it.usual_amount, it.unit, p.pack_amount, p.pack_unit) : null) ?? 1;
    const open = cartOf(tx, app, "open"), had = open ? lineFor(tx, open.id, it.name) : null;
    const row = setLine(tx, { item: it.name, qty: Math.max(packs, had?.qty ?? 0), app, source, for_note: need ? `for ${whenSaid(need.date, need.slot)}` : null, for_date: tomorrow, meal_date: need?.date }, by, opts)!;
    forTomorrow.add(it.item);
    added.push({ app, item: row.item });
  };
  // While a shop's orders are being read, nothing goes on by its cycle: its newest orders may not be in yet. Nothing ever does
  // until the family said yes to refill reminders (refill.ts refillOn).
  if (opts.refill && !readRunning(tx)) for (const it of tx.select().from(items).all()) if (dueOn(stateOf(it), tomorrow)) put(it, "low");
  // What the meals ahead need: a follows-plan item the plan uses up before a meal, and a prep item bought ready (dosa batter).
  const until = addDays(today, PREP_CART_DAYS);
  const needs: { it: typeof items.$inferSelect; date: string; slot: string }[] = [];
  // The family's added dishes, read once for every item (review M5).
  const familyAdded = addedUse(tx, tomorrow);
  for (const it of tx.select().from(items).where(eq(items.follows_plan, 1)).all()) {
    // The first meal ahead that what was bought does not last to.
    const use = planUse(tx, it, tomorrow, familyAdded).filter((u) => u.date <= until && !(it.run_out && it.run_out > u.date)).sort((a, b) => a.date.localeCompare(b.date))[0];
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
    if (!meals.has(it.item)) put(it, "meal", n);
  }
  // A meal's need no meal ahead needs any more.
  const stale = tx.select({ id: order_lines.id, item: order_lines.item, order_id: order_lines.order_id }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(and(eq(orders.status, "open"), eq(order_lines.source, "meal"))).all()
    .filter((l) => !meals.has(normItem(l.item)));
  if (stale.length) {
    tx.delete(order_lines).where(inArray(order_lines.id, stale.map((l) => l.id))).run();
    for (const l of stale) opts.changes.push(["order_lines", l.id, "delete", by]);
    for (const id of new Set(stale.map((l) => l.order_id))) { const c = tx.select().from(orders).where(eq(orders.id, id)).get(); if (c) touchCart(tx, c, by, opts); }
  }
  return { added, meals };
}

/** Tonight's prep (owner, 11 Dec), done at home: every dish whose prep is done tonight, at as many evenings ahead as its kind needs
 *  (sprouts two), and the kinds among them whose habit (made at home, bought ready) is only assumed, every evening until they
 *  say. One bought ready is a need of its meal on tomorrow's cart (fillTomorrow). Nothing on a day with nothing to do tonight. */
function tonightPrep(tx: Db, today: string): Pick<DailyFacts, "prep" | "prep_assumed"> {
  const habits = prepHabits(tx);
  const tonight = plannedPrep(tx, addDays(today, 1), addDays(today, MAX_NIGHTS))
    .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) === today; })
    .sort((a, b) => a.date.localeCompare(b.date));
  const once = new Map<string, PrepFact>(tonight.map((x) => [`${x.date}|${x.slot}|${x.prep}|${x.dish}`, prepFact(x.dish, x.prep, x.slot, x.date, today)]));
  return { prep: [...once.values()], prep_assumed: assumedKinds(tonight, habits).map((k) => PREP_KIND_SAID[k]) };
}

function build(tx: Db, d: WeekDeps, which: Which, now: Date, by: string, changes: Change[], schedule?: Schedule, given?: string, dry = false, link?: Link, own: OpenQuestion | null = null): Reminder {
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
  const { added, meals: neededFor } = fillTomorrow(tx, today, tomorrow, by, { ...opts, refill });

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
      const lines = linesOf(tx, o.id).filter((l) => (l.qty ?? 0) > 0);
      return { order_id: o.id, app: appLabel(tx, o.app), items: lines.map((l) => cartItem(o.app, l)), total_estimate: totalEstimate(o.app, lines) };
    });

  const all = cartsView(tx).carts;
  // The open cart, per shop, given only when something new is on it for tomorrow (put on now, or added by hand since the last
  // message; owner, 14 Dec: said once), and then whole: "order" orders every line of it, one kept from before and one for a later
  // day too.
  const cart = all.filter((c) => c.status === "open").map((c) => ({ c, lines: c.lines.filter((l) => (l.qty ?? 0) > 0) }))
    .filter((x) => x.lines.some((l) => l.for_date === tomorrow)).map(({ c, lines }): CartFact => {
      const item = (l: LineRow) => { const meal = neededFor.get(normItem(l.item)); return { ...cartItem(c.app, l), ...(meal ? { for_meal: meal } : {}) }; };
      const before = lines.filter((l) => !l.for_date || l.for_date < tomorrow), later = lines.filter((l) => !!l.for_date && l.for_date > tomorrow);
      const short = copiesEvening(c.app) ? c.delivery_gap ?? 0 : 0;
      return { app: appLabel(tx, c.app), for_date: tomorrow, day: weekdayLong(tomorrow), items: lines.filter((l) => l.for_date === tomorrow).map(item),
        ...(before.length ? { from_before: before.map(item) } : {}), ...(later.length ? { for_later: later.map((l) => ({ ...item(l), for_date: l.for_date! })) } : {}),
        total_estimate: totalEstimate(c.app, lines), ...(short > 0 ? { free_delivery_short: short } : {}) };
    });
  // Copied now: a cart of a shop copied ahead, signed in to, with changes not copied yet (sync_state pending).
  const carts = all.map((c) => ({ order_id: c.order_id, app: c.app as GroceryApp, status: c.status as "open" | "ordering", lines: c.lines,
    sync: c.status === "open" && copiesEvening(c.app) && shop.connected.includes(c.app as GroceryApp) && c.sync_state === "pending" }));
  const main = filled({ ...tomorrowsMeals(tx, d, date), ...(together ? tonightPrep(tx, today) : {}), cart, ordered });
  if (!given) return answer(main, { added, carts });
  // Only the scheduled message (`given`: the date its wake carries) has the planner's own question and its once-only note: a read
  // with no date, in any chat at any hour, has neither. With nothing else to say, a question can still be worth the message.
  const alone = !Object.keys(main).length;
  const ask = dueQuestion(tx, d.households.load(), { today, own, alone, morningTime: dailyTimes(getHouse(tx)).morning, link });
  return answer(filled({ ...main, notes: alone ? [] : movedNote(tx, key, by, changes, dry, now), open_questions: ask ? [ask.question] : [], week_link: ask?.week_link }), { added, carts });
}

/** The reminder `which` at `now`. With `dryRun` nothing is kept (everything is rolled back) and the answer is the same; else
 *  the changes are told to `emit` once they are committed, and a cart it orders drops its app's waiting copy (`schedule`).
 *  `date`: the reminder's date (its meals' day) as the routine that woke the agent worked it out, so the agent's call builds
 *  the reminder the routine checked even when it runs after midnight; without it, the reminder of `now`, only looked at: none
 *  of the planner's own questions and once-only lines is in it. `own`: the question for the spouse, when due (questions.ts). */
export function buildReminder(db: Db, d: WeekDeps, which: Which, now: Date, opts: { dryRun: boolean; by?: string; emit?: Emit; schedule?: Schedule; date?: string; link?: Link; own?: OpenQuestion | null }): Reminder {
  const changes: Change[] = [];
  let out = null as Reminder | null;
  try {
    db.transaction((tx) => {
      out = build(tx as unknown as Db, d, which, now, opts.by ?? "app", changes, opts.dryRun ? undefined : opts.schedule, opts.date, opts.dryRun, opts.link, opts.own);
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
/** The longest the reminder waits for a plan update in flight (a whole-plan re-plan ran 190 s in live run 12). */
const IDLE_WAIT_MS = 5 * 60_000;

export function mountReminderRoutes(hono: Hono<any>, db: Db, emit: Emit,
  deps: { week: WeekDeps; now?: () => Date; schedule?: (key: string, run: (() => void) | null, ms: number) => void; ordersFirst?: boolean;
    /** The planner's shop reads (shopReads.ts): refresh starts a read of every saved shop not read in `staleMs`. */ reads?: { refresh(staleMs: number): number };
    /** Resolves once no plan update is in flight (cycle.idle): the reminder reads the plan after it (live run 12: the 7 pm
     *  reminder ran mid re-plan and sent the meals from before the change). Waited for at most IDLE_WAIT_MS. */
    idle?: () => Promise<unknown>;
    /** A week's page link (messages.ts weekLink), for the morning's grocery question. */ link?: Link;
    /** Flock's household and the planner's paired agent (`agent:<id>`), for the spouse's own question. */ household?: () => Promise<unknown>; attached?: () => string | null }) {
  const write = writeRoutes(hono);
  /** Each reminder (which and its day) being built (review R9-3): a routine whose call timed out while the reminder waited may
   *  call again; while the first is built it gets that build's answer, never a second fill, schedule or emit. Once it is done, a
   *  call builds afresh (a reminder asked again later says what is new). */
  const builds = new Map<string, Promise<ReturnType<typeof buildReminder>>>();
  write("/api/reminders/:which", async (b, by, c) => {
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
    // By the day it runs, the date given or not (a retry may leave it out).
    const key = `${which}|${date ? runDay(date) : todayStr(now)}`;
    const had = builds.get(key);
    if (had) return { body: await had };
    const body = (async () => {
      if (deps.ordersFirst && which === "morning") deps.reads?.refresh(ORDERS_FRESH_MS);
      if (deps.idle) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([deps.idle().catch(() => undefined), new Promise((r) => { timer = setTimeout(r, IDLE_WAIT_MS); })]);
        clearTimeout(timer);
      }
      const own = which === "morning" && date ? spouseQuestion(db, deps.week.households.load(), await deps.household?.(), deps.attached?.() ?? null) : null;
      const built = buildReminder(db, deps.week, which as Which, now, { dryRun: false, by, emit, schedule: deps.schedule, date, link: deps.link, own });
      if (date) keepGiven(deps.week.households, built.facts.open_questions, runDay(date));
      return built;
    })();
    builds.set(key, body);
    try { return { body: await body }; } finally { builds.delete(key); }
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
    if (which === "morning") keepTimeAsked(db, emit, new Date().toISOString(), "app");
    return c.json({ ok: true, which, time: at });
  });
}
