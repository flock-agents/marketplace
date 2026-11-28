import { describe, it, expect } from "bun:test";
import { placements, flags, type PlaceActivity } from "./place";

const DAY = "2026-11-04"; // a Wednesday
const act = (o: Partial<PlaceActivity> & { id: string; name: string }): PlaceActivity => ({ day: DAY, ...o });

describe("placements", () => {
  it("places an activity in the chosen part of the day between the two places it is nearest to", () => {
    const items = [
      act({ id: "a", name: "Vondelpark", lat: 52.358, lng: 4.868, start: "13:00", end: "15:00" }),
      act({ id: "b", name: "Anne Frank House", lat: 52.375, lng: 4.884, start: "17:00", end: "18:00" }),
    ];
    const p = placements(act({ id: "n", name: "Jordaan walk", lat: 52.372, lng: 4.88, duration_min: 60, opening: { wed: ["09:00", "20:00"] } }), DAY, "afternoon", items, null);
    expect(p[0].label).toStartWith("After Vondelpark at ");
    expect(p[0].start >= "15:00" && p[0].end <= "17:00").toBe(true);
    expect(p.length).toBeLessThanOrEqual(3);
  });
  it("offers 'Instead of {title}' and the next free part of another day when the slot is taken", () => {
    const items = [act({ id: "a", name: "Canal boat tour", start: "09:00", end: "12:30", state: "suggested" }), act({ id: "k", name: "Kept thing", start: "13:00", end: "14:00", state: "kept" })];
    const p = placements(act({ id: "n", name: "Museum", duration_min: 120, opening: { wed: ["09:00", "18:00"], thu: ["09:00", "18:00"] } }), DAY, "morning", items, null);
    expect(p.some((x) => x.label === "Instead of Canal boat tour" && x.replaces === "a")).toBe(true);
    expect(p.some((x) => x.day === "2026-11-05" && x.label === "Thu morning · free")).toBe(true);
    expect(p.some((x) => x.replaces === "k")).toBe(false);
  });
  it("never offers a placement inside opening hours it does not have; unknown hours are allowed and flagged 'hours unknown'", () => {
    const closed = act({ id: "n", name: "Museum", opening: { wed: null, thu: ["10:00", "16:00"] } });
    expect(placements(closed, DAY, "morning", [], null).every((x) => x.day !== DAY)).toBe(true);
    const narrow = act({ id: "n", name: "Museum", duration_min: 60, opening: { wed: ["14:00", "17:00"] } });
    expect(placements(narrow, DAY, "morning", [], null).filter((x) => x.day === DAY)).toEqual([]);
    const unknown = act({ id: "n", name: "Cafe" });
    expect(placements(unknown, DAY, "morning", [], null)[0].start).toBe("09:00");
    expect(flags(unknown, DAY)).toContain("hours unknown");
  });
  it("flags closed, ticket and dinner", () => {
    expect(flags(act({ id: "x", name: "X", opening: { wed: null }, ticket: "sells_out", start: "19:00", end: "20:30" }), DAY)).toEqual(["closed that day", "sells out", "runs past dinner"]);
    expect(flags(act({ id: "x", name: "X", opening: { wed: ["09:00", "17:00"] }, ticket: "timed" }), DAY)).toEqual(["needs a timed ticket"]);
  });
});
