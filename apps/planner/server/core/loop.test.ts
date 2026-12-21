import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { bareKey, onStep, planLoop } from "./loop";
import { portionHolders } from "./nutrition";
import { PLAN_LAST, PLAN_SYSTEM } from "./plan";
import type { Scorer, ScoreInput, Scores } from "./score";
import type { Household, PlannedMeal } from "./types";
import type { DishNumbers, NumbersBook } from "./nutrition";

const household = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
  routine: { meals: [{ name: "Lunch", off: [{ weekdays: ["Sun"], how: "eat_out" }] }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
} as unknown as Household;

const cooked: PlannedMeal = { date: "2026-12-05", meal: "Lunch", status: "cook", dishes: ["Rajma chawal"], plates: [{ who: "household", dishes: ["Rajma chawal"] }] };

// The simple chat path (owner, 21 Dec 2026): the plan changes only the meals it is given; code finds and the scorer decides once;
// when anything fails, its meals are revised once and that revise goes out, never scored again.
describe("the plan cycle: one score, one revise", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Rajma chawal"), meal("2026-12-16", "Dal rice"), meal("2026-12-17", "Aloo paratha")];
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!);
  /** A scoring: the meals given fail (by meal key). */
  const scores = (fail: string[]): Scores => ({ items: fail.map((k) => ({ id: k, kind: "meal" as const, ok: false, why: `fails at ${k}`, change: "", meals: [k], quality: 1 })) } as Scores);
  const wed = [{ date: "2026-12-16", meal: "Lunch" }];
  const base = { household: h, today: "2026-12-14", range, targets: [] as { date: string; meal: string }[], locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2 };
  /** Every meal the prompt lists, as `dish` (the revise's with its purpose). */
  const answer = (dish: string): Ask => async (purpose, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: [`${dish} ${purpose}`], plates: [{ who: "household", dishes: [`${dish} ${purpose}`] }] })) } as any });

  it("a request lists only the meals it names, with the family's words; a locked meal the model returns is dropped", async () => {
    const prompts: string[] = [], logs: string[] = [];
    const ask: Ask = async (_p, prompt) => {
      prompts.push(prompt.user);
      return { ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Pizza"], plates: [{ who: "household", dishes: ["Pizza"] }] },
        { id: "2026-12-16|Lunch", status: "cook", dishes: ["Paneer bhurji"], plates: [{ who: "household", dishes: ["Paneer bhurji"] }] }] } as any };
    };
    const r = await planLoop(ask, async () => ({ ok: true, json: scores([]) }), { ...base, change: "paneer on Wednesday", targets: wed, locked: new Set(["2026-12-15 Lunch"]) }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(prompts[0]).toContain('What the family asked now, about the meals listed to plan: "paneer on Wednesday"');
    expect(prompts[0]!.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    expect(ids(prompts[0]!)).toEqual(["2026-12-16|Lunch"]);
    expect(r.changed.map((m) => [m.date, m.dishes[0]])).toEqual([["2026-12-16", "Paneer bhurji"]]);
    expect(r.plan.find((m) => m.date === "2026-12-15")).toEqual(range[0]);
  });

  it("a plan that cannot be scored is kept unscored with a warning, never failing the run, and is never revised", async () => {
    const logs: string[] = [], asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push(purpose); return answer("Pulao")(purpose, prompt); };
    const r = await planLoop(ask, async () => ({ ok: false, code: "invalid_output", message: "no JSON" }), { ...base, change: "something new", targets: wed }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(r.changed.map((m) => m.dishes[0])).toEqual(["Pulao plan"]);
    expect(r.scores.items).toEqual([]);
    expect(asked).toEqual(["plan"]);
    expect(logs.some((l) => /WARNING the plan could not be scored \(invalid_output\)/.test(l))).toBe(true);
  });

  it("a plan already made (an eval's replay) is scored with no plan call; revise: false scores only; a note-only change is kept as written (I4)", async () => {
    const seen: ScoreInput[] = [];
    const asked: string[] = [];
    const ask: Ask = async (p) => { asked.push(p); return { ok: false, code: "unavailable", message: "none" }; };
    const noted = { ...range[1]!, plates: [{ who: "household", dishes: ["Dal rice"], note: "smaller" }] };
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores(["2026-12-16 Lunch"]) }; }, { ...base, change: "a bit lighter", targets: wed, planned: [range[0]!, noted, range[2]!], revise: false });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual([]);
    expect(r.trace).toEqual(["score"]);
    expect(r.plan[1]!.plates[0]!.note).toBe("smaller");
    expect(seen[0]!.changes!["2026-12-16 Lunch"]).toContain('note "smaller" (a note changes no amount)');
  });

  it("code's findings reach the scorer as notes on the meal they name, with what each changed meal changed; the meals judged are the ones given", async () => {
    const seen: ScoreInput[] = [];
    const hh = { ...h, tree: [...h.tree, { id: "kid", kind: "person", name: "Kid", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "no-egg", text: "No eggs for Kid", hard: true, meals: [], said: { quote: "no eggs" } }] }] } as unknown as Household;
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Egg curry"], plates: [{ who: "household", dishes: ["Egg curry"] }] })) } as any });
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, household: hh, change: "more protein", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    const notes = seen[0]!.notes ?? [];
    // A broken hard rule is a note for the scorer, never a verdict of code's: no revise unless the scorer fails the meal.
    expect(notes.some((n) => n.key === "2026-12-16 Lunch" && n.who === "kid" && /Egg curry/.test(n.text))).toBe(true);
    expect(seen[0]!.changes).toEqual({ "2026-12-16 Lunch": "Kid: added Egg curry; dropped Dal rice" });
    expect(seen[0]!.toScore.map((m) => m.date)).toEqual(["2026-12-16"]);
    expect(seen[0]!.changeable).toEqual(["2026-12-16 Lunch"]);
    expect(seen[0]!.plan.map((m) => m.date)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(seen[0]!.change).toBe("more protein");
    expect(r.trace).toEqual(["plan", "score"]);
    expect(r.unfixed.some((l) => l.startsWith("2026-12-16 Lunch:"))).toBe(true);
  });

  it("one score; the failing meals given are revised once with their reasons, and that revise goes out unscored", async () => {
    const asked: { purpose: string; ids: string[]; user: string }[] = [], logs: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push({ purpose, ids: ids(prompt.user), user: prompt.user }); return answer("Pulao")(purpose, prompt); };
    let scored = 0;
    const scorer: Scorer = async () => { scored++; return { ok: true, json: scores(["2026-12-16 Lunch"]) }; };
    const r = await planLoop(ask, scorer, { ...base, change: "lighter lunches", targets: [...wed, { date: "2026-12-17", meal: "Lunch" }] }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(scored).toBe(1);
    expect(asked.map((x) => x.purpose)).toEqual(["plan", "revise"]);
    const revise = asked[1]!;
    expect(revise.ids).toEqual(["2026-12-16|Lunch"]);
    expect(revise.user).toContain("failed because: fails at 2026-12-16 Lunch");
    expect(r.trace).toEqual(["plan", "score", "revise"]);
    expect(r.plan.find((m) => m.date === "2026-12-16")!.dishes).toEqual(["Pulao revise"]);
    expect(r.plan.find((m) => m.date === "2026-12-17")!.dishes).toEqual(["Pulao plan"]);
    expect(r.revised).toEqual(["2026-12-16 Lunch"]);
  });

  it("a failing meal the plan was not given is never revised; it stays as the family had it", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push(purpose); return answer("Pulao")(purpose, prompt); };
    const r = await planLoop(ask, async () => ({ ok: true, json: scores(["2026-12-17 Lunch"]) }), { ...base, change: "lighter lunches", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan"]);
    expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
  });

  it("a fresh plan judges every meal it plans", async () => {
    const seen: ScoreInput[] = [];
    const r = await planLoop(answer("Pulao"), async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, range: [], targets: range.map((m) => ({ date: m.date, meal: m.meal })) });
    if (!r.ok) throw new Error("loop failed");
    expect(seen[0]!.toScore.map((m) => m.date)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
  });

  it("a failed revise call keeps the plan as it was scored", async () => {
    const ask: Ask = async (purpose, prompt) => (purpose === "revise" ? { ok: false, code: "unavailable", message: "down" } as any : answer("Pulao")(purpose, prompt));
    const r = await planLoop(ask, async () => ({ ok: true, json: scores(["2026-12-16 Lunch"]) }), { ...base, change: "x", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan.find((m) => m.date === "2026-12-16")!.dishes).toEqual(["Pulao plan"]);
    expect(r.revised).toEqual([]);
  });

  it("what the plan leaves out goes to the scorer with the planner's reason, and out with the result; after a revise, only the revise's", async () => {
    const run = async (reviseLeaves: boolean) => {
      const seen: ScoreInput[] = [];
      const ask: Ask = async (purpose) => ({ ok: true, json: { meals: [{ id: "2026-12-16|Lunch", status: "cook", dishes: [`Pulao ${purpose}`], plates: [{ who: "household", dishes: [`Pulao ${purpose}`] }] }],
        left_out: purpose === "plan" ? [{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }] : reviseLeaves ? [{ what: "noodles", why: "every meal it could go in would break the vegetarian rule" }] : [] } as any });
      const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores(["2026-12-16 Lunch"]) }; }, { ...base, change: "Anay likes pasta", targets: wed });
      if (!r.ok) throw new Error("loop failed");
      expect(seen[0]!.leftOut).toEqual([{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }]);
      return r.leftOut;
    };
    expect(await run(true)).toEqual([{ what: "noodles", why: "every meal it could go in would break the vegetarian rule" }]);
    // Eval 8: a revise that leaves nothing out goes out with no left_out; the first plan's never says "couldn't" beside its trims.
    expect(await run(false)).toEqual([]);
  });

  describe("targets as findings", () => {
    const fam = {
      tree: [
        { id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true }, nutrition: { on: true } },
        { id: "dad", kind: "person", name: "Dad", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true },
          targets: [{ id: "protein", nutrient: "protein_g", min: 60, said: { quote: "Dad needs 60 g protein" } }], portions: [{ dish: "Plain rice", count: 1, by: "model" }, { dish: "Dal rice", count: 1, by: "model" }] },
      ],
      routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
    } as unknown as Household;
    const per = (p: number) => ({ kcal: 300, protein_g: p, carbs_g: 40, fat_g: 5, fibre_g: 3 });
    const book: NumbersBook = { of: (d) => ({ "plain rice": { unit: "katori", per: per(5), from: "model", ingredients: [] }, "dal rice": { unit: "katori", per: per(20), from: "model", ingredients: [] } } as Record<string, DishNumbers>)[d.toLowerCase()] ?? null, keep: () => {} };
    const dadMeal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "dad", dishes: [dish] }] });
    it("a target goes to the scorer as the days before this change and when the family was told, never as a note", async () => {
      const seen: ScoreInput[] = [];
      const ask: Ask = async () => ({ ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Plain rice"], plates: [{ who: "dad", dishes: ["Plain rice"] }] }] } as any });
      const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, household: fam, range: [dadMeal("2026-12-15", "Dal rice")], change: "lighter lunches",
        targets: [{ date: "2026-12-15", meal: "Lunch" }], numbers: book, told: (who, k) => (who === "dad" && k === "protein_g" ? "2026-12-12" : null) });
      if (!r.ok) throw new Error("loop failed");
      expect((seen[0]!.notes ?? []).some((n) => n.who === "dad")).toBe(false);
      expect(seen[0]!.baseDays!.find((d) => d.who === "dad" && d.date === "2026-12-15")!.numbers.protein_g).toBe(20);
      expect(seen[0]!.told!("dad", "protein_g")).toBe("2026-12-12");
    });
  });

  it("new dishes past the week's allowance are a finding on the meals that brought them, never a revise of code's own", async () => {
    const seen: ScoreInput[] = [];
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: [`New ${id.slice(8, 10)}`], plates: [{ who: "household", dishes: [`New ${id.slice(8, 10)}`] }] })),
      new_to_family: ["New 15", "New 16", "New 17"] } as any });
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, range: [], newDishesPerWeek: 1,
      targets: range.map((m) => ({ date: m.date, meal: m.meal })), familyDishes: ["Rajma chawal"], weekNew: { "2026-12-14": { outside: [], inRange: [] } } });
    if (!r.ok) throw new Error("loop failed");
    const notes = (seen[0]!.notes ?? []).filter((n) => /new dishes this week/.test(n.text));
    expect(notes.map((n) => n.key)).toEqual(["2026-12-16 Lunch", "2026-12-17 Lunch"]);
    expect(r.trace).toEqual(["plan", "score"]);
  });
});

describe("onStep", () => {
  it("a revise's portions land on their dish's step", () => {
    const h = {
      tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true }, nutrition: { on: true } },
        { id: "dad", kind: "person", name: "Dad", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, targets: [{ id: "p", nutrient: "protein_g", min: 60, said: { quote: "60" } }],
          portions: [{ dish: "Plain rice", count: 1, by: "model" }, { dish: "Paneer curry", count: 1, by: "model" }] }],
      routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
    } as unknown as Household;
    const m = { date: "2026-12-15", meal: "Lunch", status: "cook", dishes: ["Plain rice", "Paneer curry"], plates: [{ who: "dad", dishes: ["Plain rice", "Paneer curry"] }] } as unknown as PlannedMeal;
    const nb = (d: string): DishNumbers | null => ({ unit: "katori", per: { kcal: 300, protein_g: 10, carbs_g: 40, fat_g: 5, fibre_g: 3 }, from: "model", ingredients: [] } as unknown as DishNumbers);
    // 0.9 of a katori, against 1 now: the nearest step is the count now, so one step down (live run 14: shown as "1").
    const step = (count: number, dish = "Plain rice") => onStep({ ...m, portions: [{ who: "dad", dish, count }] }, h, nb).portions![0]!.count;
    expect(step(0.9)).toBe(0.75);
    expect(step(0.6)).toBe(0.5);
    expect(step(1.1, "Paneer curry")).toBe(1.25);
    expect(step(0.1)).toBe(0.25);
    expect(step(0.75)).toBe(0.75);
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
    const pass: Scorer = async () => ({ ok: true, json: { items: [] } as Scores });
    const r = await planLoop(ask, pass, { household, today: "2026-12-04", range: [cooked], targets: [{ date: "2026-12-05", meal: "Lunch" }], locked: new Set(),
      history: [], dishNotes: [], newDishesPerWeek: 1, familyDishes: ["One bowl tomato soup", "One bowl mushroom soup", "Rajma chawal"] });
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
    const scorer: Scorer = async (i) => { wants.push({ ...i.wants }); return { ok: true, json: { items: [] } as Scores }; };
    const r = await planLoop(ask, scorer, { household, today: "2026-12-09", range: [thu, fri], targets, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, asked });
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


// Fix round 4 (controller's rulings, 20 Dec), as the simple path keeps it (owner, 21 Dec).
describe("fix round 4", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Rajma chawal"), meal("2026-12-16", "Dal rice"), meal("2026-12-17", "Aloo paratha")];
  const base = { household: h, today: "2026-12-14", range, locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2 };
  const v = (kind: string, id: string, ok: boolean, extra: object = {}) => ({ id, kind, ok, why: ok ? "fine" : `fails ${id}`, change: ok ? "" : `fix ${id}`, meals: [], quality: null, ...extra });
  const lunch = (date: string, dish: string) => ({ id: `${date}|Lunch`, status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });

  // An ask that fails naming meals revises only the ones the plan was given, with the ask's why and what to change; a meal it names
  // that the request did not name stays as it is (owner, 21 Dec: code never adds meals to a change).
  it("a failing ask revises only the meals given that it names, with its why; never a meal the request did not name", async () => {
    const asked: { purpose: string; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push({ purpose, user: prompt.user }); return { ok: true, json: { meals: [lunch("2026-12-15", asked.length === 1 ? "Pasta" : "Pasta bake")] } as any }; };
    const scorer: Scorer = async () => ({ ok: true, json: { items: [v("ask", "ask", false, { why: "pasta stacked on the plate", change: "put pasta in place of the rice", meals: ["2026-12-15 Lunch", "2026-12-17 Lunch"] })] } as Scores });
    const r = await planLoop(ask, scorer, { ...base, change: "Anay likes pasta", targets: [{ date: "2026-12-15", meal: "Lunch" }] });
    if (!r.ok) throw new Error("loop failed");
    expect(asked.map((x) => x.purpose)).toEqual(["plan", "revise"]);
    expect(asked[1]!.user).toContain("the change asked: pasta stacked on the plate What to change: put pasta in place of the rice");
    expect(asked[1]!.user).not.toContain("- 2026-12-17|Lunch");
    expect(r.plan.find((m) => m.date === "2026-12-15")!.dishes).toEqual(["Pasta bake"]);
    expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
  });

  // Live 27 t5 (owner, 21 Dec): "a protein-rich dish or snack every day" changed nothing, and the ask failed naming only the dinners.
  // The ask is about the whole request: every meal it named goes back to the revise; a meal it did not name never does.
  it("a failing ask that names only the dinners sends every meal the request named to the revise", async () => {
    const h3 = { ...h, routine: { ...h.routine, meals: [{ name: "Breakfast" }, { name: "Lunch" }, { name: "Dinner" }] } } as unknown as Household;
    const at = (date: string, slot: string, dish: string): PlannedMeal => ({ date, meal: slot, status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
    const day = (date: string) => [at(date, "Breakfast", "Poha"), at(date, "Lunch", "Dal rice"), at(date, "Dinner", "Phulka sabzi")];
    const range3 = [...day("2026-12-15"), ...day("2026-12-16"), ...day("2026-12-17")];
    const named = range3.filter((m) => m.date !== "2026-12-17").map((m) => ({ date: m.date, meal: m.meal }));
    const listed = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!).sort();
    const asked: { purpose: string; ids: string[]; user: string }[] = [];
    // The plan changes nothing; the revise returns each meal it is given as it was.
    const ask: Ask = async (purpose, prompt) => { asked.push({ purpose, ids: listed(prompt.user), user: prompt.user }); return { ok: true, json: { meals: [] } as any }; };
    const scorer: Scorer = async () => ({ ok: true, json: { items: [
      v("ask", "ask", false, { why: "no meal changed", change: "add a protein-rich dish or snack each day", meals: ["2026-12-15 Dinner", "2026-12-16 Dinner"] }),
      v("variety", "variety", false, { why: "poha twice", change: "vary a breakfast", meals: ["2026-12-17 Breakfast"] }),
    ] } as Scores });
    await planLoop(ask, scorer, { ...base, household: h3, range: range3, change: "a protein-rich dish or snack every day", targets: named, planned: range3 });
    const revise = asked.find((x) => x.purpose === "revise")!;
    expect(revise.ids).toEqual(named.map((t) => `${t.date}|${t.meal}`).sort());
    expect(revise.user).toContain("the change asked: no meal changed What to change: add a protein-rich dish or snack each day");
    expect(revise.ids).not.toContain("2026-12-17|Breakfast");
  });

  // Ruling 2: every tracked person may get a portion row, not only those with a target or an amount wish.
  it("every tracked person is a portion holder when tracking is on", () => {
    const t = { tree: [{ id: "household", kind: "household", nutrition: { on: true } }, { id: "a", kind: "person", needs: [] }, { id: "b", kind: "person", needs: [], targets: [{ nutrient: "protein_g", min: 60 }] }] } as unknown as Household;
    expect(portionHolders(t).map((p) => p.id)).toEqual(["a", "b"]);
    expect(portionHolders({ tree: [{ ...t.tree[0]!, nutrition: { on: false } }, t.tree[1]!] } as unknown as Household)).toEqual([]);
  });
});

// Fix b5 (owner, 21 Dec; step 8b): when the scorer fails a plan because the options ran out and says what is missing, dishes are
// found for it once, before the one revise: one call names them, code reads their numbers, leaves out any a hard rule keeps off,
// keeps the rest as suggestions and gives them to the revise with their numbers.
describe("dishes found for what a failed plan is missing", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } },
      { id: "kid", kind: "person", name: "Kid", parent: "household", about: [], said: [], presence: { usuallyHome: true },
        needs: [{ id: "no-egg", text: "No eggs for Kid", hard: true, meals: [], said: { quote: "no eggs" } }] },
      { id: "mom", kind: "person", name: "Mom", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch", usual: "rice and dal" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Dal rice"), meal("2026-12-16", "Dal rice")];
  const base = { household: h, today: "2026-12-14", range, locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2,
    change: "more protein at lunch", targets: range.map((m) => ({ date: m.date, meal: m.meal })) };
  const listed = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!);
  // One ingredient a dish, 100 g, whose values per 100 g are the dish's: the numbers read sums them exactly.
  const values: Record<string, { kcal: number; protein_g: number; carbs_g: number; fat_g: number; fibre_g: number }> = {
    "moong dal": { kcal: 120, protein_g: 8, carbs_g: 15, fat_g: 3, fibre_g: 2 }, paneer: { kcal: 250, protein_g: 12, carbs_g: 20, fat_g: 14, fibre_g: 2 } };
  const store = { get: (names: readonly string[]) => new Map(names.filter((n) => values[n]).map((n) => [n, { name: n, per: values[n]!, source: "test", at: "" }])), put: () => {} };
  const numbers: NumbersBook = { of: () => null, keep: () => {}, ingredients: { store } };
  const found = [{ dish: "Moong dal chilla", meal: "Lunch", contains: ["moong dal"] }, { dish: "Egg bhurji", meal: "Lunch", contains: ["egg", "onion"] },
    { dish: "Shakshuka", meal: "Lunch", contains: ["egg", "tomato"] }, { dish: "Paneer paratha", meal: "Lunch", contains: ["paneer", "wheat flour"] }, { dish: "Dal rice", meal: "Lunch", contains: [] }];
  const ingredient: Record<string, string> = { "Moong dal chilla": "moong dal", "Paneer paratha": "paneer" };
  const run = async (scores: Scores) => {
    const asked: { purpose: string; user: string }[] = [], kept: string[][] = [];
    const ask: Ask = async (purpose, prompt) => {
      asked.push({ purpose, user: prompt.user });
      if (purpose === "find") return { ok: true, json: { dishes: found } as any };
      if (purpose === "numbers") {
        const dishes = JSON.parse(/Dishes \(JSON\):\n(.+)/.exec(prompt.user)![1]!) as string[];
        return { ok: true, json: { dishes: dishes.map((dish) => ({ dish, knows: true, unit: "piece", weight_g: 100, ingredients: [{ name: ingredient[dish] ?? "moong dal", grams: 100 }], man: 2 })) } as any };
      }
      return { ok: true, json: { meals: listed(prompt.user).map((id) => ({ id, status: "cook", dishes: [`Pulao ${purpose}`], plates: [{ who: "household", dishes: [`Pulao ${purpose}`] }] })) } as any };
    };
    const r = await planLoop(ask, async () => ({ ok: true, json: scores }), { ...base, numbers, keepFound: (f) => kept.push(f.map((x) => x.dish)) });
    if (!r.ok) throw new Error("loop failed");
    return { r, asked, kept };
  };
  const failing = (missing?: string): Scores => ({ items: [{ id: "2026-12-15 Lunch", kind: "meal", ok: false, why: "no protein dish", change: "a protein-rich lunch", meals: ["2026-12-15 Lunch"], quality: 1 }],
    ...(missing ? { missing } : {}) });

  it("the scorer's words go to one find call; a dish a hard rule keeps off is left out; the rest are kept and reach the revise with their numbers", async () => {
    const { r, asked, kept } = await run(failing("protein-rich lunches for Kid, without eggs"));
    expect(r.trace).toEqual(["plan", "score", "find", "revise"]);
    const find = asked.find((x) => x.purpose === "find")!;
    expect(find.user).toContain("What the plan is missing: protein-rich lunches for Kid, without eggs");
    expect(find.user).toContain("Hard rules:\n- Kid: No eggs for Kid");
    expect(find.user).toContain("Meals: Lunch.");
    expect(asked.filter((x) => x.purpose === "find")).toHaveLength(1);
    // Egg bhurji by its name, Shakshuka by what it contains; Dal rice is theirs already.
    expect(kept).toEqual([["Moong dal chilla", "Paneer paratha"]]);
    expect(r.found!.map((f) => f.dish)).toEqual(["Moong dal chilla", "Paneer paratha"]);
    const revise = asked.find((x) => x.purpose === "revise")!.user;
    expect(revise).toContain("Dishes found for what the plan is missing, new to this family (they count against the week's new dishes, about 2, except what the family asked for), with the numbers of one serving:");
    expect(revise).toContain("- Moong dal chilla (Lunch; one piece: 120 kcal, 8 g protein, 15 g carbs, 3 g fat, 2 g fibre)");
    expect(revise).toContain("- Paneer paratha (Lunch; one piece: 250 kcal, 12 g protein, 20 g carbs, 14 g fat, 2 g fibre)");
    expect(revise).not.toContain("Egg bhurji");
  });

  it("no find without the scorer's missing, or when nothing given fails (no revise)", async () => {
    const none = await run(failing());
    expect(none.r.trace).toEqual(["plan", "score", "revise"]);
    expect(none.asked.find((x) => x.purpose === "revise")!.user).not.toContain("Dishes found");
    const notGiven = await run({ items: [{ id: "2026-12-20 Lunch", kind: "meal", ok: false, why: "x", change: "y", meals: ["2026-12-20 Lunch"], quality: 1 }], missing: "more dishes" });
    expect(notGiven.r.trace).toEqual(["plan", "score"]);
    expect(notGiven.kept).toEqual([]);
  });
});
