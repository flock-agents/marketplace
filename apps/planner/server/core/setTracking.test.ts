// Round 4 C: planner_set_tracking turns tracking on or off and nothing else: no read, plan, score or search call, nothing owed.
// Owner, 16 Dec: one family-level switch ({ on, who? }, no person): on, everyone gets default portions and their numbers, and one
// read-back for the house, people grouped by life stage, then tomorrow's plates with each person's portions. Targets only for
// the people who stated them: everyone else is told their numbers, never short of anything.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { checkFields } from "../agentOps";
import { fakeModel, numbersAnswer, numbersAsked } from "./fakeModel.fixture";
import { keepReadNumbers } from "../dishBook";
import { plateNumbers } from "./nutrition";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const person = (id: string, name: string, extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra });
const MODEL_ROWS = [{ dish: "Phulka", count: 2, unit: "piece", by: "model" }, { dish: "Dal", count: 1, unit: "katori", by: "model" }];
const rows = (stage: string) => MODEL_ROWS.map((r) => ({ ...r, stage }));
const KABIR_AIM = { id: "son:protein_g", nutrient: "protein_g", min: 40, said: { quote: "x", by: "Ravi" } };
const HOUSE_NODE = { id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] };
const ROUTINE = { meals: [{ name: "Lunch" }, { name: "Dinner" }], where: [] as object[], cooks: [], words: [] };
const WEIGHTS = { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 };
/** Tracking off; Ravi and Kabir have portions (adult, child), Kabir a protein target, Meera nothing yet. */
const HOUSE = { tree: [HOUSE_NODE, person("self", "Ravi", { portions: rows("adult") }),
  person("son", "Kabir", { about: ["8 years old"], portions: rows("child"), targets: [KABIR_AIM] }), person("wife", "Meera")] as Record<string, unknown>[],
  routine: ROUTINE, weights: WEIGHTS };
/** The same with Meera's portions too: turning tracking on calls no model. */
const HOUSE_ALL = { ...HOUSE, tree: HOUSE.tree.map((n) => (n.id === "wife" ? { ...n, portions: rows("adult") } : n)) };
const on = (h: typeof HOUSE) => ({ ...h, tree: h.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)) });
const cook = (date: string, meal: string, dishes = ["Phulka", "Dal"]): PlannedMeal => ({ date, meal, status: "cook", dishes, plates: [{ who: "household", dishes }] });
const PLAN: PlannedMeal[] = ["2026-12-03", "2026-12-04"].flatMap((date) => ["Lunch", "Dinner"].map((meal) => cook(date, meal)));
const per = { kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 };
/** Numbers read from ingredients (owner, 16 Dec): kept with their grams, so never read again as an older whole-dish guess. */
const GRAMS = [{ name: "wheat flour", grams: 40 }];
const NO_CALLS = ["read", "plan", "search", "suggest"];
const PLATES = (meera = "Phulka 2 · Dal 1 katori") => `Ravi: Phulka 2 · Dal 1 katori\nKabir: Phulka 2 · Dal 1 katori\nMeera: ${meera}`;

/** `first`: after the first plan (facts, no read-back text: 5.7.0-beta.7, stage's answers); else before it, where the read-back is
 *  the message, posted as written, so its words can be checked. */
async function home(model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] }), house: object = HOUSE_ALL, plan = PLAN, numbers = true, first = false) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: house as never, setup: { ...stored.setup,
    ...(first ? { firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } : {}) } }, "test");
  if (numbers) keepReadNumbers(k.kit.db, [{ dish: "Phulka", meal: "Lunch", unit: "piece", per, ingredients: GRAMS }, { dish: "Dal", meal: "Lunch", unit: "katori", per, ingredients: GRAMS }], "test");
  k.planner.week.plans.save(plan, "app");
  return { k, model };
}
type K = Awaited<ReturnType<typeof home>>["k"];
const nodeOf = (k: K, id: string) => k.planner.week.households.load().household.tree.find((n) => n.id === id)!;

describe("set_tracking: one switch for the family", () => {
  // Round 7 fix I1: the read-back's stage is Flock's age first, then the stage the numbers read sized the rows for.
  it("Flock's age names the stage over the stored one", async () => {
    const k = await boot({ model: fakeModel({}), now: NOW, household: async () => ({ "household.people": [{ name: "Kabir", age: 15 }] }) });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE_ALL as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    keepReadNumbers(k.kit.db, [{ dish: "Phulka", meal: "Lunch", unit: "piece", per, ingredients: GRAMS }, { dish: "Dal", meal: "Lunch", unit: "katori", per, ingredients: GRAMS }], "test");
    k.planner.week.plans.save(PLAN, "app");
    // After the first plan whose portions were assumed is a fact (the plates stay on the Week page).
    expect((await k.op("set_tracking", { on: true })).facts.notes.join("\n")).toContain("I have assumed adult portion sizes for Ravi and Meera, and teen for Kabir,");
  });

  it("on: saved for the family, one read-back for the house (people by stage, then tomorrow's plates, a line a person); no model call, nothing owed", async () => {
    const { k, model } = await home();
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"));
    const r = await k.op("set_tracking", { on: true });
    expect(r.ok).toBe(true);
    expect(r.saved).toEqual(["Tracking on for the family."]);
    // Before the first plan the read-back is the message; it asks for the correction itself: no separate question.
    expect(r.message).toBe(`I have assumed adult portion sizes for Ravi and Meera, and child for Kabir, correct me if I am wrong.\nTomorrow:\nLunch:\n${PLATES()}\nDinner:\n${PLATES()}`);
    // Kabir's day (42 g) meets his 40 g: nobody short.
    expect(r.facts?.still_short).toBeUndefined();
    expect(model.calls).toHaveLength(0);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-01", "2026-12-31"))).toBe(before);
    // The switch is the household's; no person carries one.
    expect(nodeOf(k, "household").nutrition).toEqual({ on: true });
    expect(["self", "son", "wife"].map((id) => nodeOf(k, id).nutrition ?? null)).toEqual([null, null, null]);
    expect(nodeOf(k, "son").targets).toHaveLength(1);
  });

  it("on closes the offer still open, in today's words or as it was worded before (review M3)", async () => {
    const { k } = await home();
    const w = k.planner.week.households, cur = w.load();
    const asked = ["Want me to track protein, carbs and calories for anyone?", "Want me to track protein, carbs and calories for the family?"];
    w.save({ ...cur, setup: { ...cur.setup, questions: asked.map((text) => ({ text, at: "2026-12-01T10:00:00.000Z" })) } }, "test");
    await k.op("set_tracking", { on: true });
    expect(w.load().setup.questions.map((q) => !!q.closed)).toEqual([true, true]);
  });

  it("on: only a person who stated a target can be short; everyone else is inform-only", async () => {
    const house = { ...HOUSE_ALL, tree: HOUSE_ALL.tree.map((n) => (n.id === "son" ? { ...n, targets: [{ ...KABIR_AIM, min: 60 }] } : n)) };
    const { k } = await home(fakeModel({}), house);
    const r = await k.op("set_tracking", { on: true });
    // Ravi and Meera eat the same 42 g of protein a day and are never listed: they stated nothing.
    // Round 14: one fact a person and target, its two short days in it.
    expect(r.facts.still_short.map((s: { person: string; what: string; days: number }) => [s.person, s.what, s.days])).toEqual([["Kabir", "protein", 2]]);
    expect(r.facts.still_short[0].fact).toContain("Kabir's target of at least 60 g protein a day is not reachable with the family's current meals");
  });

  it("off: only saved; portions and targets kept; no model call", async () => {
    const { k, model } = await home(undefined, on(HOUSE_ALL));
    const r = await k.op("set_tracking", { on: false });
    expect(r.ok).toBe(true);
    expect(r.saved).toEqual(["Tracking off for the family."]);
    expect(r.message).toBeUndefined();
    expect(model.calls).toHaveLength(0);
    expect(nodeOf(k, "household").nutrition).toEqual({ on: false });
    expect(nodeOf(k, "self").portions).toHaveLength(2);
    expect(nodeOf(k, "son").targets).toHaveLength(1);
  });

  // The model sets default portions per dish by life stage, in the one numbers call (fix I1) for the dishes with none.
  it("someone with no portions yet: one numbers call for the dishes and their portions, theirs only; \"you\" for the sender; nothing asked again later", async () => {
    const numbersFor = numbersAnswer((dish) => ({ unit: dish === "Dal" ? "katori" : "piece", kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 }),
      (dish) => (dish === "Phulka" ? 3 : 0.5));
    const model = fakeModel({ numbers: [numbersFor], read: [{ touches: [], answered: [], saved: [] }] });
    const { k } = await home(model, HOUSE, PLAN, false, true);
    const r = await k.op("set_tracking", { on: true, who: "Meera" });
    // After the first plan (owner 20 Dec): facts, never the read-back's plates: whose portions were assumed ("you" for the sender),
    // tomorrow's meals with each person's day totals, and the Week page link.
    expect(r.message).toBeUndefined();
    expect(r.facts.notes).toEqual(["Tracking on for the family.", "I have assumed adult portion sizes for Ravi and you, and child for Kabir, correct me if I am wrong."]);
    expect(r.facts.meals.map((m: any) => `${m.day} ${m.meal}: ${m.dishes}`)).toEqual(["Thursday Lunch: Phulka, Dal", "Thursday Dinner: Phulka, Dal"]);
    expect(r.facts.nutrition.map((x: any) => x.person)).toEqual(["Ravi", "Kabir", "Meera"]);
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(JSON.stringify(r.facts)).not.toContain("Phulka 3");
    expect(model.purposes()).toEqual(["numbers"]);
    // Ravi and Kabir have their portions: only Meera is asked about, each dish once.
    const asked = numbersAsked(model.calls[0]);
    expect(asked.dishes).toEqual(["Phulka", "Dal"]);
    // Phulka is a catalog dish (catalog-numbers.json), and Dal its kind's bare name (Moong dal's numbers): Meera, with no stage,
    // is asked her portion of each in its unit.
    expect(asked.people.map((p) => [p.id, p.stage, p.dishes])).toEqual([["wife", null, [{ dish: "Phulka", unit: "piece" }, { dish: "Dal", unit: "katori" }]]]);
    // Each row keeps the stage the numbers read sized it for: the read-back names it (round 7 fix I1).
    expect(nodeOf(k, "wife").portions).toEqual([{ dish: "Phulka", count: 3, unit: "piece", by: "model", stage: "adult" }, { dish: "Dal", count: 0.5, unit: "katori", by: "model", stage: "adult" }]);
    // A later, unrelated message: no second portions call, no read-back and no gaps ride along.
    const later = await k.op("tell", { lines: [{ id: "x", text: "we're eating out Saturday", who: "Ravi" }] });
    expect(model.purposes()).toEqual(["numbers", "read"]);
    // (Its message, if any, is the planner's own grocery question after the first plan, never a read-back.)
    expect(String(later.message ?? "")).not.toContain("I have assumed");
    expect(later.facts?.nutrition).toBeUndefined();
    expect(later.facts?.still_short).toBeUndefined();
  });

  it("a portions call that fails: tracking is on, nothing is stored, each dish says not counted yet (never a silent 1)", async () => {
    const { k, model } = await home(fakeModel({}), HOUSE);
    const r = await k.op("set_tracking", { on: true });
    expect(r.saved).toEqual(["Tracking on for the family."]);
    // The call failed: Meera has no portion, so she is not said to have one assumed (live run 5); her plate says not counted.
    const plates = PLATES("Phulka (not counted yet) · Dal (not counted yet)");
    expect(r.message).toBe(`I have assumed adult portion sizes for Ravi, and child for Kabir, correct me if I am wrong.\nTomorrow:\nLunch:\n${plates}\nDinner:\n${plates}`);
    // The failed call is tried once more (numbers.ts readBatch).
    expect(model.purposes()).toEqual(["numbers", "numbers"]);
    expect(nodeOf(k, "wife").portions ?? []).toEqual([]);
  });

  // Live run 6: Anay had four model rows (child), none of them on tomorrow's plates, and the read-back said "I have assumed child
  // portion sizes for Anay" over plates all "not counted yet". It claims only the portions on the plates it shows.
  it("a person whose portions are all on other days is not said to have any assumed, and gives no stage word", async () => {
    const elsewhere = [{ dish: "Banana", count: 1, unit: "piece", by: "model", stage: "child" }];
    const house = { ...HOUSE, tree: HOUSE.tree.map((n) => (n.id === "son" ? { ...n, portions: elsewhere } : n.id === "self" ? { ...n, portions: [] } : n)) };
    const { k } = await home(fakeModel({}), house);
    const r = await k.op("set_tracking", { on: true });
    const none = "Phulka (not counted yet) · Dal (not counted yet)";
    const plates = `Ravi: ${none}\nKabir: ${none}\nMeera: ${none}`;
    expect(r.message).toBe(`Tomorrow:\nLunch:\n${plates}\nDinner:\n${plates}`);
  });

  it("the stage word comes from the rows behind the portions shown, never from a row on another day", async () => {
    const son = [{ dish: "Phulka", count: 1, unit: "piece", by: "model", stage: "child" }, { dish: "Dal", count: 0.5, unit: "katori", by: "model", stage: "child" },
      { dish: "Banana", count: 1, unit: "piece", by: "model", stage: "elder" }];
    const house = { ...HOUSE_ALL, tree: HOUSE_ALL.tree.map((n) => (n.id === "son" ? { ...n, portions: [son[2], son[0], son[1]] } : n)) };
    const { k } = await home(fakeModel({}), house);
    expect((await k.op("set_tracking", { on: true })).message).toStartWith("I have assumed adult portion sizes for Ravi and Meera, and child for Kabir,");
  });

  it("tomorrow with no home meal: the next planned day, named; meals away from home are left out", async () => {
    const house = { ...HOUSE_ALL, routine: { ...ROUTINE, where: [{ who: "son", meal: "Lunch", weekdays: ["Fri"], where: "out" }] } };
    const away = (date: string, meal: string) => ({ ...cook(date, meal), status: "eat_out" as const, dishes: [], plates: [] });
    const plan = [away("2026-12-03", "Lunch"), away("2026-12-03", "Dinner"), cook("2026-12-04", "Lunch"), cook("2026-12-04", "Dinner", ["Dal"])];
    const { k, model } = await home(fakeModel({}), house, plan);
    const r = await k.op("set_tracking", { on: true });
    expect(r.message).toBe("I have assumed adult portion sizes for Ravi and Meera, and child for Kabir, correct me if I am wrong.\nFriday:\n"
      + "Lunch:\nRavi: Phulka 2 · Dal 1 katori\nMeera: Phulka 2 · Dal 1 katori\nDinner:\nRavi: Dal 1 katori\nKabir: Dal 1 katori\nMeera: Dal 1 katori");
    expect(model.purposes().filter((p) => NO_CALLS.includes(p))).toEqual([]);
  });

  // Owner, 16 Dec: an infant is not planned: shown, never counted. The read-back neither names them nor shows their plate.
  it("an infant is left out of the read-back, and asks for no portion", async () => {
    const house = { ...HOUSE_ALL, tree: [...HOUSE_ALL.tree, person("baby", "Mia", { age: 0 })] };
    const { k, model } = await home(fakeModel({}), house);
    const r = await k.op("set_tracking", { on: true });
    expect(r.message).toBe(`I have assumed adult portion sizes for Ravi and Meera, and child for Kabir, correct me if I am wrong.\nTomorrow:\nLunch:\n${PLATES()}\nDinner:\n${PLATES()}`);
    expect(model.calls).toHaveLength(0);
    expect(nodeOf(k, "baby").portions ?? []).toEqual([]);
    // The Week page still shows their tab, with their stage: not counted (infant).
    const read = await k.owner("GET", "/api/plan/nutrition?from=2026-12-03&to=2026-12-03");
    expect(read.body.people.find((p: { who: string }) => p.who === "baby")).toMatchObject({ tracked: true, stage: "infant" });
  });

  it("no planned home meal ahead at all: the life-stage line only", async () => {
    const { k } = await home(fakeModel({}), HOUSE_ALL, []);
    expect((await k.op("set_tracking", { on: true })).message).toBe("I have assumed adult portion sizes for Ravi and Meera, and child for Kabir, correct me if I am wrong.");
  });

  // Round 6 fix C1: a model default filled quietly is never a change: an unrelated message owes nothing and says no one's gaps.
  it("a dish with no portion yet and an unrelated tell: nothing owed, no plan update, no still_short, no plan call", async () => {
    const house = on({ ...HOUSE_ALL, tree: HOUSE_ALL.tree.map((n) => (n.id === "self" ? { ...n, portions: [MODEL_ROWS[0]],
      targets: [{ id: "self:protein_g", nutrient: "protein_g", min: 200, said: { quote: "200 g protein", by: "Ravi" } }] } : n)) });
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const { k } = await home(model, house, PLAN, true, true);
    const r = await k.op("tell", { lines: [{ id: "x", text: "we're eating out Saturday", who: "Meera" }] });
    expect(r.plan_update ?? null).toBeNull();
    expect(r.facts?.still_short).toBeUndefined();
    expect(model.purposes()).toEqual(["read"]);
  });

  it("already as asked: nothing saved, a note; a person is no field of it; a bad call is refused", async () => {
    const { k } = await home(undefined, on(HOUSE_ALL));
    const same = await k.op("set_tracking", { on: true });
    expect(same.saved).toEqual([]);
    expect(same.facts.notes).toEqual(["Tracking is already on for the family."]);
    expect(checkFields("set_tracking", { person: "Ravi", on: true })?.error).toContain("Its fields: on, who.");
    expect(checkFields("set_tracking", { on: true, who: "Ravi" })).toBeNull();
    const bad = await k.owner("POST", "/api/tracking", {});
    expect(bad.status).toBe(400);
  });
});

// Review 2 I9 + I5: the nutrition facts are each tracked person's whole-day totals for each date listed, every meal of that day
// counted (a question about one meal still gives the day), and a leftovers meal makes the day partial, never a silent 0.
describe("the nutrition facts are whole days", () => {
  const question = (meal: string) => ({ touches: [], answered: [], saved: [], plan_question: `what's for ${meal.toLowerCase()} tomorrow?`, plan_meals: [{ date: "2026-12-03", meal }] });
  it("a question about one meal gives the whole day's totals", async () => {
    const { k } = await home(fakeModel({ read: [question("Lunch")] }), on(HOUSE_ALL), PLAN, true, true);
    const r = await k.op("tell", { lines: [{ id: "q", text: "what's for lunch tomorrow?", who: "Ravi" }] });
    expect(r.facts.meals.map((m: any) => m.meal)).toEqual(["Lunch"]);
    // Ravi's adult rows: Phulka 2 and Dal 1 katori at each meal, 150 kcal each: 450 a meal, 900 for the day's two meals.
    const ravi = r.facts.nutrition.find((x: any) => x.person === "Ravi" && x.date === "2026-12-03");
    expect(ravi.kcal).toBe(900);
    expect(ravi.partial).toBeUndefined();
  });

  it("a meal not planned that day makes the day partial, whatever the reason; a box off the plan does not", async () => {
    for (const status of ["leftovers", "eat_out", "order_in", "skip"] as const) {
    const plan = PLAN.map((m) => (m.date === "2026-12-03" && m.meal === "Dinner" ? { ...m, status, dishes: [], plates: [] } : m));
    const { k } = await home(fakeModel({ read: [question("Lunch")] }), on(HOUSE_ALL), plan, true, true);
    const r = await k.op("tell", { lines: [{ id: "q", text: "what's for lunch tomorrow?", who: "Ravi" }] });
    const ravi = r.facts.nutrition.find((x: any) => x.person === "Ravi" && x.date === "2026-12-03");
    expect(ravi.kcal).toBe(450);
    expect(ravi.partial).toBe(true);
    }
    expect(plateNumbers([{ date: "2026-12-03", meal: "Lunch box", status: "skip", dishes: [], plates: [] }], on(HOUSE_ALL), () => null, { off: true })).toEqual([]);
  });
});
