// Which of the calendar's routines are ready to start (flock.app.json `startsWhen`): all three at its first real event, one that
// is saved, not a sample and not cancelled. app-kit calls `starts[routineId](k)` on boot and after every change it hears of
// (debounced); a rule that holds starts its routine once, and the owner's own switch stays theirs after that.
//
// 4.0 keeps the events in Flock's event store, where any source writes them (the Butler's event_put, mail, a trip): the rule
// counts the old local table (an older Flock, or rows not yet moved) and the store events the app has seen live
// (fc_store_live, store.ts). app-kit's rules are synchronous, so the store side is read from that table, which the app keeps
// up to date whenever it reads the store or a person adds an event. A store write the app did not make is seen at the app's
// next read of the store: a page, the widget, get_events, the brief, or the watch below.
import { usableOf } from "./setup";
import { hasLiveStoreEvent, listRows, type StoreApi } from "./store";
import { addDays, isoDate } from "../src/pages/dates";
import type { Cal } from "./calendar";

type Sqlite = Cal["kit"]["sqlite"];
export type StartRule = (k: { db?: unknown; sqlite: Sqlite }) => boolean;

/** The calendar's first real event: a local one (setup's `usable`: saved, not a sample, not cancelled) or a live one in the store. */
const atFirstEvent: StartRule = ({ sqlite }) => usableOf({ kit: { sqlite } }) || hasLiveStoreEvent(sqlite);

/** The map mountKit's `starts` takes: one rule per routine id. */
export const starts: Record<"due-reminders" | "plan-prep" | "trip-offer", StartRule> = {
  "due-reminders": atFirstEvent,
  "plan-prep": atFirstEvent,
  "trip-offer": atFirstEvent,
};

export function wantedStarts({ sqlite }: { sqlite: Sqlite }): Record<keyof typeof starts, boolean> {
  return { "due-reminders": starts["due-reminders"]({ sqlite }), "plan-prep": starts["plan-prep"]({ sqlite }), "trip-offer": starts["trip-offer"]({ sqlite }) };
}

/** How far the watch reads the store: a year back and two ahead (three reads of the store's 366-day window). */
const WATCH_BACK_DAYS = 365, WATCH_AHEAD_DAYS = 730;
export const WATCH_EVERY_MS = 15 * 60_000;

/**
 * Until the calendar has its first real event, read the store now and then, so an event another source put there (the Butler's
 * event_put) starts the routines even when no one opens the calendar: the read notes it (listRows → fc_store_live), and the
 * first live one makes app-kit check `starts` (store.ts onFirstLiveStoreEvent). Stops for good once the rule holds. One read
 * at a time; a read that fails waits for the next. Returns `check` (one read now; true once the rule holds) and `stop`.
 */
export function watchFirstStoreEvent(cal: { kit: { sqlite: Sqlite }; now: () => Date }, store: () => StoreApi | null, opts: { everyMs?: number } = {}): { check(): Promise<boolean>; stop(): void } {
  let timer: ReturnType<typeof setInterval> | null = null;
  let busy = false;
  const holds = () => atFirstEvent({ sqlite: cal.kit.sqlite });
  const stop = () => { if (timer) clearInterval(timer); timer = null; };
  async function check(): Promise<boolean> {
    if (holds()) { stop(); return true; }
    const s = store();
    if (!s || busy) return false;
    busy = true;
    try {
      const today = isoDate(cal.now());
      await listRows(s, cal.kit.sqlite, addDays(today, -WATCH_BACK_DAYS), addDays(today, WATCH_AHEAD_DAYS), addDays);
    } catch (e) {
      console.warn(`[family-calendar] the store watch could not read the store: ${(e as Error)?.message ?? e}`);
    } finally {
      busy = false;
    }
    if (holds()) { stop(); return true; }
    return false;
  }
  timer = setInterval(() => { void check(); }, opts.everyMs ?? WATCH_EVERY_MS);
  (timer as { unref?: () => void }).unref?.();
  return { check, stop };
}
