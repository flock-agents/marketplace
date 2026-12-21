// Carts: one `open` cart per shopping app, filled by the agent, the reminder and her taps on the Cart page. A line is kept
// until it is ordered or taken off (owner, 14 Dec evening): only a meal's need goes once its meal is over (dropExpired), or
// when the plan no longer needs it (reminder.ts), and an item bought another way (its shop's history, or "bought outside")
// leaves (boughtElsewhere). Its `for_date` is the delivery day it was first wanted for. Nothing leaves a cart until she says
// yes (order_cart moves it to `ordering`); the agent then checks out and records it `placed`, and `paid` or `not_paid`. Only a
// paid order's lines are purchases (items.ts recordPurchase, the one door), dated by their delivery day, so its items' cycles
// restart; one not paid puts its lines back on the open cart, without a word. A hand change overrides the pantry: an item
// added by hand ran out that day (an `out` event); taking off a line the app put there is "we still have it" (a `removed`
// event), and taking off one added by hand undoes the add. Lines added while a cart is `ordering` go to a new open cart of
// that app, never onto the one being placed. cartRoutes.ts keeps the app's own cart in step through the agent.
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { item_events, items, order_lines, orders } from "./db/schema";
import { copiesEvening, KNOWN_APPS, type GroceryApp, type LineSource } from "./db/constants";
import { appLabel, list, refuse, shoppingApps, type Db, type Emit } from "./family";
import { itemFor, recomputeItem, recordPurchase, type ItemRow } from "./items";
import { imageFor, normItem, parsePack, productFor, setItemImage } from "./products";
import { todayStr } from "./dates";
import { cartItem, totalEstimate, type CartItem } from "./dailyFacts";

export type OrderRow = typeof orders.$inferSelect;
export type LineRow = typeof order_lines.$inferSelect;
export type Change = Parameters<Emit>;
/** `changes` collects what was written, for the caller to emit once its transaction is done; `at` is the app's clock. */
export type CartOpts = { changes?: Change[]; at?: Date };
/** `for_date`: the line's delivery day; a new line must have one (an edit of a line keeps its own when none is given). */
export type LineInput = { item: string; qty: number; app?: GroceryApp; source: LineSource; for_note?: string | null; for_date?: string; meal_date?: string;
  product_id?: string; name_on_app?: string; pack?: string | null; price?: number | null; image?: string | null };

/** A moment strictly after `prev`: an edit and an ask in the same millisecond still tell which came first. */
export const after = (at: Date, prev: string | null | undefined): string =>
  new Date(Math.max(at.getTime(), prev ? Date.parse(prev) + 1 : -Infinity)).toISOString();

/** Emit each row once, in the order first written; a delete wins over what came before it. */
export function emitAll(emit: Emit, changes: Change[]): void {
  const by = new Map<string, Change>();
  for (const c of changes) if (!by.has(`${c[0]}:${c[1]}`) || c[2] === "delete") by.set(`${c[0]}:${c[1]}`, c);
  for (const c of by.values()) emit(...c);
}

const sorted = (db: Db, where: ReturnType<typeof eq>) =>
  db.select().from(order_lines).where(where).orderBy(asc(order_lines.created_at), sql`rowid`).all();
export const linesOf = (db: Db, orderId: string): LineRow[] => sorted(db, eq(order_lines.order_id, orderId));
export const cartOf = (db: Db, app: string, status: "open" | "ordering"): OrderRow | null =>
  db.select().from(orders).where(and(eq(orders.app, app), eq(orders.status, status))).orderBy(asc(orders.created_at), sql`rowid`).get() ?? null;
export const orderById = (db: Db, id: string): OrderRow | null => db.select().from(orders).where(eq(orders.id, id)).get() ?? null;

/** The line of an item on a cart, by the item's id or its name (a line may predate the item row). */
export function lineFor(db: Db, orderId: string, item: string): LineRow | null {
  const it = itemFor(db, item), key = normItem(item);
  return linesOf(db, orderId).find((l) => (it && l.item_id === it.id) || normItem(l.item) === key) ?? null;
}

/** The one open cart of the app, made when there is none. */
export function openCart(tx: Db, app: GroceryApp, opts: CartOpts = {}): OrderRow {
  const had = cartOf(tx, app, "open");
  if (had) return had;
  const row = tx.insert(orders).values({ app, status: "open", sync_state: copiesEvening(app) ? null : "building_at_order", updated_by: "app" }).returning().get();
  opts.changes?.push(["orders", row.id, "insert", "app"]);
  return row;
}

/** The app an item's line goes to: the one it is bought on when the family is signed in to it, else the main app. */
export function lineApp(db: Db, item: ItemRow | null): GroceryApp {
  const s = shoppingApps(db), app = item?.app as GroceryApp | null | undefined;
  return app && s.connected.includes(app) ? app : s.main;
}

/** A cart was edited: it is no longer the same as the app's own cart (a shop copied only at order time is built then). */
export function touchCart(tx: Db, cart: OrderRow, by: string, opts: CartOpts = {}): void {
  tx.update(orders).set({ sync_state: copiesEvening(cart.app) ? "pending" : "building_at_order",
    updated_at: after(opts.at ?? new Date(), cart.sync_asked_at), updated_by: by }).where(eq(orders.id, cart.id)).run();
  opts.changes?.push(["orders", cart.id, "update", by]);
}

/** The `out` event a hand add wrote, by its line ("it ran out"). */
const outOf = (tx: Db, lineId: string) => tx.select().from(item_events).where(and(eq(item_events.kind, "out"), eq(item_events.note, `line:${lineId}`))).all();

/** Take a line off its cart. A line the app put there taken off is "we still have it": a `removed` event on its delivery day,
 *  so the item's run-out moves on one cycle (estimate.ts runOut). One the family added is the add undone: its `out` goes. */
export function removeLine(tx: Db, l: LineRow, by: string, opts: CartOpts = {}): void {
  tx.delete(order_lines).where(eq(order_lines.id, l.id)).run();
  opts.changes?.push(["order_lines", l.id, "delete", by]);
  if (l.source === "added") {
    const outs = outOf(tx, l.id);
    if (!outs.length) return;
    tx.delete(item_events).where(inArray(item_events.id, outs.map((e) => e.id))).run();
    for (const e of outs) opts.changes?.push(["item_events", e.id, "delete", by]);
    recomputeItem(tx, outs[0].item_id, todayStr(opts.at ?? new Date()));
    opts.changes?.push(["items", outs[0].item_id, "update", by]);
    return;
  }
  const it = (l.item_id ? tx.select().from(items).where(eq(items.id, l.item_id)).get() : null) ?? itemFor(tx, l.item, { create: true })!;
  const day = l.for_date ?? todayStr(opts.at ?? new Date());
  const ev = tx.insert(item_events).values({ item_id: it.id, date: day, kind: "removed", updated_by: by }).returning().get();
  opts.changes?.push(["item_events", ev.id, "insert", by]);
  recomputeItem(tx, it.id, day);
  opts.changes?.push(["items", it.id, "update", by]);
}

/** Is a meal's need over? Its meal's day has passed; with `evening` (the 19:00 cart, which is for tomorrow), today's meals are
 *  over too. A meal line from before meal_date was kept goes the day after its delivery day, as before. */
const mealOver = (l: LineRow, today: string, evening: boolean): boolean =>
  l.source === "meal" && (l.meal_date ? (evening ? l.meal_date <= today : l.meal_date < today) : !!l.for_date && l.for_date < today);

/** The lines no longer wanted, gone without a word: on an open cart, a meal's need once its meal is over (mealOver), and a
 *  line at qty 0. Every other line is kept until it is ordered or taken off. */
export function dropExpired(tx: Db, today: string, by: string, opts: CartOpts & { evening?: boolean } = {}): void {
  dropLines(tx, by, opts, (l) => mealOver(l, today, !!opts.evening) || !l.qty);
}

/** The 5.6 upgrade's clean-up of old carts (upgrades.ts): a line with no day or a day before today, and one at qty 0. */
export function dropOldLines(tx: Db, today: string, by: string, opts: CartOpts = {}): void {
  dropLines(tx, by, opts, (l) => !l.for_date || l.for_date < today || !l.qty);
}

function dropLines(tx: Db, by: string, opts: CartOpts, drop: (l: LineRow) => boolean): void {
  for (const cart of tx.select().from(orders).where(eq(orders.status, "open")).all()) {
    const gone = linesOf(tx, cart.id).filter(drop);
    if (!gone.length) continue;
    tx.delete(order_lines).where(inArray(order_lines.id, gone.map((l) => l.id))).run();
    for (const l of gone) opts.changes?.push(["order_lines", l.id, "delete", by]);
    touchCart(tx, cart, by, opts);
  }
}

/** Put an item on its app's open cart, or change its line there; qty 0 takes it off (removeLine). A subscribed item is refused
 *  (code SUBSCRIPTION), and so is a new line with no delivery day. The product is the one given, else the line's, else the one
 *  remembered for that app. Answers the line, or null when it was taken off. */
export function setLine(tx: Db, l: LineInput, by: string, opts: CartOpts = {}): LineRow | null {
  const it = itemFor(tx, l.item);
  if (it?.subscription) refuse(`${it.name} comes from ${it.subscription}, so it is never put in a cart`, "SUBSCRIPTION");
  const app = l.app ?? lineApp(tx, it);
  const cart = openCart(tx, app, opts);
  const had = lineFor(tx, cart.id, l.item);
  let row: LineRow | null = null;
  if (l.qty === 0) {
    if (!had) return null;
    removeLine(tx, had, by, opts);
  } else {
    if (!(l.for_date ?? had?.for_date)) refuse("a new cart line needs its for_date: the day it is delivered");
    const p = l.product_id === undefined && !had?.product_id ? productFor(tx, l.item, app) : null;
    const set = { qty: l.qty, source: had && l.source === "added" ? had.source : l.source, item_id: it?.id ?? had?.item_id ?? null,
      product_id: l.product_id ?? had?.product_id ?? p?.product_id ?? null, name_on_app: l.name_on_app ?? had?.name_on_app ?? p?.name_on_app ?? null,
      pack: l.pack !== undefined ? l.pack : had ? had.pack : p?.pack ?? null, price: l.price !== undefined ? l.price : had ? had.price : p?.price ?? null,
      image: l.image !== undefined ? l.image : had ? had.image : p?.image ?? it?.image ?? null,
      ...(l.for_note !== undefined ? { for_note: l.for_note } : {}), ...(l.for_date != null ? { for_date: l.for_date } : {}),
      ...(l.meal_date != null ? { meal_date: l.meal_date } : {}),
      updated_at: new Date().toISOString(), updated_by: by };
    row = had
      ? tx.update(order_lines).set(set).where(eq(order_lines.id, had.id)).returning().get()
      : tx.insert(order_lines).values({ ...set, order_id: cart.id, item: it?.name ?? l.item.trim(), ...(opts.at ? { created_at: opts.at.toISOString() } : {}) }).returning().get();
    opts.changes?.push(["order_lines", row.id, had ? "update" : "insert", by]);
    // Added by hand: it ran out today, whatever the pantry said (owner, 14 Dec evening).
    if (!had && l.source === "added") {
      const item = it ?? itemFor(tx, l.item, { create: true })!;
      if (!it) opts.changes?.push(["items", item.id, "insert", by]);
      const day = todayStr(opts.at ?? new Date());
      const ev = tx.insert(item_events).values({ item_id: item.id, date: day, kind: "out", note: `line:${row.id}`, updated_by: by }).returning().get();
      if (!row.item_id) tx.update(order_lines).set({ item_id: item.id }).where(eq(order_lines.id, row.id)).run();
      opts.changes?.push(["item_events", ev.id, "insert", by]);
      recomputeItem(tx, item.id, day);
      opts.changes?.push(["items", item.id, "update", by]);
    }
    // An item never ordered keeps the picture of the first cart line that had one (its product on the app).
    const now = it ?? itemFor(tx, l.item);   // a hand add makes the item ("it ran out")
    const pictured = now ? setItemImage(tx, now.name, l.image, false) : null;
    if (pictured) opts.changes?.push(["items", pictured, "update", by]);
  }
  touchCart(tx, cart, by, opts);
  return row;
}

/** The page's ItemPicker as it was submitted: each picked line takes its qty, every other line of the cart is taken off (an
 *  unticked line is gone: removeLine). With `seen` (the lines the page showed), a line the page never showed (added by the
 *  agent or the reminder since it loaded) is left as it is. A pick naming a line of another cart is refused. */
export function applyPicks(tx: Db, cart: OrderRow, picks: { line_id: string; qty: number }[], by: string, opts: CartOpts & { seen?: Set<string> } = {}): void {
  const lines = linesOf(tx, cart.id), want = new Map(picks.map((p) => [p.line_id, p.qty]));
  for (const id of want.keys()) if (!lines.some((l) => l.id === id)) refuse(`line ${id} is not on this cart`);
  for (const l of lines) {
    if (opts.seen && !opts.seen.has(l.id) && !want.has(l.id)) continue;
    const qty = want.get(l.id) ?? 0;
    if (!qty) { removeLine(tx, l, by, opts); continue; }
    if (l.qty === qty) continue;
    tx.update(order_lines).set({ qty, updated_at: new Date().toISOString(), updated_by: by }).where(eq(order_lines.id, l.id)).run();
    opts.changes?.push(["order_lines", l.id, "update", by]);
  }
  touchCart(tx, cart, by, opts);
}

/** Her yes: the cart leaves `open` and is being ordered. `reminder_key`: the reminder that ordered it without asking. */
export function startOrdering(tx: Db, cart: OrderRow, by: string, opts: CartOpts & { reminder_key?: string } = {}): void {
  tx.update(orders).set({ status: "ordering", ordering_at: (opts.at ?? new Date()).toISOString(), ...(opts.reminder_key ? { reminder_key: opts.reminder_key } : {}),
    updated_at: new Date().toISOString(), updated_by: by }).where(eq(orders.id, cart.id)).run();
  opts.changes?.push(["orders", cart.id, "update", by]);
}

export type OrderAnswer = { order_id: string; app: string; app_name: string; lines: (CartItem & { id: string; product_id: string | null; pack: string | null })[]; total_estimate: number | null; already?: true };

/** What is being ordered on a cart: its lines and about what they cost (dailyFacts.ts totalEstimate). */
export function orderAnswer(db: Db, o: OrderRow, already = false): OrderAnswer {
  const lines = linesOf(db, o.id).filter((l) => (l.qty ?? 0) > 0);
  return { order_id: o.id, app: o.app, app_name: appLabel(db, o.app), lines: lines.map((l) => ({ id: l.id, product_id: l.product_id, pack: l.pack, ...cartItem(o.app, l) })), total_estimate: totalEstimate(o.app, lines), ...(already ? { already: true as const } : {}) };
}

/** A yes to one app's cart: order_cart, and the reminder when Order without asking is on. One order at a time per app: while one
 *  is being ordered, the answer is that one (`already`) and the open cart stays open. With `picks` (the page's ItemPicker) they
 *  are saved first; with `seen` (the lines the page showed) a line added since moves to the app's new open cart instead of
 *  being ordered or zeroed. A copy to the app still waiting is dropped (`schedule`: checking out makes the app's cart match).
 *  `refused`: nothing to order, or the page's picks name a line no longer on the cart. */
export function orderCart(tx: Db, app: GroceryApp, by: string, opts: CartOpts & { picks?: { line_id: string; qty: number }[] | null; seen?: Set<string>;
  reminder_key?: string; schedule?: (key: string, run: null, ms: number) => void } = {}): OrderAnswer | { refused: string } {
  const ordering = cartOf(tx, app, "ordering");
  if (ordering) return orderAnswer(tx, ordering, true);
  // A meal's need whose meal is over is never ordered.
  dropExpired(tx, todayStr(opts.at ?? new Date()), by, opts);
  const cart = cartOf(tx, app, "open");
  const empty = { refused: `there is nothing on your ${appLabel(tx, app)} cart to order` };
  if (!cart) return empty;
  const lines = linesOf(tx, cart.id), picks = opts.picks ?? null;
  if (picks) for (const p of picks) if (!lines.some((l) => l.id === p.line_id)) return { refused: "the cart changed: reload it" };
  const shown = opts.seen ? new Set([...opts.seen, ...(picks ?? []).map((p) => p.line_id)]) : undefined;
  const unseen = shown ? lines.filter((l) => !shown.has(l.id)).map((l) => l.id) : [];
  if (!(picks ? picks.some((p) => p.qty > 0) : lines.some((l) => (!shown || shown.has(l.id)) && (l.qty ?? 0) > 0))) return empty;
  if (picks) applyPicks(tx, cart, picks, by, { ...opts, seen: shown });
  startOrdering(tx, cart, by, opts);
  moveToOpen(tx, cart, unseen, by, opts);
  opts.schedule?.(`sync:${app}`, null, 0);
  return orderAnswer(tx, orderById(tx, cart.id)!);
}

/** An `ordering` cart that was not placed is open again. A cart opened for that app meanwhile is folded into it, so the app
 *  keeps one open cart: its lines move over (an item on both keeps the larger qty) and it goes. */
export function reopenCart(tx: Db, o: OrderRow, by: string, opts: CartOpts & { note?: string } = {}): void {
  const other = cartOf(tx, o.app, "open");
  if (other && other.id !== o.id) {
    for (const l of linesOf(tx, other.id)) {
      const mine = lineFor(tx, o.id, l.item);
      if (mine) {
        if ((l.qty ?? 0) > (mine.qty ?? 0)) tx.update(order_lines).set({ qty: l.qty, updated_by: by }).where(eq(order_lines.id, mine.id)).run();
        tx.delete(order_lines).where(eq(order_lines.id, l.id)).run();
        opts.changes?.push(["order_lines", mine.id, "update", by], ["order_lines", l.id, "delete", by]);
      } else {
        tx.update(order_lines).set({ order_id: o.id, updated_by: by }).where(eq(order_lines.id, l.id)).run();
        opts.changes?.push(["order_lines", l.id, "update", by]);
      }
    }
    tx.delete(orders).where(eq(orders.id, other.id)).run();
    opts.changes?.push(["orders", other.id, "delete", by]);
  }
  tx.update(orders).set({ status: "open", ordering_at: null, reminder_key: null, ...(opts.note !== undefined ? { note: opts.note } : {}) }).where(eq(orders.id, o.id)).run();
  touchCart(tx, { ...o, status: "open" }, by, opts);
}

/** The amount a line buys, pack × qty, from the line's pack or the product remembered for it; null when it has no size. */
function boughtAmount(tx: Db, l: LineRow, app: string): { amount: number; unit: string } | null {
  const qty = l.qty ?? 0;
  const own = parsePack(l.pack);
  if (own) return { amount: own.amount * qty, unit: own.unit };
  const p = productFor(tx, l.item, app);
  return p?.pack_amount != null && p.pack_unit ? { amount: p.pack_amount * qty, unit: p.pack_unit } : null;
}

/** The order went through: `placed`, waiting for payment. Nothing is bought yet: its lines become purchases once it is paid
 *  (markPaid). */
export function markPlaced(tx: Db, o: OrderRow, ref: string | null, by: string, opts: CartOpts = {}): void {
  const at = opts.at ?? new Date();
  tx.update(orders).set({ status: "placed", placed_at: at.toISOString(), ...(ref ? { app_order_ref: ref } : {}), updated_at: new Date().toISOString(), updated_by: by })
    .where(eq(orders.id, o.id)).run();
  opts.changes?.push(["orders", o.id, "update", by]);
}

/** The app's order id, told after the order was recorded: kept on the order and on its purchases. */
export function setOrderRef(tx: Db, o: OrderRow, ref: string, by: string, opts: CartOpts = {}): void {
  tx.update(orders).set({ app_order_ref: ref, updated_by: by }).where(eq(orders.id, o.id)).run();
  tx.update(item_events).set({ order_ref: ref }).where(and(eq(item_events.order_id, o.id), isNull(item_events.order_ref))).run();
  opts.changes?.push(["orders", o.id, "update", by]);
}

/** A placed order nobody paid for: `not_paid`, and its lines go back on the app's open cart, without a word (owner, 14 Dec
 *  evening): nothing was bought, and the family still needs them. An item on the open cart already keeps the larger qty; a
 *  meal's need whose meal is over stays off. A hand add's "it ran out" follows its line. */
export function rollUnpaid(tx: Db, o: OrderRow, by: string, opts: CartOpts = {}): void {
  tx.update(orders).set({ status: "not_paid", updated_at: new Date().toISOString(), updated_by: by }).where(eq(orders.id, o.id)).run();
  opts.changes?.push(["orders", o.id, "update", by]);
  const today = todayStr(opts.at ?? new Date());
  const back = linesOf(tx, o.id).filter((l) => (l.qty ?? 0) > 0 && !mealOver(l, today, false));
  if (!back.length) return;
  const cart = openCart(tx, o.app as GroceryApp, opts);
  for (const l of back) {
    const mine = lineFor(tx, cart.id, l.item);
    if (mine) {
      if ((l.qty ?? 0) > (mine.qty ?? 0)) {
        tx.update(order_lines).set({ qty: l.qty, updated_by: by }).where(eq(order_lines.id, mine.id)).run();
        opts.changes?.push(["order_lines", mine.id, "update", by]);
      }
      continue;
    }
    const { id: _id, order_id: _o, created_at: _c, updated_at: _u, ...rest } = l;
    const row = tx.insert(order_lines).values({ ...rest, order_id: cart.id, rolled_from: o.id, updated_by: by }).returning().get();
    opts.changes?.push(["order_lines", row.id, "insert", by]);
    for (const e of outOf(tx, l.id)) tx.update(item_events).set({ note: `line:${row.id}` }).where(eq(item_events.id, e.id)).run();
  }
  touchCart(tx, cart, by, opts);
}

/** An item bought another way (its shop's order history, not an order of the app's; or bought outside the apps) on `date`:
 *  its line on an open cart put there by that day leaves, without a word, so it is not ordered twice. */
export function boughtElsewhere(tx: Db, itemId: string, date: string, by: string, opts: CartOpts = {}): void {
  for (const cart of tx.select().from(orders).where(eq(orders.status, "open")).all()) {
    // The line's day by the app's clock (todayStr: a line put on at 9 pm is that day's, not the next UTC one).
    const gone = linesOf(tx, cart.id).filter((l) => l.item_id === itemId && todayStr(new Date(l.created_at)) <= date);
    if (!gone.length) continue;
    tx.delete(order_lines).where(inArray(order_lines.id, gone.map((l) => l.id))).run();
    for (const l of gone) opts.changes?.push(["order_lines", l.id, "delete", by]);
    touchCart(tx, cart, by, opts);
  }
}

/** Lines a cart she has not said yes to yet (`unseen`, not shown on her page) move to the app's open cart, made when there is
 *  none: a cart going to `ordering` takes only what she saw. */
export function moveToOpen(tx: Db, from: OrderRow, lineIds: string[], by: string, opts: CartOpts = {}): void {
  if (!lineIds.length) return;
  const cart = openCart(tx, from.app as GroceryApp, opts);
  for (const id of lineIds) {
    tx.update(order_lines).set({ order_id: cart.id, updated_by: by }).where(eq(order_lines.id, id)).run();
    opts.changes?.push(["order_lines", id, "update", by]);
  }
  touchCart(tx, cart, by, opts);
}

/** The order was paid (record_order paid: true, or it turned up in the shop's order history: delivered is paid), a late
 *  payment of a not-paid one too: `paid`, and every line with a qty becomes a purchase on the order's app, dated by its
 *  delivery day (else the day of payment), carrying the order and its ref (so the same order read again from the app's history
 *  is the same purchase); each item is recomputed: its cycle restarts. Paid twice records nothing more. */
export function markPaid(tx: Db, o: OrderRow, by: string, opts: CartOpts = {}): void {
  if (o.status === "paid") return;
  const at = opts.at ?? new Date(), day = todayStr(at);
  // Paid late: the lines that came back on the open cart when it was not paid are bought now, so they come off again.
  if (o.status === "not_paid") {
    const back = tx.select().from(order_lines).innerJoin(orders, eq(order_lines.order_id, orders.id))
      .where(and(eq(order_lines.rolled_from, o.id), eq(orders.status, "open"))).all().map((r) => r.order_lines);
    if (back.length) {
      tx.delete(order_lines).where(inArray(order_lines.id, back.map((l) => l.id))).run();
      for (const l of back) opts.changes?.push(["order_lines", l.id, "delete", by]);
      for (const c of new Set(back.map((l) => l.order_id))) touchCart(tx, orderById(tx, c)!, by, opts);
    }
  }
  tx.update(orders).set({ status: "paid", paid_at: at.toISOString(), updated_at: new Date().toISOString(), updated_by: by }).where(eq(orders.id, o.id)).run();
  opts.changes?.push(["orders", o.id, "update", by]);
  const touched = new Set<string>();
  for (const l of linesOf(tx, o.id)) {
    if (!l.qty) continue;
    const size = boughtAmount(tx, l, o.app);
    // A line kept from an earlier evening is delivered now: its day is the later of its own and the day it was paid.
    const r = recordPurchase(tx, { item: l.item, date: l.for_date && l.for_date > day ? l.for_date : day, app: o.app as GroceryApp, product: l.name_on_app ?? undefined, product_id: l.product_id ?? undefined,
      amount: size?.amount ?? null, unit: size?.unit ?? null, count: l.qty, price: l.price != null ? l.price * l.qty : undefined,
      order_ref: o.app_order_ref ?? undefined, order_id: o.id });
    if ("event_id" in r) opts.changes?.push(["item_events", r.event_id, "insert", by]);
    touched.add(itemFor(tx, l.item)!.id);
    setItemImage(tx, l.item, l.image, false);
  }
  for (const id of touched) { recomputeItem(tx, id, day); opts.changes?.push(["items", id, "update", by]); }
}

/** A cart or an order as the pages and the agent read it. `total` is the app's own total, from its last copy. `connected`:
 *  the family has signed in to its app; a cart of an app they have not is kept here only, and copied nowhere. */
export function cartView(db: Db, o: OrderRow) {
  // A line with no picture of its own shows its product's, else its item's.
  const lines = linesOf(db, o.id).map((l) => (l.image ? l : { ...l, image: imageFor(db, l.item, o.app) }));
  return { order_id: o.id, app: o.app, app_name: appLabel(db, o.app), status: o.status, lines, reminder_key: o.reminder_key,
    connected: shoppingApps(db).connected.includes(o.app as GroceryApp),
    total: o.total, delivery_gap: o.delivery_gap, sync_state: o.sync_state, synced_at: o.synced_at, sync_asked_at: o.sync_asked_at,
    outside_lines: list<{ name: string; qty?: number }>(o.outside_lines), building_at_order: !copiesEvening(o.app),
    ordering_at: o.ordering_at, placed_at: o.placed_at, paid_at: o.paid_at, app_order_ref: o.app_order_ref, note: o.note };
}
export type CartView = ReturnType<typeof cartView>;

/** The open and ordering carts: the main app's first, then the others in the app list's order. */
export function cartsView(db: Db): { carts: CartView[] } {
  const main = shoppingApps(db).main;
  const rank = (app: string) => (app === main ? -1 : (i => (i < 0 ? KNOWN_APPS.length : i))((KNOWN_APPS as readonly string[]).indexOf(app)));
  const rows = db.select().from(orders).where(inArray(orders.status, ["open", "ordering"])).orderBy(asc(orders.created_at), sql`rowid`).all()
    .map((o, n) => ({ o, n })).sort((a, b) => rank(a.o.app) - rank(b.o.app) || a.n - b.n).map(({ o }) => o);
  return { carts: rows.map((o) => cartView(db, o)) };
}
