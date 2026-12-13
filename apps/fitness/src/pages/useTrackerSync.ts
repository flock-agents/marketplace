import { useCallback, useEffect, useRef, useState } from "react";
import { kitFetch, subscribeEvents, useToast } from "../flock/ui";
import type { SyncView } from "../../server/trackers/routes";
import { SYNC_TABLE } from "../../server/trackers/sync-now";
import type { TrackerResult, TrackerState } from "../../server/trackers/run";
import { connectToast, failedTrackers, outcomeToast } from "./tracker-sync";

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
  const following = useRef(false);   // a pass this page saw running: its end is told in a toast
  const seq = useRef(0);             // only the latest fetch may land

  const land = useCallback((s: SyncView) => {
    setRunning(s.running);
    setTrackers(s.trackers);
    if (s.running) { following.current = true; return; }
    setFailed(failedTrackers(s));
    if (!following.current) return;   // an old finished pass says nothing but keeps its failures beside the button
    following.current = false;
    const t = outcomeToast(s);
    if (t) show.current(t);
  }, []);

  const fetchStatus = useCallback(async (init?: RequestInit) => {
    const mine = ++seq.current;
    const s = await kitFetch<SyncView>(STATUS, init);
    if (mine === seq.current) land(s);
  }, [land]);

  // The server announces each step of a pass (start, each tracker, finish): the status is fetched again then, and on reconnect.
  useEffect(() => {
    const refresh = () => { fetchStatus().catch(() => setRunning(false)); };
    fetchStatus().catch(() => {});
    return subscribeEvents((e) => { if (e.table === SYNC_TABLE) refresh(); }, refresh);
  }, [fetchStatus]);

  const start = useCallback(async () => {
    setRunning(true);
    following.current = true;   // a pass that ends before its answer lands is still told
    try { await fetchStatus({ method: "POST" }); }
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
