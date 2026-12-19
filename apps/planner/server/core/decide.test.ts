// The plan scorer (decide.ts, 5.7.0-beta.8): one item a meal (never a plate or a cooking session item), the ask and variety for the
// plan, one item a target; every verdict keyed by code's id, a name the model makes up never losing a reason, a missing id asked
// once more and then passed with a warning; the target item from code's day totals and margin; variety from the plan's own days;
// every round scored on the whole plan; and the plan and revise prompts ending on the one rule about which meals to change.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { fakeModel } from "./fakeModel.fixture";
import { familyText, marginOf, planScorer, readVerdicts, scoreItems, SCORER_SCHEMA, SCORER_SYSTEM, targetChecks } from "./decide";
import { staplesOf, varietyFindings } from "./findings";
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
const input = (plan: PlannedMeal[], extra: object = {}) => ({ household: HOME, plan, history: [], toScore: plan, changeable: plan.map((m) => `${m.date} ${m.meal}`), findings: [], ...extra });

/** The ids a scorer prompt asks for (decide.ts scorerPrompt's last line). */
const idsOf = (req: { user: string }) => (/(?:Answer each of these ids exactly once|gave no verdict for these ids): ([^.\n]+)/.exec(req.user)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean);
/** A scorer answer: every id asked passes, but `fail` (by id) fails with its reason. */
const answer = (fail: Record<string, string> = {}) => (req: ModelRequest) => ({ items: idsOf(req).map((id) => fail[id]
  ? { id, fail: true, why: fail[id], change: `fix ${id}`, quality: 1 } : { id, fail: false, why: "fine", change: "", quality: 3 }) });

describe("the items", () => {
  it("one item a meal; no plate, cooking-session or unasked item; the ask only for a change; variety only when code found something", () => {
    const plan = [...day("2026-12-03"), ...day("2026-12-04")];
    const plain = scoreItems(input(plan));
    expect(plain.items.map((x) => x.id)).toEqual(["M1", "M2", "M3", "M4"]);
    expect(plain.items.every((x) => x.kind === "meal")).toBe(true);
    // Variety settles as a pass with nothing to judge.
    expect(plain.settled).toMatchObject([{ kind: "variety", ok: true }]);
    // A change with one meal changed: the ask item names it; still one item a meal, never a per-meal "unasked" item.
    const changed = scoreItems(input(plan, { change: "something lighter at dinner", changes: { "2026-12-03 Dinner": "everyone: Stew A 1 bowl, was 1.5" }, findings: ["Dish Stew A comes 2 times in a week of the plan (2026-12-03 Dinner, 2026-12-04 Dinner)"] }));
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
    expect(items.map((x) => x.id)).toEqual(["M1", "M2"]);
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
    expect(idsOf(model.calls[1]!)).toEqual(["M2"]);
    expect(model.calls[1]!.user).toContain("Your last answer gave no verdict for these ids: M2.");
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

  it("a drop past code's margin (a mean a day of 5% of the target; no single-day rule) is a drop; less is not", () => {
    expect(marginOf(target)).toEqual({ mean: 4 });
    expect(marginOf({ nutrient: "fibre_g", min: 32 })).toEqual({ mean: 1.6 });
    expect(marginOf({ nutrient: "kcal", max: 1600 })).toEqual({ mean: 80 });
    const before = [dayOf("asha", "2026-12-03", 70), dayOf("asha", "2026-12-04", 70)];
    const by = (a: number, b: number) => targetChecks(H, [dayOf("asha", "2026-12-03", a), dayOf("asha", "2026-12-04", b)], before)[0]!;
    expect(by(67, 67).drop).toBe(false);
    expect(by(66, 66).drop).toBe(true);
    // One bad day alone counts only through the mean.
    expect(by(60, 70).drop).toBe(true);
    expect(by(61, 72).drop).toBe(false);
    expect(by(59, 77).drop).toBe(false);
    // A day over the minimum moving down but staying over is no drop: distance from the aim.
    expect(targetChecks(H, [dayOf("asha", "2026-12-03", 85)], [dayOf("asha", "2026-12-03", 100)])[0]!.drop).toBe(false);
  });

  const scored = async (nowProtein: number, told: string | null) => {
    const per: Record<string, number> = { Bread: 10, "Side A": nowProtein - 10 };
    const numbersOf = (dish: string): DishNumbers | null => (dish in per ? { unit: "katori", per: { ...ZERO, protein_g: per[dish]! }, from: "model" } as unknown as DishNumbers : null);
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"])];
    const i = { ...input(plan), household: H, numbersOf, baseDays: [dayOf("asha", "2026-12-03", 60)], told: () => told };
    const { items } = scoreItems(i);
    // The fake judge follows code's margin: a target item fails only when code says it is a drop.
    const model = fakeModel({ score: [(req: ModelRequest) => ({ items: idsOf(req).map((id) => ({ id, fail: id.startsWith("T") && /By it: a drop/.test(items.find((x) => x.id === id)!.text), why: "per code", change: "more protein back for Asha" })) })] });
    const { askWith } = await import("./ask");
    const r = await planScorer(askWith(model))(i);
    return { item: items.find((x) => x.kind === "target")!, r };
  };

  it("their day went down because of this change: the item says so and fails, naming the meals to change", async () => {
    const { item, r } = await scored(45, null);
    expect(item.text).toContain("T1: Asha: at least 80 g protein a day.");
    expect(item.text).toContain("By it: a drop");
    const t = r.ok ? r.json.items.find((x) => x.kind === "target")! : null;
    expect(t).toMatchObject({ ok: false, who: "asha", meals: ["2026-12-03 Lunch"] });
  });

  it("short but told and not lowered: the item says the family was told and passes", async () => {
    const { item, r } = await scored(60, "2026-11-30");
    expect(item.text).toContain("The family was told on");
    expect(item.text).toContain("By it: no drop");
    expect(r.ok && r.json.items.find((x) => x.kind === "target")!.ok).toBe(true);
  });
});

describe("variety findings", () => {
  const hist = (date: string, dishes: string[]) => meal(date, "Dinner", dishes);
  const history = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29", "2026-11-30"].map((d, n) => hist(d, ["Base", n % 2 ? "Stew B" : "Stew C"]));

  it("a staple at its meal is never counted; only the plan's days are counted", () => {
    expect([...staplesOf(history).get("dinner")!]).toEqual(["base"]);
    const plan = ["2026-12-02", "2026-12-03", "2026-12-04"].map((d, n) => hist(d, ["Base", ["Stew A", "Stew D", "Stew E"][n]!]));
    expect(varietyFindings(plan, history)).toEqual([]);
  });

  it("a dish more often than in any recent week of theirs is one line with both counts; as often as they had it is no finding", () => {
    const plan = ["2026-12-02", "2026-12-03", "2026-12-05"].map((d) => hist(d, ["Base", "Stew B"]));
    expect(varietyFindings(plan, history)).toEqual([]);
    const more = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05"].map((d) => hist(d, ["Base", "Stew B"]));
    expect(varietyFindings(more, history)).toEqual(["Dish Stew B comes 4 times in a week of the plan (2026-12-02 Dinner, 2026-12-03 Dinner, 2026-12-04 Dinner, 2026-12-05 Dinner; on back-to-back days); in their recent days at most 3 times in a week."]);
  });

  it("a dish the meal's own words name, or a base or side by the catalog's kind, is a staple: never in a finding (fix round 2)", () => {
    const week = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
    const named = week.map((d) => hist(d, ["Stew G"]));
    expect(varietyFindings(named, history)).toHaveLength(1);
    expect(varietyFindings(named, history, [{ name: "Dinner", usual: "stew g with a side" }])).toEqual([]);
    // A word inside another word names nothing.
    expect(varietyFindings(named, history, [{ name: "Dinner", usual: "stew gx" }])).toHaveLength(1);
    // The catalog's base kinds (their part of a meal is "staple"), by the catalog's data.
    expect(varietyFindings(week.map((d) => hist(d, ["Steamed rice"])), history)).toEqual([]);
    expect(varietyFindings(week.map((d) => hist(d, ["Coconut chutney"])), history)).toEqual([]);
  });

  it("history is read only for a dish right after they just had it", () => {
    const plan = [hist("2026-12-01", ["Base", "Stew B"]), hist("2026-12-02", ["Base", "Stew F"])];
    expect(varietyFindings(plan, history)).toEqual(["Dish Stew B on 2026-12-01 Dinner comes right after they had it on 2026-11-30 Dinner."]);
  });
});

// Review 2 I1 + I2: a failing ask that names no meal falls back only to the meals the run changed (none: no meal, and the loop plans
// again); the plan's meals that are no item reach the scorer as context only.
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
    expect(users[0]).toContain("The rest of the plan (no items here; for variety and what the plan already has):");
    expect(users[0]).toContain("- Thu 3 Dec Lunch: Bread, Side A");
    expect(idsOf({ user: users[0]! })).toEqual(["M1", "ASK"]);
  });
});

describe("whole-plan scoring", () => {
  it("every round is scored on the whole plan: the same meal items each round, the revised meal judged again with the rest", async () => {
    const lunch = meal("2026-12-03", "Lunch", ["Bread", "Side B"]);
    const model = fakeModel({ plan: [{ meals: day("2026-12-03") }], score: [answer({ M1: "Asha's side is fried" }), answer()], revise: [{ meals: [lunch] }] });
    const k = await boot({ model, now: NOW, scorer: "decide" });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: HOME as never }, "test");
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(r.ok).not.toBe(false);
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score"]);
    const scores = model.calls.filter((c) => c.purpose === "score");
    expect(scores.map(idsOf)).toEqual([["M1", "M2"], ["M1", "M2"]]);
    expect(scores[1]!.user).toContain("- Side B: Asha");
    expect(scores[1]!.user).toContain("M2: ");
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
