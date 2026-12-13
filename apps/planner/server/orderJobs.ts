// The two orders that would otherwise wait for ever, each on a one-off Flock job (platform.jobs) armed when the order enters
// its state and cancelled when it moves on: (a) `unpaid:<order>`, UNPAID_AFTER_HOURS after it was placed: an order nobody paid
// for is marked not paid (cart.ts rollUnpaid), and nothing else: no message, nothing back on a cart (nothing was bought, and an
// item still due comes back through the due check); (b) `stuck:<order>`, ORDERING_STALE_MIN after her yes: a cart left
// `ordering` with nothing recorded is open again (cart.ts reopenCart, which folds in an open cart made meanwhile): nothing was
// bought, and her next yes orders it. Neither wakes anyone.
// The jobs follow the orders table on the kit's change stream, so any write of an order (the app's routes, the data API, an
// undo) arms or cancels them when its state changes. The `order-clock` routine runs once a day and arms them all again.
// They are the order clock's work: while the owner has that routine off they are cancelled and do nothing; on again, they
// are all armed again. Flock says it: initialize lists it (on), a run of it (on). A routine still
// waiting for its start rule (starts.ts: the first order) is left out of initialize too, so a left-out order clock is not
// known yet: while its rule does not hold it is off (no order has a clock anyway); once the rule holds the app starts it
// itself (platform.routines.start), and the answer settles it: started now means it was waiting, so on; already decided
// means the owner switched it (it is not listed as on), so off. What Flock last said is kept on disk (`store`), so a restart
// with no initialize keeps it; with nothing kept and no initialize (an upgrade), a start that finds it already decided is on.
// Nothing here places an order.
import { orders } from "./db/schema";
import { ORDERING_STALE_MIN, UNPAID_AFTER_HOURS } from "./db/constants";
import type { Db, Emit } from "./family";
import { emitAll, orderById, reopenCart, rollUnpaid, type Change, type OrderRow } from "./cart";
import type { Answer, AppJobs } from "./platform";
import { wantedStarts } from "./routines/starts";

export const UNPAID_JOB = "unpaid";
export const STUCK_JOB = "stuck";
/** The routine whose jobs these are, and which once a day arms every order's job again. */
export const ORDER_CLOCK = "order-clock";
/** The note on a cart that was open again after being stuck. */
export const NOT_ORDERED_NOTE = "couldn't order yet";

/** A job's run as Flock gives it (the SDK's JobWakeItem, the part used here). */
type JobItem = { kind: string; key?: string; payload?: unknown };
export type OrderJobDeps = {
  jobs: () => AppJobs | null;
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
/** What of an order its jobs follow: a change of it arms or cancels them. */
const stateOf = (o: OrderRow | null) => (o ? o.status : "gone");
const orderIdOf = (item: JobItem, handler: string): string | null =>
  item.kind === "job" && item.key?.startsWith(`${handler}:`) ? item.key.slice(handler.length + 1) : null;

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
  const schedule = async (key: string, at: Date): Promise<boolean> => {
    const r = await deps.jobs()?.schedule(key, { handler: key.slice(0, key.indexOf(":")), at: at.toISOString() });
    if (r && !r.ok) log(`the order job ${key} was not set: ${r.reason ?? "no answer"}`);
    return !r || r.ok;
  };

  /** Arm the order's clock, and cancel the one it no longer has. A change that did not go is forgotten, so the next change of
   *  the order (or the daily run) sets it again. */
  const sync = (id: string): Promise<void> => enqueue(async () => {
    const jobs = deps.jobs();
    if (!jobs) return;
    await settle();
    const on = isOn(), o = orderById(db, id), want = on ? wantedJob(o) : null;
    for (const handler of [UNPAID_JOB, STUCK_JOB]) {
      const key = `${handler}:${id}`;
      const done = want?.handler === handler ? await schedule(key, want.at) : (await jobs.cancel(key)).ok;
      if (!done) followed.delete(id);
    }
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

  /** Every order's clock set again, or (switched off) cancelled. */
  async function armAll(): Promise<void> {
    await settle();
    for (const o of db.select().from(orders).all()) {
      followed.set(o.id, stateOf(o));
      if (wantedJob(o)) void sync(o.id);
    }
    await queue;
  }
  /** The order clock switched on (its jobs all armed again) or off (its jobs cancelled), or left out of initialize. */
  async function switchTo(next: ClockState): Promise<void> {
    remember(next);
    startFailed = false;
    await armAll();
  }

  const handlers = {
    /** `unpaid:<order>`: placed and not paid within the day: marked not paid, with no message. */
    [UNPAID_JOB]: async (item: JobItem): Promise<void> => {
      const id = orderIdOf(item, UNPAID_JOB);
      if (!id) return;
      await settle();
      if (!isOn()) return;
      const now = deps.now();
      const o = orderById(db, id);
      if (o?.status !== "placed" || !o.placed_at) return;
      if (now < unpaidAt(o)) return sync(id);
      commit((tx, changes) => rollUnpaid(tx, o, "app", { changes, at: now }));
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
    /** A run of the order clock: it is on; every order's clock is set again. */
    async ran(): Promise<void> { remember({ on: true }); await armAll(); },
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
