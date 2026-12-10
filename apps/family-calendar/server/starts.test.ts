// The calendar's three routines start at its first real event: one saved, not a sample, not cancelled, in the app's own table
// or (4.0) in Flock's event store.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { Database } from "bun:sqlite";
import { boot, fakeStore } from "./testkit";
import { wantedStarts, starts, watchFirstStoreEvent } from "./starts";
import { hasLiveStoreEvent, keepRef, listRows, onFirstLiveStoreEvent } from "./store";
import { addDays } from "../src/pages/dates";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const ALL = ["due-reminders", "plan-prep", "trip-offer"] as const;
const rules = (k: Awaited<ReturnType<typeof boot>>) => wantedStarts({ sqlite: k.cal.kit.sqlite });

describe("wantedStarts", () => {
  it("is false for all three while the calendar holds only its samples", async () => {
    const k = await boot({ seed: true });
    expect(rules(k)).toEqual({ "due-reminders": false, "plan-prep": false, "trip-offer": false });
  });

  it("is true for all three once one real event is saved", async () => {
    const k = await boot({ seed: true });
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    expect(rules(k)).toEqual({ "due-reminders": true, "plan-prep": true, "trip-offer": true });
  });

  it("is false when the only event is cancelled", async () => {
    const k = await boot();
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    k.cal.kit.sqlite.query("UPDATE events SET status = 'cancelled'").run();
    expect(rules(k)).toEqual({ "due-reminders": false, "plan-prep": false, "trip-offer": false });
  });
});

describe("the starts map mountKit receives", () => {
  const sqliteOf = (k: Awaited<ReturnType<typeof boot>>) => k.cal.kit.sqlite;
  it("has one rule per routine id: false on samples only, true with one real event", async () => {
    const k = await boot({ seed: true });
    expect(Object.keys(starts).sort()).toEqual([...ALL].sort());
    for (const id of ALL) expect(starts[id]({ sqlite: sqliteOf(k) }), id).toBe(false);
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    for (const id of ALL) expect(starts[id]({ sqlite: sqliteOf(k) }), id).toBe(true);
  });

  it("one cancelled event and one real event is true", async () => {
    const k = await boot();
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }, { title: "Piano", who: "Mira", weekdays: ["Wed"], start_time: "16:00" }] });
    sqliteOf(k).query("UPDATE events SET status = 'cancelled' WHERE title = 'Piano'").run();
    for (const id of ALL) expect(starts[id]({ sqlite: sqliteOf(k) }), id).toBe(true);
  });
});

describe("startsWhen in the manifest", () => {
  it("is declared on all three routines, in the same words", () => {
    for (const id of ALL) {
      const r = manifest.routines.find((x: { id: string }) => x.id === id);
      expect(r.startsWhen, id).toBe("Starts once your first event is on the calendar");
    }
    expect(manifest.minFlockVersion).toBe("0.29.0-beta.8");
  });
});

// 4.0: the events live in Flock's event store, where the Butler (event_put), mail and trips write them too. The rule counts the
// store events the app has seen live (fc_store_live), noted at each read of the store and at a person's own add.
describe("with Flock's event store", () => {
  const NOW = () => new Date(2026, 11, 9, 9, 0);
  const swim = { ref: "butler-1", title: "Swimming", date: "2026-12-15", startTime: "17:00" };
  const all = (v: boolean) => ({ "due-reminders": v, "plan-prep": v, "trip-offer": v });

  it("a live event another source put in the store counts once the app reads the store", async () => {
    const store = fakeStore();
    const k = await boot({ seed: true, now: NOW, store });
    store.as("agent:butler", swim);
    // Not seen yet: app-kit's rule is synchronous and the app has not read the store since.
    expect(rules(k)).toEqual(all(false));
    await k.op("get_events", { from: "2026-12-09", to: "2026-12-31" });
    expect(rules(k)).toEqual(all(true));
  });

  it("a cancelled store event does not count, and one cancelled after it was seen stops counting", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    store.as("email:mail", { ...swim, ref: "m1", status: "cancelled" });
    await listRows(store.events, k.cal.kit.sqlite, "2026-12-01", "2026-12-31", addDays, { includeCancelled: true });
    expect(rules(k)).toEqual(all(false));
    store.as("agent:butler", swim);
    await listRows(store.events, k.cal.kit.sqlite, "2026-12-01", "2026-12-31", addDays, { includeCancelled: true });
    expect(rules(k)).toEqual(all(true));
    store.as("agent:butler", { ...swim, status: "cancelled" });
    await listRows(store.events, k.cal.kit.sqlite, "2026-12-01", "2026-12-31", addDays, { includeCancelled: true });
    expect(rules(k)).toEqual(all(false));
  });

  it("the samples do not count: they stay in the app's own table, never in the store", async () => {
    const store = fakeStore();
    const k = await boot({ seed: true, now: NOW, store });
    await k.op("get_events", { from: "2026-12-09", to: "2026-12-31" });
    expect(store.live()).toEqual([]);
    expect(rules(k)).toEqual(all(false));
  });

  it("a person's own add counts at once", async () => {
    const store = fakeStore();
    const k = await boot({ seed: true, now: NOW, store });
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    expect(store.live().length).toBe(1);
    expect(rules(k)).toEqual(all(true));
  });

  it("a form or add ref is noted live as written; an import's waits for a read of the store", async () => {
    const k = await boot({ now: NOW, store: fakeStore() });
    keepRef(k.cal.kit.sqlite, "imp-1", "evx_9", "import");
    expect(rules(k)).toEqual(all(false));
    keepRef(k.cal.kit.sqlite, "form-1", "evx_10", "form");
    expect(rules(k)).toEqual(all(true));
  });

  it("the first live event tells the listener once (index.ts makes app-kit check starts then)", async () => {
    const store = fakeStore();
    const k = await boot({ now: NOW, store });
    let told = 0;
    onFirstLiveStoreEvent(() => { told++; });
    try {
      store.as("agent:butler", swim);
      store.as("agent:butler", { ...swim, ref: "butler-2", date: "2026-12-16" });
      await k.op("get_events", { from: "2026-12-09", to: "2026-12-31" });
      await k.op("get_events", { from: "2026-12-09", to: "2026-12-31" });
      expect(told).toBe(1);
    } finally {
      onFirstLiveStoreEvent(null);
    }
  });

  it("the watch reads the store until the first live event, then stops reading", async () => {
    const store = fakeStore();
    const k = await boot({ seed: true, now: NOW, store });
    const w = watchFirstStoreEvent(k.cal, () => store.events, { everyMs: 3_600_000 });
    try {
      expect(await w.check()).toBe(false);
      // A year back, two ahead, in the store's 366-day windows.
      const read = store.lists.slice(-3);
      expect(read[0].from).toBe("2025-12-09");
      expect(read.at(-1)!.to).toBe("2028-12-08");
      // An event the Butler put three months out.
      store.as("agent:butler", { ...swim, date: "2027-03-01" });
      expect(await w.check()).toBe(true);
      expect(rules(k)).toEqual(all(true));
      const n = store.lists.length;
      expect(await w.check()).toBe(true);
      expect(store.lists.length).toBe(n);
    } finally {
      w.stop();
    }
  });

  it("no store (an older Flock): the watch reads nothing and the rule is the local table's", async () => {
    const k = await boot({ seed: true, now: NOW });
    const w = watchFirstStoreEvent(k.cal, () => null, { everyMs: 3_600_000 });
    try {
      expect(await w.check()).toBe(false);
    } finally {
      w.stop();
    }
  });

  it("the rule is false, not an error, before the app's tables exist (app-kit checks before the app's boot finishes)", () => {
    const db = new Database(":memory:");
    expect(hasLiveStoreEvent(db)).toBe(false);
  });
});
