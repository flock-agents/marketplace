// The Butler's menu of what it can help with comes from the apps' own manifests (agentInterface.offer { label, order, tip?,
// tipSolo?, when? }): the meals first, the calendar second, a holiday third. `tip` is the line Flock's guide says word for word
// to offer the app (its "family jobs" tip, one job at a time), led by what it does for them; `tipSolo` the same line for someone
// who lives alone (owner 2026-12-18: never "your family" to them); `when: "kids"` only for a home with children.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const offerOf = (app: string): { label: string; order: number; tip?: string; tipSolo?: string; when?: string } =>
  JSON.parse(readFileSync(join(import.meta.dir, "..", "apps", app, "flock.app.json"), "utf8")).agentInterface?.offer;

describe("the apps' menu offers", () => {
  it("planner, family-calendar and trip-planner each offer one line, in this order; itinerary offers none (trip-planner owns the holiday)", () => {
    expect(offerOf("planner")).toMatchObject({ label: "Planning the week's meals and groceries", order: 1 });
    expect(offerOf("family-calendar")).toMatchObject({ label: "Reminders for the kids' school and activities", order: 2 });
    expect(offerOf("itinerary")).toBeUndefined();
    expect(offerOf("trip-planner")).toMatchObject({ label: "Planning a family holiday", order: 3 });
  });

  it("each family job's tip, word for word, led by the benefit; the calendar's only for a home with children", () => {
    expect(offerOf("planner")).toEqual({ label: "Planning the week's meals and groceries", order: 1,
      tip: "Btw, I can plan your week's meals from what your family already eats, with the grocery list ready. Want that?",
      tipSolo: "Btw, I can plan your week's meals from what you already eat, with the grocery list ready. Want that?" });
    expect(offerOf("family-calendar")).toEqual({ label: "Reminders for the kids' school and activities", order: 2,
      labelNoKids: "Reminders and important updates from your email",
      tip: "Btw, connect your email and I'll keep adding school dates and family updates to the Family Calendar. You can switch it off any time. Want that?",
      tipNoKids: "Btw, connect your email and I'll keep adding family updates to the Family Calendar. You can switch it off any time. Want that?", when: "kids" });
    expect(offerOf("trip-planner")).toEqual({ label: "Planning a family holiday", order: 3,
      tip: "Btw, tell me where and when your next trip is, and I'll line up travel and stay options." });
    for (const app of ["planner", "family-calendar", "trip-planner"]) {
      for (const tip of [offerOf(app).tip!, offerOf(app).tipSolo].filter((t): t is string => !!t)) {
        expect(tip).not.toMatch(/set ?up|install|\bapp\b/i);
        expect(tip).not.toContain("\u2014");
        expect(tip.length).toBeLessThanOrEqual(400);
      }
      // A solo wording never speaks of a family or "we".
      if (offerOf(app).tipSolo) expect(offerOf(app).tipSolo).not.toMatch(/\bfamily\b|\bwe\b|\byour family\b/i);
    }
  });
});
