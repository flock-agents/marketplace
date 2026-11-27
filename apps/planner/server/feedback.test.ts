// What the family says about planned dishes (feedback.ts, plan_feedback): every record_feedback answer, rating and swap is
// kept; a dish turned down twice comes back once as `proposed_rule`, and its call keeps the dish out of the plan.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { commit, listLibrary, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { swappedPlate } from "./feedback";

const MON = "2026-11-30", TUE = "2026-12-01", WED = "2026-12-02";
const READ = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
const LIB: Record<string, string[]> = { Lunch: ["Sambar", "Rajma", "Kadhi", "Chole"], Dinner: ["Palak paneer", "Aloo gobi", "Bhindi"] };

async function model(req: ModelRequest): Promise<ModelResult> {
  const user = JSON.parse(req.user);
  const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
  if ((req.purpose ?? "").includes("calendar")) return ok({ changes: [] });
  if ((req.purpose ?? "").includes("contain")) return ok(Object.fromEntries(user.dishes.map((d: string) => [d, Object.fromEntries(user.tags.map((t: string) => [t, false]))])));
  return ok({ dishes: (user.dishes ?? []).map((d: any) => ({ slot: d.slot, name: d.name, ingredients: [{ item: d.name.toLowerCase(), amount: 100, unit: "g", tags: [] }] })) });
}

/** Asha and Ravi, lunch and dinner from their own dishes, the week of 30 Nov planned on Sunday 29 Nov. */
async function planned() {
  const k = await boot({ now: () => new Date(2026, 10, 29, 11, 0), model });
  await k.op("set_person", { name: "Asha", group: "adult" });
  await k.op("set_person", { name: "Ravi", group: "adult" });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const [slot, order] of [["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name: slot, kind: "main", order, templates: [{ parts: [{ items: LIB[slot] }] }] }, "app", ch);
    for (const [slot, names] of Object.entries(LIB)) for (const name of names) upsertLibrary(tx, { name, slot, origin: "setup_named", contains: [], contains_read: READ }, "app", ch);
  });
  expect((await k.op("make_plan", { week_start: MON })).ok).toBe(true);
  const dishesAt = (date: string, slot: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot)?.dishes.map((x) => x.dish) ?? [];
  const feedback = () => k.rows("plan_feedback").map((r) => ({ date: r.date, slot: r.slot, dish: r.dish, kind: r.kind, to: r.to, who: r.who, quote: r.quote }));
  return { ...k, dishesAt, feedback };
}

describe("plan_feedback", () => {
  it("record_feedback, rate_dishes and a swap with set_slot_day each keep a row", async () => {
    const k = await planned();
    const [lunch] = k.dishesAt(MON, "Lunch");
    const [dinner] = k.dishesAt(MON, "Dinner");
    await k.op("record_feedback", { date: MON, slot: "Lunch", dish: lunch, made: true, liked: true, again: true, who: "Asha", quote: "loved it" });
    await k.op("rate_dishes", { ratings: [{ dish: dinner, rating: "didnt_work", note: "too oily", said_by: "Ravi" }, { dish: "Bhindi", rating: "okay" }] });
    const tuesday = k.dishesAt(TUE, "Lunch");
    await k.op("set_slot_day", { date: TUE, slot: "Lunch", dishes: ["Rajma chawal"] });
    expect(k.feedback()).toEqual([
      { date: MON, slot: "Lunch", dish: lunch, kind: "liked", to: null, who: "Asha", quote: "loved it" },
      { date: "2026-11-29", slot: null, dish: dinner, kind: "disliked", to: null, who: "Ravi", quote: "too oily" },
      { date: "2026-11-29", slot: null, dish: "Bhindi", kind: "made", to: null, who: null, quote: null },
      ...tuesday.map((dish) => ({ date: TUE, slot: "Lunch", dish, kind: "swapped", to: "Rajma chawal", who: null, quote: null })),
    ]);
  });

  it("not made keeps nothing; liked but not again, and a swap before it is cooked, are kept", async () => {
    const k = await planned();
    const [mon] = k.dishesAt(MON, "Dinner");
    await k.op("record_feedback", { date: MON, slot: "Dinner", dish: mon, made: false });
    expect(k.feedback()).toEqual([]);
    await k.op("record_feedback", { date: MON, slot: "Dinner", dish: mon, made: true, liked: true, again: false });
    const [wed] = k.dishesAt(WED, "Lunch");
    await k.op("record_feedback", { date: WED, slot: "Lunch", dish: wed, answer: "swap", who: "Ravi" });
    expect(k.feedback().map((r) => [r.dish, r.kind, r.who])).toEqual([[mon, "again_no", null], [wed, "swapped", "Ravi"]]);
  });

  it("a dish turned down twice is asked about once, and its call keeps it out of the plan", async () => {
    const k = await planned();
    const first = await k.op("rate_dishes", { ratings: [{ dish: "Kadhi", rating: "didnt_work", said_by: "Ravi" }] });
    expect(first.proposed_rule).toBeUndefined();
    const second = await k.op("rate_dishes", { date: "2026-11-27", ratings: [{ dish: "Kadhi", rating: "didnt_work", said_by: "Ravi" }] });
    expect(second.proposed_rule).toEqual({ dish: "Kadhi", times: 2, who: "Ravi", say: "Should I stop planning Kadhi?", op: "rate_dishes",
      body: { ratings: [{ dish: "Kadhi", rating: "didnt_work", again: false, said_by: "Ravi" }] } });
    // Asked once: a third time does not ask again.
    const third = await k.op("rate_dishes", { date: "2026-11-26", ratings: [{ dish: "Kadhi", rating: "didnt_work", said_by: "Ravi" }] });
    expect(third.proposed_rule).toBeUndefined();
    // The family said yes: the proposal's own call.
    const yes = await k.op(second.proposed_rule.op, second.proposed_rule.body);
    expect(yes.dishes[0].name).toBe("Kadhi");
    expect(listLibrary(k.kit.db, { names: ["Kadhi"] }).every((r) => r.disliked)).toBe(true);
    expect(k.feedback().at(-1)!.kind).toBe("again_no");
    await k.op("make_plan", { week_start: MON });
    expect(k.rows("slot_dishes").map((x) => x.dish)).not.toContain("Kadhi");
  });

  it("turned down by different people, in different ways: asked of the whole family", async () => {
    const k = await planned();
    const day = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"].find((d) => k.dishesAt(d, "Lunch").includes("Rajma"))!;
    const swap = await k.op("set_slot_day", { date: day, slot: "Lunch", dishes: ["Khichdi"] });
    expect(swap.proposed_rule).toBeUndefined();
    const r = await k.op("rate_dishes", { ratings: [{ dish: "Rajma", rating: "didnt_work", said_by: "Asha" }] });
    expect(r.proposed_rule).toMatchObject({ dish: "Rajma", times: 2, who: null, say: "Should I stop planning Rajma?" });
    expect(r.proposed_rule.body.ratings[0].said_by).toBeUndefined();
  });

  it("again must be true or false", async () => {
    const k = await planned();
    const r = await k.owner("POST", "/api/dish-book/ratings", { ratings: [{ dish: "Kadhi", rating: "good", again: "no" }] });
    expect(r.status).toBe(400);
    expect(k.feedback()).toEqual([]);
  });
});

describe("swappedPlate: a named swap is what they named, in place of the dish", () => {
  it("their rice or bread takes the plate's; every other dish stays", () => {
    expect(swappedPlate(["Chapati", "Mixed dal"], "Mixed dal", ["Sambar", "Rice"])).toEqual(["Sambar", "Rice"]);
    expect(swappedPlate(["Chapati", "Mixed dal", "Bhindi"], "Mixed dal", ["Rajma"])).toEqual(["Chapati", "Rajma", "Bhindi"]);
    expect(swappedPlate(["Rice", "Sambar"], "sambar", ["Rasam", "Rice"])).toEqual(["Rasam", "Rice"]);
  });
  it("a dish not on the plate: the meal is what they named", () => {
    expect(swappedPlate(["Chapati", "Toor dal"], "Mixed dal", ["Sambar", "Rice"])).toEqual(["Sambar", "Rice"]);
  });
});
