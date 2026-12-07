// The Plan upcoming events routine: picks the events that are new or moved, bundles them (facts from memory, the steps
// Calendar Desk already made, read back from Flock) and wakes the paired agent with plan_events. Its report arrives
// through the plan_events_done operation (plan-report.ts).
import type { PlatformContext } from "@flock/app-sdk";
import { eventsToPlan, openPlan, createPlan, setPlanSession, abandonPlan, plannedMark, allStepKinds, allStepPlaces, allCoveredStepRefs, unkindedCabSteps, backfillKind, PLAN_GIVE_UP_MS, type PlanEventRef, type PlanPick } from "./planning-store";
import { ymd } from "./events";
import { retireAskCards } from "./retire-asks";
import { prepInCore } from "./central";
import { KINDS, KIND_FACTS_LIMIT, PLACE_KINDS, placeOf, type EventType, type Tier } from "./kinds";
import { tally, placeTally, placeState, type KindState } from "./tally";

const EVENT_FACTS_MAX = 3;
/** This app's own id: a person's copy has its own (`calendar-desk-1a2b3c4d`); the platform injects it as APP_ID. */
const appId = (): string => process.env.APP_ID?.trim() || "calendar-desk";
/** The pointer that ties a TODO to an event: `<app id>:<event key>`. Read per call so each copy uses its own id. */
export const pointer = (eventKey: string) => `${appId()}:${eventKey}`;
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

// The SDK methods this routine uses; typed here so the app does not depend on an SDK build that has them yet.
// `withdrawn`: a dismissed row Calendar Desk itself withdrew (its event was deleted), not one the owner closed.
// `skipped` and `closedAt` come from newer Flock; an older one leaves them out.
interface AppTaskState { sourceRef: string; status: "open" | "done" | "dismissed"; withdrawn?: true; skipped?: true; closedAt?: number; title: string; due: number | null; dueTimed: boolean; showFrom: number | null; updatedAt: number }
type Res<T> = { ok: true; data: T } | { ok: false; reason: string };
interface PlanningPlatform {
  tasks: { list(opts?: { prefix?: string }): Promise<Res<{ tasks: AppTaskState[] }>> };
  memory: { search(query: string, opts?: { person?: boolean; limit?: number; any?: boolean }): Promise<Res<{ facts: string[] }>> };
  agent: { intent<T>(name: string, payload: Record<string, unknown>): Promise<Res<T>> };
}

export interface BundleStep { key: string; /** absent for a step recorded before kinds existed */ kind?: string; title: string; due: string | null; dueTime?: string; showFrom: string | null; closed?: true }
export interface BundleEvent {
  ref: string; event: string; title: string; date: string; time?: string; allDay: boolean;
  location?: string; guests?: string[];
  change: "new" | "changed";
  /** The type stored when the event was last planned. */
  type?: EventType;
  /** What the owner did with a person-dependent step at this event's place (its venue, or the person for a gift):
   *  "on" = done there last time, "off" = the last two there dismissed. Absent when nothing counts. */
  pattern?: Record<string, "on" | "off">;
  /** A changed event's date (and time) when it was last planned: its steps were dated against this. */
  was?: { date: string; time?: string };
  facts: string[]; steps: BundleStep[];
}
/** What the owner did with past steps of a kind: the tally and the kind's memory facts. */
export interface Habit { tier: Tier; tally: KindState; facts: string[] }
export type PlanningResult = { woke: boolean; planId?: string; skipped?: "in-flight" | "nothing" | "usage" | "failed" | "core" };

// Single flight: the open-plan check below is followed by awaits (steps, memory) before the plan is stored, so two
// callers (the minute-loop retry, the tick, refresh_calendar's per-account plan) could both pass it and both wake the agent.
let running: Promise<PlanningResult> | null = null;

export function runPlanning(platform: PlatformContext, now: Date): Promise<PlanningResult> {
  if (running) return Promise.resolve({ woke: false, skipped: "in-flight" });
  const mine = planOnce(platform, now).finally(() => { if (running === mine) running = null; });
  running = mine;
  return mine;
}

async function planOnce(platform: PlatformContext, now: Date): Promise<PlanningResult> {
  // 3.0: once Flock runs prep itself (plan is a core check), this routine stands down.
  if (await prepInCore(platform, now.getTime())) return { woke: false, skipped: "core" };
  const p = platform as unknown as PlanningPlatform;
  const open = openPlan();
  if (open && now.getTime() - open.createdAt < PLAN_GIVE_UP_MS) return { woke: false, skipped: "in-flight" };
  if (open) abandonPlan(open.planId, now.getTime());
  await retireAskCards(platform);
  const t = now.getTime();
  const picks: PlanPick[] = eventsToPlan(now);
  if (picks.length === 0) return { woke: false, skipped: "nothing" };

  const listed = await p.tasks.list({ prefix: "step:" });
  const states = listed.ok ? listed.data.tasks : [];
  if (!listed.ok) console.warn(`[calendar-desk] planning: could not read steps: ${listed.reason}`);

  // The owner's habits, pooled across accounts (the same tally the report's guard uses). A cab or travel step recorded before
  // kinds existed gets its kind from its listed title first.
  for (const u of unkindedCabSteps()) {
    const row = states.find((s) => s.sourceRef === `step:${u.eventKey}:${u.stepKey}`);
    if (row) backfillKind(u.accountId, u.eventKey, u.stepKey, row.title);
  }
  const kinds = allStepKinds();
  const tallied = tally(states, kinds, t, allCoveredStepRefs());
  const places = placeTally(states, allStepPlaces(), t, allCoveredStepRefs());
  const habits: Record<string, Habit> = {};
  for (const k of [...KINDS].sort((a, b) => (a.kind < b.kind ? -1 : 1))) {
    if (k.tier === "judgement") continue;
    // Any of the query's words (an older Flock ignores `any` and needs all of them).
    const r = k.query ? await p.memory.search(k.query, { limit: KIND_FACTS_LIMIT, any: true }) : null;
    const facts = r?.ok ? r.data.facts.slice(0, KIND_FACTS_LIMIT) : [];
    const state = tallied.get(k.kind)?.state ?? "none";
    if (state === "none" && facts.length === 0) continue;
    habits[k.kind] = { tier: k.tier, tally: state, facts };
  }

  const events: BundleEvent[] = [];
  for (const [i, e] of picks.entries()) {
    const prefix = `step:${e.eventKey}:`;
    // A withdrawn step belonged to the event before it was deleted; a restored event is planned afresh, so it is left out.
    const steps = states.filter((s) => s.sourceRef.startsWith(prefix) && !s.sourceRef.slice(prefix.length).includes(":") && !s.withdrawn).map((s): BundleStep => ({
      key: s.sourceRef.slice(prefix.length), ...(kinds.has(s.sourceRef) ? { kind: kinds.get(s.sourceRef)! } : {}), title: s.title,
      due: s.due != null ? ymd(new Date(s.due)) : null, ...(s.dueTimed && s.due != null ? { dueTime: hhmm(s.due) } : {}), showFrom: s.showFrom != null ? ymd(new Date(s.showFrom)) : null,
      ...(s.status !== "open" ? { closed: true as const } : {}),
    }));
    const type = plannedMark(e.accountId, e.eventKey)?.type ?? null;
    const pattern: Record<string, "on" | "off"> = {};
    for (const kind of PLACE_KINDS) {
      const st = placeState(places, kind, placeOf(kind, e));
      if (st !== "none") pattern[kind] = st;
    }
    events.push({
      ref: `e${i + 1}`, event: pointer(e.eventKey), title: e.title, date: e.localDate,
      ...(e.startAt != null && !e.allDay ? { time: hhmm(e.startAt) } : {}), allDay: e.allDay,
      ...(e.location ? { location: e.location } : {}),
      ...(e.guests?.length ? { guests: e.guests.map((g) => (g.name ? `${g.name} <${g.email}>` : g.email)) } : {}),
      change: e.change,
      ...(type ? { type } : {}),
      ...(Object.keys(pattern).length ? { pattern } : {}),
      ...("was" in e && e.was ? { was: { date: e.was.date, ...(e.was.startAt != null && !e.allDay ? { time: hhmm(e.was.startAt) } : {}) } } : {}),
      facts: await factsFor(p, e.title), steps,
    });
  }

  const refs: PlanEventRef[] = picks.map((e, i) => ({ ref: `e${i + 1}`, accountId: e.accountId, eventKey: e.eventKey, date: e.localDate, startAt: e.allDay ? null : e.startAt }));
  const plan = createPlan(refs, now.getTime());
  const res = await p.agent.intent<{ sessionId: string }>("plan_events", {
    planId: plan.planId, today: ymd(now), nowLocal: hhmm(now.getTime()), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, events, habits,
  });
  if (!res.ok) {
    // A refused wake costs the events no try: they are offered again next run.
    abandonPlan(plan.planId, now.getTime(), { countTry: false });
    const usage = /USAGE_PAUSED/.test(res.reason);
    if (!usage) console.warn(`[calendar-desk] plan_events wake failed: ${res.reason}`);
    return { woke: false, skipped: usage ? "usage" : "failed" };
  }
  setPlanSession(plan.planId, res.data.sessionId);
  return { woke: true, planId: plan.planId };
}

/** Up to 3 memory facts for an event, as core's bundle found them: each of the title's first two capitalised runs searched as a
 *  person (a trailing possessive dropped: "Asha's birthday" asks about Asha), else the whole title; a fact that only repeats
 *  the title is dropped. */
async function factsFor(p: PlanningPlatform, title: string): Promise<string[]> {
  const runs = capitalisedRuns(title).slice(0, 2).map((r) => r.replace(/['’]s$/u, "")).filter(Boolean);
  const out: string[] = [];
  for (const q of runs.length ? runs : [title]) {
    const r = await p.memory.search(q, { person: runs.length > 0, limit: EVENT_FACTS_MAX });
    if (r.ok) for (const f of r.data.facts) if (f !== title && !out.includes(f)) out.push(f);
  }
  return out.slice(0, EVENT_FACTS_MAX);
}

/** Runs of capitalised words in a title ("Asha birthday" -> ["Asha"]; "Design Review with Asha Rao" -> ["Design Review", "Asha Rao"]); a run is up to 3 tokens. */
export function capitalisedRuns(title: string): string[] {
  const runs: string[] = [];
  let cur: string[] = [];
  const flush = () => { if (cur.length) runs.push(cur.join(" ")); cur = []; };
  for (const tok of title.split(/\s+/).filter(Boolean)) {
    if (/^\p{Lu}/u.test(tok)) { cur.push(tok); if (cur.length === 3) flush(); } else flush();
  }
  flush();
  return runs;
}
