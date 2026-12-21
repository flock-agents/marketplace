// The first real eval of 5.0 (owner family): the first plan saved nothing because the model wrote "breakfast" where the target
// was "Breakfast", and the reply still said the days were planned; the routine stayed empty after the whole setup, and every
// quote was kept twice. Each is held here with fake answers shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, conversation, fakeModel } from "./fakeModel.fixture";
import { PLAN_FAILED } from "./cycle";
import type { ModelRequest } from "../model";

const NOW = () => new Date("2026-12-01T10:00:00");
const DAYS = ["2026-12-02", "2026-12-03", "2026-12-04"];
const lower = (date: string, meal: string) => ({ date, meal, status: "cook", dishes: ["Phulka", "Bhindi sabzi"], plates: [{ who: "household", dishes: ["Phulka", "Bhindi sabzi"] }] });
const REPLY = { message: "Here's a start.", question: "" };
const said = (quote: string) => ({ quote, by: "Yogesh" });

describe("the first real run's plan", () => {
  it("meal names in another case (no ids) still save every meal", async () => {
    const plan = { meals: DAYS.flatMap((d) => ["breakfast", "lunch", "dinner"].map((m) => lower(d, m))) };
    const model = fakeModel({ plan: [plan], score: [(req: ModelRequest) => allPass([])], reply: [REPLY] });
    const k = await boot({ model, now: NOW });
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(model.purposes()).toEqual(["plan", "score"]);
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-04");
    expect(saved).toHaveLength(9);
    expect(saved.map((m) => m.meal).slice(0, 3)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(r.facts.meals.find((m: any) => m.meal === "Breakfast").dishes).toBe("Phulka, Bhindi sabzi");
  });

  it("meals answered by their ids are matched on the id", async () => {
    const plan = { meals: DAYS.flatMap((d) => ["Breakfast", "Lunch", "Dinner"].map((m) => ({ ...lower("", ""), id: `${d}|${m}`, date: undefined, meal: undefined }))) };
    const model = fakeModel({ plan: [plan], score: [allPass([])], reply: [REPLY] });
    const k = await boot({ model, now: NOW });
    await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(k.planner.week.plans.list("2026-12-02", "2026-12-04")).toHaveLength(9);
    expect(model.calls[0].user).toContain("- 2026-12-02|Breakfast");
  });

  it("meals left out are asked once more with their exact ids", async () => {
    const first = { meals: [lower("2026-12-02", "Breakfast"), { ...lower("2026-12-09", "Brunch") }] };
    const second = { meals: DAYS.flatMap((d) => ["Breakfast", "Lunch", "Dinner"].map((m) => ({ ...lower(d, m), id: `${d}|${m}` }))) };
    const model = fakeModel({ plan: [first, second], score: [allPass([])], reply: [REPLY] });
    const k = await boot({ model, now: NOW });
    await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(model.purposes()).toEqual(["plan", "plan", "score"]);
    expect(model.calls[1].user).toContain("it used ids that are not in the list: 2026-12-09 Brunch");
    expect(model.calls[1].user).toContain("2026-12-04|Dinner");
    expect(model.calls[1].user).not.toContain("- 2026-12-02|Breakfast");
    expect(k.planner.week.plans.list("2026-12-02", "2026-12-04")).toHaveLength(9);
  });

  it("an empty plan answer is asked once more; still empty: nothing saved, nothing scored, and the answer says it failed, never planned", async () => {
    const model = fakeModel({ plan: [{ meals: [] }], score: [allPass([])], reply: [REPLY] });
    const k = await boot({ model, now: NOW });
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(model.purposes()).toEqual(["plan", "plan"]);
    expect(r).toMatchObject({ ok: false, facts: { failed: PLAN_FAILED } });
    expect(r.message).toBeUndefined();
    expect(r.facts.meals).toBeUndefined();
    expect(k.rows("slot_days")).toHaveLength(0);
  });
});

describe("the first real run's setup", () => {
  const lines = conversation("owner-v5-run1-setup").slice(0, 13).map((l, i) => ({ id: `s${i}`, who: l.who, text: l.text }));
  const READ = {
    tree: { upsert: [
      { id: "household", kind: "household", name: "Household", about: ["mostly roti sabzi, North Indian", "vegetarian, all eat eggs"], said: [said("mostly roti sabzi yaar, north indian stuff"), said("we're vegetarian but we all eat eggs")] },
      { id: "evani", kind: "person", name: "Evani", about: ["eats what we eat, a bit extra ghee on her chapati"], said: [said("evani too after school"), said("evani too after school")] },
    ] },
    routine: {
      slots: { upsert: [{ name: "Breakfast", usual: "eggs usually, sometimes poha" }, { name: "Lunch", usual: "just roti and one sabzi, no dal" }, { name: "Dinner", usual: "roti, dal, sabzi" }] },
      where: { upsert: [{ who: "household", meal: "Lunch", weekdays: [], where: "home" }] },
      cooks: { upsert: [{ cook: "the cook", paid: true, days: "every day", at: "06:00", meals: ["Breakfast", "Lunch"] }, { cook: "the cook", paid: true, days: "every day", at: "17:00", meals: ["Dinner"], time: "5 to 6:30" }] },
      words: { add: ["when the cook is off, Yogesh or Kritika cook something simple or order in from Swiggy"] },
    },
    touches: [], answered: ["cook", "lunchWhere", "familyBreakfast", "familyLunch", "familyDinner", "special"], saved: ["Cook comes morning around 6 and evening 5 to 6:30"],
  };

  it("the routine has the three meals with their words, the cook's two visits and lunch at home; each quote kept once", async () => {
    const model = fakeModel({ read: [READ] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: lines, butler: "Butler" });
    const h = k.planner.week.households.load().household;
    expect(h.routine.meals.map(({ id: _id, ...m }) => m)).toEqual(READ.routine.slots.upsert);
    expect(h.routine.cooks.map((c) => [c.at, c.meals])).toEqual([["06:00", ["Breakfast", "Lunch"]], ["17:00", ["Dinner"]]]);
    expect(h.routine.where.map(({ id: _id, ...w }) => w)).toEqual([{ who: "household", meal: "Lunch", weekdays: [], where: "home" }]);
    const evani = h.tree.find((n) => n.id === "evani")!;
    expect(evani.said.map((s) => s.quote)).toEqual(["evani too after school"]);
    // The same words sent back again with the next read are not kept twice.
    const k2 = fakeModel({ read: [READ, { ...READ, routine: undefined, touches: [], answered: [], saved: [] }] });
    const b = await boot({ model: k2, now: NOW });
    await b.op("tell", { lines: lines.slice(0, 5), butler: "Butler" });
    await b.op("tell", { lines: lines.slice(5), butler: "Butler" });
    const again = b.planner.week.households.load().household;
    expect(again.tree.find((n) => n.id === "household")!.said.map((s) => s.quote)).toEqual(["mostly roti sabzi yaar, north indian stuff", "we're vegetarian but we all eat eggs"]);
    expect(again.routine.meals).toHaveLength(3);
  });

  it("the read's schema spells out the routine's fields, so a model can fill them", async () => {
    const model = fakeModel({ read: [READ] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: lines.slice(0, 2), butler: "Butler" });
    const schema = JSON.stringify(model.calls[0].schema);
    for (const f of ["usual", "where", "paid", "at", "time", "upsert", "remove"]) expect(schema).toContain(`"${f}"`);
    expect(model.calls[0].system).toContain("every list is changed item by item, never replaced");
  });
});
