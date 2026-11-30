// Round 16 (owner: judgement is the model's, code places): a person's habit of their own dish is one thing whichever meals it
// was said at. The model judges how often a week and at which meals (fake here); code places it at most that often, never
// twice a day, never beside the family dish it stands in for; a failed call keeps the said share, logged.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { fakeBlocks, fakeHabits } from "./replay.fixture";
import { listHabits, placeHabit } from "./habits";
import type { ModelRequest, ModelResult } from "./model";
import { ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { itemsOf } from "./plates";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const SCHOOL = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;
const TIRED = "when he's tired we give him curd rice";

async function home(habits: (u: any) => ModelResult) {
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", u = JSON.parse(req.user);
    if (p.includes("how often habits come")) return habits(u);
    if (p.includes("how dishes are made")) return ok(fakeBlocks(u));
    if (p.includes("contain")) return ok(Object.fromEntries((u.dishes ?? []).map((d: string) => [d, {}])));
    if (p.includes("ingredients")) return ok({ dishes: (u.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
  const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const [name, group] of [["Ravi", "adult"], ["Uma", "adult"], ["Kiran", "child"]]) savePerson(tx, { name, group }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Rice curry" }, { kind: "Sabzi" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
    for (const [name, slot, kind] of [["Steamed rice", "Lunch", "Rice"], ["Sambar", "Lunch", "Rice curry"], ["Bhindi sabzi", "Lunch", "Sabzi"], ["Aloo gobi", "Lunch", "Sabzi"],
      ["Chapati", "Dinner", "Roti"], ["Dal tadka", "Dinner", "Dal"], ["Lauki sabzi", "Dinner", "Sabzi"]]) upsertLibrary(tx, { name, slot, kind, origin: "setup_named" }, "t", ch);
    addRule(tx, { hard: false, what: "packed", who: "Kiran", slots: ["Lunch"], days: [...SCHOOL], words: "Kiran's tiffin", quote: "Kiran takes a tiffin to school" }, "t", ch);
    // The same habit, read twice: at lunch and at dinner.
    for (const meal of ["Lunch", "Dinner"]) addRule(tx, { hard: false, what: "own", who: "Kiran", slots: [meal], frequency: "sometimes",
      items: itemsOf([{ parts: [{ kind: "Flavoured rice", dish: "Curd rice" }], share: null, said: TIRED }]), words: `Kiran's ${meal.toLowerCase()}`, quote: TIRED }, "t", ch);
  });
  const r = await k.op("make_plan", { week_start: "2026-11-30" });
  expect(r.ok).toBe(true);
  const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
  const curd = week.filter((d) => d.dishes.some((x) => x.dish === "Curd rice" && x.for_people.includes("Kiran")));
  return { k, r, week, curd };
}

describe("a habit of one's own dish: judged once, placed by code", () => {
  it("curd rice \"when he's tired\", said at lunch and at dinner: one habit, about 1 to 2 a week, never twice a day, never beside the rice it stands in for", async () => {
    const { k, curd } = await home((u) => ok(fakeHabits(u)));
    expect(listHabits(k.kit.db).size).toBe(1);
    expect(curd.length).toBeGreaterThanOrEqual(1);
    expect(curd.length).toBeLessThanOrEqual(2);
    expect(new Set(curd.map((d) => d.date)).size).toBe(curd.length);
    for (const d of curd) {
      expect(d.slot).toBe("Dinner");
      const his = d.dishes.filter((x) => (x.for_people.length ? x.for_people.includes("Kiran") : !x.not_for.includes("Kiran"))).map((x) => x.dish);
      expect(his.filter((x) => /^steamed rice$/i.test(x))).toEqual([]);
    }
  });
  it("judged once: the next plan asks nothing more of it", async () => {
    const calls: string[] = [];
    const { k } = await home((u) => { calls.push("habit"); return ok(fakeHabits(u)); });
    await k.op("make_plan", { week_start: "2026-12-07" });
    expect(calls).toEqual(["habit"]);
  });
  it("the model's call fails: the said share, logged, and the plan goes out", async () => {
    const { r } = await home(() => ({ ok: false, code: "unavailable", message: "down" }));
    expect(r.ok).toBe(true);
    expect(ruleImpacts("habits.fallback").at(-1)).toMatchObject({ quote: "unavailable", after: "said share" });
  });
  it("placing: at most the count less the days had already, only at its meals, never two a day, spread over the week", () => {
    const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].flatMap((date) => [{ date, slot: "Lunch" }, { date, slot: "Dinner" }]);
    const picked = placeHabit({ times_per_week: 2, meals: ["Dinner"], why: "" }, days, []);
    expect(picked.map((d) => d.slot)).toEqual(["Dinner", "Dinner"]);
    expect(new Set(picked.map((d) => d.date)).size).toBe(2);
    expect(placeHabit({ times_per_week: 2, meals: ["Dinner"], why: "" }, days, ["2026-12-02"])).toHaveLength(1);
  });
});
