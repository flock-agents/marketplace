// The calendar's three routines start at its first real event: one saved, not a sample, not cancelled.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "./testkit";
import { wantedStarts } from "./starts";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const ALL = ["due-reminders", "plan-prep", "trip-offer"] as const;
const rules = (k: Awaited<ReturnType<typeof boot>>) => wantedStarts({ sqlite: k.cal.kit.sqlite });

describe("wantedStarts", () => {
  it("is false for all three while the calendar holds only its samples", async () => {
    const k = await boot({ seed: true });
    expect(rules(k)).toEqual({ "due-reminders": false, "plan-prep": false, "trip-offer": false });
  });

  it("is true for all three once one real event is saved", async () => {
    const k = await boot({ seed: true });
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    expect(rules(k)).toEqual({ "due-reminders": true, "plan-prep": true, "trip-offer": true });
  });

  it("is false when the only event is cancelled", async () => {
    const k = await boot();
    await k.op("add_events", { events: [{ title: "Swimming", who: "Mira", weekdays: ["Tue"], start_time: "17:00" }] });
    k.cal.kit.sqlite.query("UPDATE events SET status = 'cancelled'").run();
    expect(rules(k)).toEqual({ "due-reminders": false, "plan-prep": false, "trip-offer": false });
  });
});

describe("startsWhen in the manifest", () => {
  it("is declared on all three routines, in the same words", () => {
    for (const id of ALL) {
      const r = manifest.routines.find((x: { id: string }) => x.id === id);
      expect(r.startsWhen, id).toBe("Starts once your first event is on the calendar");
    }
    expect(manifest.minFlockVersion).toBe("0.29.0");
  });
});
