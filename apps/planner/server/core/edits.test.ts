import { describe, expect, it } from "bun:test";
import { attributeQuotes, applyChanges, changesAnything, freshId, nameSpeakers, relationWord } from "./edits";
import { emptyHousehold } from "./householdStore";
import { tracked } from "./nutrition";
import type { Changes } from "./edits";

const TODAY = "2026-12-01";

describe("applyChanges", () => {
  it("adds a node with the model's id, stamps the day on its words, and puts its needs on it, hard kept hard", () => {
    const h = applyChanges(emptyHousehold(), {
      tree: { upsert: [{ id: "parents", kind: "group", name: "Parents", presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh" }] }] },
      needs: { upsert: [{ node: "parents", text: "no egg dishes for anyone while they are here", everyone: true, hard: true, from: "2026-12-11", to: "2026-12-20", said: { quote: "no egg stuff", by: "Yogesh" } }] },
    }, TODAY);
    const parents = h.tree.find((n) => n.name === "Parents")!;
    expect(parents).toMatchObject({ id: "parents", parent: "household", presence: { usuallyHome: false }, said: [{ quote: "parents are veg", by: "Yogesh", on: TODAY }] });
    expect(parents.needs[0]).toMatchObject({ hard: true, everyone: true, from: "2026-12-11", to: "2026-12-20", meals: [] });
    expect(h.tree.find((n) => n.id === "household")!.needs).toEqual([]);
  });

  it("a need for a node the tree lacks makes that node, never widens to the household", () => {
    const h = applyChanges(emptyHousehold(), { needs: { upsert: [{ node: "Appa", text: "diabetic: less rice", hard: true }] } }, TODAY);
    expect(h.tree.find((n) => n.name === "Appa")!.needs.map((x) => x.text)).toEqual(["diabetic: less rice"]);
    expect(h.tree.find((n) => n.id === "household")!.needs).toEqual([]);
  });

  it("changes a node by id, keeping what was not given, and adds its new words to the old", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "appa", kind: "person", name: "Appa", about: ["diabetic"], said: [{ quote: "a" }] }] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "appa", about: ["diabetic", "fasts Thursdays"], said: [{ quote: "b" }] }] } }, TODAY);
    const appa = two.tree.find((n) => n.id === "appa")!;
    expect(appa).toMatchObject({ kind: "person", name: "Appa", about: ["diabetic", "fasts Thursdays"] });
    expect(appa.said.map((s) => s.quote)).toEqual(["a", "b"]);
  });

  // Live run 6: "my four year old Anay" was kept only as an about line, so code never knew his life stage.
  it("a person's age is kept as a number when the read gives one, and stays when a later change gives none", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "son", kind: "person", name: "Anay", about: ["4 years old"], age: 4 } as never] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "son", about: ["goes to playschool"], age: null } as never] } }, TODAY);
    expect(one.tree.find((n) => n.id === "son")!.age).toBe(4);
    expect(two.tree.find((n) => n.id === "son")!.age).toBe(4);
    const bad = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "son", kind: "person", name: "Anay", age: -2 } as never] } }, TODAY);
    expect(bad.tree.find((n) => n.id === "son")!.age).toBeUndefined();
  });

  // Owner, 16 Dec (portions by life stage and sex): the read writes who is who; code keeps it.
  it("a person's sex, adult and appetite words are kept when the read gives them and stay when a later change gives none", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "wife", kind: "person", name: "Ekta", sex: "woman", adult: true, appetite: "a small eater" } as never] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "wife", about: ["works from home"], sex: null, adult: null, appetite: null } as never] } }, TODAY);
    const three = applyChanges(two, { tree: { upsert: [{ id: "wife", appetite: "eats a lot these days" } as never] } }, TODAY);
    expect(one.tree.find((n) => n.id === "wife")).toMatchObject({ sex: "woman", adult: true, appetite: "a small eater" });
    expect(two.tree.find((n) => n.id === "wife")).toMatchObject({ sex: "woman", adult: true, appetite: "a small eater" });
    expect(three.tree.find((n) => n.id === "wife")!.appetite).toBe("eats a lot these days");
    const bad = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "x", kind: "person", name: "X", sex: "other", adult: "yes", appetite: "  " } as never] } }, TODAY);
    const x = bad.tree.find((n) => n.id === "x")!;
    expect([x.sex, x.adult, x.appetite]).toEqual([undefined, undefined, undefined]);
    // Elder (upgrade 5.7.6's fill) stays across a later change too.
    const gran = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "father-in-law", kind: "person", name: "Appa", sex: "man", adult: true, elder: true } as never] } }, TODAY);
    const later = applyChanges(gran, { tree: { upsert: [{ id: "father-in-law", about: ["walks every morning"] } as never] } }, TODAY);
    expect(later.tree.find((n) => n.id === "father-in-law")).toMatchObject({ sex: "man", adult: true, elder: true });
  });

  // Owner, 18 Dec (plates v2): a dish the family added to one meal is theirs; a read's change of the person never drops it.
  it("a person's added dishes stay across a node upsert", () => {
    const item = { id: "a1", dish: "Curd", date: "2026-12-04", meal: "Dinner", count: 1, unit: "katori", per: { kcal: 96, protein_g: 5, carbs_g: 7, fat_g: 5, fibre_g: 0 }, by: "Ekta", at: "2026-12-02T10:00:00.000Z" };
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "wife", kind: "person", name: "Ekta" }] } }, TODAY);
    const withAdded = { ...one, tree: one.tree.map((n) => (n.id === "wife" ? { ...n, added: [item as never] } : n)) };
    const two = applyChanges(withAdded, { tree: { upsert: [{ id: "wife", about: ["works from home"] } as never] } }, TODAY);
    expect(two.tree.find((n) => n.id === "wife")!.added).toEqual([item as never]);
  });

  it("removes nodes and needs by id, never the household", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ name: "Tera", kind: "person" }] }, needs: { upsert: [{ node: "household", text: "less oil" }] } }, TODAY);
    const two = applyChanges(one, { tree: { remove: ["tera", "household"] }, needs: { remove: ["less-oil"] } }, TODAY);
    expect(two.tree.map((n) => n.id)).toEqual(["household"]);
    expect(two.tree[0].needs).toEqual([]);
  });

  it("routine lists change item by item: nothing not mentioned is wiped, a correction changes one visit, removal only by id", () => {
    const one = applyChanges(emptyHousehold(), { routine: {
      slots: { upsert: [{ name: "Breakfast" }, { name: "Dinner" }] },
      cooks: { upsert: [{ cook: "Lakshmi", days: "Mon to Sat", at: "07:00", meals: ["Breakfast", "Lunch"] }, { cook: "Lakshmi", days: "Mon to Sat", at: "18:00", meals: ["Dinner"] }] },
      where: { upsert: [{ who: "manish", meal: "Lunch", weekdays: ["Mon"], where: "packed" }] } } }, TODAY);
    // A later read about the slots alone, with empty lists for the rest, wipes nothing.
    const two = applyChanges(one, { routine: { slots: { upsert: [{ name: "breakfast", usual: "idli" }, { name: "Lunch" }] }, cooks: { upsert: [] }, where: {} } }, TODAY);
    expect(two.routine.meals.map((m) => [m.name, m.usual])).toEqual([["Breakfast", "idli"], ["Dinner", undefined], ["Lunch", undefined]]);
    expect(two.routine.cooks).toHaveLength(2);
    expect(two.routine.where).toHaveLength(1);
    const morning = two.routine.cooks.find((c) => c.at === "07:00")!;
    const three = applyChanges(two, { routine: { cooks: { upsert: [{ id: morning.id, at: "07:30" }] }, slots: { remove: ["dinner"] } } }, TODAY);
    expect(three.routine.cooks.map((c) => [c.at, c.meals])).toEqual([["07:30", ["Breakfast", "Lunch"]], ["18:00", ["Dinner"]]]);
    expect(three.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Lunch"]);
  });

  it("a meal named by a cook's visit or an eat-at-home entry gets its slot; one removed, or only eaten out, does not", () => {
    const one = applyChanges(emptyHousehold(), { routine: {
      slots: { upsert: [{ name: "Breakfast" }, { name: "Dinner" }] },
      cooks: { upsert: [{ cook: "the cook", days: "Mon to Sat", meals: ["Breakfast", "Lunch"] }] },
      where: { upsert: [{ who: "kiran", meal: "Snack", weekdays: [], where: "out" }] } } }, TODAY);
    expect(one.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Dinner", "Lunch"]);
    const home = applyChanges(emptyHousehold(), { routine: { where: { upsert: [{ who: "kiran", meal: "Lunch", weekdays: ["Mon"], where: "home" }] } } }, TODAY);
    expect(home.routine.meals.map((m) => m.name)).toEqual(["Lunch"]);
    const removed = applyChanges(one, { routine: { slots: { remove: ["lunch"] }, cooks: { upsert: [{ cook: "the cook", days: "Mon to Sat", meals: ["Breakfast", "Lunch"] }] } } }, TODAY);
    expect(removed.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Dinner"]);
    // A later change that names no meal never brings back a removed slot.
    const later = applyChanges(removed, { routine: { words: { add: ["we order in on Fridays"] } } }, TODAY);
    expect(later.routine.meals.map((m) => m.name)).toEqual(["Breakfast", "Dinner"]);
  });

  it("a cook visit saved with no meals yet is filled later, by its id or by the cook's name, never saved twice", () => {
    const one = applyChanges(emptyHousehold(), { routine: { cooks: { upsert: [{ cook: "the cook", paid: true, meals: [] }] } } }, TODAY);
    const id = one.routine.cooks[0]!.id!;
    const byId = applyChanges(one, { routine: { cooks: { upsert: [{ id, cook: "Sunita", days: "Mon to Sat", at: "07:00", meals: ["Breakfast", "Lunch"] }] } } }, TODAY);
    expect(byId.routine.cooks).toEqual([{ id, cook: "Sunita", paid: true, days: "Mon to Sat", at: "07:00", meals: ["Breakfast", "Lunch"] }]);
    const byName = applyChanges(one, { routine: { cooks: { upsert: [{ cook: "The cook", at: "07:00", meals: ["Breakfast"] }, { cook: "the cook", at: "18:00", meals: ["Dinner"] }] } } }, TODAY);
    expect(byName.routine.cooks.map((c) => [c.id, c.at, c.meals])).toEqual([[id, "07:00", ["Breakfast"]], [expect.any(String), "18:00", ["Dinner"]]]);
  });

  it("a cook's visits corrected by their ids (live run, 7 Dec): \"twice a day\" then \"lunch and dinner only\" leaves two visits", () => {
    const cook = (u: Record<string, unknown>) => ({ cook: "the cook", paid: true, days: null, at: null, meals: [], time: null, ...u });
    // "We have a cook": one visit, no meals yet.
    const a = applyChanges(emptyHousehold(), { routine: { cooks: { upsert: [cook({ id: null })] } } } as unknown as Changes, TODAY);
    // "She comes twice a day": the read drops it for two new ones, the check fills their meals under the read's new ids.
    const b0 = applyChanges(a, { routine: { cooks: { upsert: [cook({ id: "the-cook-morning" }), cook({ id: "the-cook-evening" })], remove: ["the-cook"] } } } as unknown as Changes, TODAY);
    const b = applyChanges(b0, { routine: { cooks: { upsert: [cook({ id: "the-cook-morning", meals: ["breakfast", "lunch"] }), cook({ id: "the-cook-evening", meals: ["dinner"] })], remove: [] } } } as unknown as Changes, TODAY);
    expect(b.routine.cooks.map((c) => c.meals)).toEqual([["breakfast", "lunch"], ["dinner"]]);
    const [morning, evening] = b.routine.cooks.map((c) => c.id!);
    // "She makes lunch and dinner only. Comes at 8am and 6pm": each visit corrected by its id, the wrong breakfast gone.
    const c = applyChanges(b, { routine: { cooks: { upsert: [cook({ id: morning, days: "Mon to Sat", at: "08:00", meals: ["Lunch"], time: "about an hour" }),
      cook({ id: evening, days: "Mon to Sat", at: "18:00", meals: ["Dinner"], time: "about an hour" })] } } } as unknown as Changes, TODAY);
    expect(c.routine.cooks.map((x) => [x.id, x.at, x.meals])).toEqual([[morning, "08:00", ["Lunch"]], [evening, "18:00", ["Dinner"]]]);
    // Another cook's id never renames a visit with meals.
    const d = applyChanges(c, { routine: { cooks: { upsert: [{ id: morning, cook: "Jaya", days: "Sundays", meals: ["Lunch"] }] } } }, TODAY);
    expect(d.routine.cooks).toHaveLength(3);
  });

  it("the same id on a different person, meal or place is a new item, never an overwrite", () => {
    const one = applyChanges(emptyHousehold(), { routine: { where: { upsert: [{ id: "kritika-lunch", who: "kritika", meal: "Lunch", weekdays: ["Mon", "Tue"], where: "packed" }] } } }, TODAY);
    const two = applyChanges(one, { routine: { where: { upsert: [{ id: "kritika-lunch", who: "kritika", meal: "Lunch", weekdays: ["Sat", "Sun"], where: "home" }] } } }, TODAY);
    expect(two.routine.where.map((w) => [w.where, w.weekdays])).toEqual([["packed", ["Mon", "Tue"]], ["home", ["Sat", "Sun"]]]);
  });

  it("a where entry for fewer days, by a new id, sits beside the saved one for more days, never narrows it", () => {
    const one = applyChanges(emptyHousehold(), { routine: { where: { upsert: [{ id: "son-lunch", who: "son", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "packed" }] } } }, TODAY);
    const two = applyChanges(one, { routine: { where: { upsert: [{ id: "son-lunch-friday", who: "son", meal: "Lunch", weekdays: ["Fri"], where: "packed" }] } } }, TODAY);
    expect(two.routine.where.find((w) => w.id === "son-lunch")?.weekdays).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
    // Every day ([]) is more days than one.
    const every = applyChanges(emptyHousehold(), { routine: { where: { upsert: [{ who: "wife", meal: "Dinner", weekdays: [], where: "home" }] } } }, TODAY);
    const fri = applyChanges(every, { routine: { where: { upsert: [{ who: "wife", meal: "Dinner", weekdays: ["Fri"], where: "home" }] } } }, TODAY);
    expect(fri.routine.where.map((w) => w.weekdays)).toEqual([[], ["Fri"]]);
    // By its own id it is still corrected.
    const fixed = applyChanges(one, { routine: { where: { upsert: [{ id: "son-lunch", who: "son", meal: "Lunch", weekdays: ["Mon", "Wed"], where: "packed" }] } } }, TODAY);
    expect(fixed.routine.where.map((w) => w.weekdays)).toEqual([["Mon", "Wed"]]);
  });

  it("stays and about lines are added to, never replaced", () => {
    const one = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "parents", kind: "group", name: "Parents", about: ["retired"], presence: { usuallyHome: false, stays: [{ from: "2026-12-11", to: "2026-12-20" }] } }] } }, TODAY);
    const two = applyChanges(one, { tree: { upsert: [{ id: "parents", about: ["live in Pune"], presence: { usuallyHome: false } }] } }, TODAY);
    const p = two.tree.find((n) => n.id === "parents")!;
    expect(p.about).toEqual(["retired", "live in Pune"]);
    expect(p.presence.stays).toEqual([{ from: "2026-12-11", to: "2026-12-20" }]);
    // A corrected stay drops the old one and adds the new.
    const three = applyChanges(two, { tree: { upsert: [{ id: "parents", presence: { usuallyHome: false, stays: [{ from: "2026-12-18", to: "2026-12-27" }], drop: [{ from: "2026-12-11", to: "2026-12-20" }] } as never }] } }, TODAY);
    expect(three.tree.find((n) => n.id === "parents")!.presence.stays).toEqual([{ from: "2026-12-18", to: "2026-12-27" }]);
  });


  it("weights move only as given", () => {
    const h = applyChanges(emptyHousehold(), { weights: { effort: 0.4 } }, TODAY);
    expect(h.weights.effort).toBe(0.4);
    expect(h.weights.plates).toBe(emptyHousehold().weights.plates);
  });

  it("a need keeps the scope the read gave it, plate unless said", () => {
    const h = applyChanges(emptyHousehold(), { needs: { upsert: [{ node: "household", text: "rice about once a week", hard: false, scope: "range" }, { node: "household", text: "vegetarian", hard: true }] } }, TODAY);
    expect(h.tree[0].needs.map((x) => [x.text, x.scope])).toEqual([["rice about once a week", "range"], ["vegetarian", "plate"]]);
  });

  it("a bar moves one step the way the read said, within its bounds, with the family's words kept", () => {
    const one = applyChanges(emptyHousehold(), { bars: [{ bar: "variety", way: "looser", why: "we don't mind repeats" }, { bar: "need", way: "stricter", why: "she is particular" }] }, TODAY);
    expect([one.bars.variety, one.bars.need, one.bars.plate]).toEqual([1.5, 0.6, 2]);
    expect(one.bars.why).toEqual(["variety looser: we don't mind repeats", "need stricter: she is particular"]);
    let h = one;
    for (let n = 0; n < 5; n++) h = applyChanges(h, { bars: [{ bar: "variety", way: "looser", why: "x" }] }, TODAY);
    expect(h.bars.variety).toBe(1);
    expect(applyChanges(emptyHousehold(), { bars: [{ bar: "nope", way: "looser", why: "x" } as never] }, TODAY).bars).toEqual(emptyHousehold().bars);
  });
});

describe("shapes and fills", () => {
  const up = (need: object, h = emptyHousehold()) => applyChanges(h, { needs: { upsert: [{ node: "grandpa", text: "no egg", ...need }] } }, TODAY);
  const needOf = (h: ReturnType<typeof up>) => h.tree.find((n) => n.id === "grandpa")!.needs[0];
  it("a hard need keeps a valid shape", () => {
    expect(needOf(up({ id: "n1", hard: true, shape: { exclude: [{ group: "egg" }] } })).shape).toEqual({ exclude: [{ group: "egg" }] });
  });
  it("a soft need never keeps a shape", () => {
    expect(needOf(up({ id: "n1", hard: false, shape: { exclude: [{ group: "egg" }] } })).shape).toBeUndefined();
  });
  it("an invalid shape is dropped, the need kept as text", () => {
    const n = needOf(up({ id: "n1", hard: true, shape: { include: [{ dish: "x" }], count: 0 } }));
    expect(n.shape).toBeUndefined();
    expect(n.text).toBe("no egg");
  });
  it("an update without shape keeps it; null clears it", () => {
    const h1 = up({ id: "n1", hard: true, shape: { exclude: [{ group: "egg" }] } });
    const h2 = up({ id: "n1", hard: true, text: "no egg" }, h1);
    expect(needOf(h2).shape).toEqual({ exclude: [{ group: "egg" }] });
    expect(needOf(up({ id: "n1", shape: null }, h2)).shape).toBeUndefined();
  });
  it("an invalid shape or fill on an update clears the stored one, keeping the need and slot", () => {
    const h1 = up({ id: "n1", hard: true, shape: { exclude: [{ group: "egg" }] } });
    const n = needOf(up({ id: "n1", hard: true, shape: { include: [{ dish: "x" }], count: 0 } }, h1));
    expect(n.shape).toBeUndefined();
    expect(n.text).toBe("no egg");
    const s1 = applyChanges(emptyHousehold(), { routine: { slots: { upsert: [{ name: "Tiffin", fill: { own: [{ dish: "pancake" }] } }] } } } as Changes, TODAY);
    const s2 = applyChanges(s1, { routine: { slots: { upsert: [{ name: "Tiffin", fill: { own: "junk" } }] } } } as unknown as Changes, TODAY);
    expect(s2.routine.meals.find((x) => x.name === "Tiffin")!.fill).toBeUndefined();
  });
  it("a slot keeps a valid fill and planned false", () => {
    const h = applyChanges(emptyHousehold(), { routine: { slots: { upsert: [{ name: "Tiffin", for: ["child"], fill: { own: [{ dish: "pancake" }] } }, { name: "School lunch", planned: false }] } } } as Changes, TODAY);
    const m = (n: string) => h.routine.meals.find((x) => x.name === n)!;
    expect(m("Tiffin").fill).toEqual({ own: [{ dish: "pancake" }] });
    expect(m("School lunch").planned).toBe(false);
    const h2 = applyChanges(h, { routine: { slots: { upsert: [{ name: "Tiffin", fill: null }, { name: "School lunch", planned: true }] } } } as unknown as Changes, TODAY);
    expect(h2.routine.meals.find((x) => x.name === "Tiffin")!.fill).toBeUndefined();
    expect(h2.routine.meals.find((x) => x.name === "School lunch")!.planned).toBeUndefined();
  });
});

describe("helpers", () => {
  it("freshId never repeats an id", () => expect(freshId("Parents", new Set(["parents", "parents-2"]))).toBe("parents-3"));
  it("changesAnything", () => {
    expect(changesAnything({})).toBe(false);
    expect(changesAnything({ needs: { upsert: [{ node: "household", text: "x" }] } })).toBe(true);
  });
  describe("a need sent back unchanged", () => {
    const h = applyChanges(emptyHousehold(), { needs: { upsert: [{ node: "household", text: "Saturday dinner is something different", meals: ["Dinner"], days: "Sat", hard: false, scope: "range" }] } }, TODAY);
    const id = h.tree[0].needs[0].id;
    const again = (more: object = {}) => ({ needs: { upsert: [{ node: "household", id, text: "Saturday dinner is something different", meals: ["Dinner"], days: "Sat", hard: false, scope: "range" as const, ...more }] } });
    it("is no change, also with a new quote", () => {
      expect(changesAnything(again(), h)).toBe(false);
      expect(changesAnything(again({ said: { quote: "Replace it", by: "Manish" } }), h)).toBe(false);
    });
    it("is a change when its text, meals, days or hard differ", () => {
      expect(changesAnything(again({ text: "Saturday dinner is pav bhaji or burger" }), h)).toBe(true);
      expect(changesAnything(again({ meals: ["Lunch"] }), h)).toBe(true);
      expect(changesAnything(again({ days: "Fri, Sat" }), h)).toBe(true);
      expect(changesAnything(again({ hard: true }), h)).toBe(true);
    });
    it("a new need is a change", () => expect(changesAnything({ needs: { upsert: [{ node: "household", text: "no mushrooms", meals: [], hard: true }] } }, h)).toBe(true));
  });
  it("a routine sent back with only empty lists changes nothing (the read's empty answer)", () => {
    const empty = { slots: { upsert: [], remove: [] }, where: { upsert: [], remove: [] }, cooks: { upsert: [], remove: [] }, words: { add: [], remove: [] } };
    expect(changesAnything({ tree: { upsert: [], remove: [] }, routine: empty, needs: { upsert: [], remove: [] }, weights: null, bars: [] })).toBe(false);
    expect(changesAnything({ routine: { ...empty, words: { add: ["order in now and then"], remove: [] } } })).toBe(true);
    expect(changesAnything({ routine: { ...empty, cooks: { upsert: [], remove: ["the-cook"] } } })).toBe(true);
  });
  describe("about-only upserts (facts not about food)", () => {
    const h = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "son", kind: "person", name: "Aarav", parent: "household", about: ["Class 2"] }] } }, TODAY);
    const up = (n: object): Changes => ({ tree: { upsert: [n as never] } });
    const classes = ["Skating Tue and Thu 5 to 6 pm", "Chess Sat 10 am"];
    it("an existing node that only adds about text is no change", () => {
      expect(changesAnything(up({ id: "son", kind: "person", name: "Aarav", parent: "household", about: classes }), h)).toBe(false);
      expect(changesAnything(up({ id: "son", about: classes }), h)).toBe(false);
      expect(changesAnything(up({ id: "son", kind: "person", name: "Aarav", parent: "household", about: classes, said: [{ quote: "Skating class Tue Thu", by: "Lata" }] }), h)).toBe(false);
    });
    it("a new person node is a change", () => expect(changesAnything(up({ id: "daughter", kind: "person", name: "Meera", parent: "household", about: classes }), h)).toBe(true));
    it("an existing node whose presence.usuallyHome changes is a change", () =>
      expect(changesAnything(up({ id: "son", about: classes, presence: { usuallyHome: false } }), h)).toBe(true));
    it("an existing node moved to another group is a change", () =>
      expect(changesAnything(up({ id: "son", about: classes, parent: "kids" }), h)).toBe(true));
    it("an about-only upsert alongside a need change is a change", () =>
      expect(changesAnything({ ...up({ id: "son", about: classes }), needs: { upsert: [{ node: "son", text: "no peanuts", meals: [], hard: true }] } }, h)).toBe(true));
    it("an existing node upsert with about plus inline needs is a change", () =>
      expect(changesAnything(up({ id: "son", about: classes, needs: ["no peanuts"] }), h)).toBe(true));
  });
  describe("said-only upserts", () => {
    const h = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "aarav", kind: "person", name: "Aarav", parent: "household" }] } }, TODAY);
    const said = [{ quote: "Can we setup the school reminders", by: "Manish" }] as never;
    const up = (n: object): Changes => ({ tree: { upsert: [n as never] } });
    it("existing node with only said is no change", () => {
      expect(changesAnything(up({ id: "household", kind: "household", name: "Household", parent: null, said }), h)).toBe(false);
      expect(changesAnything(up({ id: "aarav", kind: "person", name: "Aarav", parent: "household", said }), h)).toBe(false);
    });
    it("no said counts", () => expect(changesAnything(up({ id: "aarav", kind: "person", name: "Aarav", parent: "household" }), h)).toBe(true));
    it("new node with said counts", () => expect(changesAnything(up({ id: "mira", kind: "person", name: "Mira", parent: "household", said }), h)).toBe(true));
    it("rename with said counts", () => expect(changesAnything(up({ id: "aarav", kind: "person", name: "Aaru", parent: "household", said }), h)).toBe(true));
    it("without the household every upsert counts", () => expect(changesAnything(up({ id: "aarav", kind: "person", name: "Aarav", parent: "household", said }))).toBe(true));
    it("said plus a needs change counts", () =>
      expect(changesAnything({ ...up({ id: "aarav", kind: "person", name: "Aarav", parent: "household", said }), needs: { upsert: [{ node: "aarav", text: "x" }] } }, h)).toBe(true));
  });
});

describe("each quote goes under whoever said it (owner, 7 Dec)", () => {
  const lines = [
    { who: "Navi", text: "Tell Jaya she needs to take care of groceries this week" },
    { who: "Jaya", text: "Navi hi" },
    { who: "Jaya", text: "Yo" },
    { who: "Assistant", text: "Which meals does the cook make?" },
    { who: "Family", text: "We are vegetarian at home" },
  ];
  const node = (id: string, quote: string, by: string) => ({ id, kind: "person" as const, name: id, said: [{ quote, by }] });

  it("a quote takes its line's speaker, never the setup person", () => {
    const c = attributeQuotes({ tree: { upsert: [node("jaya", "she needs to take care of groceries this week", "Jaya")] } }, lines, "Assistant");
    expect(c.tree!.upsert![0].said).toEqual([{ quote: "she needs to take care of groceries this week", by: "Navi" }]);
  });

  it("greetings and the assistant's words are no quotes", () => {
    const c = attributeQuotes({ tree: { upsert: [node("navi", "Navi hi", "Jaya"), node("household", "Yo", "Jaya"), node("cook", "Which meals does the cook make?", "Jaya")] } }, lines, "Assistant");
    expect(c.tree!.upsert!.map((n) => n.said)).toEqual([[], [], []]);
  });

  it("a need's quote: by its line, null for a line from no one known; a quote in no line keeps the read's", () => {
    const c = attributeQuotes({ needs: { upsert: [
      { node: "household", text: "vegetarian", hard: true, said: { quote: "We are vegetarian", by: "Jaya" } },
      { node: "household", text: "light dinners", hard: false, said: { quote: "keep it light", by: "Jaya" } },
    ] } }, lines, "Assistant");
    expect(c.needs!.upsert!.map((u) => u.said)).toEqual([{ quote: "We are vegetarian", by: null }, { quote: "keep it light", by: "Jaya" }]);
  });
});

describe("nameSpeakers", () => {
  // Owner, 7 Dec: Jaya said "I live with my husband and our 2 year old toddler" (node "husband", name "husband"); her husband
  // Navi, added in Flock as her spouse, later wrote in the Family group and a second node "Navi" was made.
  const jaya = () => applyChanges(emptyHousehold(), { tree: { upsert: [
    { id: "self", kind: "person", name: "Jaya" }, { id: "husband", kind: "person", name: "husband" }, { id: "toddler", kind: "person", name: "Aarav" },
  ] } }, TODAY);

  it("a speaker with a relation takes the node known only by that relation: its name becomes theirs, its id stays", () => {
    const h = nameSpeakers(jaya(), [{ who: "Navi", relation: "spouse", text: "I'll have soup for dinner" }], "Assistant");
    expect(h.tree.find((n) => n.id === "husband")!.name).toBe("Navi");
    expect(h.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "husband", "toddler"]);
    // The read then upserts Navi by the saved node: no second node.
    const after = applyChanges(h, { tree: { upsert: [{ id: "husband", said: [{ quote: "I'll have soup for dinner", by: "Navi" }] }] },
      needs: { upsert: [{ node: "Navi", text: "soup for dinner" }] } }, TODAY);
    expect(after.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "husband", "toddler"]);
    expect(after.tree.find((n) => n.id === "husband")!.needs.map((x) => x.text)).toEqual(["soup for dinner"]);
  });

  it("the same word, a word of the same kin and sex, or Flock's own phrasing all match", () => {
    for (const relation of ["husband", "Spouse", "my husband", "partner", "hubby"])
      expect(nameSpeakers(jaya(), [{ who: "Navi", relation }], "Assistant").tree.find((n) => n.id === "husband")!.name, relation).toBe("Navi");
    expect(relationWord("mother in law")).toBe("mother-in-law");
    expect(relationWord("our cook")).toBe("");
  });

  it("changes nothing for a speaker the tree knows by name, with no relation, of another kin or sex, or the assistant's lines", () => {
    const h = jaya();
    for (const l of [{ who: "Jaya", relation: "spouse" }, { who: "Navi" }, { who: "Navi", relation: "wife" }, { who: "Navi", relation: "son" },
      { who: "Navi", relation: "our cook" }, { who: "Assistant", relation: "spouse" }, { who: "Family", relation: "spouse" }])
      expect(nameSpeakers(h, [l], "Assistant"), JSON.stringify(l)).toBe(h);
  });

  it("a relation node already named is never renamed, and two that could be them leave both as they are", () => {
    const named = applyChanges(jaya(), { tree: { upsert: [{ id: "husband", name: "Rohan" }] } }, TODAY);
    expect(nameSpeakers(named, [{ who: "Navi", relation: "spouse" }], "Assistant")).toBe(named);
    const two = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "mother", kind: "person", name: "mother" }, { id: "dad", kind: "person", name: "dad" }] } }, TODAY);
    expect(nameSpeakers(two, [{ who: "Asha", relation: "parent" }], "Assistant")).toBe(two);
    expect(nameSpeakers(two, [{ who: "Asha", relation: "mother" }], "Assistant").tree.find((n) => n.id === "mother")!.name).toBe("Asha");
    expect(nameSpeakers(two, [{ who: "Raj", relation: "father" }], "Assistant").tree.find((n) => n.id === "dad")!.name).toBe("Raj");
  });
});

describe("one meal sent as two slots in one change (live 11 Dec)", () => {
  const ALL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const saved = applyChanges(emptyHousehold(), { routine: { slots: { upsert: [
    { name: "Breakfast", usual: "usually idli or dosa", weekdays: ALL.slice(0, 6) }] } } } as Changes, TODAY);
  it("keeps both parts: the days joined, each usual food with its days", () => {
    const h = applyChanges(saved, { routine: { slots: { upsert: [
      { id: "breakfast", name: "Breakfast", usual: "idli or dosa", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] },
      { id: "breakfast-weekend", name: "Breakfast", usual: "poha or upma", weekdays: ["Sat", "Sun"] }] } } } as Changes, TODAY);
    const b = h.routine.meals.filter((m) => m.name === "Breakfast");
    expect(b).toHaveLength(1);
    expect(b[0].weekdays).toEqual(ALL);
    expect(b[0].usual).toBe("idli or dosa (Mon–Fri); poha or upma (Sat, Sun)");
  });
  it("the same usual food twice is said once", () => {
    const h = applyChanges(emptyHousehold(), { routine: { slots: { upsert: [
      { name: "Lunch", usual: "rajma chawal", weekdays: ["Sat"] }, { name: "lunch", usual: "Rajma chawal", weekdays: ["Sun"] }] } } } as Changes, TODAY);
    const l = h.routine.meals.filter((m) => m.name.toLowerCase() === "lunch");
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ usual: "Rajma chawal", weekdays: ["Sat", "Sun"] });
  });
});

describe("nutrition: tracking, targets and counts", () => {
  const withDad = () => applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "dad", kind: "person", name: "Dad" }] } }, TODAY);
  const dad = (h: ReturnType<typeof withDad>) => h.tree.find((n) => n.id === "dad")!;
  // Owner, 16 Dec: tracking is one switch for the family, kept on the household node; every person is tracked while it is on.
  const home = (h: ReturnType<typeof withDad>) => h.tree.find((n) => n.kind === "household")!;
  it("track sets the family's switch on the household node, and a node upsert keeps it", () => {
    const h = applyChanges(withDad(), { nutrition: { track: true } }, TODAY);
    expect([home(h).nutrition, dad(h).nutrition]).toEqual([{ on: true }, undefined]);
    expect(tracked(h).map((n) => n.id)).toEqual(["dad"]);
    const again = applyChanges(h, { tree: { upsert: [{ id: "household", about: ["a joint family"] }] } }, TODAY);
    expect(home(again).nutrition).toEqual({ on: true });
    const off = applyChanges(again, { nutrition: { track: false } }, TODAY);
    expect([home(off).nutrition, tracked(off)]).toEqual([{ on: false }, []]);
  });
  it("tracking on covers every person, a person added later too", () => {
    const h = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "a", kind: "person", name: "A" }, { id: "b", kind: "person", name: "B" }] }, nutrition: { track: true } }, TODAY);
    expect(tracked(h).map((n) => n.id)).toEqual(["a", "b"]);
    expect(tracked(applyChanges(h, { tree: { upsert: [{ id: "c", kind: "person", name: "C" }] } }, TODAY)).map((n) => n.id)).toEqual(["a", "b", "c"]);
  });
  it("target upsert gets a stable id and no level (any number is firm), and a restated one replaces it whole", () => {
    let h = applyChanges(withDad(), { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "protein_g", min: 60, max: 90, said: { quote: "doctor says 60 g protein" } }] } } }, TODAY);
    expect(dad(h).targets).toEqual([{ id: "dad:protein_g", nutrient: "protein_g", min: 60, max: 90, said: { quote: "doctor says 60 g protein", by: null, on: TODAY } }]);
    h = applyChanges(h, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "protein_g", min: 70 }] } } }, TODAY);
    expect(dad(h).targets).toMatchObject([{ id: "dad:protein_g", min: 70 }]);
    expect(dad(h).targets![0]).not.toHaveProperty("level");
    expect(dad(h).targets![0]).not.toHaveProperty("max");
    expect(dad(applyChanges(h, { nutrition: { targets: { remove: ["dad:protein_g"] } } }, TODAY)).targets).toEqual([]);
  });
  it("a said count is saved with tracking off", () => {
    const h = applyChanges(withDad(), { nutrition: { portions: { upsert: [{ node: "dad", dish: "paratha", count: 2, unit: "piece", said: { quote: "Dad has 2 parathas" } }] } } }, TODAY);
    expect(dad(h).nutrition).toBeUndefined();
    expect(dad(h).portions).toEqual([{ dish: "paratha", count: 2, unit: "piece", by: "family", said: { quote: "Dad has 2 parathas", by: null, on: TODAY } }]);
  });
  it("a family count replaces the same row, not another meal's or an extra", () => {
    const up = (u: object) => ({ nutrition: { portions: { upsert: [{ node: "dad", ...u }] } } }) as Changes;
    let h = applyChanges(withDad(), up({ dish: "roti", count: 2 }), TODAY);
    h = applyChanges(h, up({ dish: "Roti", count: 2, meal: "Dinner" }), TODAY);
    h = applyChanges(h, up({ dish: "tea", extra: "sugar", count: 2, unit: "tsp" }), TODAY);
    h = applyChanges(h, up({ dish: "roti", count: 3 }), TODAY);
    expect(dad(h).portions!.map((r) => [r.dish, r.extra ?? null, r.meal ?? null, r.count])).toEqual([["Roti", null, "Dinner", 2], ["tea", "sugar", null, 2], ["roti", null, null, 3]]);
    h = applyChanges(h, { nutrition: { portions: { remove: [{ node: "dad", dish: "roti", meal: "Dinner" }] } } }, TODAY);
    expect(dad(h).portions!.map((r) => r.count)).toEqual([2, 3]);
  });
  it("a count that is not above zero is not saved", () => {
    const h = applyChanges(withDad(), { nutrition: { portions: { upsert: [{ node: "dad", dish: "roti", count: 0 }] } } }, TODAY);
    expect(dad(h).portions).toBeUndefined();
  });
});

describe("nutrition: one target per person and nutrient", () => {
  const people = () => applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "a", kind: "person", name: "A" }, { id: "b", kind: "person", name: "B" }] } }, TODAY);
  it("a model-supplied id then a restatement leaves exactly one target", () => {
    let h = applyChanges(people(), { nutrition: { targets: { upsert: [{ node: "a", id: "made-up", nutrient: "kcal", max: 2000 }] } } }, TODAY);
    h = applyChanges(h, { nutrition: { targets: { upsert: [{ node: "a", nutrient: "kcal", max: 1800 }] } } }, TODAY);
    expect(h.tree.find((n) => n.id === "a")!.targets).toMatchObject([{ id: "a:kcal", max: 1800 }]);
  });
  it("a group upsert gives each person their own id", () => {
    const h = applyChanges(people(), { nutrition: { targets: { upsert: [{ node: "household", id: "same", nutrient: "protein_g", min: 50 }] } } }, TODAY);
    expect(h.tree.filter((n) => n.kind === "person").map((n) => n.targets!.map((t) => t.id))).toEqual([["a:protein_g"], ["b:protein_g"]]);
  });
  it("with tracking on, a target or a count counts as a change; with it off, a count does not; the switch as it is changes nothing", () => {
    const h = applyChanges(people(), { nutrition: { track: true } }, TODAY);
    expect(changesAnything({ nutrition: { targets: { upsert: [{ node: "a", nutrient: "kcal", max: 1800 }] } } }, h)).toBe(true);
    expect(changesAnything({ nutrition: { portions: { upsert: [{ node: "b", dish: "roti", count: 2 }] } } }, h)).toBe(true);
    expect(changesAnything({ nutrition: { portions: { upsert: [{ node: "b", dish: "roti", count: 2 }] } } }, people())).toBe(false);
    expect(changesAnything({ nutrition: { dishes: [{ dish: "dal", per: { kcal: 1 }, quote: "q" }] } }, h)).toBe(false);
    expect([changesAnything({ nutrition: { track: true } }, h), changesAnything({ nutrition: { track: false } }, h), changesAnything({ nutrition: { track: true } }, people())]).toEqual([false, true, true]);
  });
});
