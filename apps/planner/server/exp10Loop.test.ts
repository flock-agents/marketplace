// Exp.10 (owner): requirements captured, the plan prepared and scored, then iterated until every requirement is met with a high
// enough score everywhere; what does not settle is one question, never a silent settle. make_plan end to end with a fake model:
// a required repeat met by the loop, a plate whose dishes do not go together chosen again, two requirements that conflict asked
// about once. Neutral test household; fake model only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import { loopsOf, PIPELINE } from "./makePlan";
import type { ModelRequest, ModelResult } from "./model";
import { fakeScores } from "./judge.fixture";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
type Req = { id: string; quote: string; asks: string; scope: string };
type Day = { id: string; meal: string; findings?: string[] };

/** A home of two, lunch and dinner of a roti and one dish; `choose` picks the dish of a day's meal from what the loop says. */
async function home(o: { requirements: Req[]; choose: (d: Day, first: boolean) => string | string[]; met: (plan: { id: string; dishes: string[] }[]) => { id: string; met: boolean; meals: string[] }[];
  diagnose?: () => unknown }) {
  const asked: { purpose: string; user: any }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", u = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    asked.push({ purpose: p, user: u });
    if (p === "meal plan: requirements") return ok({ requirements: o.requirements });
    if (p === "meal plan: choose dishes") return ok({ meals: u.days.map((d: Day) => ({ id: d.id, dishes: ["Roti", ...[o.choose(d, !d.findings?.some((f) => /requirement|go well|variety/.test(f)))].flat()], why: "test" })) });
    if (p === "meal plan: score requirements") return ok({ items: o.met(u.meals).map((x) => ({ ...x, why: x.met ? "kept" : "not kept" })) });
    if (p === "meal plan: score plates") return ok({ items: u.items.map((x: { id: string; plate: string[] }) => {
      const odd = x.plate.some((d) => /pasta/i.test(d)) && x.plate.some((d) => /dal/i.test(d));
      return { id: x.id, score: odd ? 3 : 8, complete: odd ? 3 : 9, compatible: !odd, rules: 10, breaks: [], why: odd ? "these two do not make one plate" : "fine" }; }) });
    if (p === "meal plan: score variety") return ok({ score: 9, why: "varied", issues: [] });
    if (p.startsWith("meal plan: score ")) return ok(fakeScores(p, u));
    if (p === "meal plan: why the plan does not settle") return ok(o.diagnose?.() ?? {});
    if (p.includes("ingredients")) return ok({ dishes: (u.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
  const k = await boot({ model, now: NOW, strictModel: true });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Asha", "Ravi"]) savePerson(tx, { name: n }, "t", ch);
    for (const [name, order] of [["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
    for (const n of ["Lauki sabzi", "Bhindi sabzi", "Aloo gobi", "Rajma", "Pasta", "Dal tadka"]) for (const slot of ["Lunch", "Dinner"]) upsertLibrary(tx, { name: n, slot, kind: "Sabzi", origin: "setup_named" }, "t", ch);
  });
  clearRuleImpacts();
  return { k, asked };
}
const dishesAt = (k: Awaited<ReturnType<typeof home>>["k"], slot: string) => listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-02" }).filter((d) => d.slot === slot).map((d) => d.dishes.map((x) => x.dish));
const SABZI = ["Lauki sabzi", "Bhindi sabzi", "Aloo gobi"];
const sabziOf = (d: Day) => SABZI[Number(d.id.slice(8, 10)) % 3];

describe("the plan iterated until it meets the family's requirements", () => {
  it("a required repeat (rajma twice a week) scored not met, then met by the loop: every failing meal in one choice request, the round kept and logged", async () => {
    const { k, asked } = await home({
      requirements: [{ id: "r1", quote: "rajma twice a week", asks: "rajma on two days", scope: "frequency" }],
      choose: (d, first) => (!first && d.findings!.some((f) => f.includes("r1")) ? "Rajma" : sabziOf(d)),
      met: (plan) => { const dinners = plan.filter((m) => m.id.endsWith("|Dinner")), n = dinners.filter((m) => m.dishes.includes("Rajma")).length;
        return [{ id: "r1", met: n >= 2, meals: n >= 2 ? [] : dinners.slice(0, 2).map((m) => m.id) }]; } });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(true);
    expect(dishesAt(k, "Dinner").filter((x) => x.includes("Rajma")).length).toBeGreaterThanOrEqual(2);
    // The checklist went with the first choice; round 2 asked both dinners together, with the requirement as why.
    const choices = asked.filter((a) => a.purpose === "meal plan: choose dishes");
    expect(choices[0].user.requirements).toEqual([{ id: "r1", quote: "rajma twice a week", asks: "rajma on two days" }]);
    expect(choices.at(-1)!.user.days.map((d: Day) => d.id)).toEqual(["2026-11-30|Dinner", "2026-12-01|Dinner"]);
    const run = loopsOf(k.kit.db).at(-1)!;
    expect(run.rounds.map((x) => [x.round, x.kept])).toEqual([[1, true], [2, true]]);
    expect(run.steps).toEqual([...PIPELINE]);
    expect(r.gaps ?? []).toEqual([]);
  });

  it("a plate whose dishes do not go together (the model's judgement) is chosen again by the loop", async () => {
    const { k } = await home({ requirements: [], met: () => [],
      choose: (d, first) => (first && d.id === "2026-11-30|Dinner" ? ["Pasta", "Dal tadka"] : sabziOf(d)) });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 2 });
    expect(r.ok).toBe(true);
    expect(dishesAt(k, "Dinner").every((x) => !(x.includes("Pasta") && x.includes("Dal tadka")))).toBe(true);
    expect(ruleImpacts("loop.chosen").map((e) => e.quote)).toEqual(["2026-11-30 Dinner"]);
    expect(r.gaps ?? []).toEqual([]);
  });

  it("two requirements that cannot both be kept: one clear question from the model's diagnosis, never a silent settle", async () => {
    const question = "For lunch you said just roti and one sabzi, and also extra protein for you two. Should lunch stay simple, or add something to the sabzi?";
    const { k, asked } = await home({
      requirements: [{ id: "r1", quote: "lunch is just roti and one sabzi", asks: "lunch: roti and one sabzi only", scope: "meal" },
        { id: "r2", quote: "extra protein for us", asks: "more protein for both", scope: "person" }],
      choose: (d) => sabziOf(d),
      met: (plan) => [{ id: "r1", met: true, meals: [] }, { id: "r2", met: false, meals: plan.filter((m) => m.id.endsWith("|Lunch")).map((m) => m.id) }],
      diagnose: () => ({ conflicts: [{ requirements: ["r1", "r2"], why: "a simple lunch leaves no room for more protein" }], unclear: "whether lunch may have more", accepted: [], question }) });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 2 });
    expect(r.ok).toBe(true);
    expect(r.gaps).toEqual([expect.objectContaining({ ask: question, topic: "meals" })]);
    expect(r.message).toContain(question);
    expect(asked.filter((a) => a.purpose === "meal plan: why the plan does not settle")).toHaveLength(1);
    // The round that changed nothing for the better was put back, and the loop stopped there.
    expect(loopsOf(k.kit.db).at(-1)!.rounds.at(-1)!.kept).toBe(false);
    expect(ruleImpacts("loop.asked")).toHaveLength(1);
  });
});

describe("one pipeline: days already planned are never planned again by the setup's plan step (exp.10, a live run)", () => {
  it("after setup, the plan step for days the family already has keeps them as they are and says nothing about them", async () => {
    const { k, asked } = await home({ requirements: [], met: () => [], choose: (d) => sabziOf(d) });
    k.plan([{ date: "2026-11-15", slot: "Lunch", dishes: [{ name: "Roti" }, { name: "Aloo gobi" }] },
      ...["2026-11-30", "2026-12-01"].flatMap((date) => ["Lunch", "Dinner"].map((slot) => ({ date, slot, dishes: [{ name: "Roti" }, { name: "Lauki sabzi" }] })))]);
    const before = k.rows("slot_days").map((d) => [d.id, d.updated_at]);
    const r = await k.op("plan", { from: "2026-11-30", days: 2 });
    expect(r.already_planned).toBe(true);
    expect(r.message).toBe("");
    expect(k.rows("slot_days").map((d) => [d.id, d.updated_at])).toEqual(before);
    expect(asked.filter((a) => a.purpose === "meal plan: choose dishes")).toEqual([]);
  });
});
