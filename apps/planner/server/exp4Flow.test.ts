// Exp.4 (owner: "plan the whole set of days at once first and then score it and then go and review failures one by one"): a fake
// model only, neutral households. The range chosen in one request; a meal not right asked again alone with why; the week's new
// dishes kept by asking again for the extra dish only; a dish type never saved; a judged dish spread, never two days running;
// one day planned alone with the rest fixed; and a model with no answer never leaves a plan made by code alone.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listLibrary, listSlotDays, listSlots, upsertLibrary, upsertSlot } from "./slotStore";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import { PLAN_LATER_SAY } from "./makePlan";
import { repairByChoice, type Unit } from "./repair";
import type { PlanDay } from "./planDays";
import type { MealScore } from "./score/types";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
type Fake = (req: ModelRequest, user: any) => ModelResult | null;
const parse = (req: ModelRequest) => { try { return JSON.parse(req.user); } catch { return {}; } };

async function home(fake: Fake = () => null, opts: { strict?: boolean; lunch?: object[]; dinner?: object[] } = {}) {
  const k = await boot({ model: async (req) => fake(req, parse(req)) ?? ok({}), now: NOW, strictModel: opts.strict });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
    savePerson(tx, { name: "Tara", group: "child" }, "t", ch);
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Poha" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: (opts.lunch ?? [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }]) as never }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: (opts.dinner ?? [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }]) as never }, "t", ch);
    for (const n of ["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"]) for (const slot of ["Lunch", "Dinner"]) upsertLibrary(tx, { name: n, slot, kind: "Sabzi", origin: "setup_named" }, "t", ch);
  });
  clearRuleImpacts();
  clearSaveRefusals();
  return k;
}
/** A fake chooser: each day's meal of a request, the dishes `pick` gives (`u`: that meal's part of the request). */
const chooser = (pick: (day: any, u: any, user: any) => string[] | null): Fake => (req, user) =>
  req.purpose === "meal plan: choose dishes" ? ok({ meals: user.days.flatMap((d: any) => { const dishes = pick(d, user.meals.find((m: any) => m.meal === d.meal), user); return dishes ? [{ id: d.id, dishes, why: "test" }] : []; }) }) : null;
const roti = (u: any) => u.candidates.find((c: any) => c.kind === "Roti").dish;
const week = (k: Awaited<ReturnType<typeof home>>) => listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });

describe("a model with no answer never leaves a plan made by code alone", () => {
  it("the choice unavailable, even tried again: the plan answers it is taking longer and saves nothing", async () => {
    const asked: string[] = [];
    const k = await home((req) => { asked.push(req.purpose ?? ""); return req.purpose === "meal plan: choose dishes" ? { ok: false, code: "unavailable", message: "reasoning_only" } : null; }, { strict: true });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(false);
    expect(r.say).toBe(PLAN_LATER_SAY);
    expect(week(k)).toEqual([]);
    expect(asked.filter((p) => p === "meal plan: choose dishes").length).toBe(2);
    expect(ruleImpacts("model.retry").map((e) => e.quote)).toContain("meal plan: choose dishes");
    expect(ruleImpacts("model.unavailable").map((e) => e.quote)).toContain("meal plan: choose dishes");
  });
  it("an answer that does not check out is asked again for that meal only, with why; the second answer is placed", async () => {
    const asked: any[] = [];
    const pick = chooser((d, u) => (d.date === "2026-12-01" && d.meal === "Lunch" && !d.fix ? ["Pizza"] : d.meal === "Breakfast" ? [u.candidates[0].dish] : [roti(u), "Bhindi sabzi"]));
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(true);
    const again = asked[1];
    expect(again.days.map((d: any) => d.id)).toEqual(["2026-12-01|Lunch"]);
    expect(again.days[0].fix).toContain("Pizza is not on the list");
    expect(week(k).find((d) => d.date === "2026-12-01" && d.slot === "Lunch")!.dishes.map((x) => x.dish)).toContain("Bhindi sabzi");
    expect(ruleImpacts("mealChoice.fallback")).toEqual([]);
  });
});

describe("the whole range at once, then the week's checks", () => {
  it("a new dish past the week's setting is asked again alone, the meal's other dishes kept; the family's dishes stay", async () => {
    const asked: any[] = [];
    // Their plates name their sabzis: the catalog's other sabzis are new dishes.
    const lunch = [{ parts: [{ kind: "Roti" }, { kind: "Sabzi", dish: "Bhindi sabzi" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi", dish: "Lauki sabzi" }] }];
    const pick = chooser((d, u) => {
      if (d.meal === "Breakfast") return [u.candidates[0].dish];
      const fresh = u.candidates.filter((c: any) => !c.yours && c.kind === "Sabzi");
      // First, a new sabzi at every lunch; asked again, one of theirs.
      if (d.meal === "Lunch" && !d.fix) return [roti(u), fresh[new Date(d.date).getDate() % fresh.length].dish];
      return [...(d.keep ?? [roti(u)]), u.candidates.find((c: any) => c.yours && c.kind === "Sabzi").dish];
    });
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true, lunch, dinner: lunch });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 4 })).ok).toBe(true);
    expect(asked[0].new_allowed).toBe(2);
    const again = asked[1];
    expect(again.days.length).toBeGreaterThan(0);
    for (const d of again.days) {
      expect(d.keep.length).toBe(1);
      expect(d.fix.join(" ")).toContain("past the 2 new dishes");
    }
    // Asked again with no new dish left: only the family's own and the new ones kept.
    expect(again.meals.find((m: any) => m.meal === "Lunch").candidates.every((c: any) => c.yours || asked[0].days.some((x: any) => x.meal === "Lunch"))).toBe(true);
    const lunches = week(k).filter((d) => d.slot === "Lunch");
    const theirs = ["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"];
    const fresh = new Set(lunches.flatMap((d) => d.dishes.map((x) => x.dish)).filter((n) => !theirs.includes(n) && !/roti|chapati|phulka/i.test(n)));
    expect(fresh.size).toBeLessThanOrEqual(2);
    expect(lunches.every((d) => d.dishes.some((x) => /roti|chapati|phulka/i.test(x.dish)))).toBe(true);
    expect(ruleImpacts("mealChoice.fallback")).toEqual([]);
  });

  it("a dish they say comes twice a week is never on two days running, nor more than twice (asked again, then spread)", async () => {
    const asked: any[] = [];
    const lunch = [{ parts: [{ kind: "Rice" }, { kind: "Dal" }] }];
    // The model puts rajma on four lunches in a row and keeps it there when asked again: the plan's last word spreads it.
    const pick = chooser((d, u) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : d.meal === "Lunch" ? [u.candidates.find((c: any) => c.kind === "Rice").dish, "Rajma"] : [roti(u), "Bhindi sabzi"]));
    const k = await home((req, user) => {
      if (req.purpose === "meal plan: how often dishes come") return ok({ dishes: user.dishes.map((x: any) => ({ dish: x.dish, times_per_week: 2, meals: ["Lunch"], why: "their words" })) });
      if (req.purpose === "meal plan: choose dishes") asked.push(user);
      return pick(req, user);
    }, { lunch });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertLibrary(tx, { name: "Rajma", slot: "Lunch", kind: "Dal", origin: "setup_named", frequency: "twice a week" }, "t", ch);
      for (const n of ["Toor dal", "Moong dal"]) upsertLibrary(tx, { name: n, slot: "Lunch", kind: "Dal", origin: "setup_named" }, "t", ch);
      upsertLibrary(tx, { name: "Steamed rice", slot: "Lunch", kind: "Rice", origin: "setup_named" }, "t", ch);
    });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 4 })).ok).toBe(true);
    expect(asked[1].days.some((d: any) => d.fix.some((f: string) => /Rajma two days running/.test(f)))).toBe(true);
    const days = week(k).filter((d) => d.slot === "Lunch" && d.dishes.some((x) => x.dish === "Rajma")).map((d) => d.date!).sort();
    expect(days.length).toBeLessThanOrEqual(2);
    for (let i = 1; i < days.length; i++) expect(Date.parse(days[i]) - Date.parse(days[i - 1])).toBeGreaterThan(86_400_000);
    expect(ruleImpacts("dishFrequency.spread").length).toBeGreaterThan(0);
  });

  it("a food the model judged a kind of dish (\"Aloo\" saved as the lunch's sabzi) is never planned as a dish, the fill's path too", async () => {
    // No choice answered: the test's fill stands in (in production the plan would wait for the model).
    const k = await home((req, user) => req.purpose === "meal plan: dish or kind of dish" ? ok({ names: user.names.map((x: any) => ({ name: x.name, is: x.name === "Aloo" ? "kind" : "dish" })) }) : null);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertLibrary(tx, { name: "Aloo", slot: "Lunch", kind: "Sabzi", origin: "setup_named", frequency: "usually" }, "t", ch));
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    const all = week(k).flatMap((d) => d.dishes.map((x) => x.dish));
    expect(all.filter((n) => /^aloo$/i.test(n))).toEqual([]);
    expect(saveRefusals()).toEqual([]);
    // The model's word is kept: the row is the lunch's sabzi's words now, never a dish of the library.
    expect(listLibrary(k.kit.db).filter((r) => r.name === "Aloo")).toEqual([]);
    expect(JSON.stringify(listSlots(k.kit.db).find((x) => x.name === "Lunch")!.templates)).toContain("aloo");
  });

  it("one day planned alone: one request for that day, the planned days around it fixed and shown", async () => {
    const asked: any[] = [];
    const pick = chooser((d, u) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : [roti(u), d.meal === "Lunch" ? "Lauki sabzi" : "Bhindi sabzi"]));
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 4 })).ok).toBe(true);
    const before = week(k).filter((d) => d.date !== "2026-12-01").map((d) => [d.date, d.slot, d.dishes.map((x) => x.dish)]);
    asked.length = 0;
    expect((await k.op("make_plan", { from: "2026-12-01", days: 1, keep_edited: true })).ok).toBe(true);
    const first = asked.filter((x) => !x.days.some((d: any) => d.fix));
    expect(first.length).toBe(1);
    expect([...new Set(first[0].days.map((d: any) => d.date))]).toEqual(["2026-12-01"]);
    expect(Object.keys(first[0].planned_around)).toEqual(expect.arrayContaining(["2026-11-30", "2026-12-02", "2026-12-03"]));
    expect(week(k).filter((d) => d.date !== "2026-12-01").map((d) => [d.date, d.slot, d.dishes.map((x) => x.dish)])).toEqual(before);
  });
});

describe("the repair chooses again only the failing unit, smallest first", () => {
  const day = (date: string, people = ["A", "B"]): PlanDay => ({ date, slot: "Dinner", people, guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false, fixed: false,
    why: [], fasting: [], dishes: ["Chapati", "Lauki sabzi"], note: null });
  const score = (d: PlanDay, low: string[]): MealScore => ({ date: d.date, slot: d.slot, gates: [], valid: true, weights: { household: 25, people: 25, variety: 25, ease: 25 },
    scores: { household: 8, people: low.length ? 3 : 8, variety: 8, ease: 8, person: Object.fromEntries(d.people.map((p) => [p, low.includes(p) ? 3 : 8])) },
    overall: low.length ? 5 : 8, reasons: low.map((p) => `person ${p} 3: the sabzi is one ${p} does not eat`) });
  it("one person below their bar: their plate alone is chosen again; a meal that passes is never asked", async () => {
    const mon = day("2026-11-30"), tue = day("2026-12-01");
    let fixed = false;
    const units: Unit[] = [];
    const pending = await repairByChoice([mon, tue], {
      score: () => new Map([["2026-11-30|dinner", score(mon, [])], ["2026-12-01|dinner", score(tue, fixed ? [] : ["B"])]]),
      bar: () => 6, apply: (d, c) => { d.dishes = [...c.dishes]; }, snapshot: (d) => ({ dishes: [...d.dishes], why: "as it was" }), log: () => {},
      rechoose: async (u) => { units.push(u); fixed = true; u.days[0].dishes = ["Chapati", "Lauki sabzi", "Bhindi sabzi"]; return "applied"; },
      rescore: async () => {} });
    expect(units.map((u) => ({ kind: u.kind, who: u.who, days: u.days.map((d) => d.date) }))).toEqual([{ kind: "plate", who: "B", days: ["2026-12-01"] }]);
    expect(units[0].fix.join(" ")).toContain("does not eat");
    expect(pending).toEqual([]);
  });
  it("a plate not made right goes up to the meal; a meal that only gets worse is put back", async () => {
    const tue = day("2026-12-01");
    const units: Unit[] = [];
    const pending = await repairByChoice([tue], {
      score: () => new Map([["2026-12-01|dinner", score(tue, tue.dishes.includes("Bhindi sabzi") ? ["A", "B"] : ["B"])]]),
      bar: () => 6, apply: (d, c) => { d.dishes = [...c.dishes]; }, snapshot: (d) => ({ dishes: [...d.dishes], why: "as it was" }), log: () => {},
      rechoose: async (u) => { units.push(u); if (u.kind === "meal") u.days[0].dishes = ["Chapati", "Bhindi sabzi"]; return u.kind === "plate" ? "refused" : "applied"; },
      rescore: async () => {} });
    expect(units.map((u) => u.kind)).toEqual(["plate", "meal"]);
    expect(tue.dishes).toEqual(["Chapati", "Lauki sabzi"]);
    expect(pending.map((p) => p.day.date)).toEqual(["2026-12-01"]);
  });
});
