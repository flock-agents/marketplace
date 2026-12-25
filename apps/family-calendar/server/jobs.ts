// The app's own work with Flock (platform.jobs): it keeps no timer. Since 4.5.0 Flock itself prepares the events (reminders,
// what to do before them, trip offers), so the app has no routine and wakes nobody. What is left:
// - `storeChanged` hears Flock's events.saved (any source saving an event) and tells open pages to read the events again.
// - `storeMove` (one-off `store-move`): the first start's move into Flock's event store, again while it is not finished.
import { STORE_EVENTS_CHANGE } from "./db/constants";
import type { Cal, KitLike } from "./calendar";
import { ensureMigrated, moveDone } from "./store-migrate";

type Res<T = unknown> = { ok: true; data: T } | { ok: false; reason?: string };
/** platform.jobs as the app uses it. */
interface JobsApi {
  schedule(key: string, job: { handler: string; at?: string }): Promise<Res>;
  cancel(key: string): Promise<Res>;
  on(event: "events.saved", handler: string): Promise<Res>;
  list(): Promise<Res<{ jobs: { key: string }[] }>>;
}
const jobsOf = (platform: unknown): JobsApi | null => (platform as { jobs?: JobsApi } | null | undefined)?.jobs ?? null;

export const STORE_CHANGED_HANDLER = "storeChanged";
export const STORE_MOVE_HANDLER = "storeMove";
export const STORE_MOVE_KEY = "store-move";
const MOVE_RETRY_MS = 6 * 3600_000;

/** Moves the app's old events into Flock's event store; not finished, it goes again in 6 hours. */
export async function storeMove(cal: Cal): Promise<void> {
  if (moveDone(cal.kit.sqlite)) return;
  await ensureMigrated(cal);
  if (moveDone(cal.kit.sqlite)) return;
  const r = await jobsOf(cal.platform())?.schedule(STORE_MOVE_KEY, { handler: STORE_MOVE_HANDLER, at: new Date(cal.now().getTime() + MOVE_RETRY_MS).toISOString() });
  if (r && !r.ok) console.warn(`[family-calendar] the move into Flock's event store will wait for the next start: ${r.reason ?? "no answer"}`);
}

/** `initialize` (every boot when paired): the jobs an older version's routines left with Flock go, and the app hears saved
 *  events. Registering again replaces it. */
export async function initialize(platform: unknown): Promise<void> {
  const jobs = jobsOf(platform);
  if (!jobs) return;
  const listed = await jobs.list();
  if (listed.ok) for (const { key } of listed.data.jobs) if (key !== STORE_MOVE_KEY) await jobs.cancel(key);
  const r = await jobs.on("events.saved", STORE_CHANGED_HANDLER);
  if (!r.ok) console.warn(`[family-calendar] could not hear Flock's saved events: ${r.reason ?? "no answer"}`);
}

/** Pages read the events again. */
export function storeChanged(kit: KitLike, item: { kind: string; payloads?: Array<Record<string, unknown>>; overflow?: boolean }): void {
  if (item.kind !== "event") return;
  const id = (item.payloads ?? []).flatMap((p) => (Array.isArray(p.ids) ? p.ids : [])).find((x): x is string => typeof x === "string");
  if (id || item.overflow) kit.emitChange(STORE_EVENTS_CHANGE, item.overflow || !id ? "all" : id, "update", "flock");
}

/** The handlers mountKit's `jobs` takes, by the names the app registers with Flock. */
export const jobs = (appId: string): Record<string, (ctx: any, item: any) => Promise<void>> => ({
  [STORE_CHANGED_HANDLER]: async (ctx, item) => storeChanged(ctx.kit, item),
  [STORE_MOVE_HANDLER]: (ctx) => storeMove({ kit: ctx.kit, now: () => new Date(), platform: () => ctx.platform ?? null, appId }),
});
