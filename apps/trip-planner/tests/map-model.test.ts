import { describe, it, expect } from "bun:test";
import { buildRouteMap, dayMapModel, DAY_COLORS, mapFocus, missingLine, pinOpens, routeMapModel, SPOT_ZOOM } from "../src/pages/map-model";
import type { ApiLine } from "../src/pages/days-model";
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
      { id: "l1", from: [12.97, 77.59], to: [47.49, 19.04], chosen: true, origin: true, mode: "fly" },
      { id: "l2", from: [47.49, 19.04], to: [50.08, 14.43], chosen: false, origin: false },
      { id: "l3", from: [50.08, 14.43], to: [12.97, 77.59], chosen: false, origin: true },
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

describe("mapFocus (the destination and the places visited)", () => {
  it("fits the stops only, never the start or end place", () => {
    expect(mapFocus(buildRouteMap(rows, coords))).toEqual({ bounds: [[47.49, 14.43], [50.08, 19.04]] });
    const near = buildRouteMap(rows, { ...coords, Bangalore: { lat: 48.21, lng: 16.37 } });
    expect(mapFocus(near)).toEqual({ bounds: [[47.49, 14.43], [50.08, 19.04]] });
  });
  it("one stop is shown at a city zoom, not the closest zoom", () => {
    const one = [rows[0], rows[1], rows[2], r({ id: "l9", type: "leg" }), rows[6]];
    expect(mapFocus(buildRouteMap(one, coords))).toEqual({ centre: [47.49, 19.04], zoom: 11 });
  });
  it("with no stop on the map, whatever there is", () => {
    const m = buildRouteMap(rows, { Bangalore: coords.Bangalore });
    expect(mapFocus(m)).toEqual({ centre: [12.97, 77.59], zoom: 11 });
    expect(mapFocus(buildRouteMap([], {}))).toBeNull();
  });
});

describe("legs to and from the origin", () => {
  it("are marked so they draw dotted, running off toward the start or end; legs between stops are not", () => {
    expect(buildRouteMap(rows, coords).lines.map((l) => [l.id, l.origin])).toEqual([["l1", true], ["l2", false], ["l3", true]]);
  });
});

describe("routeMapModel", () => {
  const spans = { s1: { from: "2026-06-02", to: "2026-06-05", nights: 3 }, s2: { from: "2026-06-05", to: "2026-06-08", nights: 3 } };
  const spots = (n: number, id = "s1") => Array.from({ length: n }, (_, i) => ({ name: `Spot ${i}`, lat: (id === "s1" ? 47 : 50) + i / 100, lng: 19 + i / 100, stopId: id }));
  const model = (extra: Partial<Parameters<typeof routeMapModel>[2]> = {}) => routeMapModel(rows, spans, { coords, spots: [], ...extra });

  it("pins are numbered in route order with \"3 nights · 2 – 5 Jun\"", () => {
    expect(model().pins).toEqual([
      { n: 1, rowId: "s1", lat: 47.49, lng: 19.04, name: "Budapest", sub: "3 nights · 2 – 5 Jun" },
      { n: 2, rowId: "s2", lat: 50.08, lng: 14.43, name: "Prague", sub: "3 nights · 5 – 8 Jun" },
    ]);
  });
  it("a chosen leg is solid, an unchosen one dashed", () => {
    const m = routeMapModel(rows.map((x) => (x.id === "l2" ? { ...x, status: "book" as const } : x)), spans, { coords, spots: [] });
    expect(m.legs.find((l) => l.from[0] === 47.49)?.style).toBe("solid");
    expect(model().legs.find((l) => l.from[0] === 47.49)?.style).toBe("dashed");
  });
  it("legs to and from home are dotted-off and home is not in bounds", () => {
    const m = model();
    expect(m.legs.map((l) => l.style)).toEqual(["dotted-off", "dashed", "dotted-off"]);
    expect(m.bounds).toEqual([[47.49, 14.43], [50.08, 19.04]]);
  });
  it("points are the city's places, at most 8 per city", () => {
    const m = model({ spots: [...spots(12, "s1"), ...spots(2, "s2")] });
    expect(m.points.filter((p) => p.lat < 48).length).toBe(8);
    expect(m.points.length).toBe(10);
    expect(m.points[0]).toEqual({ lat: 47, lng: 19, name: "Spot 0" });
  });
  it("a place with no point is left off", () => {
    expect(model({ coords: { ...coords, Prague: null } }).pins.map((p) => p.name)).toEqual(["Budapest"]);
  });
  it("small points show only from zoom 11 up", () => { expect(SPOT_ZOOM).toBe(11); });
});

describe("dayMapModel", () => {
  const act = (id: string): ApiLine => ({ type: "activity", id, time: "10:00", title: id });
  const day = (...ids: string[]) => ({ lines: ids.map(act) });
  const stay = { lat: 47.5, lng: 19.0 };
  const P = (i: number) => ({ lat: 47 + i / 10, lng: 19 + i / 10 });
  const places = { a: P(1), b: P(2), c: P(3), d: P(4), e: P(5), f: P(6), g: P(7) };
  it("numbers the points in each day's order, continuing across days", () => {
    const m = dayMapModel({ stay }, [day("a", "b"), day("c")], places);
    expect(m.points.map((p) => [p.n, p.day, p.lat])).toEqual([[1, 0, P(1).lat], [2, 0, P(2).lat], [3, 1, P(3).lat]]);
    expect(m.stay).toEqual(stay);
  });
  it("day 6 takes the first colour again", () => {
    const m = dayMapModel({ stay }, [day("a"), day("b"), day("c"), day("d"), day("e"), day("f")], places);
    expect(m.points.map((p) => p.color)).toEqual([...DAY_COLORS, DAY_COLORS[0]]);
    expect(DAY_COLORS[0]).toBe("var(--ua)");
  });
  it("joins a day's points in order, starting from the stay", () => {
    const m = dayMapModel({ stay }, [day("a", "b"), day("c")], places);
    expect(m.lines).toEqual([
      { from: stay, to: P(1), color: DAY_COLORS[0] }, { from: P(1), to: P(2), color: DAY_COLORS[0] },
      { from: stay, to: P(3), color: DAY_COLORS[1] },
    ]);
  });
  it("leaves an item with no coordinates off, and numbering continues without a gap", () => {
    const m = dayMapModel({ stay }, [day("a", "nope", "b")], places);
    expect(m.points.map((p) => p.n)).toEqual([1, 2]);
    expect(m.lines.map((l) => l.to)).toEqual([P(1), P(2)]);
  });
  it("with no stay, the first point starts the line; non-activity lines are ignored", () => {
    const m = dayMapModel({ stay: null }, [{ lines: [act("a"), { type: "move", id: "m", text: "Walk" }, act("b")] }], places);
    expect(m.stay).toBeNull();
    expect(m.lines).toEqual([{ from: P(1), to: P(2), color: DAY_COLORS[0] }]);
  });
});

import { pinCardAt, routePinCard, dayPinCard } from "../src/pages/map-model";
import { timelineItems } from "../src/pages/route-model";

describe("a pin's card over the map (task 16 fix 5)", () => {
  const map = { w: 800, h: 500 }, card = { w: 300, h: 100 };
  it("sits to the right of the pin, its top just above the pin's (covering the pin's name label)", () => {
    expect(pinCardAt({ x: 100, y: 200 }, map, card)).toEqual({ left: 122, top: 176 });
  });
  it("flips to the left near the right edge, and is kept inside the map top and bottom", () => {
    expect(pinCardAt({ x: 700, y: 200 }, map, card)).toEqual({ left: 378, top: 176 });
    expect(pinCardAt({ x: 100, y: 10 }, map, card)).toEqual({ left: 122, top: 8 });
    expect(pinCardAt({ x: 100, y: 495 }, map, card)).toEqual({ left: 122, top: 392 });
  });
  it("a map narrower than the card: the card starts at the left edge", () => {
    expect(pinCardAt({ x: 150, y: 200 }, { w: 280, h: 500 }, card).left).toBe(8);
  });
  it("a city pin's card is that city's list card (photo, title, nights and dates); other rows have none", () => {
    const rows: ViewRow[] = [
      { id: "a", seq: 0, type: "start", place: "Home", nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null },
      { id: "bud", seq: 1, type: "stop", place: "Budapest", nights: 3, depart_at: null, arrive_at: null, mode: null, status: "later", chosen_id: null, booking_id: null, photo: "https://x.test/b.jpg" },
    ];
    const items = timelineItems(rows, { bud: { from: "2026-06-02", to: "2026-06-05", nights: 3 } });
    expect(routePinCard(items, "bud")).toEqual({ id: "bud", title: "Budapest", subtitle: "3 nights · 2 – 5 Jun", image: "./api/photo?u=https%3A%2F%2Fx.test%2Fb.jpg" });
    expect(routePinCard(items, "a")).toBeNull();
    expect(routePinCard(items, "nope")).toBeNull();
  });
  it("a place pin's card on the day map: its photo, title and time", () => {
    const lines: ApiLine[] = [{ type: "day", id: "d", title: "Tue 2 Jun" }, { type: "activity", id: "x", time: "09:00", end: "10:00", title: "Basilica", image: "https://x.test/s.jpg" }, { type: "slot", id: "s", time: "10:00", text: "Free" }];
    expect(dayPinCard(lines, "x")).toEqual({ id: "x", title: "Basilica", subtitle: "09:00 → 10:00", image: "./api/photo?u=https%3A%2F%2Fx.test%2Fs.jpg" });
    expect(dayPinCard(lines, "s")).toBeNull();
  });
});
