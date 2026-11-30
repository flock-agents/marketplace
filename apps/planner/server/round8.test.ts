// Round 8 (Shiva on round 5, Q1-Q8; /tmp/loop-findings.md): the run's own read answers, and what code enforces of them. A fake
// model only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { templateIn } from "./read";
import { withinPlate, type FilledDish } from "./fillWeek";
import { addRule, commit, listSlotDays, listSlots, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
function model(read: () => unknown) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (req.purpose === "update: read the new lines") return ok(read() ?? {});
    if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if ((req.purpose ?? "").includes("carefully")) return ok({ dishes: (user.dishes ?? []).map((d: string) => ({ dish: d, has: [] })) });
    if ((req.purpose ?? "").includes("ingredients")) return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
    return ok({});
  };
}
const NOW = () => new Date(2026, 10, 30, 7, 0);
/** The run's lunch read, word for word: bisi bele bath read as a Khichdi. */
const LUNCH_READ = { plates: [
  { op: "add", meal: "Lunch", parts: [{ kind: "Rice", dishes: ["rice"] }, { kind: "Rice curry", sub: "Sambar", dishes: ["sambar"] }, { kind: "Sabzi", sub: "Sabzi", words: "sabji" }, { kind: "Curd", dishes: ["curd"] }],
    frequency: "usually", quote: "rice with sambar and sabji, curd on the side" },
  { op: "add", meal: "Lunch", parts: [{ kind: "Rice", dishes: ["rice"] }, { kind: "Dal", sub: "Rajma/Chole", dishes: ["rajma"] }], frequency: "2/week", often: "twice a week", quote: "rajma chawal twice a week" },
  { op: "add", meal: "Lunch", parts: [{ kind: "Khichdi", sub: "Khichdi", dishes: ["bisi bele bath"] }], frequency: "1/week", days: ["Sat"], quote: "saturday is bisi bele bath" },
] };
const SAID = "for lunch we do rice with sambar and sabji, curd on the side. we do rajma chawal twice a week, and saturday is bisi bele bath";

describe("Q2/Q8: the lunch plates as said, every one kept", () => {
  it("a dish the catalog has is of its own kind, whatever kind the read gave it", () => {
    const t = templateIn({ parts: [{ kind: "Khichdi", sub: "Khichdi", dishes: ["bisi bele bath"] }], frequency: "1/week", days: ["Sat"] }, []);
    expect(t?.parts[0]).toMatchObject({ kind: "Flavoured rice", dish: "Bisi bele bath" });
  });
  it("rice + sambar + sabzi + curd, rajma chawal twice a week and Saturday's bisi bele bath; Saturday planned with it", async () => {
    const k = await boot({ model: model(() => LUNCH_READ), now: NOW });
    await k.op("set_person", { name: "Shiva", group: "adult" });
    await k.op("update", { chat: [{ id: "m1", who: "Shiva", text: SAID }] });
    const lunch = listSlots(k.kit.db).find((s) => s.name === "Lunch")!;
    expect(lunch.templates?.map((t) => t.parts.map((p) => ("kind" in p ? p.kind : "")))).toEqual([["Rice", "Rice curry", "Sabzi", "Curd"], ["Rice", "Dal"], ["Flavoured rice"]]);
    expect((await k.op("make_plan", { from: "2026-12-01", days: 6 })).ok).toBe(true);
    const sat = listSlotDays(k.kit.db, { from: "2026-12-05", to: "2026-12-05" }).find((d) => d.slot === "Lunch");
    expect(sat?.dishes.map((d) => d.dish)).toEqual(["Bisi bele bath"]);
  });
  it("never plain rice beside a whole rice dish", () => {
    const d = (name: string): FilledDish => ({ name, new: false, not_for: [], note: null, for_people: [], linked: false });
    const place = (n: string) => (n === "Rice" ? { kind: "Rice", sub: null, item: "Rice" } : { kind: "Flavoured rice", sub: "Flavoured rice", item: n });
    expect(withinPlate([d("Rice"), d("Bisi bele bath")], { kind: "main", templates: [] }, place as any).map((x) => x.name)).toEqual(["Bisi bele bath"]);
  });
});

describe("Q6: category words set by hand are named dishes", () => {
  it("set_slot_day \"Rice, Sambar, Sabji\": a sabzi by name, never \"Sabji\"", async () => {
    const k = await boot({ now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "t", ch));
    const r = await k.op("set_slot_day", { date: "2026-12-05", slot: "Lunch", dishes: ["Rice", "Sambar", "Sabji"] });
    const names = r.slot_day.dishes.map((d: { dish: string }) => d.dish);
    expect(names.slice(0, 2)).toEqual(["Rice", "Sambar"]);
    expect(names).toHaveLength(3);
    expect(names.map((x: string) => x.toLowerCase())).not.toContain("sabji");
  });
});

describe("Q5: a change re-plans only the days the plan holds", () => {
  it("a meal changed after a 3-day plan: those days re-planned, never the rest of that week or the next", async () => {
    const k = await boot({ model: model(() => ({})), now: NOW });
    await k.op("set_person", { name: "Shiva", group: "adult" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { kind: "Dal" }] }] }, "t", ch));
    expect((await k.op("make_plan", { from: "2026-12-01", days: 3 })).ok).toBe(true);
    const r = await k.op("set_slot", { name: "Lunch", skip_days: [{ day: "Sun", skip: "eaten_out" }] });
    expect(r.replanned.map((x: { date: string }) => x.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
    expect(listSlotDays(k.kit.db, { from: "2026-12-04", to: "2026-12-13" })).toEqual([]);
  });
});

describe("Q1: no plan goes out with a dish a hard rule keeps off everyone at it", () => {
  it("the family's own palak paneer, with \"no paneer\" at home: never planned", async () => {
    const k = await boot({ model: model(() => ({})), now: NOW });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const n of ["Shiva", "Ankita"]) savePerson(tx, { name: n }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Gravy", dish: "Palak paneer" }] }] }, "t", ch);
      addRule(tx, { hard: true, what: "avoid", items: ["paneer"], quote: "no paneer either" }, "t", ch);
    });
    expect((await k.op("make_plan", { from: "2026-12-01", days: 7 })).ok).toBe(true);
    for (const d of listSlotDays(k.kit.db, { from: "2026-12-01", to: "2026-12-07" })) expect(d.dishes.map((x) => x.dish)).not.toContain("Palak paneer");
  });
});
