// A sparse setup planned with a fake model (make_plan, fillWeek, the meal score's gates): a family that named only a little
// still gets a sensible week of their meal's usual dishes in their cuisine, every meal a full plate the gates pass, and what
// is the planner's suggestion said plainly, once.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest, ModelResult } from "../model";
import { getHouse } from "../family";
import { catalogItem, catalogKind, type MealTemplate } from "../kinds";
import { commit, listSlotDays, upsertLibrary, upsertSlot, type LibraryInput, type SlotInput } from "../slotStore";
import { savePerson } from "../profiles";
import { scorePlan } from "./scorePlan";

const MON = "2026-11-30", SUN = "2026-12-06";

/** The fake model by purpose: nothing read for contains, no guests or calendar, one ingredient a dish. */
async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user), p = req.purpose ?? "";
  const ok = (json: unknown): ModelResult => ({ ok: true, model: "fake", json });
  if (p.includes("contain")) return ok({});
  if (p.includes("guests")) return ok({ rules: [] });
  if (p.includes("calendar")) return ok({ changes: [] });
  return ok({ dishes: (user.dishes ?? []).map((d: { slot: string; name: string }) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
}

const T = (...kinds: string[]): MealTemplate => ({ parts: kinds.map((kind) => ({ kind })) });
const meals = (breakfast: MealTemplate[], lunch: MealTemplate[], dinner: MealTemplate[]): SlotInput[] => [
  { name: "Breakfast", kind: "main", order: 10, templates: breakfast }, { name: "Lunch", kind: "main", order: 30, templates: lunch },
  { name: "Dinner", kind: "main", order: 50, templates: dinner }];
const kindOf = (dish: string) => catalogItem(dish)?.kind.name ?? dish;

/** Two adults of a north Indian home with only these meals saved, planned for the week and scored. */
async function plan(slots: SlotInput[], library: LibraryInput[] = []) {
  const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    savePerson(tx, { name: "Asha", group: "adult" }, "t", ch);
    savePerson(tx, { name: "Ravi", group: "adult" }, "t", ch);
    for (const s of slots) upsertSlot(tx, s, "t", ch);
    for (const d of library) upsertLibrary(tx, d, "t", ch);
  });
  getHouse(k.kit.db);
  k.kit.sqlite.query("UPDATE house SET cuisines = ?").run(JSON.stringify(["north"]));
  const r = await k.op("make_plan", { week_start: MON });
  expect(r.ok, JSON.stringify(r)).toBe(true);
  const week = listSlotDays(k.kit.db, { from: MON, to: SUN });
  const score = scorePlan(k.kit.db, { from: MON, to: SUN });
  return { r, at: (slot: string) => week.filter((d) => d.slot === slot), failed: score.meals.filter((m) => !m.valid).map((m) => `${m.date} ${m.slot}: ${m.reasons[0]}`) };
}

describe("a sparse setup still gets a sensible week", () => {
  it("only roti sabzi for lunch: breakfast and dinner are the meal's usual dishes, new, said once in the question", async () => {
    const { r, at, failed } = await plan(meals([], [T("Roti", "Sabzi")], []));
    expect(failed).toEqual([]);
    expect(r.unmet ?? []).toEqual([]);
    expect(r.gaps ?? []).toEqual([]);
    for (const slot of ["Breakfast", "Lunch", "Dinner"]) expect(at(slot)).toHaveLength(7);
    for (const d of [...at("Breakfast"), ...at("Dinner")]) expect(d.dishes.filter((x) => x.new).length).toBeGreaterThan(0);
    // Lunch keeps their plate: a roti and a sabzi of their category every day.
    for (const d of at("Lunch")) expect(d.dishes.map((x) => kindOf(x.dish))).toEqual(["Roti", "Sabzi"]);
    expect(r.message).toContain("I know only a few dishes for breakfast and dinner, so I've added some new ones.");
    // Said once: never a dish by dish list of the same suggestions, nor a second line saying so.
    expect(r.message).not.toContain("New this week");
    expect(r.message).not.toContain("These are suggestions");
  });

  it("only roti for lunch: every lunch gets a dal or sabzi beside it, new and named, and no meal is flagged", async () => {
    const { r, at, failed } = await plan(meals([T("Paratha")], [T("Roti")], [T("Rice", "Dal")]));
    expect(failed).toEqual([]);
    expect(r.gaps ?? []).toEqual([]);
    expect(r.message).toContain("New this week:");
    for (const d of at("Lunch")) {
      expect(d.dishes.map((x) => kindOf(x.dish))[0]).toBe("Roti");
      const beside = d.dishes.slice(1);
      expect(beside).toHaveLength(1);
      expect(["Dal", "Sabzi"]).toContain(kindOf(beside[0].dish));
      expect(beside[0].new).toBe(true);
      expect(r.message).toContain(beside[0].dish);
    }
  });

  it("a north home's catalog sabzis are north ones, never a bhaja of Bengal's or a poriyal", async () => {
    const { at } = await plan(meals([T("Poha")], [T("Roti", "Sabzi")], [T("Roti", "Dal")]));
    const subs = catalogKind("Sabzi")!.subs;
    const sabzis = at("Lunch").flatMap((d) => d.dishes.map((x) => catalogItem(x.dish)).filter((h) => h?.kind.name === "Sabzi"));
    expect(sabzis).toHaveLength(7);
    for (const hit of sabzis) {
      const cuisines = hit!.item.cuisines?.length ? hit!.item.cuisines : subs.find((s) => s.name === hit!.item.sub)?.cuisines ?? [];
      expect(cuisines, hit!.item.name).toContain("north");
    }
  });

  it("one category a meal: every meal planned from it, none flagged", async () => {
    const { r, at, failed } = await plan(meals([T("Poha")], [T("Sabzi")], [T("Dal")]));
    expect(failed).toEqual([]);
    expect(r.unmet ?? []).toEqual([]);
    for (const slot of ["Breakfast", "Lunch", "Dinner"]) for (const d of at(slot)) expect(d.dishes.length).toBeGreaterThan(0);
  });
});

describe("a one-category lunch or dinner gets the home's bread or rice", () => {
  const kinds = (d: { dishes: { dish: string }[] }) => d.dishes.map((x) => kindOf(x.dish)).sort();
  it("just sabzi, a dal alone: roti beside each, the meal's default; breakfast never gets one", async () => {
    const { at, failed } = await plan(meals([T("Poha")], [T("Sabzi")], [T("Dal")]));
    expect(failed).toEqual([]);
    for (const d of at("Lunch")) expect(kinds(d)).toEqual(["Roti", "Sabzi"]);
    for (const d of at("Dinner")) expect(kinds(d)).toEqual(["Dal", "Roti"]);
    for (const d of at("Breakfast")) expect(kinds(d).filter((k) => ["Roti", "Rice"].includes(k))).toEqual([]);
  });
  it("the home's own rice saved for dinner is the dal's", async () => {
    const { at } = await plan(meals([T("Poha")], [T("Sabzi")], [T("Dal")]), [{ name: "Rice", slot: "Dinner", kind: "Rice" }]);
    for (const d of at("Dinner")) expect(kinds(d)).toEqual(["Dal", "Rice"]);
  });
});
