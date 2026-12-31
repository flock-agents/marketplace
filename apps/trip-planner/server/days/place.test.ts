import { describe, it, expect } from "bun:test";
import { placements, flags, sunsetAt, type PlaceActivity } from "./place";
import { travelLine } from "./lines";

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
  it("offers a place that closes after midnight during its evening", () => {
    const got = placements(act({ id: "b", name: "Bar", duration_min: 120, opening: { wed: ["18:00", "02:00"] } }), DAY, "evening", [], null).filter((x) => x.day === DAY);
    expect(got[0]).toMatchObject({ start: "18:00", end: "20:00" });
  });
  it("never offers a time during a plan that runs past midnight", () => {
    const party = act({ id: "p", name: "Party", start: "20:00", end: "01:00", status: "kept" });
    const got = placements(act({ id: "n", name: "Walk", duration_min: 90 }), DAY, "evening", [party], null).filter((x) => x.day === DAY);
    expect(got.every((x) => x.end <= "20:00")).toBe(true);
  });
  it("offers 'Instead of {title}' and the next free part of another day when the slot is taken", () => {
    const items = [act({ id: "a", name: "Canal boat tour", start: "09:00", end: "12:30", status: "suggested" }), act({ id: "k", name: "Kept thing", start: "13:00", end: "14:00", status: "kept" })];
    const p = placements(act({ id: "n", name: "Museum", duration_min: 120, opening: { wed: ["09:00", "18:00"], thu: ["09:00", "18:00"] } }), DAY, "morning", items, null, [{ day: "2026-11-05", items: [] }]);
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

  const OPEN = { wed: ["09:00", "18:00"], thu: ["09:00", "18:00"] } as PlaceActivity["opening"];
  it("the part bounds the start only: a 2 h item after a 09:00-11:00 tour starts 11:00 in the morning", () => {
    const items = [act({ id: "a", name: "Canal tour", start: "09:00", end: "11:00" })];
    const p = placements(act({ id: "n", name: "Museum", duration_min: 120, opening: OPEN }), DAY, "morning", items, null);
    expect(p[0]).toMatchObject({ start: "11:00", end: "13:00", label: "After Canal tour at 11:00" });
    expect(p.some((x) => x.replaces)).toBe(false);
  });
  it("an 'Instead of' offer never overlaps a kept item and stays inside opening hours", () => {
    const items = [act({ id: "s", name: "Sugg", start: "09:00", end: "10:00", status: "suggested" }), act({ id: "k", name: "Kept", start: "10:30", end: "12:30", status: "kept" }), act({ id: "z", name: "Zoo", start: "12:30", end: "18:00", status: "kept" })];
    const p = placements(act({ id: "n", name: "Long thing", duration_min: 180, opening: OPEN }), DAY, "morning", items, null);
    expect(p.some((x) => x.replaces === "s")).toBe(false);
    expect(p.some((x) => x.replaces === "k" || x.replaces === "z")).toBe(false);
  });
  it("an 'Instead of' offer carries its extra travel", () => {
    const near = { lat: 52.37, lng: 4.9 }, far = { lat: 52.37, lng: 4.96 };
    const items = [act({ id: "p", name: "Prev", ...near, start: "09:00", end: "10:00", status: "kept" }), act({ id: "s", name: "Sugg", ...near, start: "10:00", end: "12:00", status: "suggested" }), act({ id: "q", name: "Next", ...near, start: "12:00", end: "12:30", status: "kept" })];
    const p = placements(act({ id: "n", name: "Far thing", ...far, duration_min: 120, opening: OPEN }), DAY, "morning", items, null);
    const r = p.find((x) => x.replaces === "s")!;
    expect(r.label).toBe("Instead of Sugg");
    expect(r.addsMinutes).toBeGreaterThan(0);
  });
  it("another-day offers come only from otherDays and only when that part is really free", () => {
    const full = [act({ id: "a", name: "Boat", start: "09:00", end: "12:30", status: "kept" })];
    const act1 = act({ id: "n", name: "Museum", duration_min: 120, opening: { wed: ["09:00", "18:00"], thu: ["09:00", "18:00"], fri: ["09:00", "18:00"] } });
    expect(placements(act1, DAY, "morning", full, null).filter((x) => x.day !== DAY)).toEqual([]);
    const p = placements(act1, DAY, "morning", full, null, [{ day: "2026-11-05", items: [act({ id: "b", name: "Other", day: "2026-11-05", start: "09:00", end: "12:30", status: "kept" })] }, { day: "2026-11-06", items: [] }]);
    expect(p).toEqual([{ start: "09:00", end: "11:00", day: "2026-11-06", addsMinutes: 0, label: "Fri morning · free" }]);
  });
  it("offers at most 3", () => {
    const items = [0, 1, 2, 3].map((i) => act({ id: `i${i}`, name: `I${i}`, start: `${String(10 + i * 2).padStart(2, "0")}:00`, end: `${String(10 + i * 2).padStart(2, "0")}:30`, status: "kept" }));
    const p = placements(act({ id: "n", name: "X", duration_min: 30, opening: OPEN }), DAY, null, items, null, [{ day: "2026-11-05", items: [] }]);
    expect(p.length).toBe(3);
  });
});

describe("best time of day", () => {
  const at = (best: PlaceActivity["best_time"], extra: Partial<PlaceActivity> = {}) => placements(act({ id: "n", name: "X", duration_min: 60, best_time: best, ...extra }), DAY, null, [], null)[0];
  it("morning starts 08:00–12:00, afternoon 12:00–17:00, evening 17:00–22:00", () => {
    const m = at("morning"); expect(m.start >= "08:00" && m.start < "12:00").toBe(true);
    const a = at("afternoon"); expect(a.start >= "12:00" && a.start < "17:00").toBe(true);
    const e = at("evening"); expect(e.start >= "17:00" && e.start < "22:00").toBe(true);
  });
  it("sunset starts about 45 min before the sun sets there, from the place's latitude and the date", () => {
    const s = at("sunset", { lat: 8.73, lng: 76.71 });
    const set = sunsetAt(8.73, DAY);
    expect(Math.abs(toM(s.start) - (set - 45))).toBeLessThanOrEqual(10);
  });
  it("sunset with no latitude starts at 17:30", () => {
    expect(at("sunset").start).toBe("17:30");
  });
  it("any, or none, places as before", () => {
    expect(at("any").start).toBe(at(null).start);
  });
  it("a part the person picks wins over the best time", () => {
    const p = placements(act({ id: "n", name: "X", duration_min: 60, best_time: "evening" }), DAY, "morning", [], null)[0];
    expect(p.start < "12:00").toBe(true);
  });
  it("a best time with no room that day gives no place on that day", () => {
    const busy = [act({ id: "b", name: "Long dinner", start: "16:00", end: "22:00", status: "kept" })];
    expect(placements(act({ id: "n", name: "X", duration_min: 60, best_time: "evening" }), DAY, null, busy, null).filter((x) => !x.replaces && x.day === DAY)).toEqual([]);
  });
});

describe("sunsetAt (local solar time, minutes after midnight)", () => {
  it("is near 18:00 at the equator and later in a northern summer than a northern winter", () => {
    expect(Math.abs(sunsetAt(0, "2026-03-20") - 18 * 60)).toBeLessThanOrEqual(15);
    expect(sunsetAt(52, "2026-06-21")).toBeGreaterThan(20 * 60 + 15);
    expect(sunsetAt(52, "2026-12-21")).toBeLessThan(16 * 60 + 15);
  });
});
const toM = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

describe("travel time between things is kept free", () => {
  it("a new item starts no earlier than the one before ends plus the way there, rounded up to 5 min", () => {
    const before = [act({ id: "p", name: "Aquarium", lat: 8.7362, lng: 76.7065, start: "09:00", end: "10:00" })];
    const p = placements(act({ id: "n", name: "Boat tour", lat: 8.788, lng: 76.68, duration_min: 60 }), DAY, "morning", before, null)[0];
    // ~6.4 km: a cab ride of about 20 min, so not before 10:20.
    expect(p.start >= "10:20").toBe(true);
    expect(Number(p.start.slice(3)) % 5).toBe(0);
  });
  it("and ends early enough to get to the next one", () => {
    const after = [act({ id: "x", name: "Temple", lat: 8.7343, lng: 76.7111, start: "11:00", end: "12:00", status: "kept" })];
    const p = placements(act({ id: "n", name: "Kappil Beach", lat: 8.785, lng: 76.678, duration_min: 60 }), DAY, "morning", after, null)[0];
    expect(!p || p.start >= "12:00" || toM(p.end) + 18 <= 11 * 60).toBe(true);
  });
});

describe("the first free start leaves the way from what ended just before", () => {
  it("an item 10:00-12:00 with a cab ride to the idea: never offered at 12:00, first at 12:00 + the ride, on a 5-min mark", () => {
    const before = [act({ id: "x1", name: "Backwaters", lat: 8.788, lng: 76.68, start: "10:00", end: "12:00", status: "kept" })];
    const idea = act({ id: "a", name: "Cliff walk", lat: 8.7353, lng: 76.7038, duration_min: 60, best_time: "afternoon" });
    const p = placements(idea, DAY, null, before, null);
    expect(p.length).toBeGreaterThan(0);
    const ride = travelLine({ lat: 8.788, lng: 76.68 }, { lat: 8.7353, lng: 76.7038 }).minutes;
    const first = Math.ceil((12 * 60 + ride) / 5) * 5;
    expect(ride).toBeGreaterThan(10);
    for (const x of p.filter((y) => (y.day ?? DAY) === DAY && !y.replaces)) expect(toM(x.start)).toBeGreaterThanOrEqual(first);
    expect(toM(p[0].start)).toBe(first);
  });
  it("counts every earlier item, not only the one just before by start (a long one still running)", () => {
    const before = [
      act({ id: "long", name: "Long tour", lat: 8.788, lng: 76.68, start: "09:00", end: "13:00", status: "kept" }),
      act({ id: "short", name: "Coffee", lat: 8.7353, lng: 76.7038, start: "09:30", end: "10:00", status: "kept" }),
    ];
    const p = placements(act({ id: "a", name: "Beach", lat: 8.7353, lng: 76.7038, duration_min: 60 }), DAY, null, before, null);
    for (const x of p.filter((y) => (y.day ?? DAY) === DAY && !y.replaces)) expect(x.start >= "13:20").toBe(true);
  });
});
