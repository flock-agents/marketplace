// Round 15 (owner: exceptions as one shape, at their own granularity, with their score layer): a fake model only; neutral
// households.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { markConfirmed } from "./setupRanges";
import { commit, listRules, listSlotDays, upsertSlot } from "./slotStore";
import { fixtureWrite } from "./route/savePoint";
const { saveSlotDay } = fixtureWrite;
import { savePerson } from "./profiles";
import { listExceptions, profileAt, saveExceptions, type Exception } from "./exceptions";
import { invariantGaps } from "./update";
import { DEFAULT_PROFILE } from "./score/profile";
import { migratePlates } from "./plates";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
async function home(read: () => unknown = () => ({})) {
  const k = await boot({ model: async (req: ModelRequest) => (req.purpose === "update: read the new lines" ? ok(read()) : ok({})), now: NOW });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
    savePerson(tx, { name: "Tara", group: "child" }, "t", ch);
    for (const [name, order] of [["Breakfast", 10], ["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name, kind: "main", order, templates: [{ parts: name === "Breakfast" ? [{ kind: "Poha" }] : [{ kind: "Roti" }, { kind: "Dal" }] }] }, "t", ch);
    upsertSlot(tx, { name: "Tara's lunch box", kind: "custom", order: 35, usual_people: ["Tara"], days: ["Mon", "Tue", "Wed", "Thu", "Fri"], templates: [{ parts: [{ from: "Lunch" }] }] }, "t", ch);
  });
  return k;
}
const add = (k: Awaited<ReturnType<typeof home>>, xs: Omit<Exception, "id">[]) => commit(k.kit.db, k.kit.emitChange, (tx, ch) => saveExceptions(tx, xs.map((x, i) => ({ id: `t${i}`, ...x })), "t", ch as any));
const at = (days: ReturnType<typeof listSlotDays>, date: string, slot: string) => days.find((d) => d.date === date && d.slot === slot);

describe("an exception holds at its own meal, day and people only", () => {
  it("\"no tiffin tomorrow, school's off\": a box-off for that date; Tara at the home lunch then, her box gone, every other day as usual", async () => {
    const k = await home(() => ({ exceptions: [{ kind: "box_off", who: ["Tara"], from: "2026-12-01", quote: "no tiffin tomorrow, school's off" }] }));
    expect((await k.op("make_plan", { from: "2026-11-30", days: 7 })).ok).toBe(true);
    await k.op("update", { chat: [{ id: "m1", who: "Nisha", text: "no tiffin tomorrow, school's off" }] });
    expect(listExceptions(k.kit.db).map((e) => [e.kind, e.from, e.who])).toEqual([["box_off", "2026-12-01", ["Tara"]]]);
    // 4.6 (plates.ts): her box is her packed plate of the lunch; she is at the lunch every day, packed on box days but that one.
    const r = await k.op("make_plan", { from: "2026-11-30", days: 7 });
    const lines = (day: string) => r.message.split(`*${day}*`)[1]?.split("\n*")[0] ?? "";
    expect(lines("Tuesday")).not.toContain("Tara's lunch box:");
    expect(lines("Wednesday")).toContain("Tara's lunch box:");
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    for (const d of days.filter((x) => x.slot === "Lunch")) expect(d.people).toContain("Tara");
    expect(invariantGaps(k.kit.db, "2026-11-30")).toEqual([]);
  });
  it("everyone eating out on Saturday dinner: only that dinner is not cooked", async () => {
    const k = await home();
    add(k, [{ kind: "eat_out", from: "2026-12-05", to: "2026-12-05", meals: ["Dinner"], quote: "we eat out on Saturday night" }]);
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    expect(at(days, "2026-12-05", "Dinner")!.skip).toBe("eaten_out");
    expect(at(days, "2026-12-05", "Lunch")!.skip).toBeNull();
    expect(at(days, "2026-12-04", "Dinner")!.skip).toBeNull();
  });
  it("every Monday breakfast she is away: only her, only Monday breakfasts, every week", async () => {
    const k = await home();
    add(k, [{ kind: "away", days: ["Mon"], meals: ["Breakfast"], who: ["Nisha"], quote: "Nisha leaves early on Mondays" }]);
    // Each week confirmed by the family before the next is planned (setupRanges.ts).
    for (const from of ["2026-11-30", "2026-12-07"]) { await k.op("make_plan", { from, days: 7 }); markConfirmed(k.kit.db, "looks good"); }
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-13" });
    for (const mon of ["2026-11-30", "2026-12-07"]) { expect(at(days, mon, "Breakfast")!.people).toEqual(["Arun", "Tara"]); expect(at(days, mon, "Dinner")!.people).toContain("Nisha"); }
    expect(at(days, "2026-12-01", "Breakfast")!.people).toContain("Nisha");
  });
  it("guests for Sunday lunch: counted there only", async () => {
    const k = await home();
    add(k, [{ kind: "guest", from: "2026-12-06", to: "2026-12-06", meals: ["Lunch"], count: 3, quote: "three friends come for Sunday lunch" }]);
    await k.op("make_plan", { from: "2026-11-30", days: 7 });
    const days = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-12-06" });
    expect(at(days, "2026-12-06", "Lunch")!.guests).toEqual([{ count: 3 }]);
    expect(at(days, "2026-12-06", "Dinner")!.guests).toEqual([]);
  });
});

describe("an exception's score layer, where it holds only; hard rules untouched", () => {
  const exs: Exception[] = [
    { id: "g", kind: "guest", from: "2026-12-06", to: "2026-12-06", meals: ["Lunch"], quote: "friends for Sunday lunch" },
    { id: "r", kind: "rushed", days: ["Mon"], meals: ["Breakfast"], quote: "Monday mornings are a rush" },
  ];
  it("guests on Sunday lunch: the household's own dishes weigh more there, nowhere else", () => {
    const lunch = profileAt(DEFAULT_PROFILE, exs, "2026-12-06", "Lunch"), dinner = profileAt(DEFAULT_PROFILE, exs, "2026-12-06", "Dinner");
    expect(lunch.weights.household).toBeGreaterThan(DEFAULT_PROFILE.weights.household);
    expect(dinner).toBe(DEFAULT_PROFILE);
  });
  it("a rushed Monday morning: ease weighs more and a little less is accepted, that meal only", () => {
    const mon = profileAt(DEFAULT_PROFILE, exs, "2026-11-30", "Breakfast");
    expect(mon.weights.ease).toBeGreaterThan(DEFAULT_PROFILE.weights.ease);
    expect(mon.ease_cutoff).toBeLessThan(DEFAULT_PROFILE.ease_cutoff);
    expect(mon.person_min).toBeLessThan(7);
    expect(profileAt(DEFAULT_PROFILE, exs, "2026-12-01", "Breakfast")).toBe(DEFAULT_PROFILE);
    expect(profileAt(DEFAULT_PROFILE, exs, "2026-11-30", "Lunch")).toBe(DEFAULT_PROFILE);
  });
  it("a sick child: a light-food note for her, those days only (a should, never a hard rule)", async () => {
    const k = await home(() => ({ exceptions: [{ kind: "sick", who: ["Tara"], from: "2026-12-01", to: "2026-12-02", quote: "Tara has a cold, keep her food light till Wednesday" }] }));
    await k.op("update", { chat: [{ id: "m1", who: "Nisha", text: "Tara has a cold, keep her food light till Wednesday" }] });
    const note = listRules(k.kit.db).find((r) => r.who === "Tara" && r.what === "note");
    expect([note?.hard, note?.from_date, note?.to_date, note?.words]).toEqual([false, "2026-12-01", "2026-12-02", "light food"]);
  });
});

describe("round 15 audit", () => {
  it("rules: two notes of different words are two; a person's copy of a house rule stays; one fast with no day waits as a note, its day asked", async () => {
    const { meaningOf } = await import("./ruleScope");
    const a = { what: "note" as const, hard: false, who: "Arun", items: null, slots: null, days: null, words: "less oil" };
    expect(meaningOf(a)).not.toBe(meaningOf({ ...a, words: "less salt" }));
    const k = await home(() => ({ rules: [{ op: "add", what: "fasting", who: "Nisha", fast: "total", meals: ["Breakfast"], quote: "Nisha keeps a somvar ka vrat" }] }));
    await k.op("update", { chat: [{ id: "m1", who: "Arun", text: "Nisha keeps a somvar ka vrat" }] });
    const r = listRules(k.kit.db).find((x) => x.who === "Nisha" && !x.source);
    expect([r?.what, r?.hard]).toEqual(["note", false]);
  });
  it("a cap of one sweet at dinner caps the sweet, never the meal to one main", async () => {
    const { oneMainAt } = await import("./planChecks");
    expect(oneMainAt([{ id: "c", hard: true, what: "cap", per_meal: 1, slots: ["Dinner"], items: ["sweet"], targets: [{ type: "kind", kind: "Halwa" }], quote: "one sweet at dinner" } as any], "Dinner")).toBeUndefined();
    expect(oneMainAt([{ id: "c", hard: true, what: "cap", per_meal: 1, slots: ["Lunch"], items: ["sabzi"], targets: [{ type: "kind", kind: "Sabzi" }], quote: "one sabzi at lunch" } as any], "Lunch")).toBeDefined();
  });
  it("an invariant re-plans a day once, never again: no loop on a day it cannot change", async () => {
    const k = await home();
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => { migratePlates(tx, "t", ch); saveSlotDay(tx, { date: "2026-12-02", slot: "Lunch", people: ["Arun", "Nisha"], dishes: [{ dish: "Roti" }, { dish: "Dal" }] }, "app", ch); });
    const { updateState } = await import("./updateState");
    const { getHouse } = await import("./family");
    await k.op("update", { chat: [{ id: "m1", who: "Arun", text: "ok" }] });
    expect(updateState(getHouse(k.kit.db)).settled ?? []).toContain("2026-12-02|lunch");
  });
});
