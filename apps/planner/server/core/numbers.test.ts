import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { PORTIONS_SYSTEM, defaultPortions, familyNumbers, fillPortions, portionPeople, readNumbers } from "./numbers";
import { householdFacts } from "./setup";

const node = (id: string, name: string, about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, said: [], presence: { usuallyHome: true }, needs: [], nutrition: { on: true } });
const H = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [] },
  node("baby", "Mia"), node("kid", "Ravi", ["4 years old"]), node("father-in-law", "Raman"), node("me", "Lata")] } as any;
const row = (dish: string, unit = "piece") => ({ dish, unit, kcal: 100, protein_g: 3, carbs_g: 20, fat_g: 1, fibre_g: 2 });

describe("portionPeople", () => {
  it("reads stage from Flock age, then about, then relation", () => {
    const facts = householdFacts({ "household.people": [{ name: "Mia", age: 2 }] });
    const p = Object.fromEntries(portionPeople(H, facts).map((x) => [x.id, x]));
    expect(p.baby.stage).toBe("toddler");
    expect(p.baby.age).toBe(2);
    expect(p.kid.stage).toBe("child");
    expect(p["father-in-law"].stage).toBe("elder");
    expect(p.me.stage).toBeNull();
  });
});

describe("readNumbers", () => {
  it("keeps valid rows", async () => {
    const ask: Ask = async () => ({ ok: true, json: { dishes: [row("Phulka"), row("Thing", "bucket")] } as any });
    const r = await readNumbers(ask, ["Phulka", "Thing"]);
    expect(r.ok && r.json.map((x) => x.dish)).toEqual(["Phulka"]);
  });
  it("splits past 40", async () => {
    let calls = 0;
    const ask: Ask = async (_p, prompt) => { calls++; const d = JSON.parse(prompt.user.split("\n")[1]); return { ok: true, json: { dishes: d.map((x: string) => row(x)) } as any }; };
    const r = await readNumbers(ask, Array.from({ length: 45 }, (_, i) => `D${i}`));
    expect(calls).toBe(2);
    expect(r.ok && r.json.length).toBe(45);
  });
});

const dad = { id: "dad", name: "Dad", relation: "father", stage: "adult" as const, age: null, about: [], needs: [], said: [],
  dishes: [{ dish: "Aloo paratha", unit: "piece" as const }, { dish: "Curd", unit: "bowl" as const }, { dish: "Dal", unit: "bowl" as const }] };

describe("defaultPortions (round 6: per dish, in the dish's unit)", () => {
  it("keeps a model row for each dish asked that the answer counts; a missing, zero or unasked dish is dropped", async () => {
    const ask: Ask = async () => ({ ok: true, json: { people: [{ id: "dad", portions: [{ dish: "aloo paratha", count: 2 }, { dish: "Curd", count: 0.5 }, { dish: "Dal", count: 0 }, { dish: "Cake", count: 1 }] },
      { id: "ghost", portions: [{ dish: "Curd", count: 1 }] }] } as any });
    const r = await defaultPortions(ask, [dad]);
    expect(r.ok && r.json).toEqual({ dad: [{ dish: "Aloo paratha", count: 2, unit: "piece", by: "model" }, { dish: "Curd", count: 0.5, unit: "bowl", by: "model" }] });
  });
  it("the prompt works for any cuisine: life stages, no food kinds or one cuisine's dishes as anchors (round 6)", () => {
    for (const gone of ["roti", "rice", "dal", "sabzi", "bread", "Indian"]) expect(PORTIONS_SYSTEM.toLowerCase()).not.toContain(gone.toLowerCase());
    for (const said of ["life stage", "toddler", "child", "teen", "elder", "unit given for that dish"]) expect(PORTIONS_SYSTEM).toContain(said);
  });
  it("fillPortions: one call for the tracked people's dishes with numbers and none yet; a failed call keeps nothing", async () => {
    const h = { ...H, routine: { meals: [], where: [], cooks: [], words: [] }, tree: [H.tree[0], { ...node("dad", "Dad"), portions: [{ dish: "Curd", count: 1, by: "family" }] }, { ...node("mom", "Mom"), nutrition: { on: false } }] } as any;
    const plan = [{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Aloo paratha", "Curd", "Mystery"], plates: [{ who: "household", dishes: ["Aloo paratha", "Curd", "Mystery"] }] }] as any;
    const numbersOf = (d: string) => (d === "Mystery" ? null : { unit: d === "Curd" ? "bowl" : "piece", per: { kcal: 1, protein_g: 1, carbs_g: 1, fat_g: 1, fibre_g: 1 }, from: "model" }) as any;
    const asked: string[] = [];
    const ok: Ask = async (purpose, prompt) => { asked.push(`${purpose} ${prompt.user}`); return { ok: true, json: { people: [{ id: "dad", portions: [{ dish: "Aloo paratha", count: 2 }] }] } as any }; };
    const got = await fillPortions(ok, h, plan, numbersOf, null);
    expect(asked).toHaveLength(1);
    // Only Dad (tracked), only the dish with numbers and no portion: Curd is the family's, Mystery has no numbers yet.
    expect(asked[0]).toContain('"dishes":[{"dish":"Aloo paratha","unit":"piece"}]');
    expect(asked[0]).not.toContain("Mom");
    expect(got.household.tree.find((n: any) => n.id === "dad").portions).toEqual([{ dish: "Curd", count: 1, by: "family" }, { dish: "Aloo paratha", count: 2, unit: "piece", by: "model" }]);
    // Nothing missing any more: no call.
    expect((await fillPortions(ok, got.household, plan, numbersOf, null)).added.size).toBe(0);
    expect(asked).toHaveLength(1);
    const failed = await fillPortions(async () => ({ ok: false, code: "down", message: "down" }) as any, h, plan, numbersOf, null);
    expect(failed.household).toBe(h);
    expect(failed.added.size).toBe(0);
  });
});

describe("familyNumbers (final review I3)", () => {
  const all = { kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 };
  const kept = { unit: "bowl" as const, per: all, from: "model" as const };
  it("converts their unit to the kept one and keeps the nutrients they did not give", () => {
    expect(familyNumbers(kept, { unit: "cup", per: { kcal: 200 } })).toEqual({ unit: "bowl", per: { ...all, kcal: 150 } });
    expect(familyNumbers(kept, { per: { protein_g: 14 } })).toEqual({ unit: "bowl", per: { ...all, protein_g: 14 } });
  });
  it("nothing kept: all five and a unit", () => {
    expect(familyNumbers(null, { unit: "cup", per: { kcal: 200 } })).toBeNull();
    expect(familyNumbers(null, { unit: "cup", per: all })).toEqual({ unit: "cup", per: all });
    expect(familyNumbers(null, { per: all })).toBeNull();
  });
  it("a piece and a volume never convert: only a whole set is kept, in their unit", () => {
    expect(familyNumbers(kept, { unit: "piece", per: { kcal: 90 } })).toBeNull();
    expect(familyNumbers(kept, { unit: "piece", per: all })).toEqual({ unit: "piece", per: all });
  });
});
