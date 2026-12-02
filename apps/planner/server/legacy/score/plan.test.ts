// The meal score on real plans (score/; design 07) with a fake model: the owner's manual run and Shiva's household (truth
// evals/households/h3-shiva.ts) planned for 3 days with make_plan, then scored with scorePlan and GET /api/plan/score; and a
// meal no candidate makes easy enough, kept as the least bad, said in the plan and asked about.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest, ModelResult } from "../model";
import { householdFacts, loadPeople, loadSetup } from "../../evals/lib/adapter";
import { setupOfTruth } from "../../evals/lib/truth-setup";
import { h3 } from "../../evals/households/h3-shiva";
import { commit, listSlotDays, upsertSlot } from "../slotStore";
import { savePerson } from "../profiles";
import { scorePlan } from "./scorePlan";
import { applyProfileChanges } from "./profileStore";
import { loadOwnerRun, OWNER_HOUSEHOLD } from "./ownerRun.fixture";
import type { MealScore } from "./types";

/** The fake model by purpose: nothing read for contains, no guests or calendar, one ingredient a dish. */
async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("carefully")) return ok({ dishes: user.dishes.map((d: string) => ({ dish: d, has: [] })) });
  if (p.includes("contain")) return ok({});
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}
const at = (scores: MealScore[], date: string, slot: string) => scores.find((s) => s.date === date && s.slot === slot)!;
const failed = (scores: MealScore[]) => scores.filter((s) => !s.valid).map((s) => `${s.date} ${s.slot}: ${s.reasons[0]}`);

describe("Shiva's household: Saturday to Monday", () => {
  // Saturday: Lakshmi cooks, no school; Sunday: Ankita cooks, lunch out; Monday: Lakshmi's hour with Agastya's tiffin leaving at 8:30.
  const plan = async () => {
    const k = await boot({ model, now: () => new Date(2026, 11, 4, 10) });
    expect([...loadPeople(k, h3), ...loadSetup(k, setupOfTruth(h3))]).toEqual([]);
    const r = await k.op("make_plan", { from: "2026-12-05", days: 3, household: householdFacts(h3) });
    expect(r.ok).toBe(true);
    return { k, score: scorePlan(k.kit.db, { from: "2026-12-05", to: "2026-12-07" }, { household: householdFacts(h3) }) };
  };
  it("every meal passes the gates: critical needs, a full plate for everyone, easy enough", async () => {
    const { score } = await plan();
    expect(score.meals.length).toBeGreaterThanOrEqual(7);
    expect(failed(score.meals)).toEqual([]);
    expect(score.mean).toBeGreaterThan(6);
  });
  it("Appa's dinner has his phulkas", async () => {
    const { k } = await plan();
    // 4.6: his own dinner is his dishes of the family's dinner, marked for him.
    const his = listSlotDays(k.kit.db, { from: "2026-12-05", to: "2026-12-07" }).filter((d) => d.slot === "Dinner" && !d.skip)
      .map((d) => d.dishes.filter((x) => x.for_people.includes("Gowri Shankar")).map((x) => x.dish)).filter((x) => x.length);
    expect(his.length).toBeGreaterThan(0);
    for (const d of his) expect(d).toContain("Phulka");
  });
  it("Monday's breakfast, with the tiffin leaving early and the cook's hour, weighs Ease more than Sunday's", async () => {
    const { score } = await plan();
    const mon = at(score.meals, "2026-12-07", "Breakfast"), sun = at(score.meals, "2026-12-06", "Breakfast");
    expect(mon.reasons).toContain("busy: Lakshmi's visit at 07:30, 2 meals in one go, a box leaves early");
    expect(mon.weights.ease).toBeGreaterThan(sun.weights.ease);
    expect(mon.weights.people).toBeLessThan(sun.weights.people);
    expect(sun.reasons.some((r) => r.startsWith("busy"))).toBe(false);
  });
  it("GET /api/plan/score answers the same per meal, with the plan's mean", async () => {
    const { k, score } = await plan();
    const r = await k.owner("GET", "/api/plan/score?from=2026-12-05&to=2026-12-07");
    expect(r.status).toBe(200);
    expect(r.body.meals.map((m: MealScore) => [m.date, m.slot, m.valid])).toEqual(score.meals.map((m) => [m.date, m.slot, m.valid]));
    expect(typeof r.body.mean).toBe("number");
    expect(r.body.meals[0]).toEqual(expect.objectContaining({ gates: expect.any(Array), scores: expect.any(Object), overall: expect.any(Number), reasons: expect.any(Array) }));
    expect((await k.owner("GET", "/api/plan/score?from=2026-12-07&to=2026-12-05")).status).toBe(400);
  });
});

describe("the owner's manual run: Monday to Wednesday", () => {
  it("every meal passes the gates and no breakfast has three dishes", async () => {
    const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
    loadOwnerRun(k.kit.db, k.kit.emitChange, k.kit.sqlite);
    expect((await k.op("make_plan", { from: "2026-11-30", days: 3, household: OWNER_HOUSEHOLD })).ok).toBe(true);
    const score = scorePlan(k.kit.db, { from: "2026-11-30", to: "2026-12-02" });
    expect(score.meals.map((m) => m.slot).filter((s) => s === "Breakfast")).toHaveLength(3);
    expect(failed(score.meals)).toEqual([]);
    for (const d of listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-02" }).filter((x) => x.slot === "Breakfast")) expect(d.dishes.length).toBeLessThan(3);
  });
});

describe("a meal no candidate makes work: the least bad, asked in plain words", () => {
  it("a five-dish breakfast for a working morning, past a learned cut-off, is kept and asked about: the plan's question and a gap, never the score's words", async () => {
    // The model judges the morning's cooking far too much for the time (exp.10: a formula alone never fails a meal).
    const heavy = async (req: ModelRequest): Promise<ModelResult> => (req.purpose === "meal plan: score activities"
      ? { ok: true, model: "fake", json: { items: JSON.parse(req.user).items.map((x: { id: string }) => ({ id: x.id, score: 1, why: "five dishes before office" })) } } : model(req));
    const k = await boot({ model: heavy, now: () => new Date(2026, 10, 29, 10) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Meera", group: "adult" }, "t", ch);
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Idli" }, { kind: "Chutney" }, { kind: "Rice curry" }, { kind: "Vada" }, { kind: "Halwa" }] }] }, "t", ch);
    });
    applyProfileChanges(k.kit.db, k.kit.emitChange, Array.from({ length: 4 }, () => ({ change: "too_much_work" as const, quote: "too much work" })), "t");
    const household = { "household.people": [{ name: "Meera" }], "household.weekly": [{ person: "Meera", where: "office", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], from: "09:00", to: "18:00" }] };
    const r = await k.op("make_plan", { from: "2026-11-30", days: 1, household });
    expect(r.ok).toBe(true);
    // Not settled by the loop and no diagnosis answered: the plan's one question, in minutes of cooking.
    expect(r.gaps).toEqual([expect.objectContaining({ id: "meal:2026-11-30|breakfast", ask: expect.stringMatching(/^Monday breakfast needs about 1h\d\d of cooking\. Is that OK, or should I keep it simpler\?$/), topic: "meals" })]);
    expect(r.message).toContain(r.gaps[0].ask);
    expect(`${r.message} ${(r.unmet ?? []).join(" ")}`).not.toContain("a lot of cooking");
    const day = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-11-30" })[0];
    expect(day.dishes.length).toBeGreaterThanOrEqual(4);
    expect(day.note).toBeNull();
  });
});
