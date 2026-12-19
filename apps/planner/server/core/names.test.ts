// Owner, 17 Dec: a person with no name of their own is said as the owner says them ("your husband", "the kids"), never as a
// bare word ("for Husband"); a name that arrives later renames the saved person in place (same id, no second person), and the
// stored lines that named them by the placeholder take the name.
import { describe, expect, it } from "bun:test";
import { applyChanges, nameSpeakers, unnamedOfKin } from "./edits";
import { emptyHousehold } from "./householdStore";
import { savedLine, savedRules, recapText } from "./keep";
import { chatName, placeholderWords, sayPeople, unnamedWords } from "./names";
import { dishesFor, mealText, notesFor } from "./render";
import { sayShape } from "./shapes";
import type { Household, Need, PlannedMeal, TreeNode } from "./types";

const TODAY = "2026-12-17";
const node = (id: string, name: string, needs: Need[] = [], about: string[] = []): TreeNode =>
  ({ id, kind: "person", name, parent: "household", about, needs, presence: { usuallyHome: true }, said: [] });
const need = (id: string, text: string, extra: Partial<Need> = {}): Need =>
  ({ id, text, hard: true, scope: "always", meals: [], said: { quote: text, by: null, on: TODAY }, ...extra } as Need);
const house = (tree: TreeNode[]): Household => { const h = emptyHousehold(); return { ...h, tree: [...h.tree, ...tree] }; };

describe("a person with no name of their own, as the family is told them", () => {
  it("a spouse or child word, a description or the bare id reads as the owner says it", () => {
    expect(chatName([node("husband", "Husband")], "husband")).toBe("your husband");
    expect(chatName([node("wife", "wife")], "wife")).toBe("your wife");
    expect(chatName([node("spouse", "spouse")], "spouse")).toBe("your spouse");
    expect(chatName([node("son", "Son")], "son")).toBe("your son");
    expect(chatName([node("daughter", "daughter")], "daughter")).toBe("your daughter");
    expect(chatName([node("toddler", "my little one")], "toddler")).toBe("your little one");
    expect(chatName([node("toddler", "the toddler")], "toddler")).toBe("your toddler");
    expect(chatName([{ ...node("kids", "Kids"), kind: "group" }], "kids")).toBe("the kids");
    expect(chatName([node("husband", "")], "husband")).toBe("your husband");
    expect(chatName([node("son-2", "son-2")], "son-2")).toBe("your son");
    expect(chatName([], "household")).toBe("everyone");
  });
  it("a name of their own is kept, also on a relation id; the owner and parents keep theirs", () => {
    expect(chatName([node("husband", "Rohan")], "husband")).toBe("Rohan");
    expect(chatName([node("aarav", "aarav")], "aarav")).toBe("aarav");
    expect(chatName([node("father", "Dad")], "father")).toBe("Dad");
    expect(chatName([node("appa", "Appa")], "appa")).toBe("Appa");
    expect(unnamedWords(node("self", "Me"))).toBeNull();
    expect(placeholderWords("Meera")).toBeNull();
  });
  it("a stored line's placeholder is said the same way; son-in-law and real names stay", () => {
    const tree = [node("husband", "Husband"), node("toddler", "my little one")];
    expect(sayPeople("Husband doesn't eat onion", tree)).toBe("your husband doesn't eat onion");
    expect(sayPeople("no spice for my little one", tree)).toBe("no spice for your little one");
    expect(sayPeople("the son-in-law visits", [node("son", "Son")])).toBe("the son-in-law visits");
    expect(sayPeople("Rohan doesn't eat onion", [node("husband", "Rohan")])).toBe("Rohan doesn't eat onion");
  });
});

describe("the family's messages and the Week page say them so", () => {
  const tree = [node("self", "Priya"), node("husband", "Husband"), node("toddler", "my little one")];
  const m: PlannedMeal = { date: "2026-12-18", meal: "Breakfast", status: "cook", dishes: ["Poha", "Bread omelette", "Ragi porridge"],
    plates: [{ who: "self", dishes: ["Poha"] }, { who: "husband", dishes: ["Bread omelette"] }, { who: "toddler", dishes: ["Ragi porridge"], note: "mashed soft" }] };
  it("a dish made for them, and a plate's note, name them lower case mid-sentence", () => {
    expect(mealText(m, tree)).toBe("Breakfast: Poha for Priya, Bread omelette for your husband, Ragi porridge for your little one");
    expect(dishesFor(m, tree).map((d) => d.for)).toEqual([["Priya"], ["your husband"], ["your little one"]]);
    expect(notesFor(m, tree)).toEqual(["mashed soft for your little one"]);
  });
  it("the Week page lists them with a capital, the dishes the same as the message", async () => {
    const { boot } = await import("../testkit");
    const k = await boot({ now: () => new Date("2026-12-17T10:00:00") });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: { ...s.household, tree: [...s.household.tree, ...tree] } }, "test");
    k.planner.week.plans.save([m], "app");
    const view = (await k.owner("GET", "/api/weeks/2026-12-14")).body.days.find((d: { date: string }) => d.date === "2026-12-18").meals[0];
    expect(view.people).toEqual(["Priya", "Your husband", "Your little one"]);
    expect(view.dishes.map((d: { for_people: string[] | null }) => d.for_people)).toEqual([["Priya"], ["your husband"], ["your little one"]]);
  });
  it("saved lines, the saved rules list and the recap", () => {
    const h = house([node("husband", "Husband", [need("n1", "Husband doesn't eat onion")])]);
    expect(savedLine({ text: "Husband doesn't eat onion", node: "husband" }, h.tree)).toBe("Saved: your husband doesn't eat onion.");
    expect(savedLine({ text: "no onion", node: "husband" }, h.tree)).toBe("Saved for your husband: no onion.");
    expect(savedRules(h, [], { weekday: null, meal: null }).map((x) => x.label).join("\n")).toContain("your husband doesn't eat onion (your husband)");
    expect(recapText(h)).toContain("Your husband: your husband doesn't eat onion.");
    const shaped = need("n2", "no egg", { node: "toddler", meals: ["Lunch"], shape: { exclude: [{ dish: "egg" }] } } as never);
    expect(sayShape({ ...shaped, node: "toddler" } as Need & { node: string }, [node("toddler", "toddler")])).toStartWith("Saved: your toddler, ");
  });
});

describe("a name that arrives renames the saved person in place", () => {
  const unnamed = () => house([node("husband", "Husband", [need("n1", "Husband doesn't eat onion", { said: { quote: "Husband doesn't eat onion", by: null, on: TODAY } })], ["husband works from home"]),
    node("toddler", "my toddler", [need("n2", "no spice for my toddler")])]);
  it("an upsert by the saved id: same id, the needs' words and about lines take the name, the quotes stay", () => {
    const h = applyChanges(unnamed(), { tree: { upsert: [{ id: "husband", name: "Rohan" }] } }, TODAY);
    const n = h.tree.find((x) => x.id === "husband")!;
    expect(n.name).toBe("Rohan");
    expect(n.needs[0]!.text).toBe("Rohan doesn't eat onion");
    expect(n.needs[0]!.said?.quote).toBe("Husband doesn't eat onion");
    expect(n.about).toEqual(["Rohan works from home"]);
    expect(h.tree.filter((x) => x.kind === "person")).toHaveLength(2);
  });
  it("a new node under a relation id (the read's 'husband' when 'spouse' is saved) is the one saved, its needs moved onto it", () => {
    const base = house([node("spouse", "spouse", [need("n1", "spouse is diabetic")])]);
    const h = applyChanges(base, { tree: { upsert: [{ id: "husband", kind: "person", name: "Rohan" }] }, needs: { upsert: [{ node: "husband", text: "no sugar in tea" }] } }, TODAY);
    const people = h.tree.filter((x) => x.kind === "person");
    expect(people.map((x) => [x.id, x.name])).toEqual([["spouse", "Rohan"]]);
    expect(people[0]!.needs.map((x) => x.text)).toEqual(["Rohan is diabetic", "no sugar in tea"]);
  });
  it("the one unnamed child takes a child's name given under another child word", () => {
    const h = applyChanges(unnamed(), { tree: { upsert: [{ id: "daughter", kind: "person", name: "Meera" }] } }, TODAY);
    expect(h.tree.find((x) => x.id === "toddler")!.name).toBe("Meera");
    expect(h.tree.find((x) => x.id === "toddler")!.needs[0]!.text).toBe("no spice for Meera");
    expect(h.tree.some((x) => x.id === "daughter")).toBe(false);
  });
  it("two unnamed children of the kin: no guess, both kept and the new one added", () => {
    const base = house([node("toddler", "toddler"), node("baby", "baby")]);
    expect(unnamedOfKin(base.tree, "daughter")).toBeNull();
    const h = applyChanges(base, { tree: { upsert: [{ id: "daughter", kind: "person", name: "Meera" }] } }, TODAY);
    expect(h.tree.filter((x) => x.kind === "person").map((x) => x.name)).toEqual(["toddler", "baby", "Meera"]);
  });
  it("of two, the one of exactly that word is the one", () => {
    const base = house([node("son", "son"), node("toddler", "toddler")]);
    expect(unnamedOfKin(base.tree, "son")!.id).toBe("son");
  });
  it("a son is never a daughter; a named child is never renamed; no name, no merge", () => {
    expect(unnamedOfKin([node("son", "son")], "daughter")).toBeNull();
    expect(unnamedOfKin([node("son", "Aarav")], "son")).toBeNull();
    const base = house([node("toddler", "toddler")]);
    const h = applyChanges(base, { tree: { upsert: [{ id: "kid", kind: "person", name: "kid" }] } }, TODAY);
    expect(h.tree.filter((x) => x.kind === "person").map((x) => x.id)).toEqual(["toddler", "kid"]);
  });
  it("Flock naming a speaker (nameSpeakers) rewrites the placeholder in the needs too", () => {
    const h = nameSpeakers(unnamed(), [{ who: "Navi", relation: "spouse" }], "Assistant");
    expect(h.tree.find((x) => x.id === "husband")!.needs[0]!.text).toBe("Navi doesn't eat onion");
  });
});
