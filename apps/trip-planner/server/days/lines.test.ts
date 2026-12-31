import { describe, it, expect } from "bun:test";
import { travelLine, dayLines, freeText } from "./lines";
import type { RouteRow } from "../route/types";

const row = (o: Partial<RouteRow> & Pick<RouteRow, "id" | "type" | "seq">): RouteRow => ({ place: null, nights: null, depart_at: null, arrive_at: null, mode: null, status: "todo", chosen_id: null, booking_id: null, ...o });

describe("travelLine", () => {
  it("under 1.5 km a walk at 5 km/h: 750 m is 'Walk · 12 min'; further a cab at ~25 km/h, as an estimate", () => {
    const a = { lat: 52.36, lng: 4.9 };
    expect(travelLine(a, { lat: 52.36 + 0.00674, lng: 4.9 }).text).toBe("Walk · 12 min");
    const t = travelLine(a, { lat: 52.36 + 0.036, lng: 4.9 });
    expect(t.mode).toBe("cab");
    expect(t.text).toMatch(/^Cab · ~\d+ min \(estimate\)$/);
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
  const base = { stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: { name: "Hotel Zuid" } };
  it("gives an activity its photo and its one line why, for the card", () => {
    const lines = dayLines({ ...base, activities: [
      { id: "a1", name: "Rijksmuseum", day: "2026-11-04", start: "10:00", end: "12:00", photo: "https://img.example/r.jpg", why: "The Night Watch, before the crowds." },
      { id: "a2", name: "Vondelpark", day: "2026-11-04", start: "14:00", end: "15:00" },
    ] });
    expect(lines.find((l) => l.id === "a1")).toMatchObject({ image: "https://img.example/r.jpg", caption: "The Night Watch, before the crowds." });
    const plain = lines.find((l) => l.id === "a2")!;
    expect("image" in plain || "caption" in plain).toBe(false);
  });
  const texts = (ls: ReturnType<typeof dayLines>) => ls.map((x) => ("text" in x ? x.text : "title" in x ? x.title : ""));
  it("has no slot between check-out and departure", () => {
    const ls = dayLines({ ...base, activities: [] });
    const i = ls.findIndex((x) => x.type === "point" && x.text === "Depart");
    expect(ls[i - 1]).toMatchObject({ type: "point", text: "Check out, Hotel Zuid" });
  });
  it("a leading gap of 90 min or more before the first activity is a slot; travel between two activities stays", () => {
    const ls = dayLines({ ...base, activities: [
      { id: "a", name: "A", day: "2026-11-04", start: "15:00", end: "16:00", lat: 52.36, lng: 4.9 },
      { id: "b", name: "B", day: "2026-11-04", start: "18:00", end: "19:00", lat: 52.37, lng: 4.9 },
    ] });
    const d = ls.findIndex((x) => x.type === "day" && x.title.startsWith("Wed"));
    expect(ls[d + 1]).toMatchObject({ type: "slot", time: "09:00" });
    const a = ls.findIndex((x) => x.type === "activity" && x.id === "a");
    expect(ls.slice(a, a + 4).map((x) => x.type)).toEqual(["activity", "slot", "move", "activity"]);
  });
  it("names the place on arrival and clamps a late arrival", () => {
    const late = rows.map((r) => (r.id === "l0" ? { ...r, arrive_at: "2026-11-03T23:30" } : r));
    const ls = dayLines({ ...base, rows: late, activities: [] });
    expect(texts(ls)).toContain("Arrive in Amsterdam");
    const ci = ls.find((x) => x.type === "point" && x.text.startsWith("Check in"))!;
    expect((ci as { time: string }).time).toBe("23:50");
  });
});

describe("free time is named by when it starts", () => {
  const rows2 = [
    row({ id: "s", type: "start", seq: 1, depart_at: "2026-11-03" }),
    row({ id: "l0", type: "leg", seq: 2, mode: "fly", depart_at: "2026-11-03T08:00", arrive_at: "2026-11-03T10:00" }),
    row({ id: "ams", type: "stop", seq: 3, place: "Amsterdam", nights: 3 }),
    row({ id: "l1", type: "leg", seq: 4, mode: "train", depart_at: "2026-11-06T14:00", arrive_at: "2026-11-06T17:00" }),
    row({ id: "e", type: "end", seq: 5, arrive_at: "2026-11-06" }),
  ];
  const b = { stopId: "ams", rows: rows2, tripStart: "2026-11-03", tripEnd: "2026-11-06", stay: { name: "Hotel Zuid" } };
  it("morning before 12:00, afternoon 12:00–17:00, evening from 17:00, and an empty day is a free day; each says until when", () => {
    const ls = dayLines({ ...b, activities: [
      { id: "a", name: "A", day: "2026-11-04", start: "15:00", end: "16:00" },
      { id: "c", name: "C", day: "2026-11-04", start: "18:00", end: "19:00" },
    ] });
    const day = (title: string) => { const i = ls.findIndex((x) => x.type === "day" && x.title.startsWith(title)); const j = ls.findIndex((x, k) => k > i && x.type === "day"); return ls.slice(i, j < 0 ? undefined : j); };
    const slots = day("Wed").filter((x) => x.type === "slot") as { text: string; time: string; until?: string }[];
    expect(slots.map((x) => [x.text, x.time, x.until])).toEqual([["Free from 09:00", "09:00", "15:00"], ["Free from 16:00", "16:00", "18:00"], ["Free evening", "19:00", "22:00"]]);
    // Within one part of the day: that part's name; across two or more: when it starts.
    const one = (start: string, end: string) => (dayLines({ ...b, activities: [{ id: "z", name: "Z", day: "2026-11-04", start, end }] })
      .filter((x) => x.type === "slot" && (x as any).time === end)[0] as { text: string } | undefined)?.text;
    expect(one("09:00", "13:00")).toBe("Free from 13:00"); // 13:00-22:00
    expect(one("09:00", "18:05")).toBe("Free evening"); // 18:05-22:00
    expect(freeText(13 * 60, 16 * 60 + 30)).toBe("Free afternoon");
    expect(freeText(9 * 60, 11 * 60 + 30)).toBe("Free morning");
    expect(freeText(11 * 60 + 45, 22 * 60)).toBe("Free from 11:45");
    expect((day("Thu").find((x) => x.type === "slot") as { text: string }).text).toBe("Free day");
  });
});

describe("free time never covers something still going on", () => {
  const rows = [{ id: "ams", type: "stop", seq: 0, place: "Amsterdam", nights: 2 }] as any;
  /** The free time of the middle day (no arrival, no departure). */
  const free = (activities: Array<{ start: string; end: string }>) => {
    const lines = dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: { name: "Hotel Zuid" },
      activities: activities.map((a, i) => ({ id: `a${i}`, name: `Plan ${i}`, day: "2026-11-04", status: "set", ...a })) as any });
    const days = lines.flatMap((l, i) => (l.type === "day" ? [i] : []));
    return lines.slice(days[1], days[2]).flatMap((l) => (l.type === "slot" ? [`${l.time}-${l.until}`] : []));
  };

  it("a short plan inside a longer one: free only once the longer one ends", () => {
    expect(free([{ start: "12:30", end: "16:30" }, { start: "13:00", end: "13:15" }])).toEqual(["09:00-12:30", "16:30-22:00"]);
    expect(free([{ start: "10:00", end: "17:00" }, { start: "10:30", end: "11:00" }, { start: "15:00", end: "15:30" }])).toEqual(["17:00-22:00"]);
  });

  it("a break in a day-long tour shows when someone says so: the tour in two parts, or the break as its own item", () => {
    expect(free([{ start: "09:00", end: "13:00" }, { start: "15:00", end: "18:00" }])).toEqual(["13:00-15:00", "18:00-22:00"]);
    const lines = dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: { name: "Hotel Zuid" }, activities: [
      { id: "tour", name: "Bus tour", day: "2026-11-04", start: "09:00", end: "18:00" },
      { id: "break", name: "Free time in the old town", day: "2026-11-04", start: "13:00", end: "15:00" },
    ] as any });
    expect(lines).toContainEqual(expect.objectContaining({ type: "activity", title: "Free time in the old town", time: "13:00", end: "15:00" }));
  });

  it("a plan that runs past midnight leaves no free time after it", () => {
    expect(free([{ start: "20:00", end: "01:00" }])).toEqual(["09:00-20:00"]);
    expect(free([{ start: "19:00", end: "00:00" }])).toEqual(["09:00-19:00"]);
    expect(free([{ start: "18:00", end: "02:00" }, { start: "19:00", end: "19:15" }])).toEqual(["09:00-18:00"]);
  });

  it("a plan with no end of its own shows the end it really has, past midnight too", () => {
    const show = dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: null, activities: [{ id: "s", name: "Show", day: "2026-11-04", start: "22:00", end: null, duration_min: 240 }] as any })
      .find((l) => l.type === "activity");
    expect(show).toMatchObject({ time: "22:00", end: "02:00" });
  });

  it("plans one after another, and an early one, keep their free time as before", () => {
    expect(free([{ start: "06:00", end: "07:00" }, { start: "12:00", end: "13:00" }])).toEqual(["07:00-12:00", "13:00-22:00"]);
  });
});

describe("travel lines between things that have a place", () => {
  const rows = [
    row({ id: "s", type: "start", seq: 1, depart_at: "2026-11-03" }),
    row({ id: "l0", type: "leg", seq: 2, mode: "fly", depart_at: "2026-11-03T08:00", arrive_at: "2026-11-03T10:00" }),
    row({ id: "ams", type: "stop", seq: 3, place: "Amsterdam", nights: 2 }),
    row({ id: "l1", type: "leg", seq: 4, mode: "train", depart_at: "2026-11-05T14:00", arrive_at: "2026-11-05T17:00" }),
    row({ id: "e", type: "end", seq: 5, arrive_at: "2026-11-05" }),
  ];
  const b = { stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05" };
  const stay = { name: "Hotel Zuid", lat: 52.355, lng: 4.89 };
  const near = (lat: number) => ({ lat, lng: 4.89 });
  it("draws a line from the arrival to the stay, between activities and back to the stay; none next to a place with no point", () => {
    const ls = dayLines({ ...b, stay, arrival: { lat: 52.379, lng: 4.9 }, activities: [
      { id: "a", name: "A", day: "2026-11-04", start: "10:00", end: "11:00", ...near(52.357) },
      { id: "b", name: "B", day: "2026-11-04", start: "11:30", end: "12:30", ...near(52.37) },
      { id: "c", name: "C", day: "2026-11-04", start: "14:00", end: "15:00" },
    ] });
    const kinds = ls.map((x) => (x.type === "activity" ? x.id : x.type === "point" ? x.text : x.type));
    const i = kinds.indexOf("Arrive in Amsterdam");
    expect(kinds.slice(i, i + 3)).toEqual(["Arrive in Amsterdam", "move", "Check in, Hotel Zuid"]);
    const a = kinds.indexOf("a");
    expect(kinds[a - 1]).toBe("move"); // from the stay in the morning
    expect(kinds.slice(a, a + 3)).toEqual(["a", "move", "b"]);
    const c = kinds.indexOf("c");
    expect(kinds[c - 1]).not.toBe("move");
    expect(kinds[c + 1]).not.toBe("move");
    const walk = ls.find((x) => x.type === "move") as { text: string };
    expect(walk.text).toMatch(/^(Walk · \d+ min|Cab · ~\d+ min \(estimate\))$/);
  });
});

describe("a tight change between two things the person placed", () => {
  it("after a short thing inside a longer one, the way is measured from the short one's own end; still tight while the longer one runs", () => {
    const rows = [{ id: "ams", type: "stop", seq: 0, place: "Amsterdam", nights: 2 }] as any;
    const at = (start: string) => dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: null, activities: [
      { id: "a", name: "Function", day: "2026-11-04", start: "12:30", end: "16:30", lat: 52.36, lng: 4.88 },
      { id: "b", name: "Check-in", day: "2026-11-04", start: "13:00", end: "13:15", lat: 52.3, lng: 4.7 },
      { id: "c", name: "Tea", day: "2026-11-04", start, end: "18:00", lat: 52.36, lng: 4.88 },
    ] as any }).filter((l) => l.type === "move").at(-1) as { text: string };
    expect(at("16:40").text).not.toContain("tight");
    expect(at("15:30").text).toContain("tight");
  });

  it("keeps them where they are and says the way between is tight", () => {
    const rows = [
      row({ id: "s", type: "start", seq: 1, depart_at: "2026-11-03" }),
      row({ id: "l0", type: "leg", seq: 2, mode: "fly", depart_at: "2026-11-03T08:00", arrive_at: "2026-11-03T10:00" }),
      row({ id: "ams", type: "stop", seq: 3, place: "Amsterdam", nights: 2 }),
      row({ id: "l1", type: "leg", seq: 4, mode: "train", depart_at: "2026-11-05T14:00", arrive_at: "2026-11-05T17:00" }),
      row({ id: "e", type: "end", seq: 5, arrive_at: "2026-11-05" }),
    ];
    const ls = dayLines({ stopId: "ams", rows, tripStart: "2026-11-03", tripEnd: "2026-11-05", stay: null, activities: [
      { id: "a", name: "A", day: "2026-11-04", start: "10:00", end: "11:00", lat: 52.36, lng: 4.9, status: "kept" },
      { id: "b", name: "B", day: "2026-11-04", start: "11:00", end: "12:00", lat: 52.4, lng: 4.9, status: "kept" },
      { id: "c", name: "C", day: "2026-11-04", start: "13:00", end: "14:00", lat: 52.401, lng: 4.9, status: "kept" },
    ] });
    const moves = ls.filter((x) => x.type === "move") as { text: string }[];
    expect(moves[0].text).toMatch(/^Cab · ~\d+ min \(estimate\) · tight$/);
    expect(moves[1].text.endsWith("tight")).toBe(false);
  });
});
