import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { planLoop } from "./loop";
import type { Scorer, Scores } from "./score";
import type { Household, PlannedMeal } from "./types";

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

  // Live 8 Dec: "Viru doesn't eat spinach" became an ask on Thursday that put the paneer ask aside, and the paneer went.
  it("a new ask for the meal is added to it, the later holding where they clash", async () => {
    const both = '"something with paneer", then "No spinach for Viru" (all of these, in the order asked; where two clash, the later one holds)';
    const { prompts, wants } = await run([{ date: "2026-12-10", meal: "Dinner", want: "No spinach for Viru" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(prompts[0]).toContain(`family wants: ${both}`);
    expect(wants[0]).toEqual({ "2026-12-10 Dinner": both });
  });

  it("a meal left as it was is not checked again", async () => {
    const { wants } = await run([{ date: "2026-12-11", meal: "Dinner" }], { "2026-12-10 Dinner": ["something with paneer"] });
    expect(wants[0]).toEqual({});
  });
});
