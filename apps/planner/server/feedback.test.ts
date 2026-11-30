// What the family says about planned dishes (feedback.ts, plan_feedback): every record_feedback answer, rating and swap is
// kept; a dish turned down twice comes back once as `proposed_rule`, and its call keeps the dish out of the plan.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import type { ModelRequest, ModelResult } from "./model";
import { commit, listLibrary, listSlotDays, listSlots, upsertLibrary, upsertSlot } from "./slotStore";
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

// Lane C (staging run muse-glow, 29 Nov). The family's own words to planner_feedback, and what they wanted:
//  "You are repeating two lunch boxes… just make one box for Agastya. And can you update the plan for Monday to Wednesday also
//   with the same structure?" → one box for Agastya, and Monday to Wednesday planned again that way (it was only "Noted: more
//   variety"); "Son's name is Agastya (not Agasti)" → the same boy, renamed (it changed nothing, and a second person came later).
describe("feedback that changes the meals themselves (C1, C2)", () => {
  const SAID = "You are repeating two lunch boxes. One is Agastya's lunch box, and the second is a kid's tiffin, which are both the same. So just make one box for Agastya. And can you update the plan for Monday to Wednesday also with the same structure?";
  /** Shiva, Ankita and their son (saved under `son`), lunch with his box and a second, same box; Monday to Wednesday planned. */
  async function twoBoxes(read: (user: any) => unknown, opts: { son?: string; boxes?: string[] } = {}) {
    const son = opts.son ?? "Agastya", reads: any[] = [];
    const m = async (req: ModelRequest): Promise<ModelResult> => {
      if ((req.purpose ?? "").includes("plan feedback")) { const user = JSON.parse(req.user); reads.push(user); return { ok: true, json: read(user), model: "fake" }; }
      return model(req);
    };
    const k = await boot({ now: () => new Date(2026, 10, 29, 15, 30), model: m });
    for (const name of ["Shiva", "Ankita", son]) await k.op("set_person", { name, group: name === son ? "child" : "adult" });
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
      for (const [slot, order] of [["Lunch", 30], ["Dinner", 50]] as const) upsertSlot(tx, { name: slot, kind: "main", order, templates: [{ parts: [{ items: LIB[slot] }] }] }, "app", ch);
      for (const [slot, names] of Object.entries(LIB)) for (const name of names) upsertLibrary(tx, { name, slot, origin: "setup_named", contains: [], contains_read: READ }, "app", ch);
      for (const [i, box] of (opts.boxes ?? [`${son}'s lunch box`, "kid's tiffin"]).entries())
        upsertSlot(tx, { name: box, kind: "custom", order: 31 + i, usual_people: [son], templates: [{ parts: [{ from: "Lunch" }] }] }, "app", ch);
    });
    expect((await k.op("make_plan", { from: MON, days: 3 })).ok).toBe(true);
    const boxesOn = (date: string) => listSlotDays(k.kit.db, { from: date, to: date }).map((d) => d.slot).filter((s) => /box|tiffin/.test(s));
    return { ...k, reads, boxesOn };
  }

  it("two boxes that are the same become one box for him, and Monday to Wednesday are planned again with it, the new plan sent", async () => {
    const k = await twoBoxes(() => ({ items: [
      { kind: "merge", meals: ["Agastya's lunch box", "kid's tiffin"], who: "Agastya", words: "So just make one box for Agastya" },
      { kind: "replan", from_date: MON, to_date: WED, words: "can you update the plan for Monday to Wednesday also with the same structure?" }] }));
    expect(k.boxesOn(MON)).toEqual(["Agastya's lunch box", "kid's tiffin"]);
    const r = await k.op("feedback", { words: SAID, who: "Shiva" });
    // The read knows the meals and the people by the names saved, so it can name them.
    expect(k.reads[0].slots).toEqual(expect.arrayContaining(["Agastya's lunch box", "kid's tiffin"]));
    expect(k.reads[0].people).toEqual(expect.arrayContaining(["Agastya"]));
    expect(listSlots(k.kit.db).filter((s) => /box|tiffin/.test(s.name)).map((s) => [s.name, s.usual_people])).toEqual([["Agastya's lunch box", ["Agastya"]]]);
    for (const d of [MON, TUE, WED]) expect(k.boxesOn(d)).toEqual(["Agastya's lunch box"]);
    expect(r.changed).toContain("One box for Agastya now: Agastya's lunch box");
    expect(r.changed.join("\n")).not.toContain("Noted: more variety");
    expect(r.meals.filter((x: any) => x.slot === "Agastya's lunch box").map((x: any) => x.date)).toEqual([MON, TUE, WED]);
    expect(r.message).toContain("Monday");
    expect(r.message).toContain("Wednesday");
    expect(r.message).not.toContain("tiffin");
    // Nothing of it is a question for them.
    expect(r.confirm.join("\n")).not.toContain("make one box");
  });

  it("\"update Monday to Wednesday too\" alone plans those days again with today's meals (a box added after they were planned)", async () => {
    const k = await twoBoxes(() => ({ items: [{ kind: "replan", from_date: MON, to_date: WED, words: "update Monday to Wednesday too" }] }), { boxes: [] });
    expect(k.boxesOn(MON)).toEqual([]);
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Agastya's lunch box", kind: "custom", order: 31, usual_people: ["Agastya"], templates: [{ parts: [{ from: "Lunch" }] }] }, "app", ch));
    const r = await k.op("feedback", { words: "update Monday to Wednesday too", who: "Shiva" });
    for (const d of [MON, TUE, WED]) expect(k.boxesOn(d)).toEqual(["Agastya's lunch box"]);
    expect(r.meals.length).toBeGreaterThanOrEqual(9);
    expect(r.message).toContain("Monday");
  });

  it("one of the two boxes taken away already (an earlier change) but still on the planned days: those days lose it", async () => {
    const k = await twoBoxes(() => ({ items: [{ kind: "merge", meals: ["Agastya's lunch box", "kid's tiffin"], who: "Agastya", words: "just make one box for Agastya" }] }));
    commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "kid's tiffin", active: false }, "app", ch));
    const r = await k.op("feedback", { words: "just make one box for Agastya", who: "Shiva" });
    for (const d of [MON, TUE, WED]) expect(k.boxesOn(d)).toEqual(["Agastya's lunch box"]);
    expect(r.changed).toContain("One box for Agastya now: Agastya's lunch box");
  });

  it("a box they say to stop making is off the plan, and off the days planned", async () => {
    const k = await twoBoxes(() => ({ items: [{ kind: "remove", slot: "kid's tiffin", words: "no need for the kid's tiffin" }] }));
    const r = await k.op("feedback", { words: "no need for the kid's tiffin", who: "Shiva" });
    expect(listSlots(k.kit.db).map((s) => s.name)).not.toContain("kid's tiffin");
    for (const d of [MON, TUE, WED]) expect(k.boxesOn(d)).toEqual(["Agastya's lunch box"]);
    expect(r.changed).toContain("No more kid's tiffin");
  });

  it("\"Son's name is Agastya (not Agasti)\": the same boy renamed everywhere, never a second person", async () => {
    const k = await twoBoxes(() => ({ items: [{ kind: "rename", person: "Agasti", name: "Agastya", words: "Son's name is Agastya (not Agasti)." }] }), { son: "Agasti", boxes: ["Agasti's lunch box"] });
    const r = await k.op("feedback", { words: "Son's name is Agastya (not Agasti).", who: "Shiva" });
    expect(k.rows("people").map((p) => p.name).sort()).toEqual(["Agastya", "Ankita", "Shiva"]);
    expect(listSlots(k.kit.db).map((s) => s.name)).toContain("Agastya's lunch box");
    expect(listSlots(k.kit.db).map((s) => s.name)).not.toContain("Agasti's lunch box");
    for (const d of [MON, TUE, WED]) expect(k.boxesOn(d)).toEqual(["Agastya's lunch box"]);
    expect(r.changed).toContain("Agasti is Agastya now");
  });

  it("a rename names the person as saved (the feedback read's person); one of no one is asked about", async () => {
    const k = await twoBoxes(() => ({ items: [{ kind: "rename", person: "Agasti", name: "Agastya", words: "Son's name is Agastya" }] }), { son: "Agasti", boxes: [] });
    await k.op("feedback", { words: "Son's name is Agastya", who: "Shiva" });
    expect(k.rows("people").map((p) => p.name).sort()).toEqual(["Agastya", "Ankita", "Shiva"]);
    const k2 = await twoBoxes(() => ({ items: [{ kind: "rename", name: "Meera", words: "her name is Meera" }] }), { boxes: [] });
    const r2 = await k2.op("feedback", { words: "her name is Meera", who: "Shiva" });
    expect(k2.rows("people").map((p) => p.name).sort()).toEqual(["Agastya", "Ankita", "Shiva"]);
    expect(r2.confirm).toEqual(["Whose name is Meera?"]);
  });
});
