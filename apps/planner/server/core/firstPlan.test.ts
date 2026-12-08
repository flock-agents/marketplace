// M2, the first plan: plan, score and revise with fake model answers. A category ("Dal") or a plate that breaks someone's needs
// (a vegetarian's chicken, a child's box that leaks) fails at the scorer and is replaced in a revise round; a round that is no
// better is not kept; the reply never carries the scorer's internal reasons.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const FROM = "2026-12-02"; // Wednesday

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const need = (id: string, text: string, extra: object = {}) => ({ id, text, meals: [], hard: true, said: { quote: text }, ...extra });
const person = (id: string, name: string, needs: object[] = [], about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, needs, presence: { usuallyHome: true }, said: [] });
/** A household already read (Shiva's family, shiva-exp25), saved straight to the store. */
const SHIVA = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("no-eggs", "vegetarian, no eggs at home")], presence: { usuallyHome: true }, said: [] },
    person("shiva", "Shiva"), person("ankita", "Ankita"),
    person("appa", "Appa", [need("diabetic", "diabetic"), need("no-rice-night", "two phulkas, no rice at night", { meals: ["Dinner"] })]),
    person("agastya", "Agastya", [need("box", "one simple dish in his school box, nothing with nuts", { meals: ["Lunch"], days: "school days" })], ["6 years old"]),
  ],
  routine: { meals: [{ name: "Breakfast", usual: "idli, dosa" }, { name: "Lunch", usual: "rice, sambar, sabzi, curd" }, { name: "Dinner", usual: "chapati with dal or sabzi" }],
    where: ["shiva", "ankita", "agastya"].map((who) => ({ who, meal: "Lunch", weekdays: WEEKDAYS, where: "packed" })),
    cooks: [{ cook: "Lakshmi", days: "Mon to Sat", at: "07:30", meals: ["Breakfast", "Lunch"], time: "an hour" }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const NEEDS = ["no-eggs", "diabetic", "no-rice-night", "box"];
const EVERYONE = ["shiva", "ankita", "appa", "agastya"];
const plates = (dishes: string[], own: Record<string, { dishes: string[]; packed?: boolean; note?: string }> = {}) =>
  EVERYONE.map((who) => ({ who, dishes, ...own[who] }));
const LUNCH = ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"];

const day = (date: string, box: string[], dinner: string[]): PlannedMeal[] => [
  { date, meal: "Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney", "Ragi dosa"], plates: plates(["Idli", "Coconut chutney"], { appa: { dishes: ["Ragi dosa", "Coconut chutney"] } }) },
  { date, meal: "Lunch", status: "cook", dishes: [...LUNCH, ...box.filter((d) => !LUNCH.includes(d))],
    plates: plates(LUNCH, { shiva: { dishes: LUNCH, packed: true }, ankita: { dishes: LUNCH, packed: true }, agastya: { dishes: box, packed: true } }) },
  { date, meal: "Dinner", status: "cook", dishes: dinner, plates: plates(dinner, { appa: { dishes: dinner, note: "two phulkas, no rice" } }) },
];

const FIRST = { meals: [...day("2026-12-02", LUNCH, ["Phulka", "Dal", "Bhindi sabzi"]),
  ...day("2026-12-03", ["Lemon rice"], ["Phulka", "Palak dal", "Aloo gobi"]), ...day("2026-12-04", ["Curd rice"], ["Phulka", "Dal fry", "Cabbage sabzi"])], new_to_family: [] };
const FAILS = {
  ...allPass(FIRST.meals, NEEDS),
  meals: FIRST.meals.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => {
    if (m.date === "2026-12-02" && m.meal === "Dinner" && p.who === "shiva") return { who: p.who, score: 3, ok: false, why: "Dal is a category, not a dish: which dal? Use Toor dal tadka." };
    if (m.date === "2026-12-02" && m.meal === "Lunch" && p.who === "agastya") return { who: p.who, score: 2, ok: false, why: "four dishes and sambar that leaks: one simple dish travels" };
    return { who: p.who, score: 9, ok: true, why: "fine" };
  }) })),
  needs: [...NEEDS.filter((id) => id !== "box").map((id) => ({ id, met: true, why: "", meals: [] })), { id: "box", met: false, why: "Wednesday's box is four things", meals: ["2026-12-02 Lunch"] }],
};
const TOOR = ["Phulka", "Toor dal tadka", "Bhindi sabzi"];
const REVISED = { meals: [
  { date: "2026-12-02", meal: "Lunch", status: "cook", dishes: [...LUNCH, "Curd rice"],
    plates: plates(LUNCH, { shiva: { dishes: LUNCH, packed: true }, ankita: { dishes: LUNCH, packed: true }, agastya: { dishes: ["Curd rice"], packed: true } }) },
  { date: "2026-12-02", meal: "Dinner", status: "cook", dishes: TOOR, plates: plates(TOOR, { appa: { dishes: TOOR, note: "two phulkas, no rice" } }) },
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
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals], NEEDS)], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(r.ok).toBe(true);
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score", "reply"]);
    // The revise call is asked only the failing meals, with the scorer's own reasons.
    const revise = model.calls[2].user;
    expect(revise).toContain("- 2026-12-02|Dinner\n  now: Phulka, Dal, Bhindi sabzi");
    expect(revise).toContain("  eating: shiva (Shiva), ankita (Ankita), appa (Appa), agastya (Agastya)\n  needs here: no-eggs, diabetic, no-rice-night\n  failed because: shiva: Dal is a category");
    // Small and focused: each need that holds there once, the other meals by their dishes only; no household dump, no ideas.
    expect(revise).toContain("Needs (by id):\n- no-eggs (Household): vegetarian, no eggs at home [hard]");
    expect(revise).toContain("Fixed meals (dishes only, for variety; do not return them):\n2026-12-02 Breakfast: Idli (shiva, ankita, agastya only), Coconut chutney, Ragi dosa (appa only)");
    for (const bloat of ['"tree"', "Dish ideas", "| plates: shiva: Idli"]) expect(revise).not.toContain(bloat);
    expect(model.calls[2].system).toContain("Return only those meals");
    expect(revise).toContain("- 2026-12-02|Lunch");
    expect(revise).not.toContain("- 2026-12-03|Lunch");
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-04");
    expect(saved).toHaveLength(9);
    expect(saved.flatMap((m) => m.dishes)).not.toContain("Dal");
    const wedLunch = saved.find((m) => m.date === "2026-12-02" && m.meal === "Lunch")!;
    expect(wedLunch.plates.find((p) => p.who === "agastya")).toEqual({ who: "agastya", dishes: ["Curd rice"], packed: true });
    // The new dish is marked for the reminder's question.
    expect(wedLunch.dishRows.find((d) => d.name === "Drumstick sambar")!.new).toBe(true);
    // The message: the plain list, the reply's words; nothing internal. A quick plan during the setup questions is no week
    // plan: no Week page link (owner, 8 Dec).
    expect(r.message).toContain("Wednesday to Friday is planned.");
    expect(r.message).toContain("*Wednesday*");
    // Appa's plate is the meal's own: his standing "two phulkas, no rice" note restates a need and is not shown.
    expect(r.message).toContain("Dinner: Phulka, Toor dal tadka, Bhindi sabzi\n");
    expect(r.message).toContain("Lunch: Steamed rice, Drumstick sambar, Beans poriyal, Curd, Curd rice for Agastya");
    expect(r.message).not.toMatch(/box|tiffin|pack/i);
    expect(r.message).toContain(REPLY.message);
    expect(r.message).not.toContain("Week page");
    for (const internal of ["category", "failed because", "score", "need", "travels", "no-eggs"]) expect(r.message.toLowerCase()).not.toContain(internal);
    // The reply's call sees the meals and what still fails, never writes them itself.
    expect(model.calls[4].user).toContain("Still not working (for you only):\n(nothing)");
  });

  it("a revise round that scores no better is dropped; the next round tries the other failing meals; nothing left to try stops it", async () => {
    const worse = { ...FAILS, meals: FAILS.meals.map((m) => ({ ...m, plates: m.plates.map((p) => ({ ...p, score: 1, ok: false })) })) };
    const model = fakeModel({ plan: [FIRST], score: [FAILS, worse], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    // Round 2 is asked for the meals the dropped round's scoring found failing that round 1 did not try (its answer misses
    // them, so they are asked once more); it is no better either, and every failing meal has been tried.
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score", "revise", "revise", "score", "reply"]);
    expect(model.calls[4].user).not.toContain("- 2026-12-02|Dinner");
    expect(model.calls[4].user).toContain("- 2026-12-03|Breakfast");
    const wedDinner = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Dinner")!;
    expect(wedDinner.dishes).toEqual(["Phulka", "Dal", "Bhindi sabzi"]);
  });

  it("nothing fails: plan, score, reply; three calls", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(model.purposes()).toEqual(["plan", "score", "reply"]);
  });

  it("the plan prompt carries the household, the meals to plan and the category rule; the scorer is asked only changed plates", async () => {
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals])], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    const plan = model.calls[0];
    expect(plan.system).toContain("never a category of food");
    expect(plan.user).toContain("nothing with nuts");
    expect(plan.user).toContain("- 2026-12-04|Dinner\n  eating: shiva (Shiva), ankita (Ankita), appa (Appa), agastya (Agastya)");
    expect(plan.user).toContain("- 2026-12-04|Lunch\n  eating: shiva (Shiva, packed), ankita (Ankita, packed), appa (Appa), agastya (Agastya, packed)");
    const second = model.calls[3].user;
    const toScore = second.slice(second.indexOf("Plates to score:"), second.indexOf("\n\n", second.indexOf("Plates to score:")));
    expect(toScore.split("\n").filter((l) => !l.startsWith("  ")).join("\n")).toBe("Plates to score:\n2026-12-02 Lunch:\n2026-12-02 Dinner:");
    // One plate per person, each with the needs that hold for them there: Appa's dinner need is not on his lunch plate.
    expect(toScore).toContain("  - appa (Appa): Steamed rice, Drumstick sambar, Beans poriyal, Curd | needs: vegetarian, no eggs at home; diabetic\n");
    expect(toScore).toContain("  - agastya (Agastya, packed): Curd rice | needs: vegetarian, no eggs at home; one simple dish in his school box, nothing with nuts");
    expect(toScore).toContain("  - appa (Appa): Phulka, Toor dal tadka, Bhindi sabzi [two phulkas, no rice] | needs: vegetarian, no eggs at home; diabetic; two phulkas, no rice at night");
  });

  it("a model that cannot plan: the plain line, nothing saved", async () => {
    const model = fakeModel({});
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(r).toMatchObject({ ok: false, say: "Your plan is on its way." });
    expect(k.rows("slot_days")).toHaveLength(0);
  });
});
