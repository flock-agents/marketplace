// The plan scorer (decide.ts, 5.7.0-beta.8): one item a meal (never a plate or a cooking session item), the ask and variety for the
// plan, one item a target; every verdict keyed by code's id, a name the model makes up never losing a reason, a missing id asked
// once more and then passed with a warning; the target item from code's day totals and margin; variety from the plan's own days;
// every round scored on the whole plan; and the plan and revise prompts ending on the one rule about which meals to change.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { fakeModel } from "./fakeModel.fixture";
import { familyText, marginOf, planScorer, readVerdicts, scoreItems, SCORER_SCHEMA, SCORER_SYSTEM, targetChecks, targetDistance, targetSendDays, type TargetCheck } from "./decide";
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
  it("one item a meal; no plate, cooking-session or unasked item; the ask only for a change; variety always on a new plan", () => {
    const plan = [...day("2026-12-03"), ...day("2026-12-04")];
    const plain = scoreItems(input(plan));
    expect(plain.items.map((x) => x.id)).toEqual(["M1", "M2", "M3", "M4", "VARIETY"]);
    expect(plain.items.filter((x) => x.kind === "meal")).toHaveLength(4);
    // A new plan's variety is always asked (fix round 6, ruling 3), never settled by code.
    expect(plain.settled).toEqual([]);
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
    expect(item.text).toContain('T1: Asha: at least 80 g protein a day (their words: "80 g protein").');
    expect(item.text).toContain("By it: a drop");
    const t = r.ok ? r.json.items.find((x) => x.kind === "target")! : null;
    expect(t).toMatchObject({ ok: false, who: "asha", meals: ["2026-12-03 Lunch"] });
  });

  it("short but told and not lowered: the item says the family was told and passes", async () => {
    const { item, r } = await scored(60, "2026-11-30");
    expect(item.text).toContain("The family was told on");
    // Fix round 3: a new plan's first version is judged day by day against the target, with no before → now against itself.
    expect(item.text).toContain("Thu 3 Dec 60 (20 short)");
    expect(item.text).not.toContain("→");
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
  it("every round has the same meal items: the revised meal is asked again, the unchanged one keeps its verdict (fix round 3)", async () => {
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
    expect(scores[1]!.user).toContain("- Thu 3 Dec Dinner: Base, Stew A");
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
  it("a plan or revise round is told the rounds tried and dropped", () => {
    const r = planPrompt({ ...base, targets: [{ date: "2026-12-03", meal: "Dinner", why: ["too heavy"] }], tried: ["- Round 1 changed: x. Dropped because: y"] } as never, "revise");
    expect(r.user).toContain("Tried before and dropped");
    expect(r.user).toContain("- Round 1 changed: x. Dropped because: y");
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
    // The carried meal is still read as context.
    expect(users[0]).toContain("- Thu 3 Dec Dinner: Base, Stew A");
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

  it("on a change a target item gives each day before → now, how far it moved and a tenth of the target", () => {
    const t = tItem(prot, { "2026-12-03": 45 }, { "2026-12-03": 60 }, { change: "something lighter" });
    expect(t.text).toContain("Thu 3 Dec 60 → 45 (35 short; 15 further from the target than before)");
    expect(t.text).toContain("A tenth of the target: 8");
  });

  it("the rubric: a limit over by more than a little, a day lowered by about a tenth, a told minimum, targets in what to change, the light meal", () => {
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("about a tenth of the target");
    expect(s).toContain("exceeded by more than about 5% on two or more days, or by more than about 10% on any one");
    expect(s).toContain("never takes a target holder's day further from their target or pushes a day over a limit");
    expect(s).toContain("a light meal is smaller and simpler");
    expect(s).not.toContain("may be left out when no meal fits it");
  });

  it("the ask item marks a change another item asked for, and gives the planner's reason for a like left out", () => {
    const { items } = scoreItems(input(plan, { change: "Ravi likes pasta", changes: { "2026-12-04 Dinner": "everyone: added Stew B; dropped Stew A" },
      askedBy: { "2026-12-04 Dinner": "variety" }, leftOut: [{ what: "pasta", why: "every meal it fits breaks the vegetarian rule" }] }));
    const a = items.find((x) => x.id === "ASK")!.text;
    expect(a).toContain("(changed because the check's variety item asked for it, not for the ask)");
    expect(a).toContain("The planner left out pasta: every meal it fits breaks the vegetarian rule");
  });

  it("a change run's repeats already in the plan before are context in the variety item; with none new, variety is settled", () => {
    const none = scoreItems(input(plan, { change: "x", findings: [], findingsBefore: ["Dish Stew A comes 2 times in a week of the plan (...)"] }));
    expect(none.items.some((x) => x.id === "VARIETY")).toBe(false);
    const some = scoreItems(input(plan, { change: "x", findings: ["Dish Side A comes 2 times"], findingsBefore: ["Dish Stew A comes 2 times"] }));
    const v = some.items.find((x) => x.id === "VARIETY")!.text;
    expect(v).toContain("Already in the plan before this request (context, never a failure now):");
    expect(v).toContain("Dish Stew A comes 2 times");
  });
});

// Fix round 4 (controller's rulings, 20 Dec): a target sends back the days over its limit or noticeably lowered; the tie-break's
// distance; a target item carried while its days are unchanged; variety names only meals of the repeat it cites; the rubric.
describe("fix round 4", () => {
  const check = (t: { min?: number; max?: number }, days: [string, number | null, number | null][]): TargetCheck =>
    ({ who: "ravi", target: { id: "t", nutrient: "carbs_g", ...t } as never, days: days.map(([date, before, now]) => ({ date, before, now })),
      meanBefore: null, meanNow: null, worse: 0, drop: false, told: null });
  it("a target sends back each day over its limit, or a day lowered by a tenth of the target or more", () => {
    expect(targetSendDays(check({ max: 150 }, [["d1", 140, 165], ["d2", 120, 120], ["d3", 160, 151]]))).toEqual(["d1", "d3"]);
    expect(targetSendDays(check({ min: 120 }, [["d1", 100, 80], ["d2", 100, 95], ["d3", null, 60]]))).toEqual(["d1"]);
  });
  it("a target's distance: over a limit or under a minimum, summed over the days", () => {
    expect(targetDistance(check({ max: 150 }, [["d1", 140, 165], ["d2", 120, 120], ["d3", 160, 151]]))).toBe(16);
    expect(targetDistance(check({ min: 100 }, [["d1", null, 80], ["d2", null, 110]]))).toBe(20);
  });
  const TRACKED = { ...HOME, tree: [{ ...HOME.tree[0], nutrition: { on: true } }, HOME.tree[1], { ...HOME.tree[2], targets: [{ id: "p", nutrient: "protein_g", min: 60, said: { quote: "60" } }] }] } as unknown as Household;
  it("a target item whose days are unchanged keeps its verdict, never asked again", () => {
    const plan = day("2026-12-15");
    const was = { id: "ravi:protein_g", kind: "target" as const, ok: false, why: "short", change: "x", meals: [], quality: null, who: "ravi" };
    const asked = scoreItems(input(plan, { household: TRACKED, numbersOf: () => null }));
    expect(asked.items.some((x) => x.kind === "target")).toBe(true);
    const carried = scoreItems(input(plan, { household: TRACKED, numbersOf: () => null, knownTargets: new Map([["ravi:protein_g", was]]) }));
    expect(carried.items.some((x) => x.kind === "target")).toBe(false);
    expect(carried.settled).toContainEqual(was);
  });
  it("the variety item names only meals in the repeat it cites that may change; a carried variety verdict is settled", () => {
    const plan = [meal("2026-12-15", "Lunch", ["Dal"]), meal("2026-12-16", "Lunch", ["Rice"]), meal("2026-12-17", "Lunch", ["Dal"])];
    const f = "Dish Dal comes 2 times in a week of the plan (2026-12-15 Lunch, 2026-12-17 Lunch); not in their recent days.";
    const { items } = scoreItems(input(plan, { change: "we like dal", findings: [f], findingsKept: ["Dish Rice comes 2 times (2026-12-16 Lunch)."] }));
    const v = items.find((x) => x.kind === "variety")!;
    expect(v.text).toContain("Already in the kept plan, among meals this round did not change (context, never a failure now):");
    const got = readVerdicts({ items: [{ id: "VARIETY", fail: true, why: "dal twice", change: "swap", meals: ["M2", "M1"] }] }, items);
    expect(got.get("VARIETY")!.meals).toEqual(["2026-12-15 Lunch"]);
    const kept = { id: "variety", kind: "variety" as const, ok: false, why: "dal", change: "x", meals: ["2026-12-15 Lunch"], quality: null };
    const carried = scoreItems(input(plan, { findings: [f], varietyKnown: kept }));
    expect(carried.items.some((x) => x.kind === "variety")).toBe(false);
    expect(carried.settled).toContainEqual(kept);
  });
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

  // Ruling 1: the wish line compares each day against the plan before the change, never only the week's mean.
  it("a nutrient wish is shown day by day against the plan before this change, and undoing it on one day is an objection", () => {
    const wish = { id: "lighter", text: "eat a bit lighter", meals: [], hard: false, scope: "range", said: { quote: "eat a bit lighter" }, nutrients: ["kcal"], baseline: { kcal: 1400 } };
    const H = tracked({ needs: [wish] });
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"]), meal("2026-12-04", "Lunch", ["Bread", "Side B"])];
    const { items } = scoreItems({ ...input(plan), household: H, numbersOf, baseDays: [kcalDay("asha", "2026-12-03", 700), kcalDay("asha", "2026-12-04", 600)], change: "Ravi likes pasta" });
    const ask = items.find((x) => x.id === "ASK")!.text;
    expect(ask).toContain("day by day, before this change → now: Thu 3 Dec 700 → 700; Fri 4 Dec 600 → 1200");
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("A wish about a nutrient is judged day by day against the plan before this change: a change that undoes most of what the wish gained on any day is an objection, even when the week's mean still looks kept.");
  });

  // Ruling 3: a fresh plan's variety is always asked, over the whole week, with the week as a grid; any changeable meal may be named.
  it("a fresh plan always asks variety (never settled by code), shows the week as a day-by-slot grid, and lets the scorer name any meal that may change", () => {
    const plan = [...day("2026-12-03"), ...day("2026-12-04")];
    const fresh = scoreItems(input(plan));
    const v = fresh.items.find((x) => x.kind === "variety")!;
    expect(v).toBeDefined();
    expect(fresh.settled.some((x) => x.kind === "variety")).toBe(false);
    expect(v.text).toContain("The week, day by day (each meal's dishes):");
    expect(v.text).toContain("- Thu 3 Dec: Lunch: Bread, Side A | Dinner: Base, Stew A");
    expect(v.allowed).toEqual(plan.map((m) => `${m.date} ${m.meal}`));
    const got = readVerdicts({ items: [{ id: "VARIETY", fail: true, why: "stew every night", change: "swap", meals: ["M2", "2026-12-04 Dinner"] }] }, fresh.items);
    expect(got.get("VARIETY")!.meals).toEqual(["2026-12-03 Dinner", "2026-12-04 Dinner"]);
    // A change run with nothing found still settles variety as a pass (the changed-meals-only rule stands).
    const change = scoreItems(input(plan, { change: "less oil" }));
    expect(change.items.some((x) => x.kind === "variety")).toBe(false);
    expect(change.settled).toContainEqual(expect.objectContaining({ kind: "variety", ok: true }));
    const s = SCORER_SYSTEM.replace(/\s+/g, " ");
    expect(s).toContain("On a new plan the whole week is judged in every round");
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

  // Ruling 5: a target's what-to-change names only meals code sends back; code sends back the changeable meals it names too.
  it("a target item lists the meals code sends back; the scorer may add only that person's changeable meals, and code sends those too", async () => {
    const { sendBack } = await import("./decide");
    const H = tracked({ targets: [{ id: "k", nutrient: "kcal", max: 600, said: { quote: "at most 600 calories" } }] });
    const plan = [meal("2026-12-03", "Lunch", ["Bread", "Side A"]), meal("2026-12-04", "Lunch", ["Bread", "Side A"]), meal("2026-12-04", "Dinner", ["Bread"], ["ravi"])];
    const { items } = scoreItems({ ...input(plan), changeable: ["2026-12-03 Lunch", "2026-12-04 Lunch"], household: H, numbersOf, baseDays: [] });
    const t = items.find((x) => x.kind === "target")!;
    expect(t.text).toContain("Meals code sends back if this fails: Thu 3 Dec Lunch (2026-12-03 Lunch), Fri 4 Dec Lunch (2026-12-04 Lunch). What to change names only these meals, or others you list under meals from: 2026-12-03 Lunch, 2026-12-04 Lunch.");
    expect(t.allowed).toEqual(["2026-12-03 Lunch", "2026-12-04 Lunch"]);
    const got = readVerdicts({ items: [{ id: t.id, fail: true, why: "over", change: "lighter lunch", meals: ["2026-12-04 Lunch", "2026-12-04 Dinner"] }] }, items).get(t.id)!;
    expect(got.meals).toEqual(["2026-12-04 Lunch"]);
    expect(got.named).toEqual(["2026-12-04 Lunch"]);
    expect(sendBack(got, ["2026-12-03 Lunch"])).toEqual(["2026-12-03 Lunch", "2026-12-04 Lunch"]);
    expect(sendBack({ ...got, named: [] }, ["2026-12-03 Lunch"])).toEqual(["2026-12-03 Lunch"]);
    expect(sendBack(got, [])).toEqual(["2026-12-04 Lunch"]);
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
});
