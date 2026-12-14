import { useCallback, useEffect, useRef, useState } from "react";
import { kitFetch, subscribeEvents, useToast } from "../flock/ui";
import type { SyncView } from "../../server/trackers/routes";
import { SYNC_TABLE } from "../../server/trackers/sync-now";
import type { TrackerResult, TrackerState } from "../../server/trackers/run";
import { connectToast, failedTrackers, followSync } from "./tracker-sync";

const STATUS = "trackers/sync-now";
const CONNECT = "trackers/connect";

/** The Sync button's state: start a pass over every connected tracker, follow it through the server's change events until
 *  it finishes, then say how it went. */
export function useTrackerSync() {
  const toast = useToast();
  const show = useRef(toast.show);
  show.current = toast.show;
  const [running, setRunning] = useState(false);
  const [failed, setFailed] = useState<TrackerResult[]>([]);
  const [trackers, setTrackers] = useState<TrackerState[] | null>(null);
  const following = useRef(false);   // a pass this page started or found running: only its end is told in a toast
  const seq = useRef(0);             // only the latest fetch may land

  const land = useCallback((s: SyncView, own: boolean) => {
    setTrackers(s.trackers);
    const next = followSync(s, following.current, own);
    following.current = next.following;
    setRunning(next.running);
    if (!s.running) setFailed(failedTrackers(s));
    if (next.toast) show.current(next.toast);
  }, []);

  const fetchStatus = useCallback(async (own: boolean, init?: RequestInit) => {
    const mine = ++seq.current;
    const s = await kitFetch<SyncView>(STATUS, init);
    if (mine === seq.current) land(s, own);
  }, [land]);

  // The server announces each step of a pass (start, each tracker, finish): the status is fetched again then, and on
  // reconnect. A pass the page did not start (the hourly routine) only refreshes the failures beside the button.
  useEffect(() => {
    const refresh = () => { fetchStatus(false).catch(() => setRunning(false)); };
    fetchStatus(true).catch(() => {});
    return subscribeEvents((e) => { if (e.table === SYNC_TABLE) refresh(); }, refresh);
  }, [fetchStatus]);

  const start = useCallback(async () => {
    setRunning(true);
    following.current = true;   // a pass that ends before its answer lands is still told
    try { await fetchStatus(true, { method: "POST" }); }
    catch { following.current = false; setRunning(false); show.current({ message: "Couldn't start the sync", tone: "danger" }); }
  }, [fetchStatus]);

  // Connect goes through the coach: it asks the owner in Flock, so the account lands on the coach the app reads it through.
  const [asking, setAsking] = useState(false);
  const connect = useCallback(async (tracker: TrackerState) => {
    setAsking(true);
    try {
      await kitFetch(CONNECT, { method: "POST", body: JSON.stringify({ id: tracker.id }) });
      show.current({ message: connectToast(tracker), tone: "success" });
    } catch { show.current({ message: `Couldn't ask the coach to connect ${tracker.name}`, tone: "danger" }); }
    finally { setAsking(false); }
  }, []);

  return { running, failed, trackers, start, asking, connect };
}
