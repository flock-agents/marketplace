// The two orders that would otherwise wait for ever, each on a one-off Flock job (platform.jobs) armed when the order enters
// its state and cancelled when it moves on: (a) `unpaid:<order>`, UNPAID_AFTER_HOURS after it was placed: an order nobody paid
// for is closed as not paid (cart.ts rollUnpaid: its purchases stop counting, its items go back on the app's open cart) and the
// family is told in one line, once (a wake that did not go is tried again TELL_AGAIN_MIN later, on the same key); (b)
// `stuck:<order>`, ORDERING_STALE_MIN after her yes: a cart left `ordering` with nothing recorded is open again (cart.ts
// reopenCart, which folds in an open cart made meanwhile), with no wake: nothing was bought, and her next yes orders it.
// The jobs follow the order's rows: every write of an order goes through `emit`, which arms or cancels them when its state
// changes. Nothing here places an order.
import { eq } from "drizzle-orm";
import { orders } from "./db/schema";
import { ORDERING_STALE_MIN, UNPAID_AFTER_HOURS } from "./db/constants";
import { todayStr, weekdayLong } from "./dates";
import { appLabel, type Db, type Emit } from "./family";
import { emitAll, orderById, reopenCart, rollUnpaid, type Change, type OrderRow } from "./cart";
import { unpaidText } from "./messages";
import { wake, type RoutineCtx } from "./routines/ctx";

export const UNPAID_JOB = "unpaid";
export const STUCK_JOB = "stuck";
/** How long a line about an unpaid order that did not go waits before it is tried again. */
export const TELL_AGAIN_MIN = 15;
/** The note on a cart that was open again after being stuck. */
export const NOT_ORDERED_NOTE = "couldn't order yet";

const UNPAID_PROMPT = `An order placed ${UNPAID_AFTER_HOURS} hours ago was never paid: the app has closed it as not paid and put its items back on the app's open cart. Send the family \`message\`, word for word, and nothing more. Cancel nothing on the shopping app, and do not call record_order or cancel_order for it; only if they pay it after all, record_order { order_id, paid: true }.`;

/** What the order jobs need of Flock's platform.jobs. */
export type OrderJobsApi = {
  schedule(key: string, job: { handler: string; at: string }): Promise<{ ok: boolean; reason?: string } | unknown>;
  cancel(key: string): Promise<unknown>;
};
/** A job's run as Flock gives it (the SDK's JobWakeItem, the part used here). */
type JobItem = { kind: string; key?: string };

const unpaidAt = (o: OrderRow) => new Date(Date.parse(o.placed_at!) + UNPAID_AFTER_HOURS * 3_600_000);
const stuckAt = (o: OrderRow) => new Date(Date.parse(o.ordering_at!) + ORDERING_STALE_MIN * 60_000);
const tellPending = (o: OrderRow | null) => o?.status === "not_paid" && o.unpaid_notice === "pending";
/** What of an order its jobs follow: a change of it arms or cancels them. */
const stateOf = (o: OrderRow | null) => (o ? `${o.status}/${o.unpaid_notice ?? ""}` : "gone");
const orderIdOf = (item: JobItem, handler: string): string | null =>
  item.kind === "job" && item.key?.startsWith(`${handler}:`) ? item.key.slice(handler.length + 1) : null;

/** The job an order should have now, if any: its handler (the key's prefix) and when. */
export function wantedJob(o: OrderRow | null, now: Date): { handler: string; at: Date } | null {
  if (o?.status === "placed" && o.placed_at) return { handler: UNPAID_JOB, at: unpaidAt(o) };
  if (tellPending(o)) return { handler: UNPAID_JOB, at: new Date(now.getTime() + TELL_AGAIN_MIN * 60_000) };
  if (o?.status === "ordering" && o.ordering_at) return { handler: STUCK_JOB, at: stuckAt(o) };
  return null;
}

export function mountOrderJobs(db: Db, emit: Emit, deps: { jobs: () => OrderJobsApi | null; now: () => Date; log?: (line: string) => void }) {
  const log = deps.log ?? ((line: string) => console.warn(`[planner] ${line}`));
  const followed = new Map<string, string>();
  // One after another, so a cancel never overtakes the schedule before it.
  let queue: Promise<void> = Promise.resolve();

  /** Arm the order's job, and cancel the one it no longer has. */
  async function syncNow(id: string): Promise<void> {
    const jobs = deps.jobs();
    if (!jobs) return;
    const want = wantedJob(orderById(db, id), deps.now());
    for (const handler of [UNPAID_JOB, STUCK_JOB]) {
      const key = `${handler}:${id}`;
      const r = want?.handler === handler ? await jobs.schedule(key, { handler, at: want.at.toISOString() }) : await jobs.cancel(key);
      if ((r as { ok?: boolean } | undefined)?.ok === false) log(`the order job ${key} was not set: ${(r as { reason?: string }).reason ?? "no answer"}`);
    }
  }
  const sync = (id: string): Promise<void> => (queue = queue.then(() => syncNow(id)).catch((e) => log(`the order jobs of ${id} were not set: ${String(e)}`)));

  /** The app's emit, and the order's jobs set again when its state changed. */
  const watched: Emit = (table, id, op, by) => {
    emit(table, id, op, by);
    if (table !== "orders") return;
    const state = stateOf(orderById(db, id));
    if (followed.get(id) === state) return;
    followed.set(id, state);
    void sync(id);
  };
  const commit = (work: (tx: Db, changes: Change[]) => void) => {
    const changes: Change[] = [];
    db.transaction((tx) => work(tx as unknown as Db, changes));
    emitAll(watched, changes);
  };

  /** The line about an order closed as not paid, said once; one that did not go is tried again later. */
  async function tellUnpaid(ctx: RoutineCtx, o: OrderRow): Promise<void> {
    try {
      const placedDay = weekdayLong(todayStr(new Date(o.placed_at ?? o.updated_at)));
      await wake(ctx, UNPAID_PROMPT, { order_id: o.id, message: unpaidText(appLabel(db, o.app), placedDay) });
    } catch (e) {
      await sync(o.id);
      throw e;
    }
    db.update(orders).set({ unpaid_notice: "sent", updated_at: new Date().toISOString() }).where(eq(orders.id, o.id)).run();
    watched("orders", o.id, "update", "app");
  }

  const handlers = {
    /** `unpaid:<order>`: placed and not paid within the day: closed as not paid, then the family told, once. */
    [UNPAID_JOB]: async (ctx: RoutineCtx, item: JobItem): Promise<void> => {
      const id = orderIdOf(item, UNPAID_JOB);
      if (!id) return;
      const now = deps.now();
      const o = orderById(db, id);
      if (o?.status === "placed" && o.placed_at) {
        if (now < unpaidAt(o)) return sync(id);
        commit((tx, changes) => rollUnpaid(tx, o, "app", { changes, at: now }));
      }
      // One paid meanwhile, or recorded unpaid by the agent (who says it itself), is not spoken of.
      const cur = orderById(db, id);
      if (tellPending(cur)) await tellUnpaid(ctx, cur!);
    },
    /** `stuck:<order>`: being ordered for an hour with nothing recorded: open again, as her cart, with why. */
    [STUCK_JOB]: async (_ctx: RoutineCtx, item: JobItem): Promise<void> => {
      const id = orderIdOf(item, STUCK_JOB);
      if (!id) return;
      const now = deps.now();
      const o = orderById(db, id);
      if (o?.status !== "ordering" || !o.ordering_at) return;
      if (now < stuckAt(o)) return sync(id);
      commit((tx, changes) => reopenCart(tx, o, "app", { changes, at: now, note: NOT_ORDERED_NOTE }));
    },
  };

  return {
    /** Use for every write of an order: the order's jobs follow its state. */
    emit: watched,
    handlers,
    /** Every order's jobs set again (at boot): an order that changed while the app was away, or one from before the jobs. */
    async armAll(): Promise<void> {
      for (const o of db.select().from(orders).all()) {
        followed.set(o.id, stateOf(o));
        if (wantedJob(o, deps.now())) await sync(o.id);
      }
    },
    /** Resolves once every job change asked for so far was sent (tests). */
    settled: () => queue,
  };
}

/** The order jobs' handlers, for createFlockApp/mountKit `jobs`, by the name each job is scheduled with. */
export function orderJobHandlers(jobs: () => Pick<ReturnType<typeof mountOrderJobs>, "handlers">) {
  return {
    [UNPAID_JOB]: (ctx: RoutineCtx, item: JobItem) => jobs().handlers[UNPAID_JOB](ctx, item),
    [STUCK_JOB]: (ctx: RoutineCtx, item: JobItem) => jobs().handlers[STUCK_JOB](ctx, item),
  };
}
