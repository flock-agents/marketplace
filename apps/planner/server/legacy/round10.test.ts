// Round 10 (the owner on round 7, W1-W4; Shiva on round 7, U1-U3; /tmp/loop-findings.md): a fake model only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addRule, commit, listRules, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { savePerson, saveStay } from "./profiles";
import { sparseFillers } from "./fillWeek";
import { catalogKind } from "./kinds";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
function model(read: () => unknown = () => ({}), feedback: () => unknown = () => ({ edits: [], remember: [], no_change: [] })) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: read the new lines") return ok(read() ?? {});
    if (req.purpose === "update: plan feedback") return ok(feedback());
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
const NOW = () => new Date(2026, 10, 30, 7, 0);

describe("W1: a visitor's rule holds at every meal at home while they stay, people's own add-ons too", () => {
  it("no eggs while the parents stay: Yogesh's own breakfast has no omelette Friday to Monday", async () => {
    const k = await boot({ model: model(), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Yogesh", "Kritika"]) savePerson(tx, { name: n }, "t", ch);
      savePerson(tx, { name: "Rajesh", home: "visits" }, "t", ch);
      saveStay(tx, { who: ["Rajesh"], from: "2026-12-04", to: "2026-12-13", meals: null }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["egg"], when_present: ["Rajesh"], quote: "they don't eat eggs" }, "t", ch);
      upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ kind: "Poha" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Yogesh's breakfast", kind: "addon", addon_of: "Breakfast", order: 11, usual_people: ["Yogesh"], templates: [{ parts: [{ kind: "Egg", words: "eggs" }] }, { parts: [{ kind: "Toast", words: "toast" }] }] }, "t", ch);
      for (const n of ["Masala omelette", "Boiled eggs"]) upsertLibrary(tx, { name: n, slot: "Yogesh's breakfast", kind: "Egg" }, "t", ch);
    });
    expect((await k.op("make_plan", { from: "2026-12-01", days: 7 })).ok).toBe(true);
    const own = listSlotDays(k.kit.db, { from: "2026-12-04", to: "2026-12-07" }).filter((d) => d.slot === "Yogesh's breakfast");
    for (const d of own) for (const x of d.dishes) expect(x.dish).not.toMatch(/egg|omelette/i);
  });
});

describe("W1/W3: a feedback swap never comes back to itself, and an unchanged meal is never said as changed", () => {
  it("\"monday lunch paneer bhurji again\": something else, the old dish never said", async () => {
    const k = await boot({ model: model(() => ({}), () => ({ edits: [{ meal: "2026-12-07|Lunch", dishes: ["Roti", "Aloo gobi"], why: "Aloo gobi for a change", words: "monday lunch is paneer bhurji again" }], remember: [], no_change: [] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Yogesh" }, "t", ch);
      upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] }, "t", ch);
      for (const n of ["Paneer bhurji", "Aloo gobi", "Bhindi sabzi"]) upsertLibrary(tx, { name: n, slot: "Lunch", kind: "Sabzi" }, "t", ch);
      upsertLibrary(tx, { name: "Roti", slot: "Lunch", kind: "Roti" }, "t", ch);
    });
    expect((await k.op("make_plan", { from: "2026-12-07", days: 3 })).ok).toBe(true);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveSlotDay(tx, { date: "2026-12-07", slot: "Lunch", dishes: [{ dish: "Roti" }, { dish: "Paneer bhurji" }] }, "app", ch));
    const r = await k.op("feedback", { words: "monday lunch is paneer bhurji again" });
    const mon = listSlotDays(k.kit.db, { from: "2026-12-07", to: "2026-12-07" }).find((d) => d.slot === "Lunch")!;
    expect(mon.dishes.map((d) => d.dish)).not.toContain("Paneer bhurji");
    expect(mon.dishes.map((d) => d.dish).sort()).toEqual(["Aloo gobi", "Roti"]);
    expect(r.message).toContain("Monday Lunch: Roti, Aloo gobi");
    expect(r.message).not.toContain("Paneer bhurji");
  });
});

describe("W2: a yearly fast with no date is a note, never asked, never a made-up date", () => {
  it("\"Kritika keeps Karva Chauth\": a note, no question; a date already past is no rule", async () => {
    const read = { rules: [
      { op: "add", what: "fasting", who: "Kritika", meals: ["Breakfast", "Lunch"], fast: "total", occasion: "Karva Chauth", quote: "Kritika keeps the Karva Chauth fast" },
      { op: "add", what: "fasting", who: "Kritika", meals: ["Breakfast"], fast: "total", occasion: "Ekadashi", from: "2026-10-29", until: "2026-10-29", quote: "Kritika keeps the Karva Chauth fast" },
    ] };
    const k = await boot({ model: model(() => read), now: NOW });
    await k.op("set_person", { name: "Kritika", group: "adult" });
    await k.op("update", { chat: [{ id: "m1", who: "Yogesh", text: "Kritika keeps the Karva Chauth fast" }] });
    const rules = listRules(k.kit.db).filter((r) => r.who === "Kritika");
    expect(rules.map((r) => [r.what, r.occasion, r.from_date ?? null])).toEqual([["note", "Karva Chauth", null]]);
    const status = await k.op("status", {});
    expect(JSON.stringify(status)).not.toContain("When is Karva Chauth");
  });
});

describe("W4: a serving note is said once a day", () => {
  it("Evani's extra ghee on her chapati: at most one line a day", async () => {
    const k = await boot({ model: model(), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Yogesh", "Evani"]) savePerson(tx, { name: n }, "t", ch);
      for (const [name, order] of [["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: [{ parts: [{ kind: "Roti", words: "chapati" }, { kind: "Sabzi" }] }] }, "t", ch);
      addRule(tx, { hard: false, what: "note", who: "Evani", items: ["chapati"], words: "a little extra ghee on her chapati", quote: "we put a little extra ghee on her chapati" }, "t", ch);
    });
    const r = await k.op("make_plan", { from: "2026-12-01", days: 3 });
    for (const day of r.message.split(/\n\*[A-Z][a-z]+day\*\n/).slice(1)) expect((day.match(/extra ghee/g) ?? []).length).toBeLessThanOrEqual(1);
    expect((r.message.match(/extra ghee/g) ?? []).length).toBeGreaterThan(0);
  });
});

describe("U1/U2: a free breakfast day is a whole plate of an everyday dish", () => {
  it("never a sambar alone", () => {
    const plates = sparseFillers([{ parts: [{ kind: "Idli", words: "idli" }], share: "rarely" }], "breakfast", new Set(["south"]), () => true, 5);
    expect(plates.length).toBeGreaterThan(0);
    for (const t of plates) for (const p of t.parts) { expect((p as { kind: string }).kind).not.toBe("Rice curry"); expect(catalogKind((p as { kind: string }).kind)?.part).not.toBe("side"); }
  });
});

describe("U3: an add-on asked to be the family's plate that day is no add-on that day", () => {
  it("\"he can just eat the chapati and dal like normal\": Agastya's curd rice off Sunday, never a copy of dinner", async () => {
    const k = await boot({ model: model(() => ({ day_plates: [{ date: "2026-12-06", meal: "Agastya's dinner", dishes: ["Chapati", "Mixed dal"], quote: "he can just eat the chapati and dal like normal" }] })), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Shiva", "Agastya"]) savePerson(tx, { name: n }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50 }, "t", ch);
      upsertSlot(tx, { name: "Agastya's dinner", kind: "addon", addon_of: "Dinner", order: 51, usual_people: ["Agastya"] }, "t", ch);
      saveSlotDay(tx, { date: "2026-12-06", slot: "Dinner", people: ["Shiva", "Agastya"], dishes: [{ dish: "Chapati" }, { dish: "Mixed dal" }] }, "app", ch);
      saveSlotDay(tx, { date: "2026-12-06", slot: "Agastya's dinner", people: ["Agastya"], dishes: [{ dish: "Curd rice" }] }, "app", ch);
    });
    await k.op("update", { chat: [{ id: "m1", who: "Shiva", text: "he can just eat the chapati and dal like normal" }] });
    expect(listSlotDays(k.kit.db, { from: "2026-12-06", to: "2026-12-06" }).map((d) => d.slot)).toEqual(["Dinner"]);
  });
});
