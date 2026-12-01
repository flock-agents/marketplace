// The Butler's menu of what it can help with comes from the apps' own manifests (agentInterface.offer { label, order }):
// the meals first, the calendar second, a holiday third.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const offerOf = (app: string): { label: string; order: number } =>
  JSON.parse(readFileSync(join(import.meta.dir, "..", "apps", app, "flock.app.json"), "utf8")).agentInterface?.offer;

describe("the apps' menu offers", () => {
  it("planner, family-calendar and itinerary each offer one line, in this order", () => {
    expect(offerOf("planner")).toEqual({ label: "Planning the week's meals and groceries", order: 1 });
    expect(offerOf("family-calendar")).toEqual({ label: "Reminders for the kids' school and activities", order: 2 });
    expect(offerOf("itinerary")).toEqual({ label: "Planning a family holiday", order: 3 });
  });
});
