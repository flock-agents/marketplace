// Round 16 (owner): Ease counts the cook's real work. Work two dishes share (one dough, one pot of rice, one batter, one sauce,
// the same ingredients, the same pan) counts once; a dish with its own process, a new vessel and new ingredients costs its full
// work. Each dish's work is the model's judgement (fake here), kept per dish; a call that fails falls back to the usual estimate,
// logged; a read that would make a dish nearly free is not believed.
import { describe, expect, it } from "bun:test";
import { checkedWork, listDishWork, mealWork, type DishWork } from "./blocks";
import { boot } from "./testkit";
import { fakeBlocks } from "./replay.fixture";
import { scoreMeal } from "./score/mealScore";
import { DEFAULT_PROFILE } from "./score/profile";
import { mealMinutes } from "./score/window";
import type { DishView, MealView, Role } from "./score/types";
import type { ModelRequest, ModelResult } from "./model";
import { ruleImpacts } from "./ruleImpact";
import { savePerson } from "./profiles";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";

/** A dish as the model judged it (the fake), checked. */
const work = (name: string): DishWork | null => { const x = fakeBlocks({ dishes: [name] }).dishes[0] as Record<string, unknown>; return "base" in x || "utensils" in x ? checkedWork(name, x) : null; };
const dish = (name: string, role: Role, kind: string | null = null): DishView => ({ name, key: name.toLowerCase(), kind, role, isNew: false, forPeople: [], notFor: [], prep: null,
  cuisines: [], made: false, note: null, work: work(name) });
const meal = (dishes: DishView[]): MealView => ({ date: "2026-12-01", weekday: "Tue", slot: "Lunch", meal: "lunch", dishes, window: { minutes: 60, busy: false, group: "g", groupPrep: mealMinutes(dishes), reason: "" },
  eaters: [{ name: "Asha", plate: dishes, breaks: [], portionForm: null, likes: [], dislikes: [], goals: [], shoulds: [], relaxedBefore: false }],
  sinceSame: null, sinceKind: null, frequency: [], cuisines: [], today: null });
const ease = (ds: DishView[]) => scoreMeal(meal(ds), DEFAULT_PROFILE).scores.ease;
const ROTI = dish("Roti", "staple", "Roti"), CHAPATI = dish("Chapati", "staple", "Roti"), DAL = dish("Dal tadka", "main", "Dal"), JEERA = dish("Jeera aloo", "main", "Sabzi");

describe("the cook's work at a meal: what dishes share counts once", () => {
  it("roti and chapati from one atta dough on the same tawa cost little more than one of them: the meal's Ease nearly the same", () => {
    const one = mealMinutes([ROTI, DAL]), both = mealMinutes([ROTI, CHAPATI, DAL]);
    expect(both - one).toBeLessThanOrEqual(0.4 * mealMinutes([CHAPATI]));
    expect(Math.abs(ease([ROTI, CHAPATI, DAL]) - ease([ROTI, DAL]))).toBeLessThanOrEqual(0.5);
  });
  it("a dish with its own process, a new vessel and new ingredients costs its full work", () => {
    const added = mealMinutes([ROTI, DAL, JEERA]) - mealMinutes([ROTI, DAL]);
    expect(added).toBeGreaterThanOrEqual(0.9 * mealMinutes([JEERA]));
    expect(ease([ROTI, DAL, JEERA])).toBeLessThan(ease([ROTI, CHAPATI, DAL]));
  });
  it("rice and curd rice share the pot of rice", () => {
    const RICE = dish("Steamed rice", "staple", "Rice"), CURD_RICE = dish("Curd rice", "complete", "Flavoured rice");
    expect(mealMinutes([RICE, CURD_RICE])).toBeLessThan(mealMinutes([RICE]) + mealMinutes([CURD_RICE]) - 10);
  });
  it("another kitchen: pasta and garlic bread share no base or pan (only a little garlic); two pastas from one sauce share the sauce", () => {
    const PENNE = dish("Penne arrabbiata", "complete", "Pasta"), SPAGHETTI = dish("Spaghetti arrabbiata", "complete", "Pasta"), BREAD = dish("Garlic bread", "side", "Bread");
    expect(mealMinutes([PENNE, BREAD]) - mealMinutes([PENNE])).toBeGreaterThanOrEqual(0.85 * mealMinutes([BREAD]));
    expect(mealMinutes([PENNE, SPAGHETTI])).toBeLessThan(mealMinutes([PENNE]) + mealMinutes([SPAGHETTI]) - 15);
  });
  it("a judgement that would make a dish nearly free is not believed: the dish keeps its usual estimate", () => {
    const tiny = checkedWork("Rajma", { base: null, finish_minutes: 1, ingredients: [], utensils: [] });
    const RAJMA = { ...dish("Rajma", "main", "Dal"), work: tiny }, PLAIN = { ...dish("Rajma", "main", "Dal"), work: null };
    expect(mealWork([{ work: tiny, estimate: 25, extra: 0 }])).toBe(25);
    expect(mealMinutes([RAJMA])).toBe(mealMinutes([PLAIN]));
  });
});

describe("the judgement in a plan: once per dish, from the model, with or without saved ingredients", () => {
  const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
  const plan = async (blocks: (u: any) => ModelResult) => {
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      const p = req.purpose ?? "", u = JSON.parse(req.user);
      if (p.includes("how dishes are made")) return blocks(u);
      if (p.includes("contain")) return ok(Object.fromEntries((u.dishes ?? []).map((d: string) => [d, {}])));
      if (p.includes("ingredients")) return ok({ dishes: (u.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: "salt", amount: 1, unit: "g" }] })) });
      return ok({});
    };
    const k = await boot({ model, now: () => new Date(2026, 10, 29, 10) });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      savePerson(tx, { name: "Asha" }, "t", ch); savePerson(tx, { name: "Leo" }, "t", ch);
      upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti", dish: "Roti" }, { kind: "Dal" }] }] }, "t", ch);
      upsertSlot(tx, { name: "Leo's dinner", kind: "addon", addon_of: "Dinner", order: 51, usual_people: ["Leo"], templates: [{ parts: [{ kind: "Roti", dish: "Chapati" }] }] }, "t", ch);
      for (const [name, slot, kind] of [["Roti", "Dinner", "Roti"], ["Dal tadka", "Dinner", "Dal"], ["Moong dal", "Dinner", "Dal"], ["Chapati", "Leo's dinner", "Roti"]])
        upsertLibrary(tx, { name, slot, kind, origin: "setup_named" }, "t", ch);
    });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    return { k, r };
  };
  it("no ingredients saved: the model's judgement still makes roti and his chapati nearly one dish's work; judged once and kept", async () => {
    const { k, r } = await plan((u) => ok(fakeBlocks(u)));
    expect(r.ok).toBe(true);
    const kept = listDishWork(k.kit.db);
    expect(kept.get("roti")?.base?.name).toBe("atta dough");
    expect(kept.get("chapati")?.base?.name).toBe("atta dough");
    const day = listSlotDays(k.kit.db, { from: "2026-11-30", to: "2026-11-30" })[0];
    expect(day.dishes.map((x) => x.dish)).toEqual(expect.arrayContaining(["Roti", "Chapati"]));
  });
  it("the model's call fails: the usual estimate, logged, and the plan goes out", async () => {
    const { k, r } = await plan(() => ({ ok: false, code: "unavailable", message: "down" }));
    expect(r.ok).toBe(true);
    expect(ruleImpacts("blocks.fallback").at(-1)).toMatchObject({ quote: "unavailable", after: "usual estimate" });
    expect(listDishWork(k.kit.db).size).toBe(0);
  });
});
