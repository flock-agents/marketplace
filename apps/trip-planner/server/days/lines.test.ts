import { describe, it, expect } from "bun:test";
import { travelLine, dayLines } from "./lines";
import type { RouteRow } from "../route/types";

const row = (o: Partial<RouteRow> & Pick<RouteRow, "id" | "type" | "seq">): RouteRow => ({ place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o });

describe("travelLine", () => {
  it("750 m is 'Walk · 13 min'; 4 km is transit with '(estimate)'", () => {
    const a = { lat: 52.36, lng: 4.9 };
    expect(travelLine(a, { lat: 52.36 + 0.00674, lng: 4.9 }).text).toBe("Walk · 13 min");
    const t = travelLine(a, { lat: 52.36 + 0.036, lng: 4.9 });
    expect(t.mode).toBe("transit");
    expect(t.text.endsWith("(estimate)")).toBe(true);
  });
});

describe("dayLines", () => {
  const rows = [
    row({ id: "s", type: "start", seq: 1, depart_at: "2026-11-03" }),
    row({ id: "l0", type: "leg", seq: 2, mode: "fly", depart_at: "2026-11-03T08:00", arrive_at: "2026-11-03T10:00" }),
    row({ id: "ams", type: "stop", seq: 3, place: "Amsterdam", nights: 2 }),
    row({ id: "l1", type: "leg", seq: 4, mode: "train", depart_at: "2026-11-05T14:00", arrive_at: "2026-11-05T17:00" }),
    row({ id: "e", type: "end", seq: 5, arrive_at: "2026-11-05" }),
  ];
  it("puts 'Check in, {stay}' after the arrival and a slot for a 2-hour gap", () => {
    const lines = dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: { name: "Hotel Zuid" }, activities: [
      { id: "a1", name: "Rijksmuseum", day: "2026-11-03", start: "15:00", end: "17:00" },
    ] });
    const texts = lines.map((l) => ("text" in l ? l.text : "title" in l ? l.title : ""));
    expect(texts.indexOf("Check in, Hotel Zuid")).toBeGreaterThan(texts.findIndex((t) => t.startsWith("Arrive")));
    const slot = lines.find((l) => l.type === "slot");
    expect(slot).toBeDefined();
    expect(lines.findIndex((l) => l.type === "slot")).toBeLessThan(lines.findIndex((l) => l.type === "activity"));
  });
});
