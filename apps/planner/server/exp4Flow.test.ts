// Exp.4 (owner: "plan the whole set of days at once first and then score it and then go and review failures one by one"): a fake
// model only, neutral households. The range chosen in one request; a meal with findings asked about once alone, with its earlier
// plate and what code noticed (a dish not listed, a new dish past the week's, a dish that reads like a kind of dish), and the
// model's answer placed as it is (exp.6); a dish type on the fill's fallback plate never saved; a judged dish spread, never two
// days running; one day planned alone with the rest fixed; and a model with no answer never leaves a plan made by code alone.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listLibrary, listSlotDays, listSlots, upsertLibrary, upsertSlot } from "./slotStore";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import { PLAN_LATER_SAY } from "./makePlan";
import { replan } from "./changes";
import { platePasses } from "./planLoop";
import { SECTION_SYSTEMS } from "./score/sections";
import { FINDINGS_NOTE_NO_ASK } from "./judge/findings";
import { fakeScores } from "./judge.fixture";
import type { PlanDay } from "./planDays";
import type { MealScore } from "./score/types";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
type Fake = (req: ModelRequest, user: any) => ModelResult | null;
const parse = (req: ModelRequest) => { try { return JSON.parse(req.user); } catch { return {}; } };

async function home(fake: Fake = () => null, opts: { strict?: boolean; lunch?: object[]; dinner?: object[] } = {}) {
  // (The scores, unless the test's fake answers them: plain fair answers, test data.)
  const scores = (req: ModelRequest) => ((req.purpose ?? "").startsWith("meal plan: score ") ? ok(fakeScores(req.purpose!, parse(req))) : ok({}));
  const k = await boot({ model: async (req) => fake(req, parse(req)) ?? scores(req), now: NOW, strictModel: opts.strict });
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
  it("an answer with something code noticed is asked about once for that meal only, with its earlier plate and the finding; the second answer is placed", async () => {
    const asked: any[] = [];
    const pick = chooser((d, u) => (d.date === "2026-12-01" && d.meal === "Lunch" && !d.chosen_before ? ["Pizza"] : d.meal === "Breakfast" ? [u.candidates[0].dish] : [roti(u), "Bhindi sabzi"]));
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(true);
    const again = asked[1];
    expect(again.days.map((d: any) => d.id)).toEqual(["2026-12-01|Lunch"]);
    expect(again.days[0].chosen_before).toEqual(["Pizza"]);
    expect(again.days[0].findings).toContain("Pizza is not one of the listed dishes for lunch.");
    expect(week(k).find((d) => d.date === "2026-12-01" && d.slot === "Lunch")!.dishes.map((x) => x.dish)).toContain("Bhindi sabzi");
    expect(ruleImpacts("mealChoice.fallback")).toEqual([]);
  });
});

describe("a meal planned again after the family's words: why code picked it is a finding for the choice (owner, exp.8)", () => {
  it("the re-plan's choose call has the reason with the meal's earlier plate; the model keeps it or changes it", async () => {
    const asked: any[] = [];
    const pick = chooser((d, u) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : [roti(u), "Bhindi sabzi"]));
    const model = async (req: ModelRequest) => { const user = parse(req); if (req.purpose === "meal plan: choose dishes") asked.push(user);
      return pick(req, user) ?? ((req.purpose ?? "").startsWith("meal plan: score ") ? ok(fakeScores(req.purpose!, user)) : ok({})); };
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 3 })).ok).toBe(true);
    asked.length = 0;
    await replan({ db: k.kit.db, emit: k.kit.emitChange, model, basePath: "/a/t", now: NOW, log: () => {} },
      [{ date: "2026-12-01", slot: "Lunch", noted: ["a new stay changes who is at this meal"] }], { scope: { kind: "rule", why: "what the family's words made wrong" }, onlyChanged: true });
    const day = asked[0].days.find((d: any) => d.id === "2026-12-01|Lunch");
    expect(day.findings).toContain("Code planned this meal again because a new stay changes who is at this meal.");
    expect(day.was).toBeDefined();
  });
});

describe("the whole range at once, then the week's checks", () => {
  it("a new dish past the week's setting is a finding asked about once; the model's second answer (the family's own) is placed, the list kept broad", async () => {
    const asked: any[] = [];
    // Their plates name their sabzis: the catalog's other sabzis are new dishes.
    const lunch = [{ parts: [{ kind: "Roti" }, { kind: "Sabzi", dish: "Bhindi sabzi" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi", dish: "Lauki sabzi" }] }];
    const pick = chooser((d, u) => {
      if (d.meal === "Breakfast") return [u.candidates[0].dish];
      const fresh = u.candidates.filter((c: any) => !c.yours && c.kind === "Sabzi");
      // First, a new sabzi at every lunch; asked again, one of theirs.
      if (d.meal === "Lunch" && !d.chosen_before && !d.findings) return [roti(u), fresh[new Date(d.date).getDate() % fresh.length].dish];
      return [roti(u), u.candidates.find((c: any) => c.yours && c.kind === "Sabzi").dish];
    });
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true, lunch, dinner: lunch });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 4 })).ok).toBe(true);
    expect(asked[0].new_allowed).toBe(2);
    const again = asked[1];
    expect(again.days.length).toBeGreaterThan(0);
    for (const d of again.days) {
      expect(d.chosen_before.length).toBe(2);
      expect(d.findings.join(" ")).toContain("beyond the 2 new dishes a week the family set");
    }
    // Asked again: the list as broad as before (the budget is a finding, never a candidate taken off).
    expect(again.meals.find((m: any) => m.meal === "Lunch").candidates.some((c: any) => !c.yours)).toBe(true);
    const lunches = week(k).filter((d) => d.slot === "Lunch");
    const theirs = ["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"];
    const fresh = new Set(lunches.flatMap((d) => d.dishes.map((x) => x.dish)).filter((n) => !theirs.includes(n) && !/roti|chapati|phulka/i.test(n)));
    expect(fresh.size).toBeLessThanOrEqual(2);
    expect(lunches.every((d) => d.dishes.some((x) => /roti|chapati|phulka/i.test(x.dish)))).toBe(true);
    expect(ruleImpacts("mealChoice.fallback")).toEqual([]);
  });

  it("a dish they say comes twice a week: how often goes to the model as context, and code never moves what it chose (exp.5)", async () => {
    const asked: any[] = [];
    const lunch = [{ parts: [{ kind: "Rice" }, { kind: "Dal" }] }];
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
    const rajma = asked[0].meals.find((m: any) => m.meal === "Lunch").candidates.find((c: any) => c.dish === "Rajma");
    expect(rajma.how_often).toContain("about 2 a week");
    expect(asked[0].days.some((d: any) => (d.findings ?? []).some((f: string) => /two days running|more days this week/.test(f)))).toBe(false);
    expect(ruleImpacts("dishFrequency.spread")).toEqual([]);
  });

  it("a dish that reads like a kind of dish in the choice: asked about once; the model replaces it, and its new plate is placed", async () => {
    const asked: any[] = [];
    const pick = chooser((d, u) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : d.date === "2026-12-01" && d.meal === "Lunch" && !d.chosen_before ? [roti(u), "Sabzi"] : [roti(u), "Bhindi sabzi"]));
    const k = await home((req, user) => { if (req.purpose === "meal plan: choose dishes") asked.push(user); return pick(req, user); }, { strict: true });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 3 })).ok).toBe(true);
    const again = asked.find((x) => x.days.some((d: any) => d.chosen_before));
    expect(again.days.find((d: any) => d.id === "2026-12-01|Lunch").findings).toContain("Sabzi reads like a kind of dish rather than one dish.");
    expect(week(k).find((d) => d.date === "2026-12-01" && d.slot === "Lunch")!.dishes.map((x) => x.dish)).toContain("Bhindi sabzi");
    expect(saveRefusals()).toEqual([]);
  });

  it("a dish that reads like a kind of dish, kept by the model with a reason: placed as it chose, the finding logged, never refused", async () => {
    const pick = (d: any, u: any) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : d.date === "2026-12-01" && d.meal === "Lunch" ? [roti(u), "Sabzi"] : [roti(u), "Bhindi sabzi"]);
    const k = await home((req, user) => req.purpose === "meal plan: choose dishes" ? ok({ meals: user.days.map((d: any) => ({ id: d.id, dishes: pick(d, user.meals.find((m: any) => m.meal === d.meal)),
      why: d.chosen_before ? "they call their everyday sabzi just sabzi" : "test" })) }) : null, { strict: true });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 3 })).ok).toBe(true);
    expect(week(k).find((d) => d.date === "2026-12-01" && d.slot === "Lunch")!.dishes.map((x) => x.dish)).toContain("Sabzi");
    const logged = ruleImpacts("mealChoice.findings").find((e) => e.quote === "2026-12-01|Lunch")!;
    expect(JSON.stringify(logged.before)).toContain("reads like a kind of dish");
    expect(JSON.stringify(logged.after)).toContain("they call their everyday sabzi just sabzi");
    expect(saveRefusals()).toEqual([]);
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
    const first = asked.filter((x) => !x.days.some((d: any) => d.chosen_before));
    expect(first.length).toBe(1);
    expect([...new Set(first[0].days.map((d: any) => d.date))]).toEqual(["2026-12-01"]);
    expect(Object.keys(first[0].planned_around)).toEqual(expect.arrayContaining(["2026-11-30", "2026-12-02", "2026-12-03"]));
    expect(week(k).filter((d) => d.date !== "2026-12-01").map((d) => [d.date, d.slot, d.dishes.map((x) => x.dish)])).toEqual(before);
  });
});

describe("what code noticed about a meal goes to the score (owner, exp.6)", () => {
  const base = (o: Partial<MealScore> = {}): MealScore => ({ date: "2026-12-01", slot: "Dinner", gates: [], valid: true, weights: { household: 25, people: 25, variety: 25, ease: 25 },
    scores: { household: 8, people: 8, variety: 8, ease: 8, person: { A: 8 } }, overall: 8, reasons: [], ...o });
  it("a dish at another meal that day: the model's word on it decides; with no answer, as before it is repaired", () => {
    expect(platePasses(base({ sameDay: ["Bhindi sabzi"] }), () => 6)).toBe(false);
    expect(platePasses(base({ sameDay: ["Bhindi sabzi"], noticed: { value: 8, why: "they have bhindi twice a day often" } }), () => 6)).toBe(true);
    expect(platePasses(base({ noticed: { value: 2, why: "the same sabzi at lunch and dinner" } }), () => 6)).toBe(false);
  });
  it("the plate question carries the findings and says what they are", () => {
    expect(SECTION_SYSTEMS.plates).toContain(FINDINGS_NOTE_NO_ASK);
  });
});

describe("a score the model never answers is unknown, never code's verdict (owner, exp.6)", () => {
  const potato = (k: Awaited<ReturnType<typeof home>>) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => addRule(tx, { hard: true, what: "avoid", who: "Tara", items: ["potato"], quote: "Tara can't have potato" }, "t", ch));
  it("the plate question unanswered is asked once more, then unknown: logged, no failing gate, the model's plate stands", async () => {
    const rulesAsked: any[] = [];
    const k = await home((req, user) => {
      if (req.purpose === "meal plan: score plates") { rulesAsked.push(user); return ok({ items: [] }); }
      if (req.purpose !== "meal plan: choose dishes") return null;
      const u = (d: any) => user.meals.find((m: any) => m.meal === d.meal);
      return ok({ meals: user.days.map((d: any) => ({ id: d.id, dishes: d.meal === "Breakfast" ? [u(d).candidates[0].dish] : [roti(u(d)), "Aloo gobi"], not_for: [],
        why: "Tara has aloo gobi at her grandparents', they said" })) });
    }, { strict: true });
    potato(k);
    const r = await k.op("make_plan", { from: "2026-11-30", days: 2 });
    expect(r.ok).toBe(true);
    expect(rulesAsked.length).toBeGreaterThanOrEqual(2);
    expect(ruleImpacts("score.unknown").length).toBeGreaterThan(0);
    const lunch = week(k).find((d) => d.date === "2026-11-30" && d.slot === "Lunch")!;
    expect(lunch.dishes.find((x) => x.dish === "Aloo gobi")!.not_for).toEqual([]);
    expect(ruleImpacts("loop.round").filter((e) => JSON.stringify(e.before).includes("Tara:"))).toEqual([]);
  });
  it("no score answered at all, asked twice: the honest \"taking a bit longer\", nothing saved", async () => {
    const pick = chooser((d, u) => (d.meal === "Breakfast" ? [u.candidates[0].dish] : [roti(u), "Bhindi sabzi"]));
    const k = await home((req, user) => ((req.purpose ?? "").startsWith("meal plan: score ") ? { ok: false, code: "unavailable", message: "down" } : pick(req, user)), { strict: true });
    potato(k);
    const r = await k.op("make_plan", { from: "2026-11-30", days: 2 });
    expect(r.ok).toBe(false);
    expect(r.say).toBe(PLAN_LATER_SAY);
    expect(week(k)).toEqual([]);
  });
});
