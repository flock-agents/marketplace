// Hard needs checked against what a dish contains (owner, 9 Dec: "I thought we are maintaining a catalog with dish & ingredient
// list."). Written from the family's words, before the prompts were changed:
// - Appa: "No eggs or mushrooms for him" (hard). "Plain omelette" has no "egg" in its name, but the catalog lists egg: it is off
//   his plate.
// - A dish the catalog does not know is read once by a model (main ingredients as usually cooked in an Indian home, and food
//   groups from code's fixed list); kept on the dish's library row, never asked again.
// - Manish: "satti soru has egg in it": saved on the dish with his words, said back in code's line; the next plan of a meal with
//   Satti Soru keeps it off Appa's plate. Lata: "there's no egg in it" beats what the model listed.
// - Yash: "No nuts" (hard): "Kaju curry" breaks it through the nuts group (cashew is a nut).
// - The model failing saves nothing (asked again next run); the name check still runs.
import { describe, expect, it } from "bun:test";
import { eq } from "drizzle-orm";
import { boot } from "../testkit";
import { library } from "../db/schema";
import { addOption, contentsBook, dishContents, setFamilyContents } from "../dishBook";
import { dishSaid } from "./contents";
import { stapleWords } from "./nutrition";
import type { Ask } from "./ask";
import { allPass, fakeModel, said } from "./fakeModel.fixture";
import { CONTENTS_SCHEMA, containsFood, FOOD_GROUPS } from "./contents";
import { contentsLine } from "./keep";
import { hardNeedBreakList, hardNeedBreaks, planLoop } from "./loop";
import { READ_SCHEMA, READ_SYSTEM, readStep } from "./read";
import type { Scorer, Scores } from "./score";
import type { Household, PlannedMeal } from "./types";

const SAT = "2026-12-12";
const NOW = () => new Date("2026-12-08T12:00:00+05:30");
const person = (id: string, name: string, needs: object[] = []) => ({ id, kind: "person", name, parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs });
const need = (id: string, text: string) => ({ id, text, meals: [], hard: true, scope: "plate", said: { quote: text, by: "Manish" } });
const H = { tree: [{ id: "household", kind: "household", name: "Household", about: [], said: [], presence: { usuallyHome: true }, needs: [] },
  person("appa", "Appa", [need("no-eggs", "No eggs or mushrooms for him")]), person("son", "Yash", [need("no-nuts", "No nuts")]), person("me", "Lata")],
  routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} } as unknown as Household;
const lunch = (plates: Record<string, string[]>): PlannedMeal => ({ date: SAT, meal: "Lunch", status: "cook",
  dishes: [...new Set(Object.values(plates).flat())], plates: Object.entries(plates).map(([who, dishes]) => ({ who, dishes })) });

async function home() {
  const k = await boot({ now: NOW });
  return { k, db: k.kit.db, book: contentsBook(k.kit.db, k.kit.emitChange) };
}
const rowsOf = (db: any, key: string) => db.select().from(library).where(eq(library.key, key)).all();

describe("the food groups are code's, small and fixed", () => {
  it("has the brief's groups", () => {
    for (const g of ["egg", "meat", "chicken", "mutton", "pork", "beef", "fish", "seafood", "nuts", "peanut", "dairy", "gluten", "onion", "garlic", "mushroom"])
      expect(FOOD_GROUPS[g]).toBeDefined();
  });
  it("a 'no X' matches an ingredient word or a group, with the same singular rules", () => {
    expect(containsFood(["egg", "onion"], ["egg"])).toBe(true);
    expect(containsFood(["eggs"], ["egg"])).toBe(true);
    expect(containsFood(["cashews"], ["nut"])).toBe(true); // "nuts" read as ["nut"]: cashew is in the nuts group
    expect(containsFood(["cashew"], ["cashew"])).toBe(true);
    expect(containsFood(["chicken"], ["meat"])).toBe(true);
    expect(containsFood(["meat"], ["chicken"])).toBe(false);
    expect(containsFood(["prawns"], ["seafood"])).toBe(true);
    expect(containsFood(["eggplant", "coconut"], ["egg"])).toBe(false);
    expect(containsFood(["coconut"], ["nut"])).toBe(false);
    expect(containsFood(["coconut milk"], ["dairy"])).toBe(false);
    expect(containsFood(["ghee"], ["dairy"])).toBe(true);
  });
  it("a hard \"no nuts\" also keeps peanut dishes off (controller ruling); \"no peanuts\" stays peanut only", async () => {
    expect(containsFood(["peanuts"], ["nut"])).toBe(true);
    expect(containsFood(["groundnut"], ["nut"])).toBe(true);
    expect(containsFood(["cashew"], ["peanut"])).toBe(false);
    expect(containsFood(["peanut"], ["peanut"])).toBe(true);
    const { book } = await home();
    book.keep([{ dish: "Ammachi peanut mix", meal: "Lunch", contains: ["peanut", "chilli", "salt"] }, { dish: "Ammachi kaju mix", meal: "Lunch", contains: ["cashew", "onion"] }]);
    const nuts = hardNeedBreakList([lunch({ son: ["Peanut chutney", "Idli"] })], H, () => {}, book.of);
    expect(nuts.map((x) => [x.who, x.dishes])).toEqual([["son", ["Peanut chutney"]]]);
    expect(hardNeedBreakList([lunch({ son: ["Ammachi peanut mix"] })], H, () => {}, book.of).map((x) => x.who)).toEqual(["son"]);
    const peanutOnly = { ...H, tree: H.tree.map((n) => (n.id === "son" ? { ...n, needs: [need("no-peanuts", "No peanuts")] } : n)) } as Household;
    expect(hardNeedBreakList([lunch({ son: ["Ammachi kaju mix"] })], peanutOnly, () => {}, book.of)).toEqual([]);
    expect(hardNeedBreakList([lunch({ son: ["Ammachi peanut mix"] })], peanutOnly, () => {}, book.of).map((x) => x.who)).toEqual(["son"]);
  });
});

describe("a hard 'no X' need is checked against what the dish contains", () => {
  it("\"Plain omelette\" on Appa's plate breaks his \"No eggs\" through the catalog", async () => {
    const { book } = await home();
    const meal = lunch({ appa: ["Plain omelette", "Phulka"], me: ["Phulka"] });
    expect(hardNeedBreakList([meal], H)).toEqual([]); // the name alone has no egg
    const b = hardNeedBreakList([meal], H, () => {}, book.of);
    expect(b.map((x) => [x.who, x.dishes])).toEqual([["appa", ["Plain omelette"]]]);
    expect(hardNeedBreaks([meal], H, () => {}, book.of)[0]).toContain("Plain omelette has egg");
  });
  it("\"Kaju curry\" (cashew, read by the model) breaks Yash's \"No nuts\" through the nuts group", async () => {
    const { book } = await home();
    book.keep([{ dish: "Kaju curry", meal: "Lunch", contains: ["cashew", "onion", "tomato", "cream"] }]);
    const b = hardNeedBreakList([lunch({ son: ["Kaju curry", "Phulka"], me: ["Kaju curry"] })], H, () => {}, book.of);
    expect(b.map((x) => [x.who, x.dishes])).toEqual([["son", ["Kaju curry"]]]);
  });
  it("a dish nobody knows yet breaks nothing on its contents (only its name is checked)", async () => {
    const { book } = await home();
    expect(book.of("Nani's special rice")).toBeNull();
    expect(hardNeedBreakList([lunch({ appa: ["Nani's special rice"] })], H, () => {}, book.of)).toEqual([]);
    expect(hardNeedBreakList([lunch({ appa: ["Egg Nani rice"] })], H, () => {}, book.of)).toHaveLength(1);
  });
  it("a conditional need stays with the scorer", async () => {
    const { book } = await home();
    const h = { ...H, tree: H.tree.map((n) => (n.id === "appa" ? { ...n, needs: [need("eggs-weekdays", "No eggs on weekdays")] } : n)) } as Household;
    expect(hardNeedBreakList([lunch({ appa: ["Plain omelette"] })], h, () => {}, book.of)).toEqual([]);
  });
});

describe("what a dish contains: family words, then the catalog, then a model's list", () => {
  it("Manish: \"satti soru has egg in it\" is saved on the dish with his words, and breaks Appa's plate", async () => {
    const { db, book } = await home();
    addOption(db, { dish: "Satti Soru", meal: "Lunch", weekdays: ["Sat"], everyDays: null, said: "Add this rice for Saturday lunch option" }, "Manish");
    const saved = setFamilyContents(db, { dish: "satti soru", has: ["egg"], not: [], quote: "satti soru has egg in it", who: "Manish" }, "Manish");
    expect(saved).toEqual({ name: "Satti Soru", has: ["egg"], not: [] });
    const [row] = rowsOf(db, "satti soru");
    expect(JSON.parse(row.contains)).toContain("egg");
    expect(JSON.parse(row.contains_read)).toMatchObject({ from: "family", quote: "satti soru has egg in it", by: "Manish" });
    expect(dishContents(db, "Satti Soru")).toMatchObject({ from: "family" });
    expect(hardNeedBreakList([lunch({ appa: ["Satti Soru"], me: ["Satti Soru"] })], H, () => {}, book.of).map((x) => x.who)).toEqual(["appa"]);
  });
  it("the family's words beat the model: \"there's no egg in it\" takes egg off, and the model never writes over them", async () => {
    const { db, book } = await home();
    book.keep([{ dish: "Nani's special rice", meal: "Lunch", contains: ["rice", "egg", "onion", "egg"] }]);
    expect(dishContents(db, "Nani's special rice")).toMatchObject({ from: "model" });
    expect(hardNeedBreakList([lunch({ appa: ["Nani's special rice"] })], H, () => {}, book.of)).toHaveLength(1);
    setFamilyContents(db, { dish: "Nani's special rice", has: [], not: ["egg"], quote: "there's no egg in it", who: "Lata" }, "Lata");
    expect(book.of("Nani's special rice")).toEqual(["rice", "onion"]);
    expect(hardNeedBreakList([lunch({ appa: ["Nani's special rice"] })], H, () => {}, book.of)).toEqual([]);
    book.keep([{ dish: "Nani's special rice", meal: "Lunch", contains: ["rice", "egg"] }]);
    expect(book.of("Nani's special rice")).toEqual(["rice", "onion"]);
  });
  it("the family's words beat the catalog: \"no cashews in our pongal\"", async () => {
    const { db, book } = await home();
    expect(book.of("Ven pongal")).toContain("cashews");
    // A dish never planned and not in the book gets its row at the meal they said.
    setFamilyContents(db, { dish: "Ven pongal", meal: "Breakfast", has: [], not: ["cashew"], quote: "no cashews in our pongal", who: "Lata" }, "Lata");
    expect(book.of("Ven pongal")).toEqual(["rice", "moong dal", "ghee", "pepper"]);
  });
  it("a dish with no row, never planned and no meal said, is not saved (and nothing is claimed)", async () => {
    const { db } = await home();
    expect(setFamilyContents(db, { dish: "Mystery rice", has: ["egg"], not: [], quote: "mystery rice has egg", who: "Manish" }, "Manish")).toBeNull();
  });
  it("old rows load: legacy tags count until the dish is read, and a 5.x \"[]\" row is unknown", async () => {
    const { db, book } = await home();
    const now = new Date().toISOString();
    db.insert(library).values({ key: "ammachi roll", slot: "Dinner", name: "Ammachi roll", origin: "planner_suggested", contains: JSON.stringify(["egg", "onion_garlic"]), contains_read: JSON.stringify(["egg", "onion_garlic", "meat"]), updated_by: "old", updated_at: now } as any).run();
    db.insert(library).values({ key: "kothu mix", slot: "Dinner", name: "Kothu mix", origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "old", updated_at: now } as any).run();
    expect(dishContents(db, "Ammachi roll")).toMatchObject({ from: "legacy" });
    expect(containsFood(book.of("Ammachi roll")!, ["garlic"])).toBe(true);
    expect(book.of("Kothu mix")).toBeNull();
  });
  it("the line said back is code's", () => {
    expect(contentsLine("Satti Soru", ["egg"], [])).toBe("Saved: Satti Soru has egg in it.");
    expect(contentsLine("Pongal", [], ["egg"])).toBe("Saved: Pongal has no egg in it.");
    expect(contentsLine("Pongal", ["ghee"], ["egg", "cashew"])).toBe("Saved: Pongal has ghee and no egg or cashew in it.");
  });
});

describe("the model reads a new dish once, batched, in a plan run", () => {
  const ids = (prompt: { user: string }) => [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const scorer: Scorer = async (i) => ({ ok: true, json: { meals: i.toScore.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 10, ok: true, why: "" })) })),
    sessions: [], variety: { score: 10, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
  const run = (book: ReturnType<typeof contentsBook>, contents: (dishes: string[]) => unknown, log: string[] = []) => {
    const calls: { purpose: string; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => {
      calls.push({ purpose, user: prompt.user });
      if (purpose === "contents") {
        const asked = JSON.parse(prompt.user.slice(prompt.user.indexOf("["))) as string[];
        const json = contents(asked);
        return json === null ? { ok: false, code: "unavailable", message: "down" } : { ok: true, json: json as any };
      }
      const appa = purpose === "plan" ? ["Nani's special rice", "Plain omelette"] : ["Steamed rice", "Dal"];
      return { ok: true, json: { meals: ids(prompt).map((id) => ({ id, status: "cook", dishes: [], plates: [{ who: "appa", dishes: appa }, { who: "me", dishes: ["Nani's special rice"] }] })) } as any };
    };
    return planLoop(ask, scorer, { household: H, today: "2026-12-08", range: [], targets: [{ date: SAT, meal: "Lunch" }], locked: new Set(), history: [], dishNotes: [],
      newDishesPerWeek: 1, changedNeeds: null, contents: book }, (l) => log.push(l)).then((r) => ({ r, calls }));
  };
  const eggy = (asked: string[]) => ({ dishes: asked.map((dish) => ({ dish, ingredients: ["rice", "egg", "onion"], groups: ["egg", "onion"] })) });

  it("a non-catalog dish with model-listed egg breaks Appa's plate and is revised; the model is asked once, for that dish only", async () => {
    const { book } = await home();
    const asked: string[][] = [];
    const { r, calls } = await run(book, (d) => { asked.push(d); return eggy(d); });
    expect(asked).toEqual([["Nani's special rice"]]); // the catalog knows Plain omelette; Steamed rice / Dal come in the revise
    expect(calls.map((c) => c.purpose)).toEqual(["plan", "contents", "revise"]);
    expect(r.ok && r.plan[0].plates.find((p) => p.who === "appa")!.dishes).toEqual(["Steamed rice", "Dal"]);
    expect(book.of("Nani's special rice")).toEqual(["rice", "egg", "onion"]);
  });
  it("across two runs the model reads each new dish once", async () => {
    const { book } = await home();
    const asked: string[][] = [];
    await run(book, (d) => { asked.push(d); return eggy(d); });
    const second = await run(book, (d) => { asked.push(d); return eggy(d); });
    expect(asked).toEqual([["Nani's special rice"]]);
    expect(second.calls.filter((c) => c.purpose === "contents")).toHaveLength(0);
  });
  it("the model failing saves nothing, the name check still runs, and the dish is asked again next run", async () => {
    const { book } = await home();
    const asked: string[][] = [];
    const log: string[] = [];
    const first = await run(book, (d) => { asked.push(d); return null; }, log);
    expect(first.r.ok).toBe(true);
    expect(book.of("Nani's special rice")).toBeNull();
    expect(log.some((l) => l.includes("contents not read"))).toBe(true);
    // Plain omelette (catalog) still broke Appa's plate: the revise ran.
    expect(first.calls.map((c) => c.purpose)).toEqual(["plan", "contents", "revise"]);
    await run(book, (d) => { asked.push(d); return eggy(d); });
    expect(asked).toEqual([["Nani's special rice"], ["Nani's special rice"]]);
  });
  it("only the fixed groups are kept from the model's answer", async () => {
    const { book } = await home();
    await run(book, (d) => ({ dishes: d.map((dish) => ({ dish, ingredients: ["Rice", "Jaggery"], groups: ["egg", "sweet"] })) }));
    expect(book.of("Nani's special rice")).toEqual(["rice", "jaggery", "egg"]);
    expect((CONTENTS_SCHEMA as any).properties.dishes.items.properties.groups.items.enum).toEqual(Object.keys(FOOD_GROUPS));
  });
});

describe("the read keeps a family's words about a dish's contents", () => {
  const nothing = { touches: [], answered: [], saved: [] };
  it("has dish_contents in its schema and prompt", () => {
    const p = (READ_SCHEMA as any).properties.dish_contents;
    expect(p.items.properties.has.type).toBe("array");
    expect(p.items.properties.not.type).toBe("array");
    expect(p.items.properties.quote.type).toBe("string");
    expect(READ_SYSTEM).toContain("dish_contents");
    expect(READ_SYSTEM).toContain("there's no egg in our pongal");
    expect(READ_SYSTEM).not.toContain("satti soru");
  });
  it("keeps the read's dish_contents as given, foods singular and lowercase; an empty one is dropped", async () => {
    const ask = (json: object) => (async () => ({ ok: true, json })) as any;
    const i = { household: H, today: "2026-12-08", lines: [{ who: "Manish", text: "satti soru has egg in it" }], recent: [], planned: [], open: [] };
    const r = await readStep(ask({ ...nothing, dish_contents: [{ dish: "Satti Soru", has: ["Eggs"], not: [], quote: "satti soru has egg in it", by: "Manish" }, { dish: "Dal", has: [], not: [] }] }), i);
    expect(r.ok && r.json.contents).toEqual([{ dish: "Satti Soru", meal: null, has: ["egg"], not: [], quote: "satti soru has egg in it", by: "Manish" }]);
  });
  it("a tell saves it on the dish, says it back in code's line, and plans nothing for it", async () => {
    const model = fakeModel({ read: [{ ...nothing, dish_contents: [{ dish: "Satti Soru", has: ["egg"], not: [], quote: "satti soru has egg in it", by: "Manish" }] }],
      score: [allPass([])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: H }, "test");
    k.planner.week.plans.save([lunch({ appa: ["Steamed rice"], me: ["Satti Soru"] })], "test");
    const r = await k.op("tell", { lines: [{ who: "Manish", text: "satti soru has egg in it" }] });
    expect(String(r.body?.message ?? said(r))).toContain("Saved: Satti Soru has egg in it.");
    const row = rowsOf(k.kit.db, "satti soru")[0];
    expect(JSON.parse(row.contains_read)).toMatchObject({ from: "family", quote: "satti soru has egg in it", by: "Manish" });
    expect(model.purposes()).not.toContain("plan");
    expect(model.purposes()).not.toContain("revise");
  });
});

// A correction names a general dish ("our dal has paneer", live run 15 Dec: "contents of Dal not kept" with Moong dal planned).
describe("the family's dish a correction names (dishSaid)", () => {
  const plan = ["Moong dal", "Rajma", "Phulka", "Jeera rice"];
  it("a general word is the one planned dish holding it", () => {
    expect(dishSaid("our dal", plan, [], stapleWords)).toEqual({ dish: "Moong dal" });
    expect(dishSaid("Dal", plan, ["Dal makhani"], stapleWords)).toEqual({ dish: "Moong dal" });
  });
  it("a dish of that very name wins, on the plan or in the book", () => {
    expect(dishSaid("rajma", plan, [], stapleWords)).toEqual({ dish: "Rajma" });
    expect(dishSaid("dal", ["Dal", "Moong dal"], [], stapleWords)).toEqual({ dish: "Dal" });
    expect(dishSaid("dal makhani", plan, ["Dal makhani"], stapleWords)).toEqual({ dish: "Dal makhani" });
    // A generic book row of the very name never beats the plan's one dish holding the words.
    expect(dishSaid("our dal", ["Moong dal", "Phulka"], ["Dal"], stapleWords)).toEqual({ dish: "Moong dal" });
    // A which-dish answer's filler words are no part of the name.
    expect(dishSaid("the lemon one", ["Lemon rice", "Curd rice"], [], stapleWords)).toEqual({ dish: "Lemon rice" });
    expect(dishSaid("the moong wala please", ["Moong dal", "Toor dal"], [], stapleWords)).toEqual({ dish: "Moong dal" });
  });
  it("a staple's other words count: dal finds a daal", () => {
    expect(dishSaid("dal", ["Moong daal", "Phulka"], [], stapleWords)).toEqual({ dish: "Moong daal" });
  });
  it("several planned: several; none planned: the book; none anywhere: none", () => {
    expect(dishSaid("dal", ["Moong dal", "Toor dal"], [], stapleWords)).toEqual({ several: ["Moong dal", "Toor dal"] });
    expect(dishSaid("dal", ["Rajma"], ["Toor dal"], stapleWords)).toEqual({ dish: "Toor dal" });
    expect(dishSaid("dal", ["Rajma"], [], stapleWords)).toEqual({ none: true });
    expect(dishSaid("our", ["Rajma"], [], stapleWords)).toEqual({ none: true });
  });
});
