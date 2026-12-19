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
    expect(r.view).toStartWith("*Wednesday*");
    // The first five days in order; the rest are on the Week page (owner, 10 Dec: at most five days in the chat).
    const order = dayOrder(factsOf(r));
    const shown = order.slice(0, 5), rest = order.slice(5);
    expect(shown.every((n, i) => n >= 0 && (i === 0 || n > shown[i - 1]))).toBe(true);
    expect(rest.every((n) => n === -1)).toBe(true);
    expect(factsOf(r)).toMatch(/\n\n[A-Z][a-z]+day( (and|to) [A-Z][a-z]+day)? (is|are) on the Week page\./);
    expect(factsOf(r)).toContain("*Friday*\n• Breakfast: Plain omelette, Chapati\n• Lunch: Chapati, Cabbage sabzi\n• Dinner: Phulka, Palak paneer");
    expect(factsOf(r)).toContain("*Wednesday*\n• Breakfast: Masala omelette, Chapati\n• Lunch: Chapati, Beans sabzi\n• Dinner: Phulka, Aloo matar");
    // That dinner is past the fifth day: on the Week page, not in the chat.
    expect(factsOf(r)).not.toContain("Dinner: Steamed rice, Drumstick sambar, Curd");
    expect(r.changed).toHaveLength(1);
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
    expect(r.view).toContain("*Friday*");
    expect(r.view).toContain("*Saturday*\n• Breakfast: Egg bhurji, Phulka\n• Lunch: Chapati, Turai sabzi\n• Dinner: Onion uttapam, Coconut chutney");
    // Nothing changed or saved: no claim of either, and the read's own lines are not passed on as saved.
    expect(r.changed).toEqual([]);
    expect(r.saved).toEqual([]);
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
    expect(r.changed).toEqual([{ day: "Wednesday", date: "2026-12-02", meal: "Dinner", from: expect.any(Array), to: ["Phulka", "Matar paneer"], people: expect.any(Array) }]);
    // The changed day in full (owner, 10 Dec): every meal of Wednesday, no other day.
    expect(r.view).toStartWith("*Wednesday*\n• Breakfast: Masala omelette, Chapati\n• Lunch: Chapati, Beans sabzi\n• Dinner: Phulka, Matar paneer");
    expect(r.saved).toEqual(["Saved for this Wednesday only."]);
    expect(factsOf(r)).not.toContain("*Friday*");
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
    expect(factsOf(r)).toContain("Breakfast: Masala omelette, Chapati\n");
    expect(factsOf(r)).not.toContain("less oil");
  });
});

describe("D: repeats are found by code and judged by the model", () => {
  it("the first plan's repeats come as neutral findings: bhindi, aloo gobi and moong dal twice; back-to-back days and a shared main ingredient", () => {
    const first = [
      meal("2026-12-02", "Lunch", ["Chapati", "Bhindi sabzi"]), meal("2026-12-02", "Dinner", ["Chapati", "Aloo gobi", "Moong dal"]),
      meal("2026-12-03", "Lunch", ["Chapati", "Aloo methi"]), meal("2026-12-04", "Lunch", ["Chapati", "Aloo gobi"]), meal("2026-12-04", "Dinner", ["Chapati", "Bhindi sabzi", "Moong dal"]),
    ];
    const f = varietyFindings(first);
    expect(f).toContain("Dish Bhindi sabzi comes 2 times: 2026-12-02 Lunch, 2026-12-04 Dinner.");
    expect(f).toContain("Dish Moong dal comes 2 times: 2026-12-02 Dinner, 2026-12-04 Dinner.");
    expect(f).toContain("Dish Aloo gobi comes 2 times: 2026-12-02 Dinner, 2026-12-04 Lunch.");
    expect(f.find((x) => x.startsWith("Main ingredient potato"))).toBe("Main ingredient potato (in Aloo gobi, Aloo methi) comes 3 times: 2026-12-02 Dinner, 2026-12-03 Lunch, 2026-12-04 Lunch (on back-to-back days).");
    expect(f.find((x) => x.startsWith("Dish Chapati"))).toContain("(twice in one day, on back-to-back days)");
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
    expect(plan).toContain("Dish Aloo methi comes 2 times: 2026-12-02 Dinner, 2026-12-08 Lunch.");
    expect(score).toContain(FINDINGS_NOTE);
    expect(score).toContain("Dish Coconut chutney comes 2 times");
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
    expect(model.calls[2].user).toContain("Meals that may change:\n2026-12-08 Breakfast, 2026-12-08 Lunch");
    expect(r.changed).toHaveLength(2);
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-07").map((m) => m.dishes.join(", "));
    expect(saved).toEqual(WEEK.filter((m) => m.date <= "2026-12-07").map((m) => m.dishes.join(", ")));
  });

  it("a meal that now breaks the stated need changes too (bread toast on another day)", async () => {
    const touched = [meal("2026-12-08", "Breakfast", ["Masala omelette", "Chapati"])];
    const withToast = WEEK.map((m) => (m.date === "2026-12-05" && m.meal === "Breakfast" ? meal(m.date, m.meal, ["Egg bhurji", "Bread toast"]) : m));
    const fails = { ...allPass(after(touched), [...NEEDS]), needs: [...NEEDS.map((id) => ({ id, met: true, why: "", meals: [] })),
      { id: "no-bread-toast-chapati-with-the-omelette", met: false, why: "Saturday breakfast has bread toast", meals: ["2026-12-05 Breakfast"] }] };
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-08", meal: "Breakfast", want: "chapati, no bread toast" }],
      needs: { upsert: [{ node: "household", text: "no bread toast; chapati with the omelette", meals: ["Breakfast"], hard: false, said: said("we dont really do bread toast") }] }, answered: [], saved: [],
      replan: true, change: "we dont really do bread toast" }],
      plan: [{ meals: touched }], score: [fails, allPass(after(touched), NEEDS)], revise: [{ meals: [meal("2026-12-05", "Breakfast", ["Egg bhurji", "Phulka"])] }], reply: [{ message: "No more bread toast.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-12-02", to: "2026-12-04" } } }, "test");
    k.planner.week.plans.save(withToast, "app");
    await tellAndUpdate(k, { lines: [{ text: "we dont really do bread toast, just chapati with the omelette", who: "Yogesh" }] });
    expect(model.purposes()).toEqual(["read", "plan", "score", "revise", "score"]);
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
