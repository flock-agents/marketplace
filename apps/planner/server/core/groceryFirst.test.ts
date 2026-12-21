// No grocery step before the first plan (5.6.1-beta.6, owner 17 Dec; it was the setup's first question from 9 Dec): the meals
// question comes first, the planner's grocery question is never sent before the plan, and naming or connecting an app changes
// nothing in the order. Past orders are never read or imported by the Butler during setup: the Meal Planner reads them itself.
import { describe, expect, it } from "bun:test";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";
import { CONNECT_DURING_INTERVIEW, setupFocus } from "../setupFocus";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { GROCERY_DUE } from "../setupFocus";
import { NAMED_ONLY } from "../family";

const NOW = new Date("2026-12-01T10:00:00");
const input = (setup: Partial<Stored["setup"]> = {}, apps: StatusInput["apps"] = { named: [], connected: [] }): StatusInput => ({
  stored: { household: emptyHousehold(), setup: { ...emptySetup(), ...setup } },
  facts: { people: [], cookName: null, hasCook: false }, apps, now: NOW });

describe("no grocery step before the first plan", () => {
  it("the meals question first, whatever the apps; the planner's grocery question is not due", () => {
    for (const apps of [{ named: [], connected: [] }, { named: ["zepto"], connected: [] }, { named: ["zepto"], connected: ["zepto"] }]) {
      const s = setupStatus(input({}, apps));
      expect(s.step).toMatchObject({ do: "ask", ids: ["familyBreakfast", "familyLunch", "familyDinner"] });
      expect(s.groceryDue).toBeUndefined();
      expect(setupFocus(s).act_now).toBeUndefined();
    }
  });

  it("a tell before the plan never carries the grocery question, nor keeps it as asked", async () => {
    const k = await boot({ model: fakeModel({ read: [{ touches: [], answered: [], saved: [], plan_ok: false }] }), now: () => NOW });
    expect(JSON.stringify(await k.op("status"))).not.toContain("question_asked");
    const r = await k.op("tell", { lines: [{ who: "Asha", text: "we usually have poha in the morning" }] });
    expect(String(r.focus)).not.toContain(GROCERY_DUE);
    expect(k.planner.week.households.load().setup.grocery?.askedAt ?? null).toBeNull();
  });

  // After the plan it comes with their OK, a change, or the next morning when the plan had no reply (groceryAfterPlan.test.ts).
  it("feedback on the first plan that is no OK and changed nothing (a question): no grocery step", () => {
    const s = setupStatus(input({ firstPlan: { from: "2026-12-02", to: "2026-12-08" }, feedbackAt: "2026-12-01T11:00:00Z" }));
    expect(s.step.do).not.toBe("grocery_apps");
    expect(s.groceryDue).toBeUndefined();
  });

  it("every connect focus, during the questions or after them, says a yes connects now and never has the Butler read or import orders", () => {
    const base = setupStatus(input());
    const own = { do: "connect_own" as const, person: "self", name: "Asha", question: { id: "own_account:self", find_out: "whether to connect their own Zepto", why: "w", then: "t" }, app: "zepto" };
    const apps = { do: "connect_apps" as const, apps: ["zepto"] };
    for (const stage of ["asking", "feedback"] as const) for (const step of [own, { ...own, replied: true as const }, { ...own, app: "", name: "" }, apps]) {
      const f = setupFocus({ ...base, stage, step }).focus;
      expect(f).toMatch(/at once|A yes connects now/);
      expect(f).not.toContain("import_order_history");
      expect(f).toMatch(/never read or import its orders here/i);
    }
    expect(CONNECT_DURING_INTERVIEW).not.toContain("import_order_history");
  });
});

describe("any grocery app", () => {
  it("an app the planner does not know is set up by the Flock Assistant, naming the app only", async () => {
    const k = await boot({ now: () => NOW });
    const r = await k.op("set_shopping_apps", { main: "Example Pantry", connected: [] });
    expect(String(r.next)).toContain("set up Example Pantry and connect it");
    expect(String(r.next)).toContain("The family needs to know that you are setting it up and that they sign in when the link comes.");
    expect(String(r.next)).not.toMatch(/zepto|-mcp|connector|skillId/i);
  });

  it("a known app's next is unchanged", async () => {
    const k = await boot({ now: () => NOW });
    const r = await k.op("set_shopping_apps", { main: "Zepto", connected: [] });
    expect(r.next).toBe(NAMED_ONLY);
  });

  it("the connect offer names an unknown app as the family wrote it", () => {
    const s = { ...setupStatus(input()), stage: "feedback" as const, step: { do: "connect_apps" as const, apps: ["examplegreens"], names: { examplegreens: "Example Greens" } } };
    const focus = setupFocus(s).focus;
    expect(focus).toContain("They order groceries on Example Greens, not connected yet.");
    expect(focus).not.toContain("examplegreens");
  });
});
