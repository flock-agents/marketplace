// One person, one entry (owner, 8 Dec): Manish's "my dad" in Lata's home is the saved father-in-law, a speaker's own words go on
// their own entry, and Navi's family of three is three people. Written from what the families said, then the code.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { applyChanges, findPerson, ownerRelation } from "./edits";
import { emptySetup } from "./householdStore";
import type { Household, TreeNode } from "./types";

const NOW = () => new Date("2026-12-08T12:00:00");
const said = (quote: string, by = "Lata") => ({ quote, by, on: "2026-12-01" });
const need = (id: string, text: string) => ({ id, text, meals: [], days: null, from: null, to: null, hard: true, scope: "plate", said: said(text) });
const person = (id: string, name: string, needs: object[] = []) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] }) as unknown as TreeNode;
const HOUSEHOLD_NODE = { id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [] } as unknown as TreeNode;
const ROUTINE = { meals: [{ name: "Lunch", usual: "rice sambar" }], where: [], cooks: [], words: [] };
const WEIGHTS = { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 };
const house = (tree: TreeNode[]): Household => ({ tree: [HOUSEHOLD_NODE, ...tree], routine: ROUTINE, weights: WEIGHTS } as unknown as Household);

async function tell(h: Household, read: object, line: { who: string; relation: string; text: string }) {
  const model = fakeModel({ read: [{ answered: [], saved: [], plan_ok: false, touches: [], ...read }] });
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: h, setup: { ...stored.setup, firstPlan: { from: "2026-12-08", to: "2026-12-14" } } }, "test");
  await k.op("tell", { lines: [line] });
  return k.planner.week.households.load().household;
}

describe("ownerRelation: the speaker's word, as the planner's owner would say it", () => {
  it("translates through the speaker's relation", () => {
    expect(ownerRelation("husband", "father")).toBe("father-in-law");
    expect(ownerRelation("husband", "dad")).toBe("father-in-law");
    expect(ownerRelation("husband", "mother")).toBe("mother-in-law");
    expect(ownerRelation("husband", "wife")).toBe("self");
    expect(ownerRelation("husband", "self")).toBe("husband");
    expect(ownerRelation("husband", "son")).toBe("son");
    expect(ownerRelation("wife", "husband")).toBe("self");
    expect(ownerRelation("husband", "father-in-law")).toBe("father");
  });
  it("is empty when unknown", () => {
    expect(ownerRelation("", "father")).toBe("");
    expect(ownerRelation("son", "father")).toBe("");
    expect(ownerRelation("husband", "cousin")).toBe("");
  });
});

describe("findPerson", () => {
  const tree = [person("self", "Lata"), person("father-in-law", "Appa"), person("father", "my dad")];
  it("by name first, then by the relation's id", () => {
    expect(findPerson(tree, { name: "appa", relation: "father" })?.id).toBe("father-in-law");
    expect(findPerson(tree, { name: "", relation: "father-in-law" })?.id).toBe("father-in-law");
    expect(findPerson(tree, { name: "Meera", relation: "daughter" })).toBeNull();
  });
});

describe("applyChanges resolves a new person to the one already saved", () => {
  it("a new id with a saved person's name changes that person, in their needs and where too", () => {
    const h = applyChanges(house([person("self", "Lata"), person("father-in-law", "Appa")]), {
      tree: { upsert: [{ id: "dad", kind: "person", name: "Appa", about: ["70"] }] },
      needs: { upsert: [{ node: "dad", text: "no mushrooms" }] },
      routine: { where: { upsert: [{ who: "dad", meal: "Lunch", weekdays: ["Mon"], where: "home" }] } } }, "2026-12-08");
    expect(h.tree.map((n) => n.id)).toEqual(["household", "self", "father-in-law"]);
    expect(h.tree[2].needs.map((x) => x.text)).toEqual(["no mushrooms"]);
    expect(h.routine.where[0].who).toBe("father-in-law");
  });
});

describe("Manish's words in Lata's home", () => {
  const lata = () => house([person("self", "Lata", [need("two-eggs", "Two boiled eggs for her lunch")]), person("husband", "Manish"), person("son", "Yash"),
    person("father-in-law", "Appa", [need("no-eggs", "No eggs or mushrooms")])]);
  it("\"my dad has lunch at home\" is the saved father-in-law, no second dad", async () => {
    const h = await tell(lata(), { tree: { upsert: [{ id: "father", kind: "person", name: "Dad", said: [{ quote: "my dad has lunch at home" }] }] },
      routine: { where: { upsert: [{ who: "father", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "home" }] } } },
      { who: "Manish", relation: "husband", text: "my dad has lunch at home" });
    expect(h.tree.find((n) => n.id === "father")).toBeUndefined();
    expect(h.routine.where.map((w) => w.who)).toEqual(["father-in-law"]);
    expect(h.tree.find((n) => n.id === "father-in-law")!.needs.map((x) => x.text)).toEqual(["No eggs or mushrooms"]);
  });
  it("\"I also take my four eggs\" is Manish's need, not Lata's", async () => {
    const h = await tell(lata(), { needs: { upsert: [{ node: "self", text: "Four boiled eggs with his packed lunch", said: { quote: "I also take my four eggs" } }] } },
      { who: "Manish", relation: "husband", text: "I also take my four eggs" });
    expect(h.tree.find((n) => n.id === "husband")!.needs.map((x) => x.text)).toEqual(["Four boiled eggs with his packed lunch"]);
    expect(h.tree.find((n) => n.id === "self")!.needs.map((x) => x.text)).toEqual(["Two boiled eggs for her lunch"]);
  });
  it("what is said of someone else stays on them, even with \"my\"", async () => {
    const h = await tell(lata(), { needs: { upsert: [{ node: "son", text: "no onion", said: { quote: "my son does not eat onion" } }] } },
      { who: "Manish", relation: "husband", text: "my son does not eat onion" });
    expect(h.tree.find((n) => n.id === "son")!.needs.map((x) => x.text)).toEqual(["no onion"]);
  });
  it("the owner's own \"my dad\" is not translated", async () => {
    const h = await tell(house([person("self", "Lata"), person("father", "Papa")]), { tree: { upsert: [{ id: "father", kind: "person", about: ["retired"] }] } },
      { who: "Lata", relation: "", text: "my dad is retired" });
    expect(h.tree.map((n) => n.id)).toEqual(["household", "self", "father"]);
  });
});

describe("only what is about the speaker moves, and only their own words are translated", () => {
  const home = () => house([person("self", "Lata"), person("husband", "Manish"), person("son", "Yash"), person("father-in-law", "Appa")]);
  for (const text of ["I want Yash to have milk daily", "Lata and I don't eat onion on Tuesdays", "I think he needs less sugar"]) {
    it(`"${text}" stays where the read put it`, async () => {
      const h = await tell(home(), { needs: { upsert: [{ node: "son", text: "milk daily", said: { quote: text } }] } }, { who: "Manish", relation: "husband", text });
      expect(h.tree.find((n) => n.id === "son")!.needs.map((x) => x.text)).toEqual(["milk daily"]);
      expect(h.tree.find((n) => n.id === "husband")!.needs).toEqual([]);
    });
  }
  it("a group or third-person word keeps the need where the read put it", async () => {
    const a = await tell(home(), { needs: { upsert: [{ node: "household", text: "no onion", everyone: false, said: { quote: "I'd like us to skip onion" } }] } }, { who: "Manish", relation: "husband", text: "I'd like us to skip onion" });
    expect(a.tree.find((n) => n.id === "household")!.needs.map((x) => x.text)).toEqual(["no onion"]);
    const b = await tell(home(), { needs: { upsert: [{ node: "self", text: "less sugar", said: { quote: "I think he needs less sugar" } }] } }, { who: "Manish", relation: "husband", text: "I think he needs less sugar" });
    expect(b.tree.find((n) => n.id === "self")!.needs.map((x) => x.text)).toEqual(["less sugar"]);
    expect(b.tree.find((n) => n.id === "husband")!.needs).toEqual([]);
  });
  it("a first-person need the read left on the owner, naming no one, still moves", async () => {
    const h = await tell(home(), { needs: { upsert: [{ node: "self", text: "no onion", said: { quote: "I don't eat onion" } }] } }, { who: "Manish", relation: "husband", text: "I don't eat onion" });
    expect(h.tree.find((n) => n.id === "husband")!.needs.map((x) => x.text)).toEqual(["no onion"]);
  });
  it("a batch with the owner's line too leaves the id as the model gave it", async () => {
    const model = fakeModel({ read: [{ answered: [], saved: [], plan_ok: false, touches: [], tree: { upsert: [{ id: "father", kind: "person", name: "Papa", about: ["coming Sunday"] }] } }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: home(), setup: { ...stored.setup, firstPlan: { from: "2026-12-08", to: "2026-12-14" } } }, "test");
    await k.op("tell", { lines: [{ who: "Lata", text: "my dad is coming Sunday" }, { who: "Manish", relation: "husband", text: "ok sounds good" }] });
    expect(k.planner.week.households.load().household.tree.map((n) => n.id)).toContain("father");
  });
});

describe("findPerson keeps two real names apart", () => {
  it("a new id with another name is not the saved person of that relation", () => {
    const tree = [person("father", "Ravi")];
    expect(findPerson(tree, { name: "Kiran", relation: "father" })).toBeNull();
    expect(findPerson(tree, { name: "", relation: "father" })?.id).toBe("father");
    expect(findPerson([person("father", "my dad")], { name: "Kiran", relation: "father" })?.id).toBe("father");
  });
});

describe("Navi's family of three is three people", () => {
  it("his wife is Jaya (self), his son is added once", async () => {
    const h = await tell(house([person("self", "Jaya"), person("naveen", "Naveen")]), { tree: { upsert: [
      { id: "wife", kind: "person", name: "Jaya" }, { id: "son", kind: "person", name: "Chirag", about: ["4 years old"] }] } },
      { who: "Navi", relation: "husband", text: "We are a family of three, myself, my wife Jaya, and my four-year-old son Chirag" });
    expect(h.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "naveen", "son"]);
  });
  it("even when the model sends only the speaker's word (no name)", async () => {
    const h = await tell(house([person("self", "Jaya"), person("naveen", "Naveen")]), { tree: { upsert: [{ id: "wife", kind: "person" }, { id: "son", kind: "person", name: "Chirag" }] } },
      { who: "Navi", relation: "husband", text: "We are a family of three, myself, my wife Jaya, and my four-year-old son Chirag" });
    expect(h.tree.filter((n) => n.kind === "person").map((n) => n.id)).toEqual(["self", "naveen", "son"]);
  });
});

describe("old duplicates still load, and stay", () => {
  it("father and father-in-law both load; \"my dad\" from Manish goes to father-in-law, father is as it was", async () => {
    const both = house([person("self", "Lata"), person("husband", "Manish"),
      person("father-in-law", "my father-in-law"), person("father", "my dad", [need("no-eggs", "No eggs or mushrooms for him")])]);
    const h = await tell(both, { tree: { upsert: [{ id: "father", kind: "person", about: ["has lunch at home"] }] } },
      { who: "Manish", relation: "husband", text: "my dad has lunch at home" });
    expect(h.tree.map((n) => n.id)).toEqual(["household", "self", "husband", "father-in-law", "father"]);
    expect(h.tree.find((n) => n.id === "father-in-law")!.about).toEqual(["has lunch at home"]);
    expect(h.tree.find((n) => n.id === "father")!.about).toEqual([]);
  });
  it("named Appa, by name first", () => {
    const tree = [person("father-in-law", "Appa"), person("father", "my dad")];
    expect(findPerson(tree, { name: "Appa", relation: "father" })?.id).toBe("father-in-law");
  });
});

// Portions leftover B (owner, 17 Dec): a stage a message changes (the read gives a sex now) sizes that person's model rows again at
// the new stage: a catalog dish from the catalog, the rest cleared for the numbers read. Family rows stay.
describe("a stage changed by a message", () => {
  it("sizes the person's model rows of another stage again; family rows stay", async () => {
    const { catalogNumbers } = await import("./catalog");
    const viru = { ...person("self", "Viru"), adult: true, portions: [{ dish: "Idli", count: 3.5, unit: "piece", by: "model", stage: "adult" },
      { dish: "Mushroom soup", count: 1, unit: "katori", by: "model", stage: "adult" }, { dish: "Phulka", count: 2, by: "family" }] } as unknown as TreeNode;
    const h = await tell(house([viru]), { tree: { upsert: [{ id: "self", kind: "person", sex: "man" }] } }, { who: "Viru", relation: "", text: "I'm Ekta's husband" });
    const me = h.tree.find((n) => n.id === "self")!;
    expect(me.sex).toBe("man");
    expect(me.portions).toEqual([{ dish: "Idli", count: catalogNumbers("Idli")!.man, unit: "piece", by: "model", stage: "man" }, { dish: "Phulka", count: 2, by: "family" }]);
  });
});
