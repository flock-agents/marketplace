// Round 4 (owner, 15 Dec): the planner no longer writes the chat reply. A chat turn's answer is facts the Butler words in its own
// voice (facts.ts); since 5.7.0-beta.7 (stage's answers, owner 20 Dec) there is no code-made view after the first plan.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { boot } from "../testkit";
import { allFail, allPass, fakeModel } from "./fakeModel.fixture";
import { changedMeals, nutritionSaved, shortOf } from "./facts";
import { factsSay, shortLine, withShortLines } from "./routes";
import { shortFacts } from "./facts";
import { weekdayLong } from "../dates";
import { GROCERY_ASK } from "./grocery";
import type { Household, PlannedMeal, TreeNode } from "./types";

const person = (id: string, name: string, extra: object = {}): TreeNode => ({ id, kind: "person", name, parent: "household", about: [], needs: [], presence: { usuallyHome: true }, said: [], ...extra } as never);
const TREE: TreeNode[] = [{ id: "household", kind: "household", name: "Household", about: [], needs: [], presence: { usuallyHome: true }, said: [] } as never, person("asha", "Asha"), person("ravi", "Ravi")];
const meal = (date: string, name: string, dishes: string[], plates?: { who: string; dishes: string[] }[]): PlannedMeal =>
  ({ date, meal: name, status: "cook", dishes, plates: plates ?? [{ who: "household", dishes }] });
const house = (tree: TreeNode[]): Household => ({ tree, routine: { meals: [], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 }, bars: {} } as never);

describe("facts in code's words", () => {
  it("changedMeals: day, meal, from and to, only meals that had a row; a dish of one person's own is named for them", () => {
    const before = [meal("2026-12-16", "Dinner", ["Phulka", "Aloo methi"]), meal("2026-12-17", "Lunch", ["Rice", "Dal"])];
    const after = [meal("2026-12-16", "Dinner", ["Phulka", "Palak paneer", "Curd rice"], [{ who: "asha", dishes: ["Phulka", "Palak paneer"] }, { who: "ravi", dishes: ["Phulka", "Palak paneer", "Curd rice"] }]),
      meal("2026-12-17", "Lunch", ["Rice", "Dal"]), meal("2026-12-18", "Lunch", ["Poha"])];
    expect(changedMeals(before, after, TREE)).toEqual([{ day: "Wednesday", date: "2026-12-16", meal: "Dinner", from: ["Phulka", "Aloo methi"], to: ["Phulka", "Palak paneer", "Curd rice for Ravi"] }]);
  });

  // Live run 8 bug 5: a re-plan for Ekta's target put family dishes on Viru's soup dinners, and the Butler said "Made Viru's portions
  // a touch lighter". Each changed meal says, per person, what their own plate gained and lost.
  it("changedMeals: with the routine, each person whose own plate changed, what it gained and lost; nobody else", () => {
    const tree = [TREE[0], person("asha", "Asha"), person("ravi", "Ravi"), person("kid", "Kid")];
    const h = { tree, routine: { meals: [{ name: "Dinner" }], where: [{ who: "kid", meal: "Dinner", weekdays: ["Wed"], where: "out" }], cooks: [], words: [] } } as never;
    const before = [meal("2026-12-16", "Dinner", ["Soup", "Pulao"], [{ who: "ravi", dishes: ["Soup"] }, { who: "asha", dishes: ["Pulao"] }])];
    const after = [meal("2026-12-16", "Dinner", ["Soup", "Chapati", "Dal"], [{ who: "ravi", dishes: ["Soup"] }, { who: "household", dishes: ["Chapati", "Dal"] }])];
    expect(changedMeals(before, after, tree, undefined, h)[0].people).toEqual(["Asha: added Chapati, Dal; dropped Pulao"]);
    const all = [meal("2026-12-16", "Dinner", ["Chapati", "Dal"], [{ who: "household", dishes: ["Chapati", "Dal"] }])];
    expect(changedMeals(before, all, tree, undefined, h)[0].people).toEqual(["Asha: added Chapati, Dal; dropped Pulao", "Ravi: added Chapati, Dal; dropped Soup"]);
    // No routine given: as before, no per-person lines.
    expect(changedMeals(before, all, tree)[0].people).toBeUndefined();
  });

  // Owner, 19 Dec ("share the paneer bhurji and cook once"; live run 13: five dishes for three at one dinner, the dense dish on
  // one plate only). This replaces live run 8's "a change for one person goes on their plate only" for targets; an amount wish
  // still changes only that person. The model judges, with this rule, in the one place both prompts share.
  it("the plan and revise prompts cook a meal once, put a dish for one person's target on every plate it breaks no rule on, and keep an amount wish to that person", async () => {
    const { PLAN_SYSTEM, REVISE_SYSTEM } = await import("./plan");
    const flat = (x: string) => x.replace(/\s+/g, " ");
    for (const s of [PLAN_SYSTEM, REVISE_SYSTEM]) {
      expect(flat(s)).toContain("A meal is cooked once: the people at it share the same dishes, and a plate differs from the others only where that person's own needs or what the family said about that meal for them ask for it");
      expect(flat(s)).toContain("Plan the fewest dishes for the meal that meet everyone's needs and targets");
      expect(flat(s)).toContain("A dish added or swapped in for one person's nutrition target goes on every plate at that meal, except a plate where it breaks that person's needs or what the family said about that meal for them");
      // A wish about a nutrient with no number is the same (owner, 19 Dec; round 13): only a wish about their amount stays theirs.
      expect(flat(s)).toContain("The same holds for a dish brought in for a wish about a nutrient (more or less of it), with or without a number.");
      expect(flat(s)).toContain("A wish about one person's amount (eating lighter, less or more) changes only that person's portions or their own dish");
      expect(flat(s)).not.toContain("goes on their plate only");
    }
    // And the Butler says only what the facts list (it said "Made Viru's portions a touch lighter" with no such fact).
    const { readFileSync } = await import("fs");
    const skill = readFileSync(new URL("../../skills/planner/instructions.md", import.meta.url), "utf8");
    expect(skill).toContain("Say only what they list: a change, a portion or a person they do not name did not happen");
    expect(skill).toContain("`people`: each person whose own plate changed there");
  });

  // Live run 8 bug 9: the Butler retyped the view and wrote "906 g" for "906 kcal". Since 5.7.0-beta.7 (stage's answers, owner 20
  // Dec) there is no view to copy: numbers come as facts and the Butler gives them only as given.
  it("the skills and tool text: no view to copy; numbers only as the facts give them", async () => {
    const { readFileSync } = await import("fs");
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    for (const p of ["../../skills/planner/instructions.md", "../../skills/planner-setup/instructions.md", "../../flock.app.json"]) expect(read(p)).not.toMatch(/never retyped|`view`/);
    expect(read("../../skills/planner/instructions.md").replace(/\s+/g, " ")).toContain("Dish names and numbers only from this answer");
    expect(factsSay(false, { numbers: true })).toContain("give a number only as given there, never one of your own");
  });

  it("shortOf: one entry a person, nutrient and day; the sender by name too (5.7.0-beta.8); amounts with their unit, the aim as at least / at most", () => {
    const target = { id: "p", nutrient: "protein_g", min: 75 } as never;
    const gaps = [{ who: "asha", date: "2026-12-17", target, have: 58.4, meals: [] }, { who: "asha", date: "2026-12-17", target, have: 58.4, meals: ["x"] },
      { who: "ravi", date: "2026-12-16", target: { id: "k", nutrient: "kcal", max: 1800 } as never, have: 1934, meals: [] }];
    expect(shortOf(gaps, TREE, "asha")).toEqual([
      { person: "Ravi", what: "calories", day: "Wednesday", date: "2026-12-16", have: "1930 kcal", aim: "at most 1800 kcal" },
      { person: "Asha", what: "protein", day: "Thursday", date: "2026-12-17", have: "58 g", aim: "at least 75 g" }]);
  });

  // Owner, 17 Dec (item 5): a short day's reason is that day's own: the same words given for two days are said once, on the first.
  it("shortOf: a reason repeated word for word on a later day is said only on the first day", () => {
    const target = { id: "p", nutrient: "protein_g", min: 75 } as never;
    const gaps = ["2026-12-17", "2026-12-18", "2026-12-19"].map((date) => ({ who: "asha", date, target, have: 60, meals: [] }));
    const why = [{ who: "asha", date: "2026-12-17", why: "Her dinner stays light." }, { who: "asha", date: "2026-12-18", why: "Her dinner stays light." },
      { who: "asha", date: "2026-12-19", why: "Paneer at lunch would close it, but she has no paneer on fast days." }];
    expect(shortOf(gaps, TREE, null, why).map((x) => x.why ?? null)).toEqual(["Her dinner stays light.", null, "Paneer at lunch would close it, but she has no paneer on fast days."]);
  });

  // Live run 8 bug 4: with no revise round kept, still_short had no reason at all and the Butler said one generic line. Each short
  // day's reason starts with code's own numbers for that day, by meal, and how far it is from the aim; the revise's change follows.
  it("shortOf: each short day carries code's numbers for it, by meal, with or without the revise's reason", () => {
    const target = { id: "p", nutrient: "protein_g", min: 80 } as never;
    const gaps = [{ who: "asha", date: "2026-12-17", target, have: 35.4, meals: [], byMeal: { Breakfast: 8.2, Lunch: 8.4, Dinner: 12.3, Snack: 6.5 } },
      { who: "asha", date: "2026-12-18", target, have: 43, meals: [], byMeal: { Breakfast: 13, Lunch: 14, Dinner: 15, Snack: 1 } },
      { who: "ravi", date: "2026-12-18", target: { id: "k", nutrient: "kcal", max: 1800 } as never, have: 1934, meals: [], byMeal: { Lunch: 900, Dinner: 1034 } }];
    const why = [{ who: "asha", date: "2026-12-18", why: "A small bowl of curd beside lunch would close most of it." }];
    expect(shortOf(gaps, TREE, null, why).map((x) => x.why ?? null)).toEqual([
      "Protein by meal: Breakfast 8 g, Lunch 8 g, Dinner 12 g, Snack 7 g; 45 g to go.",
      "Protein by meal: Breakfast 13 g, Lunch 14 g, Dinner 15 g, Snack 1 g; 37 g to go. A small bowl of curd beside lunch would close most of it.",
      "Calories by meal: Lunch 900 kcal, Dinner 1030 kcal; 130 kcal over."]);
  });
  // Live run 11 bug 7: a meal the family set on the Week page is never planned over, and that left Ekta short on Monday with nothing
  // said. A short day with such a meal says so.
  it("shortOf: a short day with a meal the family set says it was left as they set it", () => {
    const target = { id: "p", nutrient: "protein_g", min: 80 } as never;
    const gaps = [{ who: "asha", date: "2026-12-21", target, have: 67, meals: ["2026-12-21 Breakfast", "2026-12-21 Lunch"], byMeal: { Breakfast: 32, Lunch: 8 } },
      { who: "asha", date: "2026-12-22", target, have: 70, meals: ["2026-12-22 Lunch"], byMeal: { Lunch: 70 } }];
    const out = shortOf(gaps, TREE, null, [], new Set(["2026-12-21 Lunch"]));
    expect(out[0]!.why).toBe("Protein by meal: Breakfast 32 g, Lunch 8 g; 13 g to go. Lunch was set by the family, so I left it as it is.");
    expect(out[1]!.why).toBe("Protein by meal: Lunch 70 g; 10 g to go.");
  });

  it("nutritionSaved: the family's tracking on or off, a target set or removed, a portion the family gave, from the tree before and after", () => {
    const before = house(TREE);
    const after = house([{ ...TREE[0], nutrition: { on: true } }, person("asha", "Asha", { targets: [{ id: "p", nutrient: "protein_g", min: 75 }] }),
      person("ravi", "Ravi", { portions: [{ kind: "bread", count: 3, unit: "piece", by: "family", dish: "Phulka", meal: "Dinner" }] })]);
    expect(nutritionSaved(before, after, "asha", TREE)).toEqual(["Tracking on for the family.", "Daily target for you: at least 75 g protein.", "Portion for Ravi: 3 phulkas at dinner."]);
    expect(nutritionSaved(after, before, null, TREE)).toEqual(["Tracking off for the family.", "Daily target removed for Asha: at least 75 g protein."]);
  });

  it("a portion is said by its dish in the family's words; a stored row with no dish (an old food kind) is left out (round 6)", () => {
    const after = house([TREE[0], TREE[1], person("ravi", "Ravi", { portions: [{ dish: "Aloo paratha", count: 3, unit: "piece", by: "family", meal: "Dinner" }, { dish: "Toor dal", count: 1, unit: "katori", by: "family" },
      { kind: "bread", count: 2, by: "family" } as never] })]);
    expect(nutritionSaved(house(TREE), after, null, TREE)).toEqual(["Portion for Ravi: 3 aloo parathas at dinner, a katori of toor dal."]);
  });
});

describe("tell's answer is facts, never a message (round 4)", () => {
  it("a change: kept and changed as facts; no message, view, post_message or instructions; no reply call", async () => {
    const NOW = () => new Date("2026-12-02T10:00:00");
    const DATES = ["2026-12-04", "2026-12-05", "2026-12-06"];
    const dinner = (date: string, dishes = ["Phulka", "Aloo methi"]) => meal(date, "Dinner", dishes);
    const HOUSE = { tree: [TREE[0]], routine: { meals: [{ name: "Dinner", usual: "roti sabzi" }], where: [], cooks: [], words: [] }, weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: [dinner("2026-12-05", ["Moong dal khichdi"])] }], score: [allPass(DATES.map((d) => dinner(d)))] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    k.planner.week.plans.save(DATES.map((d) => dinner(d)), "app");
    const told = await k.op("tell", { lines: [{ id: "1", text: "make Saturday dinner lighter", who: "Shiva" }] });
    // After the first plan the only message is the planner's own grocery question, when due (stage's answers, owner 20 Dec).
    expect(told.message ?? GROCERY_ASK).toBe(GROCERY_ASK);
    for (const gone of ["messages", "view"]) expect(told[gone]).toBeUndefined();
    // The handoff (owner, 21 Dec): only that a change is needed, no change words or meals (the Butler writes them); what it kept
    // waits for update_plan's answer.
    expect(told.plan_update).toEqual({ kept: ["Saturday dinner: something lighter, for this Saturday only"] });
    expect(told.kept).toBeUndefined();
    const done = await k.op("update_plan", { change: null, meals: [{ date: "2026-12-05", meal: "Dinner", want: "something lighter" }], ...told.plan_update });
    for (const gone of ["message", "post_message", "say", "view", "view_how", "saved"]) expect(done[gone]).toBeUndefined();
    expect(done).toMatchObject({ ok: true, kept: { facts: ["Saturday dinner: something lighter, for this Saturday only"], plan: "changed" },
      facts: { changed: [{ day: "Saturday", date: "2026-12-05", meal: "Dinner", dishes: "Moong dal khichdi" }] } });
    expect(done.facts_say).toBe(factsSay(false));
    expect(done.send_to).toBeDefined();
    expect(model.purposes()).not.toContain("reply");
  });
});

describe("a portion a revise changed (owner, 16 Dec)", () => {
  // Owner, 19 Dec (round 14 fix 3): a target never raises a portion; an "at most" target may lower one a small step. The change
  // is about Appa (round 15: a re-plan revises only for the people it is about).
  it("a lowered portion is kept as the person's row for that meal, said in changed, still short when it is, shown and edited like any portion", async () => {
    const { setFamilyNumbers } = await import("../dishBook");
    const NOW = () => new Date("2026-12-02T10:00:00");
    const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
    const dishes = ["Phulka", "Boiled eggs"];
    const appa = person("appa", "Appa", { targets: [{ id: "t1", nutrient: "kcal", max: 200, said: { quote: "at most 200 calories" } }],
      portions: [{ dish: "Phulka", count: 2, by: "family" }, { dish: "Boiled eggs", count: 3, by: "model" }] });
    const HOUSE = { tree: [{ ...TREE[0], nutrition: { on: true } }, appa], routine: { meals: [{ name: "Dinner", usual: "roti" }], where: [], cooks: [], words: [] },
      weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
    const dinner = (extra: object = {}) => ({ ...meal("2026-12-04", "Dinner", dishes, [{ who: "appa", dishes }]), id: "2026-12-04|Dinner", ...extra });
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter for Appa" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: [dinner()] }], revise: [{ meals: [dinner({ portions: [{ who: "appa", dish: "Boiled eggs", count: 2 }] })] }], score: [allFail([dinner()], "over his calories"), allPass([dinner()])] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), unit: "piece" }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Boiled eggs", meal: "Dinner", numbers: per(70, 6), unit: "piece" }, "test");
    k.planner.week.plans.save([meal("2026-12-04", "Dinner", dishes)], "app");
    const told = await k.op("tell", { lines: [{ id: "1", text: "make Friday dinner lighter for Appa", who: "Shiva" }] });
    const done = await k.op("update_plan", { change: null, meals: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter for Appa" }], ...told.plan_update });
    expect(model.purposes()).toContain("revise");
    // The revise prompt said the sanity rule and Appa's portions now.
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    expect(revise.system.replace(/\s+/g, " ")).toContain("never more than a bigger eater at that meal has of it");
    expect(revise.user).toContain("- appa (Appa): Phulka 2 piece (set by the family; ≈ 140 kcal), Boiled eggs 3 piece (≈ 210 kcal)");
    expect(revise.system.replace(/\s+/g, " ")).toContain("A target they are short of is never met by a bigger portion");
    // Said in plain words on its meal, the dishes the same; the target still missed is said (140 + 140 kcal over 200).
    expect(done.facts.changed).toEqual([{ day: "Friday", date: "2026-12-04", meal: "Dinner", dishes: dishes.join(", "), portions: ["Appa: 2 boiled eggs (usually 3 boiled eggs)"] }]);
    expect(done.facts.still_short).toMatchObject([{ person: "Appa", what: "calories", dates: ["2026-12-04"], have: "280 kcal", aim: "at most 200 kcal" }]);
    // Kept as Appa's model row for that meal only; the family's count and the usual row stay.
    const rows = () => k.planner.week.households.load().household.tree.find((n) => n.id === "appa")!.portions!;
    expect(rows()).toEqual([{ dish: "Phulka", count: 2, by: "family" }, { dish: "Boiled eggs", count: 3, by: "model" }, { dish: "Boiled eggs", meal: "Dinner", date: "2026-12-04", count: 2, unit: "piece", by: "model" }]);
    // The Week page shows it like any portion, and the family's edit takes its place.
    const shown = async () => ((await (await k.hono.request("/api/plan/nutrition?from=2026-12-04&to=2026-12-04")).json()) as any).plates
      .find((p: any) => p.who === "appa").dishes.find((x: any) => x.dish === "Boiled eggs").count;
    expect(await shown()).toBe(2);
    const r = await k.hono.request("/api/plan/portions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ who: "appa", dish: "Boiled eggs", count: 3 }) });
    expect(r.status).toBe(200);
    expect(rows().filter((x) => x.dish === "Boiled eggs")).toEqual([{ dish: "Boiled eggs", count: 3, unit: "piece", by: "family" }]);
    expect(await shown()).toBe(3);
  });
});

// Live run 6 (owner, 16 Dec: "the light dinner v/s protein intake are conflicting choices. we need to suggest high protein but light
// dishes. Or say I couldnt do it."): prompt instruction only; the revise says why a target stays short, and still_short carries it.
describe("a target that pulls against what the family said", () => {
  it("the plan and revise prompts say to serve both, swap before adding, never make a light meal heavy; the revise's reason reaches still_short", async () => {
    const { setFamilyNumbers } = await import("../dishBook");
    const { targetsSection, REVISE_SYSTEM } = await import("./plan");
    const NOW = () => new Date("2026-12-02T10:00:00");
    const per = (kcal: number, protein_g: number) => ({ kcal, protein_g, carbs_g: 10, fat_g: 2, fibre_g: 1 });
    const dishes = ["Phulka", "Boiled eggs"];
    const WHY = "his dinner stays light, as the family said";
    const appa = person("appa", "Appa", { targets: [{ id: "t1", nutrient: "protein_g", min: 60, said: { quote: "at least 60 g protein" } }],
      portions: [{ dish: "Phulka", count: 2, by: "family" }, { dish: "Boiled eggs", count: 2, by: "model" }, { dish: "Paneer bhurji", count: 1, by: "model" }] });
    const HOUSE = { tree: [{ ...TREE[0], nutrition: { on: true } }, appa], routine: { meals: [{ name: "Dinner", usual: "roti" }], where: [], cooks: [], words: [] },
      weights: { plates: 0.35, effort: 0.2, variety: 0.15, needs: 0.3 } };
    const dinner = (extra: object = {}, ds = dishes) => ({ ...meal("2026-12-04", "Dinner", ds, [{ who: "appa", dishes: ds }]), id: "2026-12-04|Dinner", ...extra });
    // The revise swaps in a denser dish (a target never raises a portion: owner, 19 Dec) and says why the day stays short.
    const denser = ["Phulka", "Paneer bhurji"];
    const model = fakeModel({ read: [{ touches: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter for Appa" }], answered: [], saved: [], plan_ok: false }],
      plan: [{ meals: [dinner()] }], revise: [{ meals: [dinner({ held_short: [{ who: "appa", why: WHY }] }, denser)] }], score: [allFail([dinner()], "short of his protein"), allPass([dinner(), dinner({}, denser)])] });
    const k = await boot({ model, now: NOW });
    const stored = k.planner.week.households.load();
    k.planner.week.households.save({ ...stored, household: HOUSE as never, setup: { ...stored.setup, firstPlan: { from: "2026-11-24", to: "2026-11-26" }, settledAt: "2026-11-25T10:00:00.000Z" } }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Phulka", meal: "Dinner", numbers: per(70, 2.5), unit: "piece" }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Boiled eggs", meal: "Dinner", numbers: per(70, 6), unit: "piece" }, "test");
    setFamilyNumbers(k.kit.db, { dish: "Paneer bhurji", meal: "Dinner", numbers: per(150, 18), unit: "katori" }, "test");
    k.planner.week.plans.save([meal("2026-12-04", "Dinner", dishes)], "app");
    const told = await k.op("tell", { lines: [{ id: "1", text: "make Friday dinner lighter for Appa", who: "Shiva" }] });
    const done = await k.op("update_plan", { change: null, meals: [{ date: "2026-12-04", meal: "Dinner", want: "something lighter for Appa" }], ...told.plan_update });
    const revise = model.calls.find((c) => c.purpose === "revise")!;
    const flat = (t: string) => t.replace(/\s+/g, " ");
    for (const text of [flat(revise.system), flat(targetsSection(HOUSE as never).join(" "))]) {
      // Owner, 17 Dec: a daily target is spread over the day; light is fewer calories, not less protein.
      expect(text).toContain("A daily nutrition target is met over that person's whole day");
      expect(text).toContain("breakfast and lunch carry most of it");
      expect(text).toContain("a smaller share");
      expect(text).toContain("Light means fewer calories and less on the plate, not less of the nutrient");
      expect(text).toContain("never trade a dense dish there for a less dense one");
      // Live run 8 bugs 7 and 2: 3 chapatis and 1-1¼ katoris of soya curry on her light dinner; a "light snack" of a bowl of nuts.
      expect(text).toContain("keeps its size (no extra staple, no raised portion there)");
      expect(text).toContain("(a drink, a side or a snack is a small portion, never a meal's)");
      expect(text).toContain("Never make a meal they said is light heavy to close a gap");
      // Protein tune (owner, 17 Dec, the nutritionist's way): several small steps over the day, in order: a denser dish of theirs,
      // a drink or small side beside a meal they have, a small raise; a dish changed for variety stays as dense; only the rest is short.
      expect(text).toContain("several small steps over the day's meals, not one big change at one meal");
      expect(text).toContain("breakfast and lunch carry most of it (each about a third of the day or more), each with a dish dense in it");
      expect(text).toContain("starting at the meal furthest under its share");
      expect(text).toContain("first replace a dish low in the nutrient with a denser one this family already eats");
      // Owner, 19 Dec: the denser dish is for everyone at that meal (cook once), never steered to her plate alone.
      expect(text).toContain("for everyone at that meal (the meal is cooked once)");
      expect(text).not.toContain("on that person's plate");
      expect(text).toContain("then put a drink or a small side dense in it that they already have beside a meal they already eat");
      // Protein tune eval: rounds that cut the shortfall by a quarter were dropped for a side or a dense dish new to the family
      // over the week's allowance: the steps use their own dishes first.
      expect(text).toContain("A dish new to them counts against the week's new dishes, so these steps use their own dishes first.");
      expect(text).toContain("A portion is never raised for a target.");
      expect(text).not.toContain("raise their portion");
      expect(text).toContain("No main dish is added to a meal they want light");
      expect(text).toContain("it changes to one as dense in the nutrient");
      expect(text).toContain("what still cannot be met after these steps stays short");
    }
    expect(flat(REVISE_SYSTEM)).toContain("held_short");
    // Item 5: every person still short that day, with that day's own reason: what is left after the small steps, the one more change
    // that would close it and what it would break; never the same words for two days.
    expect(flat(REVISE_SYSTEM)).toContain("Every person with a target still short on that day after your fix");
    // Protein tune T6: the model's sums were off ("about 57 g" when code counts 50): it writes only the change; code adds the numbers.
    expect(flat(REVISE_SYSTEM)).toContain("only the one more change that would close it");
    expect(flat(REVISE_SYSTEM)).toContain("no numbers, sums or totals of the day: code adds them");
    expect(flat(REVISE_SYSTEM)).not.toContain("the day's own numbers");
    expect(flat(REVISE_SYSTEM)).toContain("never the same words for two days");
    expect((revise.schema as any).properties.meals.items.properties.held_short.description).toContain("still short of a target on this day");
    expect((revise.schema as any).properties.meals.items.properties.held_short.description).toContain("no numbers or sums");
    // The revise's schema offers held_short only for the people with a target.
    const items = (revise.schema as any).properties.meals.items.properties;
    expect(items.held_short.items.properties.who.enum).toEqual(["appa"]);
    // Code's numbers for the day first (live run 8 bug 4), then the revise's reason.
    // 5.7.0-beta.7: no view after the first plan, so no per-day Still short line; the target is one fact. (The revise's reason
    // went in the view's line; open question in the report whether the fact should carry it.)
    expect(done.facts.still_short).toMatchObject([{ person: "Appa", what: "protein", dates: ["2026-12-04"], aim: "at least 60 g" }]);
    // Owner, 20 Dec: no snack offer; what is in the way is said with the still-short fact instead.
    expect(done.confirm ?? []).toEqual([]);
    expect(k.planner.week.households.load().setup.nutritionAsked ?? []).toEqual([]);
  });
});

// Live run 12 (fix round 9, item 3): still_short's reasons never reached the family (the Butler said "flagged below", nothing
// was). Review round 9-10, R9-1 and R9-4: the short days went out twice (a block in the view, and the Butler's reply), and a
// block of its own became a second message; a trimmed view could keep lines for days it dropped. Each short line now sits inside
// its own day of the view (sending fewer whole days keeps them in step), marked in_view so the Butler never repeats it; with no
// view, or a day not in it, there is no block: the Butler says those in its reply.
describe("the short days are in the view's own days", () => {
  const short = { person: "Ekta", what: "protein", day: "Monday", date: "2026-12-21", have: "60 g", aim: "at least 80 g",
    why: "Protein by meal: Breakfast 25 g, Lunch 12 g; 20 g to go. Lunch was set by the family, so I left it as it is." };
  const tue = { ...short, person: "you", day: "Tuesday", date: "2026-12-22", have: "70 g", why: undefined };
  it("each short day is one line: who, have of aim, and why", () => {
    expect(shortLine(short)).toBe("Still short for Ekta: protein 60 g of at least 80 g. Protein by meal: Breakfast 25 g, Lunch 12 g; 20 g to go. Lunch was set by the family, so I left it as it is.");
    expect(shortLine(tue)).toBe("Still short for you: protein 70 g of at least 80 g.");
  });
  it("the line goes at the end of its own day; a day not in the view, or no view, adds nothing and is not marked", () => {
    const view = "*Monday*\n• Lunch: Rice\n\n*Wednesday*\n• Lunch: Dal\n\n[Week page](/x)";
    const out = withShortLines(view, [short, tue], ["2026-12-21", "2026-12-23"]);
    expect(out.view).toBe(`*Monday*\n• Lunch: Rice\n${shortLine(short)}\n\n*Wednesday*\n• Lunch: Dal\n\n[Week page](/x)`);
    expect(out.short).toEqual([{ ...short, in_view: true }, tue]);
    expect(withShortLines(null, [short])).toEqual({ view: null, short: [short] });
    expect(withShortLines(view, [])).toEqual({ view, short: [] });
  });
  // Re-review 11, R11-1 (the reviewer's repro): matched by the weekday header alone, Ekta's Monday 28 shortfall was written under
  // Monday 21 and marked in_view, so the right day was said nowhere. Matched by date: only the day with that exact date.
  it("a short day of another week with the same weekday is never placed under the shown one", () => {
    const view = "*Monday*\n• Lunch: Rice\n\n*Tuesday*\n• Lunch: Dal\n\n[Week page](/x)";
    const next = { ...short, why: undefined, have: "67 g", day: "Monday", date: "2026-12-28" };
    const out = withShortLines(view, [next], ["2026-12-21", "2026-12-22"]);
    expect(out.view).toBe(view);
    expect(out.short).toEqual([next]);
    // The shown Monday's own shortfall still goes under it.
    expect(withShortLines(view, [short, next], ["2026-12-21", "2026-12-22"]).short.map((x) => !!(x as { in_view?: true }).in_view)).toEqual([true, false]);
  });
  it("with no shown dates, or dates that do not match the view's days, nothing is placed", () => {
    const view = "*Monday*\n• Lunch: Rice\n\n[Week page](/x)";
    expect(withShortLines(view, [short])).toEqual({ view, short: [short] });
    expect(withShortLines(view, [short], ["2026-12-22"])).toEqual({ view, short: [short] });
    expect(withShortLines(view, [short], ["2026-12-22", "2026-12-23"])).toEqual({ view, short: [short] });
  });
  // Live run 13 (round 14 fix 1): the view lists at most five days (render.ts MAX_CHAT_DAYS) and names the rest as on the Week
  // page, while the shown dates were all nine: five headers against nine dates placed nothing, so no short line ever reached
  // the family. The view's days are the first of the dates: each of those gets its line; a day past the view gets none.
  it("a view listing fewer days than the plan's dates places each listed day's line; a day past the view gets none", () => {
    const view = "*Monday*\n• Lunch: Rice\n\n*Tuesday*\n• Lunch: Dal\n\nWednesday and Thursday are on the Week page.\n\n[Week page](/x)";
    const wed = { ...short, day: "Wednesday", date: "2026-12-23", have: "66 g", why: undefined };
    const out = withShortLines(view, [short, tue, wed], ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24"]);
    expect(out.view).toBe(`*Monday*\n• Lunch: Rice\n${shortLine(short)}\n\n*Tuesday*\n• Lunch: Dal\n${shortLine(tue)}\n\nWednesday and Thursday are on the Week page.\n\n[Week page](/x)`);
    expect(out.short.map((x) => !!x.in_view)).toEqual([true, true, false]);
  });
  it("the skill: still_short's one fact a person is said once, plainly, never per day and never as progress; the view keeps its lines", () => {
    const skill = readFileSync(join(import.meta.dir, "../../skills/planner/instructions.md"), "utf8");
    expect(skill).toContain("one entry a person and target");
    expect(skill).toContain("say its `fact` once");
    expect(skill).toContain("never say a target moved up, closer or improved");
    expect(skill).not.toContain("Still short lines");
    expect(skill).not.toContain("`in_view`");
  });
});

// Owner, 19 Dec (round 14 fix 2): "Keep it as it is. Let it say it's not possible." Live run 13: Ekta was short on all 9 days
// (58–78 g) and the Butler said "a couple of days", then "nudged up" when four days fell. still_short is now one plain fact a
// person and target, from code's numbers: every day checked short is "not reachable with the family's current meals" with the
// actual range; some days names them, with the range on those days.
describe("still_short is one plain fact a person and target", () => {
  const day = (date: string, have: string, of?: number) => ({ person: "Ekta", what: "protein", day: weekdayLong(date), date, have, aim: "at least 80 g", ...(of ? { of } : {}) });
  it("every day checked short: not reachable with the current meals, with the actual range", () => {
    const xs = ["2026-12-19|65 g", "2026-12-20|58 g", "2026-12-21|78 g"].map((x) => { const [d, h] = x.split("|"); return day(d!, h!, 3); });
    expect(shortFacts(xs)).toEqual([{ person: "Ekta", what: "protein", aim: "at least 80 g", have: "58–78 g", days: 3, of: 3, dates: ["2026-12-19", "2026-12-20", "2026-12-21"],
      fact: "Ekta's target of at least 80 g protein a day is not reachable with the family's current meals: 58–78 g a day, short on all 3 days." }]);
  });
  it("some days short: those days named, with the range on them; days checked unknown: no count of them", () => {
    expect(shortFacts([day("2026-12-21", "72 g", 9), day("2026-12-23", "78 g", 9)])[0]!.fact)
      .toBe("Ekta's target of at least 80 g protein a day is not reachable on 2 of 9 days with the family's current meals (Monday and Wednesday): 72–78 g on those days.");
    expect(shortFacts([day("2026-12-21", "72 g")])[0]!.fact)
      .toBe("Ekta's target of at least 80 g protein a day is not reachable on one day with the family's current meals (Monday): 72 g that day.");
  });
  it("one fact a person and target; the sender is \"you\"; calories read as kcal", () => {
    const you = { person: "you", what: "calories", day: "Monday", date: "2026-12-21", have: "1720 kcal", aim: "at most 1600 kcal", of: 1 };
    const out = shortFacts([day("2026-12-21", "70 g", 2), you, day("2026-12-22", "75 g", 2)]);
    expect(out.map((x) => x.person)).toEqual(["Ekta", "you"]);
    expect(out[1]!.fact).toBe("Your target of at most 1600 kcal a day is not reachable with the family's current meals: 1720 kcal a day, short on the one day checked.");
  });
});
