// A rule said in a group's word after the group was folded into its people ("no eggs when they are here", kept to "Parents",
// after "my parents are Rajesh and Meera"): it holds for those people, on every plate at the meal, own dishes too.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { savePerson } from "./profiles";
import { addRule, commit, listRules } from "./slotStore";
import { foldGroup, tidyHome } from "./tidyHome";
import { hardBreaksOf } from "./route/checks";
import type { SlotDay } from "./slotStore";

describe("a rule in a folded group's word", () => {
  it("is kept to the group's people when they are here, on everyone's plate including an own dish", async () => {
    const k = await boot({ now: () => new Date(2026, 11, 1, 10) });
    const db = k.kit.db, emit = k.kit.emitChange;
    commit(db, emit, (tx, ch) => { for (const n of ["Yogesh", "Kritika", "Parents"]) savePerson(tx, { name: n, group: "adult" }, "t", ch); });
    commit(db, emit, (tx, ch) => foldGroup(tx, "Parents", ["Rajesh", "Meera"], "t", ch));
    commit(db, emit, (tx, ch) => { addRule(tx, { hard: true, what: "avoid", items: ["egg"], when_present: ["Parents"], quote: "no eggs when they are here" }, "t", ch); tidyHome(tx, "t", ch); });
    expect(listRules(db).find((r) => r.quote === "no eggs when they are here")!.when_present).toEqual(["Rajesh", "Meera"]);
    const day = { id: "x", date: "2026-12-07", slot: "Breakfast", people: ["Yogesh", "Kritika", "Rajesh", "Meera"], guests: [], occasion: null, new_dishes_allowed: null, skip: null,
      status: "planned", edited: false, note: null, created_at: "", dishes: [{ id: "a", position: 0, dish: "Uttapam", new: false, feedback_asked: false, note: null, not_for: [], for_people: [], ingredients: [] },
        { id: "b", position: 1, dish: "Masala omelette", new: false, feedback_asked: false, note: null, not_for: [], for_people: ["Kritika"], ingredients: [] }] } as SlotDay;
    expect(hardBreaksOf(db, [day]).join()).toContain("Kritika");
  });
});
