import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { bareKey, onStep, planLoop } from "./loop";
import { portionHolders } from "./nutrition";
import { PLAN_LAST, PLAN_SYSTEM } from "./plan";
import type { Household, PlannedMeal } from "./types";
import type { DishNumbers, NumbersBook } from "./nutrition";

const household = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
  routine: { meals: [{ name: "Lunch", off: [{ weekdays: ["Sun"], how: "eat_out" }] }], where: [], cooks: [], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
} as unknown as Household;

const cooked: PlannedMeal = { date: "2026-12-05", meal: "Lunch", status: "cook", dishes: ["Rajma chawal"], plates: [{ who: "household", dishes: ["Rajma chawal"] }] };

// The simple chat path (owner, 21 Dec 2026; 22 Dec: nothing scores or revises): the plan changes only the meals it is given, once;
// code's findings go to the plan call and, still on the plan after it, to the log only.
describe("the plan cycle: one plan, nothing scores or revises", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Rajma chawal"), meal("2026-12-16", "Dal rice"), meal("2026-12-17", "Aloo paratha")];
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!);
  const wed = [{ date: "2026-12-16", meal: "Lunch" }];
  const base = { household: h, today: "2026-12-14", range, targets: [] as { date: string; meal: string }[], locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2 };
  /** Every meal the prompt lists, as `dish` with its purpose. */
  const answer = (dish: string): Ask => async (purpose, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: [`${dish} ${purpose}`], plates: [{ who: "household", dishes: [`${dish} ${purpose}`] }] })) } as any });

  it("a request lists only the meals it names, with the family's words; a locked meal the model returns is dropped", async () => {
    const prompts: string[] = [], logs: string[] = [];
    const ask: Ask = async (_p, prompt) => {
      prompts.push(prompt.user);
      return { ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Pizza"], plates: [{ who: "household", dishes: ["Pizza"] }] },
        { id: "2026-12-16|Lunch", status: "cook", dishes: ["Paneer bhurji"], plates: [{ who: "household", dishes: ["Paneer bhurji"] }] }] } as any };
    };
    const r = await planLoop(ask, { ...base, change: "paneer on Wednesday", targets: wed, locked: new Set(["2026-12-15 Lunch"]) }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(prompts[0]).toContain('What the family asked now, about the meals listed to plan: "paneer on Wednesday"');
    expect(prompts[0]!.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    expect(ids(prompts[0]!)).toEqual(["2026-12-16|Lunch"]);
    expect(r.changed.map((m) => [m.date, m.dishes[0]])).toEqual([["2026-12-16", "Paneer bhurji"]]);
    expect(r.plan.find((m) => m.date === "2026-12-15")).toEqual(range[0]);
  });

  it("one plan call and nothing after it: no score, no revise, no find; a note-only change is kept as written (I4)", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => {
      asked.push(purpose);
      return { ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Dal rice"], plates: [{ who: "household", dishes: ["Dal rice"], note: "smaller" }] })) } as any };
    };
    const r = await planLoop(ask, { ...base, change: "a bit lighter", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan"]);
    expect(r.trace).toEqual(["plan"]);
    expect(r.plan[1]!.plates[0]!.note).toBe("smaller");
  });

  it("code's findings on the meals as they are reach the plan; those still on the plan after it go to the log only", async () => {
    const prompts: string[] = [], logs: string[] = [];
    const hh = { ...h, tree: [...h.tree, { id: "kid", kind: "person", name: "Kid", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "no-egg", text: "No eggs for Kid", hard: true, meals: [], said: { quote: "no eggs" } }] }] } as unknown as Household;
    const eggy = [range[0]!, meal("2026-12-16", "Egg curry"), range[2]!];
    const ask: Ask = async (_p, prompt) => { prompts.push(prompt.user); return { ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Egg bhurji"], plates: [{ who: "household", dishes: ["Egg bhurji"] }] })) } as any }; };
    const r = await planLoop(ask, { ...base, household: hh, range: eggy, change: "more protein", targets: wed }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    // The egg curry already there is a finding the plan reads; the egg bhurji it planned is one code still finds, logged only.
    expect(prompts[0]).toContain("Findings (automatic observations from code, not rules; they may be wrong or may not matter):");
    expect(prompts[0]).toMatch(/- 2026-12-16 Lunch: .*Egg curry/);
    expect(r.trace).toEqual(["plan"]);
    expect(r.unfixed.some((l) => l.startsWith("2026-12-16 Lunch:") && /Egg bhurji/.test(l))).toBe(true);
    expect(logs.some((l) => /^loop: code still finds after the last round: 2026-12-16 Lunch: .*Egg bhurji/.test(l))).toBe(true);
    expect(r.plan.find((m) => m.date === "2026-12-16")!.dishes).toEqual(["Egg bhurji"]);
  });

  it("a meal the plan was not given stays as the family had it", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push(purpose); return answer("Pulao")(purpose, prompt); };
    const r = await planLoop(ask, { ...base, change: "lighter lunches", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan"]);
    expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
  });

  it("a fresh plan plans every meal it is given", async () => {
    const prompts: string[] = [];
    const ask: Ask = async (purpose, prompt) => { prompts.push(prompt.user); return answer("Pulao")(purpose, prompt); };
    const r = await planLoop(ask, { ...base, range: [], targets: range.map((m) => ({ date: m.date, meal: m.meal })) });
    if (!r.ok) throw new Error("loop failed");
    expect(ids(prompts[0]!)).toEqual(["2026-12-15|Lunch", "2026-12-16|Lunch", "2026-12-17|Lunch"]);
    expect(r.changed.map((m) => m.dishes[0])).toEqual(["Pulao plan", "Pulao plan", "Pulao plan"]);
  });

  it("a failed plan call fails the run; nothing is kept", async () => {
    const ask: Ask = async () => ({ ok: false, code: "unavailable", message: "down" } as any);
    const r = await planLoop(ask, { ...base, change: "x", targets: wed });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error("loop kept a plan");
    expect(r.code).toBe("unavailable");
    expect(r.trace).toEqual(["plan"]);
  });

  it("what the plan leaves out goes out with the result, with the planner's reason", async () => {
    const ask: Ask = async (purpose) => ({ ok: true, json: { meals: [{ id: "2026-12-16|Lunch", status: "cook", dishes: [`Pulao ${purpose}`], plates: [{ who: "household", dishes: [`Pulao ${purpose}`] }] }],
      left_out: [{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }] } as any });
    const r = await planLoop(ask, { ...base, change: "Anay likes pasta", targets: wed });
    if (!r.ok) throw new Error("loop failed");
    expect(r.leftOut).toEqual([{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }]);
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
    it("a day off a target is a finding with the day before this change and when the family was told: to the plan, then the log", async () => {
      const prompts: string[] = [];
      const ask: Ask = async (_p, prompt) => { prompts.push(prompt.user); return { ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Plain rice"], plates: [{ who: "dad", dishes: ["Plain rice"] }] }] } as any }; };
      const r = await planLoop(ask, { ...base, household: fam, range: [dadMeal("2026-12-15", "Dal rice")], change: "lighter lunches",
        targets: [{ date: "2026-12-15", meal: "Lunch" }], numbers: book, told: (who, k) => (who === "dad" && k === "protein_g" ? "2026-12-12" : null) });
      if (!r.ok) throw new Error("loop failed");
      // Before the plan: Dad's 20 g on the dal rice, and the family was told.
      expect(prompts[0]).toMatch(/- 2026-12-15 Lunch: Dad, .*20 g protein of their 60 g a day.*; 20 before this change\. The family was told on .* that this target is not reachable/);
      // After it: 5 g on the plain rice, still a finding, logged only.
      expect(r.unfixed.some((l) => /^2026-12-15 Lunch: Dad, .*5 g protein of their 60 g a day.*; 20 before this change\./.test(l))).toBe(true);
    });
  });

  it("new dishes past the week's allowance are a finding on the meals that brought them, logged only", async () => {
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: [`New ${id.slice(8, 10)}`], plates: [{ who: "household", dishes: [`New ${id.slice(8, 10)}`] }] })),
      new_to_family: ["New 15", "New 16", "New 17"] } as any });
    const r = await planLoop(ask, { ...base, range: [], newDishesPerWeek: 1,
      targets: range.map((m) => ({ date: m.date, meal: m.meal })), familyDishes: ["Rajma chawal"], weekNew: { "2026-12-14": { outside: [], inRange: [] } } });
    if (!r.ok) throw new Error("loop failed");
    expect(r.unfixed.filter((l) => /new dishes this week/.test(l)).map((l) => l.slice(0, l.indexOf(":")))).toEqual(["2026-12-16 Lunch", "2026-12-17 Lunch"]);
    expect(r.trace).toEqual(["plan"]);
  });
});

describe("onStep", () => {
  it("a plan's portions land on their dish's step", () => {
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
    const r = await planLoop(ask, { household, today: "2026-12-04", range: [cooked], targets: [{ date: "2026-12-05", meal: "Lunch" }], locked: new Set(),
      history: [], dishNotes: [], newDishesPerWeek: 1, familyDishes: ["One bowl tomato soup", "One bowl mushroom soup", "Rajma chawal"] });
    if (!r.ok) throw new Error("loop failed");
    const m = r.plan.find((x) => x.date === "2026-12-05")!;
    expect(m.dishes).toEqual(["One bowl tomato soup", "One bowl mushroom soup", "Phulka"]);
    expect(m.plates[0]!.dishes).toEqual(["One bowl tomato soup", "One bowl mushroom soup", "Phulka"]);
    expect(r.newToFamily).not.toEqual(expect.arrayContaining(["Tomato soup", "Mushroom soup"]));
    // And the prompts say a family dish keeps its name, amount words included.
    expect(PLAN_SYSTEM.replace(/\s+/g, " ")).toContain("A dish of the family's own keeps their name for it word for word.");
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
    const ask: Ask = async (_p, prompt) => {
      prompts.push(prompt.user);
      const ids = [...prompt.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
      return { ok: true, json: { meals: ids.map((id) => ({ id, status: "cook", dishes: ["Lauki soup"], plates: [{ who: "household", dishes: ["Lauki soup"] }] })) } as any };
    };
    const r = await planLoop(ask, { household, today: "2026-12-09", range: [thu, fri], targets, locked: new Set(), history: [], dishNotes: [], newDishesPerWeek: 1, asked });
    return { prompts, r };
  };

  it("a later plan of the meal is told it", async () => {
    const { prompts } = await run([{ date: "2026-12-10", meal: "Dinner" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).toContain("family wants: something with paneer");
  });

  // Live 8 Dec: "Navi doesn't eat spinach" became an ask on Thursday that put the paneer ask aside, and the paneer went.
  it("a new ask for the meal is added to it, the later holding where they clash", async () => {
    const both = '"something with paneer", then "No spinach for Navi" (all of these, in the order asked; where two clash, the later one holds)';
    const { prompts } = await run([{ date: "2026-12-10", meal: "Dinner", want: "No spinach for Navi" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).toContain(`family wants: ${both}`);
  });

  it("a meal left as it was is not planned again, and its ask is not told", async () => {
    const { prompts, r } = await run([{ date: "2026-12-11", meal: "Dinner" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).not.toContain("family wants: something with paneer");
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan.find((m) => m.date === "2026-12-10")).toEqual(thu);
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

  // Ruling 2: every tracked person may get a portion row, not only those with a target or an amount wish.
  it("every tracked person is a portion holder when tracking is on", () => {
    const t = { tree: [{ id: "household", kind: "household", nutrition: { on: true } }, { id: "a", kind: "person", needs: [] }, { id: "b", kind: "person", needs: [], targets: [{ nutrient: "protein_g", min: 60 }] }] } as unknown as Household;
    expect(portionHolders(t).map((p) => p.id)).toEqual(["a", "b"]);
    expect(portionHolders({ tree: [{ ...t.tree[0]!, nutrition: { on: false } }, t.tree[1]!] } as unknown as Household)).toEqual([]);
  });
});
