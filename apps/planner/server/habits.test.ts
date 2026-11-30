// Round 16 (owner: judgement is the model's, code places): a person's habit of their own dish is one thing whichever meals it
// was said at. The model judges how often a week and at which meals (fake here); code places it at most that often at those
// meals, spread over the week; beside or in place of a dish is the meal's score and the family's word, never a code rule. A
// failed call keeps the said share, logged.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { fakeBlocks, fakeDishFrequencies, fakeHabits } from "./replay.fixture";
import { listHabits, placeHabit } from "./habits";
import type { ModelRequest, ModelResult } from "./model";
import { ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { itemsOf } from "./plates";
import { swapPlate } from "./update";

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
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Idli", dish: "Idli" }] }] }, "t", ch);
    upsertLibrary(tx, { name: "Idli", slot: "Breakfast", kind: "Idli", origin: "setup_named" }, "t", ch);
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
  it("curd rice \"when he's tired\", said at lunch and at dinner: one habit, at most its judged count, at its judged meal", async () => {
    const { k, curd } = await home((u) => ok(fakeHabits(u)));
    expect(listHabits(k.kit.db).size).toBe(1);
    expect(curd.length).toBeGreaterThanOrEqual(1);
    expect(curd.length).toBeLessThanOrEqual(2);
    for (const d of curd) expect(d.slot).toBe("Dinner");
  });
  it("judged for breakfast and lunch (a box at lunch on school days): it may go in his tiffin, beside the family's dishes", async () => {
    const { curd } = await home((u) => ok({ habits: u.habits.map((h: any) => ({ key: h.key, times_per_week: 3, meals: ["Breakfast", "Lunch"], why: "quick when short on time" })) }));
    expect(curd.length).toBeGreaterThanOrEqual(1);
    expect(curd.length).toBeLessThanOrEqual(3);
    for (const d of curd) expect(["Breakfast", "Lunch"]).toContain(d.slot);
    // Breakfast too, though the family said it only at lunch and dinner: the judgement's meals, placed.
    expect(curd.some((d) => d.slot === "Breakfast")).toBe(true);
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
  it("placing: at most the count less the days had already, only at its meals, spread over the week", () => {
    const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].flatMap((date) => [{ date, slot: "Lunch" }, { date, slot: "Dinner" }]);
    const picked = placeHabit({ times_per_week: 2, meals: ["Dinner"], why: "" }, days, []);
    expect(picked.map((d) => d.slot)).toEqual(["Dinner", "Dinner"]);
    expect(new Set(picked.map((d) => d.date)).size).toBe(2);
    expect(placeHabit({ times_per_week: 2, meals: ["Dinner"], why: "" }, days, ["2026-12-02"])).toHaveLength(1);
  });
});

describe("how often a family dish comes: judged by the model, placed by code", () => {
  const RAJMA = "we do rajma chawal twice a week";
  async function rajma(freq: (u: any) => ModelResult, o: { onPlate?: boolean } = {}) {
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      const p = req.purpose ?? "", u = JSON.parse(req.user);
      if (p.includes("how often dishes come")) return freq(u);
      if (p.includes("how dishes are made")) return ok(fakeBlocks(u));
      if (p.includes("contain")) return ok(Object.fromEntries((u.dishes ?? []).map((d: string) => [d, {}])));
      if (p.includes("ingredients")) return ok({ dishes: (u.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
      return ok({});
    };
    const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Ravi", "Uma"]) savePerson(tx, { name: n, group: "adult" }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Rice curry" }, { kind: "Sabzi" }, { kind: "Curd" }], share: "usually", said: "mostly" },
        { parts: [{ kind: "Rice" }, { kind: "Dal" }], share: "rarely", said: null },
        ...(o.onPlate ? [{ parts: [{ kind: "Rice" }, { kind: "Dal", sub: "Rajma/Chole", dish: "Rajma", words: "rajma" }, { kind: "Curd" }], share: "2/week", said: RAJMA }] : [])] }, "t", ch);
      for (const [name, kind, sub] of [["Steamed rice", "Rice", null], ["Sambar", "Rice curry", null], ["Bhindi sabzi", "Sabzi", null], ["Aloo gobi", "Sabzi", null], ["Curd", "Curd", null], ["Dal tadka", "Dal", "Dal"]])
        upsertLibrary(tx, { name: name!, slot: "Lunch", kind: kind!, sub, origin: "setup_named" }, "t", ch);
      upsertLibrary(tx, { name: "Rajma", slot: "Lunch", kind: "Dal", sub: "Rajma/Chole", origin: "setup_named", ...(o.onPlate ? {} : { frequency: "2/week", said: RAJMA }) }, "t", ch);
    });
    const r = await k.op("make_plan", { week_start: "2026-11-30" });
    expect(r.ok).toBe(true);
    return { k, rajmas: listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.dishes.some((x) => x.dish === "Rajma")) };
  }
  it("\"rajma chawal twice a week\": the model says twice a week at lunch, and the week has it twice, with its rice", async () => {
    const { rajmas } = await rajma((u) => ok(fakeDishFrequencies(u)));
    expect(rajmas.length).toBe(2);
    for (const d of rajmas) { expect(d.slot).toBe("Lunch"); expect(d.dishes.map((x) => x.dish)).toContain("Steamed rice"); }
  });
  it("a plate they name with its rice (\"rajma chawal\") keeps one rice, never the plate's and theirs", async () => {
    const { k } = await rajma((u) => ok(fakeDishFrequencies(u)));
    const day = listSlotDays(k.kit.db, { from: "2026-12-02", to: "2026-12-02" }).find((d) => d.slot === "Lunch")!;
    const out = day.dishes.find((x) => x.dish !== "Steamed rice")!.dish;
    const made = swapPlate(k.kit.db, day, out, ["rajma", "rice"], []);
    expect(made.filter((x) => /rice/i.test(x) && !/rajma/i.test(x))).toHaveLength(1);
    expect(made).toContain("Rajma");
  });
  it("said only on the meal's plate (setup words \"rajma chawal maybe twice a week\"): judged from the plate's words, twice in the first plan", async () => {
    const asked: unknown[] = [];
    const { rajmas } = await rajma((u) => { asked.push(u); return ok(fakeDishFrequencies(u)); }, { onPlate: true });
    expect(JSON.stringify(asked)).toContain(RAJMA);
    expect(rajmas.length).toBe(2);
  });
  it("an answer that judges none of the dishes is asked once more; still none: the said word, logged", async () => {
    let calls = 0;
    await rajma(() => { calls++; return ok({ dishes: [{ dish: "Something else", times_per_week: 3, meals: ["Lunch"] }] }); });
    expect(calls).toBe(2);
    expect(ruleImpacts("dishFrequency.unmatched").length).toBeGreaterThan(0);
    expect(ruleImpacts("dishFrequency.retry").length).toBe(1);
    expect(ruleImpacts("dishFrequency.fallback").at(-1)).toMatchObject({ after: "said word" });
  });
  it("the model's call fails: the said word, logged", async () => {
    await rajma(() => ({ ok: false, code: "unavailable", message: "down" }));
    expect(ruleImpacts("dishFrequency.fallback").at(-1)).toMatchObject({ quote: "unavailable", after: "said word" });
  });
});
