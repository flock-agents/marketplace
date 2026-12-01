// M2, the first plan: plan, score and revise with fake model answers. A category ("Dal") or a plate that breaks someone's needs
// (a vegetarian's chicken, a child's box that leaks) fails at the scorer and is replaced in a revise round; a round that is no
// better is not kept; the reply never carries the scorer's internal reasons.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const FROM = "2026-12-02"; // Wednesday

/** A household already read (Shiva's family, shiva-exp25), saved straight to the store. */
const SHIVA = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: ["all vegetarian, no eggs at home"], presence: { usuallyHome: true }, said: [] },
    { id: "appa", kind: "person", name: "Appa", parent: "household", about: ["diabetic", "two phulkas, no rice at night"], presence: { usuallyHome: true }, said: [] },
    { id: "agastya", kind: "person", name: "Agastya", parent: "household", about: ["6 years old", "nut-free school box"], presence: { usuallyHome: true }, said: [] },
  ],
  routine: { meals: [{ name: "Breakfast", usual: "idli, dosa" }, { name: "Lunch", usual: "rice, sambar, sabzi, curd" }, { name: "Dinner", usual: "chapati with dal or sabzi" }],
    where: [{ who: "agastya", meal: "Lunch", days: "Mon to Fri, school days", where: "packed" }],
    cooks: [{ cook: "Lakshmi", days: "Mon to Sat", at: "07:30", meals: ["Breakfast", "Lunch"], time: "an hour" }], words: [] },
  requirements: [{ id: "no-eggs", text: "no eggs at home", who: [], meals: [], hard: true, said: { quote: "no eggs at home" } },
    { id: "box", text: "one simple dish in Agastya's box, nothing with nuts", who: ["agastya"], meals: ["Lunch"], days: "school days", hard: true, said: { quote: "just one simple thing" } }],
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, requirements: 0.3 },
};

const day = (date: string, lunchBox: string[] | null, dinner: string[]): PlannedMeal[] => [
  { date, meal: "Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney"], plates: [{ who: "household", dishes: ["Idli", "Coconut chutney"] }, { who: "appa", dishes: ["Ragi dosa"] }] },
  { date, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"],
    plates: [{ who: "household", dishes: ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"] }, ...(lunchBox ? [{ who: "agastya", dishes: lunchBox, packed: true }] : [])] },
  { date, meal: "Dinner", status: "cook", dishes: dinner, plates: [{ who: "household", dishes: dinner }, { who: "appa", dishes: ["Phulka"], note: "two phulkas, no rice" }] },
];

const FIRST = { meals: [...day("2026-12-02", ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"], ["Phulka", "Dal", "Bhindi sabzi"]),
  ...day("2026-12-03", ["Lemon rice"], ["Phulka", "Palak dal", "Aloo gobi"]), ...day("2026-12-04", ["Curd rice"], ["Phulka", "Dal fry", "Cabbage sabzi"])], new_to_family: [] };
const FAILS = {
  ...allPass(FIRST.meals, ["no-eggs", "box"]),
  meals: FIRST.meals.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => {
    if (m.date === "2026-12-02" && m.meal === "Dinner" && p.who === "household") return { who: p.who, score: 3, ok: false, why: "Dal is a category, not a dish: which dal? Use Toor dal tadka." };
    if (m.date === "2026-12-02" && m.meal === "Lunch" && p.who === "agastya") return { who: p.who, score: 2, ok: false, why: "four dishes and sambar that leaks: one simple dish travels" };
    return { who: p.who, score: 9, ok: true, why: "fine" };
  }) })),
  requirements: [{ id: "no-eggs", met: true, why: "", meals: [] }, { id: "box", met: false, why: "Wednesday's box is four things", meals: ["2026-12-02 Lunch"] }],
};
const REVISED = { meals: [
  { date: "2026-12-02", meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd", "Curd rice"],
    plates: [{ who: "household", dishes: ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"] }, { who: "agastya", dishes: ["Curd rice"], packed: true }] },
  { date: "2026-12-02", meal: "Dinner", status: "cook", dishes: ["Phulka", "Toor dal tadka", "Bhindi sabzi"],
    plates: [{ who: "household", dishes: ["Phulka", "Toor dal tadka", "Bhindi sabzi"] }, { who: "appa", dishes: ["Phulka"], note: "two phulkas, no rice" }] },
], new_to_family: ["Drumstick sambar"] };
const REPLY = { message: "Here's a start for the next three days. Tell me what to swap.", question: "" };

async function setup(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  k.planner.week.households.save({ ...stored, household: SHIVA as never }, "test");
  return k;
}

describe("M2: the first plan", () => {
  it("plan, score, revise the failing meals, score again, reply: categories and a leaky box never reach the saved plan", async () => {
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals], ["no-eggs", "box"])], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    const r = await k.op("plan", {});
    expect(r.ok).toBe(true);
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score", "reply"]);
    // The revise call is asked only the failing meals, with the scorer's own reasons.
    const revise = model.calls[2].user;
    expect(revise).toContain("- 2026-12-02 Dinner\n  failed because: household: Dal is a category");
    expect(revise).toContain("- 2026-12-02 Lunch");
    expect(revise).not.toContain("- 2026-12-03 Lunch");
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-04");
    expect(saved).toHaveLength(9);
    expect(saved.flatMap((m) => m.dishes)).not.toContain("Dal");
    const wedLunch = saved.find((m) => m.date === "2026-12-02" && m.meal === "Lunch")!;
    expect(wedLunch.plates.find((p) => p.who === "agastya")).toEqual({ who: "agastya", dishes: ["Curd rice"], packed: true });
    // The new dish is marked for the reminder's question.
    expect(wedLunch.dishRows.find((d) => d.name === "Drumstick sambar")!.new).toBe(true);
    // The message: the plain list, the reply's words, the link; nothing internal.
    expect(r.message).toContain("Wednesday to Friday is planned.");
    expect(r.message).toContain("*Wednesday*");
    expect(r.message).toContain("Dinner: Phulka, Toor dal tadka, Bhindi sabzi. Appa: Phulka (two phulkas, no rice)");
    expect(r.message).toContain("Agastya's box: Curd rice");
    expect(r.message).toContain(REPLY.message);
    expect(r.message).toContain("[Week page](/a/t/?flock_scope=app#/week?week=2026-11-30)");
    for (const internal of ["category", "failed because", "score", "requirement", "travels", "no-eggs"]) expect(r.message.toLowerCase()).not.toContain(internal);
    // The reply's call sees the meals and what still fails, never writes them itself.
    expect(model.calls[4].user).toContain("Still not working (for you only):\n(nothing)");
  });

  it("a revise round that scores no better is not kept, and the loop stops", async () => {
    const worse = { ...FAILS, meals: FAILS.meals.map((m) => ({ ...m, plates: m.plates.map((p) => ({ ...p, score: 1, ok: false })) })) };
    const model = fakeModel({ plan: [FIRST], score: [FAILS, worse], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", {});
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score", "reply"]);
    const wedDinner = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Dinner")!;
    expect(wedDinner.dishes).toEqual(["Phulka", "Dal", "Bhindi sabzi"]);
  });

  it("nothing fails: plan, score, reply; three calls", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, ["no-eggs", "box"])], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", {});
    expect(model.purposes()).toEqual(["plan", "score", "reply"]);
  });

  it("the plan prompt carries the household, the meals to plan and the category rule; the scorer is asked only changed plates", async () => {
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals])], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", {});
    const plan = model.calls[0];
    expect(plan.system).toContain("never a category of food");
    expect(plan.user).toContain("nut-free school box");
    expect(plan.user).toContain("- 2026-12-04 Dinner");
    const second = model.calls[3].user;
    const toScore = second.slice(second.indexOf("Plates to score:"), second.indexOf("\n\n", second.indexOf("Plates to score:")));
    expect(toScore).toBe("Plates to score:\n2026-12-02 Lunch\n2026-12-02 Dinner");
  });

  it("a model that cannot plan: the plain line, nothing saved", async () => {
    const model = fakeModel({});
    const k = await setup(model);
    const r = await k.op("plan", {});
    expect(r).toMatchObject({ ok: false, say: "I couldn't plan the meals just now. I'll try again shortly." });
    expect(k.rows("slot_days")).toHaveLength(0);
  });
});
