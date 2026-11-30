// The owner's family run (x-owner-family, 27 Nov; xOwnerFamily.fixture.ts) planned again with a fake model and scored against
// the plan that run saved: a weekly dosa breakfast beside other everyday breakfasts, a rice day, dal and paneer on the side for
// the two who want more protein, egg dishes some days but never while the parents stay, common sabzis a five-year-old eats.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest, ModelResult } from "../model";
import { catalogItem } from "../kinds";
import { mainFoods } from "../mainFoods";
import { listSlotDays } from "../slotStore";
import { scorePlan } from "./scorePlan";
import { loadRunPlan, loadXOwnerFamily, X_FROM, X_HOUSEHOLD, X_TO, X_TODAY } from "./xOwnerFamily.fixture";
import { PARTS, type MealScore } from "./types";

async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("carefully")) return ok({ dishes: user.dishes.map((d: string) => ({ dish: d, has: [] })) });
  if (p.includes("contain")) return ok({});
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}

const mean = (xs: number[]) => Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100;
const parts = (ms: MealScore[]) => Object.fromEntries(PARTS.map((k) => [k, mean(ms.map((m) => m.scores[k]))])) as Record<(typeof PARTS)[number], number>;
const kindOf = (dish: string) => catalogItem(dish)?.kind.name ?? null;

async function before() {
  const k = await boot({ model, now: () => X_TODAY });
  loadXOwnerFamily(k.kit.db, k.kit.emitChange, k.kit.sqlite);
  loadRunPlan(k.kit.db, k.kit.emitChange);
  return scorePlan(k.kit.db, { from: X_FROM, to: X_TO }, { household: X_HOUSEHOLD });
}
async function after() {
  const k = await boot({ model, now: () => X_TODAY });
  loadXOwnerFamily(k.kit.db, k.kit.emitChange, k.kit.sqlite);
  const r = await k.op("make_plan", { from: X_FROM, days: 7, household: X_HOUSEHOLD });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const week = listSlotDays(k.kit.db, { from: X_FROM, to: X_TO });
  return { r, week, at: (slot: string) => week.filter((d) => d.slot === slot), score: scorePlan(k.kit.db, { from: X_FROM, to: X_TO }, { household: X_HOUSEHOLD }) };
}

describe("the owner's family run, planned again", () => {
  it("scores better than the plan the run saved on Household, People and Variety, Ease within a point, every meal valid", async () => {
    const was = await before(), now = await after();
    const a = parts(was.meals), b = parts(now.score.meals);
    expect(now.score.meals.filter((m) => !m.valid).map((m) => `${m.date} ${m.slot}: ${m.reasons[0]}`)).toEqual([]);
    expect(b.household).toBeGreaterThan(a.household);
    // Round 14: protein from the catalog's sources (idli's urad dal, sambar's dal count too) lifts the saved plan's People as well.
    expect(b.people).toBeGreaterThan(a.people + 0.5);
    expect(b.variety).toBeGreaterThan(a.variety);
    // Fuller lunches and dinners (a dal, a paneer on the side) cost a little Ease, never past a point.
    expect(b.ease).toBeGreaterThanOrEqual(a.ease - 1);
    expect(now.score.mean).toBeGreaterThan(was.mean);
  });

  it("breakfast: their dosa or uttapam about once a week, the other days common breakfasts of their style, an egg one but never while the parents stay", async () => {
    const { at } = await after();
    const kinds = at("Breakfast").map((d) => kindOf(d.dishes[0].dish));
    expect(kinds.filter((k) => k === "Dosa").length).toBeLessThanOrEqual(2);
    expect(new Set(kinds).size).toBeGreaterThanOrEqual(5);
    const eggDays = at("Breakfast").filter((d) => d.dishes.some((x) => kindOf(x.dish) === "Egg")).map((d) => d.date ?? "");
    expect(eggDays.length).toBeGreaterThan(0);
    for (const d of eggDays) expect(d < "2026-12-04").toBe(true);
  });

  it("lunch and dinner: rice and dal once, dal on other days too, and no egg anywhere while the parents stay", async () => {
    const { at, week } = await after();
    const rice = at("Lunch").filter((d) => d.dishes.some((x) => kindOf(x.dish) === "Rice"));
    expect(rice).toHaveLength(1);
    expect(rice[0].dishes.some((x) => kindOf(x.dish) === "Dal")).toBe(true);
    const dalDays = new Set([...at("Lunch"), ...at("Dinner")].filter((d) => d.dishes.some((x) => kindOf(x.dish) === "Dal")).map((d) => d.date));
    expect(dalDays.size).toBeGreaterThanOrEqual(3);
    for (const d of week.filter((x) => (x.date ?? "") >= "2026-12-04")) for (const x of d.dishes) expect(catalogItem(x.dish)?.item.contains ?? [], `${d.date} ${x.dish}`).not.toContain("egg");
  });

  it("the protein and the ghee on the plate: a paneer or dal beside a plain roti-sabzi a few times a week", async () => {
    const { week } = await after();
    const sides = week.filter((d) => d.slot !== "Breakfast" && d.dishes.length >= 3 && d.dishes.some((x) => /paneer/i.test(x.dish) || kindOf(x.dish) === "Dal"));
    expect(sides.length).toBeGreaterThanOrEqual(3);
  });

  it("everyday sabzis a five-year-old eats: never a rarely cooked vegetable, karela or a very hot dish none of them named", async () => {
    const { week } = await after();
    for (const d of week) for (const x of d.dishes) {
      const hit = catalogItem(x.dish);
      expect(hit?.item.tier, x.dish).not.toBe("rare");
      expect(hit?.item.kids, x.dish).not.toBe(false);
    }
  });

  it("no main food twice in a day (Friday was aloo paratha, aloo methi and aloo bhaji): potato, paneer once a day at most", async () => {
    const { week } = await after();
    for (const date of new Set(week.map((d) => d.date))) {
      const foods = week.filter((d) => d.date === date).flatMap((d) => [...new Set(d.dishes.flatMap((x) => mainFoods(x.dish)))]);
      expect(foods.filter((f, i) => foods.indexOf(f) !== i), date ?? "").toEqual([]);
    }
  });

  it("All week: one short line for the house and each person or group", async () => {
    const { r } = await after();
    const line = (r.message as string).split("\n").find((l) => l.startsWith("All week:"))!;
    expect(line).toBe("All week: Yogesh and Kritika: extra protein like paneer or dal on the side. Evani: more ghee. Less oil.");
  });
});
