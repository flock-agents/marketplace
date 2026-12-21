// A plate is stored under a tree id (live run 2026-12-03): a revise that wrote plates under names ("Augustu" for id "son") lost
// them on save, and the chat read "Paratha rolls for , Banana for ". Every prompt that lists who eats gives their ids, the schema
// holds a plate's who to the tree's ids, and a meal with a plate under an unknown id is asked again, never saved under nobody.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, said } from "./fakeModel.fixture";
import { mealText } from "./render";
import type { PlannedMeal, TreeNode } from "./types";

const NOW = () => new Date("2026-12-02T10:00:00");
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const person = (id: string, name: string, needs: object[] = []) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
const ROLLS = { id: "rolls", text: "Two parathas rolled with the dry sabzi and cheese, and one fruit, instead of the South Indian lunch", meals: ["Lunch"], hard: false, said: { quote: "rolls" } };
/** The live household before the owner gave names: wife out at lunch, dad home, the son with a box. */
const HOME = {
  tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
    person("wife", "Ankita"), person("dad", "dad"), person("son", "Augustu", [ROLLS])],
  routine: { meals: [{ name: "Lunch", usual: "rice and one sabzi" }],
    where: [{ who: "wife", meal: "Lunch", weekdays: WEEKDAYS, where: "out" }, { who: "son", meal: "Lunch", weekdays: WEEKDAYS, where: "packed" }],
    cooks: [{ cook: "the cook", paid: true, days: "Mon to Sat", at: "07:00", meals: ["Lunch"], time: "about an hour" }],
    words: ["On Sundays, when the cook is off, we order dinner out and keep the rest simple at home."] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const lunch = (plates: PlannedMeal["plates"]) => ({ id: "2026-12-03|Lunch", date: "2026-12-03", meal: "Lunch", status: "cook",
  dishes: [...new Set(plates.flatMap((p) => p.dishes))], plates });
const FIRST = lunch([{ who: "dad", dishes: ["Steamed rice", "Tomato sambar"] }, { who: "son", dishes: ["Steamed rice", "Tomato sambar"], packed: true }]);
const BY_NAME = lunch([{ who: "dad", dishes: ["Steamed rice", "Tomato sambar"] }, { who: "Augustu", dishes: ["Two bhindi sabzi and cheese paratha rolls", "Banana"], packed: true }]);
const BY_ID = lunch([{ who: "dad", dishes: ["Steamed rice", "Tomato sambar"] }, { who: "son", dishes: ["Two bhindi sabzi and cheese paratha rolls", "Banana"], packed: true }]);
const SON_FAILS = { ...allPass([FIRST], ["rolls"]), meals: [{ date: "2026-12-03", meal: "Lunch", plates: [
  { who: "dad", score: 9, ok: true, why: "fine" }, { who: "son", score: 2, ok: false, why: "he does not eat the South Indian lunch; he has his rolls and a fruit" }] }] };
const REPLY = { message: "", question: "" };

async function home(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: HOME as never }, "test");
  return k;
}

describe("plates are stored under tree ids", () => {
  it("a revise that writes a plate under a name is asked again with the ids, and the plate is saved under the son's id", async () => {
    const model = fakeModel({ plan: [{ meals: [FIRST] }], score: [SON_FAILS, allPass([BY_ID], ["rolls"])], revise: [{ meals: [BY_NAME] }, { meals: [BY_ID] }], reply: [REPLY] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    // One score; the revise (asked again for the ids) goes out unscored (owner, 21 Dec 2026).
    expect(model.purposes()).toEqual(["plan", "score", "revise", "revise"]);
    const [revise, again] = model.calls.filter((c) => c.purpose === "revise");
    // The revise prompt names who eats by id, and the schema allows only the tree's ids.
    expect(revise.user).toContain("  eating: dad (dad), son (Augustu, packed); not at this meal: Ankita");
    const who = (revise.schema as any).properties.meals.items.properties.plates.items.properties.who;
    expect(who.enum).toEqual(["household", "wife", "dad", "son"]);
    expect(again.user).toContain("It gave plates for Augustu, which are not ids in this household: a plate's who is the id listed under eating (household, wife, dad, son).");
    const saved = k.planner.week.plans.list("2026-12-03", "2026-12-03")[0];
    expect(saved.plates.map((p) => p.who)).toEqual(["dad", "son"]);
    expect(JSON.parse(k.rows("slot_days")[0].people)).toEqual(["dad", "son"]);
    expect(said(r)).toContain("Two bhindi sabzi and cheese paratha rolls for Augustu, Banana for Augustu");
    expect(said(r)).not.toMatch(/for (,|\n|$)/m);
  });

  it("a meal still under unknown ids after the second ask is not taken: the plan before it stays, nothing reads 'for ' with no one", async () => {
    const model = fakeModel({ plan: [{ meals: [FIRST] }], score: [SON_FAILS, allPass([BY_ID], ["rolls"])], revise: [{ meals: [BY_NAME] }], reply: [REPLY] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    const saved = k.planner.week.plans.list("2026-12-03", "2026-12-03")[0];
    expect(saved.plates.map((p) => p.who)).toEqual(["dad", "son"]);
    expect(saved.dishes).toEqual(["Steamed rice", "Tomato sambar"]);
    expect(said(r)).not.toMatch(/for (,|\n|$)/m);
  });

  it("the revise sees the family's routine words (the cook's day off), not only each meal's usual", async () => {
    const model = fakeModel({ plan: [{ meals: [FIRST] }], score: [SON_FAILS, allPass([BY_ID], ["rolls"])], revise: [{ meals: [BY_ID] }], reply: [REPLY] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-03", days: 1 });
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(revise.user).toContain("How they usually eat these meals:\n- Lunch: rice and one sabzi; cooked by the cook (Mon to Sat, 07:00, time: about an hour)\n- On Sundays, when the cook is off, we order dinner out and keep the rest simple at home.");
  });
});

describe("a dish on nobody's plate", () => {
  it("reads as the meal's dish, never 'for ' with a blank name", () => {
    const tree = HOME.tree as TreeNode[];
    const m: PlannedMeal = { date: "2026-12-03", meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Tomato sambar", "Banana"], plates: [{ who: "dad", dishes: ["Steamed rice", "Tomato sambar"] }] };
    expect(mealText(m, tree)).toBe("Lunch: Steamed rice, Tomato sambar, Banana");
  });
});
