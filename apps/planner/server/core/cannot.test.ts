// A request for something the Meal Planner does not have (owner, 15 Dec: a request it could not meet was saved as a routine word
// and answered "The plan already fits that."): nothing is saved and tell tells the Butler to say it plainly. Nutrition numbers
// are the planner's own since 5.7.0 (owner, 15 Dec): a wish for them is tracking, never "cannot".
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { READ_SYSTEM } from "./read";
import { CANNOT_SAY } from "./routes";

const NOW = () => new Date("2026-12-07T10:00:00");

describe("a request the Meal Planner cannot meet", () => {
  it("is passed to the Butler with what to say, and nothing of it is saved", async () => {
    const k = await boot({ model: fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: false, cannot: ["a table booking"] }] }), now: NOW });
    const before = JSON.stringify(k.planner.week.households.load().household.routine);
    const r = await tellAndUpdate(k, { lines: [{ text: "Book us a table for dinner", who: "Abhishek" }] });
    expect(r.cannot).toEqual(["a table booking"]);
    expect(r.cannot_say).toBe(CANNOT_SAY);
    expect(r.plan_update ?? null).toBeNull();
    expect(JSON.stringify(k.planner.week.households.load().household.routine)).toBe(before);
  });

  it("the read prompt names what the planner lacks, reads a wish for nutrition numbers as tracking and keeps a food wish a need", () => {
    expect(READ_SYSTEM).toContain("\"cannot\"");
    expect(READ_SYSTEM).not.toContain("no nutrition figures");
    expect(READ_SYSTEM).toContain("\"give nutrition info for each meal\" is tracking for the family (nutrition.track true)");
    expect(READ_SYSTEM).toContain("\"focus on protein\"");
    expect(CANNOT_SAY).toContain("Never say it is saved, done or coming");
  });
});
