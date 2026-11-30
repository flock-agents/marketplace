// The reminder: what the 15:00 (tonight's dinner) and 19:00 (tomorrow's meals) messages say and do. Each one is whole on its
// own: the meals it covers and the ingredients to check, the daily items due tomorrow (milk, curd: by each item's own cycle)
// put on the cart, and the other items that may be
// running low asked together (at most ESTIMATE.maxAsks, each counted once per reminder; after two unanswered asks an item is
// snoozed instead). With "Order without asking" on, the confident ones go on the cart and every open cart is ordered. A dry
// run (the routine's "anything to say?") answers the same and changes nothing. Lines put on while an app's cart is being
// ordered go to a new open cart of that app (cart.ts setLine). The meals' dishes carry last time's note and their video link
// (messages.ts dishExtras). The afternoon one, the first of the day, also asks the next-day question (spec §5.7) about each
// dish on yesterday's plan the family had not eaten before: the only question the app asks about what was cooked (a plan is
// a suggestion; there is no "did you cook it" anywhere else). The evening one names tomorrow's brand-new dishes (a planner
// suggestion the family never had, placed as new) with "OK to make it, or swap?" (owner, 25 Nov); the answer is
// record_feedback's `answer`.
import type { Hono } from "hono";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { item_events, items, order_lines, orders, slot_dishes } from "./db/schema";
import { APP_NAMES, CART_SYNC, ESTIMATE, type GroceryApp } from "./db/constants";
import { listLibrary, listSlotDays, listSlots, type LibraryDish } from "./slotStore";
import { markFeedback } from "./route/savePoint";
import { dishKey } from "./dishText";
import { prepOf, type Prep } from "./kinds";
import { addDays, mondayOf, todayStr, weekdayLong } from "./dates";
import { refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import { dateOf, weekView, type MealView } from "./meals";
import { dailyState, itemFor, itemStates, recomputeItem } from "./items";
import { dailyDue, isDue, pickAsks } from "./estimate";
import { cartOf, cartsView, emitAll, lineApp, lineFor, orderAnswer, orderCart, setLine, type Change, type LineRow } from "./cart";
import { normItem, packsFor, productFor } from "./products";
import { reminderText, stockBlock } from "./messages";

export const WHICH = ["afternoon", "evening"] as const;
export type Which = (typeof WHICH)[number];
export type Reminder = { which: Which; date: string /* the meals' date: today (afternoon) or tomorrow (evening) */;
  meals: MealView[]; ask_ingredients: string[]; added: { app: GroceryApp; item: string }[]; cart_items: string[];
  asks: { item: string; days_ago: number }[]; delivery_gap: { app: string; rupees: number } | null;
  ordered: { order_id: string; app: GroceryApp; message: string }[]; empty: boolean;
  /** Afternoon only: yesterday's untried dishes asked about (spec §5.7), each placement once, at most FEEDBACK_MAX (an older
   *  one carried over says its `day`); the answer is record_feedback
   *  { date, slot, dish, made, liked?, again? }. `from`: a planner suggestion, or a dish from a reel or link the family sent. */
  feedback: { date: string; slot: string; dish: string; from: "suggestion" | "reel"; /** a day before yesterday: its weekday */ day?: string }[];
  /** Evening only: tomorrow's brand-new dishes, asked "OK to make it, or swap?" (owner, 25 Nov); the answer is record_feedback
   *  { date, slot, dish, answer: ok | swap | dont_like }. `meal`: the slot as the text says it; `like`: the family's own dish
   *  of the same kind at that meal, null when they have none. */
  new_dishes: { date: string; slot: string; dish: string; meal: string; like: string | null }[];
  /** Evening only: what tomorrow's dishes need tonight (design C6), each dish once, at its first meal as said. */
  prep: { dish: string; meal: string; prep: Prep }[];
  text: string /* WhatsApp: numbered */; app_text: string; block: object | null /* flock-ui JSON */;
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
function coveredMeals(tx: Db, which: Which, date: string): MealView[] {
  const day = weekView(tx, mondayOf(date)).days.find((d) => d.date === date)?.meals ?? [];
  // The afternoon covers tonight's dinner and every add-on to it (a person's own dinner is cooked even when the family's is
  // ordered in).
  const dinner = new Set(["Dinner", ...listSlots(tx, { all: true }).filter((s) => s.kind === "addon" && s.addon_of === "Dinner").map((s) => s.name)]);
  return which === "afternoon" ? day.filter((m) => dinner.has(m.slot) && !m.ordered_in && m.dishes.length)
    : day.filter((m) => m.ordered_in || m.dishes.length);
}

/** At most this many next-day questions in one reminder (owner 24 Nov): the most recent placements; the rest wait for a
 *  later day's reminder, up to FEEDBACK_CARRY_DAYS days back. */
export const FEEDBACK_MAX = 3;
export const FEEDBACK_CARRY_DAYS = 2;

/** The next-day question (spec §5.7): each dish on yesterday's plan (`yesterday`) the family had not eaten before (`untried`:
 *  a planner suggestion, or a dish saved from a reel or link they sent; never one named in the interview, never one they
 *  disliked), each placement once, one dish once. At most FEEDBACK_MAX a reminder, the most recent placements first (owner
 *  24 Nov: a short slot's new dishes can make many); the others stay unasked (feedback_asked 0) and are asked by a later
 *  day's reminder, while they are at most FEEDBACK_CARRY_DAYS days older than its yesterday ("Monday's plan had ...").
 *  Which reminder asks which placement is worked out the same way every time, day by day from the oldest, so the same
 *  reminder built again (the agent's second get_reminder) answers the same; a placement is marked asked (feedback_asked 1)
 *  as its reminder is built, and record_feedback sets 2. */
export function feedbackAsks(tx: Db, yesterday: string, by: string, changes: Change[]): Reminder["feedback"] {
  type Placed = { id: string; date: string; slot: string; dish: string; from: "suggestion" | "reel" };
  // Two weeks back: enough days before the carry window for each day's share to come out as it did on that day.
  const from = addDays(yesterday, -14);
  // Every placement that was or is a question: an untried dish not disliked nor named in the interview, or one asked already.
  const placed: Placed[] = [];
  for (const d of listSlotDays(tx, { from, to: yesterday })) {
    if (d.skip) continue;
    for (const x of d.dishes) {
      const asked = tx.select({ v: slot_dishes.feedback_asked }).from(slot_dishes).where(eq(slot_dishes.id, x.id)).get()?.v ?? 0;
      const rows = listLibrary(tx, { names: [x.dish] });
      const row = rows.find((r) => r.slot.trim().toLowerCase() === d.slot.trim().toLowerCase()) ?? rows[0];
      if (!row || row.origin === "setup_named") continue;
      if (!asked && (!row.untried || row.disliked)) continue;
      placed.push({ id: x.id, date: d.date!, slot: d.slot, dish: x.dish, from: row.origin === "family_added" ? "reel" : "suggestion" });
    }
  }
  const answered = (x: Placed) => (tx.select({ v: slot_dishes.feedback_asked }).from(slot_dishes).where(eq(slot_dishes.id, x.id)).get()?.v ?? 0) > 1;
  // Each day's reminder from the oldest: the most recent placements of its window not taken by an earlier day, one per dish.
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
    if (answered(x)) continue;
    // Only now askable: still untried and not disliked (an answer to another placement of the dish may have settled it).
    const rows = listLibrary(tx, { names: [x.dish] });
    const row = rows.find((r) => r.slot.trim().toLowerCase() === x.slot.trim().toLowerCase()) ?? rows[0];
    if (!row?.untried || row.disliked) continue;
    out.push({ date: x.date, slot: x.slot, dish: x.dish, from: x.from, ...(x.date !== yesterday ? { day: weekdayLong(x.date) } : {}) });
    const asked = tx.select({ v: slot_dishes.feedback_asked }).from(slot_dishes).where(eq(slot_dishes.id, x.id)).get()?.v ?? 0;
    if (!asked) markFeedback(tx, x.id, 1, by, changes);
  }
  // Most recent last in the message reads oddly: in plan order (oldest first).
  return out.reverse();
}

/** The family's own dish a new one is like: at the same meal, of the same kind, the same sub-kind first; never one the
 *  planner suggested and they have not kept, nor one they dislike. */
function likeOf(lib: LibraryDish[], row: LibraryDish): string | null {
  if (!row.kind) return null;
  const same = (a: string | null, b: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();
  const theirs = lib.filter((r) => r.key !== row.key && same(r.slot, row.slot) && same(r.kind, row.kind) && !r.untried && !r.disliked && r.origin !== "planner_suggested");
  return (theirs.find((r) => same(r.sub, row.sub)) ?? theirs[0])?.name ?? null;
}

/** Tomorrow's brand-new dishes (owner, 25 Nov): each placement marked new whose dish is a planner suggestion still untried
 *  and not disliked, not answered yet (feedback_asked 2). One already said OK to is the family's own and is not asked again;
 *  a dish they named or sent, a staple and a pinned dish are never new. Reads only, so the same reminder built again (the
 *  agent's second get_reminder, a dry run) asks the same. */
export function tomorrowNewDishes(tx: Db, date: string): Reminder["new_dishes"] {
  const slots = listSlots(tx, { all: true }), lib = listLibrary(tx);
  const out: Reminder["new_dishes"] = [];
  for (const d of listSlotDays(tx, { from: date, to: date })) {
    if (d.skip) continue;
    for (const x of d.dishes) {
      if (!x.new) continue;
      const answered = (tx.select({ v: slot_dishes.feedback_asked }).from(slot_dishes).where(eq(slot_dishes.id, x.id)).get()?.v ?? 0) > 1;
      const rows = lib.filter((r) => r.key === dishKey(x.dish));
      const row = rows.find((r) => r.slot.trim().toLowerCase() === d.slot.trim().toLowerCase()) ?? rows[0];
      if (answered || !row || row.origin !== "planner_suggested" || !row.untried || row.disliked) continue;
      out.push({ date, slot: d.slot, dish: x.dish, meal: mealWord(slots, d.slot), like: likeOf(lib, row) });
    }
  }
  return out;
}

/** A meal as the text says it: a main meal in lower case ("breakfast"), another as named ("Leo's tiffin"). */
function mealWord(slots: { name: string; kind: string }[], slot: string): string {
  const s = slots.find((x) => x.name.trim().toLowerCase() === slot.trim().toLowerCase());
  return s?.kind === "main" ? slot.toLowerCase() : slot;
}

/** What tomorrow's cooked dishes need tonight (soaking, a batter, a marinade): the dish's row at its meal, else its catalog
 *  item (kinds.ts prepOf). Each dish once, at its first meal. */
export function tomorrowPrep(tx: Db, meals: MealView[]): Reminder["prep"] {
  const slots = listSlots(tx, { all: true }), lib = listLibrary(tx);
  const out: Reminder["prep"] = [];
  for (const m of meals) for (const x of m.ordered_in ? [] : m.dishes) {
    if (out.some((p) => dishKey(p.dish) === dishKey(x.name))) continue;
    const rows = lib.filter((r) => r.key === dishKey(x.name));
    const row = rows.find((r) => r.slot.trim().toLowerCase() === m.slot.trim().toLowerCase()) ?? rows[0];
    const prep = prepOf({ name: x.name, prep: row?.prep, catalog_item: row?.catalog_item });
    if (prep) out.push({ dish: x.name, meal: mealWord(slots, m.slot), prep });
  }
  return out;
}

type Schedule = (key: string, run: null, ms: number) => void;

/** The day a reminder runs on, from its `date` (the meals' date): the afternoon's is that day, the evening's the day before. */
const runDay = (which: Which, date: string): string => (which === "afternoon" ? date : addDays(date, -1));

function build(tx: Db, which: Which, now: Date, by: string, changes: Change[], schedule?: Schedule, given?: string): Reminder {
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
  const onCart = onCarts(tx, ["open", "ordering"]);
  // The daily items with a cycle (from the house's purchases, else as the family stated it): what goes on the cart by itself.
  const daily = tx.select().from(items).where(eq(items.group, "daily")).orderBy(asc(items.created_at), sql`rowid`).all().filter((i) => i.lasts_days != null);

  // The meals, and their ingredients to check: not a daily item with a cycle, not monthly, not subscribed, not on a cart already.
  const meals = coveredMeals(tx, which, date);
  const everyday = new Set(daily.map((i) => i.item));
  const ask_ingredients: string[] = [], seen = new Set<string>();
  for (const m of meals) for (const d of m.dishes) for (const i of d.ingredients) {
    const k = normItem(i.item);
    if (seen.has(k)) continue;
    seen.add(k);
    const it = itemFor(tx, i.item);
    if (everyday.has(k) || it?.group === "monthly" || it?.subscription || onCart.has(k)) continue;
    ask_ingredients.push(i.item.trim());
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
  if (shop.order_without_asking) {
    // Confident due items are ordered, not asked.
    for (const s of states.filter((s) => isDue(s, date)).sort((x, y) => x.run_out!.localeCompare(y.run_out!))) {
      const app = lineApp(tx, itemFor(tx, s.name));
      setLine(tx, { item: s.name, qty: 1, app, source: "low", for_note: LOW_NOTE }, by, opts);
      added.push({ app, item: s.name });
    }
  } else {
    const done = new Set<string>();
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
      asks.push({ item: it.name, days_ago: daysBetween(it.last_bought ?? today, today) });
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
  const prep = which === "evening" ? tomorrowPrep(tx, meals) : [];
  const r: Reminder = { which, date, meals, ask_ingredients, added, cart_items, asks, new_dishes, prep,
    delivery_gap: short ? { app: APP_NAMES[short.app as GroceryApp] ?? short.app, rupees: short.delivery_gap! } : null, ordered,
    empty: !meals.length && !cart_items.length && !asks.length && !ordered.length && !feedback.length, feedback, text: "", app_text: "", block: null, carts };
  r.text = reminderText(r);
  r.app_text = reminderText(r, { app: true });
  r.block = stockBlock(asks, `stock-${date}-${which}`);
  return r;
}

/** The reminder `which` at `now`. With `dryRun` nothing is kept (everything is rolled back) and the answer is the same; else
 *  the changes are told to `emit` once they are committed, and a cart it orders drops its app's waiting copy (`schedule`).
 *  `date`: the reminder's date (its meals' day) as the routine that woke the agent worked it out, so the agent's call builds
 *  the reminder the routine checked even when it runs after midnight; without it, the reminder of `now`. */
export function buildReminder(db: Db, which: Which, now: Date, opts: { dryRun: boolean; by?: string; emit?: Emit; schedule?: Schedule; date?: string }): Reminder {
  const changes: Change[] = [];
  let out = null as Reminder | null;
  try {
    db.transaction((tx) => {
      out = build(tx as unknown as Db, which, now, opts.by ?? "app", changes, opts.dryRun ? undefined : opts.schedule, opts.date);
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
  deps: { now?: () => Date; schedule?: (key: string, run: (() => void) | null, ms: number) => void } = {}) {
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
    return { body: buildReminder(db, which as Which, now, { dryRun: false, by, emit, schedule: deps.schedule, date }) };
  });
}
