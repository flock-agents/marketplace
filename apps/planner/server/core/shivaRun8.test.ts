// The Shiva family's run on build v5-8 (DeepSeek): three revise calls thought through their whole reply budget and answered nothing
// (the revise prompt carried the whole household, every meal's plates and the dish ideas); bisi bele bath, their Saturday dish, went
// on Thursday; Appa's usual ragi dosa never came, then replaced everyone's breakfast; "less spicy for Agastya" showed as a note;
// Appa's Thursday fast kept a plate because code filled in the plate the model left out; setup never asked the cook's times.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel } from "./fakeModel.fixture";
import { emptySetup } from "./householdStore";
import { PLAN_SYSTEM, planPrompt, REVISE_SYSTEM } from "./plan";
import { PLAN_LATER } from "./cycle";
import { READ_SYSTEM } from "./read";
import { REPLY_SYSTEM } from "./reply";
import { mealText } from "./render";
import { platesText, SCORE_SYSTEM, scorePrompt } from "./score";
import { cookTimeAsk, setupStatus } from "./setup";
import type { Household, PlannedMeal, TreeNode } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const said = (quote: string) => ({ quote, by: "Shiva", on: "2026-12-01" });
const need = (id: string, text: string, extra: object = {}) => ({ id, text, meals: [], days: null, from: null, to: null, hard: false, said: said(text), ...extra });
const person = (id: string, name: string, needs: object[] = []) => ({ id, kind: "person", name, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [said(name)] });
const SET_DAY = need("bisi-bele-bath-saturday", "bisi bele bath on Saturday lunch", { meals: ["Lunch"], days: "Saturdays" });
const HOUSE = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], presence: { usuallyHome: true }, said: [], needs: [need("veg", "vegetarian; no eggs", { hard: true, everyone: true }), SET_DAY] },
    person("shiva", "Shiva"), person("ankita", "Ankita"),
    person("agastya", "Agastya", [need("less-spicy", "less spicy", { hard: true })]),
    person("appa", "Appa", [need("oats-or-ragi", "ragi dosa or oats at breakfast", { meals: ["Breakfast"] }),
      need("thursday-fast", "fasts Thursdays till evening", { meals: ["Breakfast", "Lunch"], days: "Thursdays", hard: true })]),
  ],
  routine: { meals: [{ name: "Breakfast", usual: "idli dosa poha upma" }, { name: "Lunch", usual: "rice sambar some sabji and curd; Saturday bisi bele bath" }, { name: "Dinner", usual: "chapati with dal or sabji" }],
    where: [], cooks: [{ cook: "Lakshmi", paid: true, days: "Mon to Sat", meals: ["Breakfast", "Lunch", "Dinner"] }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
} as unknown as Household;
const EVERYONE = ["shiva", "ankita", "agastya", "appa"];
const meal = (date: string, m: string, dishes: string[], own: Record<string, string[]> = {}): PlannedMeal =>
  ({ date, meal: m, status: "cook", dishes: [...new Set([...dishes, ...Object.values(own).flat()])], plates: EVERYONE.map((who) => ({ who, dishes: own[who] ?? dishes })) });
const WEEK: PlannedMeal[] = ["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].flatMap((d) => [
  meal(d, "Breakfast", ["Idli", "Coconut chutney"], { appa: ["Ragi dosa", "Coconut chutney"] }), meal(d, "Lunch", ["Steamed rice", "Drumstick sambar", "Curd"]), meal(d, "Dinner", ["Phulka", "Palak dal"]),
]);

describe("1: the revise call is small and focused", () => {
  const failing = WEEK.filter((m) => m.date === "2026-12-03" && m.meal !== "Dinner");
  const targets = failing.map((m) => ({ date: m.date, meal: m.meal, now: m, why: ["appa: fasts Thursdays till evening: nothing on his plate"] }));
  const input = { household: HOUSE, today: "2026-12-01", targets, fixed: WEEK.filter((m) => !failing.includes(m)), history: [], dishNotes: ["Rava upma: too often"], newDishesPerWeek: 2,
    findings: ["Dish Idli comes 5 times: 2026-12-02 Breakfast, 2026-12-03 Breakfast, 2026-12-04 Breakfast.", "Dish Phulka comes 5 times: 2026-12-02 Dinner, 2026-12-04 Dinner."] };
  const revise = planPrompt(input, "revise");
  const plan = planPrompt(input, "plan");

  it("only the failing meals with their reasons, the needs there and the findings that name them; the rest as dish names", () => {
    expect(revise.system).toBe(REVISE_SYSTEM);
    expect(revise.user).toContain("- 2026-12-03|Breakfast\n  now: Idli, Coconut chutney, Ragi dosa | plates:");
    expect(revise.user).toContain("  needs here: veg, less-spicy, oats-or-ragi, thursday-fast\n  failed because: appa: fasts Thursdays till evening");
    expect(revise.user).toContain("- thursday-fast (Appa): fasts Thursdays till evening [meals: Breakfast, Lunch] [days: Thursdays] [hard]");
    expect(revise.user).toContain("- Dish Idli comes 5 times");
    expect(revise.user).not.toContain("Dish Phulka");
    expect(revise.user).toContain("2026-12-02 Breakfast: Idli (shiva, ankita, agastya only), Coconut chutney, Ragi dosa (appa only)");
    expect(revise.user).toContain("- Lunch: rice sambar some sabji and curd; Saturday bisi bele bath; cooked by Lakshmi (Mon to Sat, time not said)");
    for (const bloat of ['"tree"', '"said"', "Dish ideas", "Rava upma: too often"]) expect(revise.user).not.toContain(bloat);
    expect(revise.user.split("Fixed meals")[1]).not.toContain("| plates");
    expect(revise.user.length * 3).toBeLessThan(plan.user.length);
  });

  it("plan and score drop the family's quotes and every other meal's plates; the scorer's household has no second copy of the needs", () => {
    expect(plan.user).not.toContain('"said"');
    expect(plan.user).toContain('"thursday-fast"');
    expect(plan.user).toContain("Other meals in this range (fixed, dishes only, do not return them):\n2026-12-02 Breakfast: Idli (shiva, ankita, agastya only)");
    const score = scorePrompt({ household: HOUSE, plan: WEEK, history: [], toScore: WEEK.slice(0, 1), changeable: [], findings: [] }).user;
    expect(score).not.toContain('"said"');
    expect(score).not.toContain('"needs"');
    expect(score).toContain("Needs checklist:");
    expect(score).toContain("2026-12-06 Dinner: Phulka, Palak dal");
    expect(score).not.toContain("2026-12-06 Dinner: Phulka, Palak dal | plates");
  });
});

describe("a: a dish kept for a set day", () => {
  it("the read saves it as a need with its days; the plan, revise and score prompts carry the day and say to honour it", () => {
    expect(READ_SYSTEM).toContain("A dish they keep for a set day");
    expect(READ_SYSTEM).toContain("a set day changes or adds that need with its days");
    expect(PLAN_SYSTEM).toContain("comes on that day and not on other days");
    expect(SCORE_SYSTEM).toContain("comes on that day, not on others");
    const lunch = { date: "2026-12-03", meal: "Lunch", why: ["variety"] };
    expect(planPrompt({ household: HOUSE, today: "2026-12-01", targets: [lunch], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2 }, "revise").user)
      .toContain("- bisi-bele-bath-saturday (Household): bisi bele bath on Saturday lunch [meals: Lunch] [days: Saturdays]");
    expect(scorePrompt({ household: HOUSE, plan: WEEK, history: [], toScore: [], changeable: [], findings: [] }).user)
      .toContain("- bisi-bele-bath-saturday (Household): bisi bele bath on Saturday lunch [meals: Lunch] [days: Saturdays]");
  });
});

describe("b: a person's usual dish is theirs, beside the family's meal", () => {
  it("shows as a dish for that person; the prompts say it never replaces the family's meal and the scorer looks for it on their plate", () => {
    expect(mealText(WEEK[0], HOUSE.tree)).toBe("Breakfast: Idli, Coconut chutney, Ragi dosa for Appa");
    expect(PLAN_SYSTEM).toContain("It never replaces the\n  family's meal, also when the family asks where it went.");
    expect(SCORE_SYSTEM).toContain("is kept only when it is on their plate, as their own dish beside the family's");
  });

  it("'where is appa's ragi dosa?': the touched breakfast is planned from what it is now", async () => {
    const read = { touches: [{ date: "2026-12-02", meal: "Breakfast", want: "Appa's own ragi dosa or oats" }], answered: [], saved: ["Appa wants his ragi dosa or oats."] };
    const own = meal("2026-12-02", "Breakfast", ["Idli", "Coconut chutney"], { appa: ["Oats porridge"] });
    const model = fakeModel({ read: [read], plan: [{ meals: [{ id: "2026-12-02|Breakfast", status: "cook", dishes: own.dishes, plates: own.plates }] }],
      score: [allPass(WEEK, ["veg"])], reply: [{ message: "Appa has his oats now.", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE, setup: { ...emptySetup(), firstPlan: { from: "2026-12-02", to: "2026-12-04" } } }, "test");
    k.planner.week.plans.save(WEEK.map((m) => (m.meal === "Breakfast" ? meal(m.date, "Breakfast", ["Idli", "Coconut chutney"]) : m)), "app");
    const r = await k.op("tell", { lines: [{ text: "where is appa's ragi dosa or oats in the mornings?", who: "Shiva" }] });
    expect(model.calls[1].user).toContain("- 2026-12-02|Breakfast\n  now: Idli, Coconut chutney | plates:");
    expect(model.calls[1].user).toContain("  family wants: Appa's own ragi dosa or oats");
    expect(r.message).toContain("Breakfast: Idli, Coconut chutney, Oats porridge for Appa");
  });
});

describe("c: notes only where a plate differs, never a standing need", () => {
  it("the planner never writes a standing need as a note, also on a plate that differs; the scorer never asks for one", () => {
    expect(PLAN_SYSTEM).toContain("are never written as notes, also on a plate that differs");
    expect(SCORE_SYSTEM).toContain("why never asks for a\n   note");
    const same = { ...WEEK[1], plates: WEEK[1].plates.map((p) => (p.who === "agastya" ? { ...p, note: "less spicy" } : p)) };
    expect(mealText(same, HOUSE.tree)).toBe("Lunch: Steamed rice, Drumstick sambar, Curd");
  });
});

describe("a fast through a meal: the model's plates are kept as given", () => {
  const thu = (plates: PlannedMeal["plates"]): PlannedMeal => ({ date: "2026-12-03", meal: "Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney"], plates });
  const three = ["shiva", "ankita", "agastya"].map((who) => ({ who, dishes: ["Idli", "Coconut chutney"] }));

  it("Appa's plate left out or empty: he has none, and the scorer sees he has none; no plates at all: everyone eats the meal", async () => {
    for (const plates of [three, [...three, { who: "appa", dishes: [] }]]) {
      const text = platesText(HOUSE, thu(plates));
      expect(text).toContain("  - appa (Appa): no plate at this meal | needs: ");
      expect(mealText(thu(plates), HOUSE.tree)).toBe("Breakfast: Idli, Coconut chutney");
    }
    expect(platesText(HOUSE, thu([]))).toContain("  - appa (Appa): Idli, Coconut chutney | needs: ");
    expect(PLAN_SYSTEM).toContain("fasts through this meal (a fast till evening at breakfast and lunch) gets a plate with no dishes");
  });

  it("a plan that gives Appa an empty plate on his fast day is saved without his plate", async () => {
    const model = fakeModel({ plan: [{ meals: [{ id: "2026-12-03|Breakfast", status: "cook", dishes: ["Idli", "Coconut chutney"], plates: [...three, { who: "appa", dishes: [] }] }] }],
      score: [allPass([], [])], reply: [{ message: "", question: "" }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: { ...HOUSE, routine: { ...HOUSE.routine, meals: [HOUSE.routine.meals[0]] } } }, "test");
    await k.op("plan", { from: "2026-12-03", days: 1 });
    const saved = k.planner.week.plans.list("2026-12-03", "2026-12-03")[0];
    expect(saved.plates.map((p) => p.who)).toEqual(["shiva", "ankita", "agastya"]);
  });
});

describe("d: the cook's times are asked once, in recall form, and nothing known is asked again", () => {
  const facts = { people: [{ name: "Shiva", child: false }, { name: "Ankita", child: false }], cookName: "Lakshmi", hasCook: true };
  const status = (answered: string[], cooks = HOUSE.routine.cooks) => setupStatus({ stored: { household: { ...HOUSE, routine: { ...HOUSE.routine, cooks } }, setup: { ...emptySetup(), answered: ["apps", ...answered] } },
    facts, planned: [], apps: { named: [], connected: [] }, now: NOW() });

  it("the cook named with days and meals but no times: asked next, recalling what they said", () => {
    const s = status(["whoCooks", "cook", "otherDays", "roles"]);
    expect(s.step).toEqual({ do: "ask", ids: ["cookTime"] });
    expect(s.gaps[0].ask).toBe("You said Lakshmi comes Mon to Sat for breakfast, lunch and dinner. What time does she come, and how much time does she have to cook?");
    expect(s.handOut).toEqual(["cookTime"]);
  });

  it("only the missing piece; nothing when both are known or the question was asked", () => {
    const at = [{ ...HOUSE.routine.cooks[0], at: "07:00" }];
    expect(cookTimeAsk({ household: { ...HOUSE, routine: { ...HOUSE.routine, cooks: at } }, setup: emptySetup() })).toBe("You said Lakshmi comes Mon to Sat at 07:00 for breakfast, lunch and dinner. How much time does she have to cook?");
    // Fields the read left empty are left out, and the same words are said once.
    const owner = [{ cook: "the cook", paid: true, days: null, at: "06:00", meals: ["Breakfast", "Lunch"] }, { cook: "the cook", paid: true, days: null, at: "06:00", meals: ["Breakfast", "Lunch"] }];
    expect(cookTimeAsk({ household: { ...HOUSE, routine: { ...HOUSE.routine, cooks: owner as never } }, setup: emptySetup() })).toBe("You said the cook comes at 06:00 for breakfast and lunch. How much time does she have to cook?");
    expect(status(["whoCooks", "cook", "otherDays", "roles"], [{ ...at[0], time: "about two hours" }]).gaps.map((g) => g.id)).not.toContain("cookTime");
    expect(status(["whoCooks", "cook", "otherDays", "roles", "cookTime"]).gaps.map((g) => g.id)).not.toContain("cookTime");
    // Before her visits are known the cook's own question asks them.
    expect(status(["whoCooks"]).gaps.map((g) => g.id)).not.toContain("cookTime");
  });

  it("asked once: the family's next reply closes it, also when it does not give the times", async () => {
    const model = fakeModel({ read: [
      { routine: { cooks: { upsert: [{ cook: "Lakshmi", paid: true, days: "Mon to Sat", meals: ["Breakfast", "Lunch", "Dinner"] }] } }, touches: [], answered: ["cook", "otherDays", "roles"], saved: [] },
      { touches: [], answered: [], saved: [] },
    ] });
    const household = async () => ({ "household.people": [{ name: "Shiva", relation: "self" }, { name: "Ankita" }], "household.help": [{ role: "cook", name: "Lakshmi" }] });
    const k = await boot({ model, now: NOW, household });
    // The grocery apps were asked first (groceryFirst.test.ts).
    const st = k.planner.week.households.load();
    k.planner.week.households.save({ ...st, setup: { ...st.setup, answered: ["apps"] } }, "test");
    const first = await k.op("tell", { lines: [{ id: "a", text: "we have a cook, lakshmi. comes mon to sat for breakfast lunch and dinner. sunday my wife manages", who: "Shiva" }] });
    expect(first.focus).toContain("What time does she come, and how much time does she have to cook?");
    const next = await k.op("tell", { lines: [{ id: "b", text: "not sure, she manages", who: "Shiva" }] });
    expect(next.focus).not.toContain("What time does she come");
  });
});

describe("can-do: failures left after the loop become one question about what they prefer", () => {
  const CANT = /couldn|could not|not able|unable|didn.t fit|doesn.t fit|not done yet|not possible|taking a bit longer|can.t be done/i;

  it("the plan goes out with its best version and one question; no can't-do words anywhere", async () => {
    const plan = { meals: WEEK.slice(0, 3).map((m) => ({ id: `${m.date}|${m.meal}`, status: "cook", dishes: m.dishes, plates: m.plates })) };
    const fails = { ...allPass(plan.meals.map((m, n) => ({ ...WEEK[n], plates: m.plates })), ["veg"]),
      needs: [{ id: "veg", met: true, why: "", meals: [] }, { id: "light-dinner", met: false, why: "Appa's dinner after the fast is not light", meals: [] }] };
    const question = "For Appa's dinner after his fast, would you like moong dal khichdi or a light vegetable soup with phulka?";
    const model = fakeModel({ plan: [plan], score: [fails], reply: [{ message: "Here is a plan to swap from.", question }] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    // Past the setup questions: a plan asked for during them asks nothing of its own (interview.test.ts).
    k.planner.week.households.save({ ...stored, household: HOUSE, setup: { ...stored.setup, firstPlan: { from: "2026-12-02", to: "2026-12-08" } } }, "test");
    const r = await k.op("plan", { from: "2026-12-02", days: 1 });
    expect(model.purposes()).toEqual(["plan", "score", "reply"]);
    expect(model.calls[2].user).toContain("Still not working (for you only):\n- Appa's dinner after the fast is not light");
    expect(r.message).toContain("Breakfast: Idli, Coconut chutney, Ragi dosa for Appa");
    expect(r.message.split(question)).toHaveLength(2);
    expect(r.message).not.toMatch(CANT);
  });

  it("the reply asks only about a clash of their own rules, as a lasting preference, never a dish or day pick, and never says something does not fit; a failed call only says the plan is on its way", () => {
    expect(REPLY_SYSTEM).toContain("two of their own rules or needs pulling against each other");
    expect(REPLY_SYSTEM).toContain("never ask them to pick a dish, a day or a meal");
    expect(REPLY_SYSTEM).toContain("Never say something did not fit, could not be done, is not done yet or is not possible.");
    expect(REPLY_SYSTEM).not.toContain("say\n  plainly it is not done yet");
    expect(PLAN_LATER).toBe("Your plan is on its way.");
  });
});
