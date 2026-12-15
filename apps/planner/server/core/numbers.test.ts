import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { defaultPortions, portionPeople, readNumbers } from "./numbers";
import { householdFacts } from "./setup";

const node = (id: string, name: string, about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, said: [], presence: { usuallyHome: true }, needs: [], nutrition: { on: true } });
const H = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [] },
  node("baby", "Mia"), node("kid", "Ravi", ["4 years old"]), node("father-in-law", "Raman"), node("me", "Lata")] } as any;
const row = (dish: string, kind = "bread") => ({ dish, kind, kcal: 100, protein_g: 3, carbs_g: 20, fat_g: 1, fibre_g: 2 });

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
    const ask: Ask = async () => ({ ok: true, json: { dishes: [{ ...row("Phulka"), unit: "piece" }, row("Thing", "bucket")] } as any });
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

describe("defaultPortions", () => {
  it("returns per person", async () => {
    const ask: Ask = async () => ({ ok: true, json: { people: [{ id: "dad", portions: [{ kind: "bread", count: 3 }, { kind: "nope", count: 1 }, { kind: "rice", count: 0 }] }] } as any });
    const r = await defaultPortions(ask, [{ id: "dad", name: "Dad", relation: "father", stage: "adult", age: null, about: [], needs: [], said: [] }]);
    expect(r.ok && r.json).toEqual({ dad: [{ kind: "bread", count: 3, unit: "piece", by: "model" }] });
  });
});
