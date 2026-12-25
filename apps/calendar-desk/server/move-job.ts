// The 3.0 move into Flock's event store until it is done: tried at start, with each read and when events are saved, and after a refusal or
// a failure again by a one-off job "move", on a doubling wait from 10 minutes up to 6 hours.
import type { PlatformContext } from "@flock/app-sdk";
import { moveToStore } from "./central";
import { getCursor, setCursor } from "./store";
import { scheduleOnce, JOB_HANDLERS } from "./flock-jobs";

export const MOVE_JOB_KEY = "move";
const TRIES = "store_move_tries";
const FIRST_WAIT_MS = 10 * 60_000;
const MAX_WAIT_MS = 6 * 3600_000;

/** Moves (or skips once done); a move left unfinished arms the "move" job. Never throws. */
export async function moveAndFollowUp(platform: PlatformContext, now: Date): Promise<void> {
  let finished: boolean;
  try {
    const r = await moveToStore(platform, now);
    if (!r) return;                                // no event store, or not paired: nothing to move
    finished = r.moved && r.adopted;
  } catch (err: any) {
    console.warn(`[calendar-desk] event store move: ${err?.message ?? err}`);
    finished = false;
  }
  if (finished) { setCursor(TRIES, ""); return; }
  const tries = Number(getCursor(TRIES)) || 0;
  setCursor(TRIES, String(tries + 1));
  await scheduleOnce(platform, MOVE_JOB_KEY, JOB_HANDLERS.move, now.getTime() + Math.min(FIRST_WAIT_MS * 2 ** tries, MAX_WAIT_MS));
}

/** The move job's run. */
export async function moveJob(ctx: { platform: PlatformContext }): Promise<void> {
  await moveAndFollowUp(ctx.platform, new Date());
}
