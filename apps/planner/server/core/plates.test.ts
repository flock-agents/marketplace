// Plates per person (owner, v5-5): every meal is a set of dishes, and each person eating it gets their own plate from it, scored
// against their own needs and their groups'. Someone out at a meal gets no plate there. A shared base with a small variation for
// one person (missi roti for a child from the adults' roti dough) is cheap for the cook. Scores are logged and kept per meal.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { allPass, fakeModel, numbersAnswer, said } from "./fakeModel.fixture";
import { SCORE_SCHEMA } from "./score";
import { planPrompt, RESTING_TARGET_RULE, TARGET_HABIT_RULE } from "./plan";
import type { PlannedMeal } from "./types";

const NOW = () => new Date("2026-12-01T10:00:00");
const need = (id: string, text: string) => ({ id, text, meals: [], hard: false, said: { quote: text } });
const person = (id: string, name: string, needs: object[], about: string[] = []) => ({ id, kind: "person", name, parent: "household", about, needs, presence: { usuallyHome: true }, said: [] });
/** Two adults on low oil and high protein, and a child at daycare through weekday lunch. */
const HOME = {
  tree: [
    { id: "household", kind: "household", name: "Household", about: [], needs: [need("veg", "vegetarian, eggs are fine")], presence: { usuallyHome: true }, said: [] },
    person("yogesh", "Yogesh", [need("y-protein", "low oil, high protein")]), person("kritika", "Kritika", [need("k-protein", "low oil, high protein")]),
    person("evani", "Evani", [need("ghee", "a little extra ghee on her chapati")], ["daycare on weekdays"]),
  ],
  routine: { meals: [{ name: "Lunch", usual: "roti and one sabzi" }, { name: "Dinner", usual: "roti, dal, sabzi" }],
    where: [{ who: "evani", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" }],
    cooks: [{ cook: "the cook", paid: true, days: "every day", at: "06:00", meals: ["Lunch"], time: "an hour" }, { cook: "the cook", paid: true, days: "every day", at: "17:00", meals: ["Dinner"] }], words: [] },
  weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 },
};
const ADULTS = ["yogesh", "kritika"];
const NEEDS = ["veg", "y-protein", "k-protein", "ghee"];
const meal = (m: string, dishes: string[], plates: PlannedMeal["plates"]): PlannedMeal & { id: string } => ({ id: `2026-12-03|${m}`, date: "2026-12-03", meal: m, status: "cook", dishes, plates });
const REPLY = { message: "", question: "" };

async function home(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: HOME as never }, "test");
  return k;
}

describe("plates per person", () => {
  it("a weekday lunch with only the two adults: missi roti fails both their plates and the revise replaces it", async () => {
    const missi = meal("Lunch", ["Missi roti", "Bhindi sabzi"], ADULTS.map((who) => ({ who, dishes: ["Missi roti", "Bhindi sabzi"] })));
    const phulka = meal("Lunch", ["Phulka", "Bhindi sabzi"], ADULTS.map((who) => ({ who, dishes: ["Phulka", "Bhindi sabzi"] })));
    const dinner = meal("Dinner", ["Phulka", "Moong dal"], [...ADULTS, "evani"].map((who) => ({ who, dishes: ["Phulka", "Moong dal"] })));
    const failing = { ...allPass([missi, dinner], NEEDS), meals: [
      { date: "2026-12-03", meal: "Lunch", plates: ADULTS.map((who) => ({ who, score: 3, ok: false, why: "missi roti is heavier and oilier than their low oil, high protein need" })) },
      allPass([dinner]).meals[0]] };
    const model = fakeModel({ plan: [{ meals: [missi, dinner] }], score: [failing, allPass([phulka, dinner], NEEDS)], revise: [{ meals: [phulka] }], reply: [REPLY] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-03", days: 1 });
    // The plan and the scorer see who eats lunch: the adults only.
    expect(model.calls[0].user).toContain("- 2026-12-03|Lunch\n  eating: yogesh (Yogesh), kritika (Kritika); not at this meal: Evani");
    // The plan scorer (testkit's default as in production; review 2 M8): who has each dish, and who is away.
    const score = model.calls[1].user;
    expect(score).toContain("M1: Thu 3 Dec Lunch (2026-12-03 Lunch)\n  Dishes (who has each, with their portion):\n  - Missi roti: Yogesh, Kritika\n  - Bhindi sabzi: Yogesh, Kritika\n  Their wishes here: vegetarian, eggs are fine (everyone here); low oil, high protein (everyone here)\n  Not at this meal (eating away, by the family's own routine): Evani\n");
    expect(model.calls[2].purpose).toBe("revise");
    expect(model.calls[2].user).toContain("failed because: yogesh: missi roti is heavier");
    const lunch = k.planner.week.plans.list("2026-12-03", "2026-12-03").find((m) => m.meal === "Lunch")!;
    expect(lunch.dishes).toEqual(["Phulka", "Bhindi sabzi"]);
    expect(lunch.plates.map((p) => p.who)).toEqual(ADULTS);
  });

  it("a dinner with phulka for the adults and missi roti for the child: three plates scored apart, all pass, the prompts say a shared dough is cheap", async () => {
    const dinner = meal("Dinner", ["Phulka", "Missi roti", "Moong dal"], [
      ...ADULTS.map((who) => ({ who, dishes: ["Phulka", "Moong dal"] })), { who: "evani", dishes: ["Missi roti", "Moong dal"] }]);
    const lunch = meal("Lunch", ["Phulka", "Bhindi sabzi"], ADULTS.map((who) => ({ who, dishes: ["Phulka", "Bhindi sabzi"] })));
    const model = fakeModel({ plan: [{ meals: [lunch, dinner] }], score: [allPass([lunch, dinner], NEEDS)], reply: [REPLY] });
    const k = await home(model);
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    expect(model.purposes()).toEqual(["plan", "score"]);
    expect(model.calls[0].system).toContain("missi roti or paratha for the child from the same dough");
    // The scorer judges no cooking session (owner, 20 Dec: the cook question was dropped; review 2 M6); it reads who has each dish.
    const score = model.calls[1].user;
    expect(score).toContain("M2: Thu 3 Dec Dinner (2026-12-03 Dinner)\n  Dishes (who has each, with their portion):\n  - Phulka: Yogesh, Kritika\n  - Moong dal: Yogesh, Kritika, Evani\n  - Missi roti: Evani\n");
    expect(score).toContain("a little extra ghee on her chapati (Evani)");
    expect(said(r)).toContain("Dinner: Phulka, Missi roti for Evani, Moong dal");
    expect(said(r)).not.toMatch(/plate|not for/i);
  });

  it("a household plate is never saved when people's plates differ: each person gets their own", async () => {
    const dinner = meal("Dinner", ["Phulka", "Missi roti", "Moong dal"], [{ who: "household", dishes: ["Phulka", "Moong dal"] }, { who: "evani", dishes: ["Missi roti", "Moong dal"] }]);
    const lunch = meal("Lunch", ["Phulka", "Bhindi sabzi"], [{ who: "household", dishes: ["Phulka", "Bhindi sabzi"] }]);
    const model = fakeModel({ plan: [{ meals: [lunch, dinner] }], score: [allPass([])], reply: [REPLY] });
    const k = await home(model);
    await k.op("plan", { from: "2026-12-03", days: 1 });
    const saved = k.planner.week.plans.list("2026-12-03", "2026-12-03");
    expect(saved.find((m) => m.meal === "Dinner")!.plates).toEqual([
      { who: "yogesh", dishes: ["Phulka", "Moong dal"] }, { who: "kritika", dishes: ["Phulka", "Moong dal"] }, { who: "evani", dishes: ["Missi roti", "Moong dal"] }]);
    expect(saved.find((m) => m.meal === "Lunch")!.plates.map((p) => p.who)).toEqual(ADULTS);
  });

  it("the scorer's verdict is kept on the meal, logged, never in a message", async () => {
    const schema = SCORE_SCHEMA as { properties: { meals: { items: { properties: Record<string, unknown> } } } };
    expect(Object.keys(schema.properties.meals.items.properties)).toEqual(["date", "meal", "plates"]);
    const lunch = meal("Lunch", ["Phulka", "Bhindi sabzi"], ADULTS.map((who) => ({ who, dishes: ["Phulka", "Bhindi sabzi"] })));
    const dinner = meal("Dinner", ["Phulka", "Moong dal"], [...ADULTS, "evani"].map((who) => ({ who, dishes: ["Phulka", "Moong dal"] })));
    const model = fakeModel({ plan: [{ meals: [lunch, dinner] }], score: [allPass([lunch, dinner], NEEDS)], reply: [REPLY] });
    const lines: string[] = [];
    const k = await boot({ model, now: NOW });
    const s = k.planner.week.households.load();
    k.planner.week.households.save({ ...s, household: HOME as never }, "test");
    const r = await k.op("plan", { from: "2026-12-03", days: 1 });
    const kept = k.rows("slot_days").map((x) => JSON.parse(x.scores));
    // One verdict a meal (5.7.0-beta.8: the scorer's item is the meal), with its quality.
    expect(kept.map((x: { ok: boolean; quality: number }) => [x.ok, x.quality])).toEqual([[true, 3.6], [true, 3.6]]);
    expect(said(r)).not.toMatch(/\b9\b|score/i);
    void lines;
  });
});

describe("plan input lists family counts", () => {
  const input = (h: unknown) => ({ household: h, today: "2026-12-03", targets: [{ date: "2026-12-03", meal: "Dinner" }], fixed: [], history: [], newDishesPerWeek: 2, dishNotes: [] }) as unknown as Parameters<typeof planPrompt>[0];
  const tree = (extra: object) => ({ ...HOME, tree: HOME.tree.map((n) => (n.id === "yogesh" ? { ...n, ...extra } : n)) });
  it("plan input lists family counts, not model rows", () => {
    const rows = [
      { dish: "paratha", count: 2, unit: "piece", by: "family", said: { quote: "x" } }, { dish: "Phulka", count: 3, meal: "Dinner", by: "family" },
      { dish: "tea", extra: "sugar", count: 2, unit: "tsp", by: "family" }, { dish: "Jeera rice", count: 1, unit: "cup", by: "family" },
      { kind: "bread", count: 4, by: "family" },
      { dish: "dal", count: 5, unit: "katori", by: "model" }];
    const user = planPrompt(input(tree({ portions: rows }))).user;
    expect(user).toContain("- paratha, Yogesh: 2\n- Phulka (dinner), Yogesh: 3\n- sugar in tea, Yogesh: 2 tsp\n- Jeera rice, Yogesh: 1 cup\n");
    expect(user).not.toContain("5 katori dal");
    expect(user).not.toContain('"portions"');
  });
  it("lists counts with tracking off too, and with none (or only model rows) the input is as before", () => {
    const base = planPrompt(input(HOME)).user;
    expect(planPrompt(input(tree({ portions: [{ dish: "roti", count: 2, by: "family" }] }))).user).toContain("- roti, Yogesh: 2\n");
    expect(planPrompt(input(tree({ portions: [{ dish: "dal", count: 5, unit: "katori", by: "model" }] }))).user).toBe(base);
  });
});

describe("plan input lists the targets people stated, with tracking on (owner, 15 Dec)", () => {
  const input = (h: unknown) => ({ household: h, today: "2026-12-03", targets: [{ date: "2026-12-03", meal: "Dinner" }], fixed: [], history: [], newDishesPerWeek: 2, dishNotes: [] }) as unknown as Parameters<typeof planPrompt>[0];
  // Tracking is the family's switch (owner, 16 Dec): `nutrition` goes on the household node, the rest on Yogesh.
  const tree = ({ nutrition, ...extra }: { nutrition?: { on: boolean } } & object) => ({ ...HOME, tree: HOME.tree.map((n) => (n.id === "yogesh" ? { ...n, ...extra }
    : n.kind === "household" && nutrition ? { ...n, nutrition } : n)) });
  const targets = [
    { id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } },
    { id: "t2", nutrient: "carbs_g", max: 150, said: { quote: "carbs under 150" } },
  ];
  it("a person's targets read as the family's numbers, firm, after the counts", () => {
    const user = planPrompt(input(tree({ nutrition: { on: true }, targets }))).user;
    // Said once, in plain words: the household JSON carries no targets or tracking keys.
    expect(user).not.toContain('"targets"');
    expect(user).not.toContain('"nutrition"');
    expect(user).not.toContain("aim");
    expect(user).toContain("Their nutrition targets (the family's own numbers, firm: choose dishes that meet them, never by changing portions):\n- Yogesh: at least 60 g protein; at most 150 g carbs\n"
      + `${TARGET_HABIT_RULE}\n${RESTING_TARGET_RULE}\n\nMeals to plan:`);
  });
  it("the plan input is byte-identical when tracking is off or nobody has a target", () => {
    const strip = (h: typeof HOME) => JSON.parse(JSON.stringify(h, (k, v) => (k === "targets" || k === "nutrition" ? undefined : v)));
    const line = "Their nutrition targets";
    // Tracking off with targets, on with none: no targets line, and nothing else moves.
    for (const extra of [{ nutrition: { on: false }, targets }, { nutrition: { on: true } }, { nutrition: { on: true }, targets: [] }]) {
      const h = tree(extra);
      const user = planPrompt(input(h)).user;
      expect(user).not.toContain(line);
      // The household JSON carries neither key (planningText strips them, like portions): the input is the stripped household's.
      expect(user).toBe(planPrompt(input(strip(h))).user);
    }
    expect(planPrompt(input(HOME)).user).not.toContain(line);
  });
});

describe("a revise may change one person's portion (owner, 16 Dec: prompt guidance only)", () => {
  // Tracking on, Yogesh alone with a target: only he may have a portion changed.
  const AIMED = { ...HOME, tree: HOME.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n.id === "yogesh" ? { ...n, targets: [{ id: "p", nutrient: "protein_g", min: 90, said: { quote: "" } }] } : n)) };
  const input = (purpose: "plan" | "revise", household: object = AIMED) => planPrompt({ household, today: "2026-12-03", targets: [{ date: "2026-12-03", meal: "Dinner", why: ["short of protein"], portions: ["- yogesh (Yogesh, adult): Phulka 3 piece"] }],
    fixed: [], history: [], newDishesPerWeek: 2, dishNotes: [] } as unknown as Parameters<typeof planPrompt>[0], purpose);
  it("only the revise is told how, sees the portions now and may answer portions, for the people with a target (review M1)", () => {
    const revise = input("revise"), plan = input("plan");
    const flat = revise.system.replace(/\s+/g, " ");
    // Live run 6 fixes eval: a woman's breakfast went to 4 besan chilla and her lunch to 2 katoris of rajma: a raise stays near her usual.
    // Targets2 open item 1: never past a bigger eater's count, which "portions now" shows beside each dish.
    // Round 14 (owner, 19 Dec: "Keep it as it is"): a target they are short of never raises a portion, in the revise as in the plan.
    expect(flat).toContain('A changed portion stays near that person\'s usual count of the dish under "portions now" (already sized for who they are), never more than a bigger eater at that meal has of it (shown there). A portion set by the family stays as it is.');
    expect(flat).toContain("A target they are short of is never met by a bigger portion: it is met by the dishes, or stays short.");
    expect(flat).toContain("A portion is never raised for a target.");
    expect(flat).not.toContain("a raised portion stays a small step above their usual");
    expect(flat).toContain("a dish name still never carries a count");
    expect(revise.user).toContain("  portions now (each in its dish's unit):\n    - yogesh (Yogesh, adult): Phulka 3 piece");
    const meal = (s: object) => (s as any).properties.meals.items.properties;
    // Fix round 4 (ruling 2): every tracked person may get a portion row.
    expect(meal(revise.schema).portions.items.properties.who.enum).toEqual(["yogesh", "kritika", "evani"]);
    // Nobody with a target (or tracking off): a revise has no portions to answer.
    expect(meal(input("revise", HOME).schema).portions).toBeUndefined();
    expect(meal(plan.schema).portions).toBeUndefined();
    expect(plan.system).not.toContain("A changed portion stays near");
    expect(plan.user).not.toContain("portions now");
    // Counts never go back into dish names, also in the plate note's words.
    expect(JSON.stringify(revise.schema)).not.toContain("Four boiled eggs");
  });
});

// Owner, 17 Dec (swap before adding); 20 Dec (the dish offer removed, the figures kept): the plan step, like the revise, sees the
// family's own dishes by protein per 100 kcal, densest first, as text; code computes the figures, the model judges.
describe("the family's own dishes dense in a target's nutrient", () => {
  it("are shown to the plan as well as the revise, densest first; none without a target", async () => {
    const { planPrompt } = await import("./plan");
    const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
    const book: Record<string, ReturnType<typeof per>> = { "paneer bhurji": per(200, 16), "aloo paratha": per(300, 6) };
    const numbersOf = (d: string) => (book[d.toLowerCase()] ? { unit: "bowl", per: book[d.toLowerCase()]!, from: "family" } : null);
    const withTarget = { ...HOME, tree: HOME.tree.map((n) => (n.id === "yogesh" ? { ...n, targets: [{ id: "t1", nutrient: "protein_g", min: 60, said: { quote: "60 g" } }] }
      : n.kind === "household" ? { ...n, nutrition: { on: true } } : n)) };
    const base = { household: withTarget, today: "2026-12-17", targets: [{ date: "2026-12-18", meal: "Lunch" }], fixed: [], history: [], dishNotes: [], newDishesPerWeek: 2,
      numbersOf, theirs: ["Aloo paratha", "Paneer bhurji", "Dal"] };
    for (const purpose of ["plan", "revise"] as const) {
      const user = planPrompt(base as never, purpose).user;
      expect(user).toContain("The family's own dishes by protein per 100 kcal, densest first:\n- Paneer bhurji: ");
      expect(user.indexOf("- Paneer bhurji")).toBeLessThan(user.indexOf("- Aloo paratha"));
    }
    expect(planPrompt({ ...base, household: HOME } as never, "plan").user).not.toContain("per 100 kcal, densest first");
  });
});

// Live run 11, bug 1: the Week page's Edit rewrote the meal's dishes and left every person's plate as it was: a dish taken off
// stayed on the plates and was counted, one added was on none. A menu edit now keeps each plate in step with it.
describe("a menu edit on the Week page keeps each person's plate in step (live run 11)", () => {
  it("a dish taken off leaves every plate; a dish added goes on the plates that held the shared dishes; a person's own dish stays theirs", async () => {
    const k = await boot({ now: NOW });
    const DAY = "2026-12-03";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Beans sabzi", "Missi roti"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] }, { who: "kritika", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] },
        { who: "evani", dishes: ["Missi roti", "Toor dal"] }] }], "app");
    const r = await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Toor dal" }, { dish: "Rajma" }, { dish: "Missi roti" }] });
    expect(r.status).toBe(200);
    const m = k.planner.week.plans.list(DAY, DAY)[0]!;
    expect(m.dishes).toEqual(["Steamed rice", "Toor dal", "Rajma", "Missi roti"]);
    // Evani's plate left the shared rice and sabzi out: the added Rajma is not pushed onto it (re-review 6, R6-1).
    expect(m.plates).toEqual([{ who: "yogesh", dishes: ["Steamed rice", "Toor dal", "Rajma"] }, { who: "kritika", dishes: ["Steamed rice", "Toor dal", "Rajma"] },
      { who: "evani", dishes: ["Missi roti", "Toor dal"] }]);
    // Ordered in, then cooked again with a whole new menu: every plate is that menu.
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Khichdi" }] });
    expect(k.planner.week.plans.list(DAY, DAY)[0]!.plates.map((p) => p.dishes)).toEqual([["Khichdi"], ["Khichdi"], ["Khichdi"]]);
  });

  // Re-review 6, R6-1 (rv/menuedit.test.ts).
  it("a plate the edit empties takes the new menu's shared dishes (never left as a fast)", async () => {
    const k = await boot({ now: NOW });
    const DAY = "2026-12-03";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Oats"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Oats"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Toor dal" }] });
    expect(k.planner.week.plans.list(DAY, DAY)[0]!.plates).toEqual([{ who: "yogesh", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal"] }]);
  });

  it("a renamed dish goes only onto the plates that held the old one", async () => {
    const k = await boot({ now: NOW });
    const DAY = "2026-12-04";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Oats"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Oats"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Dal tadka" }, { dish: "Oats" }] });
    expect(k.planner.week.plans.list(DAY, DAY)[0]!.plates).toEqual([{ who: "yogesh", dishes: ["Steamed rice", "Dal tadka"] }, { who: "evani", dishes: ["Oats"] }]);
  });

  it("a dish a person's hard rule keeps off their plate never goes onto it, by the plan's own check", async () => {
    const k = await boot({ now: NOW });
    const cur = k.planner.week.households.load();
    const person = (id: string, needs: object[] = []) => ({ id, kind: "person", name: id, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: [...cur.household.tree, person("yogesh"),
      person("evani", [{ id: "no-paneer", text: "No paneer", meals: [], hard: true, said: { quote: "Evani can't have paneer" } }])] as never } }, "test");
    const DAY = "2026-12-05";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Paneer butter masala" }] });
    expect(k.planner.week.plans.list(DAY, DAY)[0]!.plates).toEqual([{ who: "yogesh", dishes: ["Steamed rice", "Paneer butter masala"] }, { who: "evani", dishes: ["Steamed rice"] }]);
  });

  // Re-review 7, R7-1 (rv/menuedit2.test.ts): the family's edit is the meal-wide decision; only a person's own rule keeps a dish off.
  it("a dish the family adds against a household rule lands on the plates and counts", async () => {
    const k = await boot({ now: NOW });
    const cur = k.planner.week.households.load();
    const person = (id: string) => ({ id, kind: "person", name: id, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [] });
    const tree = cur.household.tree.map((n) => (n.id === "household" ? { ...n, needs: [...(n.needs ?? []), { id: "no-paneer", text: "No paneer", meals: [], hard: true, said: { quote: "we don't eat paneer" } }] } : n));
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: [...tree, person("yogesh"), person("evani")] as never } }, "test");
    const DAY = "2026-12-05";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Toor dal" }, { dish: "Paneer butter masala" }] });
    expect(k.planner.week.plans.list(DAY, DAY)[0]!.plates.map((p) => p.dishes)).toEqual([["Steamed rice", "Toor dal", "Paneer butter masala"], ["Steamed rice", "Toor dal", "Paneer butter masala"]]);
  });
});

// Owner, 19 Dec ("share the paneer bhurji and cook once"): a dish the family adds on the Week page (nothing taken off) goes on every
// plate at that meal but one whose person's rule keeps it off: their hard rule, or their own stated words for that meal on a plate
// of their own (live run 13: Viru's soup dinner). A swap (a dish taken off, one added) reaches only the plates that had the dish
// taken off.
describe("a menu edit cooks once (owner, 19 Dec)", () => {
  const person = (id: string, needs: object[] = []) => ({ id, kind: "person", name: id, parent: "household", about: [], needs, presence: { usuallyHome: true }, said: [] });
  const SOUP = { id: "soup-dinner", text: "mostly has soup for dinner", meals: ["Dinner"], hard: false, scope: "range", said: { quote: "I mostly have soup for dinner" } };
  const DAY = "2026-12-19";
  const dinner = (k: Awaited<ReturnType<typeof boot>>, people: object[]) => {
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: [...cur.household.tree, ...people] as never } }, "test");
    k.planner.week.plans.save([{ date: DAY, meal: "Dinner", status: "cook", dishes: ["Tomato soup", "Chapati", "Aloo paratha", "Paneer bhurji"],
      plates: [{ who: "viru", dishes: ["Tomato soup"] }, { who: "ekta", dishes: ["Chapati", "Paneer bhurji"] }, { who: "anay", dishes: ["Aloo paratha", "Paneer bhurji"] }] }], "app");
  };
  const plates = (k: Awaited<ReturnType<typeof boot>>, meal = "Dinner") => Object.fromEntries(k.planner.week.plans.list(DAY, DAY).find((m) => m.meal === meal)!.plates.map((p) => [p.who, p.dishes]));

  it("a dish added goes on every plate but the one its person's own words for that meal keep to their own dish", async () => {
    const k = await boot({ now: NOW });
    dinner(k, [person("viru", [SOUP]), person("ekta"), person("anay")]);
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Dinner", dishes: ["Tomato soup", "Chapati", "Aloo paratha", "Paneer bhurji", "Cucumber salad"].map((dish) => ({ dish })) });
    expect(plates(k)).toEqual({ viru: ["Tomato soup"], ekta: ["Chapati", "Paneer bhurji", "Cucumber salad"], anay: ["Aloo paratha", "Paneer bhurji", "Cucumber salad"] });
  });

  it("with no words of their own for that meal, a plate that shares nothing still gets the dish added: the rule keeps it off, not the shared dishes", async () => {
    const k = await boot({ now: NOW });
    dinner(k, [person("viru"), person("ekta"), person("anay")]);
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Dinner", dishes: ["Tomato soup", "Chapati", "Aloo paratha", "Paneer bhurji", "Cucumber salad"].map((dish) => ({ dish })) });
    expect(plates(k)).toEqual({ viru: ["Tomato soup", "Cucumber salad"], ekta: ["Chapati", "Paneer bhurji", "Cucumber salad"], anay: ["Aloo paratha", "Paneer bhurji", "Cucumber salad"] });
  });

  it("a dish added reaches a plate that left out one of the shared dishes; a hard rule still keeps it off", async () => {
    const k = await boot({ now: NOW });
    const cur = k.planner.week.households.load();
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree: [...cur.household.tree, person("yogesh"), person("kritika"),
      person("evani", [{ id: "no-paneer", text: "No paneer", meals: [], hard: true, said: { quote: "Evani can't have paneer" } }])] as never } }, "test");
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] }, { who: "kritika", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: ["Steamed rice", "Toor dal", "Beans sabzi", "Paneer bhurji"].map((dish) => ({ dish })) });
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal", "Beans sabzi", "Paneer bhurji"], kritika: ["Steamed rice", "Toor dal", "Paneer bhurji"], evani: ["Steamed rice", "Toor dal", "Beans sabzi"] });
  });

  // Fix round 5 (live 15 editD): remove-then-add in one meal-editor session on a plate whose only dish was removed gave her every
  // other dish of the meal (the remove refilled the emptied plate, the add went on top). The add takes the refill's place; undoing
  // it the same way gives her own dish back, nobody else's plate touched.
  it("remove-then-add in one session on a one-dish plate: only the added dish, and undo puts hers back", async () => {
    const k = await boot({ now: NOW });
    k.planner.week.plans.save([{ date: DAY, meal: "Dinner", status: "cook", dishes: ["Pumpkin soup", "Lemon rice", "Cucumber salad"],
      plates: [{ who: "viru", dishes: ["Pumpkin soup"] }, { who: "ekta", dishes: ["Cucumber salad"] }, { who: "anay", dishes: ["Lemon rice"] }] }], "app");
    const save = (dishes: string[], edit: string) => k.owner("POST", "/api/slot-days", { date: DAY, slot: "Dinner", edit, dishes: dishes.map((dish) => ({ dish })) });
    await save(["Pumpkin soup", "Lemon rice"], "e1");
    await save(["Pumpkin soup", "Lemon rice", "Kachumber salad"], "e1");
    expect(plates(k)).toEqual({ viru: ["Pumpkin soup"], ekta: ["Kachumber salad"], anay: ["Lemon rice"] });
    await save(["Pumpkin soup", "Lemon rice"], "e2");
    await save(["Pumpkin soup", "Lemon rice", "Cucumber salad"], "e2");
    expect(plates(k)).toEqual({ viru: ["Pumpkin soup"], ekta: ["Cucumber salad"], anay: ["Lemon rice"] });
  });

  it("a swap reaches only the plates that had the dish taken off, also when another plate holds every shared dish", async () => {
    const k = await boot({ now: NOW });
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] }, { who: "kritika", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal"] }] }], "app");
    await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: ["Steamed rice", "Toor dal", "Rajma"].map((dish) => ({ dish })) });
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal", "Rajma"], kritika: ["Steamed rice", "Toor dal"], evani: ["Steamed rice", "Toor dal"] });
  });

  // Live run 14: the meal editor saves each tap on its own, so a remove then an add reached Anay, who never had the dish taken off.
  // In one edit session (the page's `edit` id) it is one swap; another session's add, or one with no id, is a plain add.
  it("remove then add in one edit session is a swap: the add reaches only the plates that lost a dish", async () => {
    const k = await boot({ now: NOW });
    const lunch = () => k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"],
      plates: [{ who: "yogesh", dishes: ["Steamed rice", "Toor dal", "Beans sabzi"] }, { who: "kritika", dishes: ["Steamed rice", "Toor dal"] }, { who: "evani", dishes: ["Steamed rice", "Toor dal"] }] }], "app");
    lunch();
    const post = (dishes: string[], edit?: string) => k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: dishes.map((dish) => ({ dish })), ...(edit ? { edit } : {}) });
    await post(["Steamed rice", "Toor dal"], "s1");
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal"], kritika: ["Steamed rice", "Toor dal"], evani: ["Steamed rice", "Toor dal"] });
    await post(["Steamed rice", "Toor dal", "Rajma"], "s1");
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal", "Rajma"], kritika: ["Steamed rice", "Toor dal"], evani: ["Steamed rice", "Toor dal"] });
    // Another session: a plain add, onto every plate.
    await post(["Steamed rice", "Toor dal", "Rajma", "Curd"], "s2");
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal", "Rajma", "Curd"], kritika: ["Steamed rice", "Toor dal", "Curd"], evani: ["Steamed rice", "Toor dal", "Curd"] });
    // No session id (the agent, an older page): as before.
    lunch();
    await post(["Steamed rice", "Toor dal"]);
    await post(["Steamed rice", "Toor dal", "Rajma"]);
    expect(plates(k, "Lunch")).toEqual({ yogesh: ["Steamed rice", "Toor dal", "Rajma"], kritika: ["Steamed rice", "Toor dal", "Rajma"], evani: ["Steamed rice", "Toor dal", "Rajma"] });
  });
});

// Fix round 10 (live run 12, R9 item 4): a dish added with the Week page's desktop Edit was never sized for a tracked person
// with no portion row of it ("not counted yet"). After a menu edit, each catalog dish on a tracked plate takes that person's
// stage share of the catalog's portion (no model call), and a dish the catalog does not know is read in the plan's numbers read.
describe("a menu edit sizes its dishes for tracked plates", () => {
  it("a catalog dish by stage with no call; a dish the catalog does not know by the numbers read", async () => {
    const numbers = numbersAnswer(() => ({ unit: "katori", kcal: 120, protein_g: 4, carbs_g: 15, fat_g: 4, fibre_g: 2 }), () => 1.5, () => "man");
    const model = fakeModel({ numbers: [numbers] });
    const k = await boot({ model, now: NOW });
    const cur = k.planner.week.households.load();
    const tree = [...cur.household.tree.map((n) => (n.kind === "household" ? { ...n, nutrition: { on: true } } : n)),
      { id: "dad", kind: "person", name: "Dad", parent: "household", about: [], needs: [], said: [], presence: { usuallyHome: true }, age: 40, sex: "man" }];
    k.planner.week.households.save({ ...cur, household: { ...cur.household, tree } as never }, "test");
    const DAY = "2026-12-03";
    k.planner.week.plans.save([{ date: DAY, meal: "Lunch", status: "cook", dishes: ["Steamed rice"], plates: [{ who: "dad", dishes: ["Steamed rice"] }] }], "app");
    const r = await k.owner("POST", "/api/slot-days", { date: DAY, slot: "Lunch", dishes: [{ dish: "Steamed rice" }, { dish: "Toor dal" }, { dish: "Nani's kadhi" }] });
    expect(r.status).toBe(200);
    await k.planner.cycle.idle();
    const dad = k.planner.week.households.load().household.tree.find((n) => n.id === "dad")!;
    const row = (dish: string) => (dad.portions ?? []).find((x) => x.dish === dish);
    // Toor dal: the catalog's katori portion at a man's stage, by code.
    expect(row("Toor dal")).toMatchObject({ by: "model", stage: "man", unit: "katori" });
    expect(row("Toor dal")!.count).toBeGreaterThan(0);
    // Nani's kadhi: the one numbers call, which asked only for it.
    expect(row("Nani's kadhi")).toMatchObject({ by: "model", count: 1.5 });
    const asked = model.calls.filter((c) => c.purpose === "numbers");
    expect(asked.length).toBe(1);
    expect(asked[0]!.user).toContain("Nani's kadhi");
    expect(asked[0]!.user).not.toContain("Toor dal");
    expect(k.planner.week.numbers!.of("Nani's kadhi")).toBeTruthy();
  });
});
