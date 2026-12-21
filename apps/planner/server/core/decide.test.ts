// The plan scorer (decide.ts, 5.7.0-beta.8): one item a meal (never a plate or a cooking session item), the ask and variety for the
// plan, one item a target; every verdict keyed by code's id, a name the model makes up never losing a reason, a missing id asked
// once more and then passed with a warning; the target item from code's day totals; variety the scorer's own, from the plan's days
// printed once; a revise round asks only about the meals it changed; and the plan and revise prompts ending on the one rule about
// which meals to change.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { fakeModel } from "./fakeModel.fixture";
import { familyText, planScorer, readVerdicts, scoreItems, SCORER_SCHEMA, SCORER_SYSTEM } from "./decide";
import { failing, failingCount } from "./score";
import { PLAN_LAST, REVISE_LAST, planPrompt } from "./plan";
import { SCORER, scorerOf } from "./tiers";
import type { DayNumbers, DishNumbers, Numbers } from "./nutrition";
import type { Household, PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const need = (id: string, text: string, scope = "plate", hard = false) => ({ id, text, meals: [], hard, scope, said: { quote: text } });
const person = (id: string, name: string, needs: object[] = [], extra: object = {}) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [], ...extra });
const HOME = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("veg", "vegetarian", "plate", true)], presence: { usuallyHome: true }, said: [] },
    person("asha", "Asha", [need("a-oil", "low oil")]), person("ravi", "Ravi"),
  ],
  routine: { meals: [{ name: "Lunch", usual: "bread and a side" }, { name: "Dinner", usual: "a base and a stew" }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
} as unknown as Household;
const ALL = ["asha", "ravi"];
const meal = (date: string, m: string, dishes: string[], who: string[] = ALL): PlannedMeal => ({ date, meal: m, status: "cook", dishes, plates: who.map((w) => ({ who: w, dishes })) });
const day = (date: string) => [meal(date, "Lunch", ["Bread", "Side A"]), meal(date, "Dinner", ["Base", "Stew A"])];
const input = (plan: PlannedMeal[], extra: object = {}) => ({ household: HOME, plan, history: [], toScore: plan, changeable: plan.map((m) => `${m.date} ${m.meal}`), ...extra });

/** The ids a scorer prompt asks for (decide.ts scorerPrompt's last line). */
const idsOf = (req: { user: string }) => (/(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^.\n]+)/.exec(req.user)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
/** A scorer answer: every id asked passes, but `fail` (by id) fails with its reason. */
const answer = (fail: Record<string, string> = {}) => (req: ModelRequest) => ({ items: idsOf(req).map((id) => fail[id]
  ? { id, fail: true, why: fail[id], change: `fix ${id}`, quality: 1 } : { id, fail: false, why: "fine", change: "", quality: 3 }) });

describe("the items", () => {
  it("one item a meal; no plate, cooking-session or unasked item; the ask only for a change; variety always the scorer's", () => {
    const plan = [...day("2026-12-03"), ...day("2026-12-04")];
    const plain = scoreItems(input(plan));
    expect(plain.items.map((x) => x.id)).toEqual(["M1", "M2", "M3", "M4", "VARIETY"]);
    expect(plain.items.filter((x) => x.kind === "meal")).toHaveLength(4);
    // Variety is always asked, never settled by code (removal round: no code counting).
    expect(plain.settled).toEqual([]);
    // A change with one meal changed: the ask item names it; still one item a meal, never a per-meal "unasked" item.
    const changed = scoreItems(input(plan, { change: "something lighter at dinner", changes: { "2026-12-03 Dinner": "everyone: Stew A 1 bowl, was 1.5" } }));
    expect(changed.items.map((x) => x.id)).toEqual(["M1", "M2", "M3", "M4", "ASK", "VARIETY"]);
    expect(changed.items.find((x) => x.id === "ASK")!.text).toContain("Stew A 1 bowl, was 1.5");
    expect(changed.items.find((x) => x.id === "M2")!.text).toContain("What changed against the plan before this request: everyone: Stew A 1 bowl, was 1.5");
    for (const x of changed.items) expect(["meal", "ask", "variety", "target"]).toContain(x.kind);
    // A meal item holds every plate of the meal, each dish once with who has it (fix round 2: the plan's dishes said once); a wish
    // once with whose it is; hard rules once, in the family text, never per plate.
    const m1 = changed.items[0]!.text;
    expect(m1).toContain("- Bread: Asha, Ravi");
    expect(m1).toContain("- Side A: Asha, Ravi");
    expect(m1).toContain("Their wishes here: low oil (Asha)");
    expect(m1).not.toContain("vegetarian");
    expect(familyText(input(plan))).toContain("Hard rules:\n- Household: vegetarian");
    expect(familyText(input(plan))).not.toContain("saved dishes");
    // The rubric asks nothing about cooking sessions or effort.
    expect(SCORER_SYSTEM.toLowerCase()).not.toMatch(/session|cook once|effort/);
  });

  it("an empty or leftovers meal is an item too", () => {
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"]), { ...meal("2026-12-03", "Dinner", []), status: "leftovers" as const, dishes: [], plates: [] }];
    const { items } = scoreItems(input(plan));
    expect(items.map((x) => x.id)).toEqual(["M1", "M2", "VARIETY"]);
    expect(items[1]!.text).toContain("Leftovers: no dishes cooked; they eat what is left of the meal before (");
  });
});

describe("who is away", () => {
  it("a person away from a meal by the routine is named as not at it, so no plate is read as missing", () => {
    const away = { ...HOME, routine: { ...HOME.routine, where: [{ id: "w", who: "ravi", meal: "Lunch", weekdays: ["Thu"], where: "out" }] } } as unknown as Household;
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"], ["asha"]), meal("2026-12-03", "Dinner", ["Base", "Stew A"])];
    const { items } = scoreItems(input(plan, { household: away }));
    expect(items[0]!.text).toContain("Not at this meal (eating away, by the family's own routine): Ravi");
    expect(items[0]!.text).not.toContain("- Ravi");
    expect(items[1]!.text).not.toContain("Not at this meal");
  });
});

describe("the answer's shape", () => {
  it("a null quality on a plan item fits the schema (calibration pass 4: a whole answer was refused for it)", () => {
    expect(SCORER_SCHEMA.properties.items.items.properties.quality.type).toEqual(["number", "null"]);
  });
});

describe("a failed scoring call", () => {
  it("is asked once more; failing again, the scoring fails (the loop keeps the plan before); a stop is never asked again", async () => {
    const plan = day("2026-12-03");
    const calls: string[] = [];
    const flaky = (fails: number, code = "invalid_output") => (async (purpose: string, prompt: { user: string }) => {
      calls.push(purpose);
      return calls.length <= fails ? { ok: false, code, message: "no JSON" } : { ok: true, json: answer({ M2: "no base" })(prompt as ModelRequest) };
    }) as never;
    const r = await planScorer(flaky(1))(input(plan));
    expect(calls).toEqual(["score", "score"]);
    expect(r.ok && failingCount(r.json)).toBe(1);
    calls.length = 0;
    expect((await planScorer(flaky(2))(input(plan))).ok).toBe(false);
    expect(calls).toHaveLength(2);
    calls.length = 0;
    expect((await planScorer(flaky(1, "out_of_credits"))(input(plan))).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });
});

describe("verdicts keyed by code's ids", () => {
  const plan = day("2026-12-03");
  const { items } = scoreItems(input(plan));

  it("a reason is read under its id (any case, trimmed); an answer under a made-up name is dropped and logged, never the reason", () => {
    const log: string[] = [];
    const v = readVerdicts({ items: [{ id: " m1 ", fail: true, why: "Asha's plate is fried; she eats low oil", change: "a dry side for Asha" },
      { id: "Asha's plate", fail: true, why: "made up", change: "" }, { id: "M2", fail: false, why: "fine", change: "", quality: 3 }] }, items, (l) => log.push(l));
    expect(v.get("M1")).toMatchObject({ id: "2026-12-03 Lunch", kind: "meal", ok: false, why: "Asha's plate is fried; she eats low oil", change: "a dry side for Asha", meals: ["2026-12-03 Lunch"] });
    expect(v.get("M2")).toMatchObject({ ok: true, quality: 3 });
    expect(v.size).toBe(2);
    expect(log.join("\n")).toContain("unknown id \"Asha's plate\"");
    // The reason and what to change reach revise together.
    expect(failing({ items: [...v.values()] }).get("2026-12-03 Lunch")).toEqual(["Asha's plate is fried; she eats low oil What to change: a dry side for Asha"]);
  });

  it("a missing id is asked once more with only that id; still missing, it passes with a warning", async () => {
    const log: string[] = [];
    const model = fakeModel({ score: [{ items: [{ id: "M1", fail: false, why: "fine", change: "" }] }, { items: [] }] });
    const { askWith } = await import("./ask");
    const r = await planScorer(askWith(model), (l) => log.push(l))(input(plan));
    expect(model.purposes()).toEqual(["score", "score"]);
    expect(idsOf(model.calls[1]!)).toEqual(["M2", "VARIETY"]);
    expect(model.calls[1]!.user).toContain("Your last answer gave no verdict for these ids: M2, VARIETY.");
    expect(r.ok && r.json.items.filter((x) => x.kind === "meal").map((x) => x.ok)).toEqual([true, true]);
    expect(log.join("\n")).toContain("WARNING no verdict for M2");
  });

  it("asked again, a missing verdict counts", async () => {
    const model = fakeModel({ score: [{ items: [{ id: "M1", fail: false, why: "fine", change: "" }] }, answer({ M2: "Ravi's stew goes with bread, not this base" })] });
    const { askWith } = await import("./ask");
    const r = await planScorer(askWith(model))(input(plan));
    expect(r.ok && failingCount(r.json)).toBe(1);
    expect(r.ok && [...failing(r.json).keys()]).toEqual(["2026-12-03 Dinner"]);
  });
});

const ZERO: Numbers = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, fibre_g: 0 } as Numbers;
const dayOf = (who: string, date: string, protein: number, partial = false): DayNumbers => ({ who, date, numbers: { ...ZERO, kcal: 1500, protein_g: protein }, meals: {}, partial });

describe("the target item", () => {
  const target = { id: "t1", nutrient: "protein_g" as const, min: 80, said: { quote: "80 g protein" } };
  const H = { ...HOME, tree: HOME.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n.id === "asha" ? { ...n, targets: [target], portions: ["Bread", "Side A"].map((dish) => ({ dish, count: 1, unit: "katori", by: "model" })) } : n)) } as unknown as Household;

  const scored = async (nowProtein: number, told: string | null, change?: string) => {
    const per: Record<string, number> = { Bread: 10, "Side A": nowProtein - 10 };
    const numbersOf = (dish: string): DishNumbers | null => (dish in per ? { unit: "katori", per: { ...ZERO, protein_g: per[dish]! }, from: "model" } as unknown as DishNumbers : null);
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"])];
    const i = { ...input(plan), household: H, numbersOf, baseDays: [dayOf("asha", "2026-12-03", 60)], told: () => told, ...(change ? { change } : {}) };
    const { items } = scoreItems(i);
    // The fake judge reads code's numbers: a target item fails when the day went down from 60.
    const model = fakeModel({ score: [(req: ModelRequest) => ({ items: idsOf(req).map((id) => ({ id, fail: id.startsWith("T") && items.find((x) => x.id === id)!.text.includes("60 → 45"), why: "per code", change: "more protein back for Asha" })) })] });
    const { askWith } = await import("./ask");
    const r = await planScorer(askWith(model))(i);
    return { item: items.find((x) => x.kind === "target")!, r };
  };

  it("their day went down because of this change: the item gives each day before → now, the scorer fails it, naming the meals to change", async () => {
    const { item, r } = await scored(45, null, "lighter lunch");
    expect(item.text).toContain('T1: Asha: at least 80 g protein a day (their words: "80 g protein").');
    expect(item.text).toContain("Thu 3 Dec 60 → 45 (35 short)");
    expect(item.text).not.toMatch(/mean rule|tenth|sends back/);
    const t = r.ok ? r.json.items.find((x) => x.kind === "target")! : null;
    expect(t).toMatchObject({ ok: false, who: "asha", meals: ["2026-12-03 Lunch"] });
  });

  it("short but told and not lowered: the item says the family was told and passes", async () => {
    const { item, r } = await scored(60, "2026-11-30");
    expect(item.text).toContain("The family was told on");
    // A new plan is judged day by day against the target itself: no before → now.
    expect(item.text).toContain("Thu 3 Dec 60 (20 short)");
    expect(item.text).not.toContain("→");
    expect(r.ok && r.json.items.find((x) => x.kind === "target")!.ok).toBe(true);
  });
});

// Removal round: variety is the scorer's own judgement. Code prints the plan's days once and the family's recent days; it counts no
// repeats and names no staples. A failing variety item may name only meal items: anything else it names is ignored, never sent back.
describe("variety, the scorer's own", () => {
  const plan = [...day("2026-12-03"), ...day("2026-12-04")];
  it("is always an item, on a new plan and on a change, with no code findings in it", () => {
    for (const extra of [{}, { change: "less oil" }]) {
      const { items, settled } = scoreItems(input(plan, extra));
      const v = items.find((x) => x.kind === "variety")!;
      expect(v.text).toContain("VARIETY: the dishes across the plan's days (the plan above) against their recent days");
      expect(v.text).not.toMatch(/Code found|staples|Dish \w+ comes/);
      expect(settled.some((x) => x.kind === "variety")).toBe(false);
    }
  });
  // Follow-up 2 (owner, after eval 5): code lists, from the plan's own days only, each dish at the same meal more than once, as
  // plain facts in the variety item. No staples, no history, no verdict: variety is still always asked.
  it("lists a dish at the same meal more than once with its days; a dish once lists nothing", () => {
    const dates = ["2026-12-03", "2026-12-05", "2026-12-07", "2026-12-09"];
    const p = dates.flatMap((d, n) => [meal(d, "Dinner", ["Stew A", `Side ${n}`]), meal(d, "Lunch", [`Dish ${n}`])]);
    const v = scoreItems(input(p)).items.find((x) => x.kind === "variety")!;
    expect(v.text).toContain("- Stew A: 4 dinners (Thu, Sat, Mon, Wed)");
    expect(v.text).not.toMatch(/Side \d:|Dish \d:/);
    const once = scoreItems(input(dates.map((d, n) => meal(d, "Dinner", [`Stew ${n}`])))).items.find((x) => x.kind === "variety")!;
    expect(once.text).not.toContain(" dinners (");
    expect(scoreItems(input(p)).settled.some((x) => x.kind === "variety")).toBe(false);
  });
  // Fix round 31 (live 24 t5): the asked Mondays had no meal item, so the failing ask could not send them back. The ask alone may
  // name a meal of the plan that has no item, by its day and meal as the plan prints it (or its key); variety and targets may not.
  it("a failing ask may name an asked meal that has no item, by its day and meal; variety still may not", () => {
    const { items } = scoreItems(input(plan, { toScore: plan.slice(2), changeable: plan.slice(2).map((m) => `${m.date} ${m.meal}`), change: "Stew B at both dinners" }));
    const meals = ["M2", "Thu 3 Dec Dinner", "Thu 3 Dec: Lunch", "2026-12-05 Dinner"];
    const got = readVerdicts({ items: [{ id: "ASK", fail: true, why: "Thursday's dinner was left out", change: "add Stew B there", meals }, { id: "VARIETY", fail: true, why: "stew", change: "swap", meals }] }, items, () => {}, plan);
    expect(got.get("ASK")!.meals).toEqual(["2026-12-04 Dinner", "2026-12-03 Dinner", "2026-12-03 Lunch"]);
    expect(got.get("VARIETY")!.meals).toEqual(["2026-12-04 Dinner"]);
    expect(SCORER_SYSTEM.replace(/\s+/g, " ")).toContain("meals (for a failing ask, variety or target item: the ids of the meal items to change; for the ask, also a meal the request named that has no item, by its day and meal)");
  });
  it("names only meal items: a meal that is no item is ignored, and none named sends nothing back", () => {
    const { items } = scoreItems(input(plan, { toScore: plan.slice(2), changeable: plan.slice(2).map((m) => `${m.date} ${m.meal}`) }));
    const got = readVerdicts({ items: [{ id: "VARIETY", fail: true, why: "stew every night", change: "swap", meals: ["M2", "2026-12-03 Dinner"] }] }, items);
    expect(got.get("VARIETY")!.meals).toEqual(["2026-12-04 Dinner"]);
    const none = readVerdicts({ items: [{ id: "VARIETY", fail: true, why: "stew every night", change: "swap", meals: ["2026-12-03 Dinner"] }] }, items);
    expect(none.get("VARIETY")!.meals).toEqual([]);
  });
  it("the prompt prints the plan once, day by day, and the family's recent days", async () => {
    const users: string[] = [];
    const ask = (async (_p: string, prompt: { user: string }) => { users.push(prompt.user); return { ok: true, json: answer()(prompt as ModelRequest) }; }) as never;
    await planScorer(ask)(input(plan, { history: [meal("2026-12-01", "Dinner", ["Base", "Stew B"])] }));
    expect(users[0]).toContain("The plan, day by day (each meal's dishes):\n- Thu 3 Dec: Lunch: Bread, Side A | Dinner: Base, Stew A\n- Fri 4 Dec: Lunch: Bread, Side A | Dinner: Base, Stew A");
    expect(users[0]).toContain("Their recent days (what they ate):\n- Tue 1 Dec Dinner: Base, Stew B");
    expect(users[0].split("Thu 3 Dec: Lunch").length).toBe(2);
  });
});

// Review 2 I1 + I2: a failing ask that names no meal falls back only to the meals the run changed (none: no meal); the plan's meals
// that are no item reach the scorer as context only.
describe("the ask's fallback and the rest of the plan", () => {
  const plan = [...day("2026-12-03"), ...day("2026-12-04")];
  it("a failing ask naming no meal falls back to the changed meals only; with none changed, to no meal", () => {
    const none = scoreItems(input(plan, { change: "eat a bit lighter" }));
    const v = readVerdicts({ items: [{ id: "ASK", fail: true, why: "nothing changed", change: "lighten a meal" }] }, none.items);
    expect(v.get("ASK")).toMatchObject({ kind: "ask", ok: false, meals: [] });
    const one = scoreItems(input(plan, { change: "eat a bit lighter", changes: { "2026-12-04 Dinner": "everyone: Stew A 1 bowl, was 1.5" } }));
    expect(readVerdicts({ items: [{ id: "ASK", fail: true, why: "too small", change: "" }] }, one.items).get("ASK")!.meals).toEqual(["2026-12-04 Dinner"]);
  });
  it("the plan's meals that are no item are listed as context, never as items", async () => {
    const users: string[] = [];
    const ask = (async (_p: string, prompt: { user: string }) => { users.push(prompt.user); return { ok: true, json: answer()(prompt as ModelRequest) }; }) as never;
    await planScorer(ask)(input(plan, { toScore: [plan[3]!], changeable: ["2026-12-04 Dinner"], change: "eat a bit lighter" }));
    expect(users[0]).toContain("- Thu 3 Dec: Lunch: Bread, Side A | Dinner: Base, Stew A");
    expect(idsOf({ user: users[0]! })).toEqual(["M1", "ASK", "VARIETY"]);
  });
});

describe("whole-plan scoring", () => {
  it("a revise round asks only about the meal it changed; the unchanged one keeps its verdict (ruling I2)", async () => {
    const lunch = meal("2026-12-03", "Lunch", ["Bread", "Side B"]);
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [answer({ M1: "Asha's side is fried" }), answer()], revise: [{ meals: [lunch] }] });
    const k = await boot({ model, now: NOW, scorer: "decide" });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: HOME as never }, "test");
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(r.ok).not.toBe(false);
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score"]);
    const scores = model.calls.filter((c) => c.purpose === "score");
    expect(scores.map(idsOf)).toEqual([["M1", "M2", "VARIETY"], ["M1", "VARIETY"]]);
    expect(scores[1]!.user).toContain("- Side B: Asha");
    // The dinner, unchanged, is context in the second scoring, its verdict carried.
    expect(scores[1]!.user).not.toContain("M2: ");
    expect(scores[1]!.user).toContain("Dinner: Base, Stew A");
    // Revise gets the failing item's reason and what to change.
    expect(model.calls[2]!.user).toContain("Asha's side is fried What to change: fix M1");
    expect(k.planner.week.plans.list("2026-12-03", "2026-12-03").find((m) => m.meal === "Lunch")!.dishes).toEqual(["Bread", "Side B"]);
  });

  it("the plan scorer is the default; PLANNER_SCORER picks the other", () => {
    expect(SCORER).toBe("decide");
    expect(scorerOf("")).toBe("decide");
    expect(scorerOf("llm")).toBe("llm");
  });
});

describe("the planner prompt's principles (fix round 3)", () => {
  const base = { household: HOME, today: "2026-12-01", history: [], dishNotes: [], newDishesPerWeek: 2, targets: [{ date: "2026-12-03", meal: "Dinner" }], fixed: day("2026-12-04") };
  it("first-plan variety follows the family's own weeks; an added dish takes the place of part of the plate; a like left out says why", () => {
    const p = planPrompt({ ...base, change: "Ravi likes a new dish" } as never, "plan");
    const all = `${p.system}\n${p.user}`.replace(/\s+/g, " ");
    expect(all).toContain("each meal rotates through its options about as much as this family's own recent weeks do");
    expect(all).toContain("never a cycle of two options at a meal unless their own weeks show one");
    expect(all).toContain("A dish added to a plate takes the place of part of it");
    expect(all).toContain("say in left_out which rule or target that is");
    expect(JSON.stringify(p.schema)).toContain("left_out");
  });
  // Follow-up 3 (owner, after eval 6: the revise could only swap a meal for a new unasked dish): a meal this run changed shows what it
  // was before the request, and the revise may put it back as it was, with the ask in left_out.
  it("a revise may put a meal back as it was before the request, the ask in left_out", () => {
    const r = planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["two bases"], now: meal("2026-12-03", "Dinner", ["Base", "Stew B"]),
      before: "2026-12-03 Dinner: Base, Stew A" }] } as never, "revise");
    expect(r.user).toContain("  now: Base, Stew B");
    expect(r.user).toContain("  before this request: Base, Stew A");
    expect(r.system.replace(/\s+/g, " ")).toContain("A meal to fix that shows what it was before this request may also be put back exactly as it was then, when that answers what failed better than any new dish: what the family asked then goes in left_out with why (it waits for a later plan), never into a new dish nobody asked for.");
  });
  // Live 17 t5 (owner, prompt only): a picked "X in place of Y" added X on top and kept Y. Owner 20 Dec: said plainly, in both the
  // change and the revise prompts; the emphasized line stays last.
  it("one dish asked instead of another is a swap, not both, in the change and the revise prompts", () => {
    const line = "When the family asks for one dish instead of another, they want the swap, not both.";
    const p = planPrompt({ ...base, change: "X at Dinner in place of Y" } as never, "plan");
    const r = planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["two mains"] }] } as never, "revise");
    expect(p.system.replace(/\s+/g, " ")).toContain(line);
    expect(r.system.replace(/\s+/g, " ")).toContain(line);
    expect(p.user.trim().endsWith(PLAN_LAST)).toBe(true);
    expect(r.user.trim().endsWith(REVISE_LAST)).toBe(true);
  });
  it("a revise is told why the last dropped try lost, as plain lines", () => {
    const r = planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["too heavy"] }], dropped: ["- Thu 3 Dec Dinner: still heavy"] } as never, "revise");
    expect(r.user).toContain("Your last try at these meals was dropped");
    expect(r.user).toContain("- Thu 3 Dec Dinner: still heavy");
    expect(planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["too heavy"] }] } as never, "revise").user).not.toContain("was dropped");
  });
});

describe("the planner prompt's last line", () => {
  const base = { household: HOME, today: "2026-12-01", history: [], dishNotes: [], newDishesPerWeek: 2, targets: [{ date: "2026-12-03", meal: "Dinner" }], fixed: day("2026-12-04") };

  it("plan and revise end on the one rule about which meals to change, said nowhere else", () => {
    const plan = planPrompt({ ...base, change: "a little lighter" } as never, "plan");
    const revise = planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["too heavy"] }] } as never, "revise");
    expect(plan.user.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    expect(revise.user.trimEnd().endsWith(REVISE_LAST)).toBe(true);
    for (const p of [plan, revise]) {
      const all = `${p.system}\n${p.user}`;
      expect(all.split("MOST IMPORTANT").length).toBe(2);
      expect(all).not.toContain("Change only the meals this needs");
      expect(all).not.toContain("The other meals are fixed");
    }
  });
});

// Fix round 3 (eval 2 and the controller's rulings): carried verdicts, targets by the day, a change run's variety and ask, a like
// left out with the planner's reason, and the light-meal wish.
describe("fix round 3", () => {
  const plan = [...day("2026-12-03"), ...day("2026-12-04")];

  it("a meal with a carried verdict is no item: never asked, its verdict settled as it was; ids stay the meal's own", async () => {
    const carried = { id: "2026-12-03 Dinner", kind: "meal" as const, ok: false, why: "earlier", change: "x", meals: ["2026-12-03 Dinner"], quality: 1 };
    const i = input(plan, { known: new Map([["2026-12-03 Dinner", carried]]) });
    const { items, settled } = scoreItems(i);
    expect(items.map((x) => x.id)).toEqual(["M1", "M3", "M4", "VARIETY"]);
    expect(settled.find((x) => x.id === "2026-12-03 Dinner")).toEqual(carried);
    const users: string[] = [];
    const ask = (async (_p: string, prompt: { user: string }) => { users.push(prompt.user); return { ok: true, json: answer()(prompt as ModelRequest) }; }) as never;
    const r = await planScorer(ask)(i);
    expect(r.ok && r.json.items.find((x) => x.id === "2026-12-03 Dinner")!.ok).toBe(false);
    // The carried meal is still read as context, in the plan printed once.
    expect(users[0]).toContain("Dinner: Base, Stew A");
  });

  const carbs = { id: "c", nutrient: "carbs_g" as const, max: 150, said: { quote: "doctor said at most 150 g carbs" } };
  const prot = { id: "p", nutrient: "protein_g" as const, min: 80, said: { quote: "80 g protein" } };
  /** Asha's target, one lunch a day: each date's value is its own dish's, one katori. */
  const tItem = (t: object, now: Record<string, number>, before: Record<string, number>, extra: object = {}) => {
    const k = (t as { nutrient: "carbs_g" | "protein_g" }).nutrient;
    const dates = Object.keys(now);
    const h = { ...HOME, tree: HOME.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n.id === "asha"
      ? { ...n, targets: [t], portions: dates.map((d) => ({ dish: `Dish ${d}`, count: 1, unit: "katori", by: "model" })) } : n)) } as unknown as Household;
    const numbersOf = (dish: string): DishNumbers | null => { const d = dish.slice(5); return d in now ? { unit: "katori", per: { ...ZERO, kcal: 500, [k]: now[d]! }, from: "model" } as unknown as DishNumbers : null; };
    const p = dates.map((d) => meal(d, "Lunch", [`Dish ${d}`], ["asha"]));
    const baseDays = Object.entries(before).map(([d, v]) => ({ who: "asha", date: d, numbers: { ...ZERO, kcal: 500, [k]: v }, meals: {}, partial: false }));
    return scoreItems({ ...input(p, extra), household: h, numbersOf, baseDays }).items.find((x) => x.kind === "target")!;
  };

  it("on a new plan a target item judges each day against the target itself, never before → now against itself", () => {
    const days = { "2026-12-03": 165, "2026-12-04": 120 };
    const t = tItem(carbs, days, days);
    expect(t.text).toContain("Thu 3 Dec 165 (15 over the limit, 10%)");
    expect(t.text).toContain("Fri 4 Dec 120 (within)");
    expect(t.text).not.toContain("→");
  });

  it("on a change a target item gives each day before → now in code's numbers, and nothing code concluded", () => {
    const t = tItem(prot, { "2026-12-03": 45 }, { "2026-12-03": 60 }, { change: "something lighter" });
    expect(t.text).toContain("Thu 3 Dec 60 → 45 (35 short)");
    expect(t.text).not.toMatch(/further from|tenth|mean rule|sends back/);
  });

  it("the rubric: a limit over by more than a little, a day lowered by about a tenth, a told minimum, targets in what to change, the light meal", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("about a tenth of the target");
    expect(s).toContain("exceeded by more than about 5% on two or more days, or by more than about 10% on any one");
    expect(s).toContain("never takes a target holder's day further from their target or pushes a day over a limit");
    expect(s).toContain("a light meal is smaller and simpler");
    expect(s).not.toContain("may be left out when no meal fits it");
  });

  it("the ask item gives the planner's reason for a like left out", () => {
    const { items } = scoreItems(input(plan, { change: "Ravi likes pasta", changes: { "2026-12-04 Dinner": "everyone: added Stew B; dropped Stew A" },
      leftOut: [{ what: "pasta", why: "every meal it fits breaks the vegetarian rule" }] }));
    const a = items.find((x) => x.id === "ASK")!.text;
    expect(a).toContain("The planner left out pasta: every meal it fits breaks the vegetarian rule");
  });

});

// Fix round 4 (controller's rulings, 20 Dec): the rubric judges pairing by the family's own cuisine.
describe("fix round 4", () => {
  it("the rubric judges pairing by how the family's own cuisine serves the dish, the same test for every cuisine", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("the same test for every cuisine: a gravy their cuisine eats with rice, served with bread, fails just as a dish eaten with bread fails served with plain rice");
  });
});

describe("fix round 6", () => {
  const per: Record<string, number> = { Bread: 300, "Side A": 400, "Side B": 900 };
  const numbersOf = (dish: string): DishNumbers | null => (dish in per ? { unit: "katori", per: { ...ZERO, kcal: per[dish]! }, from: "model" } as unknown as DishNumbers : null);
  const kcalDay = (who: string, date: string, kcal: number): DayNumbers => ({ who, date, numbers: { ...ZERO, kcal }, meals: {}, partial: false });
  const tracked = (asha: object) => ({ ...HOME, tree: HOME.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } }
    : n.id === "asha" ? { ...n, portions: Object.keys(per).map((dish) => ({ dish, count: 1, unit: "katori", by: "model" })), ...asha } : n)) } as unknown as Household);

  // Removal round: a nutrient wish is judged against the plan before the change, from code's numbers; no per-day line of code's.
  it("the rubric judges a nutrient wish against the plan before this change", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("A wish about a nutrient is judged against the plan before this change: a change that undoes most of what the wish gained is an objection.");
    expect(s).not.toContain("day by day against the plan before this change");
  });

  // Ruling 4: a maximum's lower day is never a miss; an "around" target counts days far under as well as far over.
  it("the target rubric: a lower day on a maximum is never a miss; an around target counts days far under too; the item gives the family's words", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("For an \"at most\" target only days over the limit count: a day under it, or lower than before, is never a miss.");
    expect(s).toContain("For a target the family aims at (their words say about or around a number, or it has both a least and a most), days far under count as well as days far over, on the same scale.");
    const H = tracked({ targets: [{ id: "k", nutrient: "kcal", max: 1800, said: { quote: "around 1800 calories" } }] });
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"])];
    const t = scoreItems({ ...input(plan), household: H, numbersOf, baseDays: [] }).items.find((x) => x.kind === "target")!;
    expect(t.text).toContain('T1: Asha: at most 1800 kcal a day (their words: "around 1800 calories").');
  });

  // Ruling 6 (and its follow-up): the rubric says a meal fails only below the bar (2 of 4) and a broken hard rule is fail at 0; the
  // model's fail flag decides, and a quality that disagrees is only logged.
  it("the fail flag decides: a meal flagged fail at quality 2 stays fail, one passed at 1 stays a pass, each logged", () => {
    const plan = day("2026-12-03");
    const { items } = scoreItems(input(plan));
    const log: string[] = [];
    const got = readVerdicts({ items: [{ id: "M1", fail: true, why: "a bit plain", change: "x", quality: 2 }, { id: "M2", fail: false, why: "fine", change: "", quality: 1 }] }, items, (l) => log.push(l));
    expect(got.get("M1")).toMatchObject({ ok: false, quality: 2, change: "x" });
    expect(got.get("M2")).toMatchObject({ ok: true, quality: 1 });
    expect(log.filter((l) => l.includes("WARNING") && l.includes("the fail flag is kept"))).toHaveLength(2);
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("2 is the bar: a meal fails only below the bar (quality under 2), so a meal at 2 or more is no fail; a broken hard rule is always fail with quality 0");
    expect((SCORER_SCHEMA.properties.items.items.properties.quality as { description?: string }).description).toContain("a meal fails only below 2; a broken hard rule is fail with 0");
  });

  // Ruling 2: a dish added for one person's like goes where the family eats that kind of dish and replaces one of the same role.
  it("the rubric and the plan prompt place a like by the family's own meal pattern, replacing a dish of the same role", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("a dish added for one person's like is at a meal where this family does not eat that kind of dish (their own days and words for that meal show what they eat there), or sits on a plate beside a dish of the same role (two bases, two mains) instead of replacing one;");
    const p = planPrompt({ household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 } as never, "plan").system.replace(/\s+/g, " ");
    expect(p).toContain("A dish liked by one person goes at a meal where this family eats that kind of dish (their own days and words for that meal), and takes the place of a dish of the same role on the plate (a base for a base, a main for a main), never beside it.");
  });
  // Owner, 21 Dec (beta.24): every day, always or daily has to be said; only then a dish they ask for goes on every meal it fits.
  // Otherwise only the meals the request names (beta.25: the next such meal); the ask item fails the spread only when they said it.
  it("a dish asked for goes on every meal only when they say every day, always or daily; else only the meals named", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("A dish they ask to add belongs on every meal it fits only when they said every day, always or daily: then fail the ask when the plan leaves it off some of those meals. Otherwise it belongs only on the meals the request named: never fail the ask because it is not on every meal it could go on. When the ask fails because meals the request named were left out, list those left-out meals under meals, not only the meals that changed, so they can be fixed; name one that has no item below by its day and meal, as the plan above prints them.");
    expect(s).not.toContain("daily target is short: judge it against those days");
    const p = planPrompt({ household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 } as never, "plan").system.replace(/\s+/g, " ");
    expect(p).toContain("A dish the family asks to add or bring in goes on every meal it fits only when they say every day, always or daily. Otherwise it goes only on the meals the request names, never on every meal it could go on.");
  });
});

// Fix round 31 (live 24 t12: Ekta's plate, nobody asked about it, was swapped to meet a saved wish; the ask failed the swap and the
// meal item failed the put-back): the same rule in the scorer and in the plan and revise calls.
describe("a plate this request does not ask about", () => {
  it("fails only for a broken hard rule in the scorer, and stays as it is in the plan and the revise unless a hard rule breaks on it", () => {
    expect(SCORER_SYSTEM.replace(/\s+/g, " ")).toContain("In a change, a plate that is as it was before this request (no change shown for that person at this meal) and that this request does not ask about fails only for a broken hard rule, never for a wish.");
    const rule = "In a change the family asked for, a plate this request does not ask about stays as it is, unless a hard rule breaks on it or a dish asked for at that meal goes on it because the meal is cooked once.";
    const base = { household: HOME, today: "2026-12-01", targets: [], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 };
    for (const purpose of ["plan", "revise"] as const) expect(planPrompt(base as never, purpose).system.replace(/\s+/g, " ")).toContain(rule);
  });
});
