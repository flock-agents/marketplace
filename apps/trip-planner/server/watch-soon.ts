// The soon look: one one-off job per booked flight (platform.jobs, `soon:<stop id>`), 3 hours before it leaves, instead of
// an hourly "anything leaving soon?" routine. Re-armed at boot (initialize), by each daily trip-watch run and after any
// change to the trip's bookings or stops: a flight moved has its job moved, one removed or cancelled has it cancelled.
// The look runs only while the owner keeps trip-watch on, and wakes the agent through that routine (its prompt, its chat),
// named by its manifest id.
import type { Kit } from "@flock/app-kit";
import { ROUTINE_OFF_CODE, type JobWakeItem, type PlatformContext, type RoutineContext } from "@flock/app-sdk";
import { bookings, stops } from "./db/schema";
import { WATCH_MESSAGE, WATCH_ROUTINE, instantOf, soonDue, soonTimes, standsDown, zoneNow, type InCore } from "./watch";

export const SOON_JOB = "trip-watch-soon";
const KEY_PREFIX = "soon:";
export const soonKey = (stopId: string) => `${KEY_PREFIX}${stopId}`;
/** The tables whose changes can move a flight. */
const FLIGHT_TABLES = new Set(["stops", "bookings"]);

export type SoonJobs = Pick<NonNullable<PlatformContext["jobs"]>, "schedule" | "cancel" | "list">;
/** Where the owner's switch is kept between runs (the SDK's routineStateStore). */
export type SwitchStore = { get<T>(): T | null; set(value: unknown): void };
/** The owner's trip-watch switch as last heard, and the look time each flight was last looked up for (by stop id). */
type Switch = { on: boolean; looked?: Record<string, string> };

export interface SoonWatchOptions {
  kit: Kit;
  jobs: SoonJobs;
  store: SwitchStore;
  api: () => string;
  inCore?: InCore;
  /** Work started outside a request (a change's re-arm) is held so a sleeping Flock never freezes it. */
  holdBusy?: () => () => void;
  now?: () => string;
  clock?: () => number;
}

export function soonWatch(o: SoonWatchOptions) {
  const now = o.now ?? zoneNow(o.kit);
  const clock = o.clock ?? Date.now;
  const zone = () => o.kit.settings.get<string>("timezone") ?? "Asia/Kolkata";
  const state = (): Switch => o.store.get<Switch>() ?? { on: true };
  const isOn = () => state().on;
  const setOn = (on: boolean) => o.store.set({ ...state(), on } satisfies Switch);
  /** A flight looked up for this look time is never armed for it again: a change or the daily run before the agent records
   *  its check wakes nobody a second time. A flight moved to another time gets its new look. */
  const lookedFor = (stopId: string) => state().looked?.[stopId];
  const markLooked = (stopId: string, at: string) => o.store.set({ ...state(), looked: { ...state().looked, [stopId]: at } } satisfies Switch);
  /** Only the flights still watched keep their mark. */
  const keepLooked = (stopIds: Set<string>) => {
    const looked = state().looked ?? {};
    if (Object.keys(looked).every((id) => stopIds.has(id))) return;
    o.store.set({ ...state(), looked: Object.fromEntries(Object.entries(looked).filter(([id]) => stopIds.has(id))) } satisfies Switch);
  };

  /** The flights' look times (instants), or none while the watch is off or Flock's core prep watches the trip. */
  async function flights(): Promise<Map<string, { at: string; stop_id: string }>> {
    if (!isOn() || (await standsDown(o.inCore))) return new Map();
    const times = soonTimes(o.kit.db.select().from(stops).all(), o.kit.db.select().from(bookings).all(), now());
    return new Map(times.map((t) => [soonKey(t.stop_id), { at: instantOf(t.at, zone()), stop_id: t.stop_id }]));
  }

  /** Whether the flight's job should be (re)armed: a look time still ahead that differs from the job's. One already passed
   *  (armed at that past time, so Flock runs it now) only when a job is still armed for another time (the flight moved), or
   *  the soon check still wants the flight (added 2 to 3 hours before it leaves, not looked up in the last 2 hours). A flight
   *  looked up lately is never armed again, so a change or the daily run between the look and departure wakes nobody. */
  const shouldArm = (at: string, armed: string | undefined, stillDue: boolean) =>
    armed !== at && (Date.parse(at) > clock() || armed !== undefined || stillDue);

  async function armOnce(): Promise<void> {
    const want = await flights();
    const due = new Set(want.size ? soonDue(o.kit, now(), clock()).map((d) => d.stop_id) : []);
    if (want.size) keepLooked(new Set([...want.values()].map((w) => w.stop_id)));
    const listed = await o.jobs.list();
    const have = new Map(listed.ok ? listed.data.jobs.filter((j) => j.key.startsWith(KEY_PREFIX)).map((j) => [j.key, j.nextAt]) : []);
    for (const [key, w] of want) {
      if (!shouldArm(w.at, have.get(key), due.has(w.stop_id) && Date.parse(lookedFor(w.stop_id) ?? "") !== Date.parse(w.at))) continue;
      const r = await o.jobs.schedule(key, { handler: SOON_JOB, at: w.at, payload: { stop_id: w.stop_id } });
      if (!r.ok) console.warn("[trip-planner] could not arm the soon look", key, ":", r.reason);
    }
    for (const key of have.keys()) if (!want.has(key)) await o.jobs.cancel(key);
  }

  // One re-arm at a time; changes during it ask for one more pass after it.
  let running: Promise<void> | null = null;
  let again = false;
  function rearm(): Promise<void> {
    if (running) { again = true; return running; }
    const release = o.holdBusy?.();
    running = (async () => {
      try {
        do {
          again = false;
          await armOnce().catch((e: Error) => console.warn("[trip-planner] re-arming the soon looks failed:", e.message));
        } while (again);
      } finally {
        running = null;
        release?.();
      }
    })();
    return running;
  }

  /** The job: looks the one flight up when it is still due (not cancelled, moved away or looked up in the last 2 hours). */
  async function look(ctx: Pick<RoutineContext, "platform">, item: JobWakeItem): Promise<void> {
    if (item.kind !== "job") return;
    if (!isOn() || (await standsDown(o.inCore))) return;
    const stopId = (item.payload as { stop_id?: unknown } | undefined)?.stop_id;
    const checks = soonDue(o.kit, now(), clock()).filter((d) => d.stop_id === stopId);
    if (!checks.length) return;
    const woken = await ctx.platform.routines!.wake(WATCH_ROUTINE, WATCH_MESSAGE, { api: o.api(), checks });
    if (woken.ok) { markLooked(String(stopId), item.dueAt); return; }
    // Flock refuses a routine the owner turned off or paused: the watch is off, so its looks go.
    if ("code" in woken && woken.code === ROUTINE_OFF_CODE) { setOn(false); await rearm(); return; }
    throw new Error(`could not wake the agent: ${woken.reason}`);
  }

  return {
    rearm,
    look,
    /** A trip-watch run: the owner has the watch on (the daily sort re-arms the looks). */
    watchRan: () => { setOn(true); return rearm(); },
    /** initialize: the routines the owner has on (an array is authoritative; none from the platform leaves the switch as it was). */
    switched: (enabledRoutines?: string[]) => { if (Array.isArray(enabledRoutines)) setOn(enabledRoutines.includes(WATCH_ROUTINE)); return rearm(); },
    /** Re-arms after each change to the trip's bookings or stops. Returns the unsubscribe. */
    followChanges: () => o.kit.ctx.events.subscribe((e) => { if (FLIGHT_TABLES.has(e.table)) void rearm(); }),
  };
}
