import { describe, expect, test } from "bun:test";
import { buildMapModel } from "../src/pages/map-model";
import type { ItineraryDay, Stop } from "../src/pages/shared";

let n = 0;
function stop(o: Partial<Stop>): Stop {
  return { id: `s${++n}`, day: "2026-12-10", time: null, end_day: null, end_time: null, kind: "activity", title: `T${n}`, place: null, to_place: null,
    number: null, seat_status: null, status: "planned", booking_id: null, note: null, lat: null, lng: null, to_lat: null, to_lng: null, coord: "exact", ...o };
}
const day = (d: string, stops: Stop[]): ItineraryDay => ({ day: d, stops, gaps: [] });

describe("buildMapModel", () => {
  test("numbers pins in trip order", () => {
    const days = [day("2026-12-10", [stop({ id: "a", lat: 1, lng: 2 }), stop({ id: "b", lat: 3, lng: 4 })]), day("2026-12-11", [stop({ id: "c", lat: 5, lng: 6 })])];
    const m = buildMapModel(days, "all");
    expect(m.pins.map((p) => [p.n, p.stop_id])).toEqual([[1, "a"], [2, "b"], [3, "c"]]);
  });
  test("day filter keeps trip numbers", () => {
    const days = [day("2026-12-10", [stop({ id: "a", lat: 1, lng: 2 })]), day("2026-12-11", [stop({ id: "b", lat: 3, lng: 4 }), stop({ id: "c", lat: 5, lng: 6 })])];
    const m = buildMapModel(days, "2026-12-11");
    expect(m.pins.map((p) => [p.n, p.stop_id])).toEqual([[2, "b"], [3, "c"]]);
  });
  test("skips cancelled and unplaced stops", () => {
    const days = [day("2026-12-10", [
      stop({ id: "a", lat: 1, lng: 2, status: "cancelled" }), stop({ id: "b", lat: 1, lng: 2, coord: "none" }),
      stop({ id: "c", lat: null, lng: null }), stop({ id: "d", lat: 3, lng: 4, coord: "approximate" })])];
    const m = buildMapModel(days, "all");
    expect(m.pins).toEqual([{ n: 1, stop_id: "d", lat: 3, lng: 4, title: expect.any(String), approximate: true }]);
  });
  test("legs by kind", () => {
    const e = { lat: 1, lng: 2, to_lat: 3, to_lng: 4 };
    const days = [day("2026-12-10", [
      stop({ kind: "flight", ...e }), stop({ kind: "train", ...e }), stop({ kind: "transit", ...e }),
      stop({ kind: "flight", ...e, status: "cancelled" }), stop({ kind: "train", lat: 1, lng: 2 }), stop({ kind: "flight", ...e, coord: "none" }), stop({ kind: "activity", ...e })])];
    expect(buildMapModel(days, "all").legs.map((l) => l.style)).toEqual(["air", "rail", "road"]);
    expect(buildMapModel(days, "all").legs[0]).toEqual({ from: [1, 2], to: [3, 4], style: "air" });
  });
  test("bounds cover every pin", () => {
    const days = [day("2026-12-10", [stop({ lat: 10, lng: 20 }), stop({ lat: -5, lng: 30 }), stop({ kind: "flight", lat: 1, lng: 1, to_lat: 40, to_lng: -10 })])];
    expect(buildMapModel(days, "all").bounds).toEqual([[-5, -10], [40, 30]]);
  });
  test("no pins gives null bounds", () => {
    expect(buildMapModel([], "all").bounds).toBeNull();
    expect(buildMapModel([day("2026-12-10", [stop({ coord: "none" })])], "all").bounds).toBeNull();
  });
});
