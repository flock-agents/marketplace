// Slack Desk's lifecycle: what the platform may ask, answered from THIS app's own records.
//
// Every hook here reads slack-desk.db and nothing else. That is the U4 contract — the platform
// calls freely and the app decides — and it is what makes initialize safe to call at boot, on
// landing, and again whenever a workspace is connected.

import type { AppLifecycleHooks, JobHandlers, ProgressItem } from "@flock/app-sdk";
import type { PlatformContext } from "@flock/app-sdk";
import {
  getInit, listInit, markInitFinished, markInitStarted, harvestRanToday, clearHarvestDay,
  knownAccounts, forgetAccount, getWorkspace, harvestDayState, getMeta, setMeta, callsSpentToday, type InitRecord,
} from "./store";
import {
  harvestDayKey, harvestOnce, readConfig, FIRST_RUN_MAX_BLOCKS, DEFAULT_HARVEST_HOUR, READS_PER_PASS, type HarvestConfig,
} from "./harvest";

/**
 * How far back the FIRST harvest reads — NARROW, then widening only if it finds nothing.
 *
 * This was a flat 14 days, paired with a rule that treated every channel as picked, so the first
 * pass was the widest window times the widest tier: the biggest spend the app ever makes, on the
 * one pass the owner is watching, on a source where most content concerns nobody in particular.
 *
 * The tension that produced it is real — a 48-hour window on a quiet install finds nothing, and an
 * empty memory reads as broken. The answer is to widen the WINDOW and never the rule: a normally
 * active workspace pays for two days of engaged conversations, and only a genuinely quiet one
 * reaches further back, where reaching back is cheap precisely because it is quiet.
 */
const FIRST_RUN_WINDOWS_HOURS = [48, 7 * 24, 14 * 24];

/** The manifest's daily routine: the owner's switch and settings for the harvest. */
export const ROUTINE_ID = "memory-extraction";
/** The one-off job that resumes a pass that stopped short (or a first read still owed). */
export const HARVEST_RESUME = "harvest-resume";
/** How long a stopped pass waits before it resumes: the pace the hourly routine used to resume it at. */
export const RESUME_AFTER_MS = 3_600_000;
/** The longest a failed first read waits between tries (they back off 1 h, 2 h, 4 h ... up to this). */
export const RETRY_CAP_MS = 24 * 3_600_000;
/** The routine's minute: off the hour, as it always was. */
const HARVEST_MINUTE = 17;

/**
 * The routine's settings as Flock last handed them over (a tick carries them, a job run does not). progress() and the
 * resume job must key the day the same way the tick did, or a day that ran reads as owed.
 */
function storedConfig(): HarvestConfig {
  return readConfig(getMeta<Record<string, unknown>>("routineConfig") ?? undefined);
}

/** Whether the owner has the daily routine on, as Flock last said. Unknown counts as on: it is on by default. */
function routineOn(): boolean {
  return getMeta<boolean>("routineOn") ?? true;
}

/**
 * May a job run a day's pass? Only with the routine on and its settings known: until the routine's own run has handed
 * them over (the first boot after an upgrade), a pass would read the wrong channels on default settings.
 */
function dailyAllowed(): boolean {
  return routineOn() && getMeta("routineConfig") !== null;
}

type Retry = { tries: number; at: number };

/** Failed first reads: how many tries so far and when the next one is due, per account. */
function failedReads(): Record<string, Retry> {
  return getMeta<Record<string, Retry>>("firstReadRetry") ?? {};
}

/** Count a failed first read (backing off) or clear the count (it read, or the account is gone). */
function recordFirstRead(accountId: string, failed: boolean): void {
  const all = failedReads();
  if (failed) {
    const tries = (all[accountId]?.tries ?? 0) + 1;
    all[accountId] = { tries, at: Date.now() + Math.min(RESUME_AFTER_MS * 2 ** (tries - 1), RETRY_CAP_MS) };
  } else {
    delete all[accountId];
  }
  setMeta("firstReadRetry", all);
}

/**
 * Accounts initialize still owes work to: never started, stopped on its read budget (`owed`), or
 * started and failed. A failed or owed record stays pending precisely so the next initialize (or
 * the resume job) picks it up: a transient refusal (a busy
 * account guard, an expired token, Slack itself being slow) must not permanently convince the
 * app that this workspace was set up.
 */
function pending(): string[] {
  return listInit()
    .filter((r) => !r.finishedAt || r.outcome !== "done")
    .map((r) => r.accountId);
}

const OWED_NOTE = "Reading more of your Slack in the next pass";

/** Accounts a pass is running for in this process, so a tick, a job and an initialize never double one. */
const inFlight = new Set<string>();
/** Accounts removed from Flock while a pass ran for them: forgotten when it ends, so it cannot write them back. */
const removedInFlight = new Set<string>();

/** Run `work` for an account unless a pass is already running for it. */
async function exclusive(accountId: string, work: () => Promise<void>): Promise<void> {
  if (inFlight.has(accountId)) return;
  inFlight.add(accountId);
  try {
    await work();
  } finally {
    inFlight.delete(accountId);
    if (removedInFlight.delete(accountId)) forget(accountId);
  }
}

/** Drop everything held for an account, its first-read retries included. */
function forget(accountId: string): void {
  forgetAccount(accountId);
  recordFirstRead(accountId, false);
}

/**
 * "Slack · Gostych" when the workspace is known, else "Slack". Two workspaces titled just "Slack"
 * are indistinguishable on Home.
 */
function rowTitle(accountId: string): string {
  const team = getWorkspace(accountId)?.team?.trim();
  return team ? `Slack · ${team}` : "Slack";
}

/**
 * Forget accounts that no longer exist.
 *
 * The `account.removed` event (slackDeskJobs.accountRemoved) forgets an account the moment it goes; this is the
 * sweep for anything that went while the app was not listening. A landing or boot call
 * (anything but `account-added`) names EVERY Slack account the paired agent holds (platform
 * app-lifecycle.ts, 2026-10-08). That list is authoritative, so any account we hold records for
 * that is not on it is gone — deleted from Flock, or no longer this agent's to read.
 *
 * A connect names only the new account, and a call naming nothing (an older platform, or an agent
 * holding no Slack account) says nothing about the rest — neither may drop anything.
 */
function forgetDeparted(reason: string, accountIds: string[] | undefined): void {
  if (reason === "account-added" || !accountIds || accountIds.length === 0) return;
  const live = new Set(accountIds);
  for (const accountId of knownAccounts()) {
    if (live.has(accountId) || inFlight.has(accountId)) continue;
    console.log(`[slack-desk] forgetting ${accountId}: no longer among the platform's accounts`);
    forget(accountId);
  }
}

/**
 * The first read of a workspace, and its verdict on the init record. Called by initialize and,
 * for a workspace whose first read is still owed, by the routine's run and the resume job.
 */
function firstPass(accountId: string, platform: PlatformContext): Promise<void> {
  return exclusive(accountId, () => readFirst(accountId, platform));
}

async function readFirst(accountId: string, platform: PlatformContext): Promise<void> {
  try {
    // THE FIRST PASS LOOKS FURTHER BACK THAN A DAILY ONE, because it is the only pass with a
    // backlog to find. The steady-state window is 24 hours — right for a routine that ran
    // yesterday, useless on the day you install: a workspace whose last real conversation was
    // two days ago yields an agent with no memory at all, which reads as "it didn't work"
    // rather than "there was nothing in the last 24 hours".
    //
    // email-desk draws the same distinction (a 14-day onboarding window) for the same reason.
    // Everything else is deliberately identical to the daily recipe — same sources, same
    // filters — so there is no separate first-run path to keep in step.
    // FIRST-RUN TIERING, and it is not a detail. `readConfig(undefined)` yields NO picked
    // channels, so on a first pass every channel is discovered — and under the tier rules
    // every conversation without a direct owner signal would land in `skip`. The one harvest
    // whose whole job is to make the agent visibly know something would extract almost
    // nothing. So a first run treats discovered channels as picked and lets the BLOCK CAP
    // bound the spend instead of the tier, which is what email-desk's onboarding does.
    // Escalate only on an EMPTY result: each window is tried with the same engaged-only rule,
    // and the first one that finds anything wins. `firstRun` no longer widens the tier — the
    // window is the whole of the first-run adaptation.
    let out = await harvestOnce(accountId, {
      ...readConfig(undefined), lookbackHours: FIRST_RUN_WINDOWS_HOURS[0]!,
      maxBlocks: FIRST_RUN_MAX_BLOCKS,
    }, { platform });

    for (const hours of FIRST_RUN_WINDOWS_HOURS.slice(1)) {
      if (out.blocks > 0 || out.stopReason) break;
      console.log(`[slack-desk] first pass found nothing in ${FIRST_RUN_WINDOWS_HOURS[0]}h — widening to ${hours}h`);
      // The day guard would refuse a second pass, and this is still the FIRST harvest: the
      // previous attempt remembered nothing, so there is nothing to protect from a re-read.
      clearHarvestDay(accountId, harvestDayKey(new Date(), readConfig(undefined).harvestHour));
      out = await harvestOnce(accountId, {
        ...readConfig(undefined), lookbackHours: hours, maxBlocks: FIRST_RUN_MAX_BLOCKS,
      }, { platform });
    }

    // REFUSED FIRST: every call refused and nothing read is a real failure, even when the refusal
    // (a busy lease) also ended the pass's reads. Only then is a stopped-on-budget pass what it
    // is UNFINISHED, not failed: `owed`, shown as running, resumed by the resume job.
    const failed = out.errors > 0 && out.fetched === 0;
    recordFirstRead(accountId, failed);
    if (failed) {
      console.warn(`[slack-desk] initialize read nothing for ${accountId} (${out.errors} refused call(s)); will retry`);
      markInitFinished(accountId, "failed", "Could not read Slack yet");
    } else if (out.stopReason === "reads-exhausted") {
      console.log(`[slack-desk] first pass for ${accountId} stopped on its read budget; the resume job picks it up`);
      markInitFinished(accountId, "owed", OWED_NOTE);
    } else {
      markInitFinished(accountId, "done", "Slack is set up");
    }
  } catch (e: any) {
    console.error(`[slack-desk] initialize failed for ${accountId}: ${e?.message ?? e}`);
    recordFirstRead(accountId, true);
    markInitFinished(accountId, "failed", "Could not finish reading Slack");
  }
}

/** One workspace's daily pass. A pass that throws is logged; the resume job tries it again. */
function dailyPass(accountId: string, cfg: HarvestConfig, platform: PlatformContext): Promise<void> {
  return exclusive(accountId, async () => {
    try {
      await harvestOnce(accountId, cfg, { platform });
    } catch (e: any) {
      console.error(`[slack-desk] harvest failed for ${accountId}: ${e?.message ?? e}`);
    }
  });
}

/**
 * Does this workspace owe work for `day`? A first read not yet done always does. A day's pass does when it stopped short
 * (on its block budget, failed batches, or a read refusal with reads still left today), and, with `neverRanToo`, when
 * no pass ran that day at all (the routine's own run, or a day missed while the Flock was off). A quiet day that read
 * nothing new is NOT owed (re-reading it would be asking Slack "anything new yet?"), nor is a day whose reads are spent.
 */
function owes(rec: InitRecord, day: string, daily: boolean, neverRanToo: boolean): boolean {
  if (!rec.finishedAt) return false;                   // still initializing: leave it alone
  if (rec.outcome !== "done") return true;
  if (!daily) return false;
  const state = harvestDayState(rec.accountId, day);
  if (!state) return neverRanToo;
  if (state.claimed || state.stopReason === null) return false;
  return !(state.stopReason === "reads-exhausted" && callsSpentToday(rec.accountId, day) >= READS_PER_PASS);
}

/** When owed work should run: a failed first read at its backed-off time, a missed day now, anything else in an hour. */
function runAt(rec: InitRecord, day: string, nowMs: number): number {
  if (rec.outcome === "failed") return failedReads()[rec.accountId]?.at ?? nowMs + RESUME_AFTER_MS;
  if (rec.outcome === "done" && !harvestDayState(rec.accountId, day)) return nowMs;
  return nowMs + RESUME_AFTER_MS;
}

/**
 * Every workspace's owed work that is due now: a first read (a failed one once its back-off is up), else the day's
 * pass. Workspaces that owe nothing are left alone.
 */
async function runOwed(platform: PlatformContext, cfg: HarvestConfig, daily: boolean, now: Date): Promise<void> {
  const day = harvestDayKey(now, cfg.harvestHour);
  for (const rec of listInit()) {
    if (!owes(rec, day, daily, true)) continue;
    if (rec.outcome === "done") await dailyPass(rec.accountId, cfg, platform);
    else if (rec.outcome !== "failed" || runAt(rec, day, now.getTime()) <= now.getTime()) await firstPass(rec.accountId, platform);
  }
}

/**
 * Arm `harvest-resume` for the soonest owed work, cancel it once nothing is owed. On a `catchUp` (boot) a day that
 * never ran counts too. The payload's day bounds the job: it finishes the day it was armed for and never starts a new
 * one (that is the routine's own run, and the owner may have switched it off since).
 */
async function armResume(platform: PlatformContext, cfg: HarvestConfig, now: Date, catchUp: boolean): Promise<void> {
  const day = harvestDayKey(now, cfg.harvestHour);
  const daily = dailyAllowed();
  const times = listInit()
    .filter((rec) => owes(rec, day, daily, catchUp))
    .map((rec) => runAt(rec, day, now.getTime()));
  const r = times.length > 0
    ? await platform.jobs?.schedule(HARVEST_RESUME, {
      handler: "harvestResume",
      at: new Date(Math.min(...times)).toISOString(),
      payload: { day },
    })
    : await platform.jobs?.cancel(HARVEST_RESUME);
  if (r && !r.ok) console.warn(`[slack-desk] ${HARVEST_RESUME} not updated: ${r.reason}`);
}

/** "HH:MM" for the owner's harvest hour, at the routine's minute. */
function dailyTime(hour: number): string {
  return `${String(hour).padStart(2, "0")}:${String(HARVEST_MINUTE).padStart(2, "0")}`;
}

/**
 * Move the routine's daily time when the owner changed the harvest hour (from the one last stored, or the default the
 * manifest's cron carries). Only then: a time the owner set on the routine itself is never overridden.
 */
async function keepDailyTime(platform: PlatformContext, previousHour: number, hour: number): Promise<void> {
  if (previousHour === hour) return;
  const r = await platform.routines?.setDailyTime?.(ROUTINE_ID, dailyTime(hour));
  if (r && !r.ok) console.warn(`[slack-desk] could not move ${ROUTINE_ID} to ${dailyTime(hour)}: ${r.reason}`);
}

/**
 * Keep the routine's settings and switch as Flock handed them over (a routine run, or initialize, which Flock re-runs
 * when the owner edits or switches the routine), and move its daily time when the harvest hour changed.
 */
async function rememberRoutine(platform: PlatformContext, values: Record<string, unknown>, on: boolean): Promise<HarvestConfig> {
  const previousHour = getMeta("routineConfig") === null ? DEFAULT_HARVEST_HOUR : storedConfig().harvestHour;
  setMeta("routineConfig", values);
  setMeta("routineOn", on);
  const cfg = readConfig(values);
  await keepDailyTime(platform, previousHour, cfg.harvestHour);
  return cfg;
}

export const slackDeskHooks: AppLifecycleHooks = {
  /**
   * IDEMPOTENT BY CONSTRUCTION. A workspace that finished SUCCESSFULLY is already ready and is
   * skipped; one that is unfinished (a process that died mid-run) or that finished having read
   * nothing is work this app still OWES, and is resumed. The platform does not need to tell us
   * which case it is, and deliberately does not: `reason` is for the log.
   */
  async initialize(ctx) {
    const named = ctx.accountIds ?? [];
    forgetDeparted(ctx.reason, ctx.accountIds);
    if (ctx.enabledRoutines) setMeta("routineOn", ctx.enabledRoutines.includes(ROUTINE_ID));
    const setting = ctx.routineSettings?.find((r) => r.appRoutineId === ROUTINE_ID);
    if (setting) await rememberRoutine(ctx.platform, setting.values, setting.enabled);
    const sub = await ctx.platform.jobs?.on("account.removed", "accountRemoved");
    if (sub && !sub.ok) console.warn(`[slack-desk] could not listen for removed accounts: ${sub.reason}`);
    for (const accountId of named) {
      const rec = getInit(accountId);
      // Only a `done` record ends the obligation. `failed` is finished-but-not-ready, and
      // treating it as ready is what made one bad first pass permanent.
      if (rec?.finishedAt && rec.outcome === "done") continue;
      markInitStarted(accountId, "Connecting to Slack");
    }

    const todo = named.length > 0 ? pending().filter((a) => named.includes(a)) : pending();
    if (todo.length === 0) console.log(`[slack-desk] initialize (${ctx.reason}): nothing owed`);
    for (const accountId of todo) await firstPass(accountId, ctx.platform);

    // Whatever is still owed (a first read, a stopped day, a day missed while the Flock was off) gets its resume job.
    await armResume(ctx.platform, storedConfig(), new Date(), true);
  },

  /**
   * The daily routine is due (its cron, at the owner's harvest hour). Reads the day for every workspace and resumes any
   * first read still owed; whatever stops short is picked up by `harvest-resume`.
   */
  async tick(ctx) {
    // The wire shape, not the platform's: the lifecycle client reduces each routine to
    // {id, appId, appRoutineId, trigger} because that is all an app needs to recognise its own work.
    const routine = ctx.readRoutines.find((r) => r.appRoutineId === ROUTINE_ID);
    if (!routine) return;
    const filter = (routine.trigger as { filter?: Record<string, unknown> } | undefined)?.filter ?? {};
    const cfg = await rememberRoutine(ctx.platform, filter, true);
    // A routine names its workspace through the app's own init records: this app is
    // account-partitioned and a scheduled routine carries no accountId.
    const now = new Date();
    await runOwed(ctx.platform, cfg, true, now);
    await armResume(ctx.platform, cfg, now, false);
  },

  /** From our own record. Never started ⇒ nothing to wait on ⇒ released (fail open). */
  status(accountId) {
    const rec = getInit(accountId);
    return !rec || !!rec.finishedAt;
  },

  /**
   * What the home page should say, in this app's words. No app name — the platform concatenates
   * these with every other app's and the user is watching their setup, not our app.
   */
  progress(): ProgressItem[] {
    const today = harvestDayKey(new Date(), storedConfig().harvestHour);
    return listInit().map((rec) => {
      const title = rowTitle(rec.accountId);
      if (!rec.finishedAt) {
        return { id: rec.accountId, title, message: rec.note ?? "Reading your channels…", state: "running" as const };
      }
      // Unfinished, not failed: shown as running, never as the red warning a real failure gets.
      if (rec.outcome === "owed") {
        return { id: rec.accountId, title, message: rec.note ?? OWED_NOTE, state: "running" as const };
      }
      if (rec.outcome === "failed") {
        return { id: rec.accountId, title, message: rec.note ?? "Could not finish reading Slack", state: "error" as const };
      }
      const ran = harvestRanToday(rec.accountId, today);
      return {
        id: rec.accountId,
        title,
        message: ran ? "Up to date with your channels" : "Set up — reading again tomorrow",
        state: "done" as const,
      };
    });
  },
};

/**
 * The app's own background work (apps never poll). `harvestResume` resumes what a pass left owed, for the day it was
 * armed for; `accountRemoved` forgets a Slack workspace the moment it leaves Flock.
 */
export const slackDeskJobs: JobHandlers = {
  async harvestResume(ctx, item) {
    if (item.kind !== "job") return;
    const cfg = storedConfig();
    const now = new Date();
    const armedFor = (item.payload as { day?: unknown } | undefined)?.day;
    const daily = dailyAllowed() && armedFor === harvestDayKey(now, cfg.harvestHour);
    await runOwed(ctx.platform, cfg, daily, now);
    await armResume(ctx.platform, cfg, now, false);
  },

  async accountRemoved(ctx, item) {
    if (item.kind !== "event") return;
    for (const p of item.payloads) {
      if (p.skillId !== "slack" || typeof p.accountId !== "string") continue;
      console.log(`[slack-desk] forgetting ${p.accountId}: removed from Flock`);
      if (inFlight.has(p.accountId)) removedInFlight.add(p.accountId);
      else forget(p.accountId);
    }
    await armResume(ctx.platform, storedConfig(), new Date(), false);
  },
};
