// Round 13 (owner: the score drives the plan; infer first, ask last; nothing just dropped; no test family in the code): the
// repair loop and its questions, generic across household shapes. Fake model only; neutral households.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { savePerson, saveProfile, saveStay } from "./profiles";
import { getScoreProfile, applyProfileChanges } from "./score/profileStore";
import { mainFoods } from "./mainFoods";
import { catalogItem, proteinOf } from "./kinds";
const catalogKindOf = (n: string) => catalogItem(n)?.kind.name ?? null;
import { addDays } from "./dates";
import type { PlanDay } from "./planDays";
import type { MealScore } from "./score/types";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
function model(feedback: () => unknown = () => ({ edits: [], remember: [], no_change: [] })) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: plan feedback") return ok(feedback());
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
const NOW = () => new Date(2026, 10, 29, 10);
const WEEK = Array.from({ length: 7 }, (_, i) => addDays("2026-11-30", i));
const day = (o: Partial<PlanDay>): PlanDay => ({ date: "2026-12-01", slot: "Dinner", people: ["Asha"], guests: [], occasion: null, new_dishes_allowed: null, skip: null,
  edited: false, fixed: false, why: [], fasting: [], dishes: ["Rice"], note: null, ...o });
const score = (o: { overall: number; gates?: [string, boolean, string?][]; person?: Record<string, number> }): MealScore => ({ date: "2026-12-01", slot: "Dinner", valid: true, overall: o.overall,
  weights: { household: 25, people: 25, variety: 25, ease: 25 }, reasons: [], scores: { household: 8, people: 8, variety: 8, ease: 8, person: o.person ?? { Asha: 9 } },
  gates: (o.gates ?? []).map(([gate, okay, reason]) => ({ gate: gate as any, ok: okay, reason: reason ?? "", who: ["Asha"] })) });

async function household(setup: (tx: any, ch: any) => void) {
  const k = await boot({ model: model(), now: NOW });
  commit(k.kit.db, k.kit.emitChange, setup);
  const r = await k.op("make_plan", { from: "2026-11-30", days: 7 });
  return { k, r, days: listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }) };
}
const proteinFoods = ["egg", "paneer", "chana", "rajma", "dal", "moong", "chicken", "fish", "mutton", "curd", "soya"];

describe("generic across household shapes: the plan goes out with nothing asked when their words settle it", () => {
  it("a non-veg joint family with no cook: every day planned, no repair question", async () => {
    const { r, days } = await household((tx, ch) => {
      for (const n of ["Imran", "Sara", "Nani", "Zoya", "Adil", "Rehan"]) savePerson(tx, { name: n }, "t", ch);
      saveProfile(tx, { who: "house", diet: "non_veg" }, "t", ch);
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Paratha" }] }, { parts: [{ kind: "Egg" }, { kind: "Bread" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Chicken" }] }, { parts: [{ kind: "Rice" }, { kind: "Dal" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
    });
    expect(r.ok).toBe(true);
    expect(days.filter((d) => d.slot === "Dinner").length).toBe(7);
    expect(r.message).not.toMatch(/Shall I|What should|all right for/);
  });
  it("a single working person: their own simple week, no question", async () => {
    const { r, days } = await household((tx, ch) => {
      savePerson(tx, { name: "Dev" }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Rice" }, { kind: "Dal" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
    });
    expect(r.ok).toBe(true);
    expect(days.every((d) => d.dishes.length > 0)).toBe(true);
    expect(r.message).not.toMatch(/Shall I|What should|all right for/);
  });
  it("one person's rule against the family's only dinner: settled by a dish he can eat each night, never asked", async () => {
    const { r, days } = await household((tx, ch) => {
      for (const n of ["Asha", "Ravi"]) savePerson(tx, { name: n }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Flavoured rice", dish: "Curd rice" }] }] }, "t", ch);
      upsertLibrary(tx, { name: "Curd rice", slot: "Dinner", kind: "Flavoured rice", contains: ["white_rice", "dairy"], contains_read: ["white_rice", "dairy"] }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", who: "Ravi", items: ["rice"], slots: ["Dinner"], quote: "no rice at night" }, "t", ch);
    });
    expect(r.ok).toBe(true);
    for (const d of days) expect(d.dishes.some((x) => !x.not_for.includes("Ravi"))).toBe(true);
    expect(r.gaps ?? []).toEqual([]);
  });
});

describe("protein rotation keeps variety", () => {
  it("a vegetarian-with-eggs home: several protein sources across the week, none on two days running beyond its count; eggs gone while a no-egg guest stays", async () => {
    const { days } = await household((tx, ch) => {
      for (const n of ["Neha", "Arjun"]) savePerson(tx, { name: n }, "t", ch);
      savePerson(tx, { name: "Guest", home: "visits" }, "t", ch);
      saveProfile(tx, { who: "house", diet: "veg_egg" }, "t", ch);
      saveProfile(tx, { who: "Neha", goals: ["high_protein"] }, "t", ch);
      saveProfile(tx, { who: "Arjun", goals: ["high_protein"] }, "t", ch);
      saveStay(tx, { who: ["Guest"], from: "2026-12-04", to: "2026-12-06", meals: null }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["egg"], when_present: ["Guest"], quote: "no eggs while the guest stays" }, "t", ch);
      // Round 15: a kind no catalog has and no dish of theirs fills ("Bread") left the egg plate unplanned all week: Toast.
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Egg" }, { kind: "Toast" }] }, { parts: [{ kind: "Poha" }] }, { parts: [{ kind: "Paratha" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }, { parts: [{ kind: "Rice" }, { kind: "Dal", sub: "Rajma/Chole" }] }] }, "t", ch);
    });
    const foods = (d: (typeof days)[number]) => [...new Set(d.dishes.flatMap((x) => mainFoods(x.dish)))];
    // Round 14: protein sources from the catalog's data (each item's `protein`).
    const sources = new Set(days.flatMap((d) => d.dishes.flatMap((x) => proteinOf(x.dish))));
    expect(sources.size).toBeGreaterThanOrEqual(4);
    for (const d of days.filter((x) => x.date >= "2026-12-04")) expect(foods(d)).not.toContain("egg");
    expect(days.some((d) => d.date < "2026-12-04" && foods(d).includes("egg"))).toBe(true);
    // Never a side of another base or cuisine (round 15): no rice curry beside roti.
    for (const d of days.filter((x) => x.dishes.some((y) => /phulka|roti|chapati/i.test(y.dish)))) for (const x of d.dishes) expect(catalogKindOf(x.dish)).not.toBe("Rice curry");
    const paneerDays = WEEK.filter((date) => days.some((d) => d.date === date && foods(d).includes("paneer")));
    expect(paneerDays.length).toBeLessThanOrEqual(2);
    for (let i = 1; i < paneerDays.length; i++) expect(paneerDays[i]).not.toBe(addDays(paneerDays[i - 1], 1));
  });
});

describe("an answer updates the household's profile", () => {
  it("\"we adjust, plan for the others first\": both become flexible; \"that meal is fine\" lowers the bar a step", async () => {
    const k = await boot({ model: model(), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { for (const n of ["Neha", "Arjun"]) savePerson(tx, { name: n }, "t", ch); });
    applyProfileChanges(k.kit.db, k.kit.emitChange, [{ change: "adjusting", who: "Neha", quote: "we adjust" }, { change: "adjusting", who: "Arjun", quote: "we adjust" }, { change: "person_fine", quote: "that's fine" }], "t");
    const p = getScoreProfile(k.kit.db);
    expect(p.flexible).toEqual(["Neha", "Arjun"]);
    expect(p.person_min).toBe(6.5);
  });
});

describe("one person, one meal of their own for a meal", () => {
  it("a second box of the same child for the same meal and days goes; the first stays", async () => {
    const { tidyHome } = await import("./tidyHome");
    const { listSlots } = await import("./slotStore");
    const k = await boot({ now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Kabir" }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch);
      upsertSlot(tx, { name: "Kabir's tiffin", kind: "custom", order: 35, usual_people: ["Kabir"], days: ["Mon", "Tue", "Wed"] }, "t", ch);
      upsertSlot(tx, { name: "Kabir's lunch", kind: "custom", order: 35, usual_people: ["Kabir"], days: ["Wed"] }, "t", ch);
    });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => tidyHome(tx, "t", ch));
    expect(listSlots(k.kit.db).filter((s) => s.kind === "custom").map((s) => s.name)).toEqual(["Kabir's tiffin"]);
  });
});
