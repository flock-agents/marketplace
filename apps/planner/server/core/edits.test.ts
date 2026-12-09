import { describe, expect, it } from "bun:test";
import { attributeQuotes, applyChanges, changesAnything, freshId, nameSpeakers, relationWord } from "./edits";
import { emptyHousehold } from "./householdStore";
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
      where: { upsert: [{ who: "shiva", meal: "Lunch", weekdays: ["Mon"], where: "packed" }] } } }, TODAY);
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
    const d = applyChanges(c, { routine: { cooks: { upsert: [{ id: morning, cook: "Ekta", days: "Sundays", meals: ["Lunch"] }] } } }, TODAY);
    expect(d.routine.cooks).toHaveLength(3);
  });

  it("the same id on a different person, meal or place is a new item, never an overwrite", () => {
    const one = applyChanges(emptyHousehold(), { routine: { where: { upsert: [{ id: "kritika-lunch", who: "kritika", meal: "Lunch", weekdays: ["Mon", "Tue"], where: "packed" }] } } }, TODAY);
    const two = applyChanges(one, { routine: { where: { upsert: [{ id: "kritika-lunch", who: "kritika", meal: "Lunch", weekdays: ["Sat", "Sun"], where: "home" }] } } }, TODAY);
    expect(two.routine.where.map((w) => [w.where, w.weekdays])).toEqual([["packed", ["Mon", "Tue"]], ["home", ["Sat", "Sun"]]]);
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
      expect(changesAnything(again({ said: { quote: "Replace it", by: "Shiva" } }), h)).toBe(false);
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
      expect(changesAnything(up({ id: "son", kind: "person", name: "Aarav", parent: "household", about: classes, said: [{ quote: "Skating class Tue Thu", by: "Ankita" }] }), h)).toBe(false);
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
    const said = [{ quote: "Can we setup the school reminders", by: "Shiva" }] as never;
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
    { who: "Viru", text: "Tell Ekta she needs to take care of groceries this week" },
    { who: "Ekta", text: "Viru hi" },
    { who: "Ekta", text: "Yo" },
    { who: "Assistant", text: "Which meals does the cook make?" },
    { who: "Family", text: "We are vegetarian at home" },
  ];
  const node = (id: string, quote: string, by: string) => ({ id, kind: "person" as const, name: id, said: [{ quote, by }] });

  it("a quote takes its line's speaker, never the setup person", () => {
    const c = attributeQuotes({ tree: { upsert: [node("ekta", "she needs to take care of groceries this week", "Ekta")] } }, lines, "Assistant");
    expect(c.tree!.upsert![0].said).toEqual([{ quote: "she needs to take care of groceries this week", by: "Viru" }]);
  });

  it("greetings and the assistant's words are no quotes", () => {
    const c = attributeQuotes({ tree: { upsert: [node("viru", "Viru hi", "Ekta"), node("household", "Yo", "Ekta"), node("cook", "Which meals does the cook make?", "Ekta")] } }, lines, "Assistant");
    expect(c.tree!.upsert!.map((n) => n.said)).toEqual([[], [], []]);
  });

  it("a need's quote: by its line, null for a line from no one known; a quote in no line keeps the read's", () => {
    const c = attributeQuotes({ needs: { upsert: [
      { node: "household", text: "vegetarian", hard: true, said: { quote: "We are vegetarian", by: "Ekta" } },
      { node: "household", text: "light dinners", hard: false, said: { quote: "keep it light", by: "Ekta" } },
    ] } }, lines, "Assistant");
    expect(c.needs!.upsert!.map((u) => u.said)).toEqual([{ quote: "We are vegetarian", by: null }, { quote: "keep it light", by: "Ekta" }]);
  });
});

describe("nameSpeakers", () => {
  // Owner, 7 Dec: Ekta said "I live with my husband and our 2 year old toddler" (node "husband", name "husband"); her husband
  // Viru, added in Flock as her spouse, later wrote in the Family group and a second node "Viru" was made.
  const ekta = () => applyChanges(emptyHousehold(), { tree: { upsert: [
    { id: "self", kind: "person", name: "Ekta" }, { id: "husband", kind: "person", name: "husband" }, { id: "toddler", kind: "person", name: "Aarav" },
  ] } }, TODAY);

  it("a speaker with a relation takes the node known only by that relation: its name becomes theirs, its id stays", () => {
    const h = nameSpeakers(ekta(), [{ who: "Viru", relation: "spouse", text: "I'll have soup for dinner" }], "Assistant");
    expect(h.tree.find((n) => n.id === "husband")!.name).toBe("Viru");
    expect(h.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "husband", "toddler"]);
    // The read then upserts Viru by the saved node: no second node.
    const after = applyChanges(h, { tree: { upsert: [{ id: "husband", said: [{ quote: "I'll have soup for dinner", by: "Viru" }] }] },
      needs: { upsert: [{ node: "Viru", text: "soup for dinner" }] } }, TODAY);
    expect(after.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "husband", "toddler"]);
    expect(after.tree.find((n) => n.id === "husband")!.needs.map((x) => x.text)).toEqual(["soup for dinner"]);
  });

  it("the same word, a word of the same kin and sex, or Flock's own phrasing all match", () => {
    for (const relation of ["husband", "Spouse", "my husband", "partner", "hubby"])
      expect(nameSpeakers(ekta(), [{ who: "Viru", relation }], "Assistant").tree.find((n) => n.id === "husband")!.name, relation).toBe("Viru");
    expect(relationWord("mother in law")).toBe("mother-in-law");
    expect(relationWord("our cook")).toBe("");
  });

  it("changes nothing for a speaker the tree knows by name, with no relation, of another kin or sex, or the assistant's lines", () => {
    const h = ekta();
    for (const l of [{ who: "Ekta", relation: "spouse" }, { who: "Viru" }, { who: "Viru", relation: "wife" }, { who: "Viru", relation: "son" },
      { who: "Viru", relation: "our cook" }, { who: "Assistant", relation: "spouse" }, { who: "Family", relation: "spouse" }])
      expect(nameSpeakers(h, [l], "Assistant"), JSON.stringify(l)).toBe(h);
  });

  it("a relation node already named is never renamed, and two that could be them leave both as they are", () => {
    const named = applyChanges(ekta(), { tree: { upsert: [{ id: "husband", name: "Rohan" }] } }, TODAY);
    expect(nameSpeakers(named, [{ who: "Viru", relation: "spouse" }], "Assistant")).toBe(named);
    const two = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "mother", kind: "person", name: "mother" }, { id: "dad", kind: "person", name: "dad" }] } }, TODAY);
    expect(nameSpeakers(two, [{ who: "Asha", relation: "parent" }], "Assistant")).toBe(two);
    expect(nameSpeakers(two, [{ who: "Asha", relation: "mother" }], "Assistant").tree.find((n) => n.id === "mother")!.name).toBe("Asha");
    expect(nameSpeakers(two, [{ who: "Raj", relation: "father" }], "Assistant").tree.find((n) => n.id === "dad")!.name).toBe("Raj");
  });
});
