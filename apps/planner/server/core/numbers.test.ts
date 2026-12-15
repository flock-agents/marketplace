import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { PORTION_KINDS } from "./nutrition";
import { PORTIONS_SCHEMA, PORTIONS_SYSTEM, defaultPortions, portionPeople, readNumbers } from "./numbers";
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

const KIND_COUNTS = { bread: 3, rice: 1, dal_curry: 1, dry_sabzi: 1, side: 0.5, one_dish: 1.5, pieces: 3, drink: 1, sweet: 1 };
const dad = { id: "dad", name: "Dad", relation: "father", stage: "adult" as const, age: null, about: [], needs: [], said: [] };

describe("defaultPortions", () => {
  it("defaultPortions keeps a row for every kind", async () => {
    const ask: Ask = async () => ({ ok: true, json: { people: [{ id: "dad", portions: KIND_COUNTS }, { id: "ghost", portions: KIND_COUNTS }] } as any });
    const r = await defaultPortions(ask, [dad]);
    expect(r.ok && r.json).toEqual({ dad: [
      { kind: "bread", count: 3, unit: "piece", by: "model" }, { kind: "rice", count: 1, unit: "cup", by: "model" },
      { kind: "dal_curry", count: 1, unit: "bowl", by: "model" }, { kind: "dry_sabzi", count: 1, unit: "bowl", by: "model" },
      { kind: "side", count: 0.5, unit: "bowl", by: "model" }, { kind: "one_dish", count: 1.5, unit: "cup", by: "model" },
      { kind: "pieces", count: 3, unit: "piece", by: "model" }, { kind: "drink", count: 1, unit: "cup", by: "model" },
      { kind: "sweet", count: 1, unit: "piece", by: "model" }] });
  });
  it("defaultPortions drops a missing or zero kind", async () => {
    const { rice: _r, ...rest } = KIND_COUNTS;
    const ask: Ask = async () => ({ ok: true, json: { people: [{ id: "dad", portions: { ...rest, sweet: 0 } }] } as any });
    const warn = console.warn;
    const warned: string[] = [];
    console.warn = (...a: unknown[]) => { warned.push(a.join(" ")); };
    let r: Awaited<ReturnType<typeof defaultPortions>>;
    try { r = await defaultPortions(ask, [dad]); } finally { console.warn = warn; }
    expect(warned.length).toBe(1);
    expect(warned[0]).toContain("rice");
    expect(warned[0]).toContain("sweet");
    const kinds = r.ok ? r.json.dad.map((x) => x.kind) : [];
    expect(kinds).not.toContain("rice");
    expect(kinds).not.toContain("sweet");
    expect(kinds.length).toBe(7);
  });
  it("portions prompt has no 'only kinds' rule and names the adult anchor", () => {
    expect(PORTIONS_SYSTEM).not.toContain("Only kinds");
    expect(PORTIONS_SYSTEM).toMatch(/3 rotis/);
    expect((PORTIONS_SCHEMA.properties.people.items.properties.portions as any).required).toEqual([...PORTION_KINDS]);
  });
});
