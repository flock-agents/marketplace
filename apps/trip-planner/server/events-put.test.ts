// 0.12.0: the trip writes Flock's central event store (platform.events.put / cancel) beside its Family Calendar push.
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { seed } from "./db/seed";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { mountRoutes } from "./routes";
import { routeRoutes } from "./route/routes";
import { daysRoutes } from "./days/routes";
import { agentOps } from "./agentOps";
import { activities } from "./search/schema";
import { event_puts } from "./db/schema";
import { activityRef, bookingRef, pushAfterChange, pushOnBoot, type FamilyPush, type PushDeps } from "./calendar-push";
import { putTripEvents, prepInCore, type TripEvents } from "./events-put";
import { watchRoutine } from "./watch";
import { SOON_JOB, soonWatch } from "./watch-soon";
import type { RouteRow } from "./route/types";

const APP = "trip1";
const AGENT = { "x-flock-agent": "trip-agent" };

/** Flock's event store behind the SDK: records each call; one id per ref, as the store keeps one event per source ref. */
const fakeStore = () => {
  const puts: any[] = [];
  const cancels: any[] = [];
  const ids = new Map<string, string>();
  const checks = new Map<string, unknown>();
  let fail: { code: string; message: string } | null = null;
  let inCore: boolean | "throw" = false;
  const events: TripEvents = {
    put: async (item) => {
      puts.push(JSON.parse(JSON.stringify(item)));
      if (fail) return { ok: false, ...fail } as any;
      const had = ids.get(item.ref);
      const id = had ?? `evx_${ids.size + 1}`;
      ids.set(item.ref, id);
      return { ok: true, data: { id, created: !had, merged: false } };
    },
    cancel: async (req) => {
      cancels.push(JSON.parse(JSON.stringify(req)));
      if (fail) return { ok: false, ...fail } as any;
      const id = ids.get(req.ref);
      return { ok: true, data: id ? { id, result: "cancelled" } : { id: null, result: "not_found" } } as any;
    },
    get: async (id) => {
      const ev = { id, title: "x", ...(checks.has(id) ? { checks: checks.get(id) } : {}) };
      return { ok: true, data: ev } as any;
    },
    prepInCore: async () => { if (inCore === "throw") throw new Error("socket closed"); return inCore; },
  };
  return { events, puts, cancels, ids, checks, failWith: (f: typeof fail) => { fail = f; }, setInCore: (v: boolean | "throw") => { inCore = v; } };
};

const fakeFamily = () => {
  const calls: any[] = [];
  const family: FamilyPush = {
    importEvents: async (p) => {
      calls.push(JSON.parse(JSON.stringify(p)));
      return { ok: true, data: { answer: { results: p.items.map((i) => ({ ref: i.ref, result: "added" })) }, marked: 0 } };
    },
  };
  return { calls, family };
};

// Delhi → Budapest (30 May – 2 Jun) → Prague (2 – 5 Jun) → Vienna (5 – 7 Jun) → Delhi.
const EUROPE = {
  start: { place: "Delhi", date: "2026-05-30" },
  stops: [{ place: "Budapest", nights: 3 }, { place: "Prague", nights: 3 }, { place: "Vienna", nights: 2 }],
  end: { place: "Delhi", date: "2026-06-07" },
};

const boot = async (opts: { events?: boolean } = {}) => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: APP, dataDir: mkdtempSync(join(tmpdir(), "trip-events-")), apiUrl: null, token: null, agent: null } },
    { schema, seed, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const fam = fakeFamily();
  const store = fakeStore();
  const push: PushDeps = { appId: APP, family: fam.family, ...(opts.events === false ? {} : { events: store.events }) };
  const intent = async () => ({ ok: true });
  mountRoutes(hono, kit, null, push);
  routeRoutes(hono, kit, { intent, push });
  daysRoutes(hono, kit, { intent, push });
  const ops = agentOps(() => hono);
  const ctx = { platform: {} as any, agentId: "trip-agent", pressToken: null, askerMessageAt: "2999-01-01T00:00:00.000Z" } as any;
  const send = (method: string, path: string, body?: unknown) =>
    hono.request(path, { method, headers: { "Content-Type": "application/json", ...AGENT }, body: body === undefined ? undefined : JSON.stringify(body) });
  await send("POST", "/api/_data/_samples/clear");
  expect(((await ops.set_route(EUROPE as any, ctx)) as any).ok).toBe(true);
  const rows = () => (kit.db.select().from(schema.route_rows).all() as RouteRow[]).sort((a, b) => a.seq - b.seq);
  const stop = (place: string) => rows().find((r) => r.type === "stop" && r.place === place)!;
  const share = async (b: Record<string, unknown>) => (await (await send("POST", "/api/bookings/import", { status: "booked", travellers: ["Asha"], source: "chat", ...b })).json()) as any;
  const outbox = () => kit.db.select().from(event_puts).all() as any[];
  return { kit, fam, store, push, rows, stop, share, send, outbox };
};

const lh763 = (status = "booked") => ({
  kind: "flight", provider: "Lufthansa", ref: "abc123", status, legs: [{ from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00", number: "LH 763" }],
});
const josef = { kind: "stay", provider: "Booking.com", ref: "BK-77 21", stay: { name: "Hotel Josef", address: "Rybná 20, 110 00 Praha 1, Prague", check_in: "2026-06-02", check_out: "2026-06-05", check_in_time: "14:00" } };
const keptPlace = (t: Awaited<ReturnType<typeof boot>>, name = "Castle walk") =>
  t.kit.db.insert(activities).values({ name, status: "kept", day: "2026-06-03", start: "10:00", end: "12:00", place: "Prague Castle", source: "agent",
    stop_id: t.stop("Prague").id, updated_by: "agent:a" } as any).returning().get() as any;

describe("the trip writes the event store", () => {
  it("a booking is put by its own id with its PNR in refs, its kind, travellers, places and times", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    expect(r.ok).toBe(true);
    expect(t.store.puts.length).toBe(1);
    const put = t.store.puts[0];
    expect(put).toMatchObject({ ref: bookingRef(APP, r.booking_id, 0), refs: ["ABC123"], kind: "flight", title: "Flight to Budapest, LH 763", date: "2026-05-30", startTime: "09:00", endTime: "15:00",
      location: "DEL", fromPlace: "DEL", toPlace: "BUD", people: ["Asha"], status: "booked", details: { carrier: "Lufthansa", number: "LH 763" } });
    expect(put.label).toBeString();
    expect(put.notes).toStartWith("Part of ");
    expect(put.sourceAt).toBeString();
    // No owner, no photo: the store sets the owner from the app's chat, and photos are dropped.
    expect(put.owner).toBeUndefined();
    expect(JSON.stringify(put)).not.toContain("photo");
    // Family Calendar reads it from the store: nothing new goes through its push (0.13.0).
    expect(t.fam.calls.length).toBe(0);
    expect(t.kit.db.select().from(schema.calendar_pushes).all()).toEqual([]);
    expect(t.outbox()[0]).toMatchObject({ key: bookingRef(APP, r.booking_id, 0), sent_ref: bookingRef(APP, r.booking_id, 0), event_id: "evx_1", last_error: null });
  });

  it("a stay is kind stay with its check-out as endDate", async () => {
    const t = await boot();
    const r = await t.share(josef);
    expect(t.store.puts[0]).toMatchObject({ ref: bookingRef(APP, r.booking_id, "stay"), refs: ["BK-7721"], kind: "stay", title: "Stay at Hotel Josef", date: "2026-06-02", endDate: "2026-06-05", startTime: "14:00" });
  });

  it("a kept place with a day is kind visit, by its own id, for the trip's travellers", async () => {
    const t = await boot();
    await t.share(lh763());
    const a = keptPlace(t);
    await pushAfterChange(t.kit, t.push);
    const put = t.store.puts.find((p) => p.title === "Castle walk");
    expect(put).toMatchObject({ ref: activityRef(APP, a.id), kind: "visit", date: "2026-06-03", startTime: "10:00", endTime: "12:00", location: "Prague Castle", people: ["Asha"], status: "planned" });
    expect(put.refs).toBeUndefined();
  });

  it("two legs on one PNR: each its own put by its own id, both carrying the PNR in refs", async () => {
    const t = await boot();
    const r = await t.share({ kind: "flight", provider: "Lufthansa", ref: "abc123", legs: [
      { from: "DEL", to: "BUD", depart_at: "2026-05-30T09:00", arrive_at: "2026-05-30T15:00", number: "LH 763" },
      { from: "VIE", to: "DEL", depart_at: "2026-06-07T12:00", arrive_at: "2026-06-07T23:30", number: "OS 17" },
    ] });
    expect(r.ok).toBe(true);
    const legs = t.store.puts.filter((p) => p.kind === "flight");
    expect(legs.map((p) => p.ref).sort()).toEqual([bookingRef(APP, r.booking_id, 0), bookingRef(APP, r.booking_id, 1)].sort());
    expect(legs.map((p) => p.date).sort()).toEqual(["2026-05-30", "2026-06-07"]);
    expect(legs.every((p) => JSON.stringify(p.refs) === JSON.stringify(["ABC123"]))).toBe(true);
  });

  it("two tickets on one booking: each by its own id, both carrying its reference", async () => {
    const t = await boot();
    const b = t.kit.db.insert(schema.bookings).values({ kind: "other", provider: "GYG", ref: "GYG1", key: "gyg:GYG1", updated_by: "app" } as any).returning().get() as { id: string };
    const one = t.kit.db.insert(activities).values({ name: "Tour A", status: "kept", day: "2026-06-03", source: "agent", booked: "1 ticket", booking_id: b.id, updated_by: "app" } as any).returning().get() as any;
    const two = t.kit.db.insert(activities).values({ name: "Tour B", status: "kept", day: "2026-06-04", source: "agent", booked: "1 ticket", booking_id: b.id, updated_by: "app" } as any).returning().get() as any;
    await pushAfterChange(t.kit, t.push);
    expect(t.store.puts.map((p) => p.ref).sort()).toEqual([activityRef(APP, one.id), activityRef(APP, two.id)].sort());
    expect(t.store.puts.every((p) => JSON.stringify(p.refs) === JSON.stringify(["GYG1"]))).toBe(true);
  });

  it("nothing changed → nothing put again", async () => {
    const t = await boot();
    await t.share(lh763());
    await pushAfterChange(t.kit, t.push);
    await t.share(lh763());
    expect(t.store.puts.length).toBe(1);
  });
});

describe("what the trip drops is cancelled in the store", () => {
  it("a cancelled booking → cancel(ref)", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    await t.share(lh763("cancelled"));
    expect(t.store.cancels).toEqual([expect.objectContaining({ ref: bookingRef(APP, r.booking_id, 0) })]);
    expect(t.store.cancels[0].sourceAt).toBeString();
    await pushAfterChange(t.kit, t.push);
    expect(t.store.cancels.length).toBe(1);
  });

  it("a removed booking → cancel(ref)", async () => {
    const t = await boot();
    const r = await t.share(lh763());
    await t.send("DELETE", `/api/bookings/${r.booking_id}`);
    expect(t.store.cancels).toEqual([expect.objectContaining({ ref: bookingRef(APP, r.booking_id, 0) })]);
  });

  it("a place no longer kept → cancel(its ref); kept again → put again", async () => {
    const t = await boot();
    const a = keptPlace(t);
    await pushAfterChange(t.kit, t.push);
    t.kit.db.update(activities).set({ status: "suggested" }).where(eq(activities.id, a.id)).run();
    await pushAfterChange(t.kit, t.push);
    expect(t.store.cancels).toEqual([expect.objectContaining({ ref: activityRef(APP, a.id) })]);
    t.kit.db.update(activities).set({ status: "kept" }).where(eq(activities.id, a.id)).run();
    await pushAfterChange(t.kit, t.push);
    expect(t.store.puts.filter((p) => p.ref === activityRef(APP, a.id)).length).toBe(2);
  });

  it("a place never written is just dropped", async () => {
    const t = await boot();
    t.store.failWith({ code: "unavailable", message: "no store" });
    const a = keptPlace(t);
    await pushAfterChange(t.kit, t.push);
    t.store.failWith(null);
    t.kit.db.update(activities).set({ status: "rejected" }).where(eq(activities.id, a.id)).run();
    await pushAfterChange(t.kit, t.push);
    expect(t.store.cancels).toEqual([]);
    expect(t.outbox()).toEqual([]);
  });
});

describe("an older Flock, or a store that refuses", () => {
  it("no platform.events → the Family Calendar push only, nothing kept for the store", async () => {
    const t = await boot({ events: false });
    await t.share(lh763());
    expect(t.fam.calls.length).toBe(1);
    expect(t.store.puts.length).toBe(0);
    expect(t.outbox()).toEqual([]);
    expect(await putTripEvents(t.kit, undefined, APP)).toEqual({ sent: 0, waiting: 0 });
  });

  it("a refused put waits with its reason, and goes with the next change (never through the Family Calendar instead)", async () => {
    const t = await boot();
    t.store.failWith({ code: "not_declared", message: "This app's package does not declare \"events\": true" });
    await t.share(lh763());
    expect(t.fam.calls.length).toBe(0);
    expect(t.outbox()[0]).toMatchObject({ sent_hash: null, last_error: expect.stringContaining("events") });
    t.store.failWith(null);
    await t.share(josef);
    expect(t.store.puts.filter((p) => p.title === "Flight to Budapest, LH 763").length).toBe(2);
    expect(t.outbox().every((o) => o.sent_hash && o.last_error === null)).toBe(true);
  });

  it("a throwing store never throws out of the push", async () => {
    const t = await boot();
    const boom: TripEvents = { put: async () => { throw new Error("socket closed"); }, cancel: async () => { throw new Error("socket closed"); } };
    await t.share(lh763());
    t.kit.db.update(event_puts).set({ sent_hash: null }).run();
    expect(await putTripEvents(t.kit, boom, APP)).toEqual({ sent: 0, waiting: 1 });
    expect(t.outbox()[0].last_error).toContain("socket closed");
  });
});

describe("prep in core: the watch routines stand down", () => {
  const due = async () => {
    const t = await boot();
    await t.share(lh763());
    const woke: unknown[] = [];
    const ctx = { wakeAgent: async (m: string, p: unknown) => { woke.push(p); return { ok: true } as any; } };
    return { t, woke, ctx, now: () => "2026-05-30T06:00" };
  };

  it("prepInCore is false with no method, on a throw or a refusal, and true only when the store says so", async () => {
    expect(await prepInCore(undefined)).toBe(false);
    expect(await prepInCore({} as any)).toBe(false);
    expect(await prepInCore({ prepInCore: async () => { throw new Error("x"); } } as any)).toBe(false);
    expect(await prepInCore({ prepInCore: async () => ({ ok: false, code: "unavailable", message: "x" }) } as any)).toBe(false);
    expect(await prepInCore({ prepInCore: async () => true } as any)).toBe(true);
    expect(await prepInCore({ prepInCore: async () => ({ ok: true, data: { core: true } }) } as any)).toBe(true);
  });

  it("trip-watch wakes the agent as today when core prep is off, and not at all when it is on", async () => {
    const { t, woke, ctx, now } = await due();
    await watchRoutine(t.kit, () => "/api", now, () => prepInCore(t.store.events))(ctx);
    expect(woke.length).toBe(1);
    t.store.setInCore(true);
    await watchRoutine(t.kit, () => "/api", now, () => prepInCore(t.store.events))(ctx);
    expect(woke.length).toBe(1);
    t.store.setInCore("throw");
    await watchRoutine(t.kit, () => "/api", now, () => prepInCore(t.store.events))(ctx);
    expect(woke.length).toBe(2);
  });

  it("the soon looks stand down when core prep is on: none armed, and an armed one does nothing", async () => {
    const { t, woke, now } = await due();
    const jobs = new Map<string, { at?: string }>();
    const fake = {
      schedule: async (key: string, j: { handler: string; at?: string }) => { jobs.set(key, j); return { ok: true as const, data: { nextAt: j.at! } }; },
      cancel: async (key: string) => ({ ok: true as const, data: { cancelled: jobs.delete(key) } }),
      list: async () => ({ ok: true as const, data: { jobs: [...jobs].map(([key, j]) => ({ key, handler: SOON_JOB, nextAt: j.at!, pending: false })), subscriptions: [] } }),
    };
    let v: unknown = null;
    const soon = soonWatch({ kit: t.kit, jobs: fake, store: { get: <T>() => v as T | null, set: (x) => { v = x; } }, api: () => "/api", now, inCore: () => prepInCore(t.store.events),
      clock: () => Date.parse("2026-05-30T00:29:00Z") });
    const ctx = { platform: { routines: { wake: async (_id: string, _m: string, p: unknown) => { woke.push(p); return { ok: true }; } } } } as any;
    await soon.watchRan();
    const [key] = [...jobs.keys()];
    expect(key).toBeDefined();
    const item = { kind: "job" as const, key, handler: SOON_JOB, dueAt: "", payload: { stop_id: key.slice("soon:".length) } };
    await soon.look(ctx, item);
    expect(woke.length).toBe(1);
    t.store.setInCore(true);
    await soon.look(ctx, item);
    expect(woke.length).toBe(1);
    await soon.rearm();
    expect(jobs.size).toBe(0);
  });
});

describe("the Bookings page reads the store's checks", () => {
  const stopsOf = async (t: Awaited<ReturnType<typeof boot>>) => ((await (await t.send("GET", "/api/bookings")).json()) as any).bookings.flatMap((b: any) => b.stops);

  it("a flight with a live-status check shows its state, gate and seat from the store", async () => {
    const t = await boot();
    await t.share(lh763());
    t.store.checks.set("evx_1", {
      "live-status": { outcome: "done", status: { state: "delayed", departs_at: "2026-05-30T09:40", gate: "B12" }, at: "2026-05-30T05:00:00Z" },
      "seat-status": { outcome: "done", status: { state: "CNF", coach: "B2", seat: "34" }, at: "2026-05-30T05:00:00Z" },
    });
    const [s] = await stopsOf(t);
    expect(s.live).toEqual({ state: "delayed", departs_at: "2026-05-30T09:40", gate: "B12", seat: "CNF B2 34", at: "2026-05-30T05:00:00Z" });
  });

  it("no checks from the store (or no store) → the stop as today, with no live", async () => {
    const t = await boot();
    await t.share(lh763());
    const [s] = await stopsOf(t);
    expect(s.live).toBeUndefined();
    const old = await boot({ events: false });
    await old.share(lh763());
    expect((await stopsOf(old))[0].live).toBeUndefined();
  });
});

// Live run 9 Dec: the boot push raced Flock registering the new version's token (503) and nothing tried again until the trip
// changed, so the trip was missing from the store.
// Owner, 14 Dec: the trip writes the store once; the Family Calendar copy it also pushed made a second row of a place with no
// booking ref. Copies the calendar already holds are kept in step until the trip lets go of them.
describe("with the store, the Family Calendar push only keeps what it sent before", () => {
  it("an item the calendar already holds is updated, and comes off when the trip drops it; a new one never goes", async () => {
    const t = await boot({ events: false });
    await t.share(lh763());
    const a = keptPlace(t);
    await pushAfterChange(t.kit, t.push);
    const sentBefore = t.fam.calls.flatMap((c) => c.items.map((i: any) => i.ref));
    expect(sentBefore).toContain(activityRef(APP, a.id));
    // Flock now has the store.
    const push: PushDeps = { ...t.push, events: t.store.events };
    t.fam.calls.length = 0;
    t.kit.db.update(activities).set({ start: "11:00" }).where(eq(activities.id, a.id)).run();
    await pushAfterChange(t.kit, push);
    const moved = t.fam.calls.flatMap((c) => c.items);
    expect(moved.map((i: any) => i.ref)).toEqual([activityRef(APP, a.id)]);
    expect(moved[0].start_time).toBe("11:00");
    // A new place goes to the store only.
    t.fam.calls.length = 0;
    const b = t.kit.db.insert(activities).values({ name: "River cruise", status: "kept", day: "2026-06-04", source: "agent", updated_by: "app" } as any).returning().get() as any;
    await pushAfterChange(t.kit, push);
    expect(t.fam.calls).toEqual([]);
    expect(t.store.puts.some((p) => p.ref === activityRef(APP, b.id))).toBe(true);
    // The old place dropped: its calendar copy comes off.
    t.kit.db.update(activities).set({ status: "rejected" }).where(eq(activities.id, a.id)).run();
    await pushAfterChange(t.kit, push);
    expect(t.fam.calls.flatMap((c) => c.items)).toEqual([expect.objectContaining({ ref: activityRef(APP, a.id), cancelled: true })]);
  });

  it("an item waiting to be sent when the store arrives is never sent to the calendar", async () => {
    const t = await boot({ events: false });
    const failing: FamilyPush = { importEvents: async () => ({ ok: false, reason: "no family yet" }) };
    keptPlace(t);
    await pushAfterChange(t.kit, { ...t.push, family: failing });
    expect(t.kit.db.select().from(schema.calendar_pushes).all().length).toBe(1);
    await pushAfterChange(t.kit, { ...t.push, events: t.store.events });
    expect(t.fam.calls).toEqual([]);
    expect(t.kit.db.select().from(schema.calendar_pushes).all()).toEqual([]);
  });
});

describe("the boot push tries again while anything waits", () => {
  it("a refused boot write is sent on a later try; nothing more once all is sent", async () => {
    const t = await boot();
    await t.share(lh763());
    t.kit.db.delete(event_puts).run();
    t.store.failWith({ code: "unavailable", message: "Flock is restarting the app" });
    const waits: number[] = [];
    let tries = 0;
    const wait = async (ms: number) => { waits.push(ms); tries++; if (tries === 2) t.store.failWith(null); };
    await pushOnBoot(t.kit, t.push, [10, 20, 30, 40], wait);
    expect(waits).toEqual([10, 20]);
    expect(t.outbox().every((o) => o.last_error === null && o.sent_hash)).toBe(true);
  });

  it("nothing waiting: no second try", async () => {
    const t = await boot();
    await t.share(lh763());
    const waits: number[] = [];
    await pushOnBoot(t.kit, t.push, [10, 20], async (ms) => { waits.push(ms); });
    expect(waits).toEqual([]);
  });
});
