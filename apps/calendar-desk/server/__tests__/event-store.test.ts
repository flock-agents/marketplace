// server/__tests__/event-store.test.ts — the Private Calendar (3.0) writes Google events into Flock's central event store.
import { describe, test, expect, beforeEach } from "bun:test";
import { mkdtempSync } from "fs"; import { tmpdir } from "os"; import { join } from "path";
import { ok, type PlatformContext } from "@flock/app-sdk";
process.env.APP_DATA_DIR = mkdtempSync(join(tmpdir(), "calendar-desk-event-store-"));
const S = await import("../store");
const P = await import("../planning-store");
const { syncAccount } = await import("../sync");
const C = await import("../central");

const NOW = new Date(2026, 9, 5, 9, 0);
const later = (h: number) => new Date(NOW.getTime() + h * 3600_000);

interface Fake { ctx: PlatformContext; puts: any[]; cancels: any[]; adopted: { eventId: string; steps: any[] }[]; exec: any[] }
function platform(opts: {
  answer?: (req: any) => any; events?: false; put?: (item: any) => any; prepInCore?: (() => Promise<unknown>) | false;
  adoptSteps?: ((id: string, steps: any[]) => Promise<unknown>) | false; tasks?: any[];
} = {}): Fake {
  const f: Fake = { ctx: null as any, puts: [], cancels: [], adopted: [], exec: [] };
  let n = 0;
  const ids = new Map<string, string>();
  const events: any = {
    put: async (item: any) => {
      f.puts.push(item);
      if (opts.put) { const r = opts.put(item); if (r) return r; }
      if (!ids.has(item.ref)) ids.set(item.ref, `evx_${++n}`);
      return ok({ id: ids.get(item.ref)!, created: true, merged: false });
    },
    cancel: async (req: any) => { f.cancels.push(req); return ok({ id: ids.get(req.ref) ?? null, result: ids.has(req.ref) ? "cancelled" : "not_found" }); },
    list: async () => ok([]), get: async () => ({ ok: false, code: "not_found", message: "" }),
  };
  if (opts.prepInCore) events.prepInCore = opts.prepInCore;
  if (opts.adoptSteps !== false) events.adoptSteps = opts.adoptSteps ?? (async (eventId: string, steps: any[]) => { f.adopted.push({ eventId, steps }); return ok({ adopted: steps.length }); });
  f.ctx = { appId: "calendar-desk", pairedAgent: { id: "pa", name: "PA" }, dataDir: ".", configured: true,
    progress: { report: async () => ok(undefined) },
    tasks: { publish: async () => ok(undefined), withdraw: async () => ok(undefined), list: async () => ok({ tasks: opts.tasks ?? [] }) },
    connectors: { exec: async (req: any) => { f.exec.push(req); return (opts.answer ?? (() => ok({ ok: true, events: [] })))(req); } },
    memory: { extract: async () => ok(undefined), factsSince: async () => ok({ facts: [], nextSince: "" }), search: async () => ok({ facts: [] }) },
    agent: { intent: async () => ok({ sessionId: "s", reused: false }) },
    ...(opts.events === false ? {} : { events }),
  } as unknown as PlatformContext;
  return f;
}
const scrape = (events: any[]) => (req: any) => req.functionName === "getEvent" ? ok({ ok: true, exists: false }) : ok({ ok: true, events });

beforeEach(() => {
  for (const t of ["events", "cursors", "planned", "plan_steps", "store_pushed"]) S._db.exec(`DELETE FROM ${t}`);
  C._resetForTesting();
});

describe("Google sync writes the event store", () => {
  test("each Google event is put: ref by account and Google key, timed = meeting, all day = event, no reminder", async () => {
    const f = platform({ answer: scrape([
      { eventId: "g1", title: "Design review", time: "9:30 – 10am", date: "Mon, 5 Oct", details: { guests: [{ email: "asha@example.com", name: "Asha Example" }], meetLink: "https://meet.example/abc", description: "Bring the deck" } },
      { eventId: "g2", title: "Offsite", date: "Tue, 6 Oct", allDay: true, attendees: "Ravi Example" },
    ]) });
    const r = await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled");
    expect(r.ok).toBe(true);
    expect(f.puts.length).toBe(2);
    const meet = f.puts.find((p) => p.title === "Design review");
    expect(meet).toMatchObject({ ref: "google:acct:g1", kind: "meeting", date: "2026-10-05", startTime: "09:30", endTime: "10:00", reminderMinutes: null,
      notes: "Bring the deck", details: { meetLink: "https://meet.example/abc", guests: ["Asha Example <asha@example.com>"] } });
    expect(meet).not.toHaveProperty("owner");
    const allDay = f.puts.find((p) => p.title === "Offsite");
    expect(allDay).toMatchObject({ ref: "google:acct:g2", kind: "event", date: "2026-10-06", startTime: null, endTime: null, reminderMinutes: null });
    expect(f.puts.every((p) => "reminderMinutes" in p && p.reminderMinutes === null)).toBe(true);
  });

  test("an unchanged event is not put again; a changed one is", async () => {
    const ev = { eventId: "g1", title: "Standup", time: "9:30 – 10am", date: "Mon, 5 Oct" };
    const f = platform({ answer: scrape([ev]) });
    await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled");
    await syncAccount("acct", { platform: f.ctx, now: () => later(3) }, "scheduled");
    expect(f.puts.length).toBe(1);
    const g = platform({ answer: scrape([{ ...ev, time: "11 – 11:30am" }]) });
    await syncAccount("acct", { platform: g.ctx, now: () => later(6) }, "scheduled");
    expect(g.puts.map((p) => p.startTime)).toEqual(["11:00"]);
  });

  test("an event Google deleted is cancelled in the store, once", async () => {
    const f = platform({ answer: scrape([{ eventId: "g1", title: "Standup", time: "9:30am", date: "Mon, 5 Oct" }]) });
    await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled");
    const g = platform({ answer: scrape([]) });
    await syncAccount("acct", { platform: g.ctx, now: () => later(3) }, "scheduled");
    expect(g.cancels.map((c) => c.ref)).toEqual(["google:acct:g1"]);
    await syncAccount("acct", { platform: g.ctx, now: () => later(6) }, "scheduled");
    expect(g.cancels.length).toBe(1);
  });

  test("an event Google might still have (unsure answer) is not cancelled", async () => {
    const f = platform({ answer: scrape([{ eventId: "g1", title: "Standup", time: "9:30am", date: "Mon, 5 Oct" }]) });
    await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled");
    const g = platform({ answer: (req: any) => req.functionName === "getEvent" ? ok({ ok: true, exists: true }) : ok({ ok: true, events: [] }) });
    await syncAccount("acct", { platform: g.ctx, now: () => later(3) }, "scheduled");
    expect(g.cancels).toEqual([]);
  });

  test("a refused put is tried again on the next read; a rate limit stops the pass", async () => {
    const ev = [{ eventId: "g1", title: "A", time: "9am", date: "Mon, 5 Oct" }, { eventId: "g2", title: "B", time: "10am", date: "Mon, 5 Oct" }];
    const f = platform({ answer: scrape(ev), put: () => ({ ok: false, code: "rate_limited", message: "limit" }) });
    const orig = console.warn; console.warn = () => {};
    try { await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled"); } finally { console.warn = orig; }
    expect(f.puts.length).toBe(1);
    const g = platform({ answer: scrape(ev) });
    await syncAccount("acct", { platform: g.ctx, now: () => later(3) }, "scheduled");
    expect(g.puts.map((p) => p.ref).sort()).toEqual(["google:acct:g1", "google:acct:g2"]);
  });

  test("a store failure never fails the read", async () => {
    const f = platform({ answer: scrape([{ eventId: "g1", title: "A", time: "9am", date: "Mon, 5 Oct" }]), put: () => { throw new Error("boom"); } });
    const orig = console.warn; console.warn = () => {};
    let r: any;
    try { r = await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled"); } finally { console.warn = orig; }
    expect(r.ok).toBe(true);
    expect(S.listEvents({ fromDate: "2026-10-05", toDate: "2026-10-05" }).length).toBe(1);
  });

  test("an older Flock with no platform.events: the read works as in 2.x and nothing is written", async () => {
    const f = platform({ events: false, answer: scrape([{ eventId: "g1", title: "A", time: "9am", date: "Mon, 5 Oct" }]) });
    const r = await syncAccount("acct", { platform: f.ctx, now: () => NOW }, "scheduled");
    expect(r).toMatchObject({ ok: true, events: 1 });
    expect(f.puts).toEqual([]);
    expect((S._db.query("SELECT COUNT(*) AS n FROM store_pushed").get() as { n: number }).n).toBe(0);
  });
});

describe("first start on 3.0 moves the app's own rows into the store", () => {
  function seed() {
    S.upsertEvents("acct", [{ eventKey: "g1", calendar: "primary", title: "Dentist", startAt: new Date(2026, 9, 6, 15, 0).getTime(), endAt: new Date(2026, 9, 6, 15, 30).getTime(), allDay: false, localDate: "2026-10-06", attendeesText: null, location: "Clinic", rawTimeText: "3 – 3:30pm", googleEventId: "g1" }], NOW.getTime());
    S.upsertEvents("acct", [{ eventKey: "g9", calendar: "primary", title: "Gone", startAt: null, endAt: null, allDay: true, localDate: "2026-10-06", attendeesText: null, location: null, rawTimeText: null, googleEventId: "g9" }], NOW.getTime());
    S.markEventsMissing("acct", ["g9"], NOW.getTime(), true);
    const own = S.upsertFlockEvent({ title: "Train to Example Town", localDate: "2026-10-20", startAt: new Date(2026, 9, 20, 6, 40).getTime(), refs: ["PNR4521"], people: ["Asha"] }, NOW.getTime());
    const off = S.upsertFlockEvent({ title: "Called off", localDate: "2026-10-21", refs: ["X1"] }, NOW.getTime());
    S.cancelOwnEvent(off.eventKey);
    const gone = S.upsertFlockEvent({ title: "Family trip", localDate: "2026-10-22", refs: ["X2"] }, NOW.getTime());
    S.cancelOwnEvent(gone.eventKey, "handed_over");
    S.upsertFactEvent({ accountId: "acct", factId: 7, title: "Old fact", localDate: "2026-10-07", startAt: null, sourceLink: null }, NOW.getTime());
    P.recordStep("acct", "g1", "questions", "prep");
    P.recordStep("acct", "g1", "leave", "travel");
    P.recordStep("", own.eventKey, "pack", "pack");
    P.markPlanned([{ accountId: "acct", eventKey: "g1", date: "2026-10-06", startAt: null }, { accountId: "", eventKey: own.eventKey, date: "2026-10-20", startAt: null }], NOW.getTime());
    return { own: own.eventKey, off: off.eventKey, gone: gone.eventKey };
  }
  const tasks = (own: string) => [
    { sourceRef: "step:g1:questions", status: "open", title: "Write down questions", due: new Date(2026, 9, 6, 9, 0).getTime(), dueTimed: true, showFrom: null, updatedAt: 1 },
    { sourceRef: "step:g1:leave", status: "done", title: "Leave for the clinic", due: new Date(2026, 9, 6, 0, 0).getTime(), dueTimed: false, showFrom: null, updatedAt: 1 },
    { sourceRef: `step:${own}:pack`, status: "dismissed", title: "Pack", due: null, dueTimed: false, showFrom: null, updatedAt: 1 },
  ];

  test("puts each own row (not missing, handed-over or fact rows) and adopts its steps, open re-pointed and closed closed", async () => {
    const k = seed();
    const f = platform({ tasks: tasks(k.own) });
    const r = await C.moveToStore(f.ctx, NOW);
    expect(r).toMatchObject({ moved: true, adopted: true });
    expect(f.puts.map((p) => p.ref).sort()).toEqual(["google:acct:g1", k.off, k.own].sort());
    const own = f.puts.find((p) => p.ref === k.own);
    expect(own).toMatchObject({ title: "Train to Example Town", date: "2026-10-20", startTime: "06:40", refs: ["PNR4521"], people: ["Asha"] });
    expect(own).not.toHaveProperty("reminderMinutes");             // a person's own event gets Flock's default
    expect(f.puts.find((p) => p.ref === k.off)).toMatchObject({ status: "cancelled" });
    const g1 = f.puts.find((p) => p.ref === "google:acct:g1");
    expect(g1).toMatchObject({ kind: "meeting", reminderMinutes: null, location: "Clinic" });

    const byEvent = new Map(f.adopted.map((a) => [a.eventId, a.steps]));
    expect(f.adopted.length).toBe(2);
    const gSteps = f.adopted.find((a) => a.steps.some((s: any) => s.key === "questions"))!.steps;
    expect(gSteps).toEqual([
      { key: "questions", kind: "prep", title: "Write down questions", due_date: "2026-10-06", due_time: "09:00", status: "open", todo: { source_ref: "step:g1:questions" } },
      { key: "leave", kind: "travel", title: "Leave for the clinic", due_date: "2026-10-06", status: "done", todo: { source_ref: "step:g1:leave" } },
    ]);
    expect([...byEvent.values()].flat().find((s: any) => s.key === "pack")).toMatchObject({ status: "dismissed" });
  });

  test("idempotent: a second start writes nothing and adopts nothing", async () => {
    const k = seed();
    const f = platform({ tasks: tasks(k.own) });
    await C.moveToStore(f.ctx, NOW);
    const g = platform({ tasks: tasks(k.own) });
    const r = await C.moveToStore(g.ctx, later(1));
    expect(r).toMatchObject({ moved: true, adopted: true });
    expect(g.puts).toEqual([]);
    expect(g.adopted).toEqual([]);
  });

  test("a later sync does not put a moved row again", async () => {
    const k = seed();
    const f = platform({ tasks: tasks(k.own), answer: scrape([{ eventId: "g1", title: "Dentist", time: "3 – 3:30pm", date: "Tue, 6 Oct", location: "Clinic" }]) });
    await C.moveToStore(f.ctx, NOW);
    const before = f.puts.length;
    await syncAccount("acct", { platform: f.ctx, now: () => later(1) }, "scheduled");
    expect(f.puts.length).toBe(before);
  });

  test("a failed put leaves the move unfinished; the next try finishes it", async () => {
    const k = seed();
    let fail = true;
    const f = platform({ tasks: tasks(k.own), put: () => (fail ? { ok: false, code: "unavailable", message: "down" } : null) });
    const orig = console.warn; console.warn = () => {};
    try { expect(await C.moveToStore(f.ctx, NOW)).toMatchObject({ moved: false }); } finally { console.warn = orig; }
    fail = false;
    expect(await C.moveToStore(f.ctx, later(1))).toMatchObject({ moved: true, adopted: true });
  });

  test("a Flock without adoptSteps yet: events move, steps wait", async () => {
    const k = seed();
    const f = platform({ tasks: tasks(k.own), adoptSteps: false });
    expect(await C.moveToStore(f.ctx, NOW)).toMatchObject({ moved: true, adopted: false });
  });

  test("steps are adopted again once, when prep moves into core", async () => {
    const k = seed();
    const f = platform({ tasks: tasks(k.own) });
    await C.moveToStore(f.ctx, NOW);
    expect(f.adopted.length).toBe(2);
    const g = platform({ tasks: tasks(k.own), prepInCore: async () => true });
    await C.moveToStore(g.ctx, later(1));
    expect(g.adopted.length).toBe(2);
    C._resetForTesting();
    await C.moveToStore(g.ctx, later(2));
    expect(g.adopted.length).toBe(2);
  });

  test("an older Flock with no platform.events: nothing happens", async () => {
    seed();
    const f = platform({ events: false });
    expect(await C.moveToStore(f.ctx, NOW)).toBeNull();
    expect(S.getCursor("store_moved")).toBeNull();
  });
});

describe("prepInCore", () => {
  test("true only when the platform says so; missing or failing is false", async () => {
    expect(await C.prepInCore(platform({ events: false }).ctx)).toBe(false);
    expect(await C.prepInCore(platform().ctx)).toBe(false);
    expect(await C.prepInCore(platform({ prepInCore: async () => { throw new Error("404"); } }).ctx)).toBe(false);
    expect(await C.prepInCore(platform({ prepInCore: async () => ({ ok: false, code: "unavailable" }) }).ctx)).toBe(false);
    expect(await C.prepInCore(platform({ prepInCore: async () => false }).ctx)).toBe(false);
    expect(await C.prepInCore(platform({ prepInCore: async () => true }).ctx)).toBe(true);
    expect(await C.prepInCore(platform({ prepInCore: async () => ok({ core: true }) }).ctx)).toBe(true);
  });
});

const { runPrepWindow } = await import("../scheduler");
const { runPlanning } = await import("../planner");
describe("the old prep routines stand down once prep runs in core", () => {
  const at = (h: number, m: number) => new Date(2026, 9, 5, h, m).getTime();
  function seedMeeting() {
    for (const t of ["preps", "plans", "skipped_series"]) S._db.exec(`DELETE FROM ${t}`);
    S.upsertEvents("acct", [{ eventKey: "g1", calendar: "primary", title: "Client call", startAt: at(9, 20), endAt: at(9, 50), allDay: false, localDate: "2026-10-05", attendeesText: null, location: null, rawTimeText: "9:20 – 9:50am", googleEventId: "g1" }], NOW.getTime());
    S.saveEventDetails("acct", "g1", { guests: [{ email: "client@example.com" }] }, NOW.getTime());
    S.setCursor("last_sync:acct", String(NOW.getTime()));   // fresh: no pre-prep read
  }
  function withIntents(f: Fake) { const intents: string[] = []; (f.ctx as any).agent.intent = async (name: string) => { intents.push(name); return ok({ sessionId: "s", reused: false }); }; return intents; }

  test("prepInCore true: meeting-prep and event-planning both skip", async () => {
    seedMeeting();
    const f = platform({ prepInCore: async () => true });
    const intents = withIntents(f);
    expect(await runPrepWindow(f.ctx, { windowMinutes: 30, skipAllDay: true }, NOW)).toMatchObject({ prepped: 0 });
    expect(await runPlanning(f.ctx, NOW)).toEqual({ woke: false, skipped: "core" });
    expect(intents).toEqual([]);
  });

  test("prepInCore false, failing, or no platform.events: both run as before", async () => {
    for (const opts of [{ prepInCore: async () => false }, { prepInCore: async () => { throw new Error("404"); } }, { events: false as const }]) {
      seedMeeting();
      C._resetForTesting();
      const f = platform(opts);
      const intents = withIntents(f);
      expect(await runPrepWindow(f.ctx, { windowMinutes: 30, skipAllDay: true }, NOW)).toMatchObject({ prepped: 1 });
      expect(await runPlanning(f.ctx, NOW)).toMatchObject({ woke: true });
      expect(intents).toEqual(["meeting_prep", "plan_events"]);
    }
  });
});
