// How many model calls an operation makes (perf, 27 Nov: a Butler turn of 231 s after "breakfast too carb heavy", set_rule
// 19 s and make_plan 6 to 12 s a call, each with several model calls). Each answer says it in `timing`. A typical house: three
// people, veg, a child's peanut allergy, breakfast, lunch and dinner, a few dishes of theirs at each.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { fakeBlocks, fakeVisits } from "./replay.fixture";
import { WEEK_PURPOSE } from "./score/atoms";

const calls: string[] = [];
const model = async (req: ModelRequest): Promise<ModelResult> => {
  const u = JSON.parse(req.user);
  // A choice asked again (one unit with what was noticed, or a meal with its earlier plate) is told apart from the range's.
  calls.push(`${req.purpose ?? ""}${req.purpose === "meal plan: choose dishes" && u.days?.some((d: any) => d.findings || d.chosen_before) ? " (repair)" : ""}`);
  if ((req.purpose ?? "").includes("ingredients"))
    return { ok: true, model: "f", json: { dishes: u.dishes.map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "atta", amount: 50 * d.people, unit: "g", tags: [] }] })) } };
  if ((req.purpose ?? "").includes("how dishes are made")) return { ok: true, model: "f", json: fakeBlocks(u) };
  if ((req.purpose ?? "").includes("cooking time per visit")) return { ok: true, model: "f", json: fakeVisits(u) };
  return { ok: true, model: "f", json: {} };
};

async function house() {
  const k = await boot({ now: () => new Date(2026, 10, 27, 11, 0), model });
  for (const [name, group] of [["Meera", "adult"], ["Rohan", "adult"], ["Kabir", "child"]]) await k.op("set_person", { name, group });
  await k.op("set_rule", { hard: true, what: "veg", quote: "All vegetarian" });
  await k.op("set_rule", { hard: true, what: "avoid", who: "Kabir", items: ["peanut"], quote: "Kabir is allergic to peanuts" });
  for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) await k.op("set_slot", { name, kind: "main", order });
  const dishes = { Breakfast: ["Kanda poha", "Rava upma", "Idli"], Lunch: ["Dal tadka", "Aloo gobi", "Bhindi sabzi"], Dinner: ["Palak paneer", "Aloo matar"] };
  for (const [slot, names] of Object.entries(dishes)) for (const name of names) {
    const r = await k.op("add_dish", { name, slot });
    expect(r.timing.model_calls).toBe(0);
  }
  expect(calls).toEqual([]);
  return k;
}

describe("model calls per operation", () => {
  it("a plan asks the ingredients in one batch however many days; a rule change makes none and names the meals to plan again", async () => {
    const k = await house();
    // Beside the ingredients, one judgement of how the dishes new to the plan are made (blocks.ts) and the cook's sessions
    // estimated, before and after the repair (visitTime.ts): each kept, asked again only for what is new.
    for (const [plan, requests, meals] of [[{ from: "2026-11-27", days: 3 }, 1, 9], [{ from: "2026-11-30", days: 4 }, 1, 12], [{ week_start: "2026-11-30" }, 2, 21]] as const) {
      calls.length = 0;
      const r = await k.op("make_plan", plan);
      expect(r.ok, JSON.stringify(plan)).toBe(true);
      // `calls` is every question the fake answered; a joint call (jointCall.ts) asks several in one request, counted once.
      expect(r.timing.model_calls).toBeLessThanOrEqual(calls.length);
      expect(r.timing.by_purpose["meal plan: scores"] ?? 0, JSON.stringify(plan)).toBeLessThanOrEqual(requests);
      // Exp.4: the model chooses every meal of the range at once (a range of up to 4 days one request, a week two, split by
      // days), and scores them atomically (every kind of question its own section of one request for the range, each asked once a
      // run); each meal still not right is chosen again alone, one request a unit (here the fake chooses nothing: at most a plate
      // and the meal, a meal); the rest as before.
      const choose = calls.filter((p) => p === "meal plan: choose dishes"), again = calls.filter((p) => p === "meal plan: choose dishes (repair)");
      const atoms = calls.filter((p) => p.startsWith("meal plan: score "));
      expect(choose.length, JSON.stringify(plan)).toBeLessThanOrEqual(requests);
      expect(again.length, JSON.stringify(plan)).toBeLessThanOrEqual(2 * meals);
      expect(atoms.length, JSON.stringify(plan)).toBeLessThanOrEqual(16);
      expect(calls.length - choose.length - again.length - atoms.length, JSON.stringify(plan)).toBeLessThanOrEqual(4);
    }
    // Every dish has its ingredients, each day its share for the people there.
    for (const d of k.rows("slot_dishes") as any[]) expect((k.rows("dish_ingredients") as any[]).some((i) => i.slot_dish_id === d.id), d.dish).toBe(true);

    calls.length = 0;
    const note = await k.op("set_rule", { hard: false, what: "note", quote: "breakfast too carb heavy" });
    const dairy = await k.op("set_rule", { hard: true, what: "avoid", items: ["dairy"], quote: "no dairy at home now" });
    expect(calls).toEqual([]);
    expect([note.timing.model_calls, dairy.timing.model_calls]).toEqual([0, 0]);
    expect(dairy.stale.length).toBeGreaterThan(0);

    // The stale meals run past a Monday: one ingredients call a week, and a contents read only for dishes never read.
    calls.length = 0;
    const again = await k.op("make_plan", { meals: dairy.stale });
    expect(again.ok).toBe(true);
    expect(again.replanned.length).toBeGreaterThan(0);
    expect(calls.filter((c) => c.includes("ingredients")).length).toBeLessThanOrEqual(2);
    // (beside them, the sessions the re-plan changed estimated, two weeks: one call each, kept)
    // (the week question is a section of the scores' first request: no call of its own)
    const judged = (c: string) => c.startsWith("meal plan: choose dishes") || c.startsWith("meal plan: score ") || c === WEEK_PURPOSE;
    // (a week's change of a few meals: one request a week it touches)
    expect(calls.filter((c) => c === "meal plan: choose dishes").length).toBeLessThanOrEqual(2);
    expect(calls.filter((c) => !c.includes("cooking time per visit") && !judged(c)).length).toBeLessThanOrEqual(3);
    expect(calls.filter((c) => c.includes("cooking time per visit")).length).toBeLessThanOrEqual(4);
    expect(again.timing.model_calls).toBeLessThanOrEqual(calls.length);
  });
});
