// The reminder: what the 15:00 (tonight's dinner) and 19:00 (tomorrow's meals) messages say and do (owner, 6 Dec; the simple
// cart, docs/2026-12-14-simple-cart-spec.md). The 15:00 one is the plan only. The 19:00 one is the plan (the meals it covers,
// Breakfast, Lunch, Dinner in that order, and "change any of this?"), then the shopping: it builds tomorrow's cart from what is
// due by each item's cycle (estimate.ts dueOn) and what tomorrow's and the next days' meals need, and says it once ("Tomorrow's
// cart on Zepto: milk, curd, about ₹95. Remove any, or say order."). Nothing is asked about stock. With "Order without asking"
// on, every open cart is ordered. A meal's need whose meal is over goes first (cart.ts dropExpired); every other line is kept,
// and only what tonight put on is named, with what was there from before after it. A dry run (the routine's
// "anything to say?") answers the same and changes nothing. Lines put on while an app's cart is being ordered go to a new open
// cart of that app (cart.ts setLine). The meals' dishes carry last time's note and their video link (messages.ts dishExtras).
// Neither asks about the dishes themselves (owner, 11 Dec); what the family says on its own about a dish is still read and kept.
import type { Hono } from "hono";
import { and, eq, inArray } from "drizzle-orm";
import { house, items, order_lines, orders } from "./db/schema";
import { copiesEvening, PREP_CART_DAYS, type GroceryApp } from "./db/constants";
import { addDays, mondayOf, todayStr } from "./dates";
import { appLabel, getHouse, refuse, shoppingApps, writeRoutes, type Db, type Emit } from "./family";
import { dateOf, weekView, type MealView, type WeekDeps } from "./meals";
import { itemFor, planUse, recomputeItem, stateOf } from "./items";
import { addedUse } from "./core/added";
import { dueOn } from "./estimate";
import { cartOf, cartsView, dropExpired, emitAll, lineApp, lineFor, orderAnswer, orderCart, setLine, touchCart, type Change, type LineRow } from "./cart";
import { normItem, packsFor, productFor } from "./products";
import { boughtItem, nightsAhead, PREP_RULES, prepMode, prepTonightLine, whenSaid } from "./core/prep";
import { plannedPrep, prepHabits } from "./core/prepBook";
import { reminderMessages, type TomorrowCart } from "./messages";
import { ORDERS_FRESH_MS, readRunning } from "./ordersRead";
import { sayTime, timeAskLine, connectLineDue, CONNECT_LINE } from "./reminderAsks";

/** The furthest evening ahead a prep is said (sprouts: two). */
const MAX_NIGHTS = Math.max(...Object.values(PREP_RULES).map((r) => r.nights));
export { PREP_CART_DAYS };

export const WHICH = ["afternoon", "evening"] as const;
export type Which = (typeof WHICH)[number];
export type Reminder = { which: Which; date: string /* the meals' date: today (afternoon) or tomorrow (evening) */;
  meals: MealView[]; added: { app: GroceryApp; item: string }[];
  /** Evening only: what is on tomorrow's cart, every shop's items in one list, and per shop (`tomorrow`). */
  cart_items: string[]; tomorrow: TomorrowCart[]; delivery_gap: { app: string; rupees: number } | null;
  /** Evening only: what is done at home tonight for a meal ahead, at each kind's lead (core/prep.ts): sprouts two evenings ahead. */
  prep: string[];
  ordered: { order_id: string; app: GroceryApp; app_name?: string; message: string }[]; empty: boolean;
  /** What the agent sends, each its own message, in order, word for word: the plan, then (evening) the shopping (left out
   *  when tomorrow's cart is empty). No block, in every chat. */
  messages: string[];
  /** `sync`: copy this cart to its shop now (an evening shop, connected, with changes not yet copied). */
  carts: { order_id: string; app: GroceryApp; status: "open" | "ordering"; lines: LineRow[]; sync: boolean }[] };

/** Thrown inside a dry run's transaction, so everything it wrote is rolled back. */
class DryRun extends Error {}

/** The items (normalised) with a line for `forDate` (null: any day) on a cart in one of `statuses`. */
function onCarts(tx: Db, statuses: string[], forDate: string | null): Set<string> {
  const rows = tx.select({ item: order_lines.item, for_date: order_lines.for_date }).from(order_lines)
    .innerJoin(orders, eq(order_lines.order_id, orders.id)).where(inArray(orders.status, statuses)).all();
  return new Set(rows.filter((l) => forDate == null || l.for_date === forDate).map((l) => normItem(l.item)));
}

/** The meals a reminder covers: tonight's dinner when it is cooked (afternoon); every meal of tomorrow (evening). */
function coveredMeals(tx: Db, d: WeekDeps, which: Which, date: string): MealView[] {
  const day = weekView(tx, d, mondayOf(date)).days.find((x) => x.date === date)?.meals ?? [];
  return which === "afternoon" ? day.filter((m) => m.slot.toLowerCase() === "dinner" && !m.ordered_in && m.dishes.length)
    : day.filter((m) => m.ordered_in || m.dishes.length);
}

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

/** The lines' cost, or null when one has no price. */
const costOf = (lines: LineRow[]): number | null =>
  lines.length && lines.every((l) => l.price != null) ? lines.reduce((sum, l) => sum + (l.qty ?? 1) * l.price!, 0) : null;

/** Tomorrow's cart, built at 19:00: what is due by its cycle (estimate.ts dueOn: three paid purchases or a stated cycle, a
 *  cycle of a month or less, in its window), then what a meal in the next PREP_CART_DAYS days needs (a follows-plan item, a
 *  prep item bought ready: no purchase count, on even when never bought), each once, at the usual packs, for `tomorrow`.
 *  An item on an open cart or one being ordered (any day: a line is kept until ordered), or bought for tomorrow already, is
 *  left as it is (her own qty stands). A meal's need on an open cart that no meal ahead needs any more (the plan changed, or it
 *  was bought) goes, without a word. Answers what it put on: tonight's new lines. */
function fillTomorrow(tx: Db, today: string, tomorrow: string, by: string, opts: { changes: Change[]; at: Date }): Reminder["added"] {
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
  // While a shop's orders are being read, nothing goes on by its cycle: its newest orders may not be in yet.
  if (!readRunning(tx)) for (const it of tx.select().from(items).all()) if (dueOn(stateOf(it), tomorrow)) put(it, "low", null);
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

function build(tx: Db, d: WeekDeps, which: Which, now: Date, by: string, changes: Change[], schedule?: Schedule, given?: string, dry = false): Reminder {
  const today = given ? runDay(which, given) : todayStr(now), tomorrow = addDays(today, 1);
  const date = which === "afternoon" ? today : tomorrow, key = `${date}:${which}`;
  const opts = { changes, at: now };
  const shop = shoppingApps(tx);
  // A meal's need whose meal is over is gone, without a word (at 19:00 today's meals are over too); every other line is kept.
  dropExpired(tx, today, by, { ...opts, evening: which === "evening" });
  // A follows-plan item's run-out comes from the final plan, which may have changed since it was last worked out: worked out
  // again before anything below reads it (inside this transaction, so a dry run keeps none of it).
  for (const it of tx.select().from(items).where(eq(items.follows_plan, 1)).all()) {
    const row = recomputeItem(tx, it.id, today);
    if (row.run_out !== it.run_out) changes.push(["items", it.id, "update", by]);
  }

  // The meals, in the day's order (meals.ts weekView). Their ingredients are not asked about (owner, 6 Dec).
  const meals = coveredMeals(tx, d, which, date);
  const evening = which === "evening";

  // Prep ahead (owner, 11 Dec), done at home: the evening's "Tonight:" line, said as many evenings ahead as its kind needs
  // (sprouts two). One bought ready is a need of its meal on tomorrow's cart (fillTomorrow).
  const habits = prepHabits(tx);
  const prep = evening ? [...new Set(plannedPrep(tx, tomorrow, addDays(today, MAX_NIGHTS))
    .filter((x) => { const n = nightsAhead(habits, x.prep, x.dish); return n > 0 && addDays(x.date, -n) === today; })
    .sort((a, b) => a.date.localeCompare(b.date)).map((x) => prepTonightLine(x.dish, x.prep, x.slot, x.date, today)))] : [];

  // Tomorrow's cart, at 19:00 only (owner, 14 Dec: the 15:00 reminder is the plan only).
  const added = evening ? fillTomorrow(tx, today, tomorrow, by, opts) : [];

  // Order without asking: at 19:00, each open cart is ordered as her yes would order it (cart.ts orderCart), only on an app the
  // family has signed in to (the agent cannot check out on one it is not connected to). An app with an order still being
  // placed keeps its open cart open, ordered at the next yes. `ordered` is every cart this reminder ordered, so a retry answers
  // the same.
  if (evening && shop.order_without_asking) {
    for (const c of cartsView(tx).carts) if (c.status === "open" && shop.connected.includes(c.app as GroceryApp)) orderCart(tx, c.app as GroceryApp, by, { ...opts, reminder_key: key, schedule });
  }
  const ordered: Reminder["ordered"] = tx.select().from(orders).where(and(eq(orders.status, "ordering"), eq(orders.reminder_key, key))).all()
    .map((o) => { const a = orderAnswer(tx, o); return { order_id: o.id, app: o.app as GroceryApp, app_name: appLabel(tx, o.app), message: a.message }; });

  const all = cartsView(tx).carts;
  // Tomorrow's cart, per shop: a shop copied in the evening says about what it costs; one priced only at checkout does not.
  // Said once (owner, 14 Dec evening): a shop's cart is in the message only when something new is on it for tomorrow (put on
  // tonight, or added by hand since the last evening); what was on it from before (kept, its day passed) is named after
  // ("Still on it from before: milk, curd."), and the cost is theirs together. A line for a later day waits for its evening.
  const tomorrowCarts = evening ? all.filter((c) => c.status === "open")
    .map((c) => ({ c, lines: c.lines.filter((l) => (l.qty ?? 0) > 0 && !!l.for_date && l.for_date <= tomorrow) }))
    .filter((x) => x.lines.some((l) => l.for_date === tomorrow)) : [];
  const tomorrowView: TomorrowCart[] = tomorrowCarts.map(({ c, lines }) => ({ app: c.app, app_name: c.app_name,
    items: lines.filter((l) => l.for_date === tomorrow).map((l) => l.item), before: lines.filter((l) => l.for_date! < tomorrow).map((l) => l.item),
    total: copiesEvening(c.app) ? costOf(lines) : null }));
  const cart_items = [...new Set(tomorrowView.flatMap((c) => c.items))];
  const short = tomorrowCarts.find(({ c }) => copiesEvening(c.app) && (c.delivery_gap ?? 0) > 0)?.c;
  // Copied now: a cart of a shop copied in the evening, signed in to, with changes not copied yet (sync_state pending).
  const carts = all.map((c) => ({ order_id: c.order_id, app: c.app as GroceryApp, status: c.status as "open" | "ordering", lines: c.lines,
    sync: evening && c.status === "open" && copiesEvening(c.app) && shop.connected.includes(c.app as GroceryApp) && c.sync_state === "pending" }));
  const r: Reminder = { which, date, meals, added, cart_items, tomorrow: tomorrowView, prep,
    delivery_gap: short ? { app: appLabel(tx, short.app), rupees: short.delivery_gap! } : null, ordered,
    empty: !meals.length && !prep.length && !cart_items.length && !ordered.length, messages: [], carts };
  r.messages = reminderMessages(r);
  if (evening && !r.empty && r.messages.length) r.messages = withOnceLines(tx, d, key, r.messages, by, changes, dry, now);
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

/** get_reminder { which, date? } → POST /api/reminders/:which: the reminder, for real. `date` is the one the routine's wake
 *  carried; only a reminder of today's run or yesterday's (a wake held past midnight) is built, any other date is refused. */
/** The longest the reminder waits for a plan update in flight (a whole-plan re-plan ran 190 s in live run 12). */
const IDLE_WAIT_MS = 5 * 60_000;

export function mountReminderRoutes(hono: Hono<any>, db: Db, emit: Emit,
  deps: { week: WeekDeps; now?: () => Date; schedule?: (key: string, run: (() => void) | null, ms: number) => void; ordersFirst?: boolean;
    /** The planner's shop reads (shopReads.ts): refresh starts a read of every saved shop not read in `staleMs`. */ reads?: { refresh(staleMs: number): number };
    /** Resolves once no plan update is in flight (cycle.idle): the reminder reads the plan after it (live run 12: the 7 pm
     *  reminder ran mid re-plan and sent the meals from before the change). Waited for at most IDLE_WAIT_MS. */
    idle?: () => Promise<unknown> }) {
  const write = writeRoutes(hono);
  /** Each reminder (which and its day) being built (review R9-3): a routine whose call timed out while the reminder waited may
   *  call again; while the first is built it gets that build's answer, never a second fill, schedule or emit. Once it is done, a
   *  call builds afresh (a reminder asked again later says what is new). */
  const builds = new Map<string, Promise<ReturnType<typeof buildReminder>>>();
  write("/api/reminders/:which", async (b, by, c) => {
    const which = c.req.param("which") ?? "";
    if (!(WHICH as readonly string[]).includes(which)) refuse(`which must be one of: ${WHICH.join(", ")}`);
    const now = (deps.now ?? (() => new Date()))();
    let date: string | undefined;
    if (b?.date != null) {
      date = dateOf(b.date, "date");
      const today = todayStr(now);
      if (![today, addDays(today, -1)].includes(runDay(which as Which, date))) refuse(`date ${date} is not the date of today's ${which} reminder or yesterday's: send the date the wake gave`);
    }
    // Order history first: the planner reads each saved shop not read lately itself (shopReads.ts), and the reminder puts
    // nothing on by its cycle while a read runs (fillTomorrow). The agent never reads orders for it.
    // By the day it runs, the date given or not (a retry may leave it out).
    const key = `${which}|${date ? runDay(which as Which, date) : todayStr(now)}`;
    const had = builds.get(key);
    if (had) return { body: await had };
    const body = (async () => {
      if (deps.ordersFirst) deps.reads?.refresh(ORDERS_FRESH_MS);
      if (deps.idle) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([deps.idle().catch(() => undefined), new Promise((r) => { timer = setTimeout(r, IDLE_WAIT_MS); })]);
        clearTimeout(timer);
      }
      return buildReminder(db, deps.week, which as Which, now, { dryRun: false, by, emit, schedule: deps.schedule, date });
    })();
    builds.set(key, body);
    try { return { body: await body }; } finally { builds.delete(key); }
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
