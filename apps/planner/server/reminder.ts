// The reminder: what the 15:00 (tonight's dinner) and 19:00 (tomorrow's meals) messages say and do. Each one is whole on its
// own, sent as two messages (owner, 6 Dec): the plan (the meals it covers, Breakfast, Lunch, Dinner in that order, and "change
// any of this?"), then the shopping (the cart and the items bought a while ago, one numbered list). The daily items due tomorrow
// (milk, curd: by each item's own cycle) put on the cart, and the other items that may be running low asked together (at most ESTIMATE.maxAsks, each counted once per reminder; after two unanswered asks an item is
// snoozed instead). With "Order without asking" on, the confident ones go on the cart and every open cart is ordered. A dry
// run (the routine's "anything to say?") answers the same and changes nothing. Lines put on while an app's cart is being
// ordered go to a new open cart of that app (cart.ts setLine). The meals' dishes carry last time's note and their video link
// (messages.ts dishExtras). The afternoon one, the first of the day, also asks the next-day question (spec §5.7) about each
// dish on yesterday's plan the family had not eaten before: the only question the app asks about what was cooked (a plan is
// a suggestion; there is no "did you cook it" anywhere else). The evening one names tomorrow's brand-new dishes (placed as new
// by the plan) with "OK to make it, or swap?" (owner, 25 Nov); a swap is feedback.
import type { Hono } from "hono";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { house, item_events, items, library, order_lines, orders, slot_days, slot_dishes } from "./db/schema";
import { APP_NAMES, CART_SYNC, ESTIMATE, type GroceryApp } from "./db/constants";
import { dishKey } from "./dishText";
import { addDays, mondayOf, todayStr, weekdayLong } from "./dates";
import { getHouse, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import { dateOf, weekView, type MealView, type WeekDeps } from "./meals";
import { FEEDBACK_ANSWERED, FEEDBACK_ASKED } from "./dishBook";
import { dailyState, itemFor, itemStates, recomputeItem } from "./items";
import { dailyDue, isDue, pickAsks } from "./estimate";
import { cartOf, cartsView, emitAll, lineApp, lineFor, orderAnswer, orderCart, setLine, type Change, type LineRow } from "./cart";
import { normItem, packsFor, productFor } from "./products";
import { boughtItem, nightsAhead, PREP_RULES, prepMode, prepTonightLine, whenSaid } from "./core/prep";
import { plannedPrep, prepHabits } from "./core/prepBook";

/** The furthest evening ahead a prep is said (sprouts: two). */
const MAX_NIGHTS = Math.max(...Object.values(PREP_RULES).map((r) => r.nights));
/** A bought prep item is a need of its meal within these days (owner: "the cart always contains items needed for the next 3 days"). */
export const PREP_CART_DAYS = 3;
import { reminderMessages } from "./messages";
import { ordersToReadFirst } from "./ordersRead";
import { sayTime, timeAskLine, connectLineDue, CONNECT_LINE } from "./reminderAsks";

export const WHICH = ["afternoon", "evening"] as const;
export type Which = (typeof WHICH)[number];
export type Reminder = { which: Which; date: string /* the meals' date: today (afternoon) or tomorrow (evening) */;
  meals: MealView[]; added: { app: GroceryApp; item: string }[]; cart_items: string[];
  /** The items that may be running low, as the shopping message numbers them (`n`): the family's reply "1 3 2" maps by it. */
  asks: { n: number; item: string; days_ago: number; /** a bought prep item: the meal it is for */ for?: string }[]; delivery_gap: { app: string; rupees: number } | null;
  /** Evening only: what is done at home tonight for a meal ahead, at each kind's lead (core/prep.ts): sprouts two evenings ahead. */
  prep: string[];
  ordered: { order_id: string; app: GroceryApp; message: string }[]; empty: boolean;
  /** Afternoon only: yesterday's untried dishes asked about (spec §5.7), each placement once, at most FEEDBACK_MAX (an older
   *  one carried over says its `day`); the answer goes to tell
   *  { date, slot, dish, made, liked?, again? }. `from`: a planner suggestion, or a dish from a reel or link the family sent. */
  feedback: { date: string; slot: string; dish: string; from: "suggestion" | "reel"; /** a day before yesterday: its weekday */ day?: string }[];
  /** Evening only: tomorrow's brand-new dishes, asked "OK to make it, or swap?" (owner, 25 Nov); a swap or a no goes to
   *  tell, an OK needs no call. `meal`: the slot as the text says it; `like`: always null now. */
  new_dishes: { date: string; slot: string; dish: string; meal: string; like: string | null }[];
  /** What the agent sends, each its own message, in order, word for word: the plan, then the shopping (left out when there
   *  is no cart and nothing to ask). No block: the stock check is the shopping message's numbered list, in every chat. */
  messages: string[];
  carts: { order_id: string; app: GroceryApp; status: "open" | "ordering"; lines: LineRow[]; sync: boolean }[] };

const LOW_NOTE = "might be running low";
const DAY_MS = 86_400_000;
const utc = (date: string) => { const [y, m, d] = date.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const daysBetween = (from: string, to: string) => Math.round((utc(to) - utc(from)) / DAY_MS);

/** Thrown inside a dry run's transaction, so everything it wrote is rolled back. */
class DryRun extends Error {}

/** The items (normalised) with a line of qty above 0 on a cart in one of `statuses`; with `forDate`, only lines for that date. */
function onCarts(tx: Db, statuses: string[], forDate?: string): Set<string> {
  const rows = tx.select({ item: order_lines.item, qty: order_lines.qty, for_date: order_lines.for_date }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(inArray(orders.status, statuses)).all();
  return new Set(rows.filter((l) => (forDate ? l.for_date === forDate : (l.qty ?? 0) > 0)).map((l) => normItem(l.item)));
}

/** The daily items an order she said yes to (ordering, placed, paid) brings for `day` already: a line of the item for an
 *  earlier date that, by the item's cycle, lasts through `day` (curd every 2 days, ordered for Tuesday, is Wednesday's too).
 *  Needed because an order placed for tomorrow is bought on the day it is placed (cart.ts markPlaced), a day before it is
 *  used: its run-out alone would put the item on again a day early, every cycle. */
function lastingThrough(tx: Db, daily: { item: string; lasts_days: number | null }[], day: string): Set<string> {
  const lasts = new Map(daily.map((i) => [i.item, i.lasts_days]));
  const rows = tx.select({ item: order_lines.item, qty: order_lines.qty, for_date: order_lines.for_date }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(inArray(orders.status, ["ordering", "placed", "paid"])).all();
  return new Set(rows.filter((l) => {
    const n = lasts.get(normItem(l.item));
    return n != null && (l.qty ?? 0) > 0 && !!l.for_date && l.for_date < day && addDays(l.for_date, Math.max(1, Math.round(n))) > day;
  }).map((l) => normItem(l.item)));
}

/** The meals a reminder covers: tonight's dinner when it is cooked (afternoon); every meal of tomorrow (evening). */
function coveredMeals(tx: Db, d: WeekDeps, which: Which, date: string): MealView[] {
  const day = weekView(tx, d, mondayOf(date)).days.find((x) => x.date === date)?.meals ?? [];
  return which === "afternoon" ? day.filter((m) => m.slot.toLowerCase() === "dinner" && !m.ordered_in && m.dishes.length)
    : day.filter((m) => m.ordered_in || m.dishes.length);
}

/** At most this many next-day questions in one reminder (owner 24 Nov): the most recent placements; the rest wait for a
 *  later day's reminder, up to FEEDBACK_CARRY_DAYS days back. */
export const FEEDBACK_MAX = 3;
export const FEEDBACK_CARRY_DAYS = 2;

type Placed = { id: string; date: string; slot: string; dish: string; asked: number };
/** The dishes placed as new to the family between two dates, cooked at home, with their question's state. */
function newPlacements(tx: Db, from: string, to: string): Placed[] {
  return tx.select({ id: slot_dishes.id, date: slot_days.date, slot: slot_days.slot, dish: slot_dishes.dish, asked: slot_dishes.feedback_asked })
    .from(slot_dishes).innerJoin(slot_days, eq(slot_dishes.slot_day_id, slot_days.id))
    .where(and(eq(slot_dishes.new, 1), sql`${slot_days.skip} IS NULL`, sql`${slot_days.date} >= ${from}`, sql`${slot_days.date} <= ${to}`))
    .orderBy(asc(slot_days.date), asc(slot_dishes.position)).all().map((x) => ({ ...x, date: x.date!, asked: x.asked ?? 0 }));
}
/** The dish names the family said they do not want again. */
const notWanted = (tx: Db): Set<string> => new Set(tx.select({ key: library.key }).from(library).where(eq(library.disliked, 1)).all().map((r) => r.key));

/** The next-day question (spec §5.7): each dish on yesterday's plan placed as new to the family, each placement once, one dish
 *  once, at most FEEDBACK_MAX a reminder, the most recent first; the others are asked by a later day's reminder while at most
 *  FEEDBACK_CARRY_DAYS days older. Worked out day by day from the oldest, so the same reminder built again answers the same; a
 *  placement is marked asked as its reminder is built, and the family's answer through tell marks it answered. */
export function feedbackAsks(tx: Db, yesterday: string, by: string, changes: Change[]): Reminder["feedback"] {
  const from = addDays(yesterday, -14);
  const gone = notWanted(tx);
  const placed = newPlacements(tx, from, yesterday).filter((x) => x.asked > 0 || !gone.has(dishKey(x.dish)));
  const taken = new Set<string>();
  let mine: Placed[] = [];
  for (let day = from; day <= yesterday; day = addDays(day, 1)) {
    const pool = placed.filter((x) => x.date <= day && x.date >= addDays(day, -FEEDBACK_CARRY_DAYS) && !taken.has(x.id)).reverse();
    const pick: Placed[] = [];
    for (const x of pool) if (pick.length < FEEDBACK_MAX && !pick.some((y) => dishKey(y.dish) === dishKey(x.dish))) pick.push(x);
    for (const x of pick) taken.add(x.id);
    mine = pick;
  }
  const out: Reminder["feedback"] = [];
  for (const x of mine) {
    if (x.asked >= FEEDBACK_ANSWERED || gone.has(dishKey(x.dish))) continue;
    out.push({ date: x.date, slot: x.slot, dish: x.dish, from: "suggestion", ...(x.date !== yesterday ? { day: weekdayLong(x.date) } : {}) });
    if (!x.asked) {
      tx.update(slot_dishes).set({ feedback_asked: FEEDBACK_ASKED }).where(eq(slot_dishes.id, x.id)).run();
      changes.push(["slot_dishes", x.id, "update", by]);
    }
  }
  return out.reverse();
}

/** Tomorrow's brand-new dishes (owner, 25 Nov): each placement marked new, not answered yet and still wanted. Reads only, so
 *  the same reminder built again asks the same. */
export function tomorrowNewDishes(tx: Db, date: string): Reminder["new_dishes"] {
  const gone = notWanted(tx);
  return newPlacements(tx, date, date).filter((x) => x.asked < FEEDBACK_ANSWERED && !gone.has(dishKey(x.dish)))
    .map((x) => ({ date, slot: x.slot, dish: x.dish, meal: mealWord(x.slot), like: null }));
}

/** A meal as the text says it: a main meal in lower case ("breakfast"), another as named ("Leo's tiffin"). */
const mealWord = (slot: string): string => (["breakfast", "lunch", "dinner"].includes(slot.trim().toLowerCase()) ? slot.toLowerCase() : slot);


/** The evening reminder's once-only lines, at the end of its last message: the reminder time asked once, and, for a home that
 *  never connected a grocery app, the connect offer once. Each is kept (time_asked_at; setup.grocery.reofferedAt) as the reminder
 *  is built for real, under this reminder's key, so the agent's second call of the same reminder says the same lines; a dry run
 *  keeps nothing. */
function withOnceLines(tx: Db, d: WeekDeps, key: string, messages: string[], by: string, changes: Change[], dry: boolean, now: Date): string[] {
  const h = getHouse(tx);
  const lines: string[] = [];
  if (!h.time_asked_at || h.time_asked_at === key) {
    lines.push(timeAskLine(h.evening_time));
    if (!dry && !h.time_asked_at) { tx.update(house).set({ time_asked_at: key, updated_at: now.toISOString(), updated_by: by }).where(eq(house.id, h.id)).run(); changes.push(["house", h.id, "update", by]); }
  }
  const stored = d.households.load();
  if (connectLineDue(stored, shoppingApps(tx), key)) {
    lines.push(CONNECT_LINE);
    if (!dry && stored.setup.grocery?.reofferedAt !== key) d.households.save({ ...stored, setup: { ...stored.setup, grocery: { ...stored.setup.grocery, reofferedAt: key } } }, "app");
  }
  if (!lines.length) return messages;
  return [...messages.slice(0, -1), `${messages[messages.length - 1]}\n\n${lines.join("\n\n")}`];
}

type Schedule = (key: string, run: null, ms: number) => void;

/** The day a reminder runs on, from its `date` (the meals' date): the afternoon's is that day, the evening's the day before. */
const runDay = (which: Which, date: string): string => (which === "afternoon" ? date : addDays(date, -1));

function build(tx: Db, d: WeekDeps, which: Which, now: Date, by: string, changes: Change[], schedule?: Schedule, given?: string, dry = false): Reminder {
  const today = given ? runDay(which, given) : todayStr(now), tomorrow = addDays(today, 1);
  const date = which === "afternoon" ? today : tomorrow, key = `${date}:${which}`;
  const opts = { changes, at: now };
  const shop = shoppingApps(tx);
  // A follows-plan item's run-out comes from the final plan, which may have changed since it was last worked out: worked out
  // again before anything below reads it (inside this transaction, so a dry run keeps none of it).
  for (const it of tx.select().from(items).where(eq(items.follows_plan, 1)).all()) {
    const row = recomputeItem(tx, it.id, today);
    if (row.run_out !== it.run_out) changes.push(["items", it.id, "update", by]);
  }
  // The daily items with a cycle (from the house's purchases, else as the family stated it): what goes on the cart by itself.
  const daily = tx.select().from(items).where(eq(items.group, "daily")).orderBy(asc(items.created_at), sql`rowid`).all().filter((i) => i.lasts_days != null);

  // The meals, in the day's order (meals.ts weekView). Their ingredients are not asked about (owner, 6 Dec).
  const meals = coveredMeals(tx, d, which, date);

  // Prep ahead (owner, 11 Dec). Done at home: the evening's "Tonight:" line, said as many evenings ahead as its kind needs (sprouts
  // two). Bought ready: the item is a need of its meal within the next PREP_CART_DAYS days, on the cart only when its stock may
  // be low (below), never its own reminder line.
  const habits = prepHabits(tx);
  const prep = which === "evening" ? [...new Set(plannedPrep(tx, tomorrow, addDays(today, MAX_NIGHTS))
    .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) === today; })
    .sort((a, b) => a.date.localeCompare(b.date)).map((x) => prepTonightLine(x.dish, x.prep, x.slot, x.date, today)))] : [];
  const boughtPrep = new Map<string, { item: string; date: string; when: string }>();
  for (const x of plannedPrep(tx, tomorrow, addDays(today, PREP_CART_DAYS)).sort((a, b) => a.date.localeCompare(b.date))) {
    const item = prepMode(habits, x.prep, x.dish) === "buy" ? boughtItem(x.dish, x.prep) : null;
    if (item && !boughtPrep.has(normItem(item))) boughtPrep.set(normItem(item), { item, date: x.date, when: whenSaid(x.date, today, x.slot) });
  }

  // The daily items due tomorrow by their cycle, at the usual amount, unless a line of the item for tomorrow is already on a
  // cart (her own qty there stands), or one she said yes to for an earlier day still lasts through tomorrow.
  const added: Reminder["added"] = [];
  const forTomorrow = onCarts(tx, ["open", "ordering", "placed", "paid"], tomorrow);
  const lasting = lastingThrough(tx, daily, tomorrow);
  for (const it of daily) {
    if (!dailyDue(dailyState(it), tomorrow, today) || forTomorrow.has(it.item) || lasting.has(it.item)) continue;
    const app = lineApp(tx, it), p = productFor(tx, it.name, app);
    const packs = (p && it.usual_amount != null ? packsFor(it.usual_amount, it.unit, p.pack_amount, p.pack_unit) : null) ?? 1;
    const open = cartOf(tx, app, "open"), had = open ? lineFor(tx, open.id, it.name) : null;
    const row = setLine(tx, { item: it.name, qty: Math.max(packs, had?.qty ?? 0), app, source: "everyday", for_date: tomorrow }, by, opts)!;
    forTomorrow.add(it.item);
    added.push({ app, item: row.item });
  }

  // Running low: the due items not on a cart, the daily items just put on included.
  const onCartNow = onCarts(tx, ["open", "ordering"]);
  const states = itemStates(tx, today).filter((s) => !onCartNow.has(normItem(s.name)));
  const asks: Reminder["asks"] = [];
  // A bought prep item for a meal in the next days: low when nothing says it lasts past that meal (never bought, not sure, or
  // running out by then); one asked about today already is not asked again (the 15:00 and 19:00 reminders), but an agent's
  // retry of this same reminder asks it again.
  const prepLow = [...boughtPrep.values()].flatMap((p) => {
    if (onCartNow.has(normItem(p.item))) return [];
    const had = itemFor(tx, p.item);
    const it = had ?? itemFor(tx, p.item, { create: true, group: "few_days" })!;
    if (!had) changes.push(["items", it.id, "insert", by]);
    if (it.group === "daily" || it.subscription || it.dont_ask || (it.snoozed_until && it.snoozed_until >= p.date)) return [];
    if (it.confident && it.run_out && it.run_out > p.date) return [];
    const askedToday = it.last_ask_key !== key && tx.select().from(item_events).where(and(eq(item_events.item_id, it.id), eq(item_events.kind, "ask"), eq(item_events.date, today))).get();
    return askedToday ? [] : [{ ...p, it }];
  });
  if (shop.order_without_asking) {
    for (const p of prepLow) {
      const app = lineApp(tx, p.it);
      setLine(tx, { item: p.it.name, qty: 1, app, source: "low", for_note: `for ${p.when}` }, by, opts);
      added.push({ app, item: p.it.name });
    }
    // Confident due items are ordered, not asked.
    for (const s of states.filter((s) => isDue(s, date)).sort((x, y) => x.run_out!.localeCompare(y.run_out!))) {
      const app = lineApp(tx, itemFor(tx, s.name));
      setLine(tx, { item: s.name, qty: 1, app, source: "low", for_note: LOW_NOTE }, by, opts);
      added.push({ app, item: s.name });
    }
  } else {
    const done = new Set<string>(prepLow.map((p) => p.it.id));
    for (const p of prepLow.slice(0, ESTIMATE.maxAsks)) {
      if (p.it.last_ask_key !== key) {
        tx.update(items).set({ last_ask_key: key, updated_at: now.toISOString(), updated_by: by }).where(eq(items.id, p.it.id)).run();
        const ev = tx.insert(item_events).values({ item_id: p.it.id, date: today, kind: "ask", updated_by: by }).returning().get();
        changes.push(["item_events", ev.id, "insert", by]);
      }
      asks.push({ n: asks.length + 1, item: p.it.name, days_ago: 0, for: p.when });
      const open = cartOf(tx, lineApp(tx, p.it), "open");
      if (!(open && lineFor(tx, open.id, p.it.name))) setLine(tx, { item: p.it.name, qty: 0, source: "low", for_note: `for ${p.when}` }, by, opts);
    }
    while (asks.length < ESTIMATE.maxAsks) {
      const next = pickAsks(states.filter((s) => !done.has(s.id)), date)[0];
      if (!next) break;
      done.add(next.id);
      const it = tx.select().from(items).where(eq(items.id, next.id)).get()!;
      // Asked already for this same reminder (an agent retry): asked again, not counted again.
      if (it.last_ask_key !== key) {
        if ((it.asks_unanswered ?? 0) >= ESTIMATE.unansweredLimit) {
          // Two asks went unanswered: snoozed for its group's default, not counted either way, and its waiting line goes.
          const days = ESTIMATE.snoozeDays[it.group as keyof typeof ESTIMATE.snoozeDays] ?? 1;
          tx.update(items).set({ snoozed_until: addDays(today, days), asks_unanswered: 0, updated_at: now.toISOString(), updated_by: by }).where(eq(items.id, it.id)).run();
          const ev = tx.insert(item_events).values({ item_id: it.id, date: today, kind: "unanswered", updated_by: by }).returning().get();
          changes.push(["item_events", ev.id, "insert", by]);
          for (const o of tx.select().from(orders).where(eq(orders.status, "open")).all()) {
            const l = lineFor(tx, o.id, it.name);
            if (l && l.source === "low" && !l.qty) { tx.delete(order_lines).where(eq(order_lines.id, l.id)).run(); changes.push(["order_lines", l.id, "delete", by]); }
          }
          recomputeItem(tx, it.id, today);
          changes.push(["items", it.id, "update", by]);
          continue;
        }
        tx.update(items).set({ asks_unanswered: (it.asks_unanswered ?? 0) + 1, last_ask_key: key, updated_at: now.toISOString(), updated_by: by }).where(eq(items.id, it.id)).run();
        const ev = tx.insert(item_events).values({ item_id: it.id, date: today, kind: "ask", updated_by: by }).returning().get();
        changes.push(["item_events", ev.id, "insert", by]);
        recomputeItem(tx, it.id, today);
        changes.push(["items", it.id, "update", by]);
      }
      asks.push({ n: asks.length + 1, item: it.name, days_ago: daysBetween(it.last_bought ?? today, today) });
      // On its app's open cart at 0 (shown, not ordered) until she answers; a retry leaves the line as it is.
      const open = cartOf(tx, lineApp(tx, it), "open");
      if (!(open && lineFor(tx, open.id, it.name))) setLine(tx, { item: it.name, qty: 0, source: "low", for_note: LOW_NOTE }, by, opts);
    }
  }

  // The carts this reminder changed are copied to their apps by the agent: the apps the family has signed in to.
  const touched = new Set(changes.filter((c) => c[0] === "orders").map((c) => c[1]));
  // Order without asking: each open cart is ordered as her yes would order it (cart.ts orderCart). An app with an order still
  // being placed keeps its open cart open, ordered at the next yes. `ordered` is every cart this reminder ordered, so a retry
  // answers the same.
  if (shop.order_without_asking) {
    // Only on an app the family has signed in to: the agent cannot check out on one it is not connected to.
    for (const c of cartsView(tx).carts) if (c.status === "open" && shop.connected.includes(c.app as GroceryApp)) orderCart(tx, c.app as GroceryApp, by, { ...opts, reminder_key: key, schedule });
  }
  const ordered: Reminder["ordered"] = tx.select().from(orders).where(and(eq(orders.status, "ordering"), eq(orders.reminder_key, key))).all()
    .map((o) => { const a = orderAnswer(tx, o); return { order_id: o.id, app: o.app as GroceryApp, message: a.message }; });

  const all = cartsView(tx).carts;
  const open = all.filter((c) => c.status === "open" && c.lines.some((l) => (l.qty ?? 0) > 0));
  const cart_items = [...new Set(open.flatMap((c) => c.lines.filter((l) => (l.qty ?? 0) > 0).map((l) => l.item)))];
  const short = open.find((c) => (c.delivery_gap ?? 0) > 0);
  const carts = all.map((c) => ({ order_id: c.order_id, app: c.app as GroceryApp, status: c.status as "open" | "ordering", lines: c.lines,
    sync: c.status === "open" && CART_SYNC[c.app as GroceryApp] && shop.connected.includes(c.app as GroceryApp) && touched.has(c.order_id) }));
  const feedback = which === "afternoon" ? feedbackAsks(tx, addDays(today, -1), by, changes) : [];
  const new_dishes = which === "evening" && meals.length ? tomorrowNewDishes(tx, date) : [];
  const r: Reminder = { which, date, meals, added, cart_items, asks, new_dishes, prep,
    delivery_gap: short ? { app: APP_NAMES[short.app as GroceryApp] ?? short.app, rupees: short.delivery_gap! } : null, ordered,
    empty: !meals.length && !prep.length && !cart_items.length && !asks.length && !ordered.length && !feedback.length, feedback, messages: [], carts };
  r.messages = reminderMessages(r);
  if (which === "evening" && !r.empty && r.messages.length) r.messages = withOnceLines(tx, d, key, r.messages, by, changes, dry, now);
  return r;
}

/** The reminder `which` at `now`. With `dryRun` nothing is kept (everything is rolled back) and the answer is the same; else
 *  the changes are told to `emit` once they are committed, and a cart it orders drops its app's waiting copy (`schedule`).
 *  `date`: the reminder's date (its meals' day) as the routine that woke the agent worked it out, so the agent's call builds
 *  the reminder the routine checked even when it runs after midnight; without it, the reminder of `now`. */
export function buildReminder(db: Db, d: WeekDeps, which: Which, now: Date, opts: { dryRun: boolean; by?: string; emit?: Emit; schedule?: Schedule; date?: string }): Reminder {
  const changes: Change[] = [];
  let out = null as Reminder | null;
  try {
    db.transaction((tx) => {
      out = build(tx as unknown as Db, d, which, now, opts.by ?? "app", changes, opts.dryRun ? undefined : opts.schedule, opts.date, opts.dryRun);
      if (opts.dryRun) throw new DryRun();
    });
  } catch (e) {
    if (!(e instanceof DryRun)) throw e;
  }
  if (!opts.dryRun && opts.emit) emitAll(opts.emit, changes);
  return out!;
}

/** get_reminder's answer when orders are to be read first. */
export const READ_FIRST = "Step 1 first: read these apps' past orders since `since` (3 months back for an app not in it) and give them to import_order_history, one app a call, oldest first; then call get_reminder again with the same date. An app whose connector cannot read orders, or has nothing new: call get_reminder again and go on.";

/** get_reminder { which, date? } → POST /api/reminders/:which: the reminder, for real. `date` is the one the routine's wake
 *  carried; only a reminder of today's run or yesterday's (a wake held past midnight) is built, any other date is refused. */
export function mountReminderRoutes(hono: Hono<any>, db: Db, emit: Emit,
  deps: { week: WeekDeps; now?: () => Date; schedule?: (key: string, run: (() => void) | null, ms: number) => void; ordersFirst?: boolean }) {
  const write = writeRoutes(hono);
  write("/api/reminders/:which", (b, by, c) => {
    const which = c.req.param("which") ?? "";
    if (!(WHICH as readonly string[]).includes(which)) refuse(`which must be one of: ${WHICH.join(", ")}`);
    const now = (deps.now ?? (() => new Date()))();
    let date: string | undefined;
    if (b?.date != null) {
      date = dateOf(b.date, "date");
      const today = todayStr(now);
      if (![today, addDays(today, -1)].includes(runDay(which as Which, date))) refuse(`date ${date} is not the date of today's ${which} reminder or yesterday's: send the date the wake gave`);
    }
    // Order history first (ordersRead.ts): once per run, when a connected app was not read by this caller lately.
    if (deps.ordersFirst) {
      const unread = ordersToReadFirst(by, `${which}|${date ?? todayStr(now)}|${by}`, shoppingApps(db).connected, now.getTime());
      if (unread.length) return { body: { read_orders_first: unread, next: READ_FIRST } };
    }
    return { body: buildReminder(db, deps.week, which as Which, now, { dryRun: false, by, emit, schedule: deps.schedule, date }) };
  });
}

/** The platform's routine call (SDK F2: platform.routines.setDailyTime). Both `routines` and `setDailyTime` are optional: an
 *  older Flock has neither (or answers 404), which is a failure here, never a throw. */
// Narrow cast: the app's local SDK types may not carry `routines` yet (final review removes it).
type SetDailyTime = (routineId: string, time: string) => Promise<{ ok: boolean; status?: number } | null | undefined>;
export async function changeReminderTime(platform: unknown, time: string): Promise<boolean> {
  const routines = (platform as { routines?: { setDailyTime?: SetDailyTime } } | null | undefined)?.routines;
  if (typeof routines?.setDailyTime !== "function") return false;
  try { return !!(await routines.setDailyTime.call(routines, "evening-reminder", time))?.ok; } catch { return false; }
}

/** set_reminder_time { time: "HH:MM" } → POST /api/reminder-time: the person's new time for the evening reminder, set on Flock;
 *  kept on the house at once, so the line that names the time stays right. { ok, said }, or { ok: false } when Flock would not. */
export function mountReminderTimeRoute(hono: Hono<any>, db: Db, emit: Emit, deps: { platform?: () => unknown }) {
  hono.post("/api/reminder-time", async (c) => {
    const b = await c.req.json().catch(() => null);
    const time = typeof b?.time === "string" ? b.time.trim() : "";
    const m = /^(\d{1,2}):(\d{2})$/.exec(time);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return c.json({ error: "time must be 24-hour HH:MM, like 20:00", code: "APP_REFUSED" }, 400);
    const at = `${m[1].padStart(2, "0")}:${m[2]}`;
    if (!(await changeReminderTime(deps.platform?.(), at))) return c.json({ ok: false });
    const h = getHouse(db as Db);
    db.update(house).set({ evening_time: at, updated_at: new Date().toISOString(), updated_by: "app" }).where(eq(house.id, h.id)).run();
    emit("house", h.id, "update", "app");
    return c.json({ ok: true, said: `Done. I'll send it at ${sayTime(at)} from now on.` });
  });
}
