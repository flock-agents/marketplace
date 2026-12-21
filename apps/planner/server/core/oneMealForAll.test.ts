// One person's own easy dish by default; the family can ask for one meal for all (owner, 9 Dec: "one meal for the whole table
// v/s different items that are made from same base or is easy to prepare is itself a family preference. Families would
// typically say that." … "Lets go with a default. And let the family override it with feedback. Lets start with a separate dish
// that's easier to make as default."). Written from the family's words, before the prompts were changed:
// - nothing saved: when dad cannot eat the meal's dish, he gets one more easy dish on his plate; everyone else keeps theirs.
// - "we all eat the same food, don't make a separate dish for anyone": saved on the household's routine (their words kept),
//   listed with the saved rules and removable by number. (Its "Saved: one meal for everyone, ..." line is logged only since
//   owner 18 Dec: the reply is what the plan check says.)
// - "a separate dish for dad is fine": back to the default (its "Saved: a separate easy dish ..." line is logged only).
// - one meal saved: a hard break on dad's plate plans the whole meal again, for everyone.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import type { ModelRequest } from "../model";
import { fakeModel, tellAndUpdate, said } from "./fakeModel.fixture";
import { applyChanges } from "./edits";
import { keptFacts, ONE_MEAL_LABEL, ONE_MEAL_OFF_LINE, ONE_MEAL_ON_LINE, ONE_MEAL_REMOVED_LINE, savedRules } from "./keep";
import { hardNeedBreaks } from "./loop";
import { planPrompt } from "./plan";
import { READ_SCHEMA, READ_SYSTEM, readStep } from "./read";
import type { Household } from "./types";

const SAT = "2026-12-12";
const ONE = "we all eat the same food, don't make a separate dish for anyone";
const BACK = "a separate dish for dad is fine";
const fixture = () => JSON.parse(readFileSync(join(import.meta.dir, "../../evals/families/family-b.json"), "utf8"));
const tuesday = () => ({ now: new Date("2026-12-08T12:00:00+05:30") });
const ids = (req: ModelRequest) => [...req.user.matchAll(/^- (\d{4}-\d{2}-\d{2}\|.+)$/gm)].map((m) => m[1]);
const BASE = ["Egg Satti Soru", "Moong dal", "Aloo fry"];
const planned = (req: ModelRequest) => ({ meals: ids(req).map((id) => ({ id, status: "cook", dishes: [], plates: [
  { who: "self", dishes: BASE }, { who: "son", dishes: BASE }, { who: "husband", dishes: BASE },
  { who: "father-in-law", dishes: BASE }, { who: "father", dishes: ["Steamed rice", "Moong dal", "Aloo fry"] }] })) });
const nothing = { touches: [], answered: [], saved: [] };
const model = (reads: object[]) => fakeModel({ read: reads, plan: [planned], reply: [{ message: "Noted.", question: "" }] });
const SAID = { quote: ONE, by: "Lata", on: "2026-12-08" };

async function familyB(m: ReturnType<typeof fakeModel>, oneMeal = false) {
  const k = await boot({ model: m, now: () => tuesday().now });
  const f = fixture();
  const routine = oneMeal ? { ...f.routine, oneMeal: { said: SAID } } : f.routine;
  k.planner.week.households.save({ household: { tree: f.tree, routine, weights: f.weights, bars: f.bars }, setup: f.setup }, "fixture");
  k.planner.week.plans.save(f.plans, "fixture");
  return k;
}
const household = (k: Awaited<ReturnType<typeof familyB>>): Household => k.planner.week.households.load().household;
const allNeedTexts = (h: Household) => h.tree.flatMap((n) => n.needs.map((x) => x.text));

describe("the lines are code's, exact", () => {
  it("saved, back to the default, listed, removed", () => {
    expect(ONE_MEAL_ON_LINE).toBe("Saved: one meal for everyone, no separate dishes.");
    expect(ONE_MEAL_OFF_LINE).toBe("Saved: a separate easy dish for whoever can't eat the meal.");
    expect(ONE_MEAL_LABEL).toBe("One meal for everyone, no separate dishes");
    expect(ONE_MEAL_REMOVED_LINE).toBe("Removed: one meal for everyone, no separate dishes.");
  });
});

describe("the read", () => {
  it("has one_meal in its schema and says when it is (and is not) one meal for all", () => {
    const p = (READ_SCHEMA as any).properties.one_meal;
    expect(p).toBeDefined();
    expect(p.properties.on.type).toBe("boolean");
    expect(p.properties.quote.type).toBe("string");
    expect(READ_SYSTEM).toContain("one_meal");
    expect(READ_SYSTEM).toContain("one meal for the whole table");
    expect(READ_SYSTEM).toContain("it's fine to make grandma her own dish");
  });
  it("keeps the read's one_meal as given; anything else is none", async () => {
    const ask = (json: object) => (async () => ({ ok: true, json })) as any;
    const i = { household: { ...fixture(), routine: fixture().routine } as Household, today: "2026-12-08", lines: [{ who: "Lata", text: ONE }], recent: [], planned: [], open: [] };
    const r = await readStep(ask({ ...nothing, one_meal: { on: true, quote: ONE, by: "Lata" } }), i);
    expect(r.ok && r.json.oneMeal).toEqual({ on: true, quote: ONE, by: "Lata" });
    const none = await readStep(ask({ ...nothing, one_meal: null }), i);
    expect(none.ok && none.json.oneMeal).toBeNull();
    const bad = await readStep(ask({ ...nothing, one_meal: { quote: ONE } }), i);
    expect(bad.ok && bad.json.oneMeal).toBeNull();
  });
});

describe("old households load: nothing saved is the default", () => {
  it("a 5.2.2 / 5.3.1 routine has no oneMeal; a change that does not touch it keeps what is saved", () => {
    const f = fixture();
    const h: Household = { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars };
    expect(h.routine.oneMeal ?? null).toBeNull();
    const on = applyChanges(h, { routine: { oneMeal: { on: true, said: { quote: ONE, by: "Lata" } } } }, "2026-12-08");
    expect(on.routine.oneMeal?.said.quote).toBe(ONE);
    expect(on.routine.oneMeal?.said.by).toBe("Lata");
    const kept = applyChanges(on, { routine: { words: { add: ["We order in now and then"] } } }, "2026-12-09");
    expect(kept.routine.oneMeal?.said.quote).toBe(ONE);
    const off = applyChanges(on, { routine: { oneMeal: { on: false } } }, "2026-12-09");
    expect(off.routine.oneMeal ?? null).toBeNull();
  });
});

describe("\"we all eat the same food, don't make a separate dish for anyone\"", () => {
  it("is saved on the household's routine with their words, and given to the Butler as a fact (no line of the planner's own, owner 18 Dec); no need is saved", async () => {
    const m = model([{ ...nothing, one_meal: { on: true, quote: ONE, by: "Lata" } }]);
    const k = await familyB(m);
    const before = allNeedTexts(household(k));
    const r: any = await tellAndUpdate(k, { lines: [{ text: ONE, who: "Lata", relation: "self" }] });
    const h = household(k);
    expect(h.routine.oneMeal?.said.quote).toBe(ONE);
    expect(h.routine.oneMeal?.said.by).toBe("Lata");
    expect(allNeedTexts(h)).toEqual(before);
    expect(r.kept.facts).toEqual(keptFacts(ONE_MEAL_ON_LINE));
    expect(said(r)).not.toContain(ONE_MEAL_OFF_LINE);
  });
  it("the read writes it as a household need too (the same words): code keeps it once, on the routine", async () => {
    const need = { node: "household", text: "Everyone eats the same food; no separate dish for anyone", meals: [], hard: false, scope: "plate", said: { quote: ONE, by: "Lata" } };
    const m = model([{ ...nothing, one_meal: { on: true, quote: ONE, by: "Lata" }, needs: { upsert: [need] }, routine: { words: { add: [ONE] } } }]);
    const k = await familyB(m);
    const before = allNeedTexts(household(k));
    const r: any = await tellAndUpdate(k, { lines: [{ text: ONE, who: "Lata", relation: "self" }] });
    const h = household(k);
    expect(h.routine.oneMeal?.said.quote).toBe(ONE);
    expect(allNeedTexts(h)).toEqual(before);
    expect(h.routine.words).not.toContain(ONE);
    expect(r.kept.facts).toEqual(keptFacts(ONE_MEAL_ON_LINE));
    expect(said(r)).not.toContain("Saved: everyone eats");
  });
  it("a quote that is not the family's words gives way to their line", async () => {
    const m = model([{ ...nothing, one_meal: { on: true, quote: "The family prefers one shared meal", by: "Lata" } }]);
    const k = await familyB(m);
    await tellAndUpdate(k, { lines: [{ text: ONE, who: "Lata", relation: "self" }] });
    expect(household(k).routine.oneMeal?.said.quote).toBe(ONE);
  });
  it("said again when it is already saved: nothing changes, nothing is said", async () => {
    const m = model([{ ...nothing, one_meal: { on: true, quote: "we all eat the same thing", by: "Manish" } }]);
    const k = await familyB(m, true);
    const r: any = await tellAndUpdate(k, { lines: [{ text: "we all eat the same thing", who: "Manish", relation: "husband" }] });
    expect(household(k).routine.oneMeal?.said.quote).toBe(ONE);
    expect(said(r)).not.toContain(ONE_MEAL_ON_LINE);
  });
});

describe("\"a separate dish for dad is fine\"", () => {
  it("with one meal saved: back to the default, given to the Butler as a fact", async () => {
    const m = model([{ ...nothing, one_meal: { on: false, quote: BACK, by: "Manish" } }]);
    const k = await familyB(m, true);
    const r: any = await tellAndUpdate(k, { lines: [{ text: BACK, who: "Manish", relation: "husband" }] });
    expect(household(k).routine.oneMeal ?? null).toBeNull();
    expect(r.kept.facts).toEqual(keptFacts(ONE_MEAL_OFF_LINE));
  });
  it("with nothing saved: nothing changes, nothing is said", async () => {
    const m = model([{ ...nothing, one_meal: { on: false, quote: BACK, by: "Manish" } }]);
    const k = await familyB(m);
    const r: any = await tellAndUpdate(k, { lines: [{ text: BACK, who: "Manish", relation: "husband" }] });
    expect(household(k).routine.oneMeal ?? null).toBeNull();
    expect(said(r)).not.toContain(ONE_MEAL_OFF_LINE);
  });
});

describe("the saved rules list shows it, and removing it restores the default", () => {
  const ALL = { weekday: null, meal: null };
  it("listed with the family's words when no day is asked; not for one day", async () => {
    const k = await familyB(model([nothing]), true);
    const items = savedRules(household(k), [], ALL);
    expect(items[0]).toEqual({ kind: "one_meal", label: `${ONE_MEAL_LABEL}: "${ONE}"` });
    expect(savedRules(household(k), [], { weekday: "Saturday", meal: null }).some((x) => x.kind === "one_meal")).toBe(false);
    const none = await familyB(model([nothing]));
    expect(savedRules(household(none), [], ALL).some((x) => x.kind === "one_meal")).toBe(false);
  });
  it("\"remove 1\" takes it off, with no read, in code's line", async () => {
    const m = model([{ ...nothing, rules_asked: { weekday: null, meal: null } }]);
    const k = await familyB(m, true);
    const shown: any = await tellAndUpdate(k, { lines: [{ text: "what rules have you saved?", who: "Manish", relation: "husband" }] });
    expect(said(shown)).toContain(`1. ${ONE_MEAL_LABEL}: "${ONE}"`);
    const reads = m.purposes().filter((p) => p === "read").length;
    const r: any = await tellAndUpdate(k, { lines: [{ text: "remove 1", who: "Manish", relation: "husband" }] });
    expect(m.purposes().filter((p) => p === "read").length).toBe(reads);
    expect(said(r)).toBe(ONE_MEAL_REMOVED_LINE);
    expect(household(k).routine.oneMeal ?? null).toBeNull();
  });
});

describe("the plan prompt", () => {
  const input = (h: Household) => ({ household: h, today: "2026-12-08", targets: [{ date: SAT, meal: "Lunch" }], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 });
  const f = fixture();
  const plain: Household = { tree: f.tree, routine: f.routine, weights: f.weights, bars: f.bars };
  const together: Household = { ...plain, routine: { ...plain.routine, oneMeal: { said: SAID } } };
  it("by default: one more dish on their plate only, beside the family's meal; a variation of the family's dish costs the cook little", () => {
    const s = planPrompt(input(plain)).system.replace(/\s+/g, " ");
    expect(s).toContain("is one more dish on their plate only, beside the family's meal, never replacing it");
    expect(s).toContain("a variation from a dough, batter or pot the family dish already uses costs the cook little");
    expect(s).not.toContain("This family eats one meal together");
  });
  it("one meal saved: dishes everyone at the meal can eat, no dish for one person unless they ask for it now", () => {
    const s = planPrompt(input(together)).system;
    expect(s).toContain("This family eats one meal together");
    expect(s.replace(/\s+/g, " ")).toContain("Everyone at a meal eats the same dishes: when someone cannot eat a dish, change it for everyone rather than add a dish for them, unless the family asks for one at this meal.");
    expect(s).toContain(ONE);
  });
  it("a code-found break asks to change the dish for everyone when one meal is saved, and for the plate only by default", () => {
    const lunch = { date: SAT, meal: "Lunch", status: "cook" as const, dishes: BASE, plates: [{ who: "self", dishes: BASE }, { who: "father", dishes: BASE }] };
    expect(hardNeedBreaks([lunch], plain)[0]).toContain("Take it off their plate.");
    expect(hardNeedBreaks([lunch], together)[0]).toContain("change it for everyone at the meal");
  });
});
