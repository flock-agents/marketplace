// Round 14 (owner, runs on exp13: H1-H2, G1-G3; protein from the catalog; move a dish to another day): what code enforces.
// Fake model only; the families' own words where they matter, and other household shapes.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listRules, listSlotDays, listSlots, upsertSlot } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { migratePlates } from "./plates";
import { savePerson, saveStay } from "./profiles";
import { invariantGaps } from "./update";
import { repairPlan } from "./repair";
import { CATALOG, proteinOf, proteinDays } from "./kinds";
import { foodDays } from "./mainFoods";
import { FACTORS, isPersonFactor } from "./score/factors";
import type { ModelRequest, ModelResult } from "./model";
import type { PlanDay } from "./planDays";
import type { MealScore } from "./score/types";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const reading = (read: () => unknown) => async (req: ModelRequest) => (req.purpose === "update: read the new lines" ? ok(read()) : ok({}));
const NOW = () => new Date(2026, 10, 30, 7, 0);

describe("H2: a child who carries the home lunch to school has her box", () => {
  it("\"she's at school but her lunch is packed from home\": a lunch box on weekdays, the lunch as made", async () => {
    const k = await boot({ model: reading(() => ({ weekday_lunch: [{ person: "Tara", lunch: "carries", quote: "tara's at school but her lunch is packed from home" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Arun", group: "adult" }, "t", ch);
      savePerson(tx, { name: "Tara", group: "child", age: 5 }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch);
    });
    await k.op("update", { chat: [{ id: "m1", who: "Arun", text: "tara's at school but her lunch is packed from home" }] });
    // 4.6 (plates.ts): her packed plate of the lunch on weekdays, a plate rule; no meal of its own.
    const box = listRules(k.kit.db).find((r) => r.what === "packed" && r.who === "Tara");
    expect([box?.words, box?.slots, box?.days]).toEqual(["Tara's lunch box", ["Lunch"], ["Mon", "Tue", "Wed", "Thu", "Fri"]]);
    expect(listSlots(k.kit.db).filter((s) => s.kind !== "main")).toEqual([]);
  });
  it("an adult who carries the home lunch to work keeps being counted at it: no box", async () => {
    const k = await boot({ model: reading(() => ({ weekday_lunch: [{ person: "Arun", lunch: "carries", quote: "I carry my lunch to office" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { savePerson(tx, { name: "Arun", group: "adult" }, "t", ch); upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch); });
    await k.op("update", { chat: [{ id: "m1", who: "Arun", text: "I carry my lunch to office" }] });
    expect(listSlots(k.kit.db).filter((s) => s.kind === "custom")).toEqual([]);
    expect(listRules(k.kit.db).filter((r) => r.what === "packed")).toEqual([]);
  });
});

describe("invariants: the plan against what is expected of each day", () => {
  async function home() {
    const k = await boot({ now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
      savePerson(tx, { name: "Tara", group: "child" }, "t", ch);
      for (const n of ["Mohan", "Leela"]) savePerson(tx, { name: n, home: "visits" }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch);
      upsertSlot(tx, { name: "Tara's lunch box", kind: "custom", order: 35, usual_people: ["Tara"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch);
      migratePlates(tx, "t", ch);
      saveStay(tx, { who: ["Mohan", "Leela"], from: "2026-12-04", to: "2026-12-06", meals: null }, "t", ch);
    });
    return k;
  }
  it("H1: a stay's visitors at none of that day's meals is a gap; a packed plate's person not at its meal on its day, with no exception, is a gap", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      saveSlotDay(tx, { date: "2026-12-04", slot: "Dinner", people: ["Arun", "Nisha", "Tara"], dishes: [{ dish: "Roti" }, { dish: "Dal" }] }, "app", ch);
      saveSlotDay(tx, { date: "2026-12-03", slot: "Lunch", people: ["Arun", "Nisha"], dishes: [{ dish: "Roti" }, { dish: "Dal" }] }, "app", ch);
    });
    expect(invariantGaps(k.kit.db, "2026-11-30").map((g) => `${g.date} ${g.slot}`)).toEqual(["2026-12-04 Dinner", "2026-12-03 Lunch"]);
  });
  it("exceptions pass: a day the family set (no box: Tara at home lunch, or not at it), the parents out for one dinner", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      saveSlotDay(tx, { date: "2026-12-03", slot: "Lunch", people: ["Arun", "Nisha"], edited: true, dishes: [{ dish: "Roti" }, { dish: "Dal" }] }, "app", ch);
      saveSlotDay(tx, { date: "2026-12-05", slot: "Dinner", people: ["Arun", "Nisha", "Tara"], edited: true, dishes: [{ dish: "Roti" }, { dish: "Dal" }] }, "app", ch);
    });
    expect(invariantGaps(k.kit.db, "2026-11-30")).toEqual([]);
  });
  it("a plan made with the stay counts the visitors at its meals", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { for (const s of ["Lunch", "Dinner"]) upsertSlot(tx, { name: s, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }] }, "t", ch); });
    expect((await k.op("make_plan", { from: "2026-12-04", days: 3 })).ok).toBe(true);
    for (const d of listSlotDays(k.kit.db, { from: "2026-12-04", to: "2026-12-06" }).filter((x) => x.slot === "Dinner")) expect(d.people).toEqual(expect.arrayContaining(["Mohan", "Leela"]));
    expect(invariantGaps(k.kit.db, "2026-11-30")).toEqual([]);
  });
});

describe("G1: a like is scored only when one was said (round 15: the r14 tuning 5 -> 8 is undone, no family words asked for it)", () => {
  it("likes missed scores 5; nothing said is no factor", () => {
    const f = FACTORS.likes; if (!isPersonFactor(f)) throw new Error("likes is a person factor");
    expect(f.person({ meal: "dinner" } as any, { name: "Kabir", likes: ["pasta"], plate: [{ name: "Dal", kind: "Dal" }] } as any, {} as any)?.value).toBe(5);
    expect(f.person({ meal: "dinner" } as any, { name: "Kabir", likes: [], plate: [{ name: "Dal", kind: "Dal" }] } as any, {} as any)).toBeNull();
    // Round 16: a like the catalog has at other meals only (idli, a breakfast) says nothing of a lunch.
    expect(f.person({ meal: "lunch" } as any, { name: "Kabir", likes: ["idli"], plate: [{ name: "Dal", kind: "Dal" }] } as any, {} as any)).toBeNull();
  });
});

describe("protein from the catalog's data", () => {
  it("each protein source has its days a week, and the dishes carry their sources", () => {
    expect(Object.keys(CATALOG.protein_sources ?? {}).length).toBeGreaterThanOrEqual(10);
    expect([proteinDays("dal"), proteinDays("paneer"), proteinDays("egg")]).toEqual([7, 2, 3]);
    expect(proteinOf("Paneer bhurji")).toContain("paneer");
    expect(proteinOf("Rajma")).toContain("rajma");
    expect(foodDays("paneer")).toBe(2);
  });
});

describe("move a dish to another day", () => {
  it("a plate that cannot be on its day (a stay's rule) is exchanged with a near day's: both days right", () => {
    const fri: PlanDay = { date: "2026-12-04", slot: "Dinner", people: ["Arun", "Mohan"], guests: [], occasion: null, new_dishes_allowed: null, skip: null, edited: false, fixed: false, why: [], fasting: [], dishes: ["Roti", "Egg curry"], note: null };
    const thu: PlanDay = { ...fri, date: "2026-12-03", people: ["Arun"], dishes: ["Roti", "Dal"] };
    const sc = (d: PlanDay): MealScore => ({ date: d.date, slot: d.slot, valid: true, weights: { household: 25, people: 25, variety: 25, ease: 25 }, reasons: [],
      overall: d.people.includes("Mohan") && d.dishes.includes("Egg curry") ? 0 : 8, scores: { household: 8, people: 8, variety: 8, ease: 8, person: { Arun: 8 } },
      gates: [{ gate: "critical", ok: !(d.people.includes("Mohan") && d.dishes.includes("Egg curry")), reason: "", who: [] }] });
    repairPlan([fri], { score: () => new Map([["2026-12-04|dinner", sc(fri)], ["2026-12-03|dinner", sc(thu)]]), bar: () => 7, log: () => {}, anew: () => null,
      candidates: () => [{ dishes: [...thu.dishes], also: [{ day: thu, dishes: [...fri.dishes] }], why: "moved" }], apply: (x, c) => { x.dishes = [...c.dishes]; } });
    expect([fri.dishes, thu.dishes]).toEqual([["Roti", "Dal"], ["Roti", "Egg curry"]]);
  });
});

describe("exceptions at their own granularity (meal, weekday, person)", () => {
  async function planned(setup: (tx: any, ch: any) => void) {
    const k = await boot({ now: () => new Date(2026, 10, 29, 10) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
      for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: [{ parts: [{ kind: name === "Breakfast" ? "Poha" : "Roti" }, ...(name === "Breakfast" ? [] : [{ kind: "Dal" }])] }] }, "t", ch);
      setup(tx, ch);
    });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    return listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
  }
  it("a recurring per-meal, per-person one (she skips breakfast on Mondays): only her, only Monday breakfast", async () => {
    const { addRule } = await import("./slotStore");
    const days = await planned((tx, ch) => addRule(tx, { what: "fasting", who: "Nisha", days: ["Mon"], slots: ["Breakfast"], fast: "total", hard: true, quote: "Nisha skips breakfast on Mondays" }, "t", ch));
    const at = (date: string, slot: string) => days.find((d) => d.date === date && d.slot === slot)!.people;
    expect(at("2026-11-30", "Breakfast")).toEqual(["Arun"]);
    expect(at("2026-11-30", "Lunch")).toEqual(["Arun", "Nisha"]);
    expect(at("2026-12-01", "Breakfast")).toEqual(["Arun", "Nisha"]);
  });
  it("a one-meal one (guests stay for Saturday dinner only): that dinner alone has them", async () => {
    const days = await planned((tx, ch) => { savePerson(tx, { name: "Guest", home: "visits" }, "t", ch); saveStay(tx, { who: ["Guest"], from: "2026-12-05", to: "2026-12-05", meals: ["Dinner"] }, "t", ch); });
    for (const d of days) expect(d.people.includes("Guest")).toBe(d.date === "2026-12-05" && d.slot === "Dinner");
  });
});
