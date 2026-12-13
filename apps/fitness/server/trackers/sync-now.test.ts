import { describe, it, expect } from "bun:test";
import { syncNow } from "./sync-now";
import type { RunReport as SyncReport, TrackerResult } from "./run";

const report = (ok = true): SyncReport => ({ ok, trackers: [], message: ok ? "Synced with Zepp: 1 new, 0 updated" : "Zepp sync failed: x", newest: "2026-10-21T07:40:00.000Z", todayAsOf: "2026-10-21T07:30:00.000Z" });
const zepp: TrackerResult = { id: "zepp", name: "Zepp", skillId: "zepp", ok: true, message: "Synced" };

/** A pass the test finishes by hand, so it can look at the button while one is under way. Records every change told to
 *  live pages (with the status at that moment) and the busy holds. */
function setup() {
  let passes = 0;
  let finish: (r: SyncReport) => void = () => {};
  let fail: (e: Error) => void = () => {};
  let step: (r: TrackerResult) => void = () => {};
  const changes: unknown[] = [];
  const busy = { held: 0, released: 0 };
  const sync = syncNow((s) => { passes++; step = s; return new Promise<SyncReport>((res, rej) => { finish = res; fail = rej; }); }, {
    changed: () => changes.push(sync.status()),
    holdBusy: () => { busy.held++; return () => { busy.released++; }; },
    clock: () => new Date("2026-10-21T08:00:00.000Z"),
  });
  return { sync, changes, busy, passes: () => passes, step: (r: TrackerResult) => step(r), finish: (r: SyncReport) => finish(r), fail: (e: Error) => fail(e) };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("syncNow", () => {
  it("starts a pass at a tap and shows it as running", () => {
    const { sync, passes } = setup();
    expect(sync.request()).toEqual({ running: true, progress: [], last: null });
    expect(passes()).toBe(1);
  });
  it("joins the pass under way instead of starting a second one", () => {
    const { sync, passes } = setup();
    sync.request();
    sync.request();
    void sync.run();
    expect(passes()).toBe(1);
  });
  it("is done when the pass finishes, with what it said", async () => {
    const { sync, finish } = setup();
    const scheduled = sync.run();
    finish(report());
    expect(await scheduled).toMatchObject({ ok: true });
    expect(sync.status()).toEqual({ running: false, progress: [], last: { at: "2026-10-21T08:00:00.000Z", ok: true, message: "Synced with Zepp: 1 new, 0 updated", newest: "2026-10-21T07:40:00.000Z", todayAsOf: "2026-10-21T07:30:00.000Z", trackers: [] } });
  });
  it("starts a new pass after one finished", async () => {
    const { sync, passes, finish } = setup();
    sync.request();
    finish(report());
    await settle();
    expect(sync.request().running).toBe(true);
    expect(passes()).toBe(2);
  });
  it("turns a pass that throws into a failed one, and stays free", async () => {
    const { sync, fail } = setup();
    const run = sync.run();
    fail(new Error("connector down"));
    expect(await run).toMatchObject({ ok: false, message: "Sync failed: connector down" });
    expect(sync.status()).toMatchObject({ running: false, last: { ok: false } });
  });
});

describe("syncNow tells live pages each step", () => {
  it("announces the start, each tracker done and the finish, with the status at each", async () => {
    const { sync, changes, step, finish } = setup();
    const run = sync.run();
    expect(changes).toEqual([{ running: true, progress: [], last: null }]);
    step(zepp);
    expect(changes[1]).toEqual({ running: true, progress: [zepp], last: null });
    finish(report());
    await run;
    expect(changes).toHaveLength(3);
    expect(changes[2]).toMatchObject({ running: false, progress: [], last: { ok: true } });
  });
  it("announces a failed pass too", async () => {
    const { sync, changes, fail } = setup();
    const run = sync.run();
    fail(new Error("connector down"));
    await run;
    expect(changes.at(-1)).toMatchObject({ running: false, last: { ok: false, message: "Sync failed: connector down" } });
  });
  it("joining a pass under way announces nothing new", () => {
    const { sync, changes } = setup();
    void sync.run();
    void sync.run();
    expect(changes).toHaveLength(1);
  });
});

describe("syncNow holds the app busy for a pass the button started", () => {
  it("holds until the pass ends, then releases", async () => {
    const { sync, busy, finish } = setup();
    sync.request();
    expect(busy).toEqual({ held: 1, released: 0 });
    finish(report());
    await settle();
    expect(busy).toEqual({ held: 1, released: 1 });
  });
  it("releases when the pass fails", async () => {
    const { sync, busy, fail } = setup();
    sync.request();
    fail(new Error("x"));
    await settle();
    expect(busy.released).toBe(1);
  });
});
