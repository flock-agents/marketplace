import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { bareKey, failingItems, keepCandidate, MAX_REVISE_ROUNDS, maxRounds, onStep, planLoop } from "./loop";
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

// The slim cycle (owner, 20 Dec): the plan sees the whole plan with the change and returns only what it changes; code finds and
// the scorer decides; the round with fewer failing scorer items is kept (a tie, the higher total); at most MAX_REVISE_ROUNDS.
describe("the slim plan cycle", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Rajma chawal"), meal("2026-12-16", "Dal rice"), meal("2026-12-17", "Aloo paratha")];
  const ids = (user: string) => [...user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]!);
  /** A scoring: the plates given fail (by meal key), with a total moved by `score`. */
  const scores = (fail: string[], score = 8): Scores => ({ items: [{ id: "quality", kind: "meal", ok: true, why: "", change: "", meals: [], quality: score / 2.5 },
    ...fail.map((k, n) => ({ id: k, kind: "meal" as const, ok: false, why: `fails at ${k}`, change: "", meals: [k], quality: null }))] } as Scores);
  const base = { household: h, today: "2026-12-14", range, targets: [] as { date: string; meal: string }[], locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2, changedNeeds: null };

  it("with a change, every unlocked meal is listed as one the plan may change; it returns only the one it changes, and a locked meal it returns is dropped", async () => {
    const prompts: string[] = [], logs: string[] = [];
    const ask: Ask = async (_p, prompt) => {
      prompts.push(prompt.user);
      // The model changes Wednesday and (wrongly) the locked Monday.
      return { ok: true, json: { meals: [{ id: "2026-12-16|Lunch", status: "cook", dishes: ["Paneer bhurji"], plates: [{ who: "household", dishes: ["Paneer bhurji"] }] }] } as any };
    };
    const pass: Scorer = async () => ({ ok: true, json: scores([]) });
    const r = await planLoop(ask, pass, { ...base, change: "we like paneer bhurji", locked: new Set(["2026-12-15 Lunch"]) }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(prompts[0]).toContain('What the family asked now: "we like paneer bhurji"');
    expect(prompts[0]!.trimEnd().endsWith(PLAN_LAST)).toBe(true);
    // Listed: the two unlocked meals, with what they are now; never the locked one.
    expect(ids(prompts[0]!)).toEqual(["2026-12-16|Lunch", "2026-12-17|Lunch"]);
    expect(r.changed.map((m) => [m.date, m.dishes[0]])).toEqual([["2026-12-16", "Paneer bhurji"]]);
    expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
  });

  it("a first plan that cannot be scored is kept unscored with a warning, never failing the run; a revise round that cannot be scored is dropped", async () => {
    const logs: string[] = [];
    const ask: Ask = async () => ({ ok: true, json: { meals: [{ id: "2026-12-16|Lunch", status: "cook", dishes: ["Paneer bhurji"], plates: [{ who: "household", dishes: ["Paneer bhurji"] }] }] } as any });
    const down: Scorer = async () => ({ ok: false, code: "invalid_output", message: "no JSON" });
    const r = await planLoop(ask, down, { ...base, change: "we like paneer bhurji" }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(r.changed.map((m) => m.dishes[0])).toEqual(["Paneer bhurji"]);
    expect(r.scores.items).toEqual([]);
    expect(logs.some((l) => /WARNING the first plan could not be scored \(invalid_output\)/.test(l))).toBe(true);
    // Round 0 fails one meal; the revise round's scoring fails: its plan is dropped, round 0's stays.
    let n = 0;
    const once: Scorer = async () => (n++ === 0 ? { ok: true, json: scores(["2026-12-16 Lunch"]) } : { ok: false, code: "unavailable", message: "cap" });
    const kept = await planLoop(ask, once, { ...base, change: "we like paneer bhurji", maxRounds: 1 }, (l) => logs.push(l));
    if (!kept.ok) throw new Error("loop failed");
    expect(kept.rounds[1]).toEqual(kept.rounds[0]);
    expect(logs.some((l) => /round 1 could not be scored \(unavailable\): its plan dropped/.test(l))).toBe(true);
  });

  it("a plan already made (an eval's replay) is scored as the first plan with no plan call; a note-only change is kept as written (I4)", async () => {
    const seen: ScoreInput[] = [];
    const asked: string[] = [];
    const ask: Ask = async (p) => { asked.push(p); return { ok: false, code: "unavailable", message: "none" }; };
    const noted = { ...range[1]!, plates: [{ who: "household", dishes: ["Dal rice"], note: "smaller" }] };
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, change: "a bit lighter", planned: [range[0]!, noted, range[2]!], maxRounds: 0 });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual([]);
    expect(r.trace).toEqual(["score"]);
    // Review 2 I4: a note that is the plate's only change stays; the scorer reads that a note changes no amount.
    expect(r.plan[1]!.plates[0]!.note).toBe("smaller");
    expect(seen[0]!.changes!["2026-12-16 Lunch"]).toContain('note "smaller" (a note changes no amount)');
    expect((seen[0]!.notes ?? []).some((n) => /no portion row/.test(n.text))).toBe(false);
  });

  it("a locked meal the model returns anyway is dropped and logged", async () => {
    const logs: string[] = [];
    // A must-plan meal on a locked day: the plan answers it, code drops it.
    const ask: Ask = async () => ({ ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Pizza"], plates: [{ who: "household", dishes: ["Pizza"] }] },
      { id: "2026-12-16|Lunch", status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] }] } as any });
    const r = await planLoop(ask, async () => ({ ok: true, json: scores([]) }), { ...base, change: "something new", targets: [{ date: "2026-12-15", meal: "Lunch" }, { date: "2026-12-16", meal: "Lunch" }],
      locked: new Set(["2026-12-15 Lunch"]) }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    expect(r.plan.find((m) => m.date === "2026-12-15")).toEqual(range[0]);
    expect(r.plan.find((m) => m.date === "2026-12-16")!.dishes).toEqual(["Pulao"]);
  });

  it("code's findings reach the scorer on the meal they name, with what each changed meal changed against the plan before", async () => {
    const seen: ScoreInput[] = [];
    const hh = { ...h, tree: [...h.tree, { id: "kid", kind: "person", name: "Kid", parent: "household", about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "no-egg", text: "No eggs for Kid", hard: true, meals: [], said: { quote: "no eggs" } }] }] } as unknown as Household;
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).filter((id) => id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: ["Egg curry"], plates: [{ who: "household", dishes: ["Egg curry"] }] })) } as any });
    const scorer: Scorer = async (i) => { seen.push(i); return { ok: true, json: scores([]) }; };
    const r = await planLoop(ask, scorer, { ...base, household: hh, change: "more protein" });
    if (!r.ok) throw new Error("loop failed");
    const notes = seen[0]!.notes ?? [];
    expect(notes.some((n) => n.key === "2026-12-16 Lunch" && n.who === "kid" && /Egg curry/.test(n.text))).toBe(true);
    // What changed, against the plan before the request.
    expect(seen[0]!.changes).toEqual({ "2026-12-16 Lunch": "Kid: added Egg curry; dropped Dal rice" });
    // Review 2 I2: in a change run only the meals the run changed are meal items; the rest is the scorer's context.
    expect(seen[0]!.toScore.map((m) => m.date)).toEqual(["2026-12-16"]);
    expect(seen[0]!.changeable).toEqual(["2026-12-16 Lunch"]);
    expect(seen[0]!.plan.map((m) => m.date)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
    expect(seen[0]!.change).toBe("more protein");
    // Code fails nothing itself: no failing scorer item, no revise; the finding is only logged as left.
    expect(r.trace).toEqual(["plan", "score"]);
    expect(r.unfixed.some((l) => l.startsWith("2026-12-16 Lunch:"))).toBe(true);
  });

  it("the revise gets only the scorer's failing meals that may change, with its reasons", async () => {
    const asked: { purpose: string; ids: string[]; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => {
      asked.push({ purpose, ids: ids(prompt.user), user: prompt.user });
      return { ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] })) } as any };
    };
    let n = 0;
    const scorer: Scorer = async () => ({ ok: true, json: n++ === 0 ? scores(["2026-12-16 Lunch"]) : scores([]) });
    const r = await planLoop(ask, scorer, { ...base, change: "lighter lunches" });
    if (!r.ok) throw new Error("loop failed");
    const revise = asked.find((x) => x.purpose === "revise")!;
    expect(revise.ids).toEqual(["2026-12-16|Lunch"]);
    expect(revise.user).toContain("failed because: fails at 2026-12-16 Lunch");
  });

  // Review 2 I2 (owner: change only the meals needed): a meal the change run did not change is never revised, even when an item
  // fails it; it stays as the family had it.
  it("in a change run, a failing meal the run did not change is never revised", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push(purpose);
      return { ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] })) } as any }; };
    const scorer: Scorer = async () => ({ ok: true, json: scores(["2026-12-17 Lunch"]) });
    const r = await planLoop(ask, scorer, { ...base, change: "lighter lunches" });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan"]);
    expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
  });

  it("a fresh plan keeps every meal it plans in scope", async () => {
    const seen: ScoreInput[] = [];
    const ask: Ask = async (_p, prompt) => ({ ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] })) } as any });
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, range: [], targets: range.map((m) => ({ date: m.date, meal: m.meal })) });
    if (!r.ok) throw new Error("loop failed");
    expect(seen[0]!.toScore.map((m) => m.date)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17"]);
  });

  // Review 2 I1: "eat a bit lighter", the plan changes nothing, the scorer fails the ask and names no meal: the plan call runs again
  // with the change, the meals it may change and the scorer's reason; never a revise of every unlocked meal as must-plan meals.
  it("an ask that fails with no meal to change runs the plan call again, never a revise of every meal", async () => {
    const asked: { purpose: string; user: string }[] = [];
    let n = 0;
    const ask: Ask = async (purpose, prompt) => {
      asked.push({ purpose, user: prompt.user });
      // The first plan changes nothing; the plan run again changes Wednesday.
      return { ok: true, json: { meals: n++ === 0 ? [] : [{ id: "2026-12-16|Lunch", status: "cook", dishes: ["Moong dal khichdi"], plates: [{ who: "household", dishes: ["Moong dal khichdi"] }] }] } as any };
    };
    const ask0 = (ok: boolean): Scores => ({ items: [{ id: "ask", kind: "ask", ok, why: ok ? "made" : "nothing changed", change: ok ? "" : "lighten one lunch", meals: [], quality: null }] } as Scores);
    let s = 0;
    const seen: ScoreInput[] = [];
    const scorer: Scorer = async (i) => { seen.push(i); return { ok: true, json: ask0(s++ > 0) }; };
    const r = await planLoop(ask, scorer, { ...base, change: "eat a bit lighter" });
    if (!r.ok) throw new Error("loop failed");
    expect(asked.map((x) => x.purpose)).toEqual(["plan", "plan"]);
    expect(asked[1]!.user).toContain("The last plan did not make this change. Why, as the plan's checker saw it: nothing changed What to change: lighten one lunch");
    expect(asked[1]!.user).toContain("Meals you may change for it:");
    expect(asked[1]!.user).not.toContain("Meals to plan:");
    // The meal the plan-again round changed is scored as a meal item; the round is kept.
    expect(seen[1]!.toScore.map((m) => m.date)).toEqual(["2026-12-16"]);
    expect(r.changed.map((m) => m.dishes[0])).toEqual(["Moong dal khichdi"]);
    expect(r.askFailed).toBe(false);
  });

  it("the ask still failing after the last round is returned as askFailed", async () => {
    const ask: Ask = async () => ({ ok: true, json: { meals: [] } as any });
    const failAsk: Scores = { items: [{ id: "ask", kind: "ask", ok: false, why: "nothing changed", change: "", meals: [], quality: null }] } as Scores;
    const r = await planLoop(ask, async () => ({ ok: true, json: failAsk }), { ...base, change: "eat a bit lighter" });
    if (!r.ok) throw new Error("loop failed");
    expect(r.changed).toEqual([]);
    expect(r.askFailed).toBe(true);
  });

  it("with no change, a failing meal that was already planned is never revised: a week plan fills only the unplanned days", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push(purpose); return { ok: true, json: { meals: ids(prompt.user).map((id) => ({ id, status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] })) } as any }; };
    const scorer: Scorer = async () => ({ ok: true, json: scores(["2026-12-15 Lunch"]) });
    const r = await planLoop(ask, scorer, { ...base, range: range.slice(0, 2), targets: [{ date: "2026-12-17", meal: "Lunch" }] });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan"]);
    expect(r.plan.find((m) => m.date === "2026-12-15")).toEqual(range[0]);
  });

  describe("the keep rule", () => {
    /** A revise every round; the scorings in order: [failing meals, total]. */
    const go = async (rounds: [string[], number][]) => {
      const logs: string[] = [];
      let k = 0;
      const ask: Ask = async (purpose, prompt) => ({ ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: [`${purpose} ${k}`], plates: [{ who: "household", dishes: [`${purpose} ${k}`] }] })) } as any });
      const scorer: Scorer = async () => { const [fail, total] = rounds[Math.min(k++, rounds.length - 1)]!; return { ok: true, json: scores(fail, total) }; };
      const r = await planLoop(ask, scorer, { ...base, change: "something", maxRounds: rounds.length - 1 }, (l) => logs.push(l));
      if (!r.ok) throw new Error("loop failed");
      return { r, logs };
    };
    it("a round with fewer failing items is kept, though its total is lower", async () => {
      const { logs } = await go([[["2026-12-16 Lunch", "2026-12-17 Lunch"], 9], [["2026-12-17 Lunch"], 2]]);
      expect(logs.some((l) => /round 1 kept .*failing 2→1/.test(l))).toBe(true);
    });
    it("a round with more failing items is dropped, though its total is higher", async () => {
      const { r, logs } = await go([[["2026-12-16 Lunch"], 2], [["2026-12-16 Lunch", "2026-12-17 Lunch"], 9]]);
      expect(logs.some((l) => /round 1 not better, dropped/.test(l))).toBe(true);
      expect(r.plan.find((m) => m.date === "2026-12-17")).toEqual(range[2]);
    });
    it("a tie on failing items: the higher total is kept", async () => {
      const up = await go([[["2026-12-16 Lunch"], 5], [["2026-12-16 Lunch"], 6]]);
      expect(up.logs.some((l) => /round 1 kept/.test(l))).toBe(true);
      const down = await go([[["2026-12-16 Lunch"], 6], [["2026-12-16 Lunch"], 5]]);
      expect(down.logs.some((l) => /round 1 not better, dropped/.test(l))).toBe(true);
    });
    it("failingItems counts each failing item once: a meal, the ask, variety, a target", () => {
      const v = (kind: string, ok: boolean) => ({ id: kind, kind, ok, why: "", change: "", meals: [], quality: null });
      const s = { items: [v("meal", false), v("meal", true), v("ask", false), v("variety", false), v("target", false), v("target", true)] } as unknown as Scores;
      expect(failingItems(s)).toBe(4);
    });
  });

  describe("rounds", () => {
    const rig = () => {
      const purposes: string[] = [];
      let k = 0;
      const ask: Ask = async (purpose, prompt) => { purposes.push(purpose); k++; return { ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: [`Dish ${k}`], plates: [{ who: "household", dishes: [`Dish ${k}`] }] })) } as any }; };
      // Always failing, always better: every round is kept.
      let total = 1;
      const scorer: Scorer = async () => ({ ok: true, json: scores(["2026-12-16 Lunch"], total++) });
      return { ask, scorer, purposes };
    };
    it("at most 2 revise rounds by default (one constant)", async () => {
      expect(MAX_REVISE_ROUNDS).toBe(2);
      const x = rig();
      const r = await planLoop(x.ask, x.scorer, { ...base, change: "x" });
      expect(x.purposes.filter((p) => p === "revise")).toHaveLength(2);
      if (!r.ok) throw new Error("loop failed");
      // The kept plan after each round, the first plan at 0.
      expect(r.rounds).toHaveLength(3);
      expect(r.rounds.map((p) => p.find((m) => m.date === "2026-12-16")!.dishes[0])).toEqual(["Dish 1", "Dish 2", "Dish 3"]);
      expect(r.rounds[2]).toEqual(r.plan);
    });
    it("the run's own option, else PLANNER_MAX_ROUNDS, sets the rounds (the eval runs 4)", async () => {
      const x = rig();
      const r = await planLoop(x.ask, x.scorer, { ...base, change: "x", maxRounds: 4 });
      expect(x.purposes.filter((p) => p === "revise")).toHaveLength(4);
      expect(r.ok && r.rounds).toHaveLength(5);
      const was = process.env.PLANNER_MAX_ROUNDS;
      process.env.PLANNER_MAX_ROUNDS = "3";
      try {
        expect(maxRounds()).toBe(3);
        expect(maxRounds(1)).toBe(1);
      } finally { if (was === undefined) delete process.env.PLANNER_MAX_ROUNDS; else process.env.PLANNER_MAX_ROUNDS = was; }
      expect(maxRounds()).toBe(MAX_REVISE_ROUNDS);
    });
    it("a failed revise call keeps the round's plan; two failed calls in a row stop the loop", async () => {
      let revises = 0;
      const ask: Ask = async (purpose, prompt) => {
        if (purpose === "revise") { revises++; return { ok: false, code: "unavailable", message: "down" } as any; }
        return { ok: true, json: { meals: ids(prompt.user).filter((id) => id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: ["Pulao"], plates: [{ who: "household", dishes: ["Pulao"] }] })) } as any };
      };
      const r = await planLoop(ask, async () => ({ ok: true, json: scores(["2026-12-16 Lunch"]) }), { ...base, change: "x", maxRounds: 4 });
      expect(r.ok).toBe(true);
      expect(revises).toBe(2);
    });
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
        numbers: book, told: (who, k) => (who === "dad" && k === "protein_g" ? "2026-12-12" : null) });
      if (!r.ok) throw new Error("loop failed");
      // The scorer judges targets on its own items (decide.ts): code's notes to it carry none; it gets the days before this change
      // and when the family was told.
      expect((seen[0]!.notes ?? []).some((n) => n.who === "dad")).toBe(false);
      expect(seen[0]!.baseDays!.find((d) => d.who === "dad" && d.date === "2026-12-15")!.numbers.protein_g).toBe(20);
      expect(seen[0]!.told!("dad", "protein_g")).toBe("2026-12-12");
    });

    // Fix round 3 ruling 4: the revise is told each target holder's days and that a fix never lowers one.
    it("a revise is told each target holder's days, before this request → now, and the rule a fix keeps them by", async () => {
      const prompts: { purpose: string; user: string }[] = [];
      const ask: Ask = async (purpose, prompt) => { prompts.push({ purpose, user: prompt.user });
        return { ok: true, json: { meals: [{ id: "2026-12-15|Lunch", status: "cook", dishes: ["Plain rice"], plates: [{ who: "dad", dishes: ["Plain rice"] }] }] } as any }; };
      let n = 0;
      const scorer: Scorer = async () => ({ ok: true, json: n++ === 0 ? scores(["2026-12-15 Lunch"]) : scores([]) });
      const r = await planLoop(ask, scorer, { ...base, household: fam, range: [dadMeal("2026-12-15", "Dal rice")], change: "lighter lunches", numbers: book, maxRounds: 1 });
      if (!r.ok) throw new Error("loop failed");
      const revise = prompts.find((p) => p.purpose === "revise")!.user;
      expect(revise).toContain("Each person with a target, day by day on the plan now (code's numbers):");
      expect(revise).toContain("- Dad, at least 60 g protein a day, before this request → now: Tue 15 Dec 20 → 5 (55 short; 15 further from the target than before)");
      expect(revise.replace(/\s+/g, " ")).toContain("A change never takes a target holder's day further from their target, and never pushes a day over a limit");
    });
  });

  // Fix round 3 (eval 2: every revise round got the identical prompt, a re-roll that never learned why it was dropped).
  it("a dropped round's meals and why it lost go to the next round: two rounds never get the same prompt", async () => {
    const revises: string[] = [];
    let k = 0;
    const ask: Ask = async (purpose, prompt) => {
      k++;
      // Fix round 4 (ruling 1): the ask a dropped round failed brings a plan-again next round, with the same lines.
      if (k >= 2) revises.push(prompt.user);
      return { ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-16")).map((id) => ({ id, status: "cook", dishes: [`Try ${k}`], plates: [{ who: "household", dishes: [`Try ${k}`] }] })) } as any };
    };
    // Round 0 fails Wednesday; every revise round also fails the ask (worse): every revise round is dropped.
    let n = 0;
    const scorer: Scorer = async () => { const first = n++ === 0; return { ok: true, json: { items: [
      { id: "2026-12-16 Lunch", kind: "meal", ok: false, why: "too heavy", change: "a lighter lunch", meals: ["2026-12-16 Lunch"], quality: 1 },
      { id: "ask", kind: "ask", ok: first, why: first ? "made" : "the lunch no longer gives what they asked", change: "", meals: [], quality: null }] } as Scores }; };
    const r = await planLoop(ask, scorer, { ...base, change: "lighter lunches", maxRounds: 2 });
    if (!r.ok) throw new Error("loop failed");
    expect(revises).toHaveLength(2);
    expect(revises[1]).not.toBe(revises[0]);
    expect(revises[0]).not.toContain("Tried before and dropped");
    expect(revises[1]).toContain("Tried before and dropped");
    // The dropped candidate's meal as it tried it, and the item it made fail, with the scorer's reason.
    expect(revises[1]).toContain("Try 2");
    expect(revises[1]).toContain("the lunch no longer gives what they asked");
  });

  // Fix round 3 (eval 2: unchanged meals were scored again each round, and the noise dropped better rounds).
  it("a meal unchanged since an earlier scoring keeps its verdict: never asked again, and a noisy verdict never drops a better round", async () => {
    const seen: ScoreInput[] = [], logs: string[] = [];
    const ask: Ask = async (purpose, prompt) => ({ ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id >= "2026-12-16").map((id) => ({ id, status: "cook",
      dishes: [`${purpose} ${id.slice(8, 10)}`], plates: [{ who: "household", dishes: [`${purpose} ${id.slice(8, 10)}`] }] })) } as any });
    const v = (key: string, ok: boolean, why: string) => ({ id: key, kind: "meal" as const, ok, why, change: "", meals: [key], quality: ok ? 3 : 1 });
    let n = 0;
    // Round 0: Wednesday fails, Thursday passes. Round 1 (Wednesday revised): Wednesday passes; Thursday, unchanged, fails (noise).
    const scorer: Scorer = async (i) => { seen.push(i); return { ok: true, json: { items: n++ === 0
      ? [v("2026-12-16 Lunch", false, "too heavy"), v("2026-12-17 Lunch", true, "fine")]
      : [v("2026-12-16 Lunch", true, "fine"), v("2026-12-17 Lunch", false, "noise")] } }; };
    const r = await planLoop(ask, scorer, { ...base, change: "lighter lunches", maxRounds: 1 }, (l) => logs.push(l));
    if (!r.ok) throw new Error("loop failed");
    // The second scoring is told Thursday's earlier verdict; Thursday keeps its pass and round 1 is kept.
    expect([...(seen[1]!.known?.values() ?? [])].map((x) => [x.id, x.ok])).toEqual([["2026-12-17 Lunch", true]]);
    expect(r.scores.items.find((x) => x.id === "2026-12-17 Lunch")!.ok).toBe(true);
    expect(logs.some((l) => /round 1 kept/.test(l))).toBe(true);
    expect(r.plan.find((m) => m.date === "2026-12-16")!.dishes).toEqual(["revise 16"]);
  });

  // Fix round 3 (eval 2: in change runs variety failed repeats already in the plan, and the ask charged the changes variety asked for).
  describe("a change run's variety and ask", () => {
    const stew = (date: string, dish: string) => meal(date, dish);
    const rng = [stew("2026-12-15", "Stew X"), stew("2026-12-16", "Stew X"), stew("2026-12-17", "Stew Y")];
    const run = async (to: string, scorer?: Scorer) => {
      const seen: ScoreInput[] = [];
      const ask: Ask = async (purpose, prompt) => ({ ok: true, json: { meals: ids(prompt.user).filter((id) => purpose === "revise" || id.startsWith("2026-12-17")).map((id) => ({ id, status: "cook",
        dishes: [purpose === "revise" ? "Stew Z" : to], plates: [{ who: "household", dishes: [purpose === "revise" ? "Stew Z" : to] }] })) } as any });
      const r = await planLoop(ask, async (i) => { seen.push(i); return scorer ? scorer(i) : { ok: true, json: scores([]) }; }, { ...base, range: rng, change: "something new on Thursday", maxRounds: 1 });
      if (!r.ok) throw new Error("loop failed");
      return seen;
    };
    it("a repeat already in the plan before the request is context, never a variety finding to judge", async () => {
      const seen = await run("Paneer stew");
      expect(seen[0]!.findings).toEqual([]);
      expect((seen[0]!.findingsBefore ?? []).some((f) => f.includes("Stew X"))).toBe(true);
    });
    it("a repeat this change made worse is judged", async () => {
      const seen = await run("Stew X");
      expect(seen[0]!.findings.some((f) => f.includes("Stew X comes 3 times"))).toBe(true);
    });
    it("a meal changed because another item asked for it is marked for the ask", async () => {
      let n = 0;
      const seen = await run("Stew X", async () => ({ ok: true, json: { items: n++ === 0
        ? [{ id: "variety", kind: "variety", ok: false, why: "Stew X three days running", change: "another stew Thursday", meals: ["2026-12-17 Lunch"], quality: null }]
        : [] } as Scores }));
      expect(seen[1]!.askedBy?.["2026-12-17 Lunch"]).toContain("variety");
    });
  });

  // Fix round 3 (eval 2: the scorer passed a like left out with no reason).
  it("a like the plan leaves out goes to the scorer with the planner's reason", async () => {
    const seen: ScoreInput[] = [];
    const ask: Ask = async () => ({ ok: true, json: { meals: [], left_out: [{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }] } as any });
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: scores([]) }; }, { ...base, change: "Anay likes pasta" });
    if (!r.ok) throw new Error("loop failed");
    expect(seen[0]!.leftOut).toEqual([{ what: "pasta", why: "every meal it could go in would break the vegetarian rule" }]);
  });

  // Also (fix round 3): a plan-again for an ask not made runs at most once a run.
  it("an ask still not made gets one plan-again a run, then the loop stops", async () => {
    const asked: string[] = [];
    const ask: Ask = async (purpose) => { asked.push(purpose); return { ok: true, json: { meals: [] } as any }; };
    const failAsk: Scores = { items: [{ id: "ask", kind: "ask", ok: false, why: "nothing changed", change: "", meals: [], quality: null }] } as Scores;
    const r = await planLoop(ask, async () => ({ ok: true, json: failAsk }), { ...base, change: "eat a bit lighter", maxRounds: 4 });
    if (!r.ok) throw new Error("loop failed");
    expect(asked).toEqual(["plan", "plan"]);
    expect(r.askFailed).toBe(true);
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


// Fix round 4 (controller's rulings, 20 Dec): the last dead ends of the plan loop.
describe("fix round 4", () => {
  const h = {
    tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], said: [], presence: { usuallyHome: true } }],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] },
    weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {},
  } as unknown as Household;
  const meal = (date: string, dish: string): PlannedMeal => ({ date, meal: "Lunch", status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });
  const range = [meal("2026-12-15", "Rajma chawal"), meal("2026-12-16", "Dal rice"), meal("2026-12-17", "Aloo paratha")];
  const base = { household: h, today: "2026-12-14", range, targets: [] as { date: string; meal: string }[], locked: new Set<string>(), history: [], dishNotes: [], newDishesPerWeek: 2, changedNeeds: null };
  const v = (kind: string, id: string, ok: boolean, extra: object = {}) => ({ id, kind, ok, why: ok ? "fine" : `fails ${id}`, change: ok ? "" : `fix ${id}`, meals: [], quality: null, ...extra });
  const q = (n: number) => v("meal", "quality", true, { quality: n });
  const lunch = (date: string, dish: string) => ({ id: `${date}|Lunch`, status: "cook", dishes: [dish], plates: [{ who: "household", dishes: [dish] }] });

  // Ruling 1: an ask failing runs the plan call again with the change and the scorer's reason, whether or not it named a meal.
  it("an ask that fails naming a meal plans again (once), never a revise of only that meal", async () => {
    const asked: { purpose: string; user: string }[] = [];
    let n = 0;
    const ask: Ask = async (purpose, prompt) => { asked.push({ purpose, user: prompt.user }); return { ok: true, json: { meals: [lunch(n++ === 0 ? "2026-12-15" : "2026-12-16", "Pasta")] } as any }; };
    let s = 0;
    const scorer: Scorer = async () => ({ ok: true, json: { items: s++ === 0 ? [v("ask", "ask", false, { why: "pasta at breakfast", change: "put pasta at a lunch or dinner", meals: ["2026-12-15 Lunch"] })] : [v("ask", "ask", true)] } as Scores });
    const r = await planLoop(ask, scorer, { ...base, change: "Anay likes pasta" });
    if (!r.ok) throw new Error("loop failed");
    expect(asked.map((x) => x.purpose)).toEqual(["plan", "plan"]);
    expect(asked[1]!.user).toContain("The last plan did not make this change. Why, as the plan's checker saw it: pasta at breakfast");
    expect(asked[1]!.user).toContain("2026-12-17|Lunch");
  });
  it("an ask that failed in a dropped round still plans again next round, with that round's reason", async () => {
    const asked: { purpose: string; user: string }[] = [];
    const ask: Ask = async (purpose, prompt) => { asked.push({ purpose, user: prompt.user }); return { ok: true, json: { meals: [lunch("2026-12-16", `Dish ${asked.length}`)] } as any }; };
    const rounds: Scores[] = [
      { items: [v("ask", "ask", true), v("meal", "2026-12-16 Lunch", false, { meals: ["2026-12-16 Lunch"] })] } as Scores,
      { items: [v("ask", "ask", false, { why: "the pasta was left out" }), v("meal", "2026-12-16 Lunch", false, { meals: ["2026-12-16 Lunch"] })] } as Scores,
      { items: [v("ask", "ask", true)] } as Scores,
    ];
    let k = 0;
    const r = await planLoop(ask, async () => ({ ok: true, json: rounds[Math.min(k++, 2)]! }), { ...base, change: "Anay likes pasta", maxRounds: 2 });
    if (!r.ok) throw new Error("loop failed");
    expect(asked.map((x) => x.purpose)).toEqual(["plan", "revise", "plan"]);
    expect(asked[2]!.user).toContain("Why, as the plan's checker saw it: the pasta was left out");
  });

  // Ruling 2: every tracked person may get a portion row, not only those with a target or an amount wish.
  it("every tracked person is a portion holder when tracking is on", () => {
    const t = { tree: [{ id: "household", kind: "household", nutrition: { on: true } }, { id: "a", kind: "person", needs: [] }, { id: "b", kind: "person", needs: [], targets: [{ nutrient: "protein_g", min: 60 }] }] } as unknown as Household;
    expect(portionHolders(t).map((p) => p.id)).toEqual(["a", "b"]);
    expect(portionHolders({ tree: [{ ...t.tree[0]!, nutrition: { on: false } }, t.tree[1]!] } as unknown as Household)).toEqual([]);
  });

  // Ruling 3 (fix round 6: change runs only): a revise candidate's variety judges only repeats with a meal it changed; the kept
  // plan's repeat it left carries.
  const repeatRun = async (extra: object) => {
    const seen: ScoreInput[] = [];
    let n = 0;
    const ask: Ask = async (purpose) => ({ ok: true, json: { meals: purpose === "plan" ? [lunch("2026-12-15", "Dal"), lunch("2026-12-16", "Rice"), lunch("2026-12-17", "Dal")] : [lunch("2026-12-16", `Poha ${n++}`)] } as any });
    const rounds: Scores[] = [
      { items: [v("variety", "variety", false, { meals: ["2026-12-15 Lunch"] }), v("meal", "2026-12-16 Lunch", false, { meals: ["2026-12-16 Lunch"] })] } as Scores,
      { items: [v("meal", "2026-12-16 Lunch", true)] } as Scores,
    ];
    let k = 0;
    const r = await planLoop(ask, async (i) => { seen.push(i); return { ok: true, json: rounds[Math.min(k++, 1)]! }; }, { ...base, maxRounds: 1, ...extra });
    if (!r.ok) throw new Error("loop failed");
    return seen;
  };
  it("a change run's revise judges only repeats with a meal it changed; a failing repeat left untouched carries its verdict", async () => {
    const seen = await repeatRun({ change: "we like dal" });
    expect(seen[0]!.findings.some((f) => f.startsWith("Dish Dal"))).toBe(true);
    expect(seen[1]!.findings.some((f) => f.startsWith("Dish Dal"))).toBe(false);
    expect(seen[1]!.findingsKept?.some((f) => f.startsWith("Dish Dal"))).toBe(true);
    expect(seen[1]!.varietyKnown?.ok).toBe(false);
  });
  // Fix round 6, ruling 3: a fresh plan's revise is judged over the whole week, every repeat asked again.
  it("a fresh plan's revise judges variety over the whole week: no kept-plan context, no carried verdict", async () => {
    const seen = await repeatRun({ range: [], targets: range.map((m) => ({ date: m.date, meal: m.meal })) });
    expect(seen[1]!.findings.some((f) => f.startsWith("Dish Dal"))).toBe(true);
    expect(seen[1]!.findingsKept).toBeUndefined();
    expect(seen[1]!.varietyKnown).toBeUndefined();
  });

  // Ruling 4: the keep rule's tie.
  it("a tie keeps the candidate that fixed a kept failing item and added no new rule or target failure; else the closer target; else quality", () => {
    const was = { items: [q(3), v("meal", "A", false)] } as Scores;
    expect(keepCandidate(was, { items: [q(2), v("meal", "B", false)] } as Scores).keep).toBe(true);
    expect(keepCandidate(was, { items: [q(2), v("meal", "B", false)] } as Scores, { ruleMeals: new Set(["B"]) }).keep).toBe(false);
    expect(keepCandidate(was, { items: [q(2), v("target", "p:carbs_g", false)] } as Scores).keep).toBe(false);
    const t = { items: [q(3), v("target", "p:carbs_g", false)] } as Scores, t2 = { items: [q(2), v("target", "p:carbs_g", false)] } as Scores;
    expect(keepCandidate(t, t2, { distance: { was: new Map([["p:carbs_g", 30]]), now: new Map([["p:carbs_g", 16]]) } }).keep).toBe(true);
    expect(keepCandidate(t, t2, { distance: { was: new Map([["p:carbs_g", 16]]), now: new Map([["p:carbs_g", 30]]) } }).keep).toBe(false);
    expect(keepCandidate(t, t2).keep).toBe(false);
    expect(keepCandidate({ items: [q(2), v("meal", "A", false)] } as Scores, { items: [q(3), v("meal", "A", false)] } as Scores).keep).toBe(true);
    expect(keepCandidate({ items: [q(2), v("meal", "A", false), v("meal", "B", false)] } as Scores, { items: [q(1), v("meal", "A", false)] } as Scores).keep).toBe(true);
  });
});
