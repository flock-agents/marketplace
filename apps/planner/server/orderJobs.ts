// The two orders that would otherwise wait for ever, each on a one-off Flock job (platform.jobs) armed when the order enters
// its state and cancelled when it moves on: (a) `unpaid:<order>`, UNPAID_AFTER_HOURS after it was placed: an order nobody paid
// for is closed as not paid (cart.ts rollUnpaid: its purchases stop counting, its items go back on the app's open cart) and the
// family is told in one line, once, by waking the `order-clock` routine (a wake that did not go is tried again later on the
// same key, TELL_AGAIN_MIN apart, then given up; one refused because the owner has the routine off is not tried again); (b)
// `stuck:<order>`, ORDERING_STALE_MIN after her yes: a cart left `ordering` with nothing recorded is open again (cart.ts
// reopenCart, which folds in an open cart made meanwhile), with no wake: nothing was bought, and her next yes orders it.
// The jobs follow the orders table on the kit's change stream, so any write of an order (the app's routes, the data API, an
// undo) arms or cancels them when its state changes. The `order-clock` routine runs once a day and arms them all again.
// They are the order clock's work: while the owner has that routine off they are cancelled and do nothing; on again, they
// are all armed again. Flock says it: initialize lists it (on), a run of it (on), a wake refused as off (off). A routine still
// waiting for its start rule (starts.ts: the first order) is left out of initialize too, so a left-out order clock is not
// known yet: while its rule does not hold it is off (no order has a clock anyway); once the rule holds the app starts it
// itself (platform.routines.start), and the answer settles it: started now means it was waiting, so on; already decided
// means the owner switched it (it is not listed as on), so off. What Flock last said is kept on disk (`store`), so a restart
// with no initialize keeps it; with nothing kept and no initialize (an upgrade), a start that finds it already decided is on.
// Nothing here places an order.
import { ROUTINE_NOT_STARTED_CODE, ROUTINE_OFF_CODE } from "@flock/app-sdk";
import { eq } from "drizzle-orm";
import { orders } from "./db/schema";
import { ORDERING_STALE_MIN, UNPAID_AFTER_HOURS } from "./db/constants";
import { todayStr, weekdayLong } from "./dates";
import { appLabel, type Db, type Emit } from "./family";
import { emitAll, orderById, reopenCart, rollUnpaid, type Change, type OrderRow } from "./cart";
import { unpaidText } from "./messages";
import type { Answer, AppJobs } from "./platform";
import { wantedStarts } from "./routines/starts";

export const UNPAID_JOB = "unpaid";
export const STUCK_JOB = "stuck";
/** The routine that tells the family of an unpaid order, and once a day arms every order's job again. */
export const ORDER_CLOCK = "order-clock";
/** The waits, in minutes, before a line about an unpaid order that did not go is tried again; then it is given up. */
export const TELL_AGAIN_MIN = [15, 60, 240];
/** The note on a cart that was open again after being stuck. */
export const NOT_ORDERED_NOTE = "couldn't order yet";

export const UNPAID_PROMPT = `An order placed ${UNPAID_AFTER_HOURS} hours ago was never paid: the app has closed it as not paid and put its items back on the app's open cart. Send the family \`message\`, word for word, and nothing more. Cancel nothing on the shopping app, and do not call record_order or cancel_order for it; only if they pay it after all, record_order { order_id, paid: true }.`;

/** A job's run as Flock gives it (the SDK's JobWakeItem, the part used here). */
type JobItem = { kind: string; key?: string; payload?: unknown };
export type OrderJobDeps = {
  jobs: () => AppJobs | null;
  /** Wake the agent as the `order-clock` routine (platform.routines.wake by its manifest id). */
  wake: (message: string, data: Record<string, unknown>) => Promise<Answer>;
  /** Start the `order-clock` routine (platform.routines.start): safe to repeat, never turns on one the owner switched off;
   *  `data.started` counts the waiting rows it started. */
  start: () => Promise<Answer>;
  /** Where what Flock last said of the order clock is kept between restarts (the SDK's routineStateStore). */
  store?: ClockStore;
  now: () => Date;
  /** The SDK's busy hold: job changes still being sent keep the app awake. */
  holdBusy?: () => () => void;
  log?: (line: string) => void;
};

/** What Flock last said of the order clock: on or off; `leftOut`, initialize left it out (waiting for its start, or off). */
type ClockState = { on?: boolean; leftOut?: boolean };
export type ClockStore = { get<T>(): T | null; set(value: unknown): void };

const unpaidAt = (o: OrderRow) => new Date(Date.parse(o.placed_at!) + UNPAID_AFTER_HOURS * 3_600_000);
const stuckAt = (o: OrderRow) => new Date(Date.parse(o.ordering_at!) + ORDERING_STALE_MIN * 60_000);
const tellPending = (o: OrderRow | null): o is OrderRow => o?.status === "not_paid" && o.unpaid_notice === "pending";
/** What of an order its jobs follow: a change of it arms or cancels them. */
const stateOf = (o: OrderRow | null) => (o ? `${o.status}/${o.unpaid_notice ?? ""}` : "gone");
const orderIdOf = (item: JobItem, handler: string): string | null =>
  item.kind === "job" && item.key?.startsWith(`${handler}:`) ? item.key.slice(handler.length + 1) : null;
const triesOf = (item: JobItem): number => {
  const t = (item.payload as { tries?: unknown } | undefined)?.tries;
  return typeof t === "number" && t >= 0 ? t : 0;
};

/** The clock an order should have now, if any: its handler (the key's prefix) and when. */
export function wantedJob(o: OrderRow | null): { handler: string; at: Date } | null {
  if (o?.status === "placed" && o.placed_at) return { handler: UNPAID_JOB, at: unpaidAt(o) };
  if (o?.status === "ordering" && o.ordering_at) return { handler: STUCK_JOB, at: stuckAt(o) };
  return null;
}

export function mountOrderJobs(db: Db, emit: Emit, deps: OrderJobDeps) {
  const log = deps.log ?? ((line: string) => console.warn(`[planner] ${line}`));
  const followed = new Map<string, string>();
  /** The order clock as Flock last said it, kept so a restart with no initialize does not lose it. */
  let clock: ClockState = deps.store?.get<ClockState>() ?? {};
  const remember = (next: ClockState) => { clock = next; deps.store?.set(next); };
  const isOn = () => clock.on === true;
  let settling: Promise<void> | null = null;
  /** A start that failed is not asked again until the next initialize, so each order's sync does not ask once more. */
  let startFailed = false;
  /** A left-out order clock whose start rule holds is started here, and the answer says whether it is on. */
  const settle = (): Promise<void> => {
    if (clock.on !== undefined || startFailed || !wantedStarts({ db })[ORDER_CLOCK]) return Promise.resolve();
    return (settling ??= deps.start().then((r) => {
      const started = (r.data as { started?: unknown } | undefined)?.started;
      // Already decided: off when initialize just left it out (it is not on), else on (nothing said yet, as on an upgrade).
      if (r.ok) remember({ on: (typeof started === "number" && started > 0) || !clock.leftOut });
      else { startFailed = true; log(`the order clock was not started: ${r.reason ?? "no answer"}`); }
    }).finally(() => { settling = null; }));
  };
  // One after another, so a cancel never overtakes the schedule before it; the app is held busy while any is waiting.
  let queue: Promise<void> = Promise.resolve();
  let waiting = 0, release: (() => void) | null = null;
  const enqueue = (work: () => Promise<void>): Promise<void> => {
    if (waiting++ === 0) release = deps.holdBusy?.() ?? null;
    return (queue = queue.then(work).catch((e) => log(`an order job was not set: ${String(e)}`)).finally(() => {
      if (--waiting === 0) { release?.(); release = null; }
    }));
  };
  const schedule = async (key: string, at: Date, payload?: Record<string, unknown>): Promise<boolean> => {
    const r = await deps.jobs()?.schedule(key, { handler: key.slice(0, key.indexOf(":")), at: at.toISOString(), ...(payload ? { payload } : {}) });
    if (r && !r.ok) log(`the order job ${key} was not set: ${r.reason ?? "no answer"}`);
    return !r || r.ok;
  };

  /** Arm the order's clock, and cancel the one it no longer has (an unpaid order whose line is still to be said keeps its
   *  retry). A change that did not go is forgotten, so the next change of the order (or the daily run) sets it again. */
  const sync = (id: string): Promise<void> => enqueue(async () => {
    const jobs = deps.jobs();
    if (!jobs) return;
    await settle();
    const on = isOn(), o = orderById(db, id), want = on ? wantedJob(o) : null;
    for (const handler of [UNPAID_JOB, STUCK_JOB]) {
      if (on && handler === UNPAID_JOB && tellPending(o)) continue;
      const key = `${handler}:${id}`;
      const done = want?.handler === handler ? await schedule(key, want.at) : (await jobs.cancel(key)).ok;
      if (!done) followed.delete(id);
    }
  });
  /** The line about an unpaid order tried again after its wait, or given up. `tries`: the wakes that did not go so far. */
  const tellAgain = (o: OrderRow, tries: number): Promise<void> => enqueue(async () => {
    const wait = TELL_AGAIN_MIN[tries - 1];
    if (wait === undefined) { log(`the line about unpaid order ${o.id} was given up after ${tries} tries`); return; }
    await schedule(`${UNPAID_JOB}:${o.id}`, new Date(deps.now().getTime() + wait * 60_000), { tries });
  });

  /** An order's write, as the kit's change stream tells it: its clock set again when its state changed. */
  const changed = (id: string): void => {
    const state = stateOf(orderById(db, id));
    if (followed.get(id) === state) return;
    followed.set(id, state);
    void sync(id);
  };
  const commit = (work: (tx: Db, changes: Change[]) => void) => {
    const changes: Change[] = [];
    db.transaction((tx) => work(tx as unknown as Db, changes));
    emitAll(emit, changes);
  };

  /** The line about an order closed as not paid, said once by the order-clock routine. */
  async function tellUnpaid(o: OrderRow, tries: number): Promise<void> {
    const placedDay = weekdayLong(todayStr(new Date(o.placed_at ?? o.updated_at)));
    const r = await deps.wake(UNPAID_PROMPT, { order_id: o.id, message: unpaidText(appLabel(db, o.app), placedDay) });
    const code = (r as { code?: string }).code;
    if (!r.ok && code === ROUTINE_OFF_CODE) { log(`unpaid order ${o.id} not told: the order clock is off`); await switchTo({ on: false }); return; }
    if (!r.ok && code === ROUTINE_NOT_STARTED_CODE) { log(`unpaid order ${o.id} not told yet: the order clock has not started`); await tellAgain(o, tries + 1); return; }
    if (!r.ok) {
      await tellAgain(o, tries + 1);
      throw new Error(`the agent was not woken: ${r.reason ?? "no answer"}`);
    }
    db.update(orders).set({ unpaid_notice: "sent", updated_at: new Date().toISOString() }).where(eq(orders.id, o.id)).run();
    emit("orders", o.id, "update", "app");
  }

  /** Every order's clock set again, or (switched off) cancelled. `tell`: also try once more each unpaid line not yet said. */
  async function armAll(opts: { tell: boolean }): Promise<void> {
    await settle();
    for (const o of db.select().from(orders).all()) {
      followed.set(o.id, stateOf(o));
      if (wantedJob(o) || (!isOn() && tellPending(o))) void sync(o.id);
      else if (isOn() && opts.tell && tellPending(o)) void enqueue(async () => { await schedule(`${UNPAID_JOB}:${o.id}`, deps.now(), { tries: 0 }); });
    }
    await queue;
  }
  /** The order clock switched on (its jobs all armed again) or off (its jobs cancelled), or left out of initialize. */
  async function switchTo(next: ClockState): Promise<void> {
    remember(next);
    startFailed = false;
    await armAll({ tell: false });
  }

  const handlers = {
    /** `unpaid:<order>`: placed and not paid within the day: closed as not paid, then the family told, once. */
    [UNPAID_JOB]: async (item: JobItem): Promise<void> => {
      const id = orderIdOf(item, UNPAID_JOB);
      if (!id) return;
      await settle();
      if (!isOn()) return;
      const now = deps.now();
      const o = orderById(db, id);
      if (o?.status === "placed" && o.placed_at) {
        if (now < unpaidAt(o)) return sync(id);
        commit((tx, changes) => rollUnpaid(tx, o, "app", { changes, at: now }));
      }
      // One paid meanwhile, or recorded unpaid by the agent (who says it itself), is not spoken of.
      const cur = orderById(db, id);
      if (tellPending(cur)) await tellUnpaid(cur, triesOf(item));
    },
    /** `stuck:<order>`: being ordered for an hour with nothing recorded: open again, as her cart, with why. */
    [STUCK_JOB]: async (item: JobItem): Promise<void> => {
      const id = orderIdOf(item, STUCK_JOB);
      if (!id) return;
      await settle();
      if (!isOn()) return;
      const now = deps.now();
      const o = orderById(db, id);
      if (o?.status !== "ordering" || !o.ordering_at) return;
      if (now < stuckAt(o)) return sync(id);
      commit((tx, changes) => reopenCart(tx, o, "app", { changes, at: now, note: NOT_ORDERED_NOTE }));
    },
  };

  return {
    /** Follow the orders table on the kit's change stream (kit.ctx.events.subscribe). */
    follow(subscribe: (fn: (e: { table: string; id: string }) => void) => () => void): () => void {
      return subscribe((e) => { if (e.table === "orders") changed(e.id); });
    },
    handlers,
    armAll,
    /** initialize (each boot when paired, and when the owner switches a routine): listed in `enabledRoutines`, the order
     *  clock is on; left out, it is not known yet (settled by its start, above); no list leaves it as it was. Either way every
     *  order's clock is set again. */
    switched: (enabledRoutines?: string[]): Promise<void> =>
      switchTo(Array.isArray(enabledRoutines) ? (enabledRoutines.includes(ORDER_CLOCK) ? { on: true } : { leftOut: true }) : clock),
    /** A run of the order clock: it is on; every order's clock is set again and each unpaid line not yet said tried once more. */
    async ran(): Promise<void> { remember({ on: true }); await armAll({ tell: true }); },
    /** Resolves once every job change asked for so far was sent (tests). */
    settled: () => queue,
  };
}

/** The order jobs' handlers, for createFlockApp/mountKit `jobs`, by the name each job is scheduled with. */
export function orderJobHandlers(jobs: () => Pick<ReturnType<typeof mountOrderJobs>, "handlers">) {
  return {
    [UNPAID_JOB]: (_ctx: unknown, item: JobItem) => jobs().handlers[UNPAID_JOB](item),
    [STUCK_JOB]: (_ctx: unknown, item: JobItem) => jobs().handlers[STUCK_JOB](item),
  };
}
