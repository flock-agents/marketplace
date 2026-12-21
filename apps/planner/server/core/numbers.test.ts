import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { NUMBERS_SCHEMA, NUMBERS_SYSTEM, familyNumbers, portionPeople, readNumbers } from "./numbers";
import { readUnknownNumbers } from "./loop";
import { householdFacts } from "./setup";
import { memoryStore } from "./ingredients";
import { catalogDishNumbers, catalogNumbers } from "./catalog";
import { stagePortion } from "./stages";

const node = (id: string, name: string, about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, said: [], presence: { usuallyHome: true }, needs: [] });
// Tracking is the family's switch (owner, 16 Dec): on, on the household node.
const H = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [], nutrition: { on: true } },
  node("baby", "Mia"), node("kid", "Ravi", ["4 years old"]), node("father-in-law", "Raman"), node("me", "Lata")] } as any;
const per5 = { kcal: 100, protein_g: 3, carbs_g: 20, fat_g: 1, fibre_g: 2 };
// One unit is 100 g of a food the table knows (per5 per 100 g): no ingredients call.
const row = (dish: string, unit = "piece") => ({ dish, unit, ingredients: [{ name: "Flour", grams: 100 }] });
const src = () => ({ store: memoryStore([{ name: "flour", per: per5, source: "usda:1", at: "" }]) });

describe("portionPeople", () => {
  // Round 7 S6: only Flock's own age gives a stage in code; an age in notes or a relation is the numbers read's to judge.
  it("reads stage from Flock age only, else null", () => {
    const facts = householdFacts({ "household.people": [{ name: "Mia", age: 2 }] });
    const p = Object.fromEntries(portionPeople(H, facts).map((x) => [x.id, x]));
    expect(p.baby.stage).toBe("toddler");
    expect(p.baby.age).toBe(2);
    expect(p.kid.stage).toBeNull();
    expect(p["father-in-law"].stage).toBeNull();
    expect(p.me.stage).toBeNull();
  });
});

describe("portionPeople: the planner's own age (live run 6)", () => {
  it("a person's age kept in the tree gives their stage when Flock's facts have none; Flock's age still comes first", () => {
    const h = { ...H, tree: H.tree.map((n: any) => (n.id === "kid" ? { ...n, age: 4 } : n.id === "baby" ? { ...n, age: 9 } : n)) };
    const facts = householdFacts({ "household.people": [{ name: "Mia", age: 2 }] });
    const p = Object.fromEntries(portionPeople(h, facts).map((x) => [x.id, x]));
    expect([p.kid.stage, p.kid.age]).toEqual(["child", 4]);
    expect([p.baby.stage, p.baby.age]).toEqual(["toddler", 2]);
    // An age in the notes alone is not read here (the upgrade turns it into the age once).
    expect(p.me.stage).toBeNull();
  });
  it("so a catalog dish takes the catalog's portion for that stage, with no call", async () => {
    const h = { ...H, routine: { meals: [], where: [], cooks: [], words: [] }, tree: [H.tree[0], { ...node("kid", "Ravi", ["4 years old"]), age: 4 }] } as any;
    const plan = [{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Rajma"], plates: [{ who: "household", dishes: ["Rajma"] }] }] as any;
    const rajma = catalogNumbers("Rajma")!;
    const book = { of: (d: string) => { const c = catalogNumbers(d); return c ? { unit: c.unit, per: c.per, from: "catalog", ingredients: c.ingredients } : null; }, keep: () => {}, ingredients: { ...src(), catalog: catalogNumbers } } as any;
    const calls: string[] = [];
    const got = await readUnknownNumbers(async (p) => { calls.push(p); return { ok: false, code: "unavailable", message: "no call" } as any; }, h, plan, book, book.of);
    expect(calls).toEqual([]);
    expect(got.added.get("kid")).toEqual([{ dish: "Rajma", count: stagePortion(rajma.man, rajma.unit, "child")!, unit: rajma.unit, by: "model", stage: "child" }]);
  });
});

describe("portionPeople: what the family said", () => {
  // A revise round's one-meal change and a model's default are never passed as said (the read would take a raised count as theirs).
  it("passes only the family's own portion rows", () => {
    const fam = { by: "family" as const, dish: "Phulka", count: 2 };
    const h = { ...H, tree: [{ ...H.tree[0], nutrition: { on: true } }, { ...node("me", "Lata"), portions: [fam, { dish: "Dal", count: 1, by: "model", stage: "adult" },
      { dish: "Paneer curry", count: 2, by: "model", date: "2026-12-17", meal: "Lunch" }] }] } as any;
    expect(portionPeople(h, null).find((p) => p.id === "me")?.said).toEqual([fam]);
  });
});

describe("readNumbers", () => {
  it("keeps valid rows", async () => {
    const ask: Ask = async () => ({ ok: true, json: { dishes: [row("Phulka"), row("Thing", "bucket")] } as any });
    const r = await readNumbers(ask, ["Phulka", "Thing"], undefined, undefined, src());
    expect(r.ok && r.json.map((x) => [x.dish, x.per])).toEqual([["Phulka", per5]]);
  });
  // Live run 14: "One bowl tomato soup" was read as a big bowl (live run 13: a katori). A dish whose own name says its measure is read
  // in it, "bowl" (the measure's old name, 150 ml) as a katori; the grams follow by millilitres.
  it("a dish whose name says its measure is read in that measure, the grams moved by millilitres", async () => {
    const { leadMeasure } = await import("./measures");
    expect(leadMeasure("bowl tomato soup")).toBe("katori");
    expect(leadMeasure("big bowl of rice")).toBe("big bowl");
    expect(leadMeasure("glasses buttermilk")).toBe("glass");
    expect(leadMeasure("tomato soup")).toBeNull();
    const ask: Ask = async () => ({ ok: true, json: { dishes: [row("One bowl tomato soup", "big bowl"), row("Tomato soup", "big bowl")] } as any });
    const r = await readNumbers(ask, ["One bowl tomato soup", "Tomato soup"], undefined, undefined, src());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.map((x) => [x.dish, x.unit, x.per.kcal])).toEqual([["One bowl tomato soup", "katori", 50], ["Tomato soup", "big bowl", 100]]);
  });
  it("splits past 25", async () => {
    let calls = 0;
    const ask: Ask = async (_p, prompt) => { calls++; const d = JSON.parse(prompt.user.split("\n")[1]); return { ok: true, json: { dishes: d.map((x: string) => row(x)) } as any }; };
    const r = await readNumbers(ask, Array.from({ length: 45 }, (_, i) => `D${i}`), undefined, undefined, src());
    expect(calls).toBe(2);
    expect(r.ok && r.json.length).toBe(45);
  });
});

const dad = { id: "dad", name: "Dad", relation: "father", stage: "man" as const, age: null, about: [], needs: [], said: [],
  dishes: [{ dish: "Aloo paratha" }, { dish: "Curd", unit: "katori" as const }] };

describe("default portions come with the numbers (round 6 fix I1: no call of their own)", () => {
  it("a person with a stage is told it as code computed it (a woman, never just an adult) and their counts keep it (live run 7)", async () => {
    const asked: string[] = [];
    // The model echoes another stage: the count keeps the one code gave.
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [{ ...row("Paneer tikka"), portions: [{ id: "ekta", count: 3, stage: "adult" }, { id: "dev", count: 4, stage: "teen boy" }] }] } as any }; };
    const ekta = { ...dad, id: "ekta", name: "Ekta", relation: "wife", stage: "woman" as const, sex: "woman" as const, dishes: [{ dish: "Paneer tikka" }] };
    const dev = { ...dad, id: "dev", name: "Dev", relation: "son", stage: "teen boy" as const, age: 15, dishes: [{ dish: "Paneer tikka" }] };
    const r = await readNumbers(ask, ["Paneer tikka"], undefined, [ekta, dev], src());
    expect(asked[0]).toContain('"id":"ekta","name":"Ekta","relation":"wife","stage":"woman"');
    expect(asked[0]).toContain('"id":"dev","name":"Dev","relation":"son","stage":"teen boy"');
    expect(r.ok && r.json[0].counts).toEqual([{ who: "ekta", count: 3, stage: "woman" }, { who: "dev", count: 4, stage: "teen boy" }]);
    // The prompt sizes each stage word it may be given.
    for (const said of ["teen girl", "teen boy", "woman", "man", "seven eighths"]) expect(NUMBERS_SYSTEM).toContain(said);
    // Live run 8 bug 2: her light snack of nuts came back as a 150 g bowl (780-1,006 kcal). A snack, a side or a drink is small.
    const flat = NUMBERS_SYSTEM.replace(/\s+/g, " ");
    expect(flat).toContain("Nuts, seeds and dried fruit are a small portion: a small handful, about 30 g (a quarter katori at most).");
    expect(flat).toContain("A snack, a side or a drink beside the day's meals is a small portion, never a meal's.");
  });
  it("a person with no stage keeps the stage the read sized them for: a teen as an adult, a toddler as a child; an unknown one is left out (round 7 fix I1)", async () => {
    const ask: Ask = async () => ({ ok: true, json: { dishes: [{ ...row("Aloo paratha"), portions: [{ id: "gran", count: 2, stage: "elder" }] },
      { ...row("Dal", "katori"), portions: [{ id: "gran", count: 1, stage: "infant" }] }, { ...row("Rice", "cup"), portions: [{ id: "gran", count: 1, stage: "teen" }] },
      { ...row("Curd", "katori"), portions: [{ id: "gran", count: 0.5, stage: "toddler" }] }, { ...row("Poha", "katori"), portions: [{ id: "gran", count: 1, stage: "woman" }] }] } as any });
    const gran = { ...dad, id: "gran", name: "Gran", relation: "grandmother", stage: null, dishes: ["Aloo paratha", "Dal", "Rice", "Curd", "Poha"].map((dish) => ({ dish })) };
    const r = await readNumbers(ask, ["Aloo paratha", "Dal", "Rice", "Curd", "Poha"], undefined, [gran], src());
    expect(r.ok && r.json.map((x) => x.counts)).toEqual([[{ who: "gran", count: 2, stage: "elder" }], [{ who: "gran", count: 1 }], [{ who: "gran", count: 1, stage: "adult" }],
      [{ who: "gran", count: 0.5, stage: "child" }], [{ who: "gran", count: 1, stage: "adult" }]]);
    // Every stage it may be given is a valid answer (run 2's invalid_output: the schema allowed only three).
    expect(JSON.stringify(NUMBERS_SCHEMA)).toContain('"stage":{"type":"string","enum":["toddler","child","teen girl","teen boy","teen","woman","man","adult","elder"]}');
  });
  it("readNumbers with people: one call (and one more for a count left out); each row keeps the counts of the people asked about that dish, positive only", async () => {
    const asked: string[] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [
      { ...row("Aloo paratha"), portions: [{ id: "dad", count: 2 }, { id: "ghost", count: 1 }] },
      { ...row("Curd", "katori"), portions: [{ id: "dad", count: 0 }] }, { ...row("Dal", "katori"), portions: [{ id: "dad", count: 1 }] }] } as any }; };
    const r = await readNumbers(ask, ["Aloo paratha", "Curd", "Dal"], undefined, [dad], src());
    // Curd's count was 0 (no count): asked once more, alone (live run 6).
    expect(asked).toHaveLength(2);
    expect(asked[1]).toContain('Dishes (JSON):\n["Curd"]');
    expect(asked[0]).toContain('People (JSON):\n[{"id":"dad"');
    expect(r.ok && r.json.map((x) => [x.dish, x.counts ?? []])).toEqual([["Aloo paratha", [{ who: "dad", count: 2, stage: "man" }]], ["Curd", []], ["Dal", []]]);
    // No people: the prompt is as before.
    await readNumbers(ask, ["Dal"], undefined, undefined, src());
    expect(asked[2]).not.toContain("People");
  });
  it("the prompt works for any cuisine: life stages as a share of an adult's portion, no food kinds", () => {
    for (const said of ["life stage", "toddler", "child", "teen", "elder", "in the unit their dish gives"]) expect(NUMBERS_SYSTEM).toContain(said);
    for (const gone of ["dal_curry", "indian", "sabzi", "phulka"]) expect(NUMBERS_SYSTEM.toLowerCase()).not.toContain(gone);
  });
  it("readUnknownNumbers: one call for the dishes with no numbers and each person's dishes with no portion; numbers kept only for the first", async () => {
    const mine = ["Aloo paratha", "Curd", "Dal"].map((dish) => ({ dish, count: 1, by: "family" }));
    const h = { ...H, routine: { meals: [], where: [], cooks: [], words: [] }, tree: [H.tree[0], { ...node("dad", "Dad"), portions: [{ dish: "Dal", count: 1, by: "family" }] }, { ...node("mom", "Mom"), portions: mine }] } as any;
    const plan = [{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Aloo paratha", "Curd", "Dal"], plates: [{ who: "household", dishes: ["Aloo paratha", "Curd", "Dal"] }] }] as any;
    const kept: any[] = [];
    const book = { of: (d: string) => (d === "Aloo paratha" ? null : { unit: "katori", per: per5, from: "model", ingredients: [{ name: "flour", grams: 100 }] }) as any, keep: (rows: any[]) => kept.push(...rows), ingredients: src() };
    const asked: string[] = [];
    const ok: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [
      { ...row("Aloo paratha"), portions: [{ id: "dad", count: 2 }] }, { ...row("Curd", "cup"), portions: [{ id: "dad", count: 0.5 }] }] } as any }; };
    const got = await readUnknownNumbers(ok, h, plan, book, book.of);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('Dishes (JSON):\n["Aloo paratha","Curd"]');
    // Only Dad (Mom has every portion of her own); Dal has his own count; Curd is asked in the unit it is kept in.
    expect(asked[0]).toContain('"dishes":[{"dish":"Aloo paratha"},{"dish":"Curd","unit":"katori"}]');
    expect(asked[0]).not.toContain("Mom");
    expect(kept.map((x) => x.dish)).toEqual(["Aloo paratha"]);
    expect(got.learned).toEqual(["aloo paratha"]);
    expect(got.added.get("dad")).toEqual([{ dish: "Aloo paratha", count: 2, unit: "piece", by: "model" }, { dish: "Curd", count: 0.5, unit: "katori", by: "model" }]);
    // A failed call keeps nothing.
    const failed = await readUnknownNumbers(async () => ({ ok: false, code: "down", message: "down" }) as any, h, plan, book, book.of);
    expect(failed.added.size).toBe(0);
    expect(failed.learned).toEqual([]);
  });
});

describe("a dish the catalog knows (owner, 16 Dec: catalog-numbers.json, read with no call)", () => {
  const withCatalog = () => ({ ...src(), catalog: catalogNumbers });
  const rajma = catalogNumbers("Rajma")!;
  const kid = { ...dad, id: "kid", name: "Kid", relation: "son", stage: "child" as const };
  it("its numbers and each person's default portion for their life stage come from the catalog, with no call; by an aka too", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose) => { asked.push(purpose); return { ok: false, code: "unavailable", message: "no call expected" }; };
    const r = await readNumbers(ask, ["Rajma", "Idly"], undefined, [{ ...dad, dishes: [{ dish: "Rajma" }] }, { ...kid, dishes: [{ dish: "Rajma" }, { dish: "Idly" }] }], withCatalog());
    expect(asked).toEqual([]);
    if (!r.ok) throw new Error("read failed");
    expect(r.json[0]).toEqual({ dish: "Rajma", unit: rajma.unit, per: rajma.per, ingredients: rajma.ingredients,
      counts: [{ who: "dad", count: stagePortion(rajma.man, rajma.unit, "man")!, stage: "man" }, { who: "kid", count: stagePortion(rajma.man, rajma.unit, "child")!, stage: "child" }] });
    expect(r.json[1]).toMatchObject({ dish: "Idly", per: catalogNumbers("Idli")!.per, counts: [{ who: "kid", count: 2, stage: "child" }] });
  });
  it("a person with no life stage is asked for their portion alone, in the catalog's unit; the dish keeps the catalog's numbers", async () => {
    const asked: string[] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [{ ...row("Rajma", "cup"), portions: [{ id: "gran", count: 0.75 }] }] } as any }; };
    const gran = { ...dad, id: "gran", name: "Gran", relation: "grandmother", stage: null, dishes: [{ dish: "Rajma" }] };
    const r = await readNumbers(ask, ["Rajma"], undefined, [{ ...dad, dishes: [{ dish: "Rajma" }] }, gran], withCatalog());
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain(`"dishes":[{"dish":"Rajma","unit":"${rajma.unit}"}]`);
    expect(asked[0]).not.toContain('"id":"dad"');
    if (!r.ok) throw new Error("read failed");
    expect(r.json).toEqual([{ dish: "Rajma", unit: rajma.unit, per: rajma.per, ingredients: rajma.ingredients,
      counts: [{ who: "dad", count: stagePortion(rajma.man, rajma.unit, "man")!, stage: "man" }, { who: "gran", count: 0.75 }] }]);
  });
  it("a dish the family said how they make, or one the catalog does not know, is read by the call as before", async () => {
    const asked: string[] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [row("Rajma", "katori"), row("Grandma's stew", "katori")] } as any }; };
    const r = await readNumbers(ask, ["Rajma", "Grandma's stew"], { Rajma: "ours has paneer in it" }, undefined, withCatalog());
    expect(asked[0]).toContain('Dishes (JSON):\n["Rajma","Grandma\'s stew"]');
    expect(r.ok && r.json.map((x) => [x.dish, x.per])).toEqual([["Rajma", per5], ["Grandma's stew", per5]]);
  });
  it("with no catalog given (a caller that does not pass one), every dish is read", async () => {
    let calls = 0;
    const ask: Ask = async () => { calls++; return { ok: true, json: { dishes: [row("Rajma", "katori")] } as any }; };
    const r = await readNumbers(ask, ["Rajma"], undefined, undefined, src());
    expect(calls).toBe(1);
    expect(r.ok && r.json[0].per).toEqual(per5);
  });
});

describe("the catalog holds one portion, the man's (owner, 16 Dec: portions by life stage and sex)", () => {
  const withCatalog = () => ({ ...src(), catalog: catalogNumbers });
  it("each dish holds the man's portion in its unit, and no per-stage numbers", () => {
    const man = (d: string) => [catalogNumbers(d)!.man, catalogNumbers(d)!.unit];
    expect(man("Besan chilla")).toEqual([3, "piece"]);
    expect(man("Aloo paratha")).toEqual([3, "piece"]);
    expect(man("Phulka")).toEqual([4, "piece"]);
    expect(man("Chapati")).toEqual([4, "piece"]);
    expect(man("Idli")).toEqual([4, "piece"]);
    expect(man("Moong dal")).toEqual([1, "katori"]);
    // I2 (owner, option B): a man's portion of every big-bowl dish (rice, biryani, pulao, khichdi, noodles, pasta) is 1 big bowl.
    expect(man("Steamed rice")).toEqual([1, "big bowl"]);
    const bowls = catalogDishNumbers({ all: true }).filter((x) => x.numbers.unit === "big bowl");
    expect(bowls.length).toBeGreaterThan(50);
    expect(bowls.filter((x) => x.numbers.man !== 1).map((x) => x.dish)).toEqual([]);
    expect(catalogDishNumbers().every((x) => typeof x.numbers.man === "number" && x.numbers.man > 0 && !("portions" in x.numbers))).toBe(true);
  });
  it("each person's portion of a catalog dish is their stage's share of it, with no call, and keeps their stage word", async () => {
    const ask: Ask = async () => ({ ok: false, code: "unavailable", message: "no call expected" });
    const who = (id: string, stage: any) => ({ ...dad, id, name: id, relation: id, stage, dishes: [{ dish: "Besan chilla" }] });
    const r = await readNumbers(ask, ["Besan chilla"], undefined, [who("viru", "man"), who("ekta", "woman"), who("anay", "child"), who("mia", "toddler"), who("dev", "teen")], withCatalog());
    if (!r.ok) throw new Error("read failed");
    expect(r.json[0].counts).toEqual([{ who: "viru", count: 3, stage: "man" }, { who: "ekta", count: 2, stage: "woman" }, { who: "anay", count: 1.5, stage: "child" },
      { who: "mia", count: 1, stage: "toddler" }, { who: "dev", count: 2.5, stage: "teen" }]);
  });
  it("a person the family said something about their build or appetite is asked, from their stage's usual count (the notes-based sizing)", async () => {
    const asked: string[] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [{ dish: "Phulka", weight_g: 0, ingredients: [], portions: [{ id: "meera", count: 3, stage: "adult" }] }] } as any }; };
    const meera = { ...dad, id: "meera", name: "Meera", relation: "wife", stage: "woman" as const, sex: "woman" as const, appetite: "a small eater", dishes: [{ dish: "Phulka" }] };
    const r = await readNumbers(ask, ["Phulka"], undefined, [{ ...dad, dishes: [{ dish: "Phulka" }] }, meera], withCatalog());
    expect(asked).toHaveLength(1);
    // Told as code knows her: a woman, her appetite words, and her stage's usual count (¾ of a man's 4).
    expect(asked[0]).toContain('"id":"meera","name":"Meera","relation":"wife","stage":"woman"');
    expect(asked[0]).toContain('"dishes":[{"dish":"Phulka","unit":"piece","usual":3}],"sex":"woman","appetite":"a small eater"');
    expect(asked[0]).not.toContain('"id":"dad"');
    if (!r.ok) throw new Error("read failed");
    expect(r.json[0].counts).toEqual([{ who: "dad", count: 4, stage: "man" }, { who: "meera", count: 3, stage: "woman" }]);
    expect(NUMBERS_SYSTEM).toContain("build or appetite");
  });
  it("an infant is never asked about and gets no portion: not counted", async () => {
    const asked: string[] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: { dishes: [{ ...row("Grandma's stew", "katori"), portions: [] }] } as any }; };
    const baby = { ...dad, id: "baby", name: "Mia", relation: "daughter", stage: "infant" as const, age: 0, dishes: [{ dish: "Besan chilla" }, { dish: "Grandma's stew" }] };
    const r = await readNumbers(ask, ["Besan chilla", "Grandma's stew"], undefined, [baby], withCatalog());
    if (!r.ok) throw new Error("read failed");
    expect(asked.join("\n")).not.toContain("People");
    expect(r.json.flatMap((x) => x.counts ?? [])).toEqual([]);
  });
});

describe("portions in use: catalog by stage, the family's own first, an infant never counted (owner, 16 Dec)", () => {
  const routine = { meals: [], where: [], cooks: [], words: [] };
  const plan = [{ date: "2026-12-17", meal: "Breakfast", status: "cook", dishes: ["Besan chilla"], plates: [{ who: "household", dishes: ["Besan chilla"] }] }] as any;
  const book = { of: (d: string) => { const c = catalogNumbers(d); return c ? { unit: c.unit, per: c.per, from: "catalog", ingredients: c.ingredients } : null; }, keep: () => {}, ingredients: { ...src(), catalog: catalogNumbers } } as any;
  const noCall = (calls: string[]): Ask => async (p) => { calls.push(p); return { ok: false, code: "unavailable", message: "no call" } as any; };
  it("a man and a woman known by sex, with no age, take the catalog's man and woman portions with no call; an infant gets none and is never asked", async () => {
    const h = { ...H, routine, tree: [H.tree[0], { ...node("self", "Viru"), sex: "man", adult: true }, { ...node("wife", "Ekta"), sex: "woman", adult: true }, { ...node("baby", "Mia"), age: 0 }] } as any;
    const calls: string[] = [];
    const got = await readUnknownNumbers(noCall(calls), h, plan, book, book.of);
    expect(calls).toEqual([]);
    expect(Object.fromEntries([...got.added].map(([id, rows]) => [id, rows.map((r) => [r.dish, r.count, r.stage])]))).toEqual({ self: [["Besan chilla", 3, "man"]], wife: [["Besan chilla", 2, "woman"]] });
    expect(portionPeople(h, null).find((p) => p.id === "baby")!.stage).toBe("infant");
  });
  it("the family's own row for a dish beats the catalog: no catalog row is added for it", async () => {
    const h = { ...H, routine, tree: [H.tree[0], { ...node("wife", "Ekta"), sex: "woman", adult: true, portions: [{ dish: "Besan chilla", count: 4, by: "family" }] }] } as any;
    const calls: string[] = [];
    const got = await readUnknownNumbers(noCall(calls), h, plan, book, book.of);
    expect(calls).toEqual([]);
    expect(got.added.size).toBe(0);
    const { servingsOf } = await import("./nutrition");
    expect(servingsOf("Besan chilla", book.of("Besan chilla"), "Breakfast", h.tree[1], [])).toBe(4);
  });
});

describe("live run 6: turning tracking on gave nobody a portion", () => {
  // The cause, reproduced on the live call (25 dishes, 3 people; and at 8 dishes): with portions optional in the schema, the model
  // left them off every row when several people were asked (one person: given). Size was not it.
  const withCatalog = (log?: (l: string) => void) => ({ ...src(), catalog: catalogNumbers, ...(log ? { log } : {}) });
  const idli = catalogNumbers("Idli")!;
  const nobody = (id: string, name: string, dishes: { dish: string; unit?: any }[]) => ({ ...dad, id, name, relation: id, stage: null, dishes });
  it("with people asked, every row must carry portions; with none, the schema is as before", async () => {
    const schemas: any[] = [];
    const ask: Ask = async (_p, prompt) => { schemas.push(prompt.schema); return { ok: true, json: { dishes: [{ ...row("Stew", "katori"), portions: [{ id: "dad", count: 1, stage: "adult" }] }] } as any }; };
    await readNumbers(ask, ["Stew"], undefined, [nobody("dad", "Dad", [{ dish: "Stew" }])], src());
    await readNumbers(ask, ["Stew"], undefined, undefined, src());
    expect(schemas[0].properties.dishes.items.required).toContain("portions");
    expect(schemas[1].properties.dishes.items.required).not.toContain("portions");
    expect(NUMBERS_SYSTEM).toContain("[] for a dish no listed person has");
  });
  it("a dish the catalog knows, asked only for portions, keeps the counts its row gives even with no ingredients or unit", async () => {
    const ask: Ask = async () => ({ ok: true, json: { dishes: [{ dish: "Idli", weight_g: 0, ingredients: [], portions: [{ id: "wife", count: 2, stage: "adult" }] }] } as any });
    const r = await readNumbers(ask, ["Idli"], undefined, [nobody("wife", "Ekta", [{ dish: "Idli", unit: idli.unit }])], withCatalog());
    if (!r.ok) throw new Error("read failed");
    expect(r.json).toEqual([{ dish: "Idli", unit: idli.unit, per: idli.per, ingredients: idli.ingredients, counts: [{ who: "wife", count: 2, stage: "adult" }] }]);
  });
  it("counts missing from the answer are asked once more, for those dishes and people only; still missing is logged, and so is each answer", async () => {
    const asked: string[] = [], logged: string[] = [];
    const answers = [
      { dishes: [{ ...row("Stew", "katori"), portions: [{ id: "wife", count: 1, stage: "adult" }] }, { dish: "Idli", unit: "piece", weight_g: 40, ingredients: [{ name: "Flour", grams: 20 }], portions: [] }] },
      { dishes: [{ dish: "Idli", unit: "piece", weight_g: 40, ingredients: [], portions: [{ id: "self", count: 3, stage: "adult" }] }] }];
    const ask: Ask = async (_p, prompt) => { asked.push(prompt.user); return { ok: true, json: answers[asked.length - 1] ?? { dishes: [] } } as any; };
    const people = [nobody("self", "Viru", [{ dish: "Idli", unit: idli.unit }, { dish: "Stew" }]), nobody("wife", "Ekta", [{ dish: "Idli", unit: idli.unit }, { dish: "Stew" }])];
    const r = await readNumbers(ask, ["Stew", "Idli"], undefined, people, withCatalog((l) => logged.push(l)));
    if (!r.ok) throw new Error("read failed");
    expect(asked).toHaveLength(2);
    // The second call: only the dishes with a count missing, only for the people missing it.
    expect(asked[1]).toContain('Dishes (JSON):\n["Stew","Idli"]');
    expect(asked[1]).toContain('"id":"self","name":"Viru"');
    expect(asked[1]).toContain('"id":"wife","name":"Ekta","relation":"wife","stage":null,"age":null,"about":[],"needs":[],"said":[],"dishes":[{"dish":"Idli","unit":"piece"}]');
    const counts = Object.fromEntries(r.json.map((x) => [x.dish, x.counts ?? []]));
    expect(counts.Idli).toEqual([{ who: "self", count: 3, stage: "adult" }]);
    expect(counts.Stew).toEqual([{ who: "wife", count: 1, stage: "adult" }]);
    expect(logged.filter((l) => l.startsWith("numbers: answer "))).toHaveLength(2);
    expect(logged).toContain("numbers: portions missing for Viru: Stew");
    expect(logged).toContain("numbers: portions missing for Ekta: Idli");
  });
});

describe("familyNumbers (final review I3)", () => {
  const all = { kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 };
  const kept = { unit: "katori" as const, per: all, from: "model" as const };
  it("converts their unit to the kept one and keeps the nutrients they did not give", () => {
    expect(familyNumbers(kept, { unit: "cup", per: { kcal: 200 } })).toEqual({ unit: "katori", per: { ...all, kcal: 150 } });
    expect(familyNumbers(kept, { per: { protein_g: 14 } })).toEqual({ unit: "katori", per: { ...all, protein_g: 14 } });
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

// Evals 18 Dec, concern 2: the model path gave a child and a man "1 big bowl" of curd rice each (300 ml), twice the catalog's
// man's 0.5. A dish the catalog does not know now comes with the man's portion, and a person with a stage (and no appetite words)
// gets their stage's share of it, as a catalog dish does.
describe("a dish no catalog knows: the man's portion and the stage shares (evals concern 2)", () => {
  const person = (id: string, stage: "man" | "woman" | "child" | "toddler" | "elder", extra: object = {}) =>
    ({ id, name: id, relation: id, stage, age: null, about: [], needs: [], said: [], dishes: [{ dish: "Curd rice" }], ...extra });
  const answer = (man?: number) => ({ dishes: [{ dish: "Curd rice", unit: "big bowl", weight_g: 300, ingredients: [{ name: "Flour", grams: 90 }],
    ...(man !== undefined ? { man } : {}), portions: ["man", "woman", "child", "toddler", "elder", "big"].map((id) => ({ id, count: 1, stage: "adult" })) }] });
  const people = [person("man", "man"), person("woman", "woman"), person("child", "child"), person("toddler", "toddler"), person("elder", "elder"),
    person("big", "man", { appetite: "eats a lot" })];
  it("each staged person's count is their stage's share of the man's portion, in the measure; appetite words stay the model's", async () => {
    const ask: Ask = async () => ({ ok: true, json: answer(0.5) as any });
    const r = await readNumbers(ask, ["Curd rice"], undefined, people, src());
    const counts = Object.fromEntries((r.ok ? r.json[0].counts ?? [] : []).map((c) => [c.who, c.count]));
    for (const st of ["man", "woman", "child", "toddler", "elder"] as const) expect(counts[st]).toBe(stagePortion(0.5, "big bowl", st)!);
    expect(counts.man).toBe(0.5);
    expect(counts.child).toBeLessThan(counts.man!);
    expect(counts.big).toBe(1);
  });
  it("with no man's portion in the answer, the model's counts are kept", async () => {
    const ask: Ask = async () => ({ ok: true, json: answer() as any });
    const r = await readNumbers(ask, ["Curd rice"], undefined, people, src());
    expect((r.ok ? r.json[0].counts ?? [] : []).every((c) => c.count === 1)).toBe(true);
  });
  it("the call asks for the man's portion and states each measure's size", () => {
    const flat = NUMBERS_SYSTEM.replace(/\s+/g, " ");
    for (const size of ["katori (150 ml)", "big bowl (300 ml)", "glass (250 ml)", "cup (200 ml)", "tbsp (15 ml)", "tsp (5 ml)"]) expect(flat).toContain(size);
    expect(NUMBERS_SCHEMA.properties.dishes.items.required).toContain("man");
    expect(flat).toMatch(/man: a grown man's usual count/);
    // I2 (owner, option B): a man's rice, rice dish, noodles or pasta is 1 big bowl (300 ml); a child's about half of one.
    expect(flat).toContain("about 1 big bowl (300 ml) of rice or a rice dish, noodles or pasta");
    expect(flat).not.toMatch(/half a big bowl|never a whole one/);
    expect(flat).toContain("a child's rice is about half of one");
  });
});

// Fix b5 (owner, 21 Dec; step 7): a dish the read does not know how is made gets one web search for its recipe, with only its
// name, then the same read again with what was found. Never when it knows the dish, when the family said how they make it, or
// when this Flock has no search.
describe("a recipe searched for a dish the read does not know", () => {
  const flour = { name: "Flour", grams: 100 };
  const rice = { name: "Rice", grams: 50 };
  const values = () => memoryStore([{ name: "flour", per: per5, source: "usda:1", at: "" }, { name: "rice", per: { kcal: 360, protein_g: 7, carbs_g: 80, fat_g: 1, fibre_g: 1 }, source: "usda:2", at: "" }]);
  const run = async (o: { knows: boolean; notes?: Record<string, string>; search?: boolean; results?: number }) => {
    const users: string[] = [], queries: unknown[] = [];
    const ask: Ask = async (_p, prompt) => {
      users.push(prompt.user);
      const again = prompt.user.includes("What a web search found");
      return { ok: true, json: { dishes: [{ dish: "Thalipeeth", knows: again || o.knows, unit: "piece", weight_g: 80, ingredients: [again ? rice : flour], man: 2 },
        { dish: "Phulka", knows: true, unit: "piece", weight_g: 30, ingredients: [flour], man: 3 }].filter((x) => prompt.user.includes(`"${x.dish}"`)) } as any };
    };
    const search = async (req: unknown) => { queries.push(req); return { ok: true as const, results: Array.from({ length: o.results ?? 2 }, (_, n) => ({ title: `Thalipeeth recipe ${n + 1}`, url: `https://example.com/${n}`, snippet: "multigrain flour, rice flour, onion" })) }; };
    const r = await readNumbers(ask, ["Thalipeeth", "Phulka"], o.notes, undefined, { store: values(), ...(o.search === false ? {} : { search }) });
    if (!r.ok) throw new Error("read failed");
    return { r, users, queries };
  };

  it("one search with only the dish's name, then that dish read again with what was found; its numbers from the second read", async () => {
    const { r, users, queries } = await run({ knows: false });
    expect(queries).toEqual([{ objective: "How Thalipeeth is made: its recipe's ingredients", search_queries: ["Thalipeeth recipe ingredients"], num: 5 }]);
    expect(users).toHaveLength(2);
    expect(users[1]).toContain('Dishes (JSON):\n["Thalipeeth"]');
    expect(users[1]).toContain("What a web search found about how these are made (read the ingredients from it):\n- Thalipeeth:\n  Thalipeeth recipe 1: multigrain flour, rice flour, onion");
    expect(r.json.find((x) => x.dish === "Thalipeeth")!.ingredients.map((g) => g.name)).toEqual(["Rice"]);
    expect(r.json.find((x) => x.dish === "Thalipeeth")!.per!.kcal).toBe(180);
    expect(r.json.find((x) => x.dish === "Phulka")!.ingredients.map((g) => g.name)).toEqual(["Flour"]);
    expect("unknown" in r.json.find((x) => x.dish === "Thalipeeth")!).toBe(false);
  });

  it("no search when the read knows the dish, when the family said how they make it, or with no search on this Flock; none found keeps the first read", async () => {
    for (const o of [{ knows: true }, { knows: false, notes: { Thalipeeth: "ours is made with jowar" } }, { knows: false, search: false }]) {
      const { r, users, queries } = await run(o);
      expect(queries).toEqual([]);
      expect(users).toHaveLength(1);
      expect(r.json.find((x) => x.dish === "Thalipeeth")!.ingredients.map((g) => g.name)).toEqual(["Flour"]);
    }
    const empty = await run({ knows: false, results: 0 });
    expect(empty.queries).toHaveLength(1);
    expect(empty.users).toHaveLength(1);
    expect(empty.r.json.find((x) => x.dish === "Thalipeeth")!.ingredients.map((g) => g.name)).toEqual(["Flour"]);
  });

  it("the read is asked whether it knows each dish", () => {
    expect(NUMBERS_SYSTEM).toContain("knows: true when you know how this dish is made, false when you do not know the dish and read it only from its name.");
    expect(NUMBERS_SCHEMA.properties.dishes.items.required).toContain("knows");
  });
});
