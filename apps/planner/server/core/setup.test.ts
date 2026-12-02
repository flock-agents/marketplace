// The setup status on the new core: who does the cooking first when the household facts name no cook; a paid cook named in the
// chat brings the cook's questions; the meals round is one question; then the confirms and the first plan.
import { describe, expect, it } from "bun:test";
import { emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";
import { setupFocus } from "../setupFocus";

const NOW = new Date("2026-12-01T10:00:00");
const input = (stored: Stored, facts: Partial<StatusInput["facts"]> = {}): StatusInput => ({
  stored, facts: { people: [{ name: "Asha", child: false }, { name: "Ravi", child: false }], cookName: null, hasCook: false, ...facts },
  planned: [], apps: { named: [], connected: [] }, now: NOW });
const stored = (answered: string[] = [], cooks: Stored["household"]["routine"]["cooks"] = []): Stored => {
  const h = emptyHousehold();
  return { household: { ...h, routine: { ...h.routine, cooks } }, setup: { ...emptySetup(), answered } };
};

describe("setup status", () => {
  it("no cook in the facts: who does the cooking is asked first", () => {
    const s = setupStatus(input(stored()));
    expect(s.step).toEqual({ do: "ask", ids: ["whoCooks"] });
  });

  it("a paid cook named in the chat: her meals and time are asked next, with her name", () => {
    const s = setupStatus(input(stored(["whoCooks"], [{ cook: "Sunita", days: "Mon to Sat", meals: [], paid: true }])));
    expect(s.step.do).toBe("ask");
    expect(s.gaps.map((g) => g.id)).toContain("cook");
    expect(s.gaps.find((g) => g.id === "cook")!.ask).toContain("Sunita");
  });

  it("the family cooks themselves: who cooks and who takes care of it are not asked again", () => {
    const s = setupStatus(input(stored(["whoCooks"])));
    expect(s.gaps.map((g) => g.id)).not.toContain("otherDays");
    expect(s.gaps.map((g) => g.id)).not.toContain("roles");
  });

  it("the meals round is one question; then the confirms; then the first plan, tomorrow, 3 days", () => {
    const pre = ["whoCooks", "lunchWhere", "childSame"];
    const meals = setupStatus(input(stored(pre)));
    expect(meals.step).toMatchObject({ do: "ask", ask: "What do you generally eat for breakfast, lunch and dinner? Recall what you had in the last few days too." });
    const confirms = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner"])));
    expect(confirms.step).toEqual({ do: "confirm", asks: [{ text: "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?" }] });
    const ready = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner", "special"])));
    expect(ready.step).toEqual({ do: "first_plan", from: "2026-12-02", days: 3 });
  });

  it("after the first plan: the rest of the week waits until they are happy with it, then comes with tell, never a plan call", () => {
    const after = (setup: Partial<Stored["setup"]>): StatusInput => ({ ...input(stored()), planned: ["2026-12-02", "2026-12-03", "2026-12-04"],
      stored: { ...stored(), setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" }, feedbackAt: "2026-12-01T11:00:00Z", ...setup } } });
    expect(setupStatus(after({})).step.do).toBe("ask_feedback");
    expect(setupStatus(after({ settledAt: "2026-12-01T12:00:00Z" })).step).toEqual({ do: "plan_rest", from: "2026-12-05", days: 4 });
    expect(setupFocus(setupStatus(after({ settledAt: "2026-12-01T12:00:00Z" }))).focus).toContain("Never call planner_plan for the rest of the week.");
  });
});
