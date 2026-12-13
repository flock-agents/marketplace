// 4.3.1: the app keeps no timer of its own. Flock's events.saved and one-off jobs do what the store watch and the 15-minute and
// hourly routine runs did: the routines start at the first event any source saves, a nudge goes at its time, once, plan-prep
// and the trip offer run as events come in, and the daily run lines up the day's nudges.
import { afterAll, describe, it, expect } from "bun:test";
import { mkdtempSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { Hono } from "hono";
import { ROUTINE_NOT_STARTED_CODE, ROUTINE_OFF_CODE } from "@flock/app-sdk";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { boot, fakeStore } from "./testkit";
import { ensureInternalTables, INTERNAL_TABLES, PRIVATE_TABLES } from "./calendar";
import { afterPlanDone, initialize, jobs, nudge, nudgeArm, planPrepNext, storeChanged, tripOffers, type JobItem } from "./jobs";
import { armAllNudges, DUE_PROMPT, routines } from "./routines";
import { nudgeKey } from "./flock-jobs";
import { getMeta } from "./calendar";
import { starts } from "./starts";
import { noteEnabledRoutines, routineOn } from "./switches";

// Monday 23 Nov 2026, 3 pm.
const NOW = new Date(2026, 10, 23, 15, 0);
const minutesOn = (m: number) => new Date(NOW.getTime() + m * 60_000);
const ok = <T,>(data: T) => ({ ok: true as const, data });

/** Flock's side of platform.jobs and routines.wake, recording each call. */
function fakeFlock() {
  const scheduled = new Map<string, { handler: string; at?: string; payload?: unknown }>();
  const cancelled: string[] = [], subscribed: [string, string][] = [], started: string[] = [];
  const wakes: { routine: string; message: string; data: any }[] = [];
  const said: string[] = [];
  let sayAnswer: unknown = { ok: true, delivered: true };
  return {
    scheduled, cancelled, subscribed, started, wakes, said,
    sayAnswers: (a: unknown) => { sayAnswer = a; },
    jobs: {
      schedule: async (key: string, job: { handler: string; at?: string; payload?: unknown }) => { scheduled.set(key, job); return ok({ nextAt: job.at ?? "" }); },
      cancel: async (key: string) => { cancelled.push(key); return ok({ cancelled: scheduled.delete(key) }); },
      on: async (event: string, handler: string) => { subscribed.push([event, handler]); return ok({}); },
      list: async () => ok({ jobs: [...scheduled.keys()].map((key) => ({ key })) }),
    },
    routines: {
      start: async (id: string) => { started.push(id); return ok({ started: 1, already: 0 }); },
      wake: async (routine: string, message: string, data?: unknown) => { wakes.push({ routine, message, data }); return ok({}); },
    },
    chat: { say: async (t: string) => { if ((sayAnswer as { ok?: boolean }).ok) said.push(t); return sayAnswer; } },
  };
}

/** The app as testkit boots it, with Flock's jobs, routine wakes and chat on its platform. */
async function start() {
  const store = fakeStore();
  const k = await boot({ now: () => NOW, store });
  const flock = fakeFlock();
  const platform = Object.assign(Object.create(k.tasks.platform), { jobs: flock.jobs, routines: flock.routines, chat: flock.chat });
  const ctx = { kit: k.kit, platform };
  const saved = (...ids: string[]): JobItem => ({ kind: "event", payloads: [{ ids }], overflow: false });
  return Object.assign(k, { store, flock, platform, ctx, saved });
}

const dentist = { ref: "m1", title: "Dentist", date: "2026-11-23", startTime: "16:00", reminderMinutes: 30, people: ["Aarav"] };

describe("events.saved", () => {
  it("initialize subscribes storeChanged to events.saved and arms the day's nudges; the kit gets a handler for each job", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await initialize(k.kit, { enabledRoutines: ["due-reminders"], platform: k.platform }, NOW);
    expect(k.flock.subscribed).toEqual([["events.saved", "storeChanged"]]);
    expect(Object.keys(jobs).sort()).toEqual(["nudge", "nudgeArm", "planPrepNext", "storeChanged", "tripOffers"]);
    expect(k.flock.scheduled.get(nudgeKey(id))).toEqual({ handler: "nudge", at: minutesOn(30).toISOString() });
  });

  it("the first event another source saves starts the routines (app-kit checks starts on the change) and pages are told", async () => {
    const store = fakeStore();
    const flock = fakeFlock();
    const platform = { events: store.events, jobs: flock.jobs, routines: flock.routines } as any;
    const dataDir = mkdtempSync(join(tmpdir(), "family-calendar-jobs-"));
    afterAll(() => rmSync(dataDir, { recursive: true, force: true }));
    const kit = await mountKit({ hono: new Hono(), env: { appId: "t", dataDir, apiUrl: null, token: null, agent: null }, platform } as any,
      { schema, dbFile: ":memory:", appName: "T", keepTables: INTERNAL_TABLES, privateTables: PRIVATE_TABLES, starts, startsDebounceMs: 0, jobs } as any);
    ensureInternalTables(kit.sqlite);
    const told: string[] = [];
    kit.ctx.events.subscribe((e: { table: string }) => told.push(e.table));
    await Bun.sleep(5);
    expect(flock.started).toEqual([]);
    const id = (store.as("agent:butler", dentist) as any).data.id;
    await storeChanged({ kit, platform }, { kind: "event", payloads: [{ ids: [id] }], overflow: false }, NOW);
    await Bun.sleep(5);
    expect(told).toContain("fc_store_live");
    expect(flock.started.sort()).toEqual(["due-reminders", "plan-prep", "trip-offer"]);
  });

  it("arms the saved event's nudge at its time; a move re-arms it, a cancel or delete cancels it", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(k.flock.scheduled.get(nudgeKey(id))).toEqual({ handler: "nudge", at: minutesOn(30).toISOString() });
    k.store.as("email:mail", { ...dentist, startTime: "17:00" });
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(k.flock.scheduled.get(nudgeKey(id))!.at).toBe(minutesOn(90).toISOString());
    k.store.as("email:mail", { ...dentist, startTime: "17:00", status: "cancelled" });
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(k.flock.scheduled.has(nudgeKey(id))).toBe(false);
    expect(k.flock.cancelled).toEqual([nudgeKey(id)]);
    await storeChanged(k.ctx, k.saved("evx_gone"), NOW);
    expect(k.flock.cancelled).toEqual([nudgeKey(id), nudgeKey("evx_gone")]);
  });

  it("an overflow (no ids) reads the store in full and arms every nudge of the day ahead", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, { kind: "event", payloads: [], overflow: true }, NOW);
    expect([...k.flock.scheduled.keys()].filter((key) => key.startsWith("nudge"))).toEqual([nudgeKey(id)]);
  });

  it("plan-prep runs for the saved events only, woken as the plan-prep routine", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-29", startTime: "10:00" });
    await storeChanged(k.ctx, k.saved(train), NOW);
    expect(k.flock.wakes.map((w) => w.routine)).toEqual(["plan-prep"]);
    expect(k.flock.wakes[0].data.events.map((e: any) => e.id)).toEqual([train]);
  });

  it("a routine the owner has off does nothing: no nudge armed, no plan", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", { ...dentist, ref: "PNR1", date: "2026-11-28" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);   // the first event: the rule holds
    k.flock.scheduled.clear(); k.flock.wakes.length = 0;
    noteEnabledRoutines(k.kit.sqlite, []);
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(k.flock.scheduled.size).toBe(0);
    expect(k.flock.wakes).toEqual([]);
  });
});

describe("the nudge job", () => {
  it("reminds once at its time, woken as due-reminders, even when it runs twice; a one-off then has no next nudge", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    const item: JobItem = { kind: "job", key: nudgeKey(id) };
    await nudge(k.ctx, item, minutesOn(31));
    await nudge(k.ctx, item, minutesOn(32));
    expect(k.flock.wakes.filter((w) => w.routine === "due-reminders")).toEqual([{ routine: "due-reminders", message: DUE_PROMPT, data: { reminders: [{ who: "Aarav", text: "Dentist: today, 4 pm" }] } }]);
    expect(k.flock.cancelled).toContain(nudgeKey(id));
  });

  it("a daily event's nudge arms the next day's after it goes", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", { ...dentist, repeat: "daily" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    await nudge(k.ctx, { kind: "job", key: nudgeKey(id) }, minutesOn(31));
    expect(k.flock.scheduled.get(nudgeKey(id))!.at).toBe(new Date(2026, 10, 24, 15, 30).toISOString());
  });

  it("a send that failed is tried again in 15 minutes, at most three times", async () => {
    const k = await start();
    await storeChanged(k.ctx, k.saved((k.store.as("email:mail", dentist) as any).data.id), NOW);
    k.flock.routines.wake = async () => ({ ok: false, reason: "busy" }) as any;
    await expect(nudge(k.ctx, { kind: "job", key: "nudge-retry", payload: { tries: 2 } }, minutesOn(31))).rejects.toThrow("busy");
    expect(k.flock.scheduled.get("nudge-retry")).toEqual({ handler: "nudge", at: minutesOn(46).toISOString(), payload: { tries: 3 } });
    k.flock.scheduled.clear();
    await expect(nudge(k.ctx, { kind: "job", key: "nudge-retry", payload: { tries: 3 } }, minutesOn(46))).rejects.toThrow("busy");
    expect(k.flock.scheduled.size).toBe(0);
  });

  it("with due-reminders off it sends nothing", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    noteEnabledRoutines(k.kit.sqlite, ["plan-prep", "trip-offer"]);
    await nudge(k.ctx, { kind: "job", key: nudgeKey(id) }, minutesOn(31));
    expect(k.flock.wakes.filter((w) => w.routine === "due-reminders")).toEqual([]);
  });
});

describe("the daily runs", () => {
  it("due-reminders arms the day ahead's nudges and cancels the rest", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    k.store.as("email:mail", { ...dentist, ref: "m2", date: "2026-11-30" });   // next week: armed by a later daily run
    k.flock.scheduled.set(nudgeKey("evx_old"), { handler: "nudge", at: "2026-11-23T00:00:00.000Z" });
    await armAllNudges(k.ctx, NOW);
    expect([...k.flock.scheduled.keys()]).toEqual([nudgeKey(id)]);
    expect(k.flock.cancelled).toEqual([nudgeKey("evx_old")]);
  });

  it("a daily run says the routine is on, so its jobs work again after the owner turns it back on", async () => {
    const k = await start();
    await storeChanged(k.ctx, k.saved((k.store.as("agent:butler", dentist) as any).data.id), NOW);
    noteEnabledRoutines(k.kit.sqlite, []);
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(false);
    await routines["due-reminders"]({ ...k.ctx, wakeAgent: async () => ({ ok: true }) });
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(true);
  });
});

describe("trip offers", () => {
  it("plan_done arms the trip-offers job now; it posts the offer, and a rate-limited line goes again an hour on", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(train), NOW);
    const plan = k.flock.wakes[0].data;
    await k.op("plan_done", { planId: plan.planId, events: [{ event: "e1", type: "journey", steps: [] }] }, { platform: k.platform });
    expect(k.flock.scheduled.get("trip-offers")).toMatchObject({ handler: "tripOffers" });
    k.flock.sayAnswers({ ok: false, code: "rate_limited", message: "later" });
    await tripOffers(k.ctx, { kind: "job", key: "trip-offers" }, NOW);
    expect(k.flock.scheduled.get("trip-offers")).toEqual({ handler: "tripOffers", at: minutesOn(60).toISOString() });
    k.flock.sayAnswers({ ok: true, delivered: true });
    await tripOffers(k.ctx, { kind: "job", key: "trip-offers" }, minutesOn(60));
    expect(k.flock.said).toEqual(["Your train to Chennai on 28 Nov is on the calendar. Want a trip dashboard for it?"]);
    // Asked once: nothing more is due, so no offer is armed.
    k.flock.scheduled.clear();
    await afterPlanDone(k.ctx, NOW);
    expect(k.flock.scheduled.has("trip-offers")).toBe(false);
  });
});

const OFF = { ok: false, reason: "platform 400: the routine is not woken", code: ROUTINE_OFF_CODE };

describe("review round: plans never overwrite an open one", () => {
  it("a saved event while a plan is open waits; plan_done arms the follow-up, which plans it", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(train), NOW);
    expect(k.flock.scheduled.get("plan-prep-next")).toEqual({ handler: "planPrepNext", at: minutesOn(180).toISOString() });
    const first = k.flock.wakes[0].data;
    const flight = (k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-29", startTime: "10:00" }) as any).data.id;
    k.flock.scheduled.clear();
    await storeChanged(k.ctx, k.saved(flight), minutesOn(10));
    expect(k.flock.wakes.filter((w) => w.routine === "plan-prep")).toHaveLength(1);
    // Held back: planned when the open plan is overdue, unless plan_done comes first.
    expect(k.flock.scheduled.get("plan-prep-next")).toEqual({ handler: "planPrepNext", at: minutesOn(180).toISOString() });
    expect(getMeta<{ planId: string }>(k.kit.sqlite, "plan")!.planId).toBe(first.planId);
    await k.op("plan_done", { planId: first.planId, events: [{ event: "e1", type: "journey", steps: [] }] }, { platform: k.platform });
    expect(k.flock.scheduled.get("plan-prep-next")!.handler).toBe("planPrepNext");
    await planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next" }, minutesOn(20));
    const plans = k.flock.wakes.filter((w) => w.routine === "plan-prep");
    expect(plans).toHaveLength(2);
    expect(plans[1].data.events.map((e: any) => e.id)).toEqual([flight]);
  });

  it("once plan_done answered the plan, an event saved an hour later is planned at once", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(train), NOW);
    const first = k.flock.wakes[0].data;
    await k.op("plan_done", { planId: first.planId, events: [{ event: "e1", type: "journey", steps: [] }] }, { platform: k.platform });
    expect(getMeta<{ answeredAt?: number }>(k.kit.sqlite, "plan")!.answeredAt).toBe(NOW.getTime());
    const flight = (k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-29", startTime: "10:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(flight), minutesOn(60));
    const plans = k.flock.wakes.filter((w) => w.routine === "plan-prep");
    expect(plans).toHaveLength(2);
    expect(plans[1].data.events.map((e: any) => e.id)).toEqual([flight]);
  });

  it("an event plan_done leaves out is not offered again at once: it waits PLAN_WAIT_MS, then daily after three offers", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    const flight = (k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-29", startTime: "10:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(train, flight), NOW);
    const plan = () => k.flock.wakes.filter((w) => w.routine === "plan-prep");
    const first = plan()[0].data;
    const trainRef = first.events.find((e: any) => e.id === train).ref;
    await k.op("plan_done", { planId: first.planId, events: [{ event: trainRef, type: "journey", steps: [] }] }, { platform: k.platform });
    await afterPlanDone(k.ctx, minutesOn(1));
    expect(k.flock.scheduled.get("plan-prep-next")).toEqual({ handler: "planPrepNext", at: minutesOn(180).toISOString() });
    await planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next" }, minutesOn(5));
    expect(plan()).toHaveLength(1);
    // Its wait over, it is offered again; after its third offer it waits a day.
    await planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next" }, minutesOn(180));
    expect(plan()).toHaveLength(2);
    expect(plan()[1].data.events.map((e: any) => e.id)).toEqual([flight]);
    await planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next" }, minutesOn(360));
    expect(plan()).toHaveLength(3);
    await planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next" }, minutesOn(540));
    expect(plan()).toHaveLength(3);
    expect(k.flock.scheduled.get("plan-prep-next")!.at).toBe(minutesOn(360 + 24 * 60).toISOString());
  });

  it("a re-save of an event held after its offer leaves a sooner follow-up (for events ready to plan) as it is", async () => {
    const k = await start();
    const train = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(train), NOW);
    const first = k.flock.wakes[0].data;
    await k.op("plan_done", { planId: first.planId, events: [] }, { platform: k.platform });
    k.store.as("email:mail", { ref: "F1", title: "Flight to Goa", date: "2026-11-29", startTime: "10:00" });   // ready, never offered
    await k.ctx.platform.jobs.schedule("plan-prep-next", { handler: "planPrepNext", at: minutesOn(2).toISOString() });
    await storeChanged(k.ctx, k.saved(train), minutesOn(1));
    expect(k.flock.wakes.filter((w) => w.routine === "plan-prep")).toHaveLength(1);
    expect(k.flock.scheduled.get("plan-prep-next")!.at).toBe(minutesOn(2).toISOString());
  });

  it("a failed plan wake is tried again an hour on, at most three times", async () => {
    const k = await start();
    k.flock.routines.wake = async () => ({ ok: false, reason: "busy" }) as any;
    const id = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(k.flock.scheduled.get("plan-prep-next")).toEqual({ handler: "planPrepNext", at: minutesOn(60).toISOString(), payload: { tries: 1 } });
    k.flock.scheduled.clear();
    await expect(planPrepNext(k.ctx, { kind: "job", key: "plan-prep-next", payload: { tries: 3 } }, NOW)).rejects.toThrow("busy");
    expect(k.flock.scheduled.size).toBe(0);
  });
});

describe("review round: switched off", () => {
  it("a reminder wake refused as off notes the routine off, cancels its jobs and is not tried again", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    k.flock.routines.wake = async () => OFF as any;
    await expect(nudge(k.ctx, { kind: "job", key: nudgeKey(id) }, minutesOn(31))).rejects.toThrow("not woken");
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(false);
    expect([...k.flock.scheduled.keys()].filter((key) => key.startsWith("nudge"))).toEqual([]);
  });

  it("a wake refused as not started yet is not taken as off: the routine stays on", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    k.flock.routines.wake = async () => ({ ok: false, reason: "not started", code: ROUTINE_NOT_STARTED_CODE }) as any;
    await expect(nudge(k.ctx, { kind: "job", key: nudgeKey(id) }, minutesOn(31))).rejects.toThrow("not started");
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(true);
    // Not taken as off: the send is tried again like any failed one.
    expect(k.flock.scheduled.has("nudge-retry")).toBe(true);
  });

  it("a wake that fails with other words but no off code is not taken as off", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    k.flock.routines.wake = async () => ({ ok: false, reason: "is turned off or paused" }) as any;
    await expect(nudge(k.ctx, { kind: "job", key: nudgeKey(id) }, minutesOn(31))).rejects.toThrow();
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(true);
    expect(k.flock.scheduled.has("nudge-retry")).toBe(true);
  });

  it("a plan wake refused as off notes plan-prep off with no follow-up", async () => {
    const k = await start();
    k.flock.routines.wake = async () => OFF as any;
    const id = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-28", startTime: "06:00" }) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    expect(routineOn(k.kit.sqlite, "plan-prep")).toBe(false);
    expect(k.flock.scheduled.has("plan-prep-next")).toBe(false);
  });

  it("initialize turning due-reminders off cancels its nudges", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await initialize(k.kit, { enabledRoutines: ["due-reminders", "plan-prep", "trip-offer"], platform: k.platform }, NOW);
    expect(k.flock.scheduled.has(nudgeKey(id))).toBe(true);
    await initialize(k.kit, { enabledRoutines: ["plan-prep", "trip-offer"], platform: k.platform }, NOW);
    expect(k.flock.scheduled.has(nudgeKey(id))).toBe(false);
  });

  it("initialize leaves a routine it has no word on unknown, so app-kit's start just after counts (the debounce race)", async () => {
    const k = await start();
    await storeChanged(k.ctx, k.saved((k.store.as("agent:butler", dentist) as any).data.id), NOW);
    k.kit.sqlite.run("DELETE FROM fc_meta WHERE key = 'routine_switches'");
    noteEnabledRoutines(k.kit.sqlite, []);
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(true);
    noteEnabledRoutines(k.kit.sqlite, []);
    expect(routineOn(k.kit.sqlite, "due-reminders")).toBe(false);
  });
});

describe("review round: reminders that come late or fail to set up", () => {
  it("a nudge Flock delivers 90 minutes late still sends, from the job's own time", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", dentist) as any).data.id;
    await storeChanged(k.ctx, k.saved(id), NOW);
    await nudge(k.ctx, { kind: "job", key: nudgeKey(id), dueAt: minutesOn(30).toISOString() }, minutesOn(120));
    expect(k.flock.wakes.filter((w) => w.routine === "due-reminders").map((w) => w.data.reminders)).toEqual([[{ who: "Aarav", text: "Dentist: today, 4 pm" }]]);
  });

  it("a daily arming the store did not answer goes again in 15 minutes, at most three times", async () => {
    const k = await start();
    k.store.as("email:mail", dentist);
    k.store.down(true);
    await initialize(k.kit, { enabledRoutines: ["due-reminders"], platform: k.platform }, NOW);
    expect(k.flock.scheduled.get("nudge-arm-retry")).toEqual({ handler: "nudgeArm", at: minutesOn(15).toISOString(), payload: { tries: 1 } });
    k.flock.scheduled.clear();
    await nudgeArm(k.ctx, { kind: "job", key: "nudge-arm-retry", payload: { tries: 3 } }, NOW);
    expect(k.flock.scheduled.size).toBe(0);
    k.store.down(false);
    await nudgeArm(k.ctx, { kind: "job", key: "nudge-arm-retry", payload: { tries: 1 } }, NOW);
    expect([...k.flock.scheduled.keys()]).toHaveLength(1);
  });
});
