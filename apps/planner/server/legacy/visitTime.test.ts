// Round 16 (owner: judgement is the model's): a cook's visit is the model's estimate of its meals made together (what runs in
// parallel, the rough work of each dish), not the dishes' minutes summed. Fake model here; a failed call keeps the sum, logged.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { getHouse } from "./family";
import { fakeBlocks } from "./replay.fixture";
import type { ModelRequest, ModelResult } from "./model";
import { ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { scorePlan } from "./score/scorePlan";
import { listVisits } from "./visitTime";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** The fake estimate: a morning of idli and a rice, sambar, sabzi and curd lunch is about an hour; anything else 30 minutes. */
const hour = (u: any) => ok({ visits: (u.visits ?? []).map((v: any) => ({ key: v.key, minutes: v.meals.length > 1 ? 60 : 30, why: "rice and sambar in the cooker while the sabzi cooks" })) });

async function home(visits: (u: any) => ModelResult) {
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", u = JSON.parse(req.user);
    if (p.includes("cooking time per visit")) return visits(u);
    if (p.includes("how dishes are made")) return ok(fakeBlocks(u));
    if (p.includes("contain")) return ok(Object.fromEntries((u.dishes ?? []).map((d: string) => [d, {}])));
    if (p.includes("ingredients")) return ok({ dishes: (u.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
  const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Ravi", "Uma"]) savePerson(tx, { name: n, group: "adult" }, "t", ch);
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Idli", dish: "Idli" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Rice curry" }, { kind: "Sabzi" }, { kind: "Curd" }] }] }, "t", ch);
    for (const [name, slot, kind] of [["Idli", "Breakfast", "Idli"], ["Steamed rice", "Lunch", "Rice"], ["Sambar", "Lunch", "Rice curry"], ["Bhindi sabzi", "Lunch", "Sabzi"], ["Beans sabzi", "Lunch", "Sabzi"],
      ["Curd", "Lunch", "Curd"]]) upsertLibrary(tx, { name, slot, kind, origin: "setup_named" }, "t", ch);
  });
  getHouse(k.kit.db);
  k.kit.sqlite.query("UPDATE house SET cook_name = ?, cook_days = ?, cook_arrival = ?").run("Cook", "[]", JSON.stringify([{ at: "07:30", meals: ["Breakfast", "Lunch"] }]));
  const r = await k.op("make_plan", { week_start: "2026-11-30" });
  expect(r.ok).toBe(true);
  return { k, r };
}

describe("a cook's visit, estimated by the model", () => {
  it("the cook's morning (idli, then rice, sambar, sabzi and curd) is about an hour: no ease note, the estimate is the score's", async () => {
    const { k, r } = await home(hour);
    expect(listVisits(k.kit.db).size).toBeGreaterThan(0);
    const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    for (const d of week) expect(d.note ?? "").not.toMatch(/bigger cook/);
    expect(r.message).not.toMatch(/bigger cook|Is that OK, or should I keep it simpler/);
    const lunch = scorePlan(k.kit.db, { from: "2026-11-30", to: "2026-11-30" }, { today: "2026-11-29" }).meals.find((m) => m.slot === "Lunch")!;
    expect(lunch.reasons.find((x) => x.startsWith("ease prep_fit"))).toMatch(/about 60 min of cooking in 60 min.*in the cooker/);
  });
  it("the model's call fails: the summed minutes, logged, and the plan goes out", async () => {
    const { r } = await home(() => ({ ok: false, code: "unavailable", message: "down" }));
    expect(r.ok).toBe(true);
    expect(ruleImpacts("visits.fallback").at(-1)).toMatchObject({ quote: "unavailable", after: "summed minutes" });
  });
});
