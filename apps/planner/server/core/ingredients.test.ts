// Dish numbers from ingredients (owner, 16 Dec): the bundled USDA set, the ingredient table, the pick / web / model order, the sum.
import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { candidatesFor, cofidFoods, cofidSearch, dishPer, ingredientValues, memoryStore, usdaFoods, usdaSearch, type IngredientValue } from "./ingredients";
import { readNumbers } from "./numbers";
import { readUnknownNumbers } from "./loop";
import type { WebSearch } from "../model";

const descs = (name: string, n = 3) => usdaSearch(name, n).map((f) => f.desc);
const per = (kcal: number, protein_g: number, carbs_g: number, fat_g: number, fibre_g: number) => ({ kcal, protein_g, carbs_g, fat_g, fibre_g });
const known = (name: string, p = per(100, 10, 10, 1, 1), source = "usda:1"): IngredientValue => ({ name, per: p, source, at: "2026-12-16T00:00:00.000Z" });

/** An ask that records every call and answers each purpose from `by` (a function of the request, or a fixed answer). */
function rig(by: Record<string, unknown | ((user: string) => unknown)>) {
  const calls: { purpose: string; user: string }[] = [];
  const ask: Ask = async (purpose, prompt) => {
    calls.push({ purpose, user: prompt.user });
    const a = by[purpose];
    if (a === undefined) return { ok: false, code: "unavailable", message: "no answer" };
    if (a === "invalid") return { ok: false, code: "invalid_output", message: "does not fit" };
    return { ok: true, json: (typeof a === "function" ? (a as (u: string) => unknown)(prompt.user) : a) as any };
  };
  return { ask, calls, purposes: () => calls.map((c) => c.purpose) };
}
const askedIngredients = (user: string) => JSON.parse(user.slice(user.indexOf("\n") + 1)) as { name: string; candidates: { id: string; food: string; table: string; also?: string; note?: string }[] }[];

describe("the bundled USDA set (scripts/build-usda.ts)", () => {
  it("holds Foundation Foods and SR Legacy, five values per 100 g each", () => {
    const all = usdaFoods();
    expect(all.length).toBeGreaterThan(8000);
    const ghee = all.find((f) => f.desc === "Butter, Clarified butter (ghee)")!;
    expect(ghee.per).toEqual(per(900, 0, 0, 100, 0));
    expect(all.some((f) => f.id >= 300_000)).toBe(true);   // a Foundation food
  });
  it("finds the closest foods by name: semolina, pigeon peas, ghee; none for paneer (not in USDA: the model picks none, then the web)", () => {
    expect(descs("semolina")[0]).toMatch(/^Semolina, /);
    expect(descs("pigeon peas")).toContain("Pigeon peas (red gram), mature seeds, raw");
    expect(descs("pigeon peas").every((d) => /^pigeon ?peas/i.test(d))).toBe(true);
    expect(descs("ghee")[0]).toBe("Butter, Clarified butter (ghee)");
    expect(usdaSearch("paneer")).toEqual([]);
    // A spelling a letter apart finds the food (live run 5: "yoghurt" went to the web though USDA has "yogurt"); a word some
    // food has is read only as itself.
    expect(descs("yoghurt", 1)[0]).toMatch(/^Yogurt, /);
    expect(cofidSearch("yoghurt", 1)[0].desc).toMatch(/^Yogurt, /);
    expect(descs("pasta").every((d) => /^Pasta/.test(d))).toBe(true);
    // A raw food over a cooked one, a plain food over a restaurant's.
    expect(descs("chickpea flour")[0]).toBe("Chickpea flour (besan)");
    expect(descs("whole milk", 10)).toContain("Milk, whole, 3.25% milkfat, with added vitamin D");
  });
});

describe("the bundled CoFID foods (scripts/build-cofid.ts: UK CoFID 2021, Open Government Licence)", () => {
  it("holds every CoFID food, five values per 100 g each, and no IFCT or INDB row", () => {
    const all = cofidFoods();
    expect(all.length).toBeGreaterThan(2800);
    expect(all.every((f) => /^\d+-\d+$/.test(f.id))).toBe(true);
    expect(all.find((f) => f.id === "12-495")).toMatchObject({ desc: "Cheese, Paneer", per: per(328, 26, 0.9, 24.5, 0) });
    expect(all.find((f) => f.id === "11-895")).toMatchObject({ desc: "Flour, chapati, brown", per: per(332, 10.3, 73, 1.9, 7.9) });
  });
  it("finds the Indian foods USDA has no match for, also by this app's own other names for them", () => {
    const first = (n: string) => cofidSearch(n)[0]?.desc;
    expect(first("paneer")).toBe("Cheese, Paneer");
    expect(first("toor dal")).toBe("Beans, pigeon peas, dahl, dried, raw");
    expect(first("moong dal")).toBe("Beans, mung, dahl, dried, raw");
    expect(first("masoor dal")).toBe("Lentils, red, split, dried, raw");
    expect(first("besan")).toBe("Flour, gram");
    expect(first("atta")).toBe("Flour, chapati, brown");
    expect(first("sooji")).toBe("Semolina, raw");
    expect(first("rajma")).toBe("Beans, red kidney, dried, raw");
    expect(first("bhindi")).toBe("Okra, raw");
    expect(first("fenugreek leaves")).toBe("Fenugreek leaves, raw");
    expect(cofidSearch("urad dal").map((f) => f.desc)).toContain("Black gram, duhli urad dahl, split, dried, raw");
  });
  it("an ingredient's candidates come from both tables, each id and table naming its source", () => {
    const c = candidatesFor("toor dal");
    expect(candidatesFor("pigeon peas").some((x) => x.id.startsWith("usda:") && x.table === "USDA")).toBe(true);
    expect(c.find((x) => x.food === "Beans, pigeon peas, dahl, dried, raw")).toMatchObject({ id: "cofid:13-104", table: "UK CoFID" });
    expect(candidatesFor("paneer").map((x) => x.id)).toContain("cofid:12-495");
  });
});

describe("dishPer: one unit's numbers are each ingredient's grams / 100 × its values, summed", () => {
  const values = new Map([["semolina", known("semolina", per(360, 12.7, 72.8, 1.1, 3.9))], ["ghee", known("ghee", per(900, 0, 0, 100, 0))]]);
  it("sums", () => {
    expect(dishPer([{ name: "Semolina", grams: 40 }, { name: "ghee", grams: 5 }], values)).toEqual(per(189, 5.1, 29.1, 5.4, 1.6));
  });
  it("one ingredient with no values: no numbers (never a dish counted short of it)", () => {
    expect(dishPer([{ name: "Semolina", grams: 40 }, { name: "cashews", grams: 5 }], values)).toBeNull();
  });
});

describe("ingredientValues: the table, then USDA and CoFID, the web, the model", () => {
  it("a table hit costs no model call", async () => {
    const r = rig({});
    const store = memoryStore([known("semolina")]);
    const got = await ingredientValues(r.ask, ["Semolina"], { store });
    expect(r.calls).toHaveLength(0);
    expect(got.get("semolina")?.source).toBe("usda:1");
  });
  it("an unknown one: one pick call over its USDA candidates for the whole batch, saved once with its fdc id", async () => {
    const r = rig({ ingredients: (user: string) => ({ ingredients: askedIngredients(user).map((x) => ({ name: x.name,
      pick: x.candidates.find((c) => c.food === "Pigeon peas (red gram), mature seeds, raw" || c.food === "Butter, Clarified butter (ghee)")?.id ?? "none",
      ...per(50, 1, 1, 1, 1) })) }) });
    const store = memoryStore();
    const got = await ingredientValues(r.ask, ["Pigeon peas", "Ghee", "pigeon peas"], { store });
    expect(r.purposes()).toEqual(["ingredients"]);
    expect(askedIngredients(r.calls[0].user).map((x) => x.name)).toEqual(["Pigeon peas", "Ghee"]);
    expect(got.get("pigeon peas")).toMatchObject({ per: per(343, 21.7, 62.8, 1.5, 15), food: "Pigeon peas (red gram), mature seeds, raw" });
    expect(got.get("pigeon peas")!.source).toMatch(/^usda:\d+$/);
    expect(got.get("ghee")!.per.fat_g).toBe(100);
    expect([...store.rows.keys()]).toEqual(["pigeon peas", "ghee"]);
    // Saved once: asked again, no call.
    await ingredientValues(r.ask, ["Pigeon peas", "Ghee"], { store });
    expect(r.calls).toHaveLength(1);
  });
  it("a pick of a CoFID food is saved as cofid:<code> with its values (paneer: no USDA food is it)", async () => {
    const r = rig({ ingredients: (user: string) => ({ ingredients: askedIngredients(user).map((x) => ({ name: x.name,
      pick: x.candidates.find((c) => c.food === "Cheese, Paneer")?.id ?? "none" })) }) });
    const store = memoryStore();
    const got = await ingredientValues(r.ask, ["Paneer"], { store });
    expect(askedIngredients(r.calls[0].user)[0].candidates.find((c) => c.food === "Cheese, Paneer")).toEqual({ id: "cofid:12-495", food: "Cheese, Paneer", table: "UK CoFID", also: "chhena" });
    expect(got.get("paneer")).toMatchObject({ source: "cofid:12-495", food: "Cheese, Paneer", per: per(328, 26, 0.9, 24.5, 0) });
    expect(store.rows.get("paneer")!.source).toBe("cofid:12-495");
  });
  it("a CoFID candidate shows the names it goes by: \"atta\" is brown chapati flour, \"maida\" the plain white one (owner, 16 Dec)", () => {
    expect(candidatesFor("atta").find((x) => x.id === "cofid:11-895")!.also).toContain("atta");
    expect(candidatesFor("maida").find((x) => x.id === "cofid:11-886")!.also).toContain("maida");
    expect(candidatesFor("atta").some((x) => x.id === "cofid:11-886")).toBe(false);
  });
  it("a food the table has no fibre value for is marked, and picked anyway takes its closest USDA food's fibre, never 0 (owner, 16 Dec)", async () => {
    expect(cofidFoods().find((f) => f.id === "11-021")).toMatchObject({ desc: "Flour, rice", noFibre: true });
    expect(cofidFoods().find((f) => f.id === "12-495")!.noFibre).toBeUndefined();
    const r = rig({ ingredients: { ingredients: [{ name: "Rice flour", pick: "cofid:11-021" }] } });
    const got = await ingredientValues(r.ask, ["Rice flour"], { store: memoryStore() });
    const asked = askedIngredients(r.calls[0].user)[0].candidates;
    expect(asked.find((c) => c.id === "cofid:11-021")).toMatchObject({ note: "no fibre value" });
    expect(asked.find((c) => c.id === "cofid:11-876")).not.toHaveProperty("note");
    const usda = candidatesFor("Rice flour").find((c) => c.table === "USDA")!;
    expect(got.get("rice flour")).toMatchObject({ source: "cofid:11-021", food: `Flour, rice (fibre: ${usda.food})`, per: { ...cofidFoods().find((f) => f.id === "11-021")!.per, fibre_g: usda.per.fibre_g } });
  });
  it("a pick of a candidate's id without its table is that candidate", async () => {
    const r = rig({ ingredients: { ingredients: [{ name: "Paneer", pick: "12-495" }] } });
    const got = await ingredientValues(r.ask, ["Paneer"], { store: memoryStore() });
    expect(got.get("paneer")!.source).toBe("cofid:12-495");
  });
  it("a pick that is not one of its candidates is none", async () => {
    const r = rig({ ingredients: { ingredients: [{ name: "Ghee", pick: "999999999", ...per(880, 0, 0, 99, 0) }] } });
    const got = await ingredientValues(r.ask, ["Ghee"], { store: memoryStore() });
    expect(got.get("ghee")?.source).toBe("model");
  });
  it("none: a web search, the model reads the values from a result, saved as web:<url>; a url no result has is not taken", async () => {
    const searched: string[][] = [];
    const search: WebSearch = async (req) => { searched.push(req.search_queries ?? []);
      return { ok: true, results: [{ title: "Paneer nutrition facts", url: "https://example.org/paneer", snippet: "Per 100 g: 265 kcal, 18.3 g protein" }] }; };
    const r = rig({ ingredients: { ingredients: [{ name: "Paneer", pick: "none", ...per(300, 20, 5, 22, 0) }, { name: "Kokum", pick: "none", ...per(60, 1, 14, 0.5, 2) }] },
      ingredient_web: { foods: [{ name: "Paneer", url: "https://example.org/paneer", ...per(265, 18.3, 1.2, 20.8, 0) }, { name: "Kokum", url: "https://made.up/kokum", ...per(1, 1, 1, 1, 1) }] } });
    const store = memoryStore();
    const got = await ingredientValues(r.ask, ["Paneer", "Kokum"], { store, search });
    expect(r.purposes()).toEqual(["ingredients", "ingredient_web"]);
    expect(searched).toEqual([["Paneer nutrition facts per 100 g", "Kokum nutrition facts per 100 g"]]);
    expect(got.get("paneer")).toMatchObject({ source: "web:https://example.org/paneer", per: per(265, 18.3, 1.2, 20.8, 0), food: "Paneer nutrition facts" });
    // Nothing found on the web for it: the model's own estimate, marked as the model's.
    expect(got.get("kokum")).toMatchObject({ source: "model", per: per(60, 1, 14, 0.5, 2) });
    expect(store.rows.get("kokum")?.source).toBe("model");
  });
  it("no search on this Flock: none goes straight to the model's estimate, no web call", async () => {
    const r = rig({ ingredients: { ingredients: [{ name: "Paneer", pick: "none", ...per(300, 20, 5, 22, 0) }] } });
    const got = await ingredientValues(r.ask, ["Paneer"], { store: memoryStore() });
    expect(r.purposes()).toEqual(["ingredients"]);
    expect(got.get("paneer")?.source).toBe("model");
  });
  it("one the pick answer leaves out goes on like a none: the web, then one estimate call; the others are kept as picked", async () => {
    const searched: string[][] = [];
    const search: WebSearch = async (req) => { searched.push(req.search_queries ?? []); return { ok: true, results: [] }; };
    let n = 0;
    const r = rig({ ingredients: (user: string) => {
      n++;
      const asked = askedIngredients(user);
      // The pick leaves "Chicken without skin" out; the estimate call (no candidates) answers it.
      if (n === 1) return { ingredients: asked.filter((x) => x.name === "Ghee").map((x) => ({ name: x.name, pick: x.candidates.find((c) => c.food === "Butter, Clarified butter (ghee)")!.id })) };
      expect(asked).toEqual([{ name: "Chicken without skin", candidates: [] }]);
      return { ingredients: [{ name: "Chicken without skin", pick: "none", ...per(120, 21, 0, 3, 0) }] };
    } });
    const store = memoryStore();
    const got = await ingredientValues(r.ask, ["Ghee", "Chicken without skin"], { store, search });
    expect(r.purposes()).toEqual(["ingredients", "ingredients"]);
    expect(searched).toEqual([["Chicken without skin nutrition facts per 100 g"]]);
    expect(got.get("ghee")!.source).toMatch(/^usda:\d+$/);
    expect(got.get("chicken without skin")).toMatchObject({ source: "model", per: per(120, 21, 0, 3, 0) });
    expect(store.rows.get("chicken without skin")?.source).toBe("model");
  });
  it("one left out that the web finds: saved from the web, no estimate call", async () => {
    const search: WebSearch = async () => ({ ok: true, results: [{ title: "Kokum facts", url: "https://example.org/kokum", snippet: "Per 100 g: 60 kcal" }] });
    const r = rig({ ingredients: { ingredients: [] }, ingredient_web: { foods: [{ name: "Kokum", url: "https://example.org/kokum", ...per(60, 1, 14, 0.5, 2) }] } });
    const got = await ingredientValues(r.ask, ["Kokum"], { store: memoryStore(), search });
    expect(r.purposes()).toEqual(["ingredients", "ingredient_web"]);
    expect(got.get("kokum")?.source).toBe("web:https://example.org/kokum");
  });
  it("a dish whose ingredient the pick left out still gets its numbers", async () => {
    const r = rig({ numbers: { dishes: [{ dish: "Chicken curry", unit: "katori", ingredients: [{ name: "Chicken without skin", grams: 100 }, { name: "Ghee", grams: 10 }] }] },
      ingredients: (user: string) => ({ ingredients: askedIngredients(user).filter((x) => !x.candidates.length || x.name !== "Chicken without skin")
        .map((x) => (x.candidates.length ? { name: x.name, pick: "none", ...per(900, 0, 0, 100, 0) } : { name: x.name, pick: "none", ...per(120, 21, 0, 3, 0) })) }) });
    const got = await readNumbers(r.ask, ["Chicken curry"], undefined, undefined, { store: memoryStore() });
    expect(r.purposes()).toEqual(["numbers", "ingredients", "ingredients"]);
    expect(got.ok && got.json[0]).toMatchObject({ dish: "Chicken curry", per: per(210, 21, 0, 13, 0) });
  });
  it("a failed pick call saves nothing: those ingredients stay unknown", async () => {
    const r = rig({ ingredients: "invalid" });
    const store = memoryStore();
    const got = await ingredientValues(r.ask, ["Paneer"], { store });
    expect(got.size).toBe(0);
    expect(store.rows.size).toBe(0);
  });
});

describe("readNumbers from ingredients", () => {
  const dish = (name: string, ings: { name: string; grams: number }[], unit = "katori") => ({ dish: name, unit, ingredients: ings });
  it("each dish's numbers are summed from its ingredients, kept with their grams and sources; one ingredient batch for the read", async () => {
    const r = rig({ numbers: { dishes: [dish("Upma", [{ name: "Semolina", grams: 40 }, { name: "Ghee", grams: 5 }]), dish("Plain dal", [{ name: "Pigeon peas", grams: 30 }])] },
      ingredients: (user: string) => ({ ingredients: askedIngredients(user).map((x) => ({ name: x.name, pick: "none", ...per(100, 10, 10, 10, 1) })) }) });
    const store = memoryStore([known("semolina", per(360, 12.7, 72.8, 1.1, 3.9)), known("ghee", per(900, 0, 0, 100, 0))]);
    const got = await readNumbers(r.ask, ["Upma", "Plain dal"], undefined, undefined, { store });
    expect(r.purposes()).toEqual(["numbers", "ingredients"]);
    expect(askedIngredients(r.calls[1].user).map((x) => x.name)).toEqual(["Pigeon peas"]);
    expect(got.ok && got.json).toEqual([
      { dish: "Upma", unit: "katori", per: per(189, 5.1, 29.1, 5.4, 1.6), ingredients: [{ name: "Semolina", grams: 40, source: "usda:1" }, { name: "Ghee", grams: 5, source: "usda:1" }] },
      { dish: "Plain dal", unit: "katori", per: per(30, 3, 3, 3, 0.3), ingredients: [{ name: "Pigeon peas", grams: 30, source: "model" }] },
    ]);
  });
  it("an ingredient left unknown (a failed pick call): that dish has no numbers, its portions are still read", async () => {
    const r = rig({ numbers: { dishes: [{ ...dish("Upma", [{ name: "Semolina", grams: 40 }, { name: "Cashews", grams: 5 }]), portions: [{ id: "dad", count: 1, stage: "adult" }] }] }, ingredients: "invalid" });
    const got = await readNumbers(r.ask, ["Upma"], undefined, [{ id: "dad", name: "Dad", relation: "father", stage: "adult", age: null, about: [], needs: [], said: [], dishes: [{ dish: "Upma" }] }],
      { store: memoryStore([known("semolina")]) });
    expect(got.ok && got.json[0]).toMatchObject({ dish: "Upma", per: null, counts: [{ who: "dad", count: 1, stage: "adult" }] });
  });
  it("invalid_output: a failed call is tried once more; a batch failing twice leaves only its dishes out; all failing fails the read", async () => {
    let n = 0;
    const flaky = rig({ ingredients: { ingredients: [] } });
    const ask: Ask = async (purpose, prompt) => {
      if (purpose !== "numbers") return flaky.ask(purpose, prompt);
      n++;
      if (n === 1) return { ok: false, code: "invalid_output", message: "does not fit" };
      const asked = JSON.parse(prompt.user.split("\n")[1]) as string[];
      return { ok: true, json: { dishes: asked.map((d) => dish(d, [{ name: "Semolina", grams: 10 }])) } as any };
    };
    const once = await readNumbers(ask, ["Upma"], undefined, undefined, { store: memoryStore([known("semolina")]) });
    expect(n).toBe(2);
    expect(once.ok && once.json.map((x) => x.per?.kcal)).toEqual([10]);
    // 30 dishes in two batches; the first batch's calls fail both times: the second batch's dishes are kept.
    const lines: string[] = [];
    const half: Ask = async (purpose, prompt) => {
      const asked = JSON.parse(prompt.user.split("\n")[1]) as string[];
      if (asked.includes("D0")) return { ok: false, code: "invalid_output", message: "does not fit" };
      return { ok: true, json: { dishes: asked.map((d) => dish(d, [{ name: "Semolina", grams: 10 }])) } as any };
    };
    const names = Array.from({ length: 30 }, (_, i) => `D${i}`);
    const part = await readNumbers(half, names, undefined, undefined, { store: memoryStore([known("semolina")]), log: (l) => lines.push(l) });
    expect(part.ok && part.json.map((x) => x.dish)).toEqual(names.slice(25));
    expect(lines.join("\n")).toContain("1 of 2 calls failed");
    const none = await readNumbers(async () => ({ ok: false, code: "invalid_output", message: "x" }), names, undefined, undefined, { store: memoryStore() });
    expect(none.ok).toBe(false);
  });
});

describe("an older whole-dish guess is read again from ingredients (owner, 16 Dec: lazily, by source)", () => {
  const node = (id: string, on = true) => ({ id, kind: "person", name: id, parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs: [], nutrition: { on }, portions: [{ dish: "Dal", count: 1, by: "family" }, { dish: "Rice", count: 1, by: "family" }] });
  const h = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [], nutrition: { on: true } }, node("dad")],
    routine: { meals: [], where: [], cooks: [], words: [] } } as any;
  const plan = [{ date: "2026-12-17", meal: "Lunch", status: "cook", dishes: ["Dal", "Rice"], plates: [{ who: "dad", dishes: ["Dal", "Rice"] }] }] as any;
  it("a model's numbers with no ingredients are read again and kept with them; ones with ingredients, or the family's, are not", async () => {
    const book: Record<string, any> = { dal: { unit: "katori", per: per(150, 7, 20, 4, 3), from: "model" }, rice: { unit: "cup", per: per(200, 4, 44, 0.5, 0.6), from: "model", ingredients: [{ name: "white rice", grams: 60 }] } };
    const kept: any[] = [];
    const numbers = { of: (d: string) => book[d.toLowerCase()] ?? null, keep: (rows: any[]) => kept.push(...rows), ingredients: { store: memoryStore([known("pigeon peas", per(343, 21.7, 62.8, 1.5, 15))]) } };
    const r = rig({ numbers: { dishes: [{ dish: "Dal", unit: "katori", ingredients: [{ name: "Pigeon peas", grams: 30 }] }] } });
    const got = await readUnknownNumbers(r.ask, h, plan, numbers, numbers.of);
    expect(r.purposes()).toEqual(["numbers"]);
    expect(r.calls[0].user).toContain('Dishes (JSON):\n["Dal"]');
    expect(kept).toEqual([{ dish: "Dal", unit: "katori", meal: "Lunch", per: per(102.9, 6.5, 18.8, 0.5, 4.5), ingredients: [{ name: "Pigeon peas", grams: 30, source: "usda:1" }] }]);
    expect(got.learned).toEqual(["dal"]);
    // The family's numbers are theirs: never read again.
    book.dal = { ...book.dal, from: "family" };
    const again = rig({});
    await readUnknownNumbers(again.ask, h, plan, numbers, numbers.of);
    expect(again.calls).toHaveLength(0);
  });
});
