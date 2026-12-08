// The first plan's start is read on the household's clock (India), not the server's: a prod host on UTC at 11:00Z is already
// 16:30 in India, past the 16:00 cutoff, so the first plan starts tomorrow; at 09:00Z (14:30 IST) it starts with tonight's dinner.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { householdClock, todayStr } from "../dates";
import { firstPlanDay, firstPlanStart } from "./setup";

describe("the household's clock on a UTC server", () => {
  // Bun runs every file in one process: put the zone back by name (deleting TZ would leave UTC in place for later files).
  const was = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  beforeAll(() => { process.env.TZ = "UTC"; });
  afterAll(() => { process.env.TZ = was; });

  it("the server clock really is UTC here", () => {
    expect(new Date("2026-12-08T11:00:00Z").getHours()).toBe(11);
  });

  it("11:00Z is 16:30 in India: the first plan starts tomorrow, the whole day", () => {
    expect(firstPlanStart(new Date("2026-12-08T11:00:00Z"))).toEqual({ day: "2026-12-09", fromDinner: false });
  });

  it("09:00Z is 14:30 in India: the first plan starts with tonight's dinner", () => {
    expect(firstPlanStart(new Date("2026-12-08T09:00:00Z"))).toEqual({ day: "2026-12-08", fromDinner: true });
  });

  it("the date is India's too: 20:00Z is already tomorrow there", () => {
    const at = new Date("2026-12-08T20:00:00Z"); // 01:30 IST on the 9th
    expect(todayStr(householdClock(at))).toBe("2026-12-09");
    expect(firstPlanStart(at)).toEqual({ day: "2026-12-09", fromDinner: true });
    expect(firstPlanDay(at)).toBe("2026-12-09"); // before 6 am there: a quick plan starts today
  });
});
