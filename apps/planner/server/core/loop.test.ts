import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { aboutOnly, bareKey, changeScope, heldNow, onStep, planLoop } from "./loop";
import { PLAN_SYSTEM } from "./plan";
import { applyChanges } from "./edits";
import { emptyHousehold } from "./householdStore";
import { withoutCodeChecked, type Scorer, type Scores } from "./score";
import type { Household, PlannedMeal } from "./types";
import type { DishNumbers, NumbersBook, NumbersRead } from "./nutrition";
import { asIngredients, ingredientsAnswer, numbersAsked } from "./fakeModel.fixture";

const household = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
  routine: { meals: [{ name: "Lunch", off: [{ weekdays: ["Sun"], how: "eat_out" }] }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
} as unknown as Household;

const cooked: PlannedMeal = { date: "2026-12-05", meal: "Lunch", status: "cook", dishes: ["Rajma chawal"], plates: [{ who: "household", dishes: ["Rajma chawal"] }] };
const out: PlannedMeal = { date: "2026-12-06", meal: "Lunch", status: "eat_out", dishes: [], plates: [] };

describe("revising a plan", () => {
  it("never plans a meal the family eats out, even when a finding names it", async () => {
    const asked: string[][] = [];
    const ask: Ask = async (_purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      asked.push(ids);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Lemon rice"], plates: [{ who: "household", dishes: ["Lemon rice"] }] })) } as any };
    };
    let round = 0;
    const scorer: Scorer = async () => {
      const met = round++ > 0;
      const s: Scores = { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
        needs: [{ id: "rice-not-twice", met, why: "rice on both days", meals: ["2026-12-05 Lunch", "2026-12-06 Lunch"] }] } as unknown as Scores;
      return { ok: true, json: s };
    };
    const r = await planLoop(ask, scorer, { household, today: "2026-12-04", range: [cooked, out], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    expect(asked).toEqual([["2026-12-05|Lunch"]]);
    expect(r.ok && r.plan.find((m) => m.date === "2026-12-06")).toEqual(out);
  });

  const thu: PlannedMeal = { date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["Dal"], plates: [{ who: "household", dishes: ["Dal"] }] };
  const sat: PlannedMeal = { date: "2026-12-05", meal: "Dinner", status: "cook", dishes: ["Pasta"], plates: [{ who: "household", dishes: ["Pasta"] }] };
  const run = async (needId: string, meal: string, changedNeeds: Set<string> | null) => {
    const asked: string[][] = [];
    const ask: Ask = async (_p, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      asked.push(ids);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] })) } as any };
    };
    let round = 0;
    const scorer: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
      needs: [{ id: needId, met: round++ > 0, why: "not met", meals: [meal] }] } as unknown as Scores });
    const r = await planLoop(ask, scorer, { household, today: "2026-12-02", range: [thu, sat], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds });
    return { asked, r };
  };
  it("old unmet need never rewrites a shown meal", async () => {
    const { asked, r } = await run("milk-daily", "2026-12-03 Lunch", new Set());
    expect(asked).toEqual([]);
    expect(r.ok && r.plan).toEqual([thu, sat]);
  });
  it("need changed now may revise", async () => {
    const { asked } = await run("sat-dinner", "2026-12-05 Dinner", new Set(["sat-dinner"]));
    expect(asked).toEqual([["2026-12-05|Dinner"]]);
  });
});

// Round 14 fix 4 (protein report: a dropped round sent all 21 meals, marked them all tried, and the loop ended with rounds left):
// a dropped round's meals are tried again when nothing else is left, up to the last round; a revise call that fails is not a
// round of tries: the loop goes on, and stops after two failed calls in a row.
describe("a dropped or failed revise round never ends the loop early", () => {
  const rig = (reviseOk: (n: number) => boolean) => {
    let revises = 0;
    const ask: Ask = async (purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      if (purpose === "revise" && !reviseOk(++revises)) return { ok: false, code: "unavailable", message: "down" } as any;
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Lemon rice"], plates: [{ who: "household", dishes: ["Lemon rice"] }] })) } as any };
    };
    // The need never passes, and no round scores better: every round is dropped.
    const scorer: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
      needs: [{ id: "x", met: false, why: "not met", meals: ["2026-12-05 Lunch"] }] } as unknown as Scores });
    const logs: string[] = [];
    const go = () => planLoop(ask, scorer, { household, today: "2026-12-04", range: [cooked], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null }, (l) => logs.push(l));
    return { go, revises: () => revises, logs };
  };
  it("every failing meal tried in a dropped round: they are tried again, up to the last round", async () => {
    const r = rig(() => true);
    const out = await r.go();
    expect(out.ok).toBe(true);
    expect(r.revises()).toBe(4);
    expect(r.logs.filter((l) => /round \d not better, dropped/.test(l))).toHaveLength(4);
  });
  it("a failed revise call is not a round of tries: the loop goes on; two failed calls in a row stop it", async () => {
    const once = rig((n) => n !== 1);
    expect((await once.go()).ok).toBe(true);
    expect(once.revises()).toBe(4);
    const down = rig(() => false);
    expect((await down.go()).ok).toBe(true);
    expect(down.revises()).toBe(2);
  });
});

// Round 14 fix 7 (live run 13): re-plans put "Tomato soup" in place of the family's own "One bowl tomato soup", and a new
// "Mushroom soup" (with cream) beside their "One bowl mushroom soup". Cause: the family's dish names carry an amount, and the
// prompts say a dish name never carries a count or a volume, so the model wrote the bare dish, a new name code could not tie back.
// A planned dish that is a family dish once the amount words are off takes the family's own name, on every plate.
describe("a family dish is never replaced by its own name without the amount", () => {
  it("the bare name the model wrote goes back to the family's dish, its plates, portions and prep too; other dishes are as planned", async () => {
    const ask: Ask = async (purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Tomato soup", "Mushroom soup", "Phulka"],
        plates: [{ who: "household", dishes: ["Tomato soup", "Mushroom soup", "Phulka"] }], prep_ahead: [] })) } as any };
    };
    const pass: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
    const r = await planLoop(ask, pass, { household, today: "2026-12-04", range: [cooked], targets: [{ date: "2026-12-05", meal: "Lunch" }], locked: new Set(),
      history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, familyDishes: ["One bowl tomato soup", "One bowl mushroom soup", "Rajma chawal"] });
    if (!r.ok) throw new Error("loop failed");
    const m = r.plan.find((x) => x.date === "2026-12-05")!;
    expect(m.dishes).toEqual(["One bowl tomato soup", "One bowl mushroom soup", "Phulka"]);
    expect(m.plates[0]!.dishes).toEqual(["One bowl tomato soup", "One bowl mushroom soup", "Phulka"]);
    expect(r.newToFamily).not.toEqual(expect.arrayContaining(["Tomato soup", "Mushroom soup"]));
    // And the prompts say a family dish keeps its name, amount words included.
    expect(PLAN_SYSTEM.replace(/\s+/g, " ")).toContain("A dish of the family's own keeps the name they gave it, word for word, amount words included");
  });
  it("the amount words are a count and a measure (the app's measures), then \"of\": the bare key", () => {
    expect(bareKey("One bowl tomato soup")).toBe(bareKey("Tomato soup"));
    expect(bareKey("2 cups porridge")).toBe(bareKey("Porridge"));
    expect(bareKey("A glass of milk")).toBe(bareKey("Milk"));
    expect(bareKey("1 big bowl khichdi")).toBe(bareKey("Khichdi"));
    expect(bareKey("Egg curry")).not.toBe(bareKey("Egg satti soru"));
    expect(bareKey("Two eggs")).toBe(bareKey("Eggs"));
  });
});

describe("variety fails with no meal named", () => {
  // Planner log, 7-day first plan: two days alternated, the scorer said "variety: 3.9 FAIL" at no meal, and revise only touched
  // the meals a need named. Code now names the meals that bring a dish back; the lunch's usual phulka and the curd never count.
  const h = { ...household, routine: { ...household.routine, meals: [{ name: "Lunch", usual: "phulka with dal and a sabzi" }, { name: "Dinner", usual: "something light" }] } } as unknown as Household;
  const lunchA = ["Chana dal", "Lauki sabzi", "Phulka", "Curd"], lunchB = ["Moong dal", "Turai sabzi", "Phulka", "Curd"];
  const days = ["2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
  const first = (id: string) => {
    const [date, meal] = id.split("|");
    const n = days.indexOf(date) % 2;
    const dishes = meal === "Lunch" ? (n ? lunchB : lunchA) : [n ? "Tomato soup" : "Vegetable khichdi"];
    return { id, status: "cook", dishes, plates: [{ who: "household", dishes }] };
  };
  const fresh = ["Rajma", "Bhindi sabzi", "Palak dal", "Aloo gobhi", "Dalia", "Vegetable pulao", "Kadhi", "Paneer bhurji"];

  it("revise targets the meals holding the repeated dishes", async () => {
    const asked: { purpose: string; ids: string[]; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      asked.push({ purpose, ids, user: prompt.user });
      const meals = purpose === "plan" ? ids.map(first)
        : ids.map((id, n) => ({ id, status: "cook", dishes: [fresh[n], "Phulka"], plates: [{ who: "household", dishes: [fresh[n], "Phulka"] }] }));
      return { ok: true, json: { meals } as any };
    };
    let round = 0;
    const scorer: Scorer = async () => {
      const ok = round++ > 0;
      return { ok: true, json: { meals: [], sessions: [], variety: { score: ok ? 8 : 3.9, ok, why: "variety across the days", meals: [] }, needs: [] } as unknown as Scores };
    };
    const targets = days.flatMap((date) => [{ date, meal: "Lunch" }, { date, meal: "Dinner" }]);
    const r = await planLoop(ask, scorer, { household: h, today: "2026-12-07", range: [], targets, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    const revise = asked.filter((a) => a.purpose === "revise");
    expect(revise.length).toBe(1);
    // The repeated dishes' meals first; a meal bringing back only a main ingredient (Moong dal after the khichdi, tomato) after
    // them; the first day, where everything comes first, never.
    expect(revise[0].ids.slice(0, 4).sort()).toEqual(["2026-12-10|Dinner", "2026-12-10|Lunch", "2026-12-11|Dinner", "2026-12-11|Lunch"]);
    expect(revise[0].ids.some((id) => id.startsWith("2026-12-08"))).toBe(false);
    expect(revise[0].user).toContain("Chana dal comes 2 times");
    const reasons = revise[0].user.split("\n").filter((l) => l.includes("failed because"));
    expect(reasons.join("\n")).not.toMatch(/(Phulka|Curd) comes/);
    expect(r.ok && r.plan.find((m) => m.date === "2026-12-10" && m.meal === "Dinner")?.dishes).not.toContain("Vegetable khichdi");
  });

  it("keeps the best plan when the revise round is no better", async () => {
    const ask: Ask = async (purpose, prompt) => {
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      return { ok: true, json: { meals: purpose === "plan" ? ids.map(first) : ids.map((id) => ({ id, status: "cook", dishes: ["Dalia"], plates: [{ who: "household", dishes: ["Dalia"] }] })) } as any };
    };
    const scorer: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 3.9, ok: false, why: "variety across the days", meals: [] }, needs: [] } as unknown as Scores });
    const targets = days.flatMap((date) => [{ date, meal: "Lunch" }, { date, meal: "Dinner" }]);
    const r = await planLoop(ask, scorer, { household: h, today: "2026-12-07", range: [], targets, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    expect(r.ok && r.plan.find((m) => m.date === "2026-12-10" && m.meal === "Dinner")?.dishes).toEqual(["Vegetable khichdi"]);
  });
});

// Owner 8 Dec: what the family asked for a meal stays on it; a later plan of that meal keeps it.
describe("an ask kept on the meal", () => {
  const thu: PlannedMeal = { date: "2026-12-10", meal: "Dinner", status: "cook", dishes: ["Paneer bhurji", "Phulka"], plates: [{ who: "household", dishes: ["Paneer bhurji", "Phulka"] }] };
  const fri: PlannedMeal = { date: "2026-12-11", meal: "Dinner", status: "cook", dishes: ["Khichdi"], plates: [{ who: "household", dishes: ["Khichdi"] }] };
  const run = async (targets: { date: string; meal: string; want?: string }[], asked: Record<string, string[]>) => {
    const prompts: string[] = [];
    const wants: Record<string, string>[] = [];
    const ask: Ask = async (_p, prompt) => {
      prompts.push(prompt.user);
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Lauki soup"], plates: [{ who: "household", dishes: ["Lauki soup"] }] })) } as any };
    };
    const scorer: Scorer = async (i) => { wants.push({ ...i.wants }); return { ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores }; };
    const r = await planLoop(ask, scorer, { household, today: "2026-12-09", range: [thu, fri], targets, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, asked });
    return { prompts, wants, r };
  };

  it("a later plan of the meal is told it and checked for it", async () => {
    const { prompts, wants } = await run([{ date: "2026-12-10", meal: "Dinner" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).toContain("family wants: something with paneer");
    expect(wants[0]).toEqual({ "2026-12-10 Dinner": "something with paneer" });
  });

  // Live 8 Dec: "Navi doesn't eat spinach" became an ask on Thursday that put the paneer ask aside, and the paneer went.
  it("a new ask for the meal is added to it, the later holding where they clash", async () => {
    const both = '"something with paneer", then "No spinach for Navi" (all of these, in the order asked; where two clash, the later one holds)';
    const { prompts, wants } = await run([{ date: "2026-12-10", meal: "Dinner", want: "No spinach for Navi" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).toContain(`family wants: ${both}`);
    expect(wants[0]).toEqual({ "2026-12-10 Dinner": both });
  });

  it("a meal left as it was is not checked again", async () => {
    const { wants } = await run([{ date: "2026-12-11", meal: "Dinner" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(wants[0]).toEqual({});
  });
});

// Final review I1: a hard "no X" break was saved and sent when the revise rounds ran out or a revise or score call failed, and a
// break on a meal not asked was only logged, even for a hard need saved in that very message ("No eggs or mushrooms for him").
describe("a hard \"no X\" is never saved on that person's plate", () => {
  const family = (oneMeal = false) => ({
    tree: [
      { id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } },
      { id: "father", kind: "person", name: "Dad", parent: "household", about: [], said: [], presence: { usuallyHome: true },
        needs: [{ id: "no-eggs", text: "No eggs or mushrooms for him", meals: [], hard: true, said: { quote: "No eggs or mushrooms for him" } }] },
      { id: "self", kind: "person", name: "Meera", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true } },
    ],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [], ...(oneMeal ? { oneMeal: { on: true, said: { quote: "one meal for all" } } } : {}) },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household);
  const eggy = (id: string) => ({ id, status: "cook", dishes: ["Egg curry", "Roti"], plates: [{ who: "father", dishes: ["Egg curry", "Roti"] }, { who: "self", dishes: ["Egg curry", "Roti"] }] });
  const pass: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const sat = { date: "2026-12-12", meal: "Lunch" };
  const plate = (m: PlannedMeal | undefined, who: string) => m?.plates.find((p) => p.who === who)?.dishes ?? [];

  it("revise rounds run out with egg curry still on Dad's plate: it stays (the best round ships), and an unfixed log line names it", async () => {
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map(eggy) } as any });
    const logs: string[] = [];
    const r = await planLoop(ask, pass, { household: family(), today: "2026-12-10", range: [], targets: [{ ...sat, want: "egg curry" }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    const m = r.plan.find((x) => x.date === sat.date);
    expect(plate(m, "father")).toEqual(["Egg curry", "Roti"]);
    expect(plate(m, "self")).toEqual(["Egg curry", "Roti"]);
    expect(m!.dishes).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual([`Saturday lunch has Egg curry for Dad: "No eggs or mushrooms for him".`]);
    expect(logs.filter((l) => l.startsWith("loop: still not as the rule says after the last round:") && l.includes("Egg curry") && l.includes("Dad"))).toHaveLength(1);
  });

  it("the revise call fails: the egg curry stays on Dad's plate (the plan is the model's), and unfixed names it", async () => {
    const ask: Ask = async (purpose, prompt) => purpose === "revise" ? { ok: false, code: "unavailable", message: "down" } : { ok: true, json: { meals: ids(prompt.user).map(eggy) } as any };
    const r = await planLoop(ask, pass, { household: family(), today: "2026-12-10", range: [], targets: [{ ...sat }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    if (!r.ok) throw new Error("loop failed");
    expect(plate(r.plan.find((x) => x.date === sat.date), "father")).toEqual(["Egg curry", "Roti"]);
    expect(r.changed.some((x) => x.date === sat.date)).toBe(true);
    expect(r.unfixed).toEqual([`Saturday lunch has Egg curry for Dad: "No eggs or mushrooms for him".`]);
  });

  it("one meal for everyone: the dish stays on every plate of that meal; unfixed names it", async () => {
    const ask: Ask = async (purpose, prompt) => purpose === "revise" ? { ok: false, code: "unavailable", message: "down" } : { ok: true, json: { meals: ids(prompt.user).map(eggy) } as any };
    const r = await planLoop(ask, pass, { household: family(true), today: "2026-12-10", range: [], targets: [{ ...sat }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    if (!r.ok) throw new Error("loop failed");
    const m = r.plan.find((x) => x.date === sat.date);
    expect(plate(m, "father")).toEqual(["Egg curry", "Roti"]);
    expect(plate(m, "self")).toEqual(["Egg curry", "Roti"]);
    expect(m!.dishes).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual([`Saturday lunch has Egg curry for Dad: "No eggs or mushrooms for him".`]);
  });

  const planned = { date: "2026-12-11", meal: "Lunch", status: "cook" as const, dishes: ["Egg curry", "Roti"], plates: [{ who: "father", dishes: ["Egg curry", "Roti"] }, { who: "self", dishes: ["Egg curry", "Roti"] }] };
  it("\"No eggs or mushrooms for him\" saved now: tomorrow's egg curry on Dad's plate, a meal not asked, is planned again", async () => {
    const asked: string[][] = [];
    const ask: Ask = async (_p, prompt) => { const x = ids(prompt.user); asked.push(x); return { ok: true, json: { meals: x.map((id) => ({ id, status: "cook", dishes: ["Egg curry", "Dal", "Roti"],
      plates: [{ who: "father", dishes: ["Dal", "Roti"] }, { who: "self", dishes: ["Egg curry", "Roti"] }] })) } as any }; };
    const r = await planLoop(ask, pass, { household: family(), today: "2026-12-10", range: [planned], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set(["no-eggs"]) });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual([["2026-12-11|Lunch"]]);
    expect(plate(r.plan[0], "father")).toEqual(["Dal", "Roti"]);
    expect(r.unfixed).toEqual([]);
  });

  it("an old hard need broken on a meal not asked is no revise: the dish stays on his plate, and unfixed names it", async () => {
    const asked: string[][] = [];
    const ask: Ask = async (_p, prompt) => { asked.push(ids(prompt.user)); return { ok: false, code: "unavailable", message: "not called" }; };
    const r = await planLoop(ask, pass, { household: family(), today: "2026-12-10", range: [planned], targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set() });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual([]);
    expect(plate(r.plan[0], "father")).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual([`Friday lunch has Egg curry for Dad: "No eggs or mushrooms for him".`]);
  });

  it("a locked meal (being cooked) is left as it is", async () => {
    const r = await planLoop(async () => ({ ok: false, code: "x", message: "x" }), pass, { household: family(), today: "2026-12-11", range: [planned], targets: [], locked: new Set(["2026-12-11 Lunch"]), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set(["no-eggs"]) });
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan[0]).toEqual(planned);
  });
});

// Spec 5.3: code checks a rule's shape and a slot's list in the plan that makes a meal; the model fixes what code names. A change to
// one lunch never re-plans other lunches; a shape saved in this message still reaches the meals already planned that break it.
describe("shapes checked in the plan loop", () => {
  const person = (id: string, name: string, needs: object[] = []) => ({ id, kind: "person", name, parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs });
  const house = (people: object[]) => ({
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }, ...people],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household);
  const PARATHAS = house([
    person("child", "the child", [{ id: "two-parathas", text: "Two plain parathas at lunch", meals: ["Lunch"], hard: true, scope: "plate", said: { quote: "two parathas" }, shape: { include: [{ dish: "plain paratha" }], count: 2 } }]),
    person("parent", "Parent A"),
  ]);
  const lunch = (date: string, child: string[]): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [...new Set([...child, "Rice", "Dal"])],
    plates: [{ who: "child", dishes: child }, { who: "parent", dishes: ["Rice", "Dal"] }] });
  const MON = "2026-12-14", TUE = "2026-12-15";
  const pass: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const asJson = (m: PlannedMeal) => ({ id: `${m.date}|${m.meal}`, status: m.status, dishes: m.dishes, plates: m.plates });
  const record = (answer: (id: string, purpose: string) => PlannedMeal) => {
    const calls: { purpose: string; ids: string[]; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => {
      const x = ids(prompt.user);
      calls.push({ purpose, ids: x, user: prompt.user });
      return { ok: true, json: { meals: x.map((id) => asJson(answer(id, purpose))) } as any };
    };
    return { calls, ask };
  };

  it("a change to one lunch never revises other lunches", async () => {
    // Monday's lunch is planned again in this message; Tuesday's, planned before, breaks the parathas rule, which did not change now.
    const { calls, ask } = record((id) => lunch(id.split("|")[0], ["Plain paratha", "Dal"]));
    const r = await planLoop(ask, pass, { household: PARATHAS, today: "2026-12-13", range: [lunch(MON, ["Rice", "Dal"]), lunch(TUE, ["Plain paratha", "Dal"])],
      targets: [{ date: MON, meal: "Lunch" }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set() });
    if (!r.ok) throw new Error("loop failed");
    const revise = calls.filter((c) => c.purpose === "revise");
    expect(revise.length).toBeGreaterThan(0);
    for (const c of revise) expect(c.ids).toEqual([`${MON}|Lunch`]);
    expect(revise[0].user).toContain("failed because: Mon 14 Dec Lunch, the child: the rule says 2 plain parathas; the plate has 1 plain paratha.");
    expect(revise[0].user).not.toContain("Tue 15 Dec Lunch, the child");
    // Tuesday is left as it was, and it is no line for the family: it was not this message's.
    expect(r.plan.find((m) => m.date === TUE)).toEqual(lunch(TUE, ["Plain paratha", "Dal"]));
    expect(r.unfixed).toEqual(["Monday lunch has one plain paratha for the child, not two."]);
  });

  it("a new standing shape reaches planned meals that break it", async () => {
    const { calls, ask } = record((id) => lunch(id.split("|")[0], ["2 plain parathas", "Dal"]));
    const r = await planLoop(ask, pass, { household: PARATHAS, today: "2026-12-13", range: [lunch(TUE, ["Plain paratha", "Dal"])],
      targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set(["two-parathas"]) });
    if (!r.ok) throw new Error("loop failed");
    expect(calls.map((c) => [c.purpose, c.ids])).toEqual([["revise", [`${TUE}|Lunch`]]]);
    expect(calls[0].user).toContain("the rule says 2 plain parathas; the plate has 1 plain paratha.");
    expect(r.plan[0].plates.find((p) => p.who === "child")?.dishes).toEqual(["2 plain parathas", "Dal"]);
    expect(r.unfixed).toEqual([]);
    // The same plate with no need changed now: not planned again.
    const quiet = record((id) => lunch(id.split("|")[0], ["2 plain parathas", "Dal"]));
    await planLoop(quiet.ask, pass, { household: PARATHAS, today: "2026-12-13", range: [lunch(TUE, ["Plain paratha", "Dal"])],
      targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set() });
    expect(quiet.calls).toEqual([]);
  });

  it("an exclude break left at the end stays on the plate (the best round ships), and unfixed names it", async () => {
    // The words are no plain "no X": only the shape says what is kept off.
    const h = house([
      person("grandpa", "Grandpa", [{ id: "egg-off", text: "Keeps away from egg for his health", meals: [], hard: true, scope: "plate", said: { quote: "keeps away from egg" }, shape: { exclude: [{ group: "egg" }] } }]),
      person("parent", "Parent A"),
    ]);
    const eggy = (date: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: ["Egg curry", "Roti"], plates: [{ who: "grandpa", dishes: ["Egg curry", "Roti"] }, { who: "parent", dishes: ["Egg curry", "Roti"] }] });
    const { calls, ask } = record((id) => eggy(id.split("|")[0]));
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-13", range: [], targets: [{ date: TUE, meal: "Lunch" }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    if (!r.ok) throw new Error("loop failed");
    expect(calls.find((c) => c.purpose === "revise")?.user).toContain("Tue 15 Dec Lunch, Grandpa: the rule says never egg; the plate has Egg curry.");
    const m = r.plan.find((x) => x.date === TUE)!;
    expect(m.plates.find((p) => p.who === "grandpa")?.dishes).toEqual(["Egg curry", "Roti"]);
    expect(m.plates.find((p) => p.who === "parent")?.dishes).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual(["Tuesday lunch has Egg curry for Grandpa."]);
  });

  it("a plate the family's ask names keeps its shaped-excluded dish; the same dish on a meal not asked stays, and unfixed names it", async () => {
    const h = house([
      person("child", "the child", [{ id: "egg-off", text: "Keeps away from egg for now", meals: [], hard: true, scope: "plate", said: { quote: "keeps away from egg" }, shape: { exclude: [{ group: "egg" }] } }]),
      person("parent", "Parent A"),
    ]);
    const eggy = (date: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: ["Egg curry", "Roti"], plates: [{ who: "child", dishes: ["Egg curry", "Roti"] }, { who: "parent", dishes: ["Egg curry", "Roti"] }] });
    const ask: Ask = async (purpose, prompt) => purpose === "revise" ? { ok: false, code: "unavailable", message: "down" } : { ok: true, json: { meals: ids(prompt.user).map((id) => asJson(eggy(id.split("|")[0]))) } as any };
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-13", range: [eggy(TUE)], targets: [{ date: MON, meal: "Lunch", want: "egg curry for the child" }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set() });
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan.find((m) => m.date === MON)!.plates.find((p) => p.who === "child")?.dishes).toEqual(["Egg curry", "Roti"]);
    expect(r.plan.find((m) => m.date === TUE)!.plates.find((p) => p.who === "child")?.dishes).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual(["Tuesday lunch has Egg curry for the child."]);
  });

  it("a shaped \"No eggs\" is judged once: kept on the asked plate naming the child, logged elsewhere, one reason in the revise", async () => {
    const h = house([
      person("child", "the child", [{ id: "no-eggs", text: "No eggs", meals: [], hard: true, scope: "plate", said: { quote: "no eggs" }, shape: { exclude: [{ group: "egg" }] } }]),
      person("parent", "Parent A"),
    ]);
    const WED = "2026-12-16";
    const eggy = (date: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: ["Egg curry", "Roti"], plates: [{ who: "child", dishes: ["Egg curry", "Roti"] }, { who: "parent", dishes: ["Egg curry", "Roti"] }] });
    const prompts: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "revise") { prompts.push(prompt.user); return { ok: false, code: "unavailable", message: "down" }; }
      return { ok: true, json: { meals: ids(prompt.user).map((id) => asJson(eggy(id.split("|")[0]))) } as any };
    };
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-13", range: [eggy(TUE)],
      targets: [{ date: MON, meal: "Lunch", want: "egg curry for the child" }, { date: WED, meal: "Lunch" }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set() });
    if (!r.ok) throw new Error("loop failed");
    const child = (date: string) => r.plan.find((m) => m.date === date)!.plates.find((p) => p.who === "child")?.dishes;
    expect(child(MON)).toEqual(["Egg curry", "Roti"]);
    expect(child(TUE)).toEqual(["Egg curry", "Roti"]);
    expect(child(WED)).toEqual(["Egg curry", "Roti"]);
    expect(r.unfixed).toEqual(["Tuesday lunch has Egg curry for the child.", "Wednesday lunch has Egg curry for the child."]);
    // The revise is asked for Wednesday only, with the problem once and no second "hard need" line for the same dish; the failed
    // call is asked once more (round 14 fix 4), then the loop stops.
    expect(prompts.length).toBe(2);
    for (const p of prompts) {
      expect(ids(p)).toEqual([`${WED}|Lunch`]);
      expect(p.split("the rule says never egg; the plate has Egg curry.").length).toBe(2);
      expect(p).not.toContain("has a hard need");
    }
  });

  it("a shaped hard need whose days code cannot read stays the scorer's", () => {
    const h = house([person("child", "the child", [
      { id: "box-except-sun", text: "Two plain parathas except Sunday", meals: ["Lunch"], days: "except Sunday", hard: true, scope: "plate", said: { quote: "x" }, shape: { include: [{ dish: "plain paratha" }], count: 2 } },
      { id: "box-weekdays", text: "Two plain parathas on weekdays", meals: ["Lunch"], days: "weekdays", hard: true, scope: "plate", said: { quote: "x" }, shape: { include: [{ dish: "plain paratha" }], count: 2 } },
    ])]);
    const rows = ["box-except-sun", "box-weekdays"].map((id) => ({ id, met: false, why: "not two", meals: [`${TUE} Lunch`] }));
    expect(withoutCodeChecked(rows, h).map((r) => r.id)).toEqual(["box-except-sun"]);
  });

  it("the scorer's FAIL on a shaped hard need neither revises its meal nor counts in the ranking", async () => {
    const failsShape: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] },
      needs: [{ id: "two-parathas", met: false, why: "not two", meals: [`${TUE} Lunch`] }] } as unknown as Scores });
    // The plate keeps the rule and the rule changed now: only the scorer says it fails, and that is ignored.
    const quiet = record((id) => lunch(id.split("|")[0], ["2 plain parathas", "Dal"]));
    const q = await planLoop(quiet.ask, failsShape, { household: PARATHAS, today: "2026-12-13", range: [lunch(TUE, ["2 plain parathas", "Dal"])],
      targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: new Set(["two-parathas"]) });
    expect(quiet.calls).toEqual([]);
    expect(q.ok && q.scores.needs).toEqual([]);
    // Ranking: the revise fixes code's problem while the scorer now says the rule fails; the round is still kept.
    let n = 0;
    const later: Scorer = async (x) => (n++ ? failsShape(x) : pass(x));
    const { ask } = record((id, purpose) => lunch(id.split("|")[0], purpose === "plan" ? ["Plain paratha", "Dal"] : ["2 plain parathas", "Dal"]));
    const r = await planLoop(ask, later, { household: PARATHAS, today: "2026-12-13", range: [], targets: [{ date: TUE, meal: "Lunch" }],
      locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null });
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan[0].plates.find((p) => p.who === "child")?.dishes).toEqual(["2 plain parathas", "Dal"]);
  });
});

describe("what a household change is about (the generic re-check)", () => {
  const plan = ["2026-12-10", "2026-12-11", "2026-12-12"].flatMap((date) => ["Lunch", "Dinner"].map((meal) => ({ date, meal, status: "cook", dishes: [], plates: [] }) as unknown as PlannedMeal));
  const base = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "son", name: "Yash", relation: "son" }, { id: "father", name: "Dad", relation: "father" }] },
    routine: { slots: { upsert: [{ name: "Lunch" }, { name: "Dinner" }] } } } as any, "2026-12-10");
  it("tracking turned on, even the first time ever (no switch saved), with a target saved earlier: no meal (owner, 16 Dec; live run 5)", async () => {
    const { withTracking } = await import("./nutrition");
    const target = { id: "father:protein_g", nutrient: "protein_g", min: 80, said: { quote: "80 g protein for Dad" } };
    const before = { ...base, tree: base.tree.filter((n) => n.kind !== "household" || !n.nutrition).map((n) => (n.id === "father" ? { ...n, targets: [target] } : n)) } as Household;
    const s = changeScope(before, withTracking(before, true), plan);
    expect([...s.meals]).toEqual([]);
  });
  it("a need on dinners is about the dinners only, and its person's plates", () => {
    const after = applyChanges(base, { needs: { upsert: [{ node: "household", text: "fancy dinners now and then", meals: ["Dinner"] }] } } as any, "2026-12-10");
    const s = changeScope(base, after, plan);
    expect([...s.meals].sort()).toEqual(["2026-12-10 Dinner", "2026-12-11 Dinner", "2026-12-12 Dinner"]);
  });
  it("a change on a group is about everyone in it: plates are a person's", () => {
    const kids = applyChanges(base, { tree: { upsert: [{ id: "kids", kind: "group", name: "Kids" }, { id: "son", parent: "kids" }] } } as any, "2026-12-10");
    const w = applyChanges(kids, { routine: { where: { upsert: [{ who: "kids", meal: "Lunch", weekdays: ["Fri"], where: "packed" }] } } } as any, "2026-12-10");
    expect([...changeScope(kids, w, plan).who].sort()).toEqual(["kids", "son"]);
  });
  it("a where item on Fridays is about Friday's meal; time away is about its dates; about lines touch nothing", () => {
    const w = applyChanges(base, { routine: { where: { upsert: [{ who: "son", meal: "Lunch", weekdays: ["Fri"], where: "packed" }] } } } as any, "2026-12-10");
    expect([...changeScope(base, w, plan).meals]).toEqual(["2026-12-11 Lunch"]);
    expect([...changeScope(base, w, plan).who]).toEqual(["son"]);
    const away = applyChanges(base, { tree: { upsert: [{ id: "father", presence: { away: [{ from: "2026-12-12", to: "2026-12-14", meals: ["Lunch", "Dinner"], words: "travelling" }] } }] } } as any, "2026-12-10");
    expect([...changeScope(base, away, plan).meals].sort()).toEqual(["2026-12-12 Dinner", "2026-12-12 Lunch"]);
    const about = applyChanges(base, { tree: { upsert: [{ id: "son", about: ["in class 2"] }] } } as any, "2026-12-10");
    expect(changeScope(base, about, plan).meals.size).toBe(0);
  });
});

describe("nutrition targets in the plan loop", () => {
  /** `level`: a row stored before 5.7.0-beta.1 round 2 may carry one; it is no longer read (owner, 15 Dec: any number is firm). */
  const fam = (on: boolean, level?: "guidance" | "firm") => ({
    tree: [
      { id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true }, nutrition: { on } },
      { id: "dad", kind: "person", name: "Dad", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true },
        targets: [{ id: "protein", nutrient: "protein_g", min: 60, ...(level ? { level } : {}), said: { quote: "Dad needs 60 g protein" } }] },
    ],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household);
  const PROTEIN: Record<string, number> = { "plain rice": 5, "paneer curry": 70, "soya chunks curry": 70, "dal rice": 30 };
  const per = (p: number) => ({ kcal: 300, protein_g: p, carbs_g: 40, fat_g: 5, fibre_g: 3 });
  const bookOf = (known: string[]) => {
    const kept = new Map<string, NumbersRead>();
    const of = (d: string): DishNumbers | null => {
      const k = d.toLowerCase();
      const r = kept.get(k);
      if (r) return { unit: r.unit, per: r.per, from: "model", ingredients: r.ingredients ?? [] };
      return known.includes(k) ? { unit: "katori", per: per(PROTEIN[k]), from: "model", ingredients: [] } : null;
    };
    return { of, keep: (rows: NumbersRead[]) => rows.forEach((r) => kept.set(r.dish.toLowerCase(), r)) } satisfies NumbersBook;
  };
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const lunch = (id: string, dish: string) => ({ id, status: "cook", dishes: [dish], plates: [{ who: "dad", dishes: [dish] }] });
  const days = [{ date: "2026-12-15", meal: "Lunch" }, { date: "2026-12-16", meal: "Lunch" }];
  /** Plan: day one plain rice, day two paneer; revise: `revised`. Every call and every scoring in order in `events`. `variety`:
   *  the variety score a scoring of a plan gets (8 by default), to move the score total. */
  const rig = (revised = "Plain rice", variety: (plan: PlannedMeal[]) => number = () => 8) => {
    const events: string[] = [], revisedIds: string[][] = [], seen: string[][] = [], returned = new Set<string>(), reviseUser: string[] = [], planUser: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      // An ingredient's values (ingredients.ts): from the fixture food's name, not an event of the loop's.
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      events.push(purpose);
      if (purpose === "numbers") {
        // The numbers and, with them, one portion of each dish for each person asked (round 6 fix I1).
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.filter((d) => d.toLowerCase() !== "mystery stew").map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") { revisedIds.push(want); reviseUser.push(prompt.user); }
      if (purpose === "plan") planUser.push(prompt.user);
      const meals = want.map((id) => lunch(id, purpose === "revise" ? revised : id.startsWith("2026-12-15") ? "Plain rice" : "Paneer curry"));
      meals.forEach((m) => m.dishes.forEach((d) => returned.add(d)));
      return { ok: true, json: { meals } as any };
    };
    const scorer: Scorer = async (input) => {
      events.push("score");
      seen.push([...input.findings]);
      return { ok: true, json: { meals: [], sessions: [], variety: { score: variety(input.plan), ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores };
    };
    return { ask, scorer, events, revisedIds, seen, returned, reviseUser, planUser };
  };
  const run = (r: ReturnType<typeof rig>, h: Household, numbers?: NumbersBook, log?: (l: string) => void) =>
    planLoop(r.ask, r.scorer, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, ...(numbers ? { numbers } : {}) }, log);
  const has = (plan: PlannedMeal[], dish: string) => plan.some((m) => m.dishes.includes(dish));

  it("the default portions come with each round's one numbers call: no call of their own, none added per round (round 6 fix I1)", async () => {
    const r = rig("Dal rice");
    const out = await run(r, fam(true), bookOf([]));
    if (!out.ok) throw new Error("loop failed");
    // A dropped round's meals are asked again up to the last round (round 14 fix 4).
    expect(r.events).toEqual(["plan", "numbers", "score", "revise", "numbers", "score", "revise", "score", "revise", "score", "revise", "score"]);
    expect(r.events).not.toContain("portions");
    // A numbers call only right after a plan or revise answer, so never more than one a round.
    r.events.forEach((e, k) => { if (e === "numbers") expect(["plan", "revise"]).toContain(r.events[k - 1]); });
    // Dad's portions arrived with them, for the kept plan's dishes only.
    expect(out.portions?.get("dad")?.map((x) => [x.dish, x.count, x.unit]).sort()).toEqual(out.plan.flatMap((m) => m.dishes).map((d) => [d, 1, "katori"]).sort());
  });

  it("untracked household: no numbers call, same calls as before", async () => {
    const a = rig(), b = rig();
    await run(a, fam(false), bookOf([]));
    await run(b, fam(false));
    expect(a.events).not.toContain("numbers");
    expect(a.events).toEqual(b.events);
    expect(a.seen).toEqual(b.seen);
  });

  it("a gap sends that person's meals on its day to revise, as a target the family set (owner, 15 Dec: any number is firm)", async () => {
    const r = rig(), logs: string[] = [];
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]), (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    expect(out.trace).toContain("revise");
    expect(r.revisedIds[0]).toEqual(["2026-12-15|Lunch"]);
    expect(r.seen[0].some((f) => f.startsWith("2026-12-15 Lunch: Dad, Tue 15 Dec: 5 g protein of their 60 g a day"))).toBe(true);
    const why = r.reviseUser[0].split("\n").find((l) => l.includes("failed because: 2026-12-15 Lunch: Dad"))!;
    // Protein tune: small steps over the day's meals, not a portion at one meal.
    expect(why).toContain("A target the family set: move this day toward it in small steps over its meals (a denser dish, a small side or drink; never a bigger portion).");
    expect(why).not.toContain("preference");
    // The gap left (the revise changed nothing) is logged; the plan ships, nothing is marked.
    expect(logs).toContain("loop: firm target still not met after the last round: Dad, Tue 15 Dec: 5 g protein of their 60 g a day (Lunch 5)");
    expect(logs.some((l) => l.includes("guidance"))).toBe(false);
    expect(out.unfixed).toEqual([]);
  });

  // Owner, 19 Dec (round 14 fix 3): a target never raises a portion. The revise still sees the portions now; a raise it returns for
  // someone with only a target is dropped by code (logged), so the round is judged without it.
  it("a revise's portion raise for a target is never kept: it sees the portions now, the raise is dropped and logged", async () => {
    const r = rig("Dal rice");
    const ask: Ask = async (purpose, prompt) => {
      const res = await r.ask(purpose, prompt);
      if (purpose === "revise" && res.ok) for (const m of (res.json as any).meals) m.portions = [{ who: "dad", dish: "Dal rice", count: 2 }, { who: "dad", dish: "Rice", count: 0 }];
      return res;
    };
    const inputs: Parameters<Scorer>[0][] = [];
    const scorer: Scorer = async (input) => { inputs.push(input); return r.scorer(input); };
    const logs: string[] = [];
    const out = await planLoop(ask, scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, numbers: bookOf(["plain rice", "paneer curry"]) }, (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    expect(r.reviseUser[0]).toContain("  portions now (each in its dish's unit):\n    - dad (Dad): Plain rice 1 katori");
    const day = out.plan.find((m) => m.date === "2026-12-15")!;
    expect(day.dishes).toEqual(["Dal rice"]);
    expect(day.portions).toBeUndefined();
    expect(logs.some((l) => l.includes("Dad's Dal rice set to 2 for a target, not kept: a target never raises a portion"))).toBe(true);
    expect(inputs.every((x) => !x.household.tree.find((n) => n.id === "dad")!.portions!.some((p) => p.date))).toBe(true);
  });

  it("a revise round that closes part of a gap with an equal score is kept", async () => {
    const r = rig("Dal rice");
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Dal rice"]);
  });

  it("a stored target with the old guidance level is read as firm: a round that shrinks it is kept though the total is lower", async () => {
    const r = rig("Dal rice", (plan) => (has(plan, "Dal rice") ? 6 : 8));
    const out = await run(r, fam(true, "guidance"), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Dal rice"]);
  });

  it("a gap that shrinks is kept even when the score total is lower", async () => {
    const r = rig("Dal rice", (plan) => (has(plan, "Dal rice") ? 6 : 8));
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Dal rice"]);
  });

  // Owner, round 7 (audit S10): a hard rule always ranks first; a round that closes a firm gap by breaking one is dropped.
  it("a round that fixes a firm gap but breaks a hard rule never beats the plan that keeps it", async () => {
    const h = fam(true);
    const dad = h.tree.find((n) => n.id === "dad")!;
    dad.needs = [{ id: "no-paneer", text: "No paneer", meals: [], hard: true, scope: "plate", shape: { exclude: [{ dish: "paneer" }] }, said: { quote: "no paneer for Dad" } } as never];
    const r = rig("Paneer curry");
    const out = await run(r, h, bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(r.events).toContain("revise");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Plain rice"]);
  });

  it("firm gap sends its day's meals to revise", async () => {
    const r = rig();
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.trace).toContain("revise");
    expect(r.revisedIds[0]).toEqual(["2026-12-15|Lunch"]);
  });

  it("revise-round dishes get numbers before scoring", async () => {
    const r = rig("Soya chunks curry");
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    const at = r.events.indexOf("revise");
    expect(r.events.slice(at, at + 3)).toEqual(["revise", "numbers", "score"]);
    // The gap is computed from the read numbers: the round fixed it, so it is kept.
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Soya chunks curry"]);
    expect(r.seen.at(-1)!.some((f) => f.includes("protein"))).toBe(false);
  });

  it("a round that shrinks a firm gap without closing it is kept", async () => {
    const r = rig("Dal rice");
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Dal rice"]);
  });

  // Live run 8 bug 4: the 80 g re-plan (a target change: the re-check path) dropped a round that cut the shortfall on a ranking key
  // ahead of it. A round that shrinks the firm gap with no new hard break is kept, whatever else the re-check counts.
  it("a re-check round that shrinks a firm gap is kept though the scorer now fails another of the person's meals", async () => {
    const r = rig("Dal rice");
    const failing: Scorer = async (input) => {
      r.events.push("score");
      const dal = has(input.plan, "Dal rice");
      return { ok: true, json: { meals: [{ date: "2026-12-16", meal: "Lunch", plates: [{ who: "dad", score: dal ? 3 : 9, ok: !dal, why: dal ? "too much the same" : "fine" }] }],
        sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores };
    };
    const range = [{ date: "2026-12-15", meal: "Lunch", ...lunch("x", "Plain rice") }, { date: "2026-12-16", meal: "Lunch", ...lunch("y", "Paneer curry") }]
      .map(({ id: _id, ...m }) => m) as unknown as PlannedMeal[];
    const logs: string[] = [];
    const out = await planLoop(r.ask, failing, { household: fam(true), today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: null, numbers: bookOf(["plain rice", "paneer curry"]), recheck: { meals: new Set(["2026-12-15 Lunch", "2026-12-16 Lunch"]), who: new Set(["dad"]) } }, (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    expect(r.events).toContain("revise");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Dal rice"]);
  });

  it("a round that makes a gap day partial is not counted as a fix", async () => {
    const r = rig("Mystery stew");
    const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
    if (!out.ok) throw new Error("loop failed");
    expect(out.trace).toContain("revise");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Plain rice"]);
  });

  // Round 4 E (live: the dishes of dropped revise rounds were written to the dish book): reads are held until the run ends; only
  // the kept plan's dishes reach the book.
  it("a dropped round's dishes never reach the dish book", async () => {
    PROTEIN["thin soup"] = 2;
    const r = rig("Thin soup"), logs: string[] = [];
    const inner = bookOf([]), kept: string[] = [];
    const book: NumbersBook = { of: inner.of, keep: (rows) => { kept.push(...rows.map((x) => x.dish)); inner.keep(rows); } };
    const out = await planLoop(r.ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [],
      dishNotes: ["Paneer curry: last time \"lovely\""], newDishesPerWeek: 1, changedNeeds: null, numbers: book }, (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    // The round with thin soup made the gap worse: dropped, and its numbers read was never kept.
    expect(r.events).toContain("revise");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Plain rice"]);
    expect(kept.sort()).toEqual(["Paneer curry", "Plain rice"]);
    expect(logs).toContain("loop: numbers of dropped rounds not kept: Thin soup");
    // Meanwhile the held read answered the scorer: the round was judged on its numbers.
    expect(r.events.slice(r.events.indexOf("revise"), r.events.indexOf("revise") + 3)).toEqual(["revise", "numbers", "score"]);
  });

  it("someone short of a target: the revise sees up to 8 catalog dishes rich in that nutrient, none a hard need keeps off (owner, 16 Dec)", async () => {
    const r = rig(), logs: string[] = [];
    const h = fam(true);
    const veg = { ...h, tree: h.tree.map((n) => (n.id === "dad" ? { ...n, needs: [{ id: "veg", text: "No meat, fish, seafood or eggs", meals: [], hard: true, scope: "plate", said: { quote: "no meat, fish, seafood or eggs" } }] } : n)) } as Household;
    const out = await run(r, veg, bookOf(["plain rice", "paneer curry"]), (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    const user = r.reviseUser[0];
    expect(user).toContain("Dishes rich in protein, densest first (protein per 100 kcal), from the catalog (ideas you may use where one fits this family's food and the meal, never must;");
    const lines = user.split("Dishes rich in protein, densest first")[1].split("\n\n")[0].split("\n").filter((l) => l.startsWith("- "));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines.join("\n")).not.toMatch(/chicken|mutton|keema|fish|prawn|egg|pork/i);
    expect(logs).toContain(`loop: ${lines.length} catalog dishes rich in protein shown to the revise`);
    // The plan step sees the list too, for the person holding the minimum target (owner, 17 Dec: swap before adding).
    expect(r.planUser[0]).toContain("Dishes rich in protein, densest first");
    expect(logs.some((l) => /^loop: \d+ catalog dishes dense in protein shown to the plan$/.test(l))).toBe(true);
    // No gap left to fill (no target): no list.
    const r2 = rig();
    await run(r2, { ...fam(true), tree: fam(true).tree.map((n) => ({ ...n, targets: [] })) } as Household, bookOf(["plain rice", "paneer curry"]));
    expect(r2.reviseUser.some((u) => u.includes("Dishes rich in"))).toBe(false);
    expect(r2.planUser.some((u) => u.includes("Dishes rich in"))).toBe(false);
  });

  describe("dishes found for a gap the family's dishes cannot meet (owner, 15 Dec)", () => {
    const chilla = { dish: "Moong chilla", meal: "Lunch", unit: "piece" as const, per: per(70), contains: ["moong"] };
    /** Revise answers plain rice until the found dishes reach its prompt, then the first of them. */
    const suggestRig = () => {
      const r = rig();
      const inner = r.ask;
      const ask: Ask = async (purpose, prompt) => {
        if (purpose === "revise" && prompt.user.includes("Dishes found for this gap")) {
          r.events.push(purpose); r.reviseUser.push(prompt.user);
          return { ok: true, json: { meals: ids(prompt.user).map((id) => lunch(id, "Moong chilla")) } as any };
        }
        return inner(purpose, prompt);
      };
      return { ...r, ask };
    };
    const runWith = (r: ReturnType<typeof rig>, book: NumbersBook, suggest: (gaps: any[], plan: PlannedMeal[]) => Promise<any[]>) =>
      planLoop(r.ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, numbers: book, suggest });

    it("a gap left after a round: one search, its dishes reach the next revise up to the allowance, and the plan may use them", async () => {
      const r = suggestRig(), book = bookOf(["plain rice", "paneer curry"]), calls: string[][] = [], logs: string[] = [];
      const out = await runWith(r, book, async (gaps) => {
        calls.push(gaps.map((g) => `${g.who}|${g.date}|${g.target.nutrient}`));
        book.keep([{ dish: chilla.dish, meal: chilla.meal, unit: chilla.unit, per: chilla.per }]);
        return [chilla];
      });
      if (!out.ok) throw new Error("loop failed");
      expect(calls).toEqual([["dad|2026-12-15|protein_g"]]);
      const user = r.reviseUser.at(-1)!;
      expect(user).toContain("Dishes found for this gap (new to this family: use at most 1 of them in all");
      expect(user).toContain("- Moong chilla (Lunch; per piece: 300 kcal, 70 g protein");
      expect(out.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Moong chilla"]);
      expect(out.found.map((f) => f.dish)).toEqual(["Moong chilla"]);
    });

    it("the week's new dishes already planned count first: none left, the found dishes never reach the revise", async () => {
      const r = suggestRig(), book = bookOf(["plain rice", "paneer curry"]), logs: string[] = [];
      // The first plan names Paneer curry new to the family: with an allowance of 1, nothing is left for found dishes.
      const inner = r.ask;
      const ask: Ask = async (purpose, prompt) => {
        const a = await inner(purpose, prompt);
        return purpose === "plan" && a.ok ? { ok: true, json: { ...(a.json as object), new_to_family: ["Paneer curry"] } as any } : a;
      };
      const out = await planLoop(ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, numbers: book,
        suggest: async () => { book.keep([{ dish: chilla.dish, meal: chilla.meal, unit: chilla.unit, per: chilla.per }]); return [chilla]; } }, (l) => logs.push(l));
      if (!out.ok) throw new Error("loop failed");
      expect(r.reviseUser.some((u) => u.includes("Dishes found for this gap"))).toBe(false);
      expect(logs).toContain("suggest: the week's 1 new dishes are planned already, found dishes kept for the offer only");
      expect(out.found.map((f) => f.dish)).toEqual(["Moong chilla"]);
    });

    it("the week's new dishes saved by earlier messages count too: none left, the found dishes never reach the revise", async () => {
      const r = suggestRig(), book = bookOf(["plain rice", "paneer curry"]);
      const out = await planLoop(r.ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, numbers: book,
        weekNew: { "2026-12-14": { outside: ["Thursday's new pasta"], inRange: [] } },
        suggest: async () => { book.keep([{ dish: chilla.dish, meal: chilla.meal, unit: chilla.unit, per: chilla.per }]); return [chilla]; } });
      if (!out.ok) throw new Error("loop failed");
      expect(r.reviseUser.some((u) => u.includes("Dishes found for this gap"))).toBe(false);
    });

    it("each calendar week counts against its own allowance: new dishes saved in another week leave this week's untouched", async () => {
      const r = suggestRig(), book = bookOf(["plain rice", "paneer curry"]);
      const out = await planLoop(r.ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, changedNeeds: null, numbers: book,
        weekNew: { "2026-12-21": { outside: ["Next week's new pasta"], inRange: [] } },
        suggest: async () => { book.keep([{ dish: chilla.dish, meal: chilla.meal, unit: chilla.unit, per: chilla.per }]); return [chilla]; } });
      if (!out.ok) throw new Error("loop failed");
      expect(r.reviseUser.some((u) => u.includes("Dishes found for this gap (new to this family: use at most 1"))).toBe(true);
    });

    it("never a search on a plan that meets everything", async () => {
      const r = rig("Soya chunks curry");
      let n = 0;
      const out = await runWith(r, bookOf(["plain rice", "paneer curry"]), async () => { n++; return []; });
      if (!out.ok) throw new Error("loop failed");
      expect(n).toBe(0);
    });

    it("nothing found: searched once only, the gap is left and said by the caller", async () => {
      const r = rig();
      let n = 0;
      const out = await runWith(r, bookOf(["plain rice", "paneer curry"]), async () => { n++; return []; });
      if (!out.ok) throw new Error("loop failed");
      expect(n).toBe(1);
      expect(r.reviseUser.some((u) => u.includes("Dishes found for this gap"))).toBe(false);
    });
  });

  it("code never edits the plan", async () => {
    for (const revised of ["Plain rice", "Soya chunks curry"]) {
      const r = rig(revised);
      const out = await run(r, fam(true), bookOf(["plain rice", "paneer curry"]));
      if (!out.ok) throw new Error("loop failed");
      for (const m of out.plan) for (const d of [...m.dishes, ...m.plates.flatMap((p) => p.dishes)]) expect(r.returned.has(d)).toBe(true);
    }
  });

  // Live run 11 bug 2: "Viru wants to eat a bit lighter" re-checked every meal, and the revise rounds stacked dairy on Ekta for her
  // protein target. A change about one person changes that person's plates only: another's target gap never sends a meal to revise
  // on this pass, and their plate is kept as it was.
  it("a re-check about one person's amount (eat lighter) never changes another's plate, nor revises for another's target gap", async () => {
    const h = fam(true);
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "lighter", text: "wants to eat a bit lighter", meals: [], hard: false, scope: "range", said: { quote: "Mom wants to eat lighter" } }] } as never);
    const both = (dish: string, mom = dish) => [{ who: "dad", dishes: [dish] }, { who: "mom", dishes: [mom] }];
    const revised: string[] = [], reviseUser: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") { revised.push(...want); reviseUser.push(prompt.user); }
      // The revise gives everyone paneer curry (protein for Dad) and Mom a light soup.
      return { ok: true, json: { meals: want.map((id) => ({ id, status: "cook", dishes: ["Paneer curry", "Clear soup"], plates: both("Paneer curry", "Clear soup") })) } as any };
    };
    // The scorer fails Mom's plate on her wish at the 15th only.
    const scorer: Scorer = async (input) => {
      const light = input.plan.some((m) => m.date === "2026-12-15" && m.plates.some((p) => p.who === "mom" && p.dishes.includes("Clear soup")));
      return { ok: true, json: { meals: [{ date: "2026-12-15", meal: "Lunch", plates: [{ who: "mom", score: light ? 9 : 3, ok: light, why: light ? "fine" : "heavy for her wish" }, { who: "dad", score: 8, ok: true, why: "fine" }] }],
        sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores };
    };
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") },
      { date: "2026-12-16", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") }] as unknown as PlannedMeal[];
    const out = await planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(["lighter"]), numbers: bookOf(["plain rice", "paneer curry"]), recheck: { meals: new Set(["2026-12-15 Lunch", "2026-12-16 Lunch"]), who: new Set(["mom"]), hold: new Set(["mom"]) } });
    if (!out.ok) throw new Error("loop failed");
    // Only the meal failing on Mom's wish is revised; Dad's protein gap (5 g of 60 every day) sends nothing.
    expect([...new Set(revised)]).toEqual(["2026-12-15|Lunch"]);
    expect(reviseUser.join("\n")).not.toContain("protein of their 60 g");
    const at = (date: string) => out.plan.find((m) => m.date === date)!;
    expect(at("2026-12-15").plates.find((p) => p.who === "dad")!.dishes).toEqual(["Plain rice"]);
    expect(at("2026-12-15").plates.find((p) => p.who === "mom")!.dishes).toEqual(["Clear soup"]);
    expect(at("2026-12-16").plates.map((p) => p.dishes)).toEqual([["Plain rice"], ["Plain rice"]]);
  });

  // Live run 12 (fix round 10 item 1): the scorer marked "eat a bit lighter" NOT MET and named no meal, so nothing was revised and
  // update_plan said nothing had to change. A changed need of the people a re-check is about, failing with no meal named, sends
  // their re-check meals to revise; left unmet after the last round, the result says so (`unmet`).
  const lighterRig = (metWhen: (plan: PlannedMeal[]) => boolean) => {
    const h = fam(true);
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "lighter", text: "wants to eat a bit lighter", meals: [], hard: false, scope: "range", nutrients: ["kcal"], said: { quote: "Mom wants to eat lighter" } }] } as never);
    const both = (dish: string, mom = dish) => [{ who: "dad", dishes: [dish] }, { who: "mom", dishes: [mom] }];
    const revised: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") revised.push(...want);
      return { ok: true, json: { meals: want.map((id) => ({ id, status: "cook", dishes: ["Paneer curry", "Clear soup"], plates: both("Paneer curry", "Clear soup") })) } as any };
    };
    // Every plate passes; the wish is judged on the plan as a whole, with no meal named.
    const scorer: Scorer = async (input) => {
      const met = metWhen(input.plan);
      return { ok: true, json: { meals: input.plan.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 8, ok: true, why: "fine" })) })),
        sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [{ id: "lighter", met, why: met ? "lighter now" : "the meals are as heavy as before", meals: [] }] } as unknown as Scores };
    };
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") },
      { date: "2026-12-16", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") }] as unknown as PlannedMeal[];
    const go = () => planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(["lighter"]), numbers: bookOf(["plain rice", "paneer curry"]), recheck: { meals: new Set(["2026-12-15 Lunch", "2026-12-16 Lunch"]), who: new Set(["mom"]), hold: new Set(["mom"]) } });
    return { go, revised };
  };
  const momSoup = (plan: PlannedMeal[]) => plan.every((m) => m.plates.some((p) => p.who === "mom" && p.dishes.includes("Clear soup")));

  it("a re-check's changed need failing with no meal named revises that person's re-check meals, their plate only", async () => {
    const r = lighterRig(momSoup);
    const out = await r.go();
    if (!out.ok) throw new Error("loop failed");
    expect([...new Set(r.revised)].sort()).toEqual(["2026-12-15|Lunch", "2026-12-16|Lunch"]);
    for (const m of out.plan) {
      expect(m.plates.find((p) => p.who === "mom")!.dishes).toEqual(["Clear soup"]);
      expect(m.plates.find((p) => p.who === "dad")!.dishes).toEqual(["Plain rice"]);
    }
    expect(out.unmet).toEqual([]);
  });

  it("a re-check's changed need still not met after the last round is in the result's unmet, with its person", async () => {
    const r = lighterRig(() => false);
    const out = await r.go();
    if (!out.ok) throw new Error("loop failed");
    expect(r.revised.length).toBeGreaterThan(0);
    expect(out.unmet).toEqual([{ id: "lighter", who: "mom", text: "wants to eat a bit lighter" }]);
  });

  // Round 14 fix 8 (live run 13): "eat a bit lighter" was scored met on an unchanged plan (t6), and flipped not met / met with no
  // plate of his changed (t8). A soft nutrient wish with a baseline is never met while the person's numbers a day stay where they
  // were before it (code computes; the scorer judges only a plan that moved): the re-check revises their meals, and a portion step
  // for their own amount wish is kept; with nothing moved after the last round, it is unmet and said so.
  const stableRig = (lower: boolean) => {
    const h = fam(true);
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "lighter", text: "wants to eat a bit lighter", meals: [], hard: false, scope: "range", nutrients: ["kcal"], baseline: { kcal: 300 }, said: { quote: "Mom wants to eat lighter" } }] } as never);
    const both = (dish: string) => [{ who: "dad", dishes: [dish] }, { who: "mom", dishes: [dish] }];
    const revised: string[] = [], reviseUser: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") { revised.push(...want); reviseUser.push(prompt.user); }
      return { ok: true, json: { meals: want.map((id) => ({ id, status: "cook", dishes: ["Plain rice"], plates: both("Plain rice"),
        ...(lower && purpose === "revise" ? { portions: [{ who: "mom", dish: "Plain rice", count: 0.5 }] } : {}) })) } as any };
    };
    // The model says the wish is met whatever the plan (live run 13, t6).
    const scorer: Scorer = async (input) => ({ ok: true, json: { meals: input.plan.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 8, ok: true, why: "fine" })) })),
      sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [{ id: "lighter", met: true, why: "light enough", meals: [] }] } as unknown as Scores });
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") },
      { date: "2026-12-16", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") }] as unknown as PlannedMeal[];
    const go = () => planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(["lighter"]), numbers: bookOf(["plain rice"]), recheck: { meals: new Set(["2026-12-15 Lunch", "2026-12-16 Lunch"]), who: new Set(["mom"]), hold: new Set(["mom"]) } });
    return { go, revised, reviseUser };
  };
  it("a nutrient wish scored met on an unchanged plan is not met: her meals are revised; nothing moved, it is unmet", async () => {
    const r = stableRig(false);
    const out = await r.go();
    if (!out.ok) throw new Error("loop failed");
    expect([...new Set(r.revised)].sort()).toEqual(["2026-12-15|Lunch", "2026-12-16|Lunch"]);
    expect(out.unmet).toEqual([{ id: "lighter", who: "mom", text: "wants to eat a bit lighter" }]);
    expect(out.scores.needs.find((x) => x.id === "lighter")).toMatchObject({ met: false });
  });
  it("her own portion lowered for her amount wish is kept: her day moved, the scorer's met stands, the others' plates stay", async () => {
    const r = stableRig(true);
    const out = await r.go();
    if (!out.ok) throw new Error("loop failed");
    // The revise sees her portions now (she has an amount wish, no target).
    expect(r.reviseUser[0]).toContain("- mom (Mom): Plain rice 1 katori");
    expect(out.unmet).toEqual([]);
    for (const m of out.plan) {
      expect(m.portions).toEqual([{ who: "mom", dish: "Plain rice", count: 0.5 }]);
      expect(m.plates.map((p) => p.dishes)).toEqual([["Plain rice"], ["Plain rice"]]);
    }
  });

  // R6-3 (owner, 18 Dec): "if a dish is liked by one person it is made for everyone, unless there is a strong dislike for one
  // person": a like about one person is not held to their plate. Owner, 19 Dec ("do the 4 rounds ... then call it quits"; live
  // run 14): its revise is about the like only, never another person's target gap (supersedes re-review 8 R8-1).
  it("a re-check about one person's like lets the shared meal change for everyone, and never revises for another's target gap", async () => {
    const h = fam(true);
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "pasta", text: "likes pasta", meals: [], hard: false, said: { quote: "Mom likes pasta" } }] } as never);
    const both = (dish: string) => [{ who: "dad", dishes: [dish] }, { who: "mom", dishes: [dish] }];
    const revised: string[] = [], reviseUser: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") { revised.push(...want); reviseUser.push(prompt.user); }
      return { ok: true, json: { meals: want.map((id) => ({ id, status: "cook", dishes: ["Pasta"], plates: both("Pasta") })) } as any };
    };
    const scorer: Scorer = async (input) => {
      const pasta = input.plan.some((m) => m.date === "2026-12-15" && m.plates.some((p) => p.who === "mom" && p.dishes.includes("Pasta")));
      return { ok: true, json: { meals: [{ date: "2026-12-15", meal: "Lunch", plates: [{ who: "mom", score: pasta ? 9 : 3, ok: pasta, why: pasta ? "fine" : "no pasta" }, { who: "dad", score: 8, ok: true, why: "fine" }] }],
        sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores };
    };
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") }] as unknown as PlannedMeal[];
    const out = await planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(["pasta"]), numbers: bookOf(["plain rice", "pasta"]), recheck: { meals: new Set(["2026-12-15 Lunch"]), who: new Set(["mom"]), hold: new Set() } });
    if (!out.ok) throw new Error("loop failed");
    expect(reviseUser.length).toBeGreaterThan(0);
    expect(reviseUser.join("\n")).not.toContain("protein of their 60 g");
    expect(reviseUser.join("\n")).not.toContain("Dishes rich in");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.plates.map((p) => p.dishes)).toEqual([["Pasta"], ["Pasta"]]);
  });

  // Owner, 19 Dec ("call it quits"): a meal asked for that names nobody is no request about anyone's target: its plan lists no
  // target and no revise is sent for a gap; an ask naming the person (or a need of theirs changed now) is, and may try again.
  it("a meal asked for that names nobody never chases a target; one naming the person does", async () => {
    const go = async (want: string) => {
      const r = rig("Dal rice");
      const out = await planLoop(r.ask, r.scorer, { household: fam(true), today: "2026-12-14", range: [], targets: [{ ...days[0], want }], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
        changedNeeds: new Set(), numbers: bookOf(["plain rice", "paneer curry"]) });
      if (!out.ok) throw new Error("loop failed");
      return r;
    };
    const plain = await go("something with rice");
    expect(plain.planUser[0]).not.toContain("Their nutrition targets");
    expect(plain.planUser[0]).not.toContain("Dishes rich in");
    expect(plain.revisedIds).toEqual([]);
    const dad = await go("more protein for Dad");
    expect(dad.planUser[0]).toContain("Their nutrition targets");
    expect(dad.revisedIds[0]).toEqual(["2026-12-15|Lunch"]);
  });

  // Owner, 19 Dec: a round that breaks a wish the kept plan meets is never kept (live run 14: the pasta turn kept rounds the scorer
  // logged "eat a bit lighter" NOT MET on, and Viru's trims were gone).
  it("a round that breaks a wish the plan met, on a plate it changed, is not kept", async () => {
    const h = fam(true);
    const dadNode = h.tree.find((n) => n.id === "dad")!;
    dadNode.targets = [];
    dadNode.needs = [{ id: "lighter", text: "eats lighter", meals: [], hard: false, said: { quote: "Dad eats lighter" } } as never];
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "pasta", text: "likes pasta", meals: [], hard: false, said: { quote: "Mom likes pasta" } }] } as never);
    const both = (dish: string) => [{ who: "dad", dishes: [dish] }, { who: "mom", dishes: [dish] }];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") return { ok: true, json: { dishes: [] } as any };
      return { ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Pasta"], plates: both("Pasta") })) } as any };
    };
    const scorer: Scorer = async (input) => {
      const pasta = input.plan.some((m) => m.plates.some((p) => p.who === "dad" && p.dishes.includes("Pasta")));
      return { ok: true, json: { meals: [{ date: "2026-12-15", meal: "Lunch", plates: [{ who: "mom", score: pasta ? 9 : 3, ok: pasta, why: pasta ? "fine" : "no pasta" }, { who: "dad", score: 8, ok: true, why: "fine" }] }],
        sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [{ id: "lighter", met: !pasta, why: pasta ? "heavier now" : "light", meals: [] }, { id: "pasta", met: pasta, why: "", meals: [] }] } as unknown as Scores };
    };
    const logs: string[] = [];
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: both("Plain rice") }] as unknown as PlannedMeal[];
    const out = await planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(["pasta"]), recheck: { meals: new Set(["2026-12-15 Lunch"]), who: new Set(["mom"]), hold: new Set() } }, (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan[0]!.dishes).toEqual(["Plain rice"]);
    expect(logs).toContain("loop: round 1 breaks a wish the plan met: lighter");
    expect(out.unmet).toEqual([{ id: "pasta", who: "mom", text: "likes pasta" }]);
  });

  it("a revise's portions: only for the people the change is about, and on their dish's step", () => {
    const m = { date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice", "Paneer curry"], plates: [{ who: "dad", dishes: ["Plain rice", "Paneer curry"] }],
      portions: [{ who: "dad", dish: "Plain rice", count: 0.9 }, { who: "mom", dish: "Plain rice", count: 1 }] } as unknown as PlannedMeal;
    const logs: string[] = [];
    expect(aboutOnly(m, (w) => w === "dad", (l) => logs.push(l)).portions).toEqual([{ who: "dad", dish: "Plain rice", count: 0.9 }]);
    expect(logs).toEqual(["loop: 2026-12-15 Lunch: portions of mom not changed: this change is not about them"]);
    expect(aboutOnly(m, () => false).portions).toBeUndefined();
    const h = fam(true);
    h.tree.find((n) => n.id === "dad")!.portions = [{ dish: "Plain rice", count: 1, by: "model" }, { dish: "Paneer curry", count: 1, by: "model" }];
    const nb = bookOf(["plain rice", "paneer curry"]).of;
    // 0.9 of a katori, against 1 now: the nearest step is the count now, so one step down (live run 14: shown as "1").
    const step = (count: number, dish = "Plain rice") => onStep({ ...m, portions: [{ who: "dad", dish, count }] }, h, nb).portions![0]!.count;
    expect(step(0.9)).toBe(0.75);
    expect(step(0.6)).toBe(0.5);
    expect(step(1.1, "Paneer curry")).toBe(1.25);
    expect(step(0.1)).toBe(0.25);
    expect(step(0.75)).toBe(0.75);
  });

  // Owner, 19 Dec ("share the paneer bhurji and cook once"; live run 13: Ekta's target put the dense dish on her plate only, five
  // dishes for three): a dish brought in for one person's target goes on everyone's plate at that meal, except a plate it breaks
  // that person's rule on. A new target holds no plate (changeScope), so the revise's shared swap is kept as the model gave it.
  it("a re-check about one person's new target lets a shared swap reach every plate, and a plate it breaks a rule on keeps its own dish", async () => {
    const h = fam(true);
    h.tree.push({ id: "mom", kind: "person", name: "Mom", parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs: [] } as never,
      { id: "son", kind: "person", name: "Son", parent: "household", about: [], said: [], presence: { usuallyHome: true },
        needs: [{ id: "no-paneer", text: "No paneer", meals: [], hard: true, scope: "plate", shape: { exclude: [{ dish: "paneer" }] }, said: { quote: "Son can't have paneer" } }] } as never);
    const after = { ...h, tree: h.tree.map((n) => (n.id === "mom" ? { ...n, targets: [{ id: "mom:protein_g", nutrient: "protein_g", min: 70, said: { quote: "Mom needs 70 g protein" } }] } : n)) } as Household;
    const three = (dad: string, mom: string, son: string) => [{ who: "dad", dishes: [dad] }, { who: "mom", dishes: [mom] }, { who: "son", dishes: [son] }];
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: three("Plain rice", "Plain rice", "Plain rice") }] as unknown as PlannedMeal[];
    const scope = changeScope(h, after, range);
    expect([...scope.who]).toEqual(["mom"]);
    expect([...scope.hold]).toEqual([]);
    const logs: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      // The revise swaps the shared dish for a denser one for everyone, and the son, whom it breaks a rule for, keeps a dish of his own.
      return { ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Paneer curry", "Dal rice"], plates: three("Paneer curry", "Paneer curry", "Dal rice") })) } as any };
    };
    const scorer: Scorer = async (input) => ({ ok: true, json: { meals: input.plan.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => ({ who: p.who, score: 8, ok: true, why: "fine" })) })),
      sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
    const out = await planLoop(ask, scorer, { household: after, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(), numbers: bookOf(["plain rice", "paneer curry", "dal rice"]), recheck: { meals: scope.meals, who: scope.who, hold: scope.hold } }, (l) => logs.push(l));
    if (!out.ok) throw new Error("loop failed");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.plates).toEqual(three("Paneer curry", "Paneer curry", "Dal rice"));
    expect(logs.join("\n")).not.toContain("the other plates kept");
  });

  // Re-review 6, R6-2: a change naming nobody (a cook's visit: meals, no who) is not scoped to nobody; its meals still revise
  // toward a tracked person's target, and their plates may change.
  it("a re-check that names nobody still revises for the targets, as before", async () => {
    const h = fam(true);
    const revised: string[] = [], reviseUser: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      if (purpose === "ingredients") return { ok: true, json: ingredientsAnswer(prompt) as any };
      if (purpose === "numbers") {
        const asked = numbersAsked({ user: prompt.user } as never);
        return { ok: true, json: { dishes: asked.dishes.map((dish) => ({ dish, ...asIngredients({ unit: "katori", ...per(PROTEIN[dish.toLowerCase()] ?? 10) }),
          portions: asked.people.filter((p) => p.dishes.some((x) => x.dish === dish)).map((p) => ({ id: p.id, count: 1 })) })) } as any };
      }
      const want = ids(prompt.user);
      if (purpose === "revise") { revised.push(...want); reviseUser.push(prompt.user); }
      return { ok: true, json: { meals: want.map((id) => ({ id, status: "cook", dishes: ["Paneer curry"], plates: [{ who: "dad", dishes: ["Paneer curry"] }] })) } as any };
    };
    const scorer: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
    const range = [{ date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice"], plates: [{ who: "dad", dishes: ["Plain rice"] }] }] as unknown as PlannedMeal[];
    const out = await planLoop(ask, scorer, { household: h, today: "2026-12-14", range, targets: [], locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: new Set(), numbers: bookOf(["plain rice", "paneer curry"]), recheck: { meals: new Set(["2026-12-15 Lunch"]), who: new Set() } });
    if (!out.ok) throw new Error("loop failed");
    expect(revised).toContain("2026-12-15|Lunch");
    expect(reviseUser.join("\n")).toContain("protein of their 60 g");
    expect(out.plan.find((m) => m.date === "2026-12-15")!.plates.find((p) => p.who === "dad")!.dishes).toEqual(["Paneer curry"]);
  });
});

describe("changeScope for nutrition changes", () => {
  const plan = ["2026-12-10", "2026-12-11"].flatMap((date) => [{ date, meal: "Lunch", status: "cook", dishes: ["Dal"], plates: [{ who: "dad", dishes: ["Dal"] }] },
    { date, meal: "Dinner", status: "cook", dishes: ["Dal"], plates: [{ who: "son", dishes: ["Dal"] }] }] as unknown as PlannedMeal[]);
  const base = applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "dad", kind: "person", name: "Dad" }, { id: "son", kind: "person", name: "Son" }] },
    nutrition: { track: true } }, "2026-12-10");
  const firm = applyChanges(base, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "carbs_g", max: 150 }] } } }, "2026-12-10");
  const none = (s: ReturnType<typeof changeScope>) => { expect(s.meals.size).toBe(0); expect(s.who.size).toBe(0); };
  it("a new target re-checks that person's meals only", () => {
    const after = applyChanges(base, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "protein_g", min: 60 }] } } }, "2026-12-10");
    const s = changeScope(base, after, plan);
    expect([...s.meals].sort()).toEqual(["2026-12-10 Lunch", "2026-12-11 Lunch"]);
    expect([...s.who]).toEqual(["dad"]);
  });
  it("tracking turned on, or a count, with no target re-checks nothing (final review I1)", () => {
    none(changeScope(emptyHousehold(), base, plan));
    none(changeScope(base, applyChanges(base, { nutrition: { portions: { upsert: [{ node: "dad", dish: "dal", count: 2, unit: "katori" }] } } } as never, "2026-12-10"), plan));
  });
  it("a person with a target: a new count re-checks their meals; a count of someone with no target (inform only) checks nothing", () => {
    const count = (node: string) => ({ nutrition: { portions: { upsert: [{ node, dish: "dal", count: 2, unit: "katori" }] } } }) as never;
    expect(changeScope(firm, applyChanges(firm, count("dad"), "2026-12-10"), plan).meals.size).toBe(2);
    none(changeScope(firm, applyChanges(firm, count("son"), "2026-12-10"), plan));
  });
  // Owner, 19 Dec ("share the paneer bhurji and cook once"): an amount (a count) still holds the others' plates; a target does not,
  // and a count and a target of the same person in one change hold nothing.
  it("hold: a count of a person with a target holds the others' plates; a new or changed target does not", () => {
    const count = applyChanges(firm, { nutrition: { portions: { upsert: [{ node: "dad", dish: "dal", count: 2, unit: "katori" }] } } } as never, "2026-12-10");
    expect([...changeScope(firm, count, plan).hold]).toEqual(["dad"]);
    const target = applyChanges(firm, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "carbs_g", max: 120 }] } } }, "2026-12-10");
    const t = changeScope(firm, target, plan);
    expect([...t.who]).toEqual(["dad"]);
    expect([...t.hold]).toEqual([]);
    const both = applyChanges(count, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "carbs_g", max: 120 }] } } }, "2026-12-10");
    expect([...changeScope(firm, both, plan).hold]).toEqual([]);
  });
  // R6-3 (owner, 18 Dec): a change about one person's amount or nutrition goal holds the others' plates; a like does not.
  it("hold: a nutrition wish or a count of one person holds the others' plates; a like, a dish wish or a target does not", () => {
    const need = (node: string, text: string, extra: object = {}) => ({ needs: { upsert: [{ node, text, hard: false, scope: "plate", said: { quote: text }, ...extra }] } }) as never;
    const lighter = changeScope(base, applyChanges(base, need("dad", "Eat a bit lighter", { nutrients: ["kcal"] }), "2026-12-10"), plan);
    expect([...lighter.who]).toEqual(["dad"]);
    expect([...lighter.hold]).toEqual(["dad"]);
    const likes = changeScope(base, applyChanges(base, need("son", "Likes pasta"), "2026-12-10"), plan);
    expect([...likes.who]).toEqual(["son"]);
    expect([...likes.hold]).toEqual([]);
    // Owner, 19 Dec: a target holds no plate (a dish brought in for it is everyone's at that meal, unless it breaks their rule).
    expect([...changeScope(base, applyChanges(base, { nutrition: { targets: { upsert: [{ node: "dad", nutrient: "protein_g", min: 60 }] } } }, "2026-12-10"), plan).hold]).toEqual([]);
    // A like and a nutrition wish of the same person: not held.
    const both = applyChanges(applyChanges(base, need("dad", "Eat a bit lighter", { nutrients: ["kcal"] }), "2026-12-10"), need("dad", "Likes pasta"), "2026-12-10");
    expect([...changeScope(base, both, plan).hold]).toEqual([]);
  });
  // Owner, 19 Dec ("share the paneer bhurji and cook once"; live run 13: "Ekta needs more protein", no number, put the dense dish on
  // her plate alone): a wish about a nutrient, numbered or not, holds no plate; only a wish about the person's own amount does.
  it("hold: a soft nutrient wish (more protein, less sugar) holds nothing; an amount wish (lighter, lose weight, hunger) still holds", () => {
    const need = (node: string, text: string, extra: object = {}) => ({ needs: { upsert: [{ node, text, hard: false, scope: "plate", said: { quote: text }, ...extra }] } }) as never;
    const held = (text: string, extra: object) => changeScope(base, applyChanges(base, need("dad", text, extra), "2026-12-10"), plan);
    for (const [text, extra] of [["Needs more protein", { nutrients: ["protein_g"] }], ["Less sugar", { nutrients: ["carbs_g"] }],
      ["More fibre and fewer calories", { nutrients: ["fibre_g", "kcal"] }]] as const) {
      const s = held(text, extra);
      expect([...s.who]).toEqual(["dad"]);
      expect([...s.hold]).toEqual([]);
    }
    for (const [text, extra] of [["Eat a bit lighter", { nutrients: ["kcal"] }], ["Wants to lose weight", { nutrients: ["kcal"], lose_weight: true }],
      ["Hungry by dinner", { hungry: true }]] as const) expect([...held(text, extra).hold]).toEqual(["dad"]);
  });
  // Entries owed before this change were saved with the person held for a nutrient wish: on read, the hold is dropped for a person
  // any of whose changed needs in the entry is not about their own amount (the household as it is now); a count's hold stays.
  it("an owed entry saved earlier with a nutrient wish held stops holding on read; an amount wish's or a count's hold stays", () => {
    const need = (node: string, text: string, extra: object = {}) => ({ needs: { upsert: [{ node, text, hard: false, scope: "plate", said: { quote: text }, ...extra }] } }) as never;
    const h = applyChanges(applyChanges(base, need("dad", "Needs more protein", { nutrients: ["protein_g"] }), "2026-12-10"),
      need("son", "Eat a bit lighter", { nutrients: ["kcal"] }), "2026-12-10");
    const idOf = (who: string) => h.tree.find((n) => n.id === who)!.needs[0].id;
    const entry = { seq: 1, targets: [], meals: ["2026-12-10 Lunch"], who: ["dad"], needs: [idOf("dad")], hold: ["dad"] };
    expect(heldNow(entry, h).hold).toEqual([]);
    expect(heldNow({ ...entry, who: ["son"], needs: [idOf("son")], hold: ["son"] }, h).hold).toEqual(["son"]);
    // A count (no need id) keeps its hold; an entry with no hold is left as it is.
    expect(heldNow({ ...entry, needs: [] }, h).hold).toEqual(["dad"]);
    const plain = { seq: 2, targets: [], meals: [], who: ["dad"], needs: [idOf("dad")] };
    expect(heldNow(plain, h)).toEqual(plain);
  });
});

describe("every new dish counts against the week's allowance (owner, 15 Dec)", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const pass: Scorer = async () => ({ ok: true, json: { meals: [], sessions: [], variety: { score: 8, ok: true, why: "", meals: [] }, needs: [] } as unknown as Scores });
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
  const days = ["2026-12-15", "2026-12-16", "2026-12-17"].map((date) => ({ date, meal: "Lunch" }));
  const inventive: Record<string, string> = { "2026-12-15": "Soy paneer dosa", "2026-12-16": "Moong paneer chilla", "2026-12-17": "Tomato soy chunk soup" };
  const own: Record<string, string> = { "2026-12-15": "Rajma", "2026-12-16": "Moong dal", "2026-12-17": "Aloo gobi" };
  const meal = (id: string, dish: string) => ({ id, status: "cook", dishes: [dish, "Phulka"], plates: [{ who: "household", dishes: [dish, "Phulka"] }] });

  it("model-invented dishes past the allowance are a finding on the meals that brought them, revised; a dish of theirs is never new", async () => {
    const revised: string[][] = [];
    const ask: Ask = async (purpose, prompt) => {
      const want = ids(prompt.user);
      if (purpose === "revise") revised.push(want);
      // The plan names its three made-up mains new, and one of the family's own dishes too.
      return { ok: true, json: { meals: want.map((id) => meal(id, purpose === "revise" ? own[id.slice(0, 10)] : inventive[id.slice(0, 10)])),
        new_to_family: purpose === "revise" ? [] : [...Object.values(inventive), "Rajma"] } as any };
    };
    const logs: string[] = [];
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: null, familyDishes: ["Rajma", "Moong dal", "Aloo gobi", "Phulka"], weekNew: { "2026-12-14": { outside: [], inRange: [] } } }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    // The first new dish (by date) is within the allowance of 1; the other two meals are sent back.
    expect(revised[0]).toEqual(["2026-12-16|Lunch", "2026-12-17|Lunch"]);
    expect(r.plan.map((m) => m.dishes[0])).toEqual(["Soy paneer dosa", "Moong dal", "Aloo gobi"]);
    // What is saved as new: the one new dish left, never one of theirs ("Rajma", "Phulka").
    expect(r.newToFamily).toEqual(["Soy paneer dosa"]);
  });

  // Round 7 S8: the plan step judges what is new to the family; code counts its tags, never matches words.
  it("a dish the plan tags new counts against the allowance; one it leaves untagged is not code's to judge", async () => {
    const revised: string[][] = [];
    const ask: Ask = async (purpose, prompt) => {
      const want = ids(prompt.user);
      if (purpose === "revise") revised.push(want);
      // The first round invents three and tags them; the revise swaps in other inventions it leaves untagged.
      const made: Record<string, string> = purpose === "revise" ? { "2026-12-16": "Tofu kale wrap", "2026-12-17": "Quinoa soya bowl" }
        : { "2026-12-15": "Tempeh tikka wrap", "2026-12-16": "Seitan stir fry", "2026-12-17": "Quinoa tofu bowl" };
      return { ok: true, json: { meals: want.map((id) => meal(id, made[id.slice(0, 10)] ?? own[id.slice(0, 10)])), new_to_family: purpose === "revise" ? [] : Object.values(made) } as any };
    };
    const logs: string[] = [];
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: null, familyDishes: ["Rajma", "Moong dal", "Aloo gobi", "Phulka"], weekNew: { "2026-12-14": { outside: [], inRange: [] } } }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(revised[0]).toEqual(["2026-12-16|Lunch", "2026-12-17|Lunch"]);
    expect(logs.some((l) => l.startsWith("loop: still over the new-dish allowance after the last round:"))).toBe(false);
  });

  it("new means new to this family (owner, 15 Dec), as the plan tags it: their own dish as they make it is untagged", async () => {
    const revised: string[][] = [];
    const ask: Ask = async (purpose, prompt) => {
      const want = ids(prompt.user);
      if (purpose === "revise") revised.push(want);
      // "Corn chaat" and "Kheer" are tagged new; "Toor dal tadka" is their Toor dal, untagged.
      const made: Record<string, string> = purpose === "revise" ? own : { "2026-12-15": "Toor dal tadka", "2026-12-16": "Corn chaat", "2026-12-17": "Kheer" };
      return { ok: true, json: { meals: want.map((id) => meal(id, made[id.slice(0, 10)])), new_to_family: purpose === "revise" ? [] : ["Corn chaat", "Kheer"] } as any };
    };
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: null, familyDishes: ["Toor dal", "Moong dal", "Aloo gobi", "Phulka"], weekNew: { "2026-12-14": { outside: [], inRange: [] } } });
    if (!r.ok) throw new Error("loop failed");
    // Corn chaat is the week's one new dish; Kheer is over the allowance and goes back; Toor dal tadka was never new.
    expect(revised[0]).toEqual(["2026-12-17|Lunch"]);
    expect(r.newToFamily).toEqual(["Corn chaat"]);
  });

  it("the first 14 days from the first plan are not held to the allowance; after them they are (owner, 15 Dec)", async () => {
    const run = async (newFrom: string) => {
      const revised: string[][] = [];
      const ask: Ask = async (purpose, prompt) => {
        const want = ids(prompt.user);
        if (purpose === "revise") revised.push(want);
        return { ok: true, json: { meals: want.map((id) => meal(id, purpose === "revise" ? own[id.slice(0, 10)] : inventive[id.slice(0, 10)])), new_to_family: purpose === "revise" ? [] : Object.values(inventive) } as any };
      };
      const r = await planLoop(ask, pass, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1,
        changedNeeds: null, familyDishes: ["Rajma", "Moong dal", "Aloo gobi", "Phulka"], newFrom, weekNew: { "2026-12-14": { outside: [], inRange: [] } } });
      if (!r.ok) throw new Error("loop failed");
      return revised;
    };
    // First plan on 10 Dec: the week of 15 Dec is inside its 14 days, three new dishes stand.
    expect(await run("2026-12-24")).toEqual([]);
    // First plan long before: over the allowance, the extra ones go to revise.
    expect((await run("2026-11-15"))[0]).toEqual(["2026-12-16|Lunch", "2026-12-17|Lunch"]);
  });

  it("earlier messages' dishes in the week count first; a dish in the history is not new", async () => {
    const revised: string[][] = [];
    const ask: Ask = async (purpose, prompt) => {
      const want = ids(prompt.user);
      if (purpose === "revise") revised.push(want);
      return { ok: true, json: { meals: want.map((id) => meal(id, purpose === "revise" ? own[id.slice(0, 10)] : id.startsWith("2026-12-15") ? "Paneer tikka" : inventive[id.slice(0, 10)])),
        new_to_family: purpose === "revise" ? [] : ["Paneer tikka", ...Object.values(inventive)] } as any };
    };
    const history: PlannedMeal[] = [{ date: "2026-12-08", meal: "Lunch", status: "cook", dishes: ["Paneer tikka"], plates: [{ who: "household", dishes: ["Paneer tikka"] }] }];
    const r = await planLoop(ask, pass, { household: h, today: "2026-12-14", range: [], targets: days, locked: new Set(), history, dishNotes: [], newDishesPerWeek: 1,
      changedNeeds: null, familyDishes: ["Rajma", "Moong dal", "Aloo gobi", "Phulka"], weekNew: { "2026-12-14": { outside: ["Rajma", "Palak tofu"], inRange: [] } } });
    if (!r.ok) throw new Error("loop failed");
    // Saturday's "Palak tofu", saved new by an earlier message, already used the allowance ("Rajma" is theirs): both invented
    // dishes go back; Paneer tikka (in the history) is not new and stays.
    expect(revised[0]).toEqual(["2026-12-16|Lunch", "2026-12-17|Lunch"]);
    expect(r.plan.map((m) => m.dishes[0])).toEqual(["Paneer tikka", "Moong dal", "Aloo gobi"]);
  });
});
