// Sync trackers, run by the app: the dashboard's button and the scheduled routine start the same pass, one at a time.
// Each step of a pass (start, each tracker done, finished or failed) is told to live pages as a change of SYNC_TABLE, so
// the page fetches the status again instead of asking on a timer.
import type { RunReport, TrackerResult } from "./run";

/** The routine handler the manifest names (flock.app.json routines[].handler): the scheduled pass. */
export const SYNC_ROUTINE = "tracker-sync";
/** The name a pass's steps are announced under on the kit's change stream (no table of its own: the state is the status). */
export const SYNC_TABLE = "tracker_sync";
/** Who those announcements are from. */
export const SYNC_BY = `app:${SYNC_ROUTINE}`;

/** A pass over the trackers; it calls `step` as each tracker finishes. */
export type Pass = (step: (r: TrackerResult) => void) => Promise<RunReport>;
export interface LastPass { at: string; ok: boolean; message: string; newest: string | null; todayAsOf: string | null; trackers: TrackerResult[] }
/** `progress`: the trackers the pass under way has finished so far (empty when none is running). */
export interface SyncStatus { running: boolean; progress: TrackerResult[]; last: LastPass | null }

export interface SyncDeps {
  /** Tells live pages the status changed. */
  changed: () => void;
  /** Keeps the app busy while a pass the button started runs on after its request answered; returns the release. */
  holdBusy: () => () => void;
  clock?: () => Date;
}

const failure = (e: unknown): RunReport =>
  ({ ok: false, trackers: [], message: `Sync failed: ${e instanceof Error ? e.message : String(e)}`, newest: null, todayAsOf: null });

export function syncNow(pass: Pass, { changed, holdBusy, clock = () => new Date() }: SyncDeps) {
  let current: Promise<RunReport> | null = null;
  let progress: TrackerResult[] = [];
  let last: LastPass | null = null;

  const status = (): SyncStatus => ({ running: current !== null, progress, last });
  const step = (r: TrackerResult) => { progress = [...progress, r]; changed(); };
  const finish = (r: RunReport): RunReport => {
    last = { at: clock().toISOString(), ok: r.ok, message: r.message, newest: r.newest, todayAsOf: r.todayAsOf, trackers: r.trackers };
    return r;
  };

  /** Run a pass, or join the one under way: two at once would only fetch the same numbers twice. */
  function run(): Promise<RunReport> {
    if (current) return current;
    progress = [];
    current = pass(step)
      .catch(failure)
      .then(finish)
      .finally(() => { current = null; progress = []; changed(); });
    changed();
    return current;
  }

  return {
    status,
    run,
    /** The button: start a pass and answer at once; the page follows it through the change stream and `status`. */
    request(): SyncStatus {
      const release = holdBusy();
      void run().finally(release);
      return status();
    },
  };
}

export type SyncNow = ReturnType<typeof syncNow>;
