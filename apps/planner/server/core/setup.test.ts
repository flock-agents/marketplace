// The setup status on the new core: the meals round is one question (who cooks, the cook and the children are not asked since
// 5.6.1-beta.6: shortSetup.test.ts); then the confirms and the first plan.
import { describe, expect, it } from "bun:test";
import { ASSISTANT, emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { openSetupQuestions, setupStatus, unnamedChild, type StatusInput } from "./setup";
import { applyChanges } from "./edits";
import { setupFocus } from "../setupFocus";
import { WHY } from "../setupQuestions";

const NOW = new Date("2026-12-01T10:00:00");
const input = (stored: Stored, facts: Partial<StatusInput["facts"]> = {}): StatusInput => ({
  stored, facts: { people: [{ name: "Asha", child: false }, { name: "Ravi", child: false }], cookName: null, hasCook: false, ...facts },
  apps: { named: [], connected: [] }, now: NOW });
const stored = (answered: string[] = [], cooks: Stored["household"]["routine"]["cooks"] = []): Stored => {
  const h = emptyHousehold();
  // "apps" answered: a home from before 5.6.1-beta.6, when the grocery apps were asked first; it changes nothing now.
  return { household: { ...h, routine: { ...h.routine, cooks } }, setup: { ...emptySetup(), answered: ["apps", ...answered] } };
};

describe("setup status", () => {
  it("the meals round is one question; then the confirms; then the first plan, from today (before 16:00), 3 days", () => {
    const pre: string[] = [];
    const meals = setupStatus(input(stored(pre)));
    expect(meals.step).toMatchObject({ do: "ask", ask: "what they usually eat for breakfast, lunch and dinner, with what they had in the last few days as examples (one voice note is easiest for them)" });
    const confirms = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner"])));
    expect(confirms.step).toEqual({ do: "confirm", asks: [{ text: "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?", why: WHY.special }] });
    const ready = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner", "special"])));
    expect(ready.step).toEqual({ do: "first_plan", from: "2026-12-01", days: 3 });
    // From 16:00 on the first plan starts tomorrow.
    const late = setupStatus({ ...input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner", "special"])), now: new Date("2026-12-01T16:00:00") });
    expect(late.step).toEqual({ do: "first_plan", from: "2026-12-02", days: 3 });
  });

  it("after the 3-day first plan setup is done, nothing is asked and nothing says setup is unfinished; an answer to the plan with nothing left to send tells how it works (the grocery apps were asked first)", () => {
    const after = (setup: Partial<Stored["setup"]>, planned = ["2026-12-02", "2026-12-03", "2026-12-04"]): StatusInput => ({ ...input(stored()), planned,
      stored: { ...stored(), setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" }, ...setup } } });
    const waiting = setupStatus(after({}));
    expect(waiting.step).toEqual({ do: "after_plan" });
    // Done the moment the plan went (owner, 18 Dec), with nothing told yet.
    expect(waiting.stage).toBe("done");
    expect(waiting.tellsHow).toBeUndefined();
    const f = setupFocus(waiting);
    expect(f.done).toBe(true);
    expect(f.act_now).toBeUndefined();
    // Whether it looks right went with the plan; the Butler asks nothing more, and is never told setup is unfinished.
    expect(f.focus).toContain("there is nothing more to ask");
    expect(f.focus).toContain("Never call planner_plan for the rest of the week.");
    expect(f.focus).toContain("Anything else is ordinary chat");
    expect(f.focus).not.toMatch(/not finished|unfinished|Waiting for their reply/i);
    // Any answer to the plan, with nothing more to send: told how it works.
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z" })).step).toEqual({ do: "done" });
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z" })).tellsHow).toBe(true);
    const week = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"];
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z", settledAt: "2026-12-01T12:00:00Z", answered: ["apps"] }, week)).step).toEqual({ do: "done" });
    // An OK with the grocery question never asked: it goes with that reply (groceryAfterPlan.test.ts), before how it works.
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z", settledAt: "2026-12-01T12:00:00Z" }, week)).step).toEqual({ do: "grocery_apps" });
    // A status built without the plan rows is the same.
    expect(setupStatus({ ...after({ feedbackAt: "2026-12-01T11:00:00Z" }), planned: undefined }).step).toEqual({ do: "done" });
  });

  it("after the first plan, a question of the planner's that is still open is never put to them as setup (a tell's confirm asks it, as in a finished home)", () => {
    const s = setupStatus({ ...input(stored()), stored: { ...stored(), setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" },
      questions: [{ text: "Is Ravi home on Sundays?", at: "2026-12-01T09:00:00Z" }] } } });
    expect(s.step).toEqual({ do: "after_plan" });
    expect(setupFocus(s).focus).not.toContain("Is Ravi home on Sundays?");
  });

  it("a day with none of the family's meals on it (the cook's Mon to Sat lunch and dinner) is not left to plan: setup is done (the grocery question answered)", () => {
    const MON_TO_SAT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const st = stored();
    const routine = { ...st.household.routine, meals: [{ name: "Lunch", weekdays: MON_TO_SAT }, { name: "Dinner", weekdays: MON_TO_SAT }] };
    const s = setupStatus({ ...input(st), planned: ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-07", "2026-12-08"],
      stored: { household: { ...st.household, routine }, setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" }, feedbackAt: "2026-12-01T11:00:00Z", settledAt: "2026-12-01T12:00:00Z", answered: ["apps"] } } });
    expect(s.step).toEqual({ do: "done" });
  });

  describe("usable and share_with", () => {
    const node = (id: string, name: string, extra: Partial<Stored["household"]["tree"][number]> = {}) =>
      ({ id, kind: "person" as const, name, about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
    const house = (cooks: Stored["household"]["routine"]["cooks"] = []): Stored => {
      const h = emptyHousehold();
      return { household: { ...h, routine: { ...h.routine, cooks }, tree: [...h.tree,
        node("tara", "Tara"), node("cook", "Sunita"), node("wife", "Lata"), node("friend", "Mahesh", { presence: { usuallyHome: false } }),
        node("father", "Ramesh"), node("me", "Manish Rao")] },
      setup: { ...emptySetup(), chat: [{ who: "Manish", text: "hi" }, { who: ASSISTANT, text: "hello" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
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
      expect(s.share_with![0]).toEqual({ name: "Lata", relation: "wife" });
      expect(s.share_with).toEqual([{ name: "Lata", relation: "wife" }, { name: "Ramesh", relation: "father" }]);
    });

    it("feedback given and moved on, never a 'looks good': usable, with the spouse", () => {
      const st = house();
      const s = setupFocus(setupStatus({ ...at(st, null), stored: { ...st, setup: { ...st.setup, settledAt: null, feedbackAt: "2026-12-01T11:00:00Z" } } }));
      expect(s.usable).toBe(true);
      expect(s.share_with![0]).toEqual({ name: "Lata", relation: "wife" });
    });

    it("a child is never listed", () => {
      const names = (setupStatus(at(house(), "2026-12-01T12:00:00Z")).shareWith ?? []).map((p) => p.name);
      expect(names).not.toContain("Tara");
    });

    it("the owner's node is out when chat.who is Manish, and when Flock names the person", () => {
      const st = house();
      const names = (p?: string) => (setupStatus({ ...at(st, "2026-12-01T12:00:00Z"), person: p }).shareWith ?? []).map((x) => x.name);
      expect(names()).not.toContain("Manish Rao");
      const other = { ...st, setup: { ...st.setup, chat: [{ who: "Lata", text: "hi" }] } };
      expect(setupStatus({ ...at(other, "2026-12-01T12:00:00Z"), person: "Lata" }).shareWith!.map((x) => x.name)).not.toContain("Lata");
    });

    it("only adult relation ids are offered: slug ids give []", () => {
      const st: Stored = { household: { ...emptyHousehold(), tree: [...emptyHousehold().tree, node("tara", "Tara"), node("lata", "Lata"), node("manish", "Manish")] }, setup: { ...emptySetup(), chat: [{ who: "Manish", text: "hi" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
      expect(setupStatus(at(st, "2026-12-01T12:00:00Z")).shareWith).toEqual([]);
    });

    it("a one-person household: an empty list", () => {
      const st: Stored = { household: { ...emptyHousehold(), tree: [...emptyHousehold().tree, node("me", "Manish")] }, setup: { ...emptySetup(), chat: [{ who: "Manish", text: "hi" }], firstPlan: { from: "2026-12-02", to: "2026-12-04" } } };
      const s = setupFocus(setupStatus(at(st, "2026-12-01T12:00:00Z")));
      expect(s.usable).toBe(true);
      expect(s.share_with).toEqual([]);
    });
  });
});

describe("a child known only by a description (owner, 7 Dec)", () => {
  const withChild = (name: string, answered: string[] = []): Stored => {
    const st = stored(answered);
    return { ...st, household: { ...st.household, tree: [...st.household.tree,
      { id: "toddler", kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] }] } };
  };

  it("their name is asked once, in the next round, and handed out", () => {
    const s = setupStatus(input(withChild("my toddler")));
    expect(s.step.do === "ask" && s.step.ids).toContain("childName");
    expect(s.gaps.find((g) => g.id === "childName")!.ask).toBe("What's your toddler's name?");
    expect(s.handOut).toContain("childName");
  });

  it("merged into the meals round's one question", () => {
    const s = setupStatus(input(withChild("the kid")));
    expect(s.step).toMatchObject({ do: "ask", ask: "what they usually eat for breakfast, lunch and dinner, with what they had in the last few days as examples (one voice note is easiest for them); and what's the kid's name?" });
  });

  it("asked with the confirms when no round is left", () => {
    const s = setupStatus(input(withChild("toddler", ["familyBreakfast", "familyLunch", "familyDinner"])));
    expect(s.step).toEqual({ do: "confirm", asks: [{ text: "What's your toddler's name?", why: WHY.childName }, { text: "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?", why: WHY.special }] });
  });

  it("not asked once named, or once closed; the read sees it as an open question", () => {
    expect(setupStatus(input(withChild("Aarav"))).gaps.map((g) => g.id)).not.toContain("childName");
    expect(setupStatus(input(withChild("my toddler", ["childName"]))).gaps.map((g) => g.id)).not.toContain("childName");
    expect(openSetupQuestions(withChild("my toddler")).find((q) => q.id === "childName")!.ask).toContain("id toddler");
  });

  it("the answer renames the node, its id kept", () => {
    const st = withChild("my toddler");
    const h = applyChanges(st.household, { tree: { upsert: [{ id: "toddler", name: "Aarav" }] } }, "2026-12-07");
    expect(h.tree.filter((n) => n.kind === "person")).toMatchObject([{ id: "toddler", name: "Aarav" }]);
    expect(unnamedChild({ ...st, household: h })).toBeNull();
  });
});
