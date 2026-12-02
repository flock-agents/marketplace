// "While someone is home" (planDays.ts presentAt, presentFor, ruleHolds; planChecks.ts ruleBinds): a person not usually home
// (people.usually_home 0, grandparents who visit) is at a meal only when a day adds them, and a rule kept to when someone is
// there (rules.when_present) holds only at the slot-days where they are, or a guest counted as them.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { presentAt, presentFor, ruleHolds } from "./planDays";
import { ruleBinds } from "./planChecks";
import { ruleSaid } from "./setup";
import { meaningOf } from "./ruleScope";
import { commit, listSlotDays, upsertLibrary, upsertSlot, type Rule } from "./slotStore";

const MON = "2026-11-30";
const WEEK = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"];
const READ = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
const DINNER = ["Egg curry", "Dal makhani"];

const rule = (o: Partial<Rule>): Rule => ({ id: "r", hard: true, what: "no_eggs", who: null, slots: null, days: null, items: null, to: null, frequency: null,
  per_meal: null, fasting_food: null, quote: "no eggs when my parents are here", targets: null, gives: null, ...o });

/** A fake model: calendar reads change nothing, ingredients one line a dish. */
async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user);
  const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
  if ((req.purpose ?? "").includes("calendar")) return ok({ changes: [] });
  if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries(user.dishes.map((d: string) => [d, Object.fromEntries(user.tags.map((t: string) => [t, false]))])));
  return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: d.name.toLowerCase(), amount: 100, unit: "g", tags: [] }] })) });
}

/** Asha and Ravi at home, Amma who visits; one dinner of egg curry or dal makhani; "no eggs when Amma is here". */
async function home() {
  const k = await boot({ now: () => new Date(2026, 10, 29, 11, 0), model });
  await k.op("set_person", { name: "Asha", group: "adult" });
  await k.op("set_person", { name: "Ravi", group: "adult" });
  await k.op("set_person", { name: "Amma", group: "elder", usually_home: false });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ items: DINNER }] }] }, "app", ch);
    upsertLibrary(tx, { name: "Egg curry", slot: "Dinner", origin: "setup_named", contains: ["egg"], contains_read: READ }, "app", ch);
    upsertLibrary(tx, { name: "Dal makhani", slot: "Dinner", origin: "setup_named", contains: ["dairy"], contains_read: READ }, "app", ch);
  });
  const r = await k.op("set_rule", { hard: true, what: "no_eggs", when_present: ["amma"], quote: "no eggs when Amma is here" });
  expect(r.ok).toBe(true);
  expect(r.rule.when_present).toEqual(["Amma"]);
  const day = (date: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === "Dinner");
  const dishesAt = (date: string) => day(date)?.dishes.map((x) => x.dish) ?? [];
  return { ...k, day, dishesAt };
}

describe("who is present", () => {
  it("a slot-day's people and the people its guests count as", () => {
    expect(presentAt({ people: ["Asha"], guests: [{ count: 2, as: ["Amma", "Appa"] }, { count: 1 }] })).toEqual(["Asha", "Amma", "Appa"]);
    expect(presentFor(rule({ when_present: ["Amma"] }), ["asha", "amma"])).toBe(true);
    expect(presentFor(rule({ when_present: ["Amma"] }), ["Asha"])).toBe(false);
    expect(presentFor(rule({}), [])).toBe(true);
  });

  it("a rule with when_present holds only where one of them is, besides its days and meals", () => {
    const r = rule({ when_present: ["Amma", "Appa"], days: ["Mon"] });
    expect(ruleHolds(r, MON, undefined, "Dinner", [], ["Asha", "Appa"])).toBe(true);
    expect(ruleHolds(r, MON, undefined, "Dinner", [], ["Asha"])).toBe(false);
    expect(ruleHolds(r, WEEK[1], undefined, "Dinner", [], ["Appa"])).toBe(false);
    expect(ruleHolds(rule({}), MON, undefined, "Dinner", [])).toBe(true);
  });

  it("an only rule kept to days binds outside them, and only while its people are there", () => {
    const r = rule({ what: "only", who: "Asha", items: ["chicken"], days: ["Sun"], when_present: ["Amma"] });
    expect(ruleBinds(r, MON, undefined, "Dinner", [], ["Asha", "Amma"])).toBe(true);
    expect(ruleBinds(r, MON, undefined, "Dinner", [], ["Asha"])).toBe(false);
    expect(ruleBinds(r, WEEK[6], undefined, "Dinner", [], ["Asha", "Amma"])).toBe(false);
  });
});

describe("someone not usually home, and a rule while they are here", () => {
  it("set_person usually_home: kept, and refused when not true or false", async () => {
    const k = await home();
    expect(k.rows("people").find((p) => p.name === "Amma").usually_home).toBe(0);
    expect((await k.owner("POST", "/api/family/people", { name: "Amma", usually_home: "no" })).status).toBe(400);
    await k.op("set_person", { name: "Amma", usually_home: true });
    expect(k.rows("people").find((p) => p.name === "Amma").usually_home).toBe(1);
  });

  it("the week leaves out someone not usually home; with nobody there for it, the rule does not hold", async () => {
    const k = await home();
    expect((await k.op("make_plan", { week_start: MON })).ok).toBe(true);
    for (const date of WEEK) expect(k.day(date)?.people).toEqual(["Asha", "Ravi"]);
    expect(WEEK.some((date) => k.dishesAt(date).includes("Egg curry"))).toBe(true);
  });

  it("a day Amma joins (add_people) is planned without eggs; the other days keep theirs", async () => {
    const k = await home();
    await k.op("make_plan", { week_start: MON });
    const eggDays = WEEK.filter((date) => k.dishesAt(date).includes("Egg curry"));
    const [date] = eggDays;
    const r = await k.op("set_slot_day", { date, slot: "Dinner", add_people: ["Amma"] });
    expect(r.ok).toBe(true);
    expect(k.day(date)?.people).toEqual(["Asha", "Ravi", "Amma"]);
    expect(k.dishesAt(date)).not.toContain("Egg curry");
    expect(k.dishesAt(date).length).toBeGreaterThan(0);
    for (const other of eggDays.slice(1)) expect(k.dishesAt(other)).toContain("Egg curry");
  });

  it("guests counted as Amma hold the rule too", async () => {
    const k = await home();
    await k.op("make_plan", { week_start: MON });
    const date = WEEK.find((d) => k.dishesAt(d).includes("Egg curry"))!;
    await k.op("set_slot_day", { date, slot: "Dinner", guests: [{ count: 2, as: ["Amma"] }] });
    expect(k.day(date)?.guests).toEqual([{ count: 2, as: ["Amma"] }]);
    expect(k.dishesAt(date)).not.toContain("Egg curry");
  });

  it("when_present null clears it: the rule holds at every meal again", async () => {
    const k = await home();
    const id = k.rows("rules")[0].id;
    const r = await k.op("set_rule", { id, when_present: null });
    expect(r.rule.when_present).toBeUndefined();
    expect(k.rows("rules")[0].when_present).toBeNull();
  });
});

describe("setup's words for it", () => {
  it("the read-back says it plainly, and it is a rule of its own beside the one that always holds", () => {
    const r = rule({ when_present: ["Amma", "Appa"] });
    expect(ruleSaid(r)).toBe("no eggs while Amma and Appa are here");
    expect(ruleSaid({ ...r, when_present: ["Paati"], what: "avoid", items: ["onion_garlic"] })).toBe("no onion garlic while Paati is here");
    expect(ruleSaid(rule({}))).toBe("no eggs");
    expect(meaningOf(r)).not.toBe(meaningOf(rule({})));
  });
});
