// The family's words about how the plan should feel, as the profile read gives them (score/setupStyle.ts, design 07): checked
// into profile changes; anything out of shape left out; nothing said, nothing changes.
import { describe, expect, it } from "bun:test";
import type { Slot } from "../slotStore";
import { styleSaid } from "./feedback";
import { COOK_MINUTES_MAX } from "./profile";
import { readPlanStyle } from "./setupStyle";

const slot = (name: string, order: number): Slot => ({ id: name, name, kind: "main", addon_of: null, usual_people: [], days: [], skip_days: [], order, active: true, extras: false, templates: null });
const SLOTS = [slot("Breakfast", 10), slot("Lunch", 30), slot("Dinner", 50)];
const PEOPLE = ["Shiva", "Gowri Shankar"];

describe("plan_style from the family's words", () => {
  it("variety by meal, special days, effort and planned leftovers become profile changes with their words", () => {
    expect(readPlanStyle({ variety: [{ meal: "dinner", place: "high", quote: "dinner is usually variety" }], special_days: [{ day: "Fri", quote: "Fridays something nice" }],
      effort: { level: "simple", quote: "we keep it simple on weekdays" }, leftovers: [{ dish: "Dal", slot: "dinner", quote: "extra dal at night for tomorrow's lunch" }] }, SLOTS, PEOPLE)).toEqual([
      { change: "variety_place", meal: "dinner", place: "high", quote: "dinner is usually variety" },
      { change: "special_day", day: "Fri", quote: "Fridays something nice" },
      { change: "too_much_work", quote: "we keep it simple on weekdays" },
      { change: "make_extra", dish: "Dal", slot: "Dinner", meal: "dinner", quote: "extra dal at night for tomorrow's lunch" }]);
    expect(readPlanStyle({ effort: { level: "elaborate", quote: "we love cooking" } }, SLOTS, PEOPLE)).toEqual([{ change: "happy_to_cook_more", quote: "we love cooking" }]);
  });
  it("cooking times: a number said, kept within bounds; else quick or long; said back plainly", () => {
    const s = readPlanStyle({ cook_time: [{ dish: "Pasta", minutes: 15, quote: "pasta is 15 minutes" }, { dish: "Rajma", speed: "long", quote: "rajma takes long" },
      { dish: "Biryani", minutes: 600, quote: "biryani takes all day" }, { dish: "Maggi", speed: "quick", quote: "maggi is quick" }] }, SLOTS, PEOPLE);
    expect(s.map((c) => [c.change, c.dish, c.minutes])).toEqual([["cook_time", "Pasta", 15], ["cook_time", "Rajma", 60], ["cook_time", "Biryani", COOK_MINUTES_MAX], ["cook_time", "Maggi", 15]]);
    expect(s.map(styleSaid)).toEqual(["Noted: pasta takes about 15 minutes", "Noted: rajma takes about an hour", "Noted: biryani takes about 4 hours", "Noted: maggi takes about 15 minutes"]);
  });
  it("leaves out what is out of shape: an unknown meal, place or day, a meal the house does not have, a time with no number or speed", () => {
    expect(readPlanStyle({ variety: [{ meal: "brunch", place: "high" }, { meal: "dinner", place: "wild" }], special_days: [{ day: "Friday" }], effort: { level: "medium" },
      leftovers: [{ dish: "Dal", slot: "Midnight feast" }, { slot: "Dinner" }], cook_time: [{ dish: "Poha" }, { minutes: 10 }] }, SLOTS, PEOPLE)).toEqual([]);
  });
  it("nothing said: nothing changes (the defaults stand)", () => {
    expect(readPlanStyle(undefined, SLOTS, PEOPLE)).toEqual([]);
    expect(readPlanStyle({}, SLOTS, PEOPLE)).toEqual([]);
  });
});
