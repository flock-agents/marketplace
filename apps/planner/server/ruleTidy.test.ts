// The family's rules as one meaning each, by structure (owner sim round 10, 29 Nov; planner 4.5.0-exp.2: which visit or meal a
// rule is about is the read's, readPrompt.ts). In the family's own words.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listRules } from "./slotStore";
import { savePerson } from "./profiles";
import { applyTidy, ruleFindingsOf } from "./update";
import { meaningOf, saysNoFood } from "./ruleScope";
import { readSystem } from "./readPrompt";

/** The read's answer to what code noticed (a fake model): remove each, or keep each. */
const tidyAll = (k: Awaited<ReturnType<typeof boot>>, remove: boolean | null) => {
  const found = ruleFindingsOf(k.kit.db);
  const answer = remove === null ? undefined : found.map((f) => ({ id: f.id, remove, why: "fake" }));
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => applyTidy(tx, found, answer, "t", ch));
  return found;
};

describe("a visit's rule waits for the visitors: the read's when_present, one rule", () => {
  it("the same rule written twice is a finding; the read removes it; the prompt says a visit's food is one rule that waits for them", async () => {
    expect(readSystem()).toContain("is one rule that waits for them (when_present), never dated rules");
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "so no eggs when they are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "drop all the eggs from the week they come" }, "t", ch);
    });
    const found = tidyAll(k, true);
    expect(found.map((f) => f.finding)).toEqual([expect.stringContaining("The same rule as")]);
    const eggs = listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid");
    expect(eggs.map((r) => r.when_present)).toEqual([["Parents"]]);
  });
});

describe("code never deletes a rule on its own (owner, exp.8)", () => {
  it("the read silent or keeping: every rule it noticed stays", async () => {
    for (const answer of [null, false]) {
      const k = await boot();
      commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
        savePerson(tx, { name: "Asha" }, "t", ch);
        addRule(tx, { hard: true, what: "avoid", who: "Asha", quote: "she is fine with everything" }, "t", ch);
        addRule(tx, { hard: true, what: "avoid", who: "Asha", items: ["peanut"], quote: "no peanuts for her" }, "t", ch);
        addRule(tx, { hard: true, what: "avoid", who: "Asha", items: ["peanut"], quote: "keep peanuts away from her" }, "t", ch);
      });
      expect(tidyAll(k, answer)).toHaveLength(2);
      expect(listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid")).toHaveLength(3);
    }
  });
  it("the read prompt carries the findings note and the tidy answer", () => {
    expect(readSystem()).toContain("rule_findings");
    expect(readSystem()).toContain("automatic observations by code");
  });
});

describe("a rule that says no food is no rule (2)", () => {
  it("\"We are vegetarian but we eat eggs.\" read as an avoid for each person: noticed, the read removes them (the diet is the house profile's)", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const who of ["Yogesh", "Kritika", "Evani"]) { savePerson(tx, { name: who }, "t", ch); addRule(tx, { hard: true, what: "avoid", who, quote: "We are vegetarian but we eat eggs." }, "t", ch); }
    });
    tidyAll(k, true);
    expect(listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid")).toEqual([]);
  });
  it("saysNoFood and meaningOf read the rule's fields only", () => {
    expect(saysNoFood({ what: "avoid", items: null })).toBe(true);
    expect(saysNoFood({ what: "avoid", items: ["egg"] })).toBe(false);
    const a = { what: "avoid" as const, hard: true, who: "Appa", items: ["rice"], slots: ["Dinner"], days: null };
    expect(meaningOf(a)).toBe(meaningOf({ ...a, items: ["Rices"] }));
    expect(meaningOf(a)).not.toBe(meaningOf({ ...a, slots: ["Lunch"] }));
  });
});
