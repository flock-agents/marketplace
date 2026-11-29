// The family's rules as one meaning each (owner sim round 10, 29 Nov), in the family's own words.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listRules } from "./slotStore";
import { saveStay, savePerson } from "./profiles";
import { tidyRules } from "./update";
import { aboutThePlan, visitOf } from "./ruleScope";

describe("a rule said of a visit holds only while the visitors are here (1, 3)", () => {
  it("\"no eggs from next Friday for 10 days while my parents are here\", said three ways: one rule, on the stay's dates only", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch);
      saveStay(tx, { who: ["Parents"], from: "2026-12-04", to: "2026-12-13", meals: null }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], when_present: ["Parents"], quote: "so no eggs when they are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], quote: "no eggs from next Friday onwards for 10 days while my parents are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], quote: "no eggs from next friday onwards for 10 days when my parents are here" }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["eggs"], quote: "from next friday onwards no eggs at all, we'll need to swap out anything with eggs." }, "t", ch);
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => tidyRules(tx, "t", ch, "2026-11-29"));
    const eggs = listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid");
    expect(eggs).toHaveLength(1);
    expect(eggs[0].when_present).toEqual(["Parents"]);
  });
  it("a house rule of no visit keeps its reach", () => {
    expect(visitOf({ who: null, quote: "no mushrooms at home" }, [{ who: ["Parents"] }])).toBeNull();
    expect(visitOf({ who: null, quote: "no eggs while my parents are here" }, [])).toBeNull();
  });
});

describe("a line that says no food, or complains of the plan, is no rule (2, 6)", () => {
  it("\"We are vegetarian but we eat eggs.\" read as an avoid for each person: gone (the diet is the house profile's)", async () => {
    const k = await boot();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const who of ["Yogesh", "Kritika", "Evani"]) { savePerson(tx, { name: who }, "t", ch); addRule(tx, { hard: true, what: "avoid", who, quote: "We are vegetarian but we eat eggs." }, "t", ch); }
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => tidyRules(tx, "t", ch, "2026-11-29"));
    expect(listRules(k.kit.db).filter((r) => !r.source && r.what === "avoid")).toEqual([]);
  });
  it("\"i asked for paneer or egg curry for evani on friday dinner and i don't see that in the update?\" is the feedback's, never a rule", () => {
    expect(aboutThePlan("i asked for paneer or egg curry for evani on friday dinner and i don't see that in the update? the gajar matar and curd is still quite light for her.")).toBe(true);
    expect(aboutThePlan("she gets more ghee or butter in her portion")).toBe(false);
  });
});
