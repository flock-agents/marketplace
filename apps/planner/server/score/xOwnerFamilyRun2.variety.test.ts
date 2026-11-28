// The owner's family's second live run (xOwnerFamilyRun2.fixture.ts), planned again with a fake model: its week had eggs at
// breakfast 5 mornings of 7 and paneer on 6 days ("uttapam or dosa every week", "omelets or boiled eggs, or sometimes
// scrambled"; "roti sabzi mostly, sometimes she'll add paneer or dal"). Owner, 28 Nov: "eggs a few times a week unless they
// said daily; paneer 2-3 times", the protein sides taking turns; Evani's calories are the ghee Kritika gives her portion (her
// note "add ghee or paneer"), at every meal, not only on paneer days. Checked against the run's own week, scored the same way.
import { beforeAll, describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { catalogItem } from "../kinds";
import { FOOD_WEEK_DAYS, mainFoods } from "../mainFoods";
import type { ModelRequest, ModelResult } from "../model";
import { listSlotDays } from "../slotStore";
import { keepsGoal } from "./factors";
import { scorePlan } from "./scorePlan";
import { loadRun2, loadRun2Plan, R2_FROM, R2_HOUSEHOLD, R2_TO, R2_TODAY } from "./xOwnerFamilyRun2.fixture";

/** The fake model: nothing read in a dish but egg in an egg dish, no guests, no calendar, every recipe salt. */
async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("carefully")) return ok({ dishes: user.dishes.map((d: string) => ({ dish: d, has: [] })) });
  if (p.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, t === "egg" && /egg|omelet/i.test(d)]))])));
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}

type Scored = ReturnType<typeof scorePlan>;
/** The fixture's family in a fresh planner, its week as `plan` makes it; the week's meals and their score. */
async function week(plan: (k: Awaited<ReturnType<typeof boot>>) => Promise<void> | void) {
  const k = await boot({ model, now: () => R2_TODAY });
  loadRun2(k.kit.db, k.kit.emitChange, k.kit.sqlite);
  await plan(k);
  const days = listSlotDays(k.kit.db, { from: R2_FROM, to: R2_TO });
  const at = (slot: string) => days.filter((d) => d.slot === slot).map((d) => d.dishes.map((x) => x.dish));
  return { at, score: scorePlan(k.kit.db, { from: R2_FROM, to: R2_TO }, { household: R2_HOUSEHOLD }) };
}
type Week = Awaited<ReturnType<typeof week>>;
const meanOf = (s: Scored, part: "people" | "variety") => s.meals.reduce((n, m) => n + m.scores[part], 0) / s.meals.length;
const variety = (s: Scored) => meanOf(s, "variety");
const isEgg = (dish: string) => /egg|omelet/i.test(dish);
const hasPaneer = (dish: string) => mainFoods(dish).includes("paneer") || /paneer/i.test(dish);
const kindOf = (dish: string) => catalogItem(dish)?.kind.name ?? null;

describe("the owner's family's second run: eggs and paneer a few days a week, the protein sides taking turns", () => {
  let now: Week, run: Week;
  beforeAll(async () => {
    now = await week(async (k) => { await k.op("make_plan", { from: R2_FROM, days: 7, household: R2_HOUSEHOLD }); });
    run = await week((k) => loadRun2Plan(k.kit.db, k.kit.emitChange));
  });

  it("eggs on a few mornings; the others are their cuisine's everyday breakfasts", () => {
    const breakfasts = now.at("Breakfast").flat();
    expect(run.at("Breakfast").flat().filter(isEgg).length).toBeGreaterThan(FOOD_WEEK_DAYS);
    expect(breakfasts.filter(isEgg).length).toBeLessThanOrEqual(FOOD_WEEK_DAYS);
    expect(new Set(breakfasts.map(kindOf).filter((k) => ["Poha", "Upma", "Paratha"].includes(k ?? ""))).size).toBeGreaterThanOrEqual(2);
  });
  it("paneer on a few days, not six", () => {
    const days = (w: Week) => w.at("Lunch").map((l, i) => [...l, ...w.at("Dinner")[i]]).filter((ds) => ds.some(hasPaneer)).length;
    expect(days(run)).toBeGreaterThan(FOOD_WEEK_DAYS);
    expect(days(now)).toBeLessThanOrEqual(FOOD_WEEK_DAYS);
  });
  it("the protein beside the roti and sabzi is not always paneer: a dal, curd or chana among them", () => {
    const protein = [...now.at("Lunch"), ...now.at("Dinner")].flat().filter((d) => ["Dal", "Gravy", "Curd", "Raita", "Egg"].includes(kindOf(d) ?? ""));
    expect(protein.some((d) => ["Dal", "Curd", "Raita"].includes(kindOf(d)!))).toBe(true);
    expect(protein.every(hasPaneer)).toBe(false);
  });
  it("Evani's ghee keeps her calories at every meal; one morning's filler is a paratha for them, the everyday breakfasts stay", () => {
    expect(now.score.meals.filter((m) => "Evani" in m.scores.person).every((m) => m.reasons.some((r) => /Evani: (1 of 1 goals on the plate|0 of 1 goals on the plate, 1 by their note)/.test(r)))).toBe(true);
    const breakfasts = now.at("Breakfast").flat();
    expect(breakfasts.filter((d) => keepsGoal("high_calorie", { name: d, kind: kindOf(d) })).length).toBe(1);
    expect(new Set(breakfasts.map(kindOf).filter((k) => ["Poha", "Upma", "Paratha"].includes(k ?? ""))).size).toBeGreaterThanOrEqual(2);
  });
  it("People recovers (6.7 with paneer capped and her ghee not counted): no one below 7 at any meal; what is left of the run's 8.7 is its five egg mornings, kept to a few by the owner's rule", () => {
    expect(meanOf(now.score, "people")).toBeGreaterThan(8);
    expect(Math.min(...now.score.meals.map((m) => m.scores.people))).toBeGreaterThanOrEqual(7);
  });
  it("every meal the run's week had right is still right, Variety is higher and the week's score no lower", () => {
    const valid = (s: Scored) => new Set(s.meals.filter((m) => m.valid).map((m) => `${m.date} ${m.slot}`));
    const was = valid(run.score), is = valid(now.score);
    for (const m of was) expect(is.has(m)).toBe(true);
    expect(variety(now.score)).toBeGreaterThan(variety(run.score));
    expect(now.score.mean).toBeGreaterThanOrEqual(run.score.mean);
  });
});
