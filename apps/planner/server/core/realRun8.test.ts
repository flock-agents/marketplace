// The owner family's run on build v5-8 (fixtures/owner-v5-8.json): after a change the message listed only the changed meals and
// the family thought Friday was gone; "less oil for Yogesh" was a note on every meal; the reply asked "which meals should I add
// back?" though the read saw every meal there; repeats went unseen; a two-meal fix rewrote six days; the cook's question was
// asked again after the family had said when she comes. Each is held here with fake answers shaped like that run's.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, conversation, fakeModel, familyLines, tellAndUpdate, said as factsOf } from "./fakeModel.fixture";
import { FINDINGS_NOTE, varietyFindings } from "./findings";
import { PLAN_SYSTEM } from "./plan";
import { SCORE_SYSTEM } from "./score";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const run = conversation("owner-v5-8");
const line = (has: string) => familyLines(run).find((l) => l.text.includes(has))!.text;
const said = (quote: string) => ({ quote, by: "Yogesh" });

const person = (id: string, name: string, needs: object[]) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
const need = (id: string, text: string) => ({ id, text, meals: [], hard: false, said: said(text) });
/** The household as that run's read saved it. */
const HOUSE = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [{ ...need("veg", "vegetarian, eggs are fine"), hard: true }] },
    person("yogesh", "Yogesh", [need("yogesh-oil", "low oil, high protein; plain phulka or chapati, sabzi with less oil")]),
    person("kritika", "Kritika", [need("kritika-oil", "low oil, high protein; plain phulka or chapati, sabzi with less oil")]),
    person("evani", "Evani", [need("ghee", "eats the same food, a little extra ghee on her chapati")]),
  ],
  routine: { meals: [{ name: "Breakfast", usual: "eggs, omelette or bhurji, sometimes poha" }, { name: "Lunch", usual: "roti and one sabzi" }, { name: "Dinner", usual: "roti sabzi mostly" }],
    where: [{ who: "kritika", meal: "Lunch", weekdays: [], where: "packed" }],
    cooks: [{ cook: "the cook", paid: true, days: "every day", at: "06:00", meals: ["Breakfast", "Lunch"] }, { cook: "the cook", paid: true, days: "every day", at: "17:00", meals: ["Dinner"] }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const EVERYONE = ["yogesh", "kritika", "evani"];
const meal = (date: string, m: string, dishes: string[], note?: string): PlannedMeal =>
  ({ date, meal: m, status: "cook", dishes, plates: EVERYONE.map((who) => ({ who, dishes, ...(note && who !== "evani" ? { note } : {}) })) });
/** The week as it stood when they asked "where did friday go?" (every meal there). */
const WEEK: PlannedMeal[] = [
  meal("2026-12-02", "Breakfast", ["Masala omelette", "Chapati"]), meal("2026-12-02", "Lunch", ["Chapati", "Beans sabzi"]), meal("2026-12-02", "Dinner", ["Phulka", "Aloo methi"]),
  meal("2026-12-03", "Breakfast", ["Vegetable poha", "Boiled eggs"]), meal("2026-12-03", "Lunch", ["Chapati", "Lauki sabzi"]), meal("2026-12-03", "Dinner", ["Phulka", "Mixed vegetable sabzi", "Toor dal tadka"]),
  meal("2026-12-04", "Breakfast", ["Plain omelette", "Chapati"]), meal("2026-12-04", "Lunch", ["Chapati", "Cabbage sabzi"]), meal("2026-12-04", "Dinner", ["Phulka", "Palak paneer"]),
  meal("2026-12-05", "Breakfast", ["Egg bhurji", "Phulka"]), meal("2026-12-05", "Lunch", ["Chapati", "Turai sabzi"]), meal("2026-12-05", "Dinner", ["Onion uttapam", "Coconut chutney"]),
  meal("2026-12-06", "Breakfast", ["Rava upma"]), meal("2026-12-06", "Lunch", ["Chapati", "Kaddu sabzi"]), meal("2026-12-06", "Dinner", ["Phulka", "Paneer bhurji", "Kachumber"]),
  meal("2026-12-07", "Breakfast", ["Idli", "Coconut chutney"]), meal("2026-12-07", "Lunch", ["Phulka", "Carrot sabzi"]), meal("2026-12-07", "Dinner", ["Phulka", "Baingan aloo", "Masoor dal"]),
  meal("2026-12-08", "Breakfast", ["Masala omelette", "Bread toast"]), meal("2026-12-08", "Lunch", ["Phulka", "Aloo methi"]), meal("2026-12-08", "Dinner", ["Steamed rice", "Drumstick sambar", "Curd"]),
];
const NEEDS = ["veg", "yogesh-oil", "kritika-oil", "ghee"];
const DAYS = ["Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday"];

async function owner(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  // Past the first plan: the run's week was planned after their OK (since 5.6.1 a first plan with no OK stays open to changes).
  k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-02", to: "2026-12-04" }, settledAt: "2026-11-30T10:00:00.000Z" } }, "test");
  k.planner.week.plans.save(WEEK, "app");
  return k;
}
const after = (changes: PlannedMeal[]) => WEEK.map((m) => changes.find((c) => c.date === m.date && c.meal === m.meal) ?? m);
/** The order the days come in a message. */
const dayOrder = (message: string) => DAYS.map((d) => message.indexOf(`*${d}*`));

// After the first plan (owner 19 Dec) the Butler answers from facts: what changed, and the days ahead when the whole plan is the
// subject; no message of the planner's own.
describe("A: after a change with a question about the whole plan, the days ahead go with it", () => {
  it("'aloo methi is twice' changes one dinner; the days ahead, Friday and every dinner included, go as facts with the link", async () => {
    const words = line("where did friday go");
    const touched = meal("2026-12-02", "Dinner", ["Phulka", "Aloo matar"]);
    const model = fakeModel({
      read: [{ touches: [{ date: "2026-12-02", meal: "Dinner", want: "not aloo methi, it is on Tuesday lunch too" }], answered: [], saved: ["Friday Dec 4, Sat/Sun dinner and Tue dinner are all present in the plan.", "Aloo methi twice: Wed dinner changed."],
        plan_question: "where did Friday and the Sat, Sun and Tue dinners go" }],
      plan: [{ meals: [touched] }], score: [allPass(after([touched]), NEEDS)], reply: [{ message: "Friday and those dinners were there all along. Wednesday dinner is now aloo matar.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    expect(String(r.message ?? "")).not.toContain("Updated the plan:");
    expect(r.facts.changed).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Dinner", dishes: "Phulka, Aloo matar" }]);
    const lines = r.facts.meals.map((m: any) => `${m.day} ${m.meal}: ${m.dishes}`);
    expect(lines).toContain("Friday Dinner: Phulka, Palak paneer");
    expect(lines).toContain("Wednesday Dinner: Phulka, Aloo matar");
    expect(r.facts.week_link).toMatch(/#\/week/);
    expect(JSON.stringify(r.facts)).not.toContain("there all along");
  });
});

describe("C: the answer works from what was saved (round 4: no reply call, the Butler words the facts)", () => {
  it("'where? i only see wed dinner': a question about the plan is answered with the whole plan; nothing is planned or asked back", async () => {
    const words = line("i only see wed dinner");
    const model = fakeModel({
      read: [{ touches: [], answered: [], saved: ["Every day of the week is planned, Friday and the Sat, Sun and Tue dinners too."], plan_question: "send the full week; where are Friday and the Sat, Sun, Tue dinners" }],
      reply: [{ message: "Here's the whole week, Friday and every dinner are in.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read"]);
    const lines = r.facts.meals.map((m: any) => `${m.day} ${m.meal}: ${m.dishes}`);
    expect(lines).toEqual(expect.arrayContaining(["Saturday Breakfast: Egg bhurji, Phulka", "Saturday Lunch: Chapati, Turai sabzi", "Saturday Dinner: Onion uttapam, Coconut chutney"]));
    expect(r.facts.week_link).toMatch(/#\/week/);
    // Nothing changed or saved: no claim of either, and the read's own lines are not passed on as saved.
    expect(r.facts.changed).toBeUndefined();
    expect(r.saved).toBeUndefined();
    expect(r.confirm).toEqual([]);
    expect(factsOf(r)).not.toContain("Here's the whole week");
    expect(factsOf(r)).not.toContain("Updated the plan");
  });

  it("the read is told a question about the plan is answered from it, never asked back", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ text: "ok", who: "Yogesh" }] });
    expect(model.calls[0].system).toContain("never ask back what they show");
    expect(JSON.stringify(model.calls[0].schema)).toContain("plan_question");
  });

  it("'add all of them back': only what was saved is answered as changed, and only that meal's day is shown, in full (owner, 8 + 10 Dec)", async () => {
    const words = line("add all of them back");
    const touched = meal("2026-12-02", "Dinner", ["Phulka", "Matar paneer"]);
    const model = fakeModel({
      read: [{ touches: [{ date: "2026-12-02", meal: "Dinner", want: "plain phulka, not missi roti" }], answered: [], saved: ["Every meal is in the plan."] }],
      plan: [{ meals: [touched] }], score: [allPass(after([touched]), NEEDS)], reply: [{ message: "Every meal is in. Wednesday dinner now has plain phulka.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(r.facts.changed).toEqual([{ date: "2026-12-02", day: "Wednesday", meal: "Dinner", dishes: "Phulka, Matar paneer" }]);
    expect(r.facts.meals).toBeUndefined();
    expect(JSON.stringify(r.facts)).not.toContain("Every meal is in");
  });
});

describe("B: standing needs are never notes", () => {
  it("the plan and the scorer are told; 'less oil' written on every plate never reaches the message", async () => {
    expect(PLAN_SYSTEM).toContain("are never written as notes");
    expect(SCORE_SYSTEM).toContain("a note that only restates a standing need");
    const words = line("carrot monday lunch");
    const touched = [meal("2026-12-08", "Breakfast", ["Masala omelette", "Chapati"], "less oil"), meal("2026-12-08", "Lunch", ["Phulka", "Beetroot sabzi"], "less oil")];
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-08", meal: "Breakfast", want: "chapati, no bread toast" }, { date: "2026-12-08", meal: "Lunch", want: "no carrot two days running" }], answered: [], saved: [] }],
      plan: [{ meals: touched }], score: [allPass(after(touched), NEEDS)], reply: [{ message: "Changed.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(r.facts.changed.map((m: any) => `${m.meal}: ${m.dishes}`)).toContain("Breakfast: Masala omelette, Chapati");
    expect(JSON.stringify(r.facts)).not.toContain("less oil");
  });
});

describe("D: repeats are found by code and judged by the model", () => {
  it("the first plan's repeats come as neutral findings: bhindi, aloo gobi and moong dal twice, against their recent weeks; back-to-back days", () => {
    const first = [
      meal("2026-12-02", "Lunch", ["Chapati", "Bhindi sabzi"]), meal("2026-12-02", "Dinner", ["Chapati", "Aloo gobi", "Moong dal"]),
      meal("2026-12-03", "Lunch", ["Chapati", "Aloo methi"]), meal("2026-12-04", "Lunch", ["Chapati", "Aloo gobi"]), meal("2026-12-04", "Dinner", ["Chapati", "Bhindi sabzi", "Moong dal"]),
    ];
    const f = varietyFindings(first);
    expect(f).toContain("Dish Bhindi sabzi comes 2 times in a week of the plan (2026-12-02 Lunch, 2026-12-04 Dinner); no recent days known.");
    expect(f).toContain("Dish Moong dal comes 2 times in a week of the plan (2026-12-02 Dinner, 2026-12-04 Dinner); no recent days known.");
    expect(f).toContain("Dish Aloo gobi comes 2 times in a week of the plan (2026-12-02 Dinner, 2026-12-04 Lunch); no recent days known.");
    // 5.7.0-beta.8: no main-ingredient findings; a dish's repeat says twice in one day and back-to-back days.
    expect(f.some((x) => x.startsWith("Main ingredient"))).toBe(false);
    // Fix round 2: a catalog base (chapati) is a staple, never a finding.
    expect(f.some((x) => x.startsWith("Dish Chapati"))).toBe(false);
    const twice = varietyFindings([meal("2026-12-02", "Lunch", ["Stew X"]), meal("2026-12-02", "Dinner", ["Stew X"]), meal("2026-12-03", "Lunch", ["Stew X"])]);
    expect(twice[0]).toContain("; twice in one day, on back-to-back days)");
    // Findings are facts only: no verdict words.
    expect(f.join(" ")).not.toMatch(/too|should|must|fail|avoid/i);
  });

  it("the scorer and the planner get the findings, marked as automatic observations that may be wrong; the scorer checks every stated need", async () => {
    const touched = [meal("2026-12-08", "Lunch", ["Phulka", "Beetroot sabzi"])];
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-08", meal: "Lunch", want: "not aloo methi again" }], answered: [], saved: [] }],
      plan: [{ meals: touched }], score: [allPass(after(touched), NEEDS)], reply: [{ message: "Changed.", question: "" }] });
    const k = await owner(model);
    await tellAndUpdate(k, { lines: [{ text: "aloo methi is twice", who: "Yogesh" }] });
    const [plan, score] = [model.calls[1].user, model.calls[2].user];
    expect(plan).toContain(FINDINGS_NOTE);
    expect(plan).toContain("Dish Aloo methi comes 2 times in a week of the plan (2026-12-02 Dinner, 2026-12-08 Lunch)");
    // What is left after the change repeats only a side and the omelette their breakfast words name: no finding (fix round 2).
    expect(score).not.toContain("Dish Coconut chutney");
    expect(score).not.toContain("Dish Aloo methi");
    expect(SCORE_SYSTEM).toContain('"plain phulka or chapati" is broken by a missi roti');
    expect(SCORE_SYSTEM).toContain("automatic observations (a rule a dish breaks, a target's day totals, a repeat), never verdicts");
  });
});

describe("E: a small fix stays small", () => {
  it("'change one carrot day; chapati with the omelette': only the named meals change; repeats the scorer sees elsewhere rewrite nothing", async () => {
    const words = line("carrot monday lunch");
    const touched = [meal("2026-12-08", "Breakfast", ["Masala omelette", "Chapati"]), meal("2026-12-08", "Lunch", ["Phulka", "Beetroot sabzi"])];
    const all = after(touched);
    const score = { ...allPass(all, NEEDS), variety: { score: 5, ok: false, why: "cabbage and beans come back too soon", meals: ["2026-12-04 Lunch", "2026-12-06 Lunch", "2026-12-02 Lunch"] } };
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-08", meal: "Breakfast", want: "chapati with the omelette, no bread toast" }, { date: "2026-12-08", meal: "Lunch", want: "not carrot, Monday lunch has carrot" }],
      needs: { upsert: [{ node: "household", text: "no bread toast; chapati with the omelette", meals: ["Breakfast"], hard: false, said: said("we dont really do bread toast, just chapati with the omelette") }] }, answered: [], saved: [] }],
      plan: [{ meals: touched }], score: [score], revise: [{ meals: [] }], reply: [{ message: "Tuesday lunch is beetroot now, and the omelette comes with chapati.", question: "" }] });
    const k = await owner(model);
    const r = await tellAndUpdate(k, { lines: [{ text: words, who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score"]);
    // Only the two meals this run changed are items (review 2 I2); the rest of the plan goes as context, and nothing there changes.
    expect(model.calls[2].user).toContain("Answer each of these ids exactly once: M1, M2.");
    expect([...model.calls[2].user.matchAll(/^M\d+: .* \((\d{4}-\d{2}-\d{2} \w+)\)$/gm)].map((x) => x[1])).toEqual(["2026-12-08 Breakfast", "2026-12-08 Lunch"]);
    expect(r.facts.changed).toHaveLength(2);
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-07").map((m) => m.dishes.join(", "));
    expect(saved).toEqual(WEEK.filter((m) => m.date <= "2026-12-07").map((m) => m.dishes.join(", ")));
  });

  it("a meal that now breaks the stated need changes too (bread toast on another day)", async () => {
    // Review 2 I2: a change run revises only the meals it changed. The plan call (which may change every meal ahead for the change)
    // changes Saturday's breakfast too, still with bread toast; the scorer fails it and the revise fixes it.
    const touched = [meal("2026-12-08", "Breakfast", ["Masala omelette", "Chapati"]), meal("2026-12-05", "Breakfast", ["Egg bhurji", "Bread toast", "Green chutney"])];
    const withToast = WEEK.map((m) => (m.date === "2026-12-05" && m.meal === "Breakfast" ? meal(m.date, m.meal, ["Egg bhurji", "Bread toast"]) : m));
    const fails = { ...allPass(after(touched), [...NEEDS]), needs: [...NEEDS.map((id) => ({ id, met: true, why: "", meals: [] })),
      { id: "no-bread-toast-chapati-with-the-omelette", met: false, why: "Saturday breakfast has bread toast", meals: ["2026-12-05 Breakfast"] }] };
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-08", meal: "Breakfast", want: "chapati, no bread toast" }],
      needs: { upsert: [{ node: "household", text: "no bread toast; chapati with the omelette", meals: ["Breakfast"], hard: false, said: said("we dont really do bread toast") }] }, answered: [], saved: [],
      replan: true, change: "we dont really do bread toast" }],
      // Fix round 4 (ruling 1): the ask failing on a meal plans again, that meal one it may change.
      plan: [{ meals: touched }, { meals: [meal("2026-12-05", "Breakfast", ["Egg bhurji", "Phulka"])] }], score: [fails, allPass(after(touched), NEEDS)], reply: [{ message: "No more bread toast.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-02", to: "2026-12-04" } } }, "test");
    k.planner.week.plans.save(withToast, "app");
    await tellAndUpdate(k, { lines: [{ text: "we dont really do bread toast, just chapati with the omelette", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score", "plan", "score"]);
    expect(model.calls[3].user).toContain("- 2026-12-05|Breakfast");
    expect(k.planner.week.plans.list("2026-12-05", "2026-12-05").find((m) => m.meal === "Breakfast")!.dishes).toEqual(["Egg bhurji", "Phulka"]);
  });
});

describe("F: a setup question already answered is never asked again", () => {
  it("'cook comes morning around 6 and evening 5ish': saved, never asked about (5.6.1-beta.6); a meal answered in part asks only the missing piece, recalling what they said; the next answer closes it", async () => {
    const recall = "You said dal rice for lunch: is that most days, or does it change?";
    const model = fakeModel({ read: [
      { routine: { cooks: { upsert: [{ cook: "the cook", paid: true, at: "06:00", meals: [] }, { cook: "the cook", paid: true, at: "17:00", meals: [] }] } },
        touches: [], answered: [], saved: ["The cook comes around 6 and 5."] },
      { touches: [], answered: ["familyBreakfast", "familyDinner"], partly: [{ id: "familyLunch", ask: recall }], saved: [] },
      { touches: [], answered: ["familyLunch"], saved: [] },
    ] });
    const k = await boot({ model, now: NOW });
    const first = await tellAndUpdate(k, { lines: [{ text: line("we have a cook"), who: "Yogesh" }] });
    expect(model.calls[0].system).toContain("Never ask again\nwhat is saved");
    expect(model.calls[0].user).toContain("- familyDinner: ");
    expect(model.calls[0].user).not.toContain("- cook: ");
    expect(first.focus).toContain("What do you usually eat for breakfast, lunch and dinner?");
    expect(first.focus).not.toContain("Which meals does");
    const second = await tellAndUpdate(k, { lines: [{ text: "poha in the morning, roti sabzi at night, lunch dal rice", who: "Yogesh" }] });
    expect(second.focus).toContain(recall);
    const next = await tellAndUpdate(k, { lines: [{ text: "already said, mostly dal rice", who: "Yogesh" }] });
    expect(next.focus).not.toContain(recall);
    expect(next.focus).not.toContain("(id familyLunch)");
  });
});
