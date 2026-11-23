import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { Hono } from "hono";
import { mountKit } from "@flock/app-kit";
import * as schema from "./db/schema";
import { SETTINGS, PRIVATE_TABLES, SERVER_COLUMNS } from "./db/constants";
import { sampleStops } from "./db/seed";
import { mountRoutes } from "./routes";
import { findGaps, type StopRow } from "./gaps";

let n = 0;
const row = (o: Partial<StopRow>): StopRow => ({ id: `s${++n}`, day: "2026-12-12", time: null, end_day: null, end_time: null, kind: "activity", title: "x", place: null, to_place: null, status: "planned", ...o } as StopRow);
const flight = (o: Partial<StopRow> = {}) => row({ kind: "flight", day: "2026-12-12", time: "07:05", end_day: "2026-12-12", end_time: "08:30", title: "6E 461 BLR → COK", place: "BLR", to_place: "COK", ...o });
const stay = (o: Partial<StopRow> = {}) => row({ kind: "stay", day: "2026-12-12", time: "14:00", end_day: "2026-12-15", title: "Tea Valley Resort", place: "Munnar", ...o });
const transit = (o: Partial<StopRow> = {}) => row({ kind: "transit", day: "2026-12-12", time: "09:00", title: "Cab", ...o });
const back = (o: Partial<StopRow> = {}) => flight({ day: "2026-12-15", time: "20:00", end_day: "2026-12-15", end_time: "21:30", place: "COK", to_place: "BLR", ...o });

describe("findGaps", () => {
  it("a complete trip has no gaps", () => {
    const rows = sampleStops().map((s, i) => ({ id: `seed${i}`, status: "planned", ...s })) as unknown as StopRow[];
    expect(findGaps(rows)).toEqual([]);
  });
  it("flags a night with no stay", () => {
    const g = findGaps([flight(), transit(), stay({ end_day: "2026-12-14" }), back()]);
    expect(g.filter((x) => x.kind === "no_stay")).toEqual([{ kind: "no_stay", day: "2026-12-14", say: "No stay booked for the night of 14 Dec." }]);
  });
  it("flags no way from the arrival to the stay", () => {
    const f = flight();
    const g = findGaps([f, stay(), back()]);
    expect(g).toEqual([{ kind: "no_transfer_from_arrival", day: "2026-12-12", after_stop_id: f.id, say: "No way from COK to Tea Valley Resort yet." }]);
  });
  it("an arrival with no to_place is named by its title", () => {
    const f = flight({ to_place: null, title: "Flight to Kochi" });
    const g = findGaps([f, stay(), back()]);
    expect(g).toEqual([{ kind: "no_transfer_from_arrival", day: "2026-12-12", after_stop_id: f.id, say: "No way from Flight to Kochi to Tea Valley Resort yet." }]);
  });
  it("a transit before the arrival time does not count", () => {
    const g = findGaps([flight(), transit({ time: "06:00" }), stay(), back()]);
    expect(g.map((x) => x.kind)).toEqual(["no_transfer_from_arrival"]);
  });
  it("flags no way between two stays in different places", () => {
    const a = stay({ title: "Resort", place: "Munnar", end_day: "2026-12-13" });
    const b = stay({ title: "Lake cottage", place: "Top Station", day: "2026-12-13", end_day: "2026-12-15" });
    const g = findGaps([flight(), transit(), a, b, back()]);
    expect(g).toEqual([{ kind: "no_transfer_between_stays", day: "2026-12-13", after_stop_id: a.id, say: "No way from Resort to Lake cottage yet." }]);
  });
  it("flags no way back", () => {
    const g = findGaps([flight(), transit(), stay()]);
    expect(g).toEqual([{ kind: "no_way_back", day: "2026-12-15", say: "No way back booked after 15 Dec." }]);
  });
  it("cancelled stops are ignored", () => {
    const g = findGaps([flight(), transit(), stay({ status: "cancelled" }), back()]);
    expect(g.filter((x) => x.kind === "no_stay").map((x) => x.day)).toEqual(["2026-12-12", "2026-12-13", "2026-12-14"]);
    expect(findGaps([flight(), transit(), stay(), back({ status: "cancelled" })]).map((x) => x.kind)).toEqual(["no_way_back"]);
  });
  it("a stay-only trip has no way-back gap", () => {
    expect(findGaps([stay()])).toEqual([]);
  });
});

describe("GET /api/itinerary", () => {
  it("groups by day, ordered, with gaps", async () => {
    const hono = new Hono();
    const kit = await mountKit({ hono, env: { appId: "t", dataDir: mkdtempSync(join(tmpdir(), "trip-planner-gaps-")), apiUrl: null, token: null, agent: null } },
      { schema, settings: SETTINGS, privateTables: PRIVATE_TABLES, serverColumns: SERVER_COLUMNS, dbFile: ":memory:", appName: "T" });
    mountRoutes(hono, kit);
    for (const s of sampleStops().filter((s) => s.kind !== "transit")) await kit.db.insert(schema.stops).values(s as any);
    const j = await (await hono.request("/api/itinerary")).json() as any;
    expect(j.days.map((d: any) => d.day)).toEqual(["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
    expect(j.days[0].stops.map((s: any) => s.kind)).toEqual(["flight", "stay"]);
    expect(j.days[0].gaps.map((g: any) => g.kind)).toEqual(["no_transfer_from_arrival"]);
    expect(j.days[2].gaps.map((g: any) => g.kind)).toEqual(["no_transfer_between_stays"]);
  });
});
