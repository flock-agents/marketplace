import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import { eq } from "drizzle-orm";
import * as schema from "../db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "../db/constants";
import varkala from "./fixtures/varkala-old-stops.json";
import { migrateOldCopy } from "./migrate";
import { routeView } from "./ops";
import { currentDates } from "./nights";
import { changeRoute } from "./ops";

// An installed 0.2.0 copy: no route yet, the old timeline stops, a brief, and options found by a run.
const oldCopy = async () => {
  const hono = new Hono();
  const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-migrate-")), apiUrl: null, token: null, agent: null } },
    { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
  const db = kit.db as any;
  const booking = (ref: string, kind: string) => db.insert(schema.bookings).values({ provider: "P", ref, key: `p:${ref}`, kind }).returning().get().id as string;
  const [bStay, bOut, bBack] = [booking("S1", "stay"), booking("F1", "flight"), booking("F2", "flight")];
  db.insert(schema.brief).values({ place: "Varkala", start_date: "2026-12-10", end_date: "2026-12-16", adults: 2, from_place: "Bengaluru" }).run();
  db.insert(schema.stops).values([
    { day: "2026-12-10", time: "06:00", end_day: "2026-12-10", end_time: "07:30", kind: "flight", title: "BLR to TRV", place: "Bengaluru Airport", booking_id: bOut },
    { day: "2026-12-10", time: "14:00", end_day: "2026-12-16", kind: "stay", title: "Cliff villa", place: "Varkala Beach", booking_id: bStay },
    { day: "2026-12-16", time: "20:00", end_day: "2026-12-16", end_time: "21:30", kind: "flight", title: "TRV to BLR", place: "Trivandrum Airport", booking_id: bBack },
  ]).run();
  db.insert(schema.candidates).values([{ kind: "stay", name: "Cliff villa", run_id: "r1" }, { kind: "stay", name: "Sea house", run_id: "r1" }]).run();
  return { kit, db, ids: { bStay, bOut, bBack } };
};

describe("migrating an installed copy to the route", () => {
  it("a copy with stops and a brief for Varkala becomes start, leg, one stop, leg, end, with its bookings kept on the rows", async () => {
    const { kit, db, ids } = await oldCopy();
    const r = migrateOldCopy(kit as any);
    expect(r).toEqual({ migrated: true, stops: ["Varkala"], booked: 3 });
    const rows = routeView(kit as any);
    expect(rows.map((x) => x.type === "leg" ? "leg" : `${x.type}:${x.place}`)).toEqual(["start:Bengaluru Airport", "leg", "stop:Varkala", "leg", "end:Bengaluru Airport"]);
    expect(rows[0].depart_at).toBe("2026-12-10");
    expect(rows[4].arrive_at).toBe("2026-12-16");
    expect(rows[2].nights).toBe(6);
    // Every booking sits on a row as done, and the old timeline still holds each link.
    expect(rows.slice(1, 4).map((x) => [x.status, x.booking_id])).toEqual([["done", ids.bOut], ["done", ids.bStay], ["done", ids.bBack]]);
    expect(rows[1]).toMatchObject({ mode: "fly", depart_at: "2026-12-10T06:00", arrive_at: "2026-12-10T07:30" });
    expect((db.select().from(schema.stops).all() as any[]).map((s) => s.booking_id).sort()).toEqual([ids.bBack, ids.bOut, ids.bStay].sort());
    // The old stay options attach to the stop.
    const opts = db.select().from(schema.candidates).all() as any[];
    expect(opts.every((c) => c.row_id === rows[2].id && c.for_dates === "2026-12-10|6")).toBe(true);
    // The route is a normal route: a person's change goes through the usual code.
    // Both its flights are booked, so Varkala's nights are theirs.
    expect(changeRoute(kit as any, { op: "set_nights", stop: "Varkala", nights: 5 }, "agent", "t")).toEqual({ ok: false, say: "Varkala's nights come from its chosen legs; change a leg to change them." });
  });
  it("running the migration twice changes nothing the second time", async () => {
    const { kit, db } = await oldCopy();
    migrateOldCopy(kit as any);
    const snap = () => JSON.stringify([routeView(kit as any), db.select().from(schema.candidates).all(), db.select().from(schema.change_log).all().length]);
    const before = snap();
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: false });
    expect(snap()).toBe(before);
  });
  it("a route the agent has set is never replaced, and an empty new copy has nothing to migrate", async () => {
    const { kit } = await oldCopy();
    (kit.sqlite as any).prepare("INSERT INTO route_rows (id, seq, type, status, created_at, updated_at, updated_by) VALUES ('x', 1, 'start', 'todo', 'n', 'n', 'u')").run();
    expect(migrateOldCopy(kit as any)).toEqual({ migrated: false, why: "has a route" });
    const hono = new Hono();
    const fresh = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-migrate-")), apiUrl: null, token: null, agent: null } },
      { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    expect(migrateOldCopy(fresh as any)).toEqual({ migrated: false, why: "nothing old to migrate" });
  });
  it("a migration that throws does not propagate, and the next start retries", async () => {
    const { kit } = await oldCopy();
    const spy = console.warn; const warned: string[] = []; console.warn = (m: string) => { warned.push(m); };
    try {
      const broken = new Proxy(kit as any, { get: (t, k) => (k === "db" ? { select: () => { throw new Error("db locked"); } } : t[k]) });
      expect(migrateOldCopy(broken)).toMatchObject({ migrated: false });
    } finally { console.warn = spy; }
    expect(warned.join()).toContain("db locked");
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: true });
  });
  it("is all or nothing: a failure after the route is written leaves no route rows, and the next start migrates", async () => {
    const { kit, db } = await oldCopy();
    const warn = console.warn; console.warn = () => {};
    try {
      const failing = new Proxy(kit as any, { get: (t, k) => (k === "emitChange" ? (table: string, ...a: unknown[]) => { if (table === "candidates") throw new Error("boom"); return t.emitChange(table, ...a); } : t[k]) });
      expect(migrateOldCopy(failing)).toMatchObject({ migrated: false });
    } finally { console.warn = warn; }
    expect(routeView(kit as any)).toEqual([]);
    expect((db.select().from(schema.change_log).all() as any[]).length).toBe(0);
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: true, booked: 3 });
    expect(routeView(kit as any)).toHaveLength(5);
  });
});

describe("finding 10: migrated stay options can be seen", () => {
  it("a stop given the old options and no booked stay is in options, and its options are current", async () => {
    const { kit, db } = await oldCopy();
    // No booked stay: only the flights are booked.
    db.update(schema.stops).set({ booking_id: null }).where(eq(schema.stops.kind, "stay")).run();
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: true, booked: 2 });
    const stop = routeView(kit as any).find((r) => r.type === "stop")!;
    expect(stop.status).toBe("options");
  });
  it("a booked stay keeps done when the old options attach to it", async () => {
    const { kit } = await oldCopy();
    migrateOldCopy(kit as any);
    expect(routeView(kit as any).find((r) => r.type === "stop")!.status).toBe("done");
  });
  it("the real old Varkala copy (no brief, three timeline entries) becomes SBC to SBC with the train chosen, 4 nights, and a return to choose", async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-migrate-")), apiUrl: null, token: null, agent: null } },
      { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    const db = kit.db as any;
    db.insert(schema.stops).values(varkala as any[]).run();
    expect(migrateOldCopy(kit as any)).toEqual({ migrated: true, stops: ["Varkala"], booked: 0 });
    const rows = routeView(kit as any);
    const pick = (r: any) => [r.type, r.place, r.nights, r.mode, r.depart_at, r.arrive_at, r.status];
    expect(rows.map(pick)).toEqual([
      ["start", "KSR Bengaluru (SBC)", null, null, "2026-12-25", null, "todo"],
      ["leg", null, null, "train", "2026-12-25T20:10", "2026-12-26T10:37", "book"],
      ["stop", "Varkala", 4, null, null, null, "todo"],
      ["leg", null, null, "train", "2026-12-30", null, "todo"],
      ["end", "KSR Bengaluru (SBC)", null, null, null, "2026-12-30", "todo"],
    ]);
    // The outbound train is the leg's chosen option (no price or link invented); the return has none, so it reads "to choose".
    const opts = db.select().from(schema.candidates).all() as any[];
    expect(opts).toHaveLength(1);
    expect(rows[1].chosen_id).toBe(opts[0].id);
    expect(opts[0]).toMatchObject({ row_id: rows[1].id, kind: "train", name: "Kanyakumari Express 16526 SBC → VAK", offers: "[]", for_dates: "2026-12-25", stale: false });
    expect(JSON.parse(opts[0].trip)).toMatchObject({ number: "16526", from: "KSR Bengaluru (SBC)", to: "Varkala Sivagiri (VAK)", depart_at: "2026-12-25T20:10", arrive_at: "2026-12-26T10:37" });
    expect(rows[3].chosen_id).toBeNull();
    // Filed for the dates the leg has now, so it is not stale on the route.
    expect(opts[0].for_dates).toBe(currentDates(rows, rows[1]));
  });
  const bare = async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-migrate-")), apiUrl: null, token: null, agent: null } },
      { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    return { kit, db: kit.db as any };
  };
  it("two stays after an overnight train keep their nights: 26-28 and 28-30 are 2 and 2", async () => {
    const { kit, db } = await bare();
    const [out, ...rest] = (varkala as any[]);
    db.insert(schema.stops).values([
      out, { ...rest[0], title: "Varkala stay", place: "Varkala", day: "2026-12-26", end_day: "2026-12-28" },
      { ...rest[0], title: "Kovalam stay", place: "Kovalam", day: "2026-12-28", end_day: "2026-12-30" }, rest[1],
    ]).run();
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: true, stops: ["Varkala", "Kovalam"] });
    const rows = routeView(kit as any);
    expect(rows.filter((r) => r.type === "stop").map((r) => r.nights)).toEqual([2, 2]);
    expect(rows[3]).toMatchObject({ type: "leg", depart_at: "2026-12-28", arrive_at: "2026-12-28" });
    const { stopDates } = await import("./nights");
    expect(Object.values(stopDates(rows, "2026-12-25", "2026-12-30")).map((d) => [d.from, d.to, d.nights])).toEqual([["2026-12-26", "2026-12-28", 2], ["2026-12-28", "2026-12-30", 2]]);
  });
  it("a cab before a flight on one leg: the flight wins, the cab is listed in the marker, and start and end follow the flights", async () => {
    const { kit, db } = await bare();
    db.insert(schema.stops).values([
      { day: "2026-12-10", time: "04:00", end_day: "2026-12-10", end_time: "05:00", kind: "transit", title: "Cab to the airport", place: "Home", to_place: "BLR airport" },
      { day: "2026-12-10", time: "06:00", end_day: "2026-12-10", end_time: "09:30", kind: "flight", title: "BLR to TRV", place: "BLR airport", to_place: "TRV airport", number: "6E 1" },
      { day: "2026-12-10", time: "14:00", end_day: "2026-12-14", kind: "stay", title: "Villa", place: "Varkala" },
      { day: "2026-12-14", time: "10:00", end_day: "2026-12-14", end_time: "12:30", kind: "flight", title: "TRV to BLR", place: "TRV airport", to_place: "BLR airport", number: "6E 2" },
    ]).run();
    expect(migrateOldCopy(kit as any)).toMatchObject({ migrated: true });
    const rows = routeView(kit as any);
    expect(rows.map((r) => [r.type, r.place, r.mode, r.status])).toEqual([["start", "BLR airport", null, "todo"], ["leg", null, "fly", "book"], ["stop", "Varkala", null, "todo"], ["leg", null, "fly", "book"], ["end", "BLR airport", null, "todo"]]);
    expect(rows[1].depart_at).toBe("2026-12-10T06:00");
    const marker = (db.select().from(schema.change_log).all() as any[]).map((l) => JSON.parse(l.what)).find((w) => w.op === "migrated");
    expect(marker.dropped).toEqual(["Cab to the airport"]);
  });
});
