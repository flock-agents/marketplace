import { describe, expect, test } from "bun:test";
import { changeEvent } from "../src/pages/dates";

// An opened event saves one field at a time: the whole event is checked and sent, as the Add form sends it.
const kept = { id: "e1", title: "Swimming", date: "2026-12-06", end_date: null, repeat: "monthly", monthly_by: "weekday", start_time: "16:30", end_time: "17:30", who: "Diya", location: null, notes: null, reminder_minutes: 30, kind: "event", status: "active" };

describe("one field of an opened event changes", () => {
  test("the rest of the event goes with it, as kept", () => {
    const r = changeEvent(kept, "location", "City pool");
    expect(r).toEqual({ ok: true, row: { title: "Swimming", date: "2026-12-06", end_date: null, repeat: "monthly", monthly_by: "weekday", start_time: "16:30", end_time: "17:30", who: "Diya", location: "City pool", notes: null, reminder_minutes: 30 } });
  });
  test("a typed time is read as the form reads it", () => {
    const r = changeEvent(kept, "start_time", "4 pm");
    expect(r.ok && r.row.start_time).toBe("16:00");
  });
  test("a new start takes the end along, keeping the event's length; then the end moves on its own", () => {
    const later = changeEvent(kept, "start_time", "19:00");
    expect(later.ok && [later.row.start_time, later.row.end_time]).toEqual(["19:00", "20:00"]);
    const longer = later.ok ? changeEvent({ ...kept, ...later.row }, "end_time", "21:30") : later;
    expect(longer.ok && [longer.row.start_time, longer.row.end_time]).toEqual(["19:00", "21:30"]);
  });
  test("a start too late for the end to follow on the same day keeps the end, and says why", () => {
    expect(changeEvent(kept, "start_time", "23:30")).toEqual({ ok: false, errors: { end_time: "Must be after the start" } });
  });
  test("a field that does not fit says why, and nothing is sent", () => {
    expect(changeEvent(kept, "end_time", "4am")).toEqual({ ok: false, errors: { end_time: "Must be after the start" } });
    expect(changeEvent(kept, "title", "")).toEqual({ ok: false, errors: { title: "Required" } });
    expect(changeEvent({ ...kept, repeat: "none" }, "end_date", "2026-12-01")).toEqual({ ok: false, errors: { end_date: "Must be after the first day; leave it empty for one day" } });
  });
});
