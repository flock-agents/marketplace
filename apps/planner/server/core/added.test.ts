// A dish the family adds to one person's meal (owner, 18 Dec, plates v2 decision 7): for that meal only, counted in their numbers,
// kept across re-plans, and its ingredients on the shopping list like a planned dish's (owner's reversal, 18 Dec).
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { setFamilyNumbers } from "../dishBook";
import { house, library, planner_household } from "../db/schema";
import { ADDED_KEPT_DAYS, addedUse } from "./added";
import { catalogNamesOf } from "./catalog";
import { HISTORY_DAYS } from "./cycle";
import { planUse, itemFor } from "../items";
import { fakeModel, numbersAnswer } from "./fakeModel.fixture";
import { addedLine, addedNote, type AddedDish } from "./nutrition";
import { householdText, planningText } from "./context";
import { applyChanges } from "./edits";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
const person = (id: string, extra: object = {}) => ({ id, kind: "person", name: id[0]!.toUpperCase() + id.slice(1), parent: "household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...extra });
const AIM = { id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } };
const HOUSE = (tracked = true) => ({ tree: [{ id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [], ...(tracked ? { nutrition: { on: true } } : {}) },
  person("ekta", { portions: [{ dish: "Phulka", count: 2, by: "family" }], targets: [AIM], sex: "woman", adult: true }), person("viru")],
  routine: { meals: [{ name: "Dinner", usual: "roti" }, { name: "Lunch", usual: "rice" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } });
const dinner = (date: string, dishes: string[], status: PlannedMeal["status"] = "cook"): PlannedMeal => ({ date, meal: "Dinner", status, dishes, plates: status === "cook" ? [{ who: "household", dishes }] : [] });
const DAY = "2026-12-04";

async function start(opts: { tracked?: boolean; model?: ReturnType<typeof fakeModel> } = {}) {
  const k = await boot({ now: NOW, ...(opts.model ? { model: opts.model } : {}) });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: HOUSE(opts.tracked ?? true) as never }, "test");
  setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), unit: "piece" }, "test");
  // The family's own dishes: Palak paneer and Nani's dal at dinner, Lemon rice at lunch.
  for (const [name, slot] of [["Palak paneer", "Dinner"], ["Nani's dal", "Dinner"], ["Lemon rice", "Lunch"]] as const)
    k.kit.db.insert(library).values({ key: name.toLowerCase(), slot, name, origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "test" }).run();
  setFamilyNumbers(k.kit.db, { dish: "Palak paneer", meal: "Dinner", numbers: per(220, 11), unit: "katori" }, "test");
  k.planner.week.plans.save([dinner(DAY, ["Phulka"]), dinner("2026-12-05", [], "eat_out")], "app");
  return k;
}
type K = Awaited<ReturnType<typeof start>>;
const post = async (k: K, path: string, body: object) => {
  const r = await k.hono.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json()) as any };
};
const get = async (k: K, path: string) => { const r = await k.hono.request(path); return { status: r.status, body: (await r.json()) as any }; };
const plate = async (k: K, who = "ekta", date = DAY) => (await get(k, `/api/plan/nutrition?from=${date}&to=${date}`)).body.plates.find((p: any) => p.who === who);
const addedOf = (k: K, who = "ekta"): AddedDish[] => k.planner.week.households.load().household.tree.find((n) => n.id === who)!.added ?? [];

describe("the add sheet's search", () => {
  it("with nothing typed: the family's dishes of that meal, each with its measure, the person's usual count and numbers", async () => {
    const k = await start();
    const r = await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}`);
    expect(r.status).toBe(200);
    // Phulka is theirs too (its numbers are the family's), first as it is on their plan; Lemon rice is a lunch dish.
    expect(r.body.family.map((h: any) => h.dish)).toEqual(["Phulka", "Nani's dal", "Palak paneer"]);
    // Her own count of phulka (2); of palak paneer, which she has no portion of, a woman's share of the catalog's katori.
    expect(r.body.family[0]).toEqual({ dish: "Phulka", unit: "piece", count: 2, per: per(70, 2.5), family: true, estimated: false });
    expect(r.body.family[2]).toEqual({ dish: "Palak paneer", unit: "katori", count: 0.75, per: per(220, 11), family: true, estimated: false });
    // Nani's dal has no numbers yet: picking it reads them.
    expect(r.body.family[1]).toMatchObject({ dish: "Nani's dal", unit: null, per: null, family: true });
  });

  it("typed: the family's dishes with it in their name, then the catalog's; a woman's usual count is her share of the catalog's", async () => {
    const k = await start();
    const r = (await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}&q=dal`)).body;
    expect(r.family.map((h: any) => h.dish)).toEqual(["Nani's dal"]);
    expect(r.more.length).toBeGreaterThan(1);
    // By its name, or another name of it ("Amti": toor dal amti).
    expect(r.more.every((h: any) => catalogNamesOf(h.dish).some((n) => /dal/i.test(n)) && !h.family && !h.estimated)).toBe(true);
    const rice = (await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}&q=steamed rice`)).body.more[0];
    expect(rice).toMatchObject({ dish: "Steamed rice", unit: "big bowl", family: false });
    expect(rice.count).toBeGreaterThan(0);
    expect((await get(k, `/api/plan/dishes?who=nobody&meal=Dinner&date=${DAY}`)).status).toBe(400);
  });
});

// Live run 10: the family's list was always empty (every book row of theirs was planner-made), and "dal" showed the first 12
// catalog dals alphabetically, never Toor dal or Moong dal.
describe("the add sheet's search: the family's dishes are every dish of their book and plan (live run 10)", () => {
  it("a dish the planner made and a dish only on their plan are the family's; with nothing typed, those of that meal", async () => {
    const k = await start();
    k.kit.db.insert(library).values({ key: "toor dal", slot: "Dinner", name: "Toor dal", origin: "planner_made", contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    // A planner suggestion they never kept, and a dish they did not like, are not theirs.
    k.kit.db.insert(library).values({ key: "kale soup", slot: "Dinner", name: "Kale soup", origin: "planner_suggested", suggested: 1, contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    k.kit.db.insert(library).values({ key: "karela fry", slot: "Dinner", name: "Karela fry", origin: "family_added", disliked: 1, contains: "[]", contains_read: "[]", updated_by: "app" }).run();
    k.planner.week.plans.save([dinner(DAY, ["Phulka", "Moong dal"]), { date: DAY, meal: "Lunch", status: "cook", dishes: ["Jeera rice"], plates: [{ who: "household", dishes: ["Jeera rice"] }] }], "app");
    const names = async (q = "") => (await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}${q ? `&q=${q}` : ""}`)).body;
    const empty = await names();
    expect(empty.family.map((h: any) => h.dish).sort()).toEqual(["Moong dal", "Nani's dal", "Palak paneer", "Phulka", "Toor dal"]);
    expect(empty.family.find((h: any) => h.dish === "Toor dal")).toMatchObject({ family: true, estimated: false, unit: "katori" });
    // Typed: every meal's.
    expect((await names("jeera")).family.map((h: any) => h.dish)).toEqual(["Jeera rice"]);
    // Ranked: a whole word first, the shorter name first.
    expect((await names("dal")).family.map((h: any) => h.dish)).toEqual(["Toor dal", "Moong dal", "Nani's dal"]);
  });

  it("typed: ranked by how well the name matches before the list is cut, so \"dal\" finds Toor dal and Moong dal; another name finds its dish", async () => {
    const k = await start();
    const more = async (q: string) => (await get(k, `/api/plan/dishes?who=viru&meal=Dinner&date=${DAY}&q=${encodeURIComponent(q)}`)).body.more.map((h: any) => h.dish);
    const dal = await more("dal");
    expect(dal).toHaveLength(12);
    expect(dal).toContain("Toor dal");
    expect(dal).toContain("Moong dal");
    // A name that is the word itself, or starts with it, before a name it is only inside ("Chana sundal").
    expect(dal).not.toContain("Chana sundal");
    expect((await more("moong dal"))[0]).toBe("Moong dal");
    // A dish by another of its names: "buttermilk" is the catalog's Chaas.
    expect(await more("buttermilk")).toContain("Chaas");
    expect((await more("milk"))[0]).toBe("Milk");
    // Live run 11: "chai" listed Lemon rice, Lemon rasam, Lemon sevai and Lime pickle (by other names with "chai" inside a word,
    // elumichai). A match is a name or a word of it that starts with what was typed.
    const chai = await more("chai");
    expect(chai[0]).toBe("Masala chai");
    expect(chai.join(" ")).not.toMatch(/lemon|lime/i);
  });

  it("with nothing typed, a few more dishes: small dishes the catalog has, richest in protein first, none their rules keep off", async () => {
    const k = await start();
    const r = (await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}`)).body;
    expect(r.more.length).toBe(3);
    expect(r.more.every((h: any) => !h.family && h.unit && h.per)).toBe(true);
    const cur = k.planner.week.households.load();
    // Vegetarian (a hard need on the household): nothing with egg or meat is offered.
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "household" ? { ...n, needs: [{ id: "veg", text: "No egg, no meat, no fish", meals: [], hard: true, said: { quote: "we are vegetarian, no egg" }, shape: { exclude: [{ group: "egg" }, { group: "meat" }, { group: "seafood" }] } }] } : n)) as never } }, "test");
    const veg = (await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}`)).body.more.map((h: any) => h.dish);
    expect(veg.length).toBe(3);
    expect(veg.some((d: string) => /egg|chicken|fish|mutton/i.test(d))).toBe(false);
  });
});

describe("an added dish", () => {
  it("is on that person's plate at that meal only, counted in their numbers, in the measure chosen (numbers by millilitres)", async () => {
    const k = await start();
    const before = await plate(k);
    const r = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Sprouts salad", count: 1, by_name: "Ekta" });
    expect(r.status).toBe(200);
    expect(r.body.added).toMatchObject({ dish: "Sprouts salad", date: DAY, meal: "Dinner", count: 1, unit: "katori", by: "Ekta" });
    expect(r.body.added.estimated).toBeUndefined();
    const after = await plate(k);
    expect(after.numbers.protein_g).toBeCloseTo(before.numbers.protein_g + 7.6, 5);
    expect(after.dishes.at(-1)).toEqual({ dish: "Sprouts salad", count: 1, unit: "katori", numbers: r.body.added.per, added: { id: r.body.added.id, by: "Ekta", estimated: false } });
    // Viru's plate and Ekta's other days are untouched.
    expect((await plate(k, "viru")).dishes.map((x: any) => x.dish)).toEqual(["Phulka"]);
    // Curd served in a glass (250 ml) instead of its katori (150 ml): the same count, numbers for the bigger measure.
    const g = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1, unit: "glass" });
    expect(g.body.added.unit).toBe("glass");
    expect(g.body.added.per.kcal).toBeCloseTo(95.7 * 250 / 150, 5);
    expect(g.body.added.ingredients.find((x: any) => x.name === "milk").grams).toBeCloseTo(154.5 * 250 / 150, 5);
    // A piece will not turn into a glass.
    expect((await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Phulka", count: 1, unit: "glass" })).status).toBe(400);
  });

  it("steps, comes off at none, and every change can be undone exactly", async () => {
    const k = await start();
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Palak paneer", count: 1 });
    const step = await post(k, "/api/plan/added/set", { who: "ekta", id: added.id, count: 1.25 });
    expect(step.body.was).toEqual(added);
    expect(addedOf(k)[0]!.count).toBe(1.25);
    expect((await post(k, "/api/plan/added/restore", { who: "ekta", id: added.id, item: step.body.was })).status).toBe(200);
    expect(addedOf(k)).toEqual([added]);
    const off = await post(k, "/api/plan/added/set", { who: "ekta", id: added.id, count: 0 });
    expect(off.body.removed).toBe(added.id);
    expect(addedOf(k)).toEqual([]);
    await post(k, "/api/plan/added/restore", { who: "ekta", id: added.id, item: off.body.was });
    expect(addedOf(k)).toEqual([added]);
    // The add itself undone (the toast's Undo): taken off.
    await post(k, "/api/plan/added/restore", { who: "ekta", id: added.id, item: null });
    expect(addedOf(k)).toEqual([]);
    expect((await post(k, "/api/plan/added/set", { who: "ekta", id: "nope", count: 1 })).status).toBe(400);
  });

  it("is refused for a meal they have no plate at, and with tracking off", async () => {
    const k = await start();
    const out = await post(k, "/api/plan/added", { who: "ekta", date: "2026-12-05", meal: "Dinner", dish: "Curd", count: 1 });
    expect(out.status).toBe(400);
    expect(out.body.reason).toContain("no plate");
    const off = await start({ tracked: false });
    expect((await post(off, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 })).status).toBe(400);
  });

  it("is kept when the meal is planned again, and the plan and score steps are told it is the family's", async () => {
    const k = await start();
    await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 0.5 });
    k.planner.week.plans.save([dinner(DAY, ["Phulka", "Dal tadka"])], "app");
    expect((await plate(k)).dishes.map((x: any) => x.dish)).toEqual(["Phulka", "Dal tadka", "Curd"]);
    const h = k.planner.week.households.load().household;
    // Live run 11 bug 3: a name the plan step sees is a dish it may plan. Only what it adds to their numbers, never its name.
    const curd = addedOf(k)[0]!, kcal = Math.round(curd.per.kcal * curd.count), protein = Math.round(curd.per.protein_g * curd.count);
    expect(addedNote({ date: DAY, meal: "Dinner" }, h, "ekta")).toBe(` [an extra item the family added to this plate for this meal only, kept whatever is planned: ${kcal} kcal, ${protein} g protein]`);
    expect(addedNote({ date: DAY, meal: "Lunch" }, h, "ekta")).toBe("");
    expect(addedLine(h, DAY, "Dinner")).toContain(`an extra item Ekta added at this meal: ${kcal} kcal, ${protein} g protein`);
    expect(addedLine(h, DAY, "Dinner")).not.toMatch(/curd/i);
    expect(addedLine(h, DAY, "Lunch")).toBe(null);
    // Nor in the household JSON the plan, score and read steps are given.
    expect(planningText(h)).not.toMatch(/curd/i);
    expect(householdText(h)).not.toMatch(/curd/i);
  });

  it("typed and on no list: its numbers are read once, marked estimated, and kept in the dish book", async () => {
    const model = fakeModel({ numbers: [numbersAnswer(() => ({ unit: "glass", kcal: 180, protein_g: 6, carbs_g: 28, fat_g: 5, fibre_g: 2 }), () => 1)] });
    const k = await start({ model });
    const est = await post(k, "/api/plan/added/estimate", { who: "ekta", date: DAY, meal: "Dinner", dish: "Nani's ragi drink" });
    expect(est.status).toBe(200);
    expect(est.body.dish).toMatchObject({ dish: "Nani's ragi drink", unit: "glass", count: 1, family: false, estimated: true });
    expect(est.body.dish.per.kcal).toBeGreaterThan(0);
    const add = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Nani's ragi drink", count: 1 });
    expect(add.body.added).toMatchObject({ estimated: true, unit: "glass" });
    // One read: the add used the numbers the estimate kept.
    expect(model.purposes()).toEqual(["numbers"]);
    expect((await plate(k)).dishes.at(-1).added.estimated).toBe(true);
  });

  // Live run 10: "sattu drink", typed once for one breakfast, became a dish the planner planned (a planner-made book row), in
  // lowercase. An added dish is for that meal only: no book row (the planner's dishes), its numbers kept apart; a typed name is
  // written as the book writes one ("Sattu drink"), or as the list has it when it names a dish on it.
  it("never enters the planner's dishes: no book row, its numbers kept apart and read once; a typed name gets the book's capital", async () => {
    const model = fakeModel({ numbers: [numbersAnswer(() => ({ unit: "glass", kcal: 180, protein_g: 9, carbs_g: 28, fat_g: 3, fibre_g: 2 }), () => 1)] });
    const k = await start({ model });
    const rows = () => k.kit.db.select().from(library).all().map((r) => r.name).sort();
    const before = rows();
    const est = await post(k, "/api/plan/added/estimate", { who: "ekta", date: DAY, meal: "Dinner", dish: "sattu drink" });
    expect(est.body.dish).toMatchObject({ dish: "Sattu drink", estimated: true, unit: "glass" });
    const add = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "sattu drink", count: 1.25 });
    expect(add.body.added).toMatchObject({ dish: "Sattu drink", unit: "glass", count: 1.25, estimated: true });
    expect(rows()).toEqual(before);
    // Read once: a second add of it (another day) reads no numbers again.
    k.planner.week.plans.save([dinner(DAY, ["Phulka"]), dinner("2026-12-06", ["Phulka"])], "app");
    await post(k, "/api/plan/added", { who: "ekta", date: "2026-12-06", meal: "Dinner", dish: "Sattu drink", count: 1 });
    expect(model.purposes()).toEqual(["numbers"]);
    expect(rows()).toEqual(before);
    // It is not one of the family's dishes either.
    expect((await get(k, `/api/plan/dishes?who=ekta&meal=Dinner&date=${DAY}&q=sattu`)).body.family).toEqual([]);
    // Typed as a dish on the list is said as the list says it.
    const curd = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "  sprouts SALAD ", count: 1 });
    expect(curd.body.added).toMatchObject({ dish: "Sprouts salad" });
    expect(curd.body.added.estimated).toBeUndefined();
  });
});

describe("an added dish's ingredients on the shopping list (owner, 18 Dec)", () => {
  it("a follows-plan item the added dish uses is needed for that meal, scaled to the amount; taken off, it is not", async () => {
    const k = await start();
    await k.op("set_item", { item: "milk", follows_plan: true });
    const it = () => itemFor(k.kit.db, "milk")!;
    expect(planUse(k.kit.db, it(), "2026-12-01")).toEqual([]);
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 2 });
    const use = planUse(k.kit.db, it(), "2026-12-01");
    expect(use).toHaveLength(1);
    expect(use[0]).toMatchObject({ date: DAY, slot: "Dinner" });
    expect(use[0]!.amount).toBeCloseTo(154.5 * 2, 5);
    // Undo (or a step to none) takes it back off the list.
    await post(k, "/api/plan/added/set", { who: "ekta", id: added.id, count: 0 });
    expect(planUse(k.kit.db, it(), "2026-12-01")).toEqual([]);
  });
});

// Review I3: a chat turn loads the household, waits seconds for the model, then saves. What the Week page changed meanwhile (a
// dish added, a portion stepped) is never undone by that save: added dishes are only ever written by their own routes, and a
// person's portions are merged (what the turn changed, over what is saved now).
describe("a save from a household loaded before the page changed it (review I3)", () => {
  it("keeps the dishes added and the portions stepped meanwhile, with what the turn itself changed", async () => {
    const k = await start();
    const stale = k.planner.week.households.load();
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 });
    expect((await post(k, "/api/plan/portions", { who: "ekta", dish: "Phulka", count: 3 })).status).toBe(200);
    // The turn changed Ekta (a note and a portion of her own) and not Viru.
    const turn = stale.household.tree.map((n) => (n.id === "ekta" ? { ...n, about: [...n.about, "likes curd"], portions: [...(n.portions ?? []), { dish: "Dal tadka", count: 1, by: "family" as const }] } : n));
    k.planner.week.households.save({ ...stale, household: { ...stale.household, tree: turn } }, "app");
    const ekta = k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!;
    expect(ekta.added).toEqual([added]);
    expect(ekta.about).toContain("likes curd");
    expect(ekta.portions).toEqual([{ dish: "Phulka", count: 3, unit: "piece", by: "family" }, { dish: "Dal tadka", count: 1, by: "family" }]);
    // A save of the setup alone, from the same old load, changes no one.
    const { body: { added: more } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Plain curd", count: 1 });
    k.planner.week.households.save({ ...stale, setup: { ...stale.setup, questions: [] } }, "app");
    const again = k.planner.week.households.load().household.tree.find((n) => n.id === "ekta")!;
    expect(again.added).toEqual([added, more]);
    expect(again.portions).toEqual(ekta.portions);
  });
});

// Re-review N1, N2, N3 (the reviewer's repro, rv/race.test.ts): the save knows how the household was loaded by person id, so a
// person a turn rebuilt (edits.ts node()) still merges; a dish both changed keeps one row, the most recent change; a person
// added while the turn ran stays.
describe("a save from an old load, the reviewer's cases (re-review N1, N2, N3)", () => {
  const P = (id: string, extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
  const rice = (count: number) => [{ dish: "Rice", count, unit: "katori", by: "family" }];
  async function home() {
    const k = await boot({ now: NOW });
    const hs = k.planner.week.households;
    const s0 = hs.load();
    hs.save({ ...s0, household: { ...s0.household, tree: [P("household", { kind: "household", nutrition: { on: true } }), P("ekta", { portions: rice(1) })] as never } }, "app");
    const page = (count: number) => { const p = hs.load(); hs.save({ ...p, household: { ...p.household, tree: p.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: rice(count) } : n)) } as never }, "page"); };
    const ekta = () => hs.load().household.tree.find((n) => n.id === "ekta")!;
    return { hs, page, ekta };
  }
  it("A: a turn that changed her by a spread keeps the page's step", async () => {
    const { hs, page, ekta } = await home();
    const turn = hs.load();
    page(2);
    hs.save({ ...turn, household: { ...turn.household, tree: turn.household.tree.map((n) => (n.id === "ekta" ? { ...n, about: ["likes curd"] } : n)) } }, "turn");
    expect([ekta().portions, ekta().about]).toEqual([rice(2), ["likes curd"]]);
  });
  it("B (N1): a turn that rebuilt her through a node upsert keeps the page's step", async () => {
    const { hs, page, ekta } = await home();
    const turn = hs.load();
    page(3);
    const h = applyChanges(turn.household, { tree: { upsert: [{ id: "ekta", about: ["eats early"] }] } } as never, "2026-12-02");
    hs.save({ ...turn, household: h }, "turn");
    expect([ekta().portions, ekta().about]).toEqual([rice(3), ["eats early"]]);
  });
  it("C (N2): both changed the same dish: one row, the most recent change (the page's, made after the turn's load)", async () => {
    const { hs, page, ekta } = await home();
    const turn = hs.load();
    page(4);
    hs.save({ ...turn, household: { ...turn.household, tree: turn.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: rice(1.5) } : n)) } as never }, "turn");
    expect(ekta().portions).toEqual(rice(4));
    // The other way round: the turn's change is the newer one when the page changed the dish before the turn loaded.
    page(5);
    const later = hs.load();
    hs.save({ ...later, household: { ...later.household, tree: later.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: rice(1.5) } : n)) } as never }, "turn");
    expect(ekta().portions).toEqual(rice(1.5));
  });
  it("R1: a dated model row a plan run saved meanwhile never drops the family's stated row of the same dish (re-review 2)", async () => {
    const k = await boot({ now: NOW });
    const hs = k.planner.week.households;
    const s0 = hs.load();
    const sized = { dish: "Rice", count: 1, unit: "katori", by: "model", stage: "woman" };
    hs.save({ ...s0, household: { ...s0.household, tree: [P("household", { kind: "household", nutrition: { on: true } }), P("ekta", { portions: [sized] })] as never } }, "app");
    const turn = hs.load();
    // A plan run not serialized with the turn saves a dated revise row for rice.
    const revise = { dish: "Rice", meal: "Dinner", date: "2026-12-15", count: 1.25, by: "model" };
    const cur = hs.load();
    hs.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: [...(n.portions ?? []), revise] } : n)) } as never }, "app");
    // The turn saves the portion Ekta stated.
    const stated = { dish: "Rice", count: 2, unit: "katori", by: "family", said: { quote: "I have 2 katori rice" } };
    hs.save({ ...turn, household: { ...turn.household, tree: turn.household.tree.map((n) => (n.id === "ekta" ? { ...n, portions: [...(n.portions ?? []), stated] } : n)) } as never }, "turn");
    expect(hs.load().household.tree.find((n) => n.id === "ekta")!.portions).toEqual([sized, revise, stated]);
  });

  it("D (N3): a person added while the turn ran is kept; one the turn took off stays off", async () => {
    const { hs, ekta } = await home();
    const turn = hs.load();
    const p = hs.load();
    hs.save({ ...p, household: { ...p.household, tree: [...p.household.tree, P("anay") as never] } }, "page");
    hs.save({ ...turn, household: { ...turn.household, tree: turn.household.tree.map((n) => (n.id === "ekta" ? { ...n, about: ["x"] } : n)) } }, "turn");
    expect(hs.load().household.tree.map((n) => n.id)).toEqual(["household", "ekta", "anay"]);
    expect(ekta().about).toEqual(["x"]);
    const t2 = hs.load();
    hs.save({ ...t2, household: { ...t2.household, tree: t2.household.tree.filter((n) => n.id !== "anay") } }, "turn");
    expect(hs.load().household.tree.map((n) => n.id)).toEqual(["household", "ekta"]);
  });
});

// Review I4: an added dish buys groceries only while it is shown: its meal cooked at home, the person at it, tracking on.
describe("an added dish no longer shown buys nothing (review I4)", () => {
  it("person away, meal taken off the plan, or tracking off: its ingredients are not needed", async () => {
    const k = await start();
    await k.op("set_item", { item: "milk", follows_plan: true });
    const it = () => itemFor(k.kit.db, "milk")!;
    await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 });
    expect(planUse(k.kit.db, it(), "2026-12-01")).toHaveLength(1);
    const setEkta = (f: (n: any) => any) => {
      const cur = k.planner.week.households.load();
      k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "ekta" ? f(n) : n)) } }, "test");
    };
    // Away that day.
    setEkta((n) => ({ ...n, presence: { usuallyHome: true, away: [{ from: DAY, to: DAY }] } }));
    expect(planUse(k.kit.db, it(), "2026-12-01")).toEqual([]);
    setEkta((n) => ({ ...n, presence: { usuallyHome: true } }));
    expect(planUse(k.kit.db, it(), "2026-12-01")).toHaveLength(1);
    // Tracking off for the family.
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "household" ? { ...n, nutrition: { on: false } } : n)) } }, "test");
    expect(planUse(k.kit.db, it(), "2026-12-01")).toEqual([]);
    const off = k.planner.week.households.load();
    k.planner.week.households.save({ ...off, household: { ...off.household, tree: off.household.tree.map((n) => (n.id === "household" ? { ...n, nutrition: { on: true } } : n)) } }, "test");
    expect(planUse(k.kit.db, it(), "2026-12-01")).toHaveLength(1);
    // The meal taken off the plan.
    k.planner.week.plans.removeMeals(["Dinner"], DAY, "test");
    expect(planUse(k.kit.db, it(), "2026-12-01")).toEqual([]);
  });
});

// Review I5: an Undo's item is checked like an add, and one bad item kept by any means never breaks the shopping.
describe("added/restore takes only an item an add could make (review I5)", () => {
  it("refuses a bad count, numbers, ingredients, measure, or a meal with no plate; puts back a good one", async () => {
    const k = await start();
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 });
    await post(k, "/api/plan/added/set", { who: "ekta", id: added.id, count: 0 });
    const bad = [{ count: 1e6 }, { count: 0 }, { per: { ...added.per, kcal: "abc" } }, { per: { ...added.per, kcal: -5 } }, { ingredients: [null] },
      { ingredients: [{ name: "milk", grams: "x" }] }, { unit: "bowl" }, { date: "2026-12-05" }, { meal: "Brunch" }, { by: 7 }];
    for (const b of bad) {
      const r = await post(k, "/api/plan/added/restore", { who: "ekta", id: added.id, item: { ...added, ...b } });
      expect([JSON.stringify(b), r.status]).toEqual([JSON.stringify(b), 400]);
    }
    expect(addedOf(k)).toEqual([]);
    expect((await post(k, "/api/plan/added/restore", { who: "ekta", id: added.id, item: added })).status).toBe(200);
    expect(addedOf(k)).toEqual([added]);
  });

  it("a malformed item already kept is skipped by the shopping, never thrown on", async () => {
    const k = await start();
    await k.op("set_item", { item: "milk", follows_plan: true });
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 });
    const row = k.kit.db.select().from(planner_household).get()!;
    const tree = JSON.parse(row.tree).map((n: any) => (n.id === "ekta" ? { ...n, added: [{ ...added, id: "x1", ingredients: [null, { name: "milk", grams: "x" }] }, { ...added, id: "x2", count: "two" }, null, added] } : n));
    k.kit.db.update(planner_household).set({ tree: JSON.stringify(tree) }).run();
    const use = planUse(k.kit.db, itemFor(k.kit.db, "milk")!, "2026-12-01");
    expect(use).toHaveLength(1);
    expect(use[0]!.amount).toBeCloseTo(154.5, 5);
  });
});

// Review M5: added dishes are not kept forever, and the shopping reads them once a run.
describe("added dishes over time (review M5)", () => {
  it("one older than the plan's history (14 days) goes at the next change; the shopping can be given them once for many items", async () => {
    const k = await start();
    const { body: { added } } = await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Curd", count: 1 });
    const row = k.kit.db.select().from(planner_household).get()!;
    const old = { ...added, id: "old", date: "2026-11-01" }, recent = { ...added, id: "recent", date: "2026-11-25" };
    k.kit.db.update(planner_household).set({ tree: JSON.stringify(JSON.parse(row.tree).map((n: any) => (n.id === "ekta" ? { ...n, added: [old, recent, added] } : n))) }).run();
    await post(k, "/api/plan/added/set", { who: "ekta", id: added.id, count: 2 });
    expect(addedOf(k).map((a) => a.id)).toEqual(["recent", added.id]);
    expect(ADDED_KEPT_DAYS).toBe(HISTORY_DAYS);
    await k.op("set_item", { item: "milk", follows_plan: true });
    const all = addedUse(k.kit.db, "2026-12-01");
    expect(planUse(k.kit.db, itemFor(k.kit.db, "milk")!, "2026-12-01", all)).toEqual(planUse(k.kit.db, itemFor(k.kit.db, "milk")!, "2026-12-01"));
  });
});

describe("the add sheet's search, review round 4", () => {
  const search = async (k: K, q = "", who = "ekta") => (await get(k, `/api/plan/dishes?who=${who}&meal=Dinner&date=${DAY}${q ? `&q=${encodeURIComponent(q)}` : ""}`)).body;
  const setTargets = (k: K, targets: object[]) => {
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: cur.household.tree.map((n) => (n.id === "ekta" ? { ...n, targets } : n)) as never } }, "test");
  };
  it("R4-3: a limit only (\"at most 40 g fat\") is never a nutrient to seek: the more dishes are protein's, never the fattiest", async () => {
    const k = await start();
    setTargets(k, []);
    const protein = (await search(k)).more.map((h: any) => h.dish);
    setTargets(k, [{ id: "f", nutrient: "fat_g", min: null, max: 40, said: { quote: "at most 40 g fat" } }]);
    const limited = (await search(k)).more.map((h: any) => h.dish);
    expect(limited).toEqual(protein);
    expect(limited.join(" ")).not.toMatch(/pickle|chammanthi|sol kadhi/i);
  });
  it("R4-4: the family's own dish is found by another name the catalog gives it (\"buttermilk\" → their Chaas)", async () => {
    const k = await start();
    k.kit.db.insert(library).values({ key: "chaas", slot: "Lunch", name: "Chaas", origin: "family_added", contains: "[]", contains_read: "[]", updated_by: "test" }).run();
    const r = await search(k, "buttermilk");
    expect(r.family.map((h: any) => h.dish)).toEqual(["Chaas"]);
    expect(r.more.map((h: any) => h.dish)).not.toContain("Chaas");
  });
  it("R4-7: the family's dishes are read once while nothing changes (not on every keystroke), from a window of the plan", async () => {
    const k = await start();
    const plans = k.planner.week.plans as { list: (from: string, to: string) => unknown[] };
    const list = plans.list.bind(plans), seen: [string, string][] = [];
    plans.list = (from, to) => { seen.push([from, to]); return list(from, to); };
    // (The first search may cache a dish's values once, a write: read again after it, then not while the typing goes on.)
    for (const q of ["d", "da", "dal", "dals", "dal t", "dal ta"]) await search(k, q);
    expect(seen.length).toBeLessThanOrEqual(2);
    for (const [from] of seen) expect(from >= "2026-10-01").toBe(true);
    // A change is seen at once.
    k.planner.week.plans.save([dinner(DAY, ["Phulka", "Moong dal"])], "app");
    expect((await search(k, "moong")).family.map((h: any) => h.dish)).toEqual(["Moong dal"]);
  });
  it("R4-7: numbers read for typed dishes keep only those an added dish uses and the last few read", async () => {
    const model = fakeModel({ numbers: [numbersAnswer(() => ({ unit: "glass", kcal: 120, protein_g: 4, carbs_g: 20, fat_g: 2, fibre_g: 1 }))] });
    const k = await start({ model });
    await post(k, "/api/plan/added", { who: "ekta", date: DAY, meal: "Dinner", dish: "Sattu drink", count: 1 });
    for (let i = 0; i < 15; i++) await post(k, "/api/plan/added/estimate", { who: "ekta", date: DAY, meal: "Dinner", dish: `Odd drink ${i}` });
    const kept = () => Object.keys(JSON.parse(k.kit.db.select().from(house).get()!.added_numbers ?? "{}"));
    expect(kept()).toContain("sattu drink");
    expect(kept()).toContain("odd drink 14");
    expect(kept()).not.toContain("odd drink 0");
    expect(kept().length).toBeLessThanOrEqual(11);
  });
});
