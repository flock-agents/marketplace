// The plan's loop (planLoop.ts) on plans built by hand: what fails, the units chosen again together, rounds kept only when better,
// the stop on no improvement, the cap, and the diagnosis's one question. Pure: fake scores and fake choices.
import { describe, expect, it } from "bun:test";
import { better, converge, failuresOf, fallbackQuestion, LOOP_ROUNDS, readDiagnosis, standingOf, unitsOf, type LoopMeal, type LoopUnit, type PlanState } from "./planLoop";
import type { PlanVerdict } from "./score/sections";

const meal = (date: string, slot: string, o: Partial<LoopMeal> = {}): LoopMeal => ({ date, slot, gates: [], valid: true, weights: { household: 25, people: 25, variety: 25, ease: 25 },
  scores: { household: 8, people: 8, variety: 8, ease: 8, person: { A: 8, B: 8 } }, overall: 8, reasons: ["person A goals 8: judged: fine", "person B goals 8: judged: fine", "ease prep_fit 8: judged: fits"],
  session: `${date}|morning`, easeBar: 4, groupMinutes: 60, ...o });
const key = (m: LoopMeal) => `${m.date}|${m.slot.toLowerCase()}`;
const state = (ms: LoopMeal[], verdict: PlanVerdict = { variety: null, requirements: null }): PlanState => ({ meals: new Map(ms.map((m) => [key(m), m])), verdict });
const bar = () => 6;
const low = (m: LoopMeal, who: string, v = 3): LoopMeal => ({ ...m, overall: 5, scores: { ...m.scores, person: { ...m.scores.person, [who]: v } }, reasons: [...m.reasons, `person ${who} needs ${v}: judged: no protein for them`] });

describe("what fails", () => {
  it("a person below their bar (judged), a plate whose dishes do not go together, a requirement broken there", () => {
    const fs = failuresOf(state([low(meal("2026-12-01", "Lunch"), "B"), meal("2026-12-02", "Dinner", { incompatible: [{ who: "A", why: "the two dishes do not go together" }] }),
      meal("2026-12-03", "Lunch", { breaks: ["r2"] })]), bar);
    expect(fs.map((f) => [f.kind, f.meals[0], f.who ?? null])).toEqual([["plate", "2026-12-01|lunch", "B"], ["plate", "2026-12-02|dinner", "A"], ["plate", "2026-12-03|lunch", null]]);
    expect(fs[1].why).toContain("do not go well together");
  });
  it("a score only the formulas gave (the model never answered) is no failure", () => {
    const m = { ...meal("2026-12-01", "Lunch"), reasons: [], scores: { ...meal("x", "y").scores, person: { A: 2, B: 8 } } };
    expect(failuresOf(state([m]), bar)).toEqual([]);
  });
  it("a cooking session over its time is the whole session's meals; the plan's variety and a requirement not met name their meals", () => {
    const heavy = (slot: string) => meal("2026-12-01", slot, { gates: [{ gate: "ease_cutoff", ok: false, reason: "too much work", who: [] }], scores: { ...meal("x", "y").scores, ease: 2 } });
    const fs = failuresOf(state([heavy("Breakfast"), heavy("Lunch"), meal("2026-12-02", "Dinner")], {
      variety: { score: 4, why: "repeats", issues: [{ meals: ["2026-12-01|Lunch", "2026-12-02|Dinner"], score: 3, why: "bhindi at two meals running" }] },
      requirements: [{ id: "r1", met: false, why: "dosa not this week", meals: ["2026-12-02|Dinner"] }, { id: "r2", met: true, why: "", meals: [] }] }), bar);
    expect(fs.map((f) => [f.kind, f.meals])).toEqual([["activity", ["2026-12-01|breakfast", "2026-12-01|lunch"]], ["variety", ["2026-12-01|lunch", "2026-12-02|dinner"]],
      ["requirement", ["2026-12-02|dinner"]]]);
  });
});

describe("units of a round", () => {
  it("one person's plate alone when only their plate fails; the meal whole when anything else names it; each meal once", () => {
    const fs = failuresOf(state([low(meal("2026-12-01", "Lunch"), "B"), meal("2026-12-02", "Dinner")], {
      variety: { score: 4, why: "", issues: [{ meals: ["2026-12-02|Dinner"], score: 2, why: "same as just before" }] }, requirements: null }), bar);
    expect(unitsOf(fs, () => true)).toEqual([{ key: "2026-12-01|lunch", fix: [expect.stringContaining("B's plate scores 3")], onlyFor: "B" },
      { key: "2026-12-02|dinner", fix: ["variety: same as just before"] }]);
    expect(unitsOf(fs, (k) => k !== "2026-12-02|dinner").map((u) => u.key)).toEqual(["2026-12-01|lunch"]);
  });
});

describe("rounds", () => {
  /** A plan whose meals become right when chosen again, `fixes` at a time per round, logged by the loop. */
  function plan(o: { meals: LoopMeal[]; fixes?: number; worse?: boolean; requirementMet?: boolean }) {
    let ms = o.meals, verdict: PlanVerdict = { variety: null, requirements: o.requirementMet === undefined ? null : [{ id: "r1", met: o.requirementMet, why: "", meals: [] }] };
    const asked: LoopUnit[][] = [], lines: string[] = [];
    return { asked, lines, deps: { state: () => state(ms, verdict), bar: () => 6, changeable: () => true, log: (l: string) => lines.push(l),
      rechoose: async (units: LoopUnit[]) => { asked.push(units); const fix = new Set(units.slice(0, o.fixes ?? units.length).map((u) => u.key));
        ms = ms.map((m) => (fix.has(key(m)) ? (o.worse ? low(m, "A", 1) : meal(m.date, m.slot)) : m));
        if (o.worse && verdict.requirements) verdict = { ...verdict, requirements: [{ id: "r1", met: false, why: "", meals: [] }] };
        return "applied" as const; },
      rescore: async () => {}, snapshot: () => { const was = ms, v = verdict; return async () => { ms = was; verdict = v; }; } } };
  }
  it("converges within the cap when fixable: every failing unit in ONE choice request a round; each round logged", async () => {
    const p = plan({ meals: [low(meal("2026-12-01", "Lunch"), "B"), low(meal("2026-12-02", "Lunch"), "A"), low(meal("2026-12-03", "Lunch"), "B")], fixes: 2 });
    const r = await converge(p.deps);
    expect(r.failures).toEqual([]);
    expect(p.asked.map((u) => u.length)).toEqual([3, 1]);
    expect(r.rounds.map((x) => [x.round, x.before.length, x.after.length, x.kept])).toEqual([[1, 0, 3, true], [2, 3, 1, true], [3, 1, 0, true]]);
    expect(r.rounds.length).toBeLessThanOrEqual(LOOP_ROUNDS);
  });
  it("stops on no improvement: the round is put back and the loop ends", async () => {
    const p = plan({ meals: [low(meal("2026-12-01", "Lunch"), "B")], fixes: 0 });
    const r = await converge(p.deps);
    expect(r.rounds.map((x) => x.kept)).toEqual([true, false]);
    expect(r.rounds[1].stop).toBe("no improvement");
    expect(r.failures).toHaveLength(1);
  });
  it("a round that breaks a requirement that was met is never kept", async () => {
    const p = plan({ meals: [low(meal("2026-12-01", "Lunch"), "B")], worse: true, requirementMet: true });
    const r = await converge(p.deps);
    expect(r.rounds.at(-1)!.kept).toBe(false);
    expect(better(standingOf(state([meal("d", "x")], { variety: null, requirements: [{ id: "r1", met: false, why: "", meals: [] }] }), []),
      standingOf(state([low(meal("d", "x"), "A")], { variety: null, requirements: [{ id: "r1", met: true, why: "", meals: [] }] }), [{ kind: "plate", meals: [], why: "" }]))).toBe(false);
  });
  it("never more rounds than the cap", async () => {
    let n = 0;
    const p = plan({ meals: Array.from({ length: 6 }, (_, i) => low(meal(`2026-12-0${i + 1}`, "Lunch"), "B")), fixes: 1 });
    const r = await converge({ ...p.deps, rechoose: async (u) => { n++; return p.deps.rechoose(u); } });
    expect(r.rounds.length).toBe(LOOP_ROUNDS);
    expect(n).toBe(LOOP_ROUNDS - 1);
  });
});

describe("a plan that does not settle", () => {
  const fs = failuresOf(state([meal("2026-12-01", "Lunch", { breaks: ["r1", "r2"] })]), bar);
  it("the model's diagnosis: conflicting requirements and the one question; a failure it accepts needs the family's quote", () => {
    const d = readDiagnosis({ ok: true, model: "fake", json: { conflicts: [{ requirements: ["r1", "r2"], why: "simple lunch and more protein at lunch" }], unclear: "whether lunch may have more",
      accepted: [{ failure: 0 }], question: "For lunch you said just roti and one sabzi, and also more protein. Should lunch stay simple, or add something to the sabzi?" } }, fs)!;
    expect(d.question).toContain("Should lunch stay simple");
    expect(d.conflicts[0].requirements).toEqual(["r1", "r2"]);
    expect(d.accepted).toEqual([]);
  });
  it("no question and nothing accepted is no diagnosis: the first failure is asked in plain words, never a silent settle", () => {
    expect(readDiagnosis({ ok: true, model: "fake", json: { conflicts: [] } }, fs)).toBeNull();
    const meals = state([meal("2026-12-01", "Lunch")]).meals;
    expect(fallbackQuestion(fs[0], meals)).toMatch(/^I couldn't get Tuesday lunch quite right/);
    expect(fallbackQuestion({ kind: "activity", meals: ["2026-12-01|lunch"], why: "" }, meals)).toBe("Tuesday lunch needs about 1 hour of cooking. Is that OK, or should I keep it simpler?");
  });
});
