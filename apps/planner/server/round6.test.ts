// Round 6 (the owner on round 4, 30 Nov; /tmp/loop-findings.md R1-R5): the run's own words, a fake model answering the one
// read as the run's read log shows it did, and what code enforces of it.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { savePerson, saveProfile, saveStay } from "./profiles";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 30, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" }, { name: "Evani", group: "child", age: 5 }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const READ_ALL = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
function model(read: (u: any) => unknown) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: read the new lines") return ok(read(user) ?? {});
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
/** The owner's home with the parents' stay from Friday and their no-eggs rule, the week planned with them at the table. */
async function withStay(read: (u: any) => unknown) {
  const k = await boot({ model: model(read), now: NOW, household: async () => HOUSEHOLD });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Yogesh", "Kritika", "Evani"]) savePerson(tx, { name: n }, "t", ch);
    savePerson(tx, { name: "Parents", label: "my parents", home: "visits" }, "t", ch);
    saveProfile(tx, { who: "house", diet: "veg_egg" }, "t", ch);
    saveStay(tx, { who: ["Parents"], from: "2026-12-04", to: "2026-12-13", meals: null }, "t", ch);
    addRule(tx, { hard: true, what: "avoid", items: ["egg"], when_present: ["Parents"], quote: "no eggs when they are here" }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }] }, "t", ch);
  });
  const who = (date: string) => (date >= "2026-12-04" ? ["Yogesh", "Kritika", "Evani", "Parents"] : ["Yogesh", "Kritika", "Evani"]);
  for (const date of ["2026-12-02", "2026-12-03", "2026-12-05"]) commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    const { saveSlotDay } = require("./route/savePoint").fixtureWrite;
    saveSlotDay(tx, { date, slot: "Dinner", people: who(date), dishes: [{ dish: "Roti" }, { dish: "Toor dal" }] }, "app", ch);
  });
  return k;
}

describe("R1: a hard rule beats a family's request, and the reply says why", () => {
  it("\"saturday dinner is the masala omelette\" with the parents at the table: kept as it was, the rule said, a day before they come offered", async () => {
    const k = await withStay(() => ({ day_plates: [{ date: "2026-12-05", meal: "Dinner", dishes: ["Masala omelette", "Steamed rice"], quote: "saturday dinner is the masala omelette and steamed rice" }] }));
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "so saturday dinner is the masala omelette and steamed rice" }] });
    const sat = listSlotDays(k.kit.db, { from: "2026-12-05", to: "2026-12-05" })[0];
    expect(sat.dishes.map((d) => d.dish)).toEqual(["Roti", "Toor dal"]);
    const said = r.confirm.join(" ");
    expect(said).toContain("I kept Saturday dinner as it was: \"no eggs when they are here\" holds then.");
    expect(said).toMatch(/(Wednesday|Thursday) dinner works instead/);
  });
});

describe("R2: never the same dish at lunch and dinner of one day", () => {
  it("lunch \"the dinner's\" is last night's dinner: no day has one dish at both", async () => {
    const k = await boot({ model: model(() => ({})), now: () => new Date(2026, 10, 29, 11, 0) });
    await k.op("set_person", { name: "Asha", group: "adult" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Poha" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }, { parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ from: "Dinner" }], share: "usually", said: "mostly" }] }, "t", ch);
      for (const name of ["Toor dal", "Moong dal", "Aloo gobi", "Bhindi sabzi"]) upsertLibrary(tx, { name, slot: "Dinner", origin: "setup_named", contains: [], contains_read: READ_ALL }, "t", ch);
    });
    expect((await k.op("make_plan", { week_start: "2026-11-30" })).ok).toBe(true);
    const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    for (const date of [...new Set(week.map((d) => d.date!))]) {
      const at = (slot: string) => week.find((d) => d.date === date && d.slot === slot)?.dishes.map((x) => x.dish).filter((x) => !/roti|phulka|chapati|rice/i.test(x)) ?? [];
      expect(at("Lunch").filter((x) => at("Dinner").includes(x)), date).toEqual([]);
    }
  });
});

describe("R5: a stay saved is said as it is planned", () => {
  it("the parents' visit over days already planned: \"planned\", never a promise to plan it later", async () => {
    const k = await boot({ model: model(() => ({ stays: [{ who: ["Parents"], from: "2026-12-02", to: "2026-12-03", quote: "my parents come wednesday till thursday" }],
      people: [{ op: "add", name: "Parents", home: "visits", quote: "my parents" }] })), now: NOW, household: async () => HOUSEHOLD });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Dal" }] }] }, "t", ch); });
    k.plan([{ date: "2026-12-02", slot: "Dinner", dishes: [{ name: "Dal" }] }, { date: "2026-12-03", slot: "Dinner", dishes: [{ name: "Dal" }] }]);
    const r = await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "my parents come wednesday till thursday" }] });
    expect(r.changed).toContain("Parents's stay is planned: every day of it has them at the table.");
  });
});

/** The owner's round-4 meals as the run saved them (its read log: rice "once a week", later "maybe twice a week"; lunch "mostly
 *  what we have at dinner"). */
const OWNER_MEALS: Record<string, unknown[]> = {"Breakfast": [{"parts": [{"kind": "Roti", "words": "roti"}, {"kind": "Sabzi", "sub": "Sabzi", "words": "sabzi"}], "share": "usually", "said": "usually"}, {"parts": [{"kind": "Dosa", "words": "uttapam or dosa", "dish": "Uttapam"}], "share": "sometimes", "said": "sometimes"}], "Lunch": [{"parts": [{"from": "Dinner"}], "share": "usually", "said": "mostly"}, {"parts": [{"kind": "Rice", "words": "rice"}, {"kind": "Dal", "sub": "Dal", "words": "dal"}], "share": "2/week", "said": "maybe twice a week"}, {"parts": [{"kind": "Roti", "words": "roti"}, {"kind": "Sabzi", "sub": "Sabzi", "words": "sabzi"}], "share": "sometimes", "said": null}], "Dinner": [{"parts": [{"kind": "Roti", "words": "roti"}, {"kind": "Sabzi", "sub": "Sabzi", "words": "aloo gobi or baingan", "dish": "Aloo Gobi"}], "share": "usually", "said": "mostly"}, {"parts": [{"kind": "Roti", "words": "roti"}, {"kind": "Dal", "sub": "Rajma/Chole", "words": "rajma", "dish": "Rajma"}], "share": "sometimes", "said": "sometimes"}, {"parts": [{"kind": "Roti", "words": "roti"}, {"kind": "Dal", "sub": "Dal", "words": "dal makhani", "dish": "Dal Makhani"}], "share": "sometimes", "said": "sometimes"}, {"parts": [{"kind": "Rice", "words": "rice"}, {"kind": "Dal", "sub": "Dal", "words": "dal"}], "share": "2/week", "said": "maybe twice a week"}, {"parts": [{"kind": "Rice", "words": "rice"}, {"kind": "Gravy", "sub": "Curry", "words": "some curry"}], "share": "2/week", "said": "maybe twice a week"}, {"parts": [{"kind": "Dosa", "words": "dosa"}, {"kind": "Rice curry", "sub": "Sambar", "words": "sambar"}, {"kind": "Chutney", "words": "coconut chutney", "dish": "Coconut chutney"}], "share": "rarely", "said": null}]};

describe("R3: a base said how often comes that often across the week, at every shared meal", () => {
  it("rice \"maybe twice a week\" on every rice plate, lunch the dinner's plate: at most two days of rice, never two meals of it in a day", async () => {
    const k = await boot({ model: model(() => ({})), now: () => new Date(2026, 10, 29, 11, 0) });
    for (const n of ["Yogesh", "Kritika", "Evani"]) await k.op("set_person", { name: n });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const [name, order] of [["Dinner", 50], ["Breakfast", 10], ["Lunch", 30]] as const) upsertSlot(tx, { name, kind: "main", order, templates: OWNER_MEALS[name] as any }, "t", ch);
    });
    expect((await k.op("make_plan", { week_start: "2026-11-30" })).ok).toBe(true);
    const week = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" }).filter((d) => d.slot !== "Breakfast" && d.dishes.some((x) => /rice/i.test(x.dish)));
    expect(new Set(week.map((d) => d.date)).size).toBeLessThanOrEqual(2);
    expect(week.length).toBe(new Set(week.map((d) => d.date)).size);
  });
});
