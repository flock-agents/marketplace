import { describe, expect, test } from "bun:test";
import { dayStart, spanPart } from "../src/pages/dates";

const stay = { date: "2026-12-26", end_date: "2026-12-29", repeat: "none", start_time: "13:00" };
const train = { date: "2026-12-29", end_date: "2026-12-30", repeat: "none", start_time: "15:49" };

describe("an event over several days, day by day", () => {
  test("a stay: its first day, the days between, its last day", () => {
    expect(spanPart(stay, "2026-12-26")).toBe("first");
    expect(spanPart(stay, "2026-12-27")).toBe("middle");
    expect(spanPart(stay, "2026-12-28")).toBe("middle");
    expect(spanPart(stay, "2026-12-29")).toBe("last");
  });
  test("an overnight train: departure day and arrival day", () => {
    expect(spanPart(train, "2026-12-29")).toBe("first");
    expect(spanPart(train, "2026-12-30")).toBe("last");
  });
  test("a later day sits at the top of its day; the first day at its start", () => {
    expect(dayStart(stay, "2026-12-26")).toBe("13:00");
    expect(dayStart(stay, "2026-12-27")).toBe("00:00");
    expect(dayStart(train, "2026-12-30")).toBe("00:00");
  });
  test("a one-day or repeating event is not over several days", () => {
    expect(spanPart({ date: "2026-12-04", end_date: null, repeat: "none" }, "2026-12-04")).toBeNull();
    expect(spanPart({ date: "2026-12-01", end_date: "2026-12-05", repeat: "weekly" }, "2026-12-01")).toBeNull();
    expect(dayStart({ date: "2026-12-04", end_date: null, repeat: "none", start_time: "19:00" }, "2026-12-04")).toBe("19:00");
  });
});
