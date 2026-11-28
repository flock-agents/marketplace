import { describe, it, expect } from "bun:test";
import { buildRouteMap, missingLine, pinOpens } from "../src/pages/map-model";
import type { ViewRow } from "../src/pages/route-model";

const r = (o: Partial<ViewRow> & { id: string; type: ViewRow["type"] }): ViewRow => ({
  seq: 0, place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o,
});
const rows: ViewRow[] = [
  r({ id: "a", type: "start", place: "Bangalore" }),
  r({ id: "l1", type: "leg", status: "done", mode: "fly" }),
  r({ id: "s1", type: "stop", place: "Budapest", nights: 3, status: "later" }),
  r({ id: "l2", type: "leg", status: "todo", mode: "train" }),
  r({ id: "s2", type: "stop", place: "Prague", nights: 3, status: "later" }),
  r({ id: "l3", type: "leg", status: "todo" }),
  r({ id: "z", type: "end", place: "Bangalore" }),
];
const coords = { Bangalore: { lat: 12.97, lng: 77.59 }, Budapest: { lat: 47.49, lng: 19.04 }, Prague: { lat: 50.08, lng: 14.43 } };

describe("buildRouteMap", () => {
  it("numbers the stops as the Route tab does, and draws the start and end place once when it is the same", () => {
    const m = buildRouteMap(rows, coords);
    expect(m.pins).toEqual([
      { id: "a", kind: "end", title: "Bangalore", lat: 12.97, lng: 77.59 },
      { id: "s1", kind: "stop", n: 1, title: "Budapest", lat: 47.49, lng: 19.04 },
      { id: "s2", kind: "stop", n: 2, title: "Prague", lat: 50.08, lng: 14.43 },
    ]);
  });
  it("draws each leg between its places: chosen solid with its mode, still to choose dashed with none", () => {
    const m = buildRouteMap(rows, coords);
    expect(m.lines).toEqual([
      { id: "l1", from: [12.97, 77.59], to: [47.49, 19.04], chosen: true, mode: "fly" },
      { id: "l2", from: [47.49, 19.04], to: [50.08, 14.43], chosen: false },
      { id: "l3", from: [50.08, 14.43], to: [12.97, 77.59], chosen: false },
    ]);
  });
  it("never invents a point: a place without one is left off, with its legs, and named once under the map", () => {
    const m = buildRouteMap(rows, { ...coords, Budapest: null, Bangalore: undefined });
    expect(m.pins.map((p) => p.id)).toEqual(["s2"]);
    expect(m.pins[0].n).toBe(2); // Prague keeps its number
    expect(m.lines).toEqual([]);
    expect(m.missing).toEqual(["Bangalore", "Budapest"]);
    expect(missingLine(m.missing)).toBe("Not on the map yet: Bangalore, Budapest.");
    expect(missingLine([])).toBeNull();
  });
  it("Home is not a place: never listed as missing", () => {
    const home = rows.map((x) => (x.type === "start" || x.type === "end" ? { ...x, place: "Home" } : x));
    expect(buildRouteMap(home, { ...coords, Prague: null }).missing).toEqual(["Prague"]);
  });
  it("a different end place gets its own pin", () => {
    const m = buildRouteMap(rows.map((x) => (x.id === "z" ? { ...x, place: "Prague" } : x)), coords);
    expect(m.pins.filter((p) => p.kind === "end").map((p) => p.title)).toEqual(["Bangalore", "Prague"]);
  });
  it("bounds cover every pin; none with nothing to draw", () => {
    expect(buildRouteMap(rows, coords).bounds).toEqual([[12.97, 14.43], [50.08, 77.59]]);
    expect(buildRouteMap(rows, {}).bounds).toBeNull();
    expect(buildRouteMap([], {})).toEqual({ pins: [], lines: [], missing: [], bounds: null });
  });
});

describe("pinOpens", () => {
  it("a stop's pin opens that stop's row (the same id the Route opens); the start or end pin opens nothing", () => {
    const m = buildRouteMap(rows, coords);
    expect(m.pins.map(pinOpens)).toEqual([null, "s1", "s2"]);
  });
});
