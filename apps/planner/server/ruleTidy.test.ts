// The family's rules as one meaning each, by structure (owner sim round 10, 29 Nov; planner 4.5.0-exp.2: which visit or meal a
// rule is about is the read's, readPrompt.ts). In the family's own words.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listRules } from "./slotStore";
import { savePerson } from "./profiles";
import { tidyRules } from "./update";
import { meaningOf, saysNoFood } from "./ruleScope";
import { readSystem } from "./readPrompt";

describe("a visit's rule waits for the visitors: the read's when_present, one rule", () => {
  it("the same rule written twice is one; the prompt says a visit's food is one rule that waits for them", async () => {
    expect(readSystem()).toContain("is one rule that waits for them (when_present), never dated rules");
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "so no eggs when they are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "drop all the eggs from the week they come" }, "t", ch);
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => tidyRules(tx, "t", ch));
    const eggs = listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid");
    expect(eggs.map((r) => r.when_present)).toEqual([["Parents"]]);
  });
});

describe("a rule that says no food is no rule (2)", () => {
  it("\"We are vegetarian but we eat eggs.\" read as an avoid for each person: gone (the diet is the house profile's)", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const who of ["Yogesh", "Kritika", "Evani"]) { savePerson(tx, { name: who }, "t", ch); addRule(tx, { hard: true, what: "avoid", who, quote: "We are vegetarian but we eat eggs." }, "t", ch); }
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => tidyRules(tx, "t", ch));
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
