// The setup status on the new core: who does the cooking first when the household facts name no cook; a paid cook named in the
// chat brings the cook's questions; the meals round is one question; then the confirms and the first plan.
import { describe, expect, it } from "bun:test";
import { ASSISTANT, emptyHousehold, emptySetup, type Stored } from "./householdStore";
import { openSetupQuestions, setupStatus, unnamedChild, type StatusInput } from "./setup";
import { applyChanges } from "./edits";
import { setupFocus } from "../setupFocus";

const NOW = new Date("2026-12-01T10:00:00");
const input = (stored: Stored, facts: Partial<StatusInput["facts"]> = {}): StatusInput => ({
  stored, facts: { people: [{ name: "Asha", child: false }, { name: "Ravi", child: false }], cookName: null, hasCook: false, ...facts },
  apps: { named: [], connected: [] }, now: NOW });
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

  it("the meals round is one question; then the confirms; then the first plan, from today (before 16:00), the whole week", () => {
    const pre = ["whoCooks", "lunchWhere", "childSame"];
    const meals = setupStatus(input(stored(pre)));
    expect(meals.step).toMatchObject({ do: "ask", ask: "What do you generally eat for breakfast, lunch and dinner? Recall what you had in the last few days too." });
    const confirms = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner"])));
    expect(confirms.step).toEqual({ do: "confirm", asks: [{ text: "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?" }] });
    const ready = setupStatus(input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner", "special"])));
    expect(ready.step).toEqual({ do: "first_plan", from: "2026-12-01", days: 7 });
    // From 16:00 on the first plan starts tomorrow.
    const late = setupStatus({ ...input(stored([...pre, "familyBreakfast", "familyLunch", "familyDinner", "special"])), now: new Date("2026-12-01T16:00:00") });
    expect(late.step).toEqual({ do: "first_plan", from: "2026-12-02", days: 7 });
  });

  it("after the first plan (the whole week): one feedback ask, then the grocery apps; no rest-of-week step", () => {
    const after = (setup: Partial<Stored["setup"]>): StatusInput => ({ ...input(stored()),
      stored: { ...stored(), setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-08" }, ...setup } } });
    expect(setupStatus(after({})).step.do).toBe("ask_feedback");
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z" })).step).toEqual({ do: "grocery_apps" });
    expect(setupStatus(after({ feedbackAt: "2026-12-01T11:00:00Z", settledAt: "2026-12-01T12:00:00Z" })).step).toEqual({ do: "grocery_apps" });
    expect(setupFocus(setupStatus(after({}))).focus).not.toContain("rest of the week");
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

describe("a child known only by a description (owner, 7 Dec)", () => {
  const withChild = (name: string, answered: string[] = ["whoCooks"]): Stored => {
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
    const s = setupStatus(input(withChild("the kid", ["whoCooks", "lunchWhere", "childSame"])));
    expect(s.step).toMatchObject({ do: "ask", ask: "What do you generally eat for breakfast, lunch and dinner? Recall what you had in the last few days too. And what's the kid's name?" });
  });

  it("asked with the confirms when no round is left", () => {
    const s = setupStatus(input(withChild("toddler", ["whoCooks", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner"])));
    expect(s.step).toEqual({ do: "confirm", asks: [{ text: "What's your toddler's name?" }, { text: "Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?" }] });
  });

  it("not asked once named, or once closed; the read sees it as an open question", () => {
    expect(setupStatus(input(withChild("Aarav"))).gaps.map((g) => g.id)).not.toContain("childName");
    expect(setupStatus(input(withChild("my toddler", ["whoCooks", "childName"]))).gaps.map((g) => g.id)).not.toContain("childName");
    expect(openSetupQuestions(withChild("my toddler")).find((q) => q.id === "childName")!.ask).toContain("id toddler");
  });

  it("the answer renames the node, its id kept", () => {
    const st = withChild("my toddler");
    const h = applyChanges(st.household, { tree: { upsert: [{ id: "toddler", name: "Aarav" }] } }, "2026-12-07");
    expect(h.tree.filter((n) => n.kind === "person")).toMatchObject([{ id: "toddler", name: "Aarav" }]);
    expect(unnamedChild({ ...st, household: h })).toBeNull();
  });
});

describe("the household's people from the planner's own tree (no Flock facts: started on WhatsApp)", () => {
  const person = (id: string, name: string, extra: Partial<Stored["household"]["tree"][number]> = {}): Stored["household"]["tree"][number] =>
    ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  const cook = { id: "the-cook", cook: "the cook", days: "Mon to Sat", meals: [], paid: true };
  const home = (tree: Stored["household"]["tree"], answered: string[] = []): Stored => {
    const st = stored(answered, [cook]);
    return { ...st, household: { ...st.household, tree: [...st.household.tree, ...tree] } };
  };
  const ekta = [person("self", "Ekta"), person("husband", "husband"), person("toddler", "Aarav", { about: ["2 years old"] }),
    person("the-cook", "the cook", { presence: { usuallyHome: false } })];
  const noFacts = (st: Stored, people: StatusInput["facts"]["people"] = []) => input(st, { people });
  const ids = (s: ReturnType<typeof setupStatus>) => s.gaps.map((g) => g.id);

  it("empty facts, three people in the tree: who decides the meals is asked, with the cook's round, each question once", () => {
    const s = setupStatus(noFacts(home(ekta)));
    expect(ids(s)).toContain("roles");
    expect(ids(s)).toContain("cook");
    expect(ids(s).filter((id) => id === "otherDays")).toHaveLength(1);
    expect(s.gaps.find((g) => g.id === "otherDays")!.ask).toContain("her days off");
  });

  it("the tree's child brings the children's question, by name; their name is not asked again", () => {
    const s = setupStatus(noFacts(home(ekta, ["cook", "cookTime", "otherDays", "roles"])));
    expect(ids(s)).toContain("childSame");
    expect(s.gaps.find((g) => g.id === "childSame")!.ask).toContain("Aarav");
    expect(ids(s)).not.toContain("childName");
    // The children's own plate is asked in the meals round only while the read has not closed childSame.
    expect(ids(setupStatus(noFacts(home(ekta, ["cook", "cookTime", "otherDays", "roles", "lunchWhere", "childSame"]))))).not.toContain("childMeals");
  });

  it("the speaker alone, with the cook and someone not usually home: one person, who decides is not asked", () => {
    const s = setupStatus(noFacts(home([person("self", "Ekta"), person("the-cook", "the cook"), person("friend", "Mahesh", { presence: { usuallyHome: false } })])));
    expect(ids(s)).not.toContain("roles");
    expect(ids(s)).not.toContain("childSame");
  });

  it("one person in both the facts and the tree counts once", () => {
    const s = setupStatus(noFacts(home([person("self", "Ekta")]), [{ name: "Ekta Sharma", child: false }]));
    expect(ids(s)).not.toContain("roles");
    expect(ids(setupStatus(noFacts(home([person("self", "Ekta")]), [{ name: "Viru", child: false }])))).toContain("roles");
  });

  it("an adult with an age in the tree is no child", () => {
    const s = setupStatus(noFacts(home([person("self", "Ekta", { about: ["34 years old"] }), person("husband", "Viru", { about: ["married 10 years"] })])));
    expect(ids(s)).toContain("roles");
    expect(ids(setupStatus(noFacts(home([person("self", "Ekta", { about: ["34 years old"] }), person("husband", "Viru")], ["cook", "cookTime", "otherDays", "roles"]))))).not.toContain("childSame");
  });
});
