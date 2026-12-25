// 4.5.0: Flock prepares the events, so the app has no routine and wakes nobody. What its jobs still do: tell open pages of
// events Flock saved, finish the move into Flock's event store, and clear the jobs an older version left with Flock.
import { describe, it, expect } from "bun:test";
import { boot, fakeStore } from "./testkit";
import { initialize, jobs, storeChanged, storeMove } from "./jobs";
import { moveDone } from "./store-migrate";

// Monday 23 Nov 2026, 3 pm.
const NOW = new Date(2026, 10, 23, 15, 0);
const ok = <T,>(data: T) => ({ ok: true as const, data });

/** Flock's side of platform.jobs, recording each call, with a wake that must never be used. */
function fakeFlock() {
  const scheduled = new Map<string, { handler: string; at?: string }>();
  const cancelled: string[] = [], subscribed: [string, string][] = [], wakes: unknown[] = [];
  return {
    scheduled, cancelled, subscribed, wakes,
    jobs: {
      schedule: async (key: string, job: { handler: string; at?: string }) => { scheduled.set(key, job); return ok({}); },
      cancel: async (key: string) => { cancelled.push(key); return ok({ cancelled: scheduled.delete(key) }); },
      on: async (event: string, handler: string) => { subscribed.push([event, handler]); return ok({}); },
      list: async () => ok({ jobs: [...scheduled.keys()].map((key) => ({ key })) }),
    },
    routines: { wake: async (...a: unknown[]) => { wakes.push(a); return ok({}); } },
  };
}

async function start(migrated = true) {
  const store = fakeStore();
  const k = await boot({ now: () => NOW, store, migrated });
  const flock = fakeFlock();
  const platform = Object.assign(Object.create(k.tasks.platform), { jobs: flock.jobs, routines: flock.routines });
  const told: { table: string; id: unknown }[] = [];
  k.kit.ctx.events.subscribe((e: any) => told.push({ table: e.table, id: e.id }));
  return { ...k, store, flock, platform, told, moving: { ...k.cal, platform: () => platform } };
}

describe("initialize", () => {
  it("cancels the jobs an older version's routines left with Flock, keeps the move's, and hears saved events", async () => {
    const k = await start();
    for (const key of ["nudge:evx_1", "nudge-arm-retry", "plan-prep-next", "trip-offers", "store-move"]) k.flock.scheduled.set(key, { handler: "old" });
    await initialize(k.platform);
    expect([...k.flock.scheduled.keys()]).toEqual(["store-move"]);
    expect(k.flock.subscribed).toEqual([["events.saved", "storeChanged"]]);
  });

  it("does nothing on a Flock without jobs", async () => {
    await initialize({});
    await initialize(null);
  });
});

describe("events.saved", () => {
  it("tells open pages and does nothing else: no job, no wake", async () => {
    const k = await start();
    const id = (k.store.as("email:mail", { ref: "PNR1", title: "Train to Chennai", date: "2026-11-24", startTime: "06:00", reminderMinutes: 30 }) as any).data.id;
    await jobs("t").storeChanged({ kit: k.kit, platform: k.platform }, { kind: "event", payloads: [{ ids: [id] }] });
    expect(k.told).toEqual([{ table: "fc_store_live", id }]);
    expect(k.flock.scheduled.size).toBe(0);
    expect(k.flock.wakes).toEqual([]);
  });

  it("an overflow (no ids) is told as all; an item that is not an event is not told", async () => {
    const k = await start();
    storeChanged(k.kit, { kind: "job", payloads: [{ ids: ["evx_1"] }] });
    storeChanged(k.kit, { kind: "event", payloads: [], overflow: true });
    expect(k.told).toEqual([{ table: "fc_store_live", id: "all" }]);
  });
});

describe("the move into Flock's event store", () => {
  it("not finished, it goes again in 6 hours; finished, no job is left to run", async () => {
    const k = await start(false);
    k.kit.sqlite.run("INSERT INTO events (id, title, date, created_at, updated_at) VALUES ('e1', 'Dentist', '2026-11-30', 1, 1)");
    k.store.down(true);
    await storeMove(k.moving);
    expect(moveDone(k.kit.sqlite)).toBe(false);
    expect(k.flock.scheduled.get("store-move")).toEqual({ handler: "storeMove", at: new Date(NOW.getTime() + 6 * 3600_000).toISOString() });
    k.flock.scheduled.clear();
    k.store.down(false);
    await storeMove(k.moving);
    expect(moveDone(k.kit.sqlite)).toBe(true);
    expect(k.store.live().map((e) => e.title)).toEqual(["Dentist"]);
    expect(k.flock.scheduled.size).toBe(0);
  });
});
