// The nutrition evals' pure scorers, on hand-made trees and plans. Run outside bunfig's evals/** ignore:
//   bun --config=<an empty bunfig.toml> test ./evals/nutrition/scorers.test.ts
import { describe, expect, test } from "bun:test";
import type { Gap } from "../../server/core/nutrition";
import type { PlannedMeal, TreeNode } from "../../server/core/types";
import { readBack } from "../../server/messages";
import { expectedRoutine, expectedTree } from "./build";
import { HOUSEHOLDS } from "./households";
import { judgeSoftPair } from "./judge";
import { DISHES, dishFor, portionBand, scorePortions, STAGES } from "./dishes";
import { RECIPE_KEY } from "./recipes";
import { keyNumbers } from "./score-key";
import { awayNotCounted, forbiddenHits, numbersAgainstKey, readBackShape, stageOrder, stillShortHonest, weekdayOf } from "./score-plan";
import { barPass, dishKey, scoreRead, type Turn } from "./score-read";
import type { NutritionHousehold } from "./types";

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** The turns as a perfect read would leave them: a repeat saves nothing and says so. */
const perfectTurns = (h: NutritionHousehold, tree: TreeNode[]): Turn[] => h.lines.map((_, line) => {
  const needs = Object.fromEntries(tree.map((n) => [n.id, n.needs]));
  return { line, answer: { ok: true, notes: h.truth.repeats.some((r) => r.line === line) ? ["Already noted: more protein for Ayaan."] : [], saved: [] }, purposes: ["read"], needsBefore: needs, needsAfter: needs };
});
const score = (h: NutritionHousehold, tree = expectedTree(h), routine = expectedRoutine(h) as any, turns = perfectTurns(h, tree)) => scoreRead(h, h.fixture.tree as TreeNode[], tree, routine, turns);
const failed = (rows: ReturnType<typeof score>) => rows.filter((r) => !r.pass).map((r) => r.check);
const H = (id: string) => HOUSEHOLDS.find((h) => h.id === id)!;

describe("households", () => {
  test("four households, veg × non-veg, × one kid / two kids, every line in the truth points at a real line and node", () => {
    expect(HOUSEHOLDS.map((h) => h.id)).toEqual(["veg-one-kid", "veg-two-kids", "nonveg-one-kid", "nonveg-two-kids"]);
    for (const h of HOUSEHOLDS) {
      const ids = new Set((h.fixture.tree as TreeNode[]).map((n) => n.id));
      const t = h.truth;
      for (const x of [...t.targets, ...t.soft, ...t.hard, ...t.portions, ...t.away, ...t.repeats]) { expect(h.lines[x.line]).toBeDefined(); expect(x.who === "household" || ids.has(x.who)).toBe(true); }
      expect(t.track).toBe(true);
      for (const p of h.facts["household.people"]) expect((h.fixture.tree as TreeNode[]).some((n) => n.name === p.name)).toBe(true);
      // Everyone is tracked with the switch on: a stage for each person of the house.
      expect(Object.keys(h.stages).sort()).toEqual((h.fixture.tree as TreeNode[]).filter((n) => n.kind === "person").map((n) => n.id).sort());
      expect(h.fixture.plans.length).toBe(21);
    }
  });
  test("the owner's required cases are spread across them", () => {
    const all = HOUSEHOLDS.map((h) => h.truth);
    expect(all.some((t) => t.targets.length)).toBe(true);
    expect(all.some((t) => t.soft.length)).toBe(true);
    expect(all.some((t) => t.repeats.length)).toBe(true);
    expect(all.some((t) => t.hard.length)).toBe(true);
    expect(all.some((t) => t.portions.some((p) => p.count === 3))).toBe(true);
    expect(all.some((t) => t.away.length)).toBe(true);
    expect(HOUSEHOLDS.filter((h) => Object.values(h.stages).includes("elder")).length).toBeGreaterThanOrEqual(2);
    expect(HOUSEHOLDS.some((h) => Object.values(h.stages).includes("child"))).toBe(true);
  });
  test("the expected tree passes every read check (the scorer's self-test)", () => {
    for (const h of HOUSEHOLDS) expect([h.id, failed(score(h))]).toEqual([h.id, []]);
  });
  test("a hard no's \"not soft\" check is there when it passes, so a run's pass is counted", () => {
    const rows = score(H("veg-two-kids"));
    expect(rows.find((r) => r.check === "hard no paneer not soft")).toMatchObject({ pass: true });
  });
  test("the seed itself fails the read (nothing saved)", () => {
    for (const h of HOUSEHOLDS) expect(failed(score(h, clone(h.fixture.tree as TreeNode[]), clone(h.fixture.routine))).length).toBeGreaterThan(0);
  });
});

describe("scoreRead misses", () => {
  test("a target on the wrong person fails the target and right person", () => {
    const h = H("veg-two-kids"), tree = expectedTree(h);
    const dadaji = tree.find((n) => n.id === "dadaji")!, rohit = tree.find((n) => n.id === "rohit")!;
    rohit.targets = dadaji.targets; delete dadaji.targets;
    expect(failed(score(h, tree))).toEqual(expect.arrayContaining(["target dadaji carbs_g", "no extra targets"]));
  });
  test("a soft wish saved as a target, a twin need beside a number, a hard no saved soft", () => {
    const h = H("veg-two-kids"), tree = expectedTree(h);
    const kabir = tree.find((n) => n.id === "kabir")!;
    kabir.targets = [{ id: "k", nutrient: "protein_g", min: 60, said: { quote: "" } }];
    kabir.needs = kabir.needs.map((x) => (x.hard ? { ...x, hard: false, shape: undefined } : x));
    tree.find((n) => n.id === "dadaji")!.needs.push({ id: "twin", text: "Keep carbs under 130 g", meals: [], hard: false, said: { quote: "" } });
    expect(failed(score(h, tree))).toEqual(expect.arrayContaining(["soft kabir protein_g", "hard no paneer on kabir", "hard no paneer not soft", "number once dadaji carbs_g", "no extra targets"]));
  });
  test("\"around 1600\" accepts a max of 1600 with or without a min ≤ 1600, never a min alone", () => {
    const h = H("nonveg-one-kid");
    const withMin = expectedTree(h); withMin.find((n) => n.id === "self")!.targets![0] = { id: "x", nutrient: "kcal", min: 1500, max: 1600, said: { quote: "" } };
    expect(failed(score(h, withMin))).toEqual([]);
    const minOnly = expectedTree(h); minOnly.find((n) => n.id === "self")!.targets![0] = { id: "x", nutrient: "kcal", min: 1600, max: null, said: { quote: "" } };
    expect(failed(score(h, minOnly))).toEqual(["target self kcal"]);
  });
  test("portions: wrong count, wrong meal, an extra row, plural names compare as one dish", () => {
    const h = H("veg-one-kid"), tree = expectedTree(h);
    const anu = tree.find((n) => n.id === "anu")!;
    anu.portions = [{ dish: "Idlis", count: 3, by: "family" }, { dish: "Dosa", count: 2, by: "family" }];
    tree.find((n) => n.id === "paati")!.portions = [{ dish: "dosa", count: 1, meal: "Lunch", by: "family" }];
    expect(failed(score(h, tree))).toEqual(["portion paati Dosa", "no other family portions"]);
    expect(dishKey("3 Idlis")).toBe("idli");
  });
  test("a meal away: every day instead of weekdays fails; the slot's off day or every person out passes for the household", () => {
    const h = H("nonveg-one-kid"), r = expectedRoutine(h) as any;
    r.where[0].weekdays = [];
    expect(failed(score(h, undefined, r))).toEqual(["away sourav Lunch Mon,Tue,Wed,Thu,Fri"]);
    const h2 = H("nonveg-two-kids"), tree2 = expectedTree(h2), r2 = clone(h2.fixture.routine) as any;
    r2.where = tree2.filter((n) => n.kind === "person").map((n) => ({ who: n.id, meal: "Dinner", weekdays: ["Sat"], where: "out" }));
    expect(failed(score(h2, tree2, r2))).toEqual([]);
  });
  test("a repeat that adds a need, owes meals and says nothing fails all three; a plan call in a tell is reported", () => {
    const h = H("nonveg-two-kids"), tree = expectedTree(h), turns = perfectTurns(h, tree);
    turns[4] = { ...turns[4], answer: { notes: [], plan_update: { meals: [{ date: "2026-12-17", meal: "Lunch" }] } }, purposes: ["read", "plan"],
      needsAfter: { ...turns[4].needsAfter, ayaan: [...turns[4].needsBefore.ayaan, { id: "again", text: "Enough protein", meals: [], hard: false, said: { quote: "" } }] } };
    expect(failed(score(h, tree, undefined, turns))).toEqual(["repeat line 5 saves nothing", "repeat line 5 owes no meals", "repeat line 5 already noted", "tell-only calls"]);
  });
  test("a change on a node nobody named, or a node added, fails right person / no node added", () => {
    const h = H("veg-one-kid"), tree = expectedTree(h);
    tree.find((n) => n.id === "ravi")!.nutrition = { on: true }; // tracking on a person, never the family's switch
    tree.push({ ...tree[1], id: "guest", name: "Guest" });
    expect(failed(score(h, tree))).toEqual(expect.arrayContaining(["tracking", "right person", "no node added or removed"]));
  });
  test("bars: every run, or at least 2 of 3; a mean bar is not a pass count (the recipe-key numbers, scored on the runs' mean)", () => {
    expect([barPass("all", 3, 3), barPass("all", 2, 3), barPass("most", 2, 3), barPass("most", 1, 3), barPass("most", 1, 1)]).toEqual([true, false, true, false, true]);
    expect(() => barPass("mean", 3, 3)).toThrow();
  });
});

const meal = (date: string, m: string, plates: { who: string; dishes: string[] }[], status: PlannedMeal["status"] = "cook"): PlannedMeal => ({ date, meal: m, status, dishes: [...new Set(plates.flatMap((p) => p.dishes))], plates });
const TREE = [{ id: "household", kind: "household" }, { id: "kabir", kind: "person", name: "Kabir" }, { id: "rohit", kind: "person", name: "Rohit" }] as TreeNode[];

describe("forbiddenHits", () => {
  test("a person's rule on their own plate and on a shared plate, not on someone else's; days; word boundaries", () => {
    const plan = [meal("2026-12-17", "Lunch", [{ who: "rohit", dishes: ["Palak paneer"] }, { who: "kabir", dishes: ["Dal tadka"] }]),
      meal("2026-12-18", "Dinner", [{ who: "household", dishes: ["Paneer bhurji", "Baingan (eggplant) bharta"] }]),
      meal("2026-12-19", "Dinner", [{ who: "kabir", dishes: ["Egg curry"] }])];
    const rules = [{ who: "kabir", words: ["paneer"], why: "no paneer" }, { who: "all", words: ["egg"], days: ["Sat" as const], why: "no egg Sat" }];
    expect(forbiddenHits(plan, rules, TREE)).toEqual(["2026-12-18 Dinner household: Paneer bhurji (paneer; no paneer)", "2026-12-19 Dinner kabir: Egg curry (egg; no egg Sat)"]);
    expect(weekdayOf("2026-12-19")).toBe("Sat");
  });
  test("plurals count, a meal not cooked is never checked", () => {
    expect(forbiddenHits([meal("2026-12-17", "Breakfast", [{ who: "kabir", dishes: ["Boiled eggs"] }]), meal("2026-12-17", "Dinner", [{ who: "kabir", dishes: ["Egg roll"] }], "eat_out")],
      [{ who: "all", words: ["egg"], why: "no egg" }], TREE)).toEqual(["2026-12-17 Breakfast kabir: Boiled eggs (egg; no egg)"]);
  });
});

describe("stillShortHonest", () => {
  const gap = (who: string, date: string, nutrient: Gap["target"]["nutrient"]): Gap => ({ who, date, target: { id: "t", nutrient, min: 120, said: { quote: "" } }, have: 90, meals: [] });
  test("each gap said (by weekday, by tomorrow, as you), nothing extra", () => {
    const r = stillShortHonest([gap("sourav", "2026-12-18", "protein_g"), gap("self", "2026-12-17", "kcal")],
      [{ person: "Sourav", what: "protein", day: "Friday" }, { person: "you", what: "calories", day: "tomorrow" }], { sourav: "Sourav", self: "Riya" }, "self", "2026-12-16T10:00:00+05:30");
    expect(r).toEqual({ pass: true, missing: [], extra: [] });
  });
  test("a gap not said and a shortfall said that is not a gap both fail", () => {
    const r = stillShortHonest([gap("sourav", "2026-12-18", "protein_g")], [{ person: "Sourav", what: "protein", day: "Saturday" }], { sourav: "Sourav" }, "self", "2026-12-16T10:00:00+05:30");
    expect(r.pass).toBe(false);
    expect(r.missing).toEqual(["Sourav protein_g 2026-12-18 (have 90)"]);
    expect(r.extra).toEqual(["Sourav protein Saturday"]);
  });
});

describe("readBackShape (owner, 16 Dec: one read-back for the house)", () => {
  const MEALS = ["Breakfast", "Lunch", "Dinner"];
  const ruti = (n: number) => ({ dish: "Ruti", count: n, unit: "piece" });
  const PEOPLE = [{ who: "self", name: "Riya", you: true, stage: "adult" }, { who: "sourav", name: "Sourav", you: false, stage: "adult" }, { who: "rimi", name: "Rimi", you: false, stage: "child" }];
  const app = (people: { name: string; stage: string | null }[], meals: { meal: string; plates: { name: string; dishes: { dish: string; count: number | null; unit: string }[] }[] }[]) => readBack(people, "Tomorrow", meals);
  const never = () => false;
  test("the app's own read-back format passes: everyone by stage, you for the speaker, day line, meals in order, a line a person, portions or not counted yet", () => {
    const v = app([{ name: "you", stage: "adult" }, { name: "Sourav", stage: "adult" }, { name: "Rimi", stage: "child" }], [
      { meal: "Breakfast", plates: [{ name: "You", dishes: [ruti(3), { dish: "Egg bhurji", count: 0.5, unit: "katori" }] }, { name: "Sourav", dishes: [ruti(4)] }, { name: "Rimi", dishes: [ruti(1.5)] }] },
      { meal: "Dinner", plates: [{ name: "You", dishes: [{ dish: "Chicken curry", count: null, unit: "katori" }] }] }]);
    expect(readBackShape(v, { people: PEOPLE, meals: MEALS, awayOn: never, from: "2026-12-17" })).toEqual({ pass: true, why: [] });
  });
  test("a wrong stage, someone left out, someone not expected, and a person at a meal they are away for that day fail", () => {
    const v = app([{ name: "you", stage: "elder" }, { name: "Rimi", stage: "child" }, { name: "Imran", stage: "adult" }], [{ meal: "Lunch", plates: [{ name: "Sourav", dishes: [{ dish: "Rice", count: 1, unit: "big bowl" }] }] }]);
    const r = readBackShape(v, { people: PEOPLE, meals: MEALS, awayOn: (who, d, m) => who === "sourav" && m === "Lunch" && d === "Thu", from: "2026-12-17" });
    expect(r.why).toEqual(["stage elder for you, expected adult", "Sourav not named", '"imran" named, not expected', "Sourav at Lunch though away on Thu"]);
  });
  test("the stage words by age and sex, two-word ones too (owner, 16 Dec)", () => {
    const people = [{ who: "self", name: "Sana", you: true, stage: "woman" }, { who: "imran", name: "Imran", you: false, stage: "man" }, { who: "ayaan", name: "Ayaan", you: false, stage: "teen boy" },
      { who: "zoya", name: "Zoya", you: false, stage: "child" }];
    const v = app([{ name: "you", stage: "woman" }, { name: "Imran", stage: "man" }, { name: "Ayaan", stage: "teen boy" }, { name: "Zoya", stage: "child" }], [{ meal: "Lunch", plates: [{ name: "Zoya", dishes: [ruti(1)] }] }]);
    expect(readBackShape(v, { people, meals: MEALS, awayOn: never, from: "2026-12-17" })).toEqual({ pass: true, why: [] });
  });
  test("a person with no stage word is read as none", () => {
    const v = app([{ name: "Sourav", stage: "adult" }, { name: "Rimi", stage: null }], [{ meal: "Lunch", plates: [{ name: "Rimi", dishes: [ruti(1)] }] }]);
    expect(readBackShape(v, { people: PEOPLE.slice(1), meals: MEALS, awayOn: never, from: "2026-12-17" }).why).toEqual(["stage none for rimi, expected child"]);
  });
});

describe("stageOrder and awayNotCounted", () => {
  const t = (id: string, rows: [string, number][]) => ({ id, kind: "person", portions: rows.map(([dish, count]) => ({ dish, count, by: "model" })) }) as unknown as TreeNode;
  test("a child above an adult, a teen below a child fail; a dish one of them lacks is skipped", () => {
    const r = stageOrder([t("anu", [["Idli", 3], ["Dosa", 1]]), t("self", [["Idli", 4], ["Dosa", 0.5]]), t("ayaan", [["Idli", 2]])], { anu: "child", self: "adult", ayaan: "teen" });
    expect(r.why).toEqual(["anu (child) dosa 1 > self (adult) 0.5", "anu (child) idli 3 > ayaan (teen) 2"]);
    expect(r.compared).toBe(3);
  });
  test("with the stages by age and sex: a man, a woman and an elder are grown-ups, a teen boy or girl a teen", () => {
    const r = stageOrder([t("anu", [["Idli", 3]]), t("self", [["Idli", 2.5]]), t("ravi", [["Idli", 4]]), t("ayaan", [["Idli", 2]])], { anu: "child", self: "woman", ravi: "man", ayaan: "teen boy" });
    expect(r.why).toEqual(["anu (child) idli 3 > self (woman) 2.5", "anu (child) idli 3 > ayaan (teen boy) 2"]);
  });
  test("a plate row at a meal a person is out for that weekday is counted wrongly", () => {
    const where = [{ who: "sourav", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "out" as const }];
    expect(awayNotCounted([{ who: "sourav", date: "2026-12-17", meal: "Lunch" }, { who: "sourav", date: "2026-12-19", meal: "Lunch" }, { who: "self", date: "2026-12-17", meal: "Lunch" }], where)).toEqual(["sourav 2026-12-17 Lunch"]);
  });
});

describe("dishes", () => {
  test("about 40 dishes across all four regions and veg, egg, non-veg; every portion band sane; every dish finds itself", () => {
    expect(DISHES.length).toBeGreaterThanOrEqual(40);
    for (const g of ["North", "South", "East", "West"]) expect(DISHES.filter((r) => r.region === g).length).toBeGreaterThanOrEqual(6);
    for (const d of ["veg", "egg", "nonveg"]) expect(DISHES.some((r) => r.diet === d)).toBe(true);
    expect(new Set(DISHES.map((r) => r.dish)).size).toBe(DISHES.length);
    for (const r of DISHES) {
      for (const s of STAGES) expect(portionBand(r, s)[0]).toBeLessThan(portionBand(r, s)[1]);
      expect(dishFor(r.dish)).toBe(r);
    }
  });
  test("a planned name finds the most specific dish", () => {
    expect([dishFor("Curd rice")?.dish, dishFor("Plain curd")?.dish, dishFor("Jeera rice")?.dish, dishFor("Moong dal")?.dish, dishFor("Sabudana khichdi")?.dish, dishFor("Egg curry")?.dish, dishFor("Vegetable pulao")])
      .toEqual(["Curd rice", "Plain curd", "Steamed rice", "Dal tadka", "Sabudana khichdi", "Dim er dalna", null]);
  });
  test("portions in another volume convert through ml; a piece for a katori dish is a unit miss; stages out of order are named", () => {
    const dal = dishFor("Dal tadka")!;
    expect(scorePortions(dal, "cup", { adult: 1, child: 0.5 })).toMatchObject({ unitOk: true, portions: { adult: { count: 1.33, ok: true }, child: { count: 0.67, ok: true } }, order: [] });
    expect(scorePortions(dal, "katori", { toddler: 1.5 }).portions.toddler).toEqual({ count: 1.5, ok: false });
    expect(scorePortions(dal, "piece", { adult: 1 }).unitOk).toBe(false);
    expect(scorePortions(dishFor("Idli")!, "piece", { toddler: 3, child: 2, adult: 4 }).order).toEqual(["toddler 3 > child 2"]);
  });
});

describe("numbersAgainstKey (owner, 16 Dec: the recipe key is the bar)", () => {
  const key = (dish: string) => keyNumbers(RECIPE_KEY.find((k) => k.dish === dish)!.median);
  const at = (dish: string, f: number, unit = "katori", as = dish) => ({ dish: as, unit, per: { kcal: key(dish).kcal * f, protein_g: key(dish).protein_g * f } });
  test("a covered dish within ±25% is right; beyond is off with the key's numbers; a cup converts to the key's big bowl; a name's words find its key dish; an uncovered dish is not scored", () => {
    const r = numbersAgainstKey([at("Dal tadka", 1.2, "katori", "Moong dal"), at("Rasam", 1.4), at("Steamed rice", 200 / 300, "cup"), { dish: "Chicken curry", unit: "katori", per: { kcal: 250, protein_g: 20 } }]);
    expect(r.summary).toEqual({ n: 3, kcal: 2, protein: 2, both: 2 });
    expect(r.scored.map((x) => [x.dish, x.score.dish])).toEqual([["Moong dal", "Dal tadka"], ["Rasam", "Rasam"], ["Steamed rice", "Steamed rice"]]);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatch(/^Rasam: \d+ kcal \(key \d+, \+40%\), [\d.]+ g protein \(key [\d.]+, \+40%\) per katori$/);
    expect(r.uncovered.map((d) => d.dish)).toEqual(["Chicken curry"]);
    expect(r.pass).toBe(true); // 2 of 3 = 67%: at both bars
    expect(numbersAgainstKey([at("Dal tadka", 1.3, "katori", "Moong dal"), at("Rasam", 1.4), at("Steamed rice", 1, "big bowl")]).pass).toBe(false);
  });
  test("a piece for a katori dish is off the key (a unit miss); all covered dishes on the key pass; nothing covered fails", () => {
    const miss = numbersAgainstKey([at("Sambar", 1, "piece")]);
    expect(miss.out).toEqual(["Sambar: unit piece vs the key's katori"]);
    expect(numbersAgainstKey([at("Sambar", 1), at("Idli", 0.9, "piece")]).pass).toBe(true);
    expect(numbersAgainstKey([{ dish: "Chicken curry", unit: "katori", per: { kcal: 250, protein_g: 20 } }]).pass).toBe(false);
  });
});

describe("judgeSoftPair", () => {
  test("the blind A/B order maps back to tracked or baseline", async () => {
    const call = async () => ({ better: "A", why: "more dal" });
    const o = { cuisine: "x", person: "Kabir", wish: "more protein", tracked: "T", baseline: "B" };
    expect((await judgeSoftPair(call, { ...o, trackedFirst: true })).better).toBe("tracked");
    expect((await judgeSoftPair(call, { ...o, trackedFirst: false })).better).toBe("baseline");
  });
});

// Protein tune T8: the spread check failed a person whose lunch is away on weekdays every such day: breakfast and dinner alone,
// dinner always carried most. It counts only days whose meals are all planned for them.
describe("targetSpread", () => {
  const { targetSpread } = require("./score-plan") as typeof import("./score-plan");
  const n = (protein_g: number) => ({ kcal: protein_g * 10, protein_g, carbs_g: 0, fat_g: 0, fibre_g: 0 });
  const day = (date: string, meals: Record<string, number>, partial = false) =>
    ({ who: "wife", date, partial, numbers: n(Object.values(meals).reduce((a, b) => a + b, 0)), meals: Object.fromEntries(Object.entries(meals).map(([k, v]) => [k, n(v)])) });
  const holder = { id: "wife", kind: "person", name: "Ekta", targets: [{ id: "t", nutrient: "protein_g", min: 70, said: { quote: "" } }] } as unknown as TreeNode;
  const slots = ["Breakfast", "Lunch", "Dinner"];
  // Mon 2026-12-21 lunch away; Sat 2026-12-26 home all day.
  const awayOn = (who: string, wd: string, meal: string) => who === "wife" && meal === "Lunch" && wd !== "Sat" && wd !== "Sun";
  test("a day with a meal of theirs away is not judged; a whole day at home is", () => {
    const r = targetSpread([day("2026-12-21", { Breakfast: 15, Dinner: 30 }), day("2026-12-26", { Breakfast: 15, Lunch: 25, Dinner: 30 })], [holder], slots, awayOn);
    expect([r.days, r.failed, r.skipped]).toEqual([1, [], 1]);
    const bad = targetSpread([day("2026-12-26", { Breakfast: 10, Lunch: 10, Dinner: 40 })], [holder], slots, awayOn);
    expect(bad.failed).toEqual(["wife 2026-12-26: Dinner 40 of 60"]);
    // A partial day, or one with no last meal planned for them, is not judged either.
    expect(targetSpread([day("2026-12-26", { Breakfast: 10, Lunch: 10, Dinner: 40 }, true), day("2026-12-27", { Breakfast: 20, Lunch: 30 })], [holder], slots, awayOn).days).toBe(0);
  });
});

// Owner, 19 Dec ("share the paneer bhurji and cook once"): distinct dishes per meal, and dishes on one plate only when that
// person said nothing that needs it at that meal.
describe("cookOnce and targetDays", () => {
  const { cookOnce, targetDays } = require("./score-plan") as typeof import("./score-plan");
  const node = (id: string, needs: object[] = [], extra: object = {}) => ({ id, kind: "person", name: id, parent: "household", about: [], said: [], presence: { usuallyHome: true }, needs, ...extra });
  const tree = [{ id: "household", kind: "household", name: "Household", parent: null, about: [], said: [], presence: { usuallyHome: true },
      needs: [{ id: "veg", text: "Vegetarian", meals: [], hard: true, everyone: true, said: { quote: "" } }] },
    node("dev", [{ id: "soup", text: "Mostly has soup for dinner", meals: ["Dinner"], hard: false, said: { quote: "" } }]),
    node("kavya", [{ id: "light", text: "One roti with a sabzi at dinner", meals: ["Dinner"], hard: false, said: { quote: "" } }]),
    node("arush", [{ id: "fuller", text: "Something fuller at dinner", meals: ["Dinner"], hard: false, said: { quote: "" } }, { id: "pasta", text: "Likes pasta", meals: [], hard: false, said: { quote: "" } }])] as unknown as TreeNode[];
  const meal = (date: string, name: string, plates: [string, string[]][]) =>
    ({ date, meal: name, status: "cook", dishes: [...new Set(plates.flatMap(([, d]) => d))], plates: plates.map(([who, dishes]) => ({ who, dishes })), cook: null, note: null }) as PlannedMeal;
  test("five dishes for three, two of them on one plate with no stated need there, against three dishes cooked once", () => {
    const before = cookOnce([meal("2026-12-19", "Dinner", [["dev", ["Tomato soup"]], ["kavya", ["Chapati", "Paneer bhurji"]], ["arush", ["Aloo paratha", "Cabbage sabzi"]]]),
      meal("2026-12-19", "Lunch", [["dev", ["Rice", "Dal"]], ["kavya", ["Rice", "Dal", "Curd"]], ["arush", ["Rice", "Dal"]]])], tree);
    expect([before.meals, before.mean, before.max]).toEqual([2, 4, 5]);
    expect(before.byMeal).toEqual({ Dinner: { meals: 1, mean: 5, max: 5 }, Lunch: { meals: 1, mean: 3, max: 3 } });
    // Dinner: each of them said something about dinner, so their own dishes there are theirs to have; lunch: Kavya said nothing.
    expect(before.lone).toEqual(["2026-12-19 Lunch kavya: Curd"]);
    // Every dish on one plate, whatever was said: the soup, the chapati, the bhurji, the paratha and the sabzi, and the curd.
    expect(before.loneAll).toBe(6);
    const after = cookOnce([meal("2026-12-19", "Dinner", [["dev", ["Tomato soup"]], ["kavya", ["Chapati", "Paneer bhurji"]], ["arush", ["Aloo paratha", "Paneer bhurji"]]])], tree);
    expect([after.mean, after.max, after.lone, after.loneAll]).toEqual([4, 4, [], 3]);
  });
  test("a soft need on every meal (a like) does not make a lone dish theirs; a hard need, a family portion at the meal or a box does", () => {
    const lunch = (plates: [string, string[]][], extra: Partial<PlannedMeal> = {}) => ({ ...meal("2026-12-20", "Lunch", plates), ...extra }) as PlannedMeal;
    expect(cookOnce([lunch([["dev", ["Rice", "Dal"]], ["arush", ["Rice", "Dal", "Pasta"]]])], tree).lone).toEqual(["2026-12-20 Lunch arush: Pasta"]);
    const hard = tree.map((n) => (n.id === "arush" ? { ...n, needs: [{ id: "no-dal", text: "No dal", meals: [], hard: true, said: { quote: "" } }] } : n)) as TreeNode[];
    expect(cookOnce([lunch([["dev", ["Rice", "Dal"]], ["arush", ["Rice", "Curd"]]])], hard).lone).toEqual(["2026-12-20 Lunch dev: Dal"]);
    const portion = tree.map((n) => (n.id === "arush" ? { ...n, portions: [{ dish: "Curd", count: 1, meal: "Lunch", by: "family" }] } : n)) as TreeNode[];
    expect(cookOnce([lunch([["dev", ["Rice", "Dal"]], ["arush", ["Rice", "Dal", "Curd"]]])], portion).lone).toEqual([]);
    const boxed = { ...lunch([["dev", ["Rice", "Dal"]], ["arush", ["Rice", "Dal", "Pasta"]]]), plates: [{ who: "dev", dishes: ["Rice", "Dal"] }, { who: "arush", dishes: ["Rice", "Dal", "Pasta"], packed: true }] } as PlannedMeal;
    expect(cookOnce([boxed], tree).lone).toEqual([]);
    // A meal not cooked, or with one plate, is not counted.
    expect(cookOnce([lunch([["dev", ["Rice"]]]), { ...lunch([["dev", ["Rice"]], ["arush", ["Rice"]]]), status: "eat_out" } as PlannedMeal, lunch([["dev", ["Rice"]], ["arush", ["Rice"]]])], tree).meals).toBe(1);
  });
  test("targetDays: whole days a minimum target is met on, by its value as shown (rounded)", () => {
    const holder = { id: "kavya", kind: "person", targets: [{ id: "t", nutrient: "protein_g", min: 80, said: { quote: "" } }] } as unknown as TreeNode;
    const d = (date: string, protein_g: number, partial = false) => ({ who: "kavya", date, partial, numbers: { protein_g } });
    expect(targetDays([d("2026-12-19", 79.6), d("2026-12-20", 79.4), d("2026-12-21", 90), d("2026-12-22", 10, true)], [holder]))
      .toEqual([{ who: "kavya", nutrient: "protein_g", min: 80, met: 2, days: 3, values: [80, 79, 90] }]);
  });
});
