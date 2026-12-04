// The setup status on the new core: who does the cooking first when the household facts name no cook; a paid cook named in the
// chat brings the cook's questions; the meals round is one question; then the confirms and the first plan.
import { describe, expect, it } from "bun:test";
import { ASSISTANT, emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { setupStatus, type StatusInput } from "./setup";
import { applyChanges } from "./edits";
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

  it("\"we have a cook\", nothing more yet: the read's visit with no meals starts the cooking round", () => {
    const st = stored(["whoCooks"]);
    const household = applyChanges(st.household, { routine: { cooks: { upsert: [{ cook: "the cook", paid: true, meals: [] }] } } }, "2026-12-01");
    expect(household.routine.cooks).toHaveLength(1);
    const s = setupStatus(input({ ...st, household }));
    expect(s.step.do).toBe("ask");
    expect(s.step.do === "ask" && s.step.ids).toContain("cook");
    expect(s.known.join(" ")).not.toContain("undefined");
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

  it("a day with none of the family's meals on it (the cook's Mon to Sat lunch and dinner) is not left to plan: the grocery apps come next", () => {
    const MON_TO_SAT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const st = stored();
    const routine = { ...st.household.routine, meals: [{ name: "Lunch", weekdays: MON_TO_SAT }, { name: "Dinner", weekdays: MON_TO_SAT }] };
    const s = setupStatus({ ...input(st), planned: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-07", "2026-12-08"],
      stored: { household: { ...st.household, routine }, setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" }, feedbackAt: "2026-12-01T11:00:00Z", settledAt: "2026-12-01T12:00:00Z" } } });
    expect(s.step).toEqual({ do: "grocery_apps" });
  });

  describe("usable and share_with", () => {
    const node = (id: string, name: string, extra: Partial<Stored["household"]["tree"][number]> = {}) =>
      ({ id, kind: "person" as const, name, about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
    const house = (cooks: Stored["household"]["routine"]["cooks"] = []): Stored => {
      const h = emptyHousehold();
      return { household: { ...h, routine: { ...h.routine, cooks }, tree: [...h.tree,
        node("tara", "Tara"), node("cook", "Sunita"), node("wife", "Ankita"), node("friend", "Mahesh", { presence: { usuallyHome: false } }),
        node("father", "Ramesh"), node("me", "Shiva Shankar")] },
      setup: { ...emptySetup(), chat: [{ who: "Shiva", text: "hi" }, { who: ASSISTANT, text: "hello" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
    };
    const at = (st: Stored, settledAt: string | null) => ({ ...input(st), stored: { ...st, setup: { ...st.setup, settledAt } } });

    it("before the first plan is accepted: not usable, no share list", () => {
      const s = setupFocus(setupStatus(at(house(), null)));
      expect(s.usable).toBe(false);
      expect(s.share_with).toBeUndefined();
    });

    it("once settled: usable, spouse first, without the speaker, the cook, a child or someone not usually home", () => {
      const s = setupFocus(setupStatus(at(house([{ cook: "Sunita", days: "Mon to Sat", meals: [], paid: true }]), "2026-12-01T12:00:00Z")));
      expect(s.usable).toBe(true);
      expect(s.share_with![0]).toEqual({ name: "Ankita", relation: "wife" });
      expect(s.share_with).toEqual([{ name: "Ankita", relation: "wife" }, { name: "Ramesh", relation: "father" }]);
    });

    it("feedback given and moved on, never a 'looks good': usable, with the spouse", () => {
      const st = house();
      const s = setupFocus(setupStatus({ ...at(st, null), stored: { ...st, setup: { ...st.setup, settledAt: null, feedbackAt: "2026-12-01T11:00:00Z" } } }));
      expect(s.usable).toBe(true);
      expect(s.share_with![0]).toEqual({ name: "Ankita", relation: "wife" });
    });

    it("a child is never listed", () => {
      const names = (setupStatus(at(house(), "2026-12-01T12:00:00Z")).shareWith ?? []).map((p) => p.name);
      expect(names).not.toContain("Tara");
    });

    it("the owner's node is out when chat.who is Shiva, and when Flock names the person", () => {
      const st = house();
      const names = (p?: string) => (setupStatus({ ...at(st, "2026-12-01T12:00:00Z"), person: p }).shareWith ?? []).map((x) => x.name);
      expect(names()).not.toContain("Shiva Shankar");
      const other = { ...st, setup: { ...st.setup, chat: [{ who: "Ankita", text: "hi" }] } };
      expect(setupStatus({ ...at(other, "2026-12-01T12:00:00Z"), person: "Ankita" }).shareWith!.map((x) => x.name)).not.toContain("Ankita");
    });

    it("only adult relation ids are offered: slug ids give []", () => {
      const st: Stored = { household: { ...emptyHousehold(), tree: [...emptyHousehold().tree, node("tara", "Tara"), node("ankita", "Ankita"), node("shiva", "Shiva")] }, setup: { ...emptySetup(), chat: [{ who: "Shiva", text: "hi" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
      expect(setupStatus(at(st, "2026-12-01T12:00:00Z")).shareWith).toEqual([]);
    });

    it("a one-person household: an empty list", () => {
      const st: Stored = { household: { ...emptyHousehold(), tree: [...emptyHousehold().tree, node("me", "Shiva")] }, setup: { ...emptySetup(), chat: [{ who: "Shiva", text: "hi" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
      const s = setupFocus(setupStatus(at(st, "2026-12-01T12:00:00Z")));
      expect(s.usable).toBe(true);
      expect(s.share_with).toEqual([]);
    });
  });
});
