import { addOwed } from "./owed";
// M2, the first plan: plan, score and revise with fake model answers. A category ("Dal") or a plate that breaks someone's needs
// (a vegetarian's chicken, a child's box that leaks) fails at the scorer and is replaced in a revise round; a round that is no
// better is not kept; the reply never carries the scorer's internal reasons.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, asIngredients, fakeModel, fixtureFood, numbersAnswer, numbersAsked, tellAndUpdate, said } from "./fakeModel.fixture";
import type { PlannedMeal } from "./types";
import { dishContents, dishNumbers, keepReadNumbers, libraryNames } from "../dishBook";
import { library } from "../db/schema";
import { PLAN_NOT_READY } from "./cycle";
import { catalogNumbers } from "./catalog";
import { weekdayLong } from "../dates";

const NOW = () => new Date("2026-12-01T10:00:00");
const FROM = "2026-12-02"; // Wednesday

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const need = (id: string, text: string, extra: object = {}) => ({ id, text, meals: [], hard: true, said: { quote: text }, ...extra });
const person = (id: string, name: string, needs: object[] = [], about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, needs, presence: { usuallyHome: true }, said: [] });
/** A household already read (Manish's family, shiva-exp25), saved straight to the store. */
const MANISH = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("no-eggs", "vegetarian, no eggs at home")], presence: { usuallyHome: true }, said: [] },
    person("manish", "Manish"), person("lata", "Lata"),
    person("appa", "Appa", [need("diabetic", "diabetic"), need("no-rice-night", "two phulkas, no rice at night", { meals: ["Dinner"] })]),
    person("yash", "Yash", [need("box", "one simple dish in his school box, nothing with nuts", { meals: ["Lunch"], days: "school days" })], ["6 years old"]),
  ],
  routine: { meals: [{ name: "Breakfast", usual: "idli, dosa" }, { name: "Lunch", usual: "rice, sambar, sabzi, curd" }, { name: "Dinner", usual: "chapati with dal or sabzi" }],
    where: ["manish", "lata", "yash"].map((who) => ({ who, meal: "Lunch", weekdays: WEEKDAYS, where: "packed" })),
    cooks: [{ cook: "Lakshmi", days: "Mon to Sat", at: "07:30", meals: ["Breakfast", "Lunch"], time: "an hour" }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const NEEDS = ["no-eggs", "diabetic", "no-rice-night", "box"];
const EVERYONE = ["manish", "lata", "appa", "yash"];
const plates = (dishes: string[], own: Record<string, { dishes: string[]; packed?: boolean; note?: string }> = {}) =>
  EVERYONE.map((who) => ({ who, dishes, ...own[who] }));
const LUNCH = ["Steamed rice", "Drumstick sambar", "Beans poriyal", "Curd"];

const day = (date: string, box: string[], dinner: string[]): PlannedMeal[] => [
  { date, meal: "Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney", "Ragi dosa"], plates: plates(["Idli", "Coconut chutney"], { appa: { dishes: ["Ragi dosa", "Coconut chutney"] } }) },
  { date, meal: "Lunch", status: "cook", dishes: [...LUNCH, ...box.filter((d) => !LUNCH.includes(d))],
    plates: plates(LUNCH, { manish: { dishes: LUNCH, packed: true }, lata: { dishes: LUNCH, packed: true }, yash: { dishes: box, packed: true } }) },
  { date, meal: "Dinner", status: "cook", dishes: dinner, plates: plates(dinner, { appa: { dishes: dinner, note: "two phulkas, no rice" } }) },
];

const FIRST = { meals: [...day("2026-12-02", LUNCH, ["Phulka", "Dal", "Bhindi sabzi"]),
  ...day("2026-12-03", ["Lemon rice"], ["Phulka", "Palak dal", "Aloo gobi"]), ...day("2026-12-04", ["Curd rice"], ["Phulka", "Dal fry", "Cabbage sabzi"])], new_to_family: [] };
const FAILS = {
  ...allPass(FIRST.meals, NEEDS),
  meals: FIRST.meals.map((m) => ({ date: m.date, meal: m.meal, plates: m.plates.map((p) => {
    if (m.date === "2026-12-02" && m.meal === "Dinner" && p.who === "manish") return { who: p.who, score: 3, ok: false, why: "Dal is a category, not a dish: which dal? Use Toor dal tadka." };
    if (m.date === "2026-12-02" && m.meal === "Lunch" && p.who === "yash") return { who: p.who, score: 2, ok: false, why: "four dishes and sambar that leaks: one simple dish travels" };
    return { who: p.who, score: 9, ok: true, why: "fine" };
  }) })),
  needs: [...NEEDS.filter((id) => id !== "box").map((id) => ({ id, met: true, why: "", meals: [] })), { id: "box", met: false, why: "Wednesday's box is four things", meals: ["2026-12-02 Lunch"] }],
};
const TOOR = ["Phulka", "Toor dal tadka", "Bhindi sabzi"];
const REVISED = { meals: [
  { date: "2026-12-02", meal: "Lunch", status: "cook", dishes: [...LUNCH, "Curd rice"],
    plates: plates(LUNCH, { manish: { dishes: LUNCH, packed: true }, lata: { dishes: LUNCH, packed: true }, yash: { dishes: ["Curd rice"], packed: true } }) },
  { date: "2026-12-02", meal: "Dinner", status: "cook", dishes: TOOR, plates: plates(TOOR, { appa: { dishes: TOOR, note: "two phulkas, no rice" } }) },
], new_to_family: ["Drumstick sambar"] };
const REPLY = { message: "Here's a start for the next three days. Tell me what to swap.", question: "" };

async function setup(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const stored = k.planner.week.households.load();
  // The grocery apps were asked first (groceryFirst.test.ts).
  k.planner.week.households.save({ ...stored, household: MANISH as never, setup: { ...stored.setup, answered: [...stored.setup.answered, "apps"] } }, "test");
  return k;
}

describe("M2: the first plan", () => {
  it("plan, score, revise the failing meals, score again, reply: categories and a leaky box never reach the saved plan", async () => {
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals], NEEDS)], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(r.ok).toBe(true);
    // Round 4: the plan is a view the Butler sends unchanged (the Butler retyping it dropped the first day's header, owner 10 Dec);
    // nothing for Flock to post.
    expect(r.post_message).toBeUndefined();
    expect(r.view).toMatch(/is planned\.\n\n\*[A-Z][a-z]+day\*\n• /);
    // A plan asked for during the setup questions: the ask is to go on with them.
    expect(r.ask.map((a: { id: string }) => a.id)).toEqual(["setup_offer"]);
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score"]);
    // The revise call is asked only the failing meals, with the scorer's own reasons.
    const revise = model.calls[2].user;
    expect(revise).toContain("- 2026-12-02|Dinner\n  now: Phulka, Dal, Bhindi sabzi");
    expect(revise).toContain("  eating: manish (Manish), lata (Lata), appa (Appa), yash (Yash)\n  needs here: no-eggs, diabetic, no-rice-night\n  failed because: manish: Dal is a category");
    // Small and focused: each need that holds there once, the other meals by their dishes only; no household dump, no ideas.
    expect(revise).toContain("Needs (by id):\n- no-eggs (Household): vegetarian, no eggs at home [hard]");
    expect(revise).toContain("Fixed meals (dishes only, for variety; do not return them):\n2026-12-02 Breakfast: Idli (manish, lata, yash only), Coconut chutney, Ragi dosa (appa only)");
    for (const bloat of ['"tree"', "Dish ideas", "| plates: manish: Idli"]) expect(revise).not.toContain(bloat);
    expect(model.calls[2].system).toContain("Return only those meals");
    expect(revise).toContain("- 2026-12-02|Lunch");
    expect(revise).not.toContain("- 2026-12-03|Lunch");
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-04");
    expect(saved).toHaveLength(9);
    expect(saved.flatMap((m) => m.dishes)).not.toContain("Dal");
    const wedLunch = saved.find((m) => m.date === "2026-12-02" && m.meal === "Lunch")!;
    expect(wedLunch.plates.find((p) => p.who === "yash")).toEqual({ who: "yash", dishes: ["Curd rice"], packed: true });
    // The new dish is marked for the reminder's question.
    expect(wedLunch.dishRows.find((d) => d.name === "Drumstick sambar")!.new).toBe(true);
    // The message: the plain list, the reply's words; nothing internal. A quick plan during the setup questions is no week
    // plan: no Week page link (owner, 8 Dec).
    expect(said(r)).toContain("Wednesday to Friday is planned.");
    expect(said(r)).toContain("*Wednesday*");
    // Appa's plate is the meal's own: his standing "two phulkas, no rice" note restates a need and is not shown.
    expect(said(r)).toContain("Dinner: Phulka, Toor dal tadka, Bhindi sabzi\n");
    expect(said(r)).toContain("Lunch: Steamed rice, Drumstick sambar, Beans poriyal, Curd, Curd rice for Yash");
    expect(said(r)).not.toMatch(/box|tiffin|pack/i);
    expect(said(r)).not.toContain(REPLY.message);
    expect(said(r)).not.toContain("Week page");
    for (const internal of ["category", "failed because", "score", "need", "travels", "no-eggs"]) expect(said(r).toLowerCase()).not.toContain(internal);
  });

  // Round 14 fix 4: when every failing meal was in a dropped round, they are tried again (live run 13: a dropped round marked all
  // meals tried and ended the loop at round 1); the loop ends at its last round, the first plan kept.
  it("a revise round that scores no better is dropped; the next round tries the other failing meals; then all again, to the last round", async () => {
    const worse = { ...FAILS, meals: FAILS.meals.map((m) => ({ ...m, plates: m.plates.map((p) => ({ ...p, score: 1, ok: false })) })) };
    const model = fakeModel({ plan: [FIRST], score: [FAILS, worse], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    // Round 2 is asked for the meals the dropped round's scoring found failing that round 1 did not try (its answer misses
    // them, so they are asked once more); it is no better either; rounds 3 and 4 try every failing meal again.
    expect(model.purposes()).toEqual(["plan", "score", "revise", "score", "revise", "revise", "score", "revise", "revise", "score", "revise", "revise", "score"]);
    expect(model.calls[4].user).not.toContain("- 2026-12-02|Dinner");
    expect(model.calls[4].user).toContain("- 2026-12-03|Breakfast");
    const wedDinner = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Dinner")!;
    expect(wedDinner.dishes).toEqual(["Phulka", "Dal", "Bhindi sabzi"]);
  });

  // Live run 11 Dec: "OK" right after the first plan was read with no plan before it (planOk false, the week never planned).
  it("the first plan is kept as the assistant's last line, so the family's \"OK\" is read as the reply to it", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY], read: [{ touches: [], answered: [], saved: [], plan_ok: true }] });
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    const last = k.planner.week.households.load().setup.chat.at(-1)!;
    expect(last.who).toBe("Assistant");
    expect(said(r)).toContain(last.text.split("\n")[0]);
    await k.op("tell", { lines: [{ id: "ok1", text: "OK", who: "Manish" }] });
    const read = model.calls.find((c) => c.purpose === "read")!;
    expect(read.user).toContain("Earlier in the chat");
    expect(read.user).toContain(said(r).split("\n")[0]);
    expect(read.system).toContain('"ok plan the rest": plan_ok true');
  });

  it("nothing fails: plan, score, reply; three calls", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(model.purposes()).toEqual(["plan", "score"]);
  });

  it("the plan prompt carries the household, the meals to plan and the category rule; the scorer is asked only changed plates", async () => {
    const model = fakeModel({ plan: [FIRST], score: [FAILS, allPass([...FIRST.meals, ...REVISED.meals])], revise: [REVISED], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    const plan = model.calls[0];
    expect(plan.system).toContain("never a category of food");
    expect(plan.user).toContain("nothing with nuts");
    expect(plan.user).toContain("- 2026-12-04|Dinner\n  eating: manish (Manish), lata (Lata), appa (Appa), yash (Yash)");
    expect(plan.user).toContain("- 2026-12-04|Lunch\n  eating: manish (Manish, packed), lata (Lata, packed), appa (Appa), yash (Yash, packed)");
    const second = model.calls[3].user;
    const toScore = second.slice(second.indexOf("Plates to score:"), second.indexOf("\n\n", second.indexOf("Plates to score:")));
    expect(toScore.split("\n").filter((l) => !l.startsWith("  ")).join("\n")).toBe("Plates to score:\n2026-12-02 Lunch:\n2026-12-02 Dinner:");
    // One plate per person, each with the needs that hold for them there: Appa's dinner need is not on his lunch plate.
    expect(toScore).toContain("  - appa (Appa): Steamed rice, Drumstick sambar, Beans poriyal, Curd | needs: vegetarian, no eggs at home; diabetic\n");
    expect(toScore).toContain("  - yash (Yash, packed): Curd rice | needs: vegetarian, no eggs at home; one simple dish in his school box, nothing with nuts");
    expect(toScore).toContain("  - appa (Appa): Phulka, Toor dal tadka, Bhindi sabzi [two phulkas, no rice] | needs: vegetarian, no eggs at home; diabetic; two phulkas, no rice at night");
  });

  it("a model that cannot plan: the plain line, nothing saved", async () => {
    const model = fakeModel({});
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(r).toMatchObject({ ok: false, reason: "unavailable", view: null, notes: [PLAN_NOT_READY] });
    expect(k.rows("slot_days")).toHaveLength(0);
    // Round 14 fix 9 (live run 13: "It should be with you shortly", and nothing ever sent it): nothing retries a failed plan, so
    // the fact never promises one: it says nothing was planned and to ask again.
    expect(PLAN_NOT_READY).toContain("nothing was planned");
    expect(PLAN_NOT_READY).toContain("ask them to send their request again");
    expect(PLAN_NOT_READY).not.toMatch(/it is on its way\.|shortly/);
  });
});

// Spec 5.3: code checks the plan that creates a meal against the family's firm rules (shapes) and slot lists, and the model fixes
// what code names; what is still wrong after the last round is said once, in plain words, and code never adds a dish.
describe("shapes and slot lists in the first plan", () => {
  const kid = (needs: object[] = []) => person("child", "the child", needs);
  const PARATHAS = { tree: [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] },
    kid([need("two-parathas", "Two plain parathas at lunch", { meals: ["Lunch"], scope: "plate", shape: { include: [{ dish: "plain paratha" }], count: 2 } })]), person("parent", "Parent A")],
    routine: { meals: [{ name: "Lunch" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
  const lunch = (child: string[]) => ({ meals: [{ id: "2026-12-02|Lunch", date: "2026-12-02", meal: "Lunch", status: "cook", dishes: [...new Set([...child, "Rice", "Dal"])],
    plates: [{ who: "child", dishes: child }, { who: "parent", dishes: ["Rice", "Dal"] }] }], new_to_family: [] });
  const pass = allPass([{ date: "2026-12-02", meal: "Lunch", plates: [{ who: "child" }, { who: "parent" }] }]);
  const REPLY1 = { message: "Wednesday's lunch is planned.", question: "" };
  const withHousehold = async (model: ReturnType<typeof fakeModel>, h: object, log?: (line: string) => void) => {
    const k = await boot({ model, now: NOW, ...(log ? { log } : {}) });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: h as never }, "test");
    return k;
  };

  it("two parathas: the plan that creates lunch is revised with the exact problem", async () => {
    const model = fakeModel({ plan: [lunch(["Plain paratha", "Dal"])], score: [pass], revise: [lunch(["2 plain parathas", "Dal"])], reply: [REPLY1] });
    const k = await withHousehold(model, PARATHAS);
    const r = await k.op("plan", { from: "2026-12-02", days: 1 });
    expect(r.ok).toBe(true);
    // The plan prompt carries the rule in its stored words, and the count rule.
    expect(model.calls[0].user).toContain("the child, Lunch: 2 plain parathas");
    expect(model.calls[0].system).toContain("exception is a dish a hard rule names with a count, written with that count");
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(revise.user).toContain("the rule says 2 plain parathas; the plate has 1 plain paratha");
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Lunch")!;
    expect(saved.plates.find((p) => p.who === "child")?.dishes).toEqual(["2 plain parathas", "Dal"]);
    expect(said(r)).not.toContain("not two");
    // The scorer is told code checks this rule.
    expect(model.calls.find((c) => c.purpose === "score")!.user).toContain("(checked by code)");
  });

  it("a box missing its fruit goes to revise with the problem", async () => {
    const tiffin = { name: "Tiffin", for: ["child"], fill: { from: { meal: "Breakfast" }, always: [{ kind: "Fruit" }] } };
    const h = { ...PARATHAS, tree: [PARATHAS.tree[0], kid(), person("parent", "Parent A")], routine: { ...PARATHAS.routine, meals: [{ name: "Breakfast" }, tiffin] } };
    const day = (box: string[]) => ({ meals: [
      { id: "2026-12-02|Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney"], plates: [{ who: "child", dishes: ["Idli", "Coconut chutney"] }, { who: "parent", dishes: ["Idli", "Coconut chutney"] }] },
      { id: "2026-12-02|Tiffin", status: "cook", dishes: box, plates: [{ who: "child", dishes: box }] }], new_to_family: [] });
    const fixed = { meals: [day(["Idli", "Banana"]).meals[1]], new_to_family: [] };
    const model = fakeModel({ plan: [day(["Idli"])], score: [allPass([])], revise: [fixed], reply: [REPLY1] });
    const k = await withHousehold(model, h);
    await k.op("plan", { from: "2026-12-02", days: 1 });
    expect(model.calls[0].user).toContain("Tiffin, the breakfast, always fruit");
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(revise.user).toContain("- 2026-12-02|Tiffin");
    expect(revise.user).not.toContain("- 2026-12-02|Breakfast");
    expect(revise.user).toContain("failed because: Wed 2 Dec Tiffin: should be the breakfast's dish, plus fruit; it has no fruit.");
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Tiffin")!;
    expect(saved.dishes).toEqual(["Idli", "Banana"]);
  });

  it("a problem left after the last round goes to the log only, never the chat (owner, 10 Dec)", async () => {
    const model = fakeModel({ plan: [lunch(["Plain paratha", "Dal"])], score: [pass], revise: [lunch(["Plain paratha", "Dal"])], reply: [REPLY1] });
    const logs: string[] = [];
    const k = await withHousehold(model, PARATHAS, (l) => logs.push(l));
    const r = await k.op("plan", { from: "2026-12-02", days: 1 });
    expect(r.ok).toBe(true);
    const line = "Wednesday lunch has one plain paratha for the child, not two.";
    expect(said(r)).not.toContain(line);
    expect(said(r)).not.toContain("the rule says");
    expect(logs.filter((l) => l.includes(line))).toHaveLength(1);
    // Code adds no dish: the plate is as the model left it.
    const saved = k.planner.week.plans.list("2026-12-02", "2026-12-02").find((m) => m.meal === "Lunch")!;
    expect(saved.plates.find((p) => p.who === "child")?.dishes).toEqual(["Plain paratha", "Dal"]);
  });
});

// New dishes a week (owner, 15 Dec: the 5.0 core read an unset setting as 0, the old default is 2): unset is 2; a saved 0 stays 0.
describe("new dishes a week", () => {
  const allowance = (m: ReturnType<typeof fakeModel>) => m.calls.find((c) => c.purpose === "plan")!.user.match(/New dishes allowed this week: about (\d+)\./)?.[1];
  it("unset: the plan is told about 2", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY] });
    const k = await setup(model);
    await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(allowance(model)).toBe("2");
  });
  it("the allowance read: unset, null or unreadable is 2; a number of 0 or more as it is", async () => {
    const { newDishesAllowance } = await import("./app");
    for (const v of [undefined, null, "", "x", NaN, -1, {}]) expect(newDishesAllowance(v), String(v)).toBe(2);
    for (const [v, n] of [[0, 0], [4, 4], ["7", 7], [2, 2]] as const) expect(newDishesAllowance(v)).toBe(n);
  });
  it("a saved 0 stays 0, a saved 4 is 4", async () => {
    for (const n of [0, 4]) {
      const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY] });
      const k = await setup(model);
      k.kit.settings.learn("new_dishes_per_week", n);
      await k.op("plan", { from: "2026-12-02", days: 3 });
      expect(allowance(model)).toBe(String(n));
    }
  });
});

// Nutrition tracking is offered once, after the family OKs the first plan; turning it on reads the numbers of the shown plan's
// dishes, fills in the model's usual portion of each dish with none (round 6: per person per dish) and says tomorrow's plates back.
// The plan itself is never changed by it.
describe("the nutrition offer and the read-back", () => {
  const OFFER = "Want me to track protein, carbs and calories for the family?";
  // Owner, 16 Dec: one read-back for the house: everyone by life stage ("you" for the sender), then tomorrow's plates, a line a
  // person, each dish with their portion (Yash's are half an adult's here).
  const LUNCH_ADULT = "Steamed rice 1 big bowl · Drumstick sambar 1 katori · Beans poriyal 1 katori · Curd ½ katori";
  const READ_BACK = "I have assumed adult portion sizes for you and Lata, elder for Appa, and child for Yash, correct me if I am wrong.\nTomorrow:\n"
    + "Breakfast:\nYou: Idli 2 · Coconut chutney 2 tbsp\nLata: Idli 2 · Coconut chutney 2 tbsp\nAppa: Ragi dosa 2 · Coconut chutney 2 tbsp\nYash: Idli 1 · Coconut chutney 1 tbsp\n"
    + `Lunch:\nYou: ${LUNCH_ADULT}\nLata: ${LUNCH_ADULT}\nAppa: ${LUNCH_ADULT}\nYash: Steamed rice ½ big bowl · Drumstick sambar ½ katori · Beans poriyal ½ katori · Curd ¼ katori\n`
    + "Dinner:\nYou: Phulka 3 · Dal 1 katori · Bhindi sabzi 1 katori\nLata: Phulka 3 · Dal 1 katori · Bhindi sabzi 1 katori\nAppa: Phulka 3 · Dal 1 katori · Bhindi sabzi 1 katori\nYash: Phulka 1½ · Dal ½ katori · Bhindi sabzi ½ katori";
  // The read-back asks for the correction itself: no separate question.
  const noPortionsAsk = (r: { ask?: { id: string }[] }) => expect((r.ask ?? []).some((a) => a.id === "portions")).toBe(false);
  const rest = ["2026-12-05", "2026-12-06"].flatMap((d) => day(d, ["Curd rice"], ["Phulka", "Dal fry", "Cabbage sabzi"]));
  const OK = { touches: [], answered: [], saved: [], plan_ok: true };
  const TRACK = { touches: [], answered: [], saved: [], nutrition: { track: true } };
  // The model answers each dish asked, for everyone asked.
  const COUNT: Record<string, number> = { Phulka: 3, "Ragi dosa": 2, Idli: 2, "Coconut chutney": 2, Curd: 0.5 };
  const PIECES = ["Phulka", "Ragi dosa", "Idli"];
  // The numbers and, with them (round 6 fix I1), each asked person's portion.
  const numbersFor = numbersAnswer((dish) => ({ unit: PIECES.includes(dish) ? "piece" : "katori", kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 }), (dish, who) => (COUNT[dish] ?? 1) * (who === "yash" ? 0.5 : 1),
    (who) => (who === "appa" ? "elder" : who === "yash" ? "child" : "adult"));
  const withPlan = async (model: ReturnType<typeof fakeModel>) => {
    const k = await setup(model);
    k.planner.week.plans.save(FIRST.meals, "app");
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, setup: { ...stored.setup, firstPlan: { from: "2026-12-02", to: "2026-12-04" } } }, "test");
    return k;
  };
  const answers = () => ({ plan: [{ meals: rest }], score: [allPass([...FIRST.meals, ...rest], NEEDS)], reply: [REPLY], numbers: [numbersFor] });

  it("first plan message unchanged: no offer before the OK", async () => {
    const model = fakeModel({ plan: [FIRST], score: [allPass(FIRST.meals, NEEDS)], reply: [REPLY] });
    const k = await setup(model);
    const r = await k.op("plan", { from: "2026-12-02", days: 3 });
    expect(said(r)).not.toContain("track protein");
    expect(k.planner.week.households.load().setup.nutritionOffered ?? null).toBeNull();
  });

  it("offer comes once, after the first-plan OK", async () => {
    const model = fakeModel({ read: [OK], ...answers() });
    const k = await withPlan(model);
    const r = await tellAndUpdate(k, { lines: [{ id: "ok1", text: "OK", who: "Manish" }] });
    expect(r.ask).toContainEqual({ id: "nutrition_offer", text: OFFER });
    expect(r.view).toContain("[Week page](");
    const setup = k.planner.week.households.load().setup;
    expect(setup.nutritionOffered).toBeTruthy();
    expect(setup.questions.some((q) => q.text === OFFER)).toBe(true);
    const again = await tellAndUpdate(k, { lines: [{ id: "ok2", text: "yes, go ahead", who: "Manish" }] });
    expect(JSON.stringify(again)).not.toContain(OFFER);
    expect(model.purposes().filter((p) => p === "numbers")).toEqual([]);
  });

  it("no offer once setup.nutritionOffered is set, even if never answered", async () => {
    const model = fakeModel({ read: [OK], ...answers() });
    const k = await withPlan(model);
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, setup: { ...stored.setup, nutritionOffered: "2026-12-01T09:00:00.000Z" } }, "test");
    const r = await tellAndUpdate(k, { lines: [{ id: "ok1", text: "OK", who: "Manish" }] });
    expect(JSON.stringify(r)).not.toContain(OFFER);
  });

  it("yes turns tracking on and reads portions back: one portions call, one numbers call, the plan unchanged", async () => {
    const model = fakeModel({ read: [OK, TRACK], ...answers() });
    const k = await withPlan(model);
    await tellAndUpdate(k, { lines: [{ id: "ok1", text: "OK", who: "Manish" }] });
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"));
    const r = await tellAndUpdate(k, { lines: [{ id: "yes", text: "yes, track Appa", who: "Manish" }] });
    expect(said(r)).not.toContain("already fits");
    expect(r.view).toBe(READ_BACK);
    noPortionsAsk(r);
    expect(r.saved).toContain("Tracking on for the family.");
    // One numbers call brings the numbers and everyone's portions (round 6 fix I1).
    expect(model.purposes().filter((p) => p === "numbers")).toHaveLength(1);
    const tree = k.planner.week.households.load().household.tree;
    const appa = tree.find((n) => n.id === "appa")!;
    expect([tree.find((n) => n.kind === "household")!.nutrition, appa.nutrition]).toEqual([{ on: true }, undefined]);
    expect(appa.portions!.every((p) => p.by === "model")).toBe(true);
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"))).toBe(before);
  });

  it("tracking turned on in a later message too: the family's own counts are kept and read back as theirs; the model is asked only for the rest", async () => {
    const model = fakeModel({ read: [TRACK], ...answers() });
    const k = await withPlan(model);
    const stored = k.planner.week.households.load();
    const tree = (stored.household.tree as { id: string }[]).map((n) => (n.id === "appa" ? { ...n, portions: [
      { dish: "Phulka", count: 2, unit: "piece", by: "family" }, { dish: "Dal", count: 1.5, unit: "katori", by: "family" }] } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const r = await tellAndUpdate(k, { lines: [{ id: "t", text: "track Appa", who: "Manish" }] });
    expect(r.view).toContain("\nAppa: Phulka 2 · Dal 1½ katoris · Bhindi sabzi 1 katori");
    const asked = numbersAsked(model.calls.find((c) => c.purpose === "numbers")!).people.find((p) => p.id === "appa")!.dishes.map((d) => d.dish);
    expect(asked).not.toContain("Phulka");
    expect(asked).not.toContain("Dal");
    const appa = k.planner.week.households.load().household.tree.find((n) => n.id === "appa")!;
    expect(appa.portions!.filter((p) => p.by === "family").map((p) => [p.dish, p.count])).toEqual([["Phulka", 2], ["Dal", 1.5]]);
    expect(appa.portions!.filter((p) => p.by === "model").map((p) => p.dish)).not.toContain("Phulka");
  });

  it("tracking turned on through tell: nobody's rules change, so nothing is owed and no meal is planned again; the read-back is the view (live run 5)", async () => {
    const model = fakeModel({ read: [TRACK], ...answers() });
    const k = await withPlan(model);
    const stored = k.planner.week.households.load();
    // Lata stated a protein target before tracking was on, and no switch was ever saved (the home of live run 5): turning it on
    // only shows her numbers, it re-plans nothing.
    const target = { id: "lata:protein_g", nutrient: "protein_g", min: 80, said: { quote: "80 g protein for Lata" } };
    const tree = (stored.household.tree as { id: string; kind?: string; nutrition?: unknown }[]).map((n) => (n.id === "lata" ? { ...n, targets: [target] }
      : n.kind === "household" ? (({ nutrition: _n, ...rest }) => rest)(n) : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    const r = await k.op("tell", { lines: [{ id: "t", text: "Please track nutrition for our family.", who: "Manish" }] });
    expect(k.planner.week.households.owed().entries ?? []).toEqual([]);
    expect(r.plan_update ?? null).toBeNull();
    expect(model.purposes()).not.toContain("plan");
    expect(r.view).toMatch(/^I have assumed .*portion sizes for you.*correct me if I am wrong\.\nTomorrow:/);
    expect(r.view).not.toContain("not counted");
  });

  it("the read-back speaks to the speaker: \"you\" for the person talking, anyone else by name (owner, 15 Dec); one for the house", async () => {
    const model = fakeModel({ read: [TRACK], ...answers() });
    const k = await withPlan(model);
    const r = await tellAndUpdate(k, { lines: [{ id: "t", text: "track me and Appa", who: "Lata" }] });
    const lines = (said(r) as string).split("\n").filter((l) => l.startsWith("I have assumed"));
    expect(lines).toEqual(["I have assumed adult portion sizes for Manish and you, elder for Appa, and child for Yash, correct me if I am wrong."]);
    expect(said(r)).not.toContain("for Lata");
    expect(said(r)).toContain("\nYou: Idli 2 · Coconut chutney 2 tbsp\n");
    // One numbers call for everyone, their portions with it.
    expect(model.purposes().filter((p) => p === "numbers")).toHaveLength(1);
    expect(numbersAsked(model.calls.find((c) => c.purpose === "numbers")!).people.map((p) => p.id)).toEqual(["manish", "lata", "appa", "yash"]);
  });

  it("tracking back on after off reads back the kept portions, with no new call and no re-check of an unchanged target (owner, 15 Dec)", async () => {
    const off = { touches: [], answered: [], saved: [], nutrition: { track: false } };
    const on = { touches: [], answered: [], saved: [], nutrition: { track: true } };
    const model = fakeModel({ read: [on, off, on], ...answers() });
    const k = await withPlan(model);
    await tellAndUpdate(k, { lines: [{ id: "t1", text: "track me", who: "Manish" }] });
    // A target the family stated, kept through "off".
    const stored = k.planner.week.households.load();
    const tree = (stored.household.tree as { id: string }[]).map((n) => (n.id === "manish" ? { ...n, targets: [{ id: "manish:protein_g", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } }] } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    await tellAndUpdate(k, { lines: [{ id: "t2", text: "stop tracking for me", who: "Manish" }] });
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"));
    const calls = model.purposes().length;
    const r = await tellAndUpdate(k, { lines: [{ id: "t3", text: "actually, track me again", who: "Manish" }] });
    expect((said(r) as string).split("\n").filter((l) => l.startsWith("I have assumed adult portion sizes for you"))).toHaveLength(1);
    const after = model.purposes().slice(calls);
    expect(after.filter((p) => p === "numbers")).toHaveLength(0);
    expect(after.filter((p) => p === "revise" || p === "plan")).toHaveLength(0);
    expect(r.plan_update ?? null).toBeNull();
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"))).toBe(before);
  });

  /** A scorer that fails every plate of Appa's: a recheck that ran would send his meals to revise. */
  const failAppa = (meals: PlannedMeal[]) => ({ ...allPass(meals, NEEDS), meals: meals.map((m) => ({ date: m.date, meal: m.meal,
    plates: m.plates.map((p) => (p.who === "appa" ? { who: p.who, score: 2, ok: false, why: "too many carbs for his aim" } : { who: p.who, score: 9, ok: true, why: "fine" })) })) });
  const tracked = async (model: ReturnType<typeof fakeModel>, targets: object[] = []) => {
    const k = await withPlan(model);
    const stored = k.planner.week.households.load();
    // Tracking is the family's switch (owner, 16 Dec); everyone has a portion of every dish, Appa alone the targets.
    const portions = [...new Set([...FIRST.meals, ...rest].flatMap((m) => m.dishes))].map((dish) => ({ dish, count: 1, by: "model" }));
    const tree = (stored.household.tree as { id: string; kind: string }[]).map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } }
      : n.kind === "person" ? { ...n, portions, ...(n.id === "appa" ? { targets } : {}) } : n));
    k.planner.week.households.save({ ...stored, household: { ...stored.household, tree } as never }, "test");
    return k;
  };

  it("tracking on with no targets checks no meal again and changes no dish, even when a scorer would fail them (final review I1)", async () => {
    const model = fakeModel({ read: [TRACK], score: [failAppa(FIRST.meals)], revise: [REVISED], numbers: [numbersFor] });
    const k = await withPlan(model);
    const before = JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"));
    await tellAndUpdate(k, { lines: [{ id: "t", text: "track Appa", who: "Manish" }] });
    expect(model.purposes()).not.toContain("revise");
    expect(JSON.stringify(k.planner.week.plans.list("2026-12-02", "2026-12-08"))).toBe(before);
  });

  it("a target, however it is worded (a read's old level is ignored), re-checks a tracked person's meals (owner, 15 Dec)", async () => {
    const aim = (level: string) => ({ touches: [], answered: [], saved: [], nutrition: { targets: { upsert: [{ node: "appa", nutrient: "carbs_g", max: 150, level, said: { quote: "Appa: at most 150 g carbs" } }] } } });
    const soft = fakeModel({ read: [aim("guidance")], score: [failAppa(FIRST.meals)], revise: [REVISED], numbers: [numbersFor] });
    const k1 = await tracked(soft);
    await tellAndUpdate(k1, { lines: [{ id: "g", text: "Appa should aim for at most 150 g carbs", who: "Manish" }] });
    const softRevise = soft.calls.find((c) => c.purpose === "revise");
    expect(softRevise).toBeTruthy();
    expect(softRevise!.user).toContain("2026-12-02");
    const hard = fakeModel({ read: [aim("firm")], score: [failAppa(FIRST.meals)], revise: [REVISED], numbers: [numbersFor] });
    const k2 = await tracked(hard);
    await tellAndUpdate(k2, { lines: [{ id: "f", text: "Doctor says Appa must keep carbs under 150 g", who: "Manish" }] });
    // His meals are checked again on the change, so the plates the scorer fails go to revise.
    const revise = hard.calls.find((c) => c.purpose === "revise");
    expect(revise).toBeTruthy();
    expect(revise!.user).toContain("2026-12-02");
  });

  describe("the family's numbers for a dish (final review I3)", () => {
    const said = (dish: string, unit: string, per: object) => ({ touches: [], answered: [], saved: [], nutrition: { dishes: [{ dish, unit, per, stated: true, quote: `${dish}: ${JSON.stringify(per)} a ${unit}` }] } });
    it("a dish with no numbers yet has them read first, then theirs go over them in its unit, kept as the family's", async () => {
      const model = fakeModel({ read: [said("Bhindi sabzi", "cup", { kcal: 240 })], numbers: [numbersFor] });
      const k = await withPlan(model);
      await tellAndUpdate(k, { lines: [{ id: "n", text: "our bhindi sabzi is about 240 kcal a cup", who: "Manish" }] });
      // A catalog dish (owner, 16 Dec): its numbers come from catalog-numbers.json, no numbers call for it.
      const numbersAsked = model.calls.filter((c) => c.purpose === "numbers").map((c) => c.user);
      expect(numbersAsked.some((u) => u.includes("Bhindi sabzi"))).toBe(false);
      const c = catalogNumbers("Bhindi sabzi")!;
      expect(dishNumbers(k.kit.db, "Bhindi sabzi")).toEqual({ unit: c.unit, per: { ...c.per, kcal: 180 }, from: "family" });
    });
    it("a dish with numbers: theirs converted to its unit, no read", async () => {
      const model = fakeModel({ read: [said("Dal fry", "cup", { kcal: 200 })], numbers: [numbersFor] });
      const k = await withPlan(model);
      keepReadNumbers(k.kit.db, [{ dish: "Dal fry", meal: "Dinner", unit: "katori", per: { kcal: 120, protein_g: 6, carbs_g: 15, fat_g: 3, fibre_g: 2 }, ingredients: [{ name: "pigeon peas", grams: 20, source: "usda:1" }] }], "test");
      await tellAndUpdate(k, { lines: [{ id: "n", text: "our dal fry is about 200 kcal a cup", who: "Manish" }] });
      expect(model.purposes()).not.toContain("numbers");
      expect(dishNumbers(k.kit.db, "Dal fry")).toEqual({ unit: "katori", per: { kcal: 150, protein_g: 6, carbs_g: 15, fat_g: 3, fibre_g: 2 }, from: "family" });
    });
  });

  // A correction names a general dish ("our sambar"): it reaches the family's one dish of that name, its contents and its numbers
  // (estimated again with their words); none or several fit: nothing is kept and the reply never says it was noted (owner, 15 Dec).
  // A target the family's dishes cannot meet (owner, 15 Dec): one search, its dishes kept as suggestions and given to the revise; the
  // reply says where the person is (never "The plan already fits that.") and offers the dishes it did not use once; a yes makes
  // them the family's own.
  describe("a target still missed after the last round", () => {
    const aim = { touches: [], answered: [], saved: [], nutrition: { targets: { upsert: [{ node: "appa", nutrient: "protein_g", min: 200, said: { quote: "Appa needs 200 g protein" } }] } } };
    const found = { dishes: [{ dish: "Moong chilla", meal: "Breakfast", unit: "piece", kcal: 120, protein_g: 8, carbs_g: 15, fat_g: 3, fibre_g: 2, contains: ["moong dal"] },
      { dish: "Sprouts usal", meal: "Breakfast", unit: "katori", kcal: 160, protein_g: 10, carbs_g: 20, fat_g: 4, fibre_g: 6, contains: ["moong sprouts"] }] };
    const rowsOf = (k: { kit: { db: unknown } }) => (k.kit.db as any).select().from(library).all() as { name: string; suggested: number; origin: string }[];
    const run = async () => {
      // The fake read answers the offer only when the offer is among the prompt's open questions, as the real read would: a
      // bare "yes" with no offer in sight is no answer.
      const yes = (req: { user: string }) => ({ touches: [], answered: [], saved: [], dishes_yes: /^- dish_offer: Want me to add Moong chilla and Sprouts usal to Appa's breakfasts\?/m.test(req.user) ? true : null });
      const model = fakeModel({ read: [aim, yes], score: [allPass(FIRST.meals, NEEDS)], revise: [REVISED], numbers: [numbersFor], suggest: [found] });
      const k = await tracked(model);
      const r = await tellAndUpdate(k, { lines: [{ id: "a", text: "Appa needs 200 g protein a day", who: "Manish" }] });
      return { model, k, r };
    };
    it("one search, the gap said plainly with the one offer, never that the plan fits", async () => {
      const { model, k, r } = await run();
      expect(model.purposes().filter((p) => p === "suggest")).toHaveLength(1);
      expect(said(r)).not.toContain("already fits");
      // Round 14 (owner, 19 Dec: "Let it say it's not possible"): one plain fact a person and target, never one a day, with the
      // range of the short days; never "The plan already fits that.".
      expect(r.still_short).toHaveLength(1);
      expect(r.still_short[0]).toMatchObject({ person: "Appa", what: "protein", aim: "at least 200 g" });
      expect(r.still_short[0].have).toMatch(/^\d+(–\d+)? g$/);
      expect(r.still_short[0].fact).toContain("Appa's target of at least 200 g protein a day is not reachable with the family's current meals");
      expect(r.ask).toContainEqual({ id: "dish_offer", text: "Want me to add Moong chilla and Sprouts usal to Appa's breakfasts?" });
      // Kept in the book as suggestions, numbers cached: never the family's own dishes until they say yes.
      const rows = rowsOf(k).filter((x) => ["Moong chilla", "Sprouts usal"].includes(x.name));
      expect(rows.map((x) => [x.suggested, x.origin])).toEqual([[1, "planner_suggested"], [1, "planner_suggested"]]);
      expect(dishNumbers(k.kit.db, "Moong chilla")!.per.protein_g).toBe(8);
      expect(libraryNames(k.kit.db)).not.toContain("Moong chilla");
      expect(k.planner.week.households.load().setup.dishOffer!.dishes).toEqual(["Moong chilla", "Sprouts usal"]);
    });
    it("the week's new dishes saved earlier count against the allowance: with none left, no found dish reaches the revise", async () => {
      const model = fakeModel({ read: [aim], score: [allPass(FIRST.meals, NEEDS)], revise: [REVISED], numbers: [numbersFor], suggest: [found] });
      const k = await tracked(model);
      // Two new dishes already planned this week by an earlier message (the default allowance is 2).
      k.planner.week.plans.save([{ date: "2026-12-05", meal: "Dinner", status: "cook", dishes: ["Veg pasta", "Garlic bread"], plates: [{ who: "household", dishes: ["Veg pasta", "Garlic bread"] }] }], "app", new Set(["Veg pasta", "Garlic bread"]));
      const r = await tellAndUpdate(k, { lines: [{ id: "a", text: "Appa needs 200 g protein a day", who: "Manish" }] });
      expect(model.purposes()).toContain("suggest");
      expect(model.calls.filter((c) => c.purpose === "revise").some((c) => c.user.includes("Dishes found for this gap"))).toBe(false);
      // No fight in revise between the gap and the allowance: the found dishes never come in, so no round is told the week has too many.
      expect(model.calls.filter((c) => c.purpose === "revise").some((c) => c.user.includes("too many new dishes"))).toBe(false);
      // The dishes were found for breakfast; the gap is on meals that are not breakfast: never offered for another meal.
      expect(said(r)).not.toContain("Appa's dinners");
      expect(said(r)).not.toContain("Want me to add Moong chilla");
    });

    it("a planned range answers the gap beside the plan, with the one offer", async () => {
      const model = fakeModel({ ...answers(), revise: [{ meals: rest }], suggest: [found] });
      const k = await tracked(model, [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "Appa needs 200 g protein" } }]);
      const r = await k.op("plan", { from: "2026-12-05", days: 2 });
      expect(r.still_short.map((x: { person: string; dates: string[] }) => `${x.person} ${x.dates.join(",")}`)).toEqual(["Appa 2026-12-05,2026-12-06"]);
      expect(r.still_short[0].fact).toContain("short on both days");
      expect(r.ask).toContainEqual({ id: "dish_offer", text: "Want me to add Moong chilla and Sprouts usal to Appa's breakfasts?" });
      expect(r.view).not.toContain("Appa is");
    });

    it("the gap and the offer in a plan message say \"you\" to the person who spoke last (owner, 15 Dec)", async () => {
      const model = fakeModel({ ...answers(), read: [{ touches: [], answered: [], saved: [] }], revise: [{ meals: rest }], suggest: [found] });
      const k = await tracked(model, [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "I need 200 g protein" } }]);
      await tellAndUpdate(k, { lines: [{ id: "a", text: "hello", who: "Appa" }] });
      const r = await k.op("plan", { from: "2026-12-05", days: 2 });
      expect(r.still_short[0]).toMatchObject({ person: "you", what: "protein" });
      expect(said(r)).toContain("Want me to add Moong chilla and Sprouts usal to your breakfasts?");
    });

    it("a plan message long after anyone spoke names the person, never \"you\" (review M2)", async () => {
      const model = fakeModel({ ...answers(), read: [{ touches: [], answered: [], saved: [] }], revise: [{ meals: rest }], suggest: [found] });
      const k = await tracked(model, [{ id: "p", nutrient: "protein_g", min: 200, said: { quote: "I need 200 g protein" } }]);
      await tellAndUpdate(k, { lines: [{ id: "a", text: "hello", who: "Appa" }] });
      const w = k.planner.week.households, cur = w.load();
      w.save({ ...cur, setup: { ...cur.setup, chat: cur.setup.chat.map((l) => ({ ...l, at: "2026-11-01T08:00:00.000Z" })) } }, "test");
      const r = await k.op("plan", { from: "2026-12-05", days: 2 });
      expect(r.still_short[0]).toMatchObject({ person: "Appa", what: "protein" });
      expect(r.still_short.some((x: { person: string }) => x.person === "you")).toBe(false);
    });

    // Round 4 (brief: still_short only when it bears on this turn, a plan changed or shown among them): a re-plan for something
    // else names a tracked person's gap only on the days it shows, never the rest of the week's. Owner, 19 Dec ("call it quits"):
    // a target already said to be out of reach is not said again on it at all; one never said is, on the shown days only.
    it("a standing gap on a re-plan for something else: not said again once said; else only the shown day's; no offer again (review I2a, round 4)", async () => {
      const paneer = { touches: [{ date: "2026-12-03", meal: "Dinner", want: "something with paneer" }], answered: [], saved: [], plan_ok: false };
      const dinner = { meals: day("2026-12-03", ["Lemon rice"], ["Phulka", "Paneer bhurji", "Aloo gobi"]).filter((m) => m.meal === "Dinner") };
      const model = fakeModel({ read: [aim, paneer], score: [allPass(FIRST.meals, NEEDS)], revise: [REVISED, dinner], plan: [dinner], numbers: [numbersFor], suggest: [found] });
      const k = await tracked(model);
      const first = await tellAndUpdate(k, { lines: [{ id: "a", text: "Appa needs 200 g protein a day", who: "Manish" }] });
      expect(first.still_short[0].dates.length).toBeGreaterThan(1);
      expect(k.planner.week.households.load().setup.shortSaid).toEqual(["appa|protein_g|200|"]);
      // As if never said (a home from before round 15): the shown days' gaps only.
      const cur = k.planner.week.households.load();
      k.planner.week.households.save({ ...cur, setup: { ...cur.setup, shortSaid: [] } }, "test");
      const r = await tellAndUpdate(k, { lines: [{ id: "b", text: "make Wednesday dinner something with paneer", who: "Lata" }] });
      // The open first plan is shown again in full (its three days): the gaps are those days' only.
      const shown = [...String(r.view).matchAll(/^\*(\w+)\*$/gm)].map((x) => x[1]);
      expect(r.still_short.length).toBeGreaterThan(0);
      for (const x of r.still_short) for (const d of x.dates) expect(shown).toContain(weekdayLong(d));
      expect(r.ask.some((a: { id: string }) => a.id === "dish_offer")).toBe(false);
    });

    // Review I1 (round 8): still_short covers the days the answer's plan shows, never every day ahead: a one-meal question shows
    // that meal's day's gaps only.
    it("a one-meal question: the gaps of that meal's day only, never the rest of the plan's", async () => {
      const question = { touches: [], answered: [], saved: [], plan_question: "what's for dinner on Thursday", plan_meals: [{ date: "2026-12-03", meal: "Dinner" }] };
      const model = fakeModel({ read: [aim, question], score: [allPass(FIRST.meals, NEEDS)], revise: [REVISED], numbers: [numbersFor], suggest: [found] });
      const k = await tracked(model);
      const first = await tellAndUpdate(k, { lines: [{ id: "a", text: "Appa needs 200 g protein a day", who: "Manish" }] });
      expect(new Set(first.still_short.flatMap((x: { dates: string[] }) => x.dates)).size).toBeGreaterThan(1);
      // Said already (round 15): a question about a meal does not say it again.
      const again = await tellAndUpdate(k, { lines: [{ id: "q0", text: "what's for dinner on Thursday?", who: "Lata" }] });
      expect(again.still_short).toEqual([]);
      // Never said: that meal's day only.
      const cur = k.planner.week.households.load();
      k.planner.week.households.save({ ...cur, setup: { ...cur.setup, shortSaid: [] } }, "test");
      const r = await tellAndUpdate(k, { lines: [{ id: "q", text: "what's for dinner on Thursday?", who: "Lata" }] });
      expect(r.still_short.length).toBeGreaterThan(0);
      expect([...new Set(r.still_short.flatMap((x: { dates: string[] }) => x.dates))]).toEqual(["2026-12-03"]);
    });

    it("update_plan for an unrelated change that already fits says no standing gap (review I2b)", async () => {
      const model = fakeModel({ read: [aim], score: [allPass(FIRST.meals, NEEDS)], revise: [REVISED], numbers: [numbersFor], suggest: [found], reply: [REPLY] });
      const k = await tracked(model);
      expect((await tellAndUpdate(k, { lines: [{ id: "a", text: "Appa needs 200 g protein a day", who: "Manish" }] })).still_short.length).toBeGreaterThan(0);
      // A later message about Lata left a meal owed; it already fits.
      const w = k.planner.week.households;
      w.setOwed(addOwed(w.owed(), { targets: [], meals: ["2026-12-03|Dinner"], who: ["lata"], needs: [] }), "test");
      const r = await k.op("update_plan", {});
      expect(r.still_short).toEqual([]);
    });

    it("a yes adds them to the family's dishes, said in code's line; the offer is closed and never made again", async () => {
      const { k } = await run();
      const r = await tellAndUpdate(k, { lines: [{ id: "y", text: "yes", who: "Manish" }] });
      expect(said(r)).toContain("Added Moong chilla and Sprouts usal to your dishes.");
      expect(libraryNames(k.kit.db)).toEqual(expect.arrayContaining(["Moong chilla", "Sprouts usal"]));
      expect(rowsOf(k).filter((x) => x.name === "Moong chilla").map((x) => [x.suggested, x.origin])).toEqual([[0, "suggestion_kept"]]);
      const setup = k.planner.week.households.load().setup;
      expect(setup.dishOffer ?? null).toBeNull();
      expect(setup.dishesOffered).toEqual(["Moong chilla", "Sprouts usal"]);
    });
  });

  describe("a dish correction reaches that dish's numbers (owner, 15 Dec)", () => {
    const fact = (dish: string, has: string[], quote: string, fits: string[] = []) => ({ touches: [], answered: [], saved: [] as string[],
      dish_contents: [{ dish, fits, has, not: [], quote, by: "Manish" }] });
    const richer = (req: { user: string }) => ({ dishes: [{ dish: "Drumstick sambar", ...asIngredients({ unit: "katori", kcal: 210, protein_g: req.user.includes("paneer") ? 12 : 7, carbs_g: 18, fat_g: 9, fibre_g: 4 }) }] });
    const sambarKept = (k: Awaited<ReturnType<typeof tracked>>) => keepReadNumbers(k.kit.db, [{ dish: "Drumstick sambar", meal: "Lunch", unit: "katori", per: { kcal: 150, protein_g: 7, carbs_g: 20, fat_g: 4, fibre_g: 3 }, ingredients: [{ name: "pigeon peas", grams: 20, source: "usda:1" }] }], "test");

    it("\"our sambar has paneer\", read as the plan's Drumstick sambar: its contents and its numbers, estimated again with their words", async () => {
      const model = fakeModel({ read: [fact("Drumstick sambar", ["paneer"], "our sambar has paneer in it")], numbers: [richer] });
      const k = await tracked(model);
      sambarKept(k);
      const r = await tellAndUpdate(k, { lines: [{ id: "c", text: "our sambar has paneer in it", who: "Manish" }] });
      expect(dishContents(k.kit.db, "Drumstick sambar")).toMatchObject({ from: "family" });
      expect(dishContents(k.kit.db, "Drumstick sambar")!.contains).toContain("paneer");
      expect(dishNumbers(k.kit.db, "Drumstick sambar")).toEqual({ unit: "katori", per: { kcal: 210, protein_g: 12, carbs_g: 18, fat_g: 9, fibre_g: 4 }, from: "family",
        ingredients: [{ name: fixtureFood({ kcal: 210, protein_g: 12, carbs_g: 18, fat_g: 9, fibre_g: 4 }), grams: 100, source: "model" }] });
      const asked = model.calls.filter((c) => c.purpose === "numbers");
      expect(asked).toHaveLength(1);
      expect(asked[0].user).toContain('- Drumstick sambar: "our sambar has paneer in it"');
      expect(said(r)).toContain("Saved: Drumstick sambar has paneer in it.");
    });

    it("a numbers entry the read marks not stated is estimated again, never merged from the read's guess (round 7 S3)", async () => {
      const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], nutrition: { dishes: [{ dish: "Drumstick sambar", per: { protein_g: 30 }, stated: false, quote: "our sambar is richer now, with paneer" }] } }], numbers: [richer] });
      const k = await tracked(model);
      sambarKept(k);
      await tellAndUpdate(k, { lines: [{ id: "c", text: "our sambar is richer now, with paneer", who: "Manish" }] });
      expect(dishNumbers(k.kit.db, "Drumstick sambar")!.per.protein_g).toBe(12);
      // Code reads no contents from the words (round 7 C1): that is the read's dish_contents.
      expect(dishContents(k.kit.db, "Drumstick sambar")?.from ?? null).not.toBe("family");
    });

    it("no number in their words and nobody tracked: no numbers call, and the read's guess is never kept as the family's", async () => {
      const model = fakeModel({ read: [{ ...fact("Drumstick sambar", ["paneer"], "our sambar has paneer in it"), nutrition: { dishes: [{ dish: "Drumstick sambar", per: { kcal: 300, protein_g: 30, carbs_g: 20, fat_g: 9, fibre_g: 4 }, stated: false, quote: "our sambar has paneer in it" }] } }], numbers: [richer] });
      const k = await withPlan(model);
      await tellAndUpdate(k, { lines: [{ id: "c", text: "our sambar has paneer in it", who: "Manish" }] });
      expect(model.purposes()).not.toContain("numbers");
      // The read's guess is not kept: only the catalog's numbers read for it.
      expect(dishNumbers(k.kit.db, "Drumstick sambar")).toMatchObject({ from: "model", catalogOnly: true });
      expect(dishContents(k.kit.db, "Drumstick sambar")!.contains).toContain("paneer");
    });

    it("nothing read from their words and nobody tracked: nothing kept, the read's saved line dropped, code says so", async () => {
      const model = fakeModel({ read: [{ touches: [], answered: [], saved: ["Appa wants more dal on Sundays."], nutrition: { dishes: [{ dish: "dal", per: { kcal: 300, protein_g: 9, carbs_g: 30, fat_g: 9, fibre_g: 4 }, quote: "our dal goes well with roti" }] } }] });
      const k = await withPlan(model);
      const r = await tellAndUpdate(k, { lines: [{ id: "c", text: "our dal goes well with roti, and Appa wants more dal on Sundays", who: "Manish" }] });
      // Round 4: `saved` is only what was stored, worded in code; the read's own lines are not passed on when nothing was kept.
      expect(r.saved).toEqual([]);
      expect(said(r)).toContain("I couldn't tell what's in Dal from that, so nothing is changed.");
      expect(said(r).toLowerCase()).not.toContain("noted");
      expect(dishContents(k.kit.db, "Dal")?.from ?? null).not.toBe("family");
      // Nothing kept: the catalog's numbers of a dal (a bare kind name) are all it reads.
      expect(dishNumbers(k.kit.db, "Dal")).toMatchObject({ from: "model", catalogOnly: true });
    });

    it("the re-estimate fails: the read's guess is not kept either", async () => {
      const model = fakeModel({ read: [{ touches: [], answered: [], saved: [], nutrition: { dishes: [{ dish: "Drumstick sambar", per: { kcal: 300, protein_g: 30, carbs_g: 20, fat_g: 9, fibre_g: 4 }, quote: "our sambar has paneer in it" }] } }] });
      const k = await tracked(model);
      sambarKept(k);
      await tellAndUpdate(k, { lines: [{ id: "c", text: "our sambar has paneer in it", who: "Manish" }] });
      expect(dishNumbers(k.kit.db, "Drumstick sambar")!.per.protein_g).toBe(7);
      expect(dishNumbers(k.kit.db, "Drumstick sambar")!.from).toBe("model");
    });

    it("several dishes fit: nothing is kept, they are asked which, and the read's saved line is not passed on", async () => {
      const model = fakeModel({ read: [fact("our rice", ["ghee"], "our rice has ghee in it", ["Steamed rice", "Lemon rice", "Curd rice"])], numbers: [richer] });
      const k = await tracked(model);
      const r = await tellAndUpdate(k, { lines: [{ id: "c", text: "our rice has ghee in it", who: "Manish" }] });
      expect(said(r)).toMatch(/^Which rice do you mean: .+\? Nothing is changed until you say\.$/m);
      for (const d of ["Steamed rice", "Lemon rice", "Curd rice"]) { expect(said(r)).toContain(d); expect(dishContents(k.kit.db, d)?.from ?? null).not.toBe("family"); }
      expect(r.saved).toEqual([]);
      expect(model.purposes()).not.toContain("numbers");
      expect(said(r).toLowerCase()).not.toContain("noted");
    });

    it("the which-dish question is the next read's open question, and \"the lemon one\", read as Lemon rice, answers it", async () => {
      const answer = (req: { user: string }) => /^- which_dish: Which rice do you mean: .+\(asked about their words "our rice has ghee in it"/m.test(req.user)
        ? { touches: [], answered: [], saved: [], dish_contents: [{ dish: "Lemon rice", has: ["ghee"], not: [], quote: "the lemon one", by: "Manish" }] }
        : { touches: [], answered: [], saved: [] };
      const model = fakeModel({ read: [fact("our rice", ["ghee"], "our rice has ghee in it", ["Steamed rice", "Lemon rice", "Curd rice"]), answer], numbers: [richer] });
      const k = await tracked(model);
      await tellAndUpdate(k, { lines: [{ id: "c", text: "our rice has ghee in it", who: "Manish" }] });
      expect(k.planner.week.households.load().setup.whichDish!.dishes).toEqual(expect.arrayContaining(["Lemon rice", "Curd rice"]));
      const r = await tellAndUpdate(k, { lines: [{ id: "d", text: "the lemon one", who: "Manish" }] });
      expect(dishContents(k.kit.db, "Lemon rice")!.contains).toContain("ghee");
      expect(said(r)).toContain("Lemon rice");
      expect(k.planner.week.households.load().setup.whichDish ?? null).toBeNull();
    });

    // Round 7 review m2: the read writes no line for a dish correction (code says it); every other saved line stays, also one
    // naming the same dish: no word matching ties a line to a correction.
    for (const [about, line] of [["walks every morning", "Appa walks every morning."], ["has upma most Sundays", "Appa has upma most Sundays."]]) {
      it(`a correction not kept beside another fact saved: "${line}" stays`, async () => {
        const read = { ...fact("our upma", ["peas"], "our upma has peas"), saved: [line],
          tree: { upsert: [{ id: "appa", about: [about], said: [{ quote: line, by: "Manish" }] }] } };
        const model = fakeModel({ read: [read], ...answers() });
        const k = await tracked(model);
        const r = await tellAndUpdate(k, { lines: [{ id: "c", text: `our upma has peas, and ${line}`, who: "Manish" }] });
        expect(said(r)).toContain("I couldn't find upma in your plan or your dishes, so nothing is changed.");
        expect(r.saved).toEqual([line]);
      });
    }

    it("no dish fits: nothing is kept and the reply says so plainly", async () => {
      const model = fakeModel({ read: [fact("upma", ["peas"], "our upma has peas")] });
      const k = await tracked(model);
      const r = await tellAndUpdate(k, { lines: [{ id: "c", text: "our upma has peas", who: "Manish" }] });
      expect(said(r)).toContain("I couldn't find upma in your plan or your dishes, so nothing is changed.");
      expect(r.saved).toEqual([]);
      expect(dishContents(k.kit.db, "upma")?.from ?? null).not.toBe("family");
    });
  });

  it("a numbers call that failed: the read-back says not counted yet; the next plan run (here the plan check of the same turn) asks again, once, without a second read-back", async () => {
    const base = fakeModel({ read: [TRACK, OK], ...answers() });
    let portionsAsked = 0;
    const model = Object.assign(async (req: { purpose?: string }) => {
      // The first read fails: both its tries (numbers.ts readBatch tries a failed call once more).
      if (req.purpose === "numbers" && ++portionsAsked <= 2) return { ok: false, code: "unavailable", message: "down" };
      return base(req as never);
    }, { calls: base.calls, purposes: base.purposes, unlisted: base.unlisted }) as unknown as ReturnType<typeof fakeModel>;
    const k = await withPlan(model);
    const first = await tellAndUpdate(k, { lines: [{ id: "t", text: "track Appa", who: "Manish" }] });
    // Nobody has a portion yet: nobody is said to have one assumed (live run 5); each dish says not counted yet.
    expect(said(first)).not.toContain("I have assumed");
    expect(said(first)).toContain("You: Phulka (not counted yet)");
    expect(said(first)).toContain("\nAppa: Phulka (not counted yet) · Dal (not counted yet) · Bhindi sabzi (not counted yet)");
    expect(portionsAsked).toBe(3);
    const rows = k.planner.week.households.load().household.tree.find((n) => n.id === "appa")!.portions!;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((p) => p.by === "model")).toBe(true);
    const second = await tellAndUpdate(k, { lines: [{ id: "n", text: "thanks", who: "Manish" }] });
    expect(JSON.stringify(second)).not.toContain("I have assumed");
    expect(portionsAsked).toBe(3);
  });

  it("when no dish on the person's plates has numbers (the numbers call failed), each says not counted yet", async () => {
    const model = fakeModel({ read: [TRACK], plan: [{ meals: rest }], score: [allPass([...FIRST.meals, ...rest], NEEDS)], reply: [REPLY] });
    const k = await withPlan(model);
    const r = await tellAndUpdate(k, { lines: [{ id: "t", text: "track Appa", who: "Manish" }] });
    expect(r.view).toContain("Dinner:\nYou: Phulka (not counted yet) · Dal (not counted yet) · Bhindi sabzi (not counted yet)\nLata: Phulka (not counted yet)");
    noPortionsAsk(r);
  });

  it("the read-back still reaches the reply when the plan check after it cannot run", async () => {
    const model = fakeModel({ read: [TRACK], numbers: [numbersFor] });
    const k = await withPlan(model);
    const r = await tellAndUpdate(k, { lines: [{ id: "t", text: "track Appa", who: "Manish" }] });
    expect(said(r)).toContain(READ_BACK);
  });
});
